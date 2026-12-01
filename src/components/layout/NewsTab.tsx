import { X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../ui/Icon';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import {
    deriveSymbolCurrencies,
    fetchNews,
    formatNewsText,
    NEWS_READ_STORAGE_KEY,
    NEWS_REFRESH_INTERVAL_MS,
    type NewsErrorKind,
    type NewsItem,
    NewsServiceError,
} from '../../services/newsService';
import { useAppStore } from '../../store/useAppStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import './news-tab.css';

const MAX_READ_IDS = 500;

const NEWS_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
    year: '2-digit', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
});

const CATEGORY_FILTERS = [
    { value: 'all', label: 'All' },
    { value: 'forex', label: 'Forex' },
    { value: 'gold', label: 'Gold' },
    { value: 'oil', label: 'Oil' },
    { value: 'market', label: 'Market' },
] as const;

const NEWS_VIEW_TABS = [
    { id: 'all', label: 'All' },
    { id: 'unread', label: 'Unread' },
    { id: 'important', label: 'Important' },
] as const;

type CategoryFilter = (typeof CATEGORY_FILTERS)[number]['value'];
type ScopeFilter = 'all' | 'symbol';
type NewsViewFilter = (typeof NEWS_VIEW_TABS)[number]['id'];

function loadReadIds(): string[] {
    try {
        const raw = localStorage.getItem(NEWS_READ_STORAGE_KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((value): value is string => typeof value === 'string').slice(-MAX_READ_IDS);
    } catch {
        return [];
    }
}

function saveReadIds(ids: string[]): void {
    try {
        localStorage.setItem(NEWS_READ_STORAGE_KEY, JSON.stringify(ids.slice(-MAX_READ_IDS)));
    } catch {
        // Storage can be unavailable or full; read state then only lasts for this session.
    }
}

const formatNewsTime = (timestampMs: number): string => (
    timestampMs > 0 ? NEWS_DATE_TIME_FORMATTER.format(new Date(timestampMs)) : ''
);

const capitalize = (value: string): string => (value ? value.charAt(0).toUpperCase() + value.slice(1) : value);

interface NewsTabProps {
    /** True while the News dock tab is the visible one. */
    active?: boolean;
}

export function NewsTab({ active = true }: NewsTabProps) {
    const tr = useUiTranslation();
    const enabled = useSettingsStore((state) => state.server.enableNews);
    const selectedSymbol = useAppStore((state) => state.selectedSymbol);

    const [items, setItems] = useState<NewsItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [errorKind, setErrorKind] = useState<NewsErrorKind | null>(null);
    const [scope, setScope] = useState<ScopeFilter>('all');
    const [category, setCategory] = useState<CategoryFilter>('all');
    const [viewFilter, setViewFilter] = useState<NewsViewFilter>('all');
    const [selectedId, setSelectedId] = useState<number | null>(null);
    const [initialReadIds] = useState<string[]>(loadReadIds);
    const [readIds, setReadIds] = useState<Set<string>>(() => new Set(initialReadIds));
    const readOrderRef = useRef<string[]>(initialReadIds);
    const controllerRef = useRef<AbortController | null>(null);
    const lastSuccessRef = useRef(0);

    const load = useCallback(async () => {
        controllerRef.current?.abort();
        const controller = new AbortController();
        controllerRef.current = controller;
        setLoading(true);
        try {
            const next = await fetchNews({ limit: 200, signal: controller.signal });
            if (controller.signal.aborted) return;
            lastSuccessRef.current = Date.now();
            setItems(next.slice().sort((a, b) => b.publishedAt - a.publishedAt));
            setErrorKind(null);
            setLoaded(true);
        } catch (error) {
            if (controller.signal.aborted) return;
            setErrorKind(error instanceof NewsServiceError ? error.kind : 'failed');
            setLoaded(true);
        } finally {
            if (controllerRef.current === controller) {
                controllerRef.current = null;
                if (!controller.signal.aborted) setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        if (!active || !enabled) return undefined;
        // Fetch-on-show is an external-service sync; load() only sets state around the request.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void load();
        const timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            void load();
        }, NEWS_REFRESH_INTERVAL_MS);
        const onVisibility = () => {
            if (document.visibilityState !== 'visible') return;
            if (controllerRef.current) return; // request already in flight
            if (Date.now() - lastSuccessRef.current < NEWS_REFRESH_INTERVAL_MS) return;
            void load();
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibility);
            controllerRef.current?.abort();
            controllerRef.current = null;
            setLoading(false);
        };
    }, [active, enabled, load]);

    const symbolCurrencies = useMemo(() => deriveSymbolCurrencies(selectedSymbol), [selectedSymbol]);

    const scopedCategoryItems = useMemo(() => items.filter((item) => {
        if (category !== 'all' && item.category !== category) return false;
        if (scope === 'symbol' && symbolCurrencies.length > 0 && !symbolCurrencies.includes(item.currency)) return false;
        return true;
    }), [items, category, scope, symbolCurrencies]);

    const visibleItems = useMemo(() => scopedCategoryItems.filter((item) => {
        if (viewFilter === 'unread') return !readIds.has(String(item.id));
        if (viewFilter === 'important') return item.priority >= 1;
        return true;
    }), [scopedCategoryItems, viewFilter, readIds]);

    const { unreadCount, importantCount } = useMemo(() => {
        let unread = 0;
        let important = 0;
        for (const item of scopedCategoryItems) {
            if (!readIds.has(String(item.id))) unread += 1;
            if (item.priority >= 1) important += 1;
        }
        return { unreadCount: unread, importantCount: important };
    }, [scopedCategoryItems, readIds]);

    const selectedItem = useMemo(
        () => (selectedId === null ? null : items.find((item) => item.id === selectedId) ?? null),
        [items, selectedId],
    );

    const selectedTitle = useMemo(
        () => (selectedItem ? formatNewsText(selectedItem.title, { singleLine: true }) : ''),
        [selectedItem],
    );

    const selectedBody = useMemo(
        () => (selectedItem ? formatNewsText(selectedItem.body) : ''),
        [selectedItem],
    );

    const openItem = useCallback((item: NewsItem) => {
        setSelectedId(item.id);
        const key = String(item.id);
        if (readOrderRef.current.includes(key)) return;
        readOrderRef.current = [...readOrderRef.current, key].slice(-MAX_READ_IDS);
        saveReadIds(readOrderRef.current);
        setReadIds(new Set(readOrderRef.current));
    }, []);

    if (!enabled) {
        return (
            <div className="rtx-news-tab" data-testid="news-tab">
                <div className="rtx-news-toolbar rtx-trade-view-bar" data-dock-inner-header="true">
                    <span className="rtx-news-subtab-btn rtx-trade-subtab-btn" aria-selected="true" style={{ cursor: 'default' }}>
                        {tr('News')}
                    </span>
                </div>
                <div className="rtx-news-state rtx-news-state--centered" role="status">{tr('News is disabled in Options')}</div>
            </div>
        );
    }

    let stateMessage: string | null = null;
    if (!loaded && loading) stateMessage = tr('Loading news…');
    else if (loaded && errorKind === 'unavailable' && items.length === 0) stateMessage = tr('News is not available on this server yet');
    else if (loaded && errorKind === 'failed' && items.length === 0) stateMessage = tr('Could not load news');
    else if (loaded && visibleItems.length === 0) stateMessage = tr('No news');

    const banner = errorKind && items.length > 0
        ? (errorKind === 'unavailable' ? tr('News is not available on this server yet') : tr('Could not load news'))
        : null;

    const activeCategoryLabel = CATEGORY_FILTERS.find((option) => option.value === category)?.label ?? 'All';
    const activeScopeLabel = scope === 'symbol' ? (selectedSymbol || 'Current symbol') : 'All';

    return (
        <div className="rtx-news-tab" data-testid="news-tab">
            <div className="rtx-news-toolbar rtx-trade-view-bar" role="tablist" aria-label={tr('News filters')} data-dock-inner-header="true">
                <div className="rtx-news-toolbar__tabs">
                    {NEWS_VIEW_TABS.map((tab) => (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={viewFilter === tab.id}
                            onClick={() => setViewFilter((current) => (tab.id !== 'all' && current === tab.id ? 'all' : tab.id))}
                            className="rtx-news-subtab-btn rtx-trade-subtab-btn"
                        >
                            {tr(tab.label)}
                        </button>
                    ))}
                </div>
                <div className="rtx-news-toolbar__meta">
                    {banner ? <span className="rtx-news-banner" role="status">{banner}</span> : null}
                    <select
                        className="rtx-news-select"
                        aria-label={tr('News scope')}
                        value={scope}
                        onChange={(event) => setScope(event.target.value === 'symbol' ? 'symbol' : 'all')}
                    >
                        <option value="all">{tr('All')}</option>
                        <option value="symbol">{tr('Current symbol')}</option>
                    </select>
                    <select
                        className="rtx-news-select"
                        aria-label={tr('News category')}
                        value={category}
                        onChange={(event) => setCategory(event.target.value as CategoryFilter)}
                    >
                        {CATEGORY_FILTERS.map((option) => (
                            <option key={option.value} value={option.value}>{tr(option.label)}</option>
                        ))}
                    </select>
                    <span className="rtx-news-toolbar__count">
                        {visibleItems.length} {tr('records')}
                    </span>
                    <button
                        type="button"
                        className="rtx-news-refresh rtx-history-refresh-btn"
                        title={tr('Refresh')}
                        aria-label={tr('Refresh')}
                        disabled={loading}
                        onClick={() => { void load(); }}
                    >
                        <Icon name="refresh" size="xs" className={loading ? 'animate-spin' : ''} />
                        <span>{loading ? tr('Loading…') : tr('Refresh')}</span>
                    </button>
                </div>
            </div>
            <div className="rtx-news-body">
                <div className="rtx-news-scroll scrollbar-thin scrollbar-thumb-zinc-700">
                    <table className="rtx-news-table">
                        <thead className="rtx-news-head">
                            <tr>
                                <th>{tr('Subject')}</th>
                                <th className="rtx-news-col--source">{tr('Source')}</th>
                                <th className="rtx-news-col--category">{tr('Category')}</th>
                                <th className="rtx-news-col--time">{tr('Time')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {visibleItems.map((item, index) => {
                                const unread = !readIds.has(String(item.id));
                                const cleanTitle = formatNewsText(item.title, { singleLine: true });
                                return (
                                    <tr
                                        key={item.id}
                                        className="rtx-news-row"
                                        data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                                        data-unread={unread || undefined}
                                        data-selected={selectedId === item.id || undefined}
                                        data-important={item.priority >= 1 || undefined}
                                        tabIndex={0}
                                        aria-selected={selectedId === item.id}
                                        onClick={() => openItem(item)}
                                        onKeyDown={(event) => {
                                            if (event.key === 'Enter' || event.key === ' ') {
                                                event.preventDefault();
                                                openItem(item);
                                            }
                                        }}
                                    >
                                        <td className="rtx-news-subject" title={cleanTitle}>
                                            {item.priority >= 1 ? (
                                                <span className="rtx-news-important" title={tr('Important')} aria-label={tr('Important')}>
                                                    <Icon name="star" size="xs" />
                                                </span>
                                            ) : null}
                                            <span>{cleanTitle}</span>
                                        </td>
                                        <td className="rtx-news-col--source">{item.source}</td>
                                        <td className="rtx-news-col--category">{capitalize(item.category)}</td>
                                        <td className="rtx-news-col--time">{formatNewsTime(item.publishedAt)}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {stateMessage ? <div className="rtx-news-state" role="status">{stateMessage}</div> : null}
                </div>
                {selectedItem ? (
                    <aside className="rtx-news-reader" aria-label={selectedTitle}>
                        <div className="rtx-news-reader__head">
                            <h3 className="rtx-news-reader__title">{selectedTitle}</h3>
                            <button
                                type="button"
                                className="rtx-news-reader__close"
                                title={tr('Close')}
                                aria-label={tr('Close')}
                                onClick={() => setSelectedId(null)}
                            >
                                <X size={12} aria-hidden="true" />
                            </button>
                        </div>
                        <div className="rtx-news-reader__meta">
                            {[selectedItem.source, capitalize(selectedItem.category), formatNewsTime(selectedItem.publishedAt)]
                                .filter(Boolean)
                                .join(' · ')}
                        </div>
                        <div className="rtx-news-reader__text" data-testid="news-article-body">{selectedBody}</div>
                    </aside>
                ) : null}
            </div>
            <div className="rtx-news-summary-bar" role="group" aria-label={tr('News summary')}>
                <div className="rtx-news-summary-bar__metrics">
                    <span className="rtx-news-summary-bar__status-icon" aria-hidden="true">
                        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                            <circle cx="6" cy="6" r="4.5" stroke="currentColor" />
                            <path d="M3.5 6h5" stroke="currentColor" />
                        </svg>
                    </span>
                    <span className="rtx-news-summary-bar__metric">
                        <span>{tr('Scope')}:</span>
                        <span>{tr(activeScopeLabel)}</span>
                    </span>
                    <span className="rtx-news-summary-bar__metric">
                        <span>{tr('Category')}:</span>
                        <span>{tr(activeCategoryLabel)}</span>
                    </span>
                    <span className="rtx-news-summary-bar__metric">
                        <span>{tr('Unread')}:</span>
                        <span>{unreadCount}</span>
                    </span>
                    <span className="rtx-news-summary-bar__metric">
                        <span>{tr('Important')}:</span>
                        <span>{importantCount}</span>
                    </span>
                </div>
            </div>
        </div>
    );
}
