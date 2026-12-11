import { useUiTranslation } from '../../hooks/useUiTranslation';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flag } from 'lucide-react';
import {
    CALENDAR_REFRESH_INTERVAL_MS,
    CalendarServiceError,
    fetchCalendarEvents,
    type CalendarErrorKind,
    type CalendarEvent,
    type CalendarPriority,
    type CalendarQuery,
} from '../../services/calendarService';
import { onCommittedBrokerMarketScopeChange, onSessionChange } from '../../services/brokerSession';

const PRIORITIES: readonly CalendarPriority[] = ['High', 'Medium', 'Low', 'Holiday'];
const DEFAULT_CURRENCIES = ['ALL', 'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'CNY', 'NZD'] as const;
const DEFAULT_COUNTRIES = [
    'All Countries', 'United States', 'European Union', 'United Kingdom', 'Japan',
    'Australia', 'Canada', 'Switzerland', 'China', 'New Zealand', 'Germany', 'France',
] as const;

const CALENDAR_RANGE_TABS = [
    { id: 'today', label: 'Today' },
    { id: 'week', label: 'This Week' },
    { id: 'month', label: 'Next 30 Days' },
] as const;

type CalendarRangeFilter = (typeof CALENDAR_RANGE_TABS)[number]['id'];

const DAY_MS = 24 * 60 * 60 * 1000;

function buildRangeQuery(range: CalendarRangeFilter): Pick<CalendarQuery, 'from' | 'to'> {
    if (range === 'week') {
        // Default server window: [now - 24h, now + 7d].
        return {};
    }
    const now = new Date();
    if (range === 'today') {
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
        const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
        return { from: start, to: end };
    }
    const nowMs = now.getTime();
    return { from: nowMs - DAY_MS, to: nowMs + 30 * DAY_MS };
}

function actualTone(event: CalendarEvent): string {
    if (!event.actual) return '';
    if (event.surpriseDirection === 'higher') return 'rtx-calendar-value--up';
    if (event.surpriseDirection === 'lower') return 'rtx-calendar-value--down';
    if (event.surpriseDirection === 'equal') return '';
    return event.actual.includes('-') ? 'rtx-calendar-value--down' : 'rtx-calendar-value--up';
}

function ImpactMark({ priority }: { priority: CalendarPriority }) {
    const tr = useUiTranslation();
    if (priority === 'Holiday') {
        return (
            <span className="rtx-calendar-impact rtx-calendar-impact--holiday" title={tr("Holiday")}>
                <Flag size={11} aria-hidden="true" />
            </span>
        );
    }

    return (
        <span
            className={`rtx-calendar-impact rtx-calendar-impact--${priority.toLowerCase()}`}
            title={tr(priority)}
            aria-label={tr(priority)}
        >
            <span className="rtx-calendar-impact__bar" />
            <span className="rtx-calendar-impact__bar" />
            <span className="rtx-calendar-impact__bar" />
        </span>
    );
}

export interface CalendarTabProps {
    /** True while the Calendar dock tab is the visible one. */
    active?: boolean;
}

export function CalendarTab({ active = true }: CalendarTabProps) {
    const tr = useUiTranslation();
    const { i18n } = useTranslation();
    const locale = i18n.resolvedLanguage || i18n.language;

    const [events, setEvents] = useState<CalendarEvent[]>([]);
    const [loading, setLoading] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [errorKind, setErrorKind] = useState<CalendarErrorKind | null>(null);
    const [rangeFilter, setRangeFilter] = useState<CalendarRangeFilter>('week');
    const [brokerScopeVersion, setBrokerScopeVersion] = useState(0);
    const [filterPriority, setFilterPriority] = useState<string[]>(['High', 'Medium', 'Low', 'Holiday']);
    const [filterCurrency, setFilterCurrency] = useState<string[]>(['ALL']);
    const [filterCountry, setFilterCountry] = useState<string[]>(['All Countries']);
    const [contextMenu, setContextMenu] = useState<{ x: number; y: number; show: boolean } | null>(null);
    const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

    const controllerRef = useRef<AbortController | null>(null);
    const lastSuccessRef = useRef(0);

    const load = useCallback(async (range: CalendarRangeFilter = rangeFilter) => {
        controllerRef.current?.abort();
        const controller = new AbortController();
        controllerRef.current = controller;
        setLoading(true);
        try {
            const next = await fetchCalendarEvents({
                ...buildRangeQuery(range),
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            lastSuccessRef.current = Date.now();
            setEvents(next);
            setErrorKind(null);
            setLoaded(true);
        } catch (error) {
            if (controller.signal.aborted) return;
            setErrorKind(error instanceof CalendarServiceError ? error.kind : 'failed');
            setLoaded(true);
        } finally {
            if (controllerRef.current === controller) {
                controllerRef.current = null;
                if (!controller.signal.aborted) setLoading(false);
            }
        }
    }, [rangeFilter]);

    // Clear stale events immediately when switching brokers or logging out.
    useEffect(() => {
        const clearStaleCalendar = (shouldReload: boolean) => {
            controllerRef.current?.abort();
            controllerRef.current = null;
            lastSuccessRef.current = 0;
            setEvents([]);
            setErrorKind(null);
            setLoaded(false);
            setLoading(false);
            setSelectedEventId(null);
            if (shouldReload) {
                setBrokerScopeVersion((v) => v + 1);
            }
        };

        const unsubMarket = onCommittedBrokerMarketScopeChange(() => {
            clearStaleCalendar(true);
        });
        const unsubSession = onSessionChange((reason) => {
            if (reason === 'logout' || reason === 'broker_switch') {
                clearStaleCalendar(reason === 'broker_switch');
            }
        });
        return () => {
            unsubMarket();
            unsubSession();
        };
    }, []);

    useEffect(() => {
        if (!active) return undefined;
        // Fetch-on-show is an external-service sync; load() only updates state around the request.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load(rangeFilter);
        const timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            void load(rangeFilter);
        }, CALENDAR_REFRESH_INTERVAL_MS);
        const onVisibility = () => {
            if (document.visibilityState !== 'visible') return;
            if (controllerRef.current) return;
            if (Date.now() - lastSuccessRef.current < CALENDAR_REFRESH_INTERVAL_MS) return;
            void load(rangeFilter);
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibility);
            controllerRef.current?.abort();
            controllerRef.current = null;
            setLoading(false);
        };
    }, [active, brokerScopeVersion, load, rangeFilter]);

    const availableCurrencies = useMemo(() => {
        const set = new Set<string>(DEFAULT_CURRENCIES);
        for (const event of events) {
            if (event.currency) set.add(event.currency);
        }
        return Array.from(set);
    }, [events]);

    const availableCountries = useMemo(() => {
        const set = new Set<string>(DEFAULT_COUNTRIES);
        for (const event of events) {
            if (event.country) set.add(event.country);
        }
        return Array.from(set);
    }, [events]);

    const filteredEvents = useMemo(() => (
        events.filter((e) => {
            const matchPriority = filterPriority.includes(e.priority);
            const matchCurrency = filterCurrency.includes('ALL') || filterCurrency.includes(e.currency);
            const matchCountry = filterCountry.includes('All Countries') || filterCountry.includes(e.country);
            return matchPriority && matchCurrency && matchCountry;
        })
    ), [events, filterPriority, filterCurrency, filterCountry]);

    const groupedEvents = useMemo(() => {
        const groups = new Map<string, { label: string; sortKey: number; items: CalendarEvent[] }>();
        for (const event of filteredEvents) {
            const date = new Date(event.eventTime);
            const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            let group = groups.get(dayKey);
            if (!group) {
                const label = date.toLocaleDateString(locale, {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                });
                group = {
                    label,
                    sortKey: new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(),
                    items: [],
                };
                groups.set(dayKey, group);
            }
            group.items.push(event);
        }
        return Array.from(groups.values())
            .sort((a, b) => a.sortKey - b.sortKey)
            .map((group): [string, CalendarEvent[]] => [group.label, group.items]);
    }, [filteredEvents, locale]);

    const formatTime = useCallback((event: CalendarEvent) => {
        if (event.allDay) return tr('All Day');
        return new Date(event.eventTime).toLocaleTimeString(locale, {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        });
    }, [locale, tr]);

    const handleContextMenu = (e: React.MouseEvent) => {
        e.preventDefault();
        setContextMenu({ x: e.clientX, y: e.clientY, show: true });
    };

    const closeContextMenu = () => setContextMenu(null);

    useEffect(() => {
        const handleClick = () => closeContextMenu();
        document.addEventListener('click', handleClick);
        return () => document.removeEventListener('click', handleClick);
    }, []);

    const toggleFilter = (
        list: string[],
        setList: React.Dispatch<React.SetStateAction<string[]>>,
        item: string,
        allKey: string = 'ALL',
    ) => {
        if (item === allKey) {
            setList([allKey]);
            return;
        }

        let newList = [...list];
        if (newList.includes(allKey)) newList = [];

        if (newList.includes(item)) {
            newList = newList.filter((i) => i !== item);
        } else {
            newList.push(item);
        }

        if (newList.length === 0) newList = allKey ? [allKey] : [...PRIORITIES];
        setList(newList);
    };

    const showAllEvents = () => {
        setFilterPriority([...PRIORITIES]);
        setFilterCurrency(['ALL']);
        setFilterCountry(['All Countries']);
        closeContextMenu();
    };

    const refreshEvents = () => {
        void load(rangeFilter);
        closeContextMenu();
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'F5') {
            event.preventDefault();
            void load(rangeFilter);
        }
    };

    let emptyStateMessage: string | null = null;
    if (!loaded && loading) {
        emptyStateMessage = tr('Loading economic calendar…');
    } else if (loaded && errorKind === 'unavailable' && events.length === 0) {
        emptyStateMessage = tr('Economic calendar is not available on this server yet');
    } else if (loaded && errorKind === 'failed' && events.length === 0) {
        emptyStateMessage = tr('Could not load economic calendar');
    } else if (loaded && events.length === 0) {
        emptyStateMessage = tr('No upcoming economic events.');
    } else if (loaded && groupedEvents.length === 0) {
        emptyStateMessage = tr('No events match the current filters.');
    }

    const bannerMessage = errorKind && events.length > 0
        ? (errorKind === 'unavailable'
            ? tr('Economic calendar is not available on this server yet')
            : tr('Could not load economic calendar'))
        : null;

    return (
        <div
            className="rtx-calendar-tab h-full flex flex-col font-sans text-[14px] font-normal relative"
            data-testid="calendar-tab"
            tabIndex={-1}
            onContextMenu={handleContextMenu}
            onKeyDown={handleKeyDown}
        >
            <div
                className="rtx-calendar-toolbar rtx-trade-view-bar"
                role="tablist"
                aria-label={tr('Calendar time filters')}
                data-dock-inner-header="true"
            >
                <div className="rtx-calendar-toolbar__tabs">
                    {CALENDAR_RANGE_TABS.map((tab) => (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={rangeFilter === tab.id}
                            onClick={() => setRangeFilter(tab.id)}
                            className="rtx-calendar-subtab-btn rtx-trade-subtab-btn"
                        >
                            {tr(tab.label)}
                        </button>
                    ))}
                </div>
                <div className="rtx-calendar-toolbar__meta">
                    {bannerMessage ? (
                        <span className="rtx-calendar-banner" role="status">{bannerMessage}</span>
                    ) : null}
                    <span className="rtx-calendar-toolbar__count">
                        {filteredEvents.length} {tr('records')}
                    </span>
                    <button
                        type="button"
                        className="rtx-calendar-refresh rtx-history-refresh-btn"
                        title={tr('Refresh')}
                        aria-label={tr('Refresh')}
                        disabled={loading}
                        onClick={() => { void load(rangeFilter); }}
                    >
                        <Icon name="refresh" size="xs" className={loading ? 'animate-spin' : ''} />
                        <span>{loading ? tr('Loading…') : tr('Refresh')}</span>
                    </button>
                </div>
            </div>

            <div className="rtx-calendar-tab__scroll">
                <table className="rtx-calendar-tab__table">
                    <thead className="rtx-calendar-tab__head font-normal text-[12px] leading-[18px]">
                        <tr>
                            <th className="rtx-calendar-tab__col--time">{tr("Time")}</th>
                            <th className="rtx-calendar-tab__col--currency">{tr("Cur.")}</th>
                            <th className="rtx-calendar-tab__col--impact">{tr("Imp.")}</th>
                            <th className="rtx-calendar-tab__col--event">{tr("Event")}</th>
                            <th className="rtx-calendar-tab__col--period">{tr("Period")}</th>
                            <th className="rtx-calendar-tab__col--actual">{tr("Actual")}</th>
                            <th className="rtx-calendar-tab__col--forecast">{tr("Forecast")}</th>
                            <th className="rtx-calendar-tab__col--previous">{tr("Previous")}</th>
                        </tr>
                    </thead>
                    <tbody className="rtx-calendar-tab__body text-[13px] font-normal leading-[19.5px]">
                        {emptyStateMessage !== null && groupedEvents.length === 0 && (
                            <tr className="rtx-calendar-empty">
                                <td colSpan={8} role="status">{emptyStateMessage}</td>
                            </tr>
                        )}
                        {groupedEvents.map(([dateLabel, groupEvents]) => (
                            <React.Fragment key={dateLabel}>
                                <tr className="rtx-calendar-date">
                                    <td colSpan={8}>{dateLabel}</td>
                                </tr>
                                {groupEvents.map((e, rowIndex) => (
                                    <tr
                                        key={e.id}
                                        onClick={() => setSelectedEventId(e.id)}
                                        className="rtx-calendar-row"
                                        data-row-parity={rowIndex % 2 === 0 ? 'odd' : 'even'}
                                        data-selected={selectedEventId === e.id || undefined}
                                        data-priority={e.priority}
                                    >
                                        <td className="rtx-calendar-tab__col--time">{formatTime(e)}</td>
                                        <td className="rtx-calendar-tab__col--currency">{e.currency || '—'}</td>
                                        <td className="rtx-calendar-tab__col--impact">
                                            <ImpactMark priority={e.priority} />
                                        </td>
                                        <td className="rtx-calendar-tab__col--event" title={e.country ? `${e.title} (${e.country})` : e.title}>
                                            {e.title}
                                        </td>
                                        <td className="rtx-calendar-tab__col--period">{e.period}</td>
                                        <td className={`rtx-calendar-tab__col--actual ${actualTone(e)}`}>{e.actual}</td>
                                        <td className="rtx-calendar-tab__col--forecast">{e.forecast}</td>
                                        <td className="rtx-calendar-tab__col--previous">{e.previous}</td>
                                    </tr>
                                ))}
                            </React.Fragment>
                        ))}
                    </tbody>
                </table>
            </div>

            {contextMenu && contextMenu.show && (
                <div
                    className="rtx-calendar-menu text-[14px] font-normal"
                    style={{ top: contextMenu.y, left: contextMenu.x }}
                    onClick={(e) => e.stopPropagation()}
                    role="menu"
                    aria-label={tr("Calendar filters")}
                >
                    <button type="button" className="rtx-calendar-menu__item" role="menuitem" onClick={showAllEvents}>
                        {tr("Add All Events")}</button>
                    <button type="button" className="rtx-calendar-menu__item" role="menuitem" onClick={refreshEvents}>
                        <span>{tr("Refresh")}</span>
                        <span className="rtx-calendar-menu__shortcut text-[12px] font-normal">F5</span>
                    </button>
                    <div className="rtx-calendar-menu__divider" role="separator" />

                    <div className="rtx-calendar-menu__item" role="menuitem">
                        <span>{tr("Priority")}</span>
                        <Icon name="chevron-right" size="xs" className="rtx-calendar-menu__chevron" />
                        <div className="rtx-calendar-menu__submenu">
                            {PRIORITIES.map((p) => (
                                <button
                                    type="button"
                                    key={p}
                                    className="rtx-calendar-menu__item rtx-calendar-menu__option"
                                    role="menuitem"
                                    data-checked={filterPriority.includes(p)}
                                    onClick={() => toggleFilter(filterPriority, setFilterPriority, p, '')}
                                >
                                    {filterPriority.includes(p) && <Icon name="check" size="xs" className="rtx-calendar-menu__check" />}
                                    <span>{tr(p)}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="rtx-calendar-menu__item" role="menuitem">
                        <span>{tr("Currency")}</span>
                        <Icon name="chevron-right" size="xs" className="rtx-calendar-menu__chevron" />
                        <div className="rtx-calendar-menu__submenu">
                            {availableCurrencies.map((c) => (
                                <button
                                    type="button"
                                    key={c}
                                    className="rtx-calendar-menu__item rtx-calendar-menu__option"
                                    role="menuitem"
                                    data-checked={filterCurrency.includes(c)}
                                    onClick={() => toggleFilter(filterCurrency, setFilterCurrency, c, 'ALL')}
                                >
                                    {filterCurrency.includes(c) && <Icon name="check" size="xs" className="rtx-calendar-menu__check" />}
                                    <span>{c === 'ALL' ? tr('All') : c}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="rtx-calendar-menu__item" role="menuitem">
                        <span>{tr("Country")}</span>
                        <Icon name="chevron-right" size="xs" className="rtx-calendar-menu__chevron" />
                        <div className="rtx-calendar-menu__submenu">
                            {availableCountries.map((c) => (
                                <button
                                    type="button"
                                    key={c}
                                    className="rtx-calendar-menu__item rtx-calendar-menu__option"
                                    role="menuitem"
                                    data-checked={filterCountry.includes(c)}
                                    onClick={() => toggleFilter(filterCountry, setFilterCountry, c, 'All Countries')}
                                >
                                    {filterCountry.includes(c) && <Icon name="check" size="xs" className="rtx-calendar-menu__check" />}
                                    <span>{tr(c)}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
