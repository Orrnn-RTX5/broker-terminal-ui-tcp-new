import { useCallback, useEffect, useMemo, useState } from 'react';
import { lockedTerminalTool } from '../../../config/terminalToolAvailability';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { getTerminalShortcutHint, runTerminalShortcutAction, TERMINAL_SHORTCUTS } from '../../../services/shortcutCatalog';
import { getSearchableShortcutAliases } from '../../../utils/platformShortcut';
import {
    readSessionString,
    SESSION_VIEW_KEYS,
    subscribeWorkspaceViewReset,
    writeSessionString,
} from '../../../services/sessionViewState';
import { Icon } from '../../../components/ui/Icon';
import type { IconName } from '../../../components/ui/iconRegistry';
import './toolbox-tab.css';

export type ToolboxCategoryKey = 'all' | 'Trading' | 'View' | 'Charts' | 'Tools' | 'Window' | 'Help';
export type ToolboxViewMode = 'flex' | 'grid' | 'table';

type ToolboxCommandItem = {
    name: string;
    shortcutId?: Parameters<typeof runTerminalShortcutAction>[0];
    icon: IconName;
    disabled?: boolean;
    unavailableReason?: string;
};

type ToolboxSection = {
    category: Exclude<ToolboxCategoryKey, 'all'>;
    icon: IconName;
    items: ToolboxCommandItem[];
};

const TOOLBOX_SECTIONS: readonly ToolboxSection[] = [
    {
        category: 'Trading',
        icon: 'new-order',
        items: [
            { name: 'Pending Order', shortcutId: 'tools.new-order', icon: 'new-order' },
            { name: 'Depth of Market', shortcutId: 'view.depth-of-market', icon: 'box' },
            { name: 'One Click Trading', shortcutId: 'trading.toggle-one-click', icon: 'one-click' },
            { name: 'Order History', shortcutId: 'trading.order-history', icon: 'history' },
        ],
    },
    {
        category: 'View',
        icon: 'monitor',
        items: [
            { name: 'Market Watch', shortcutId: 'view.market-watch', icon: 'market-watch' },
            { name: 'Data Window', shortcutId: 'view.data-window', icon: 'data-window' },
            { name: 'Navigator', shortcutId: 'view.navigator', icon: 'compass' },
            { name: 'Terminal', shortcutId: 'view.terminal', icon: 'terminal' },
            { name: 'Strategy Tester', icon: 'strategy-tester', ...lockedTerminalTool('strategyTester') },
            { name: 'Toolbox', shortcutId: 'view.toolbox', icon: 'sliders-horizontal' },
        ],
    },
    {
        category: 'Charts',
        icon: 'candlestick',
        items: [
            { name: 'Candlesticks', shortcutId: 'charts.candlestick', icon: 'candlestick' },
            { name: 'Bar Chart', shortcutId: 'charts.bar-chart', icon: 'bar-chart' },
            { name: 'Line Chart', shortcutId: 'charts.line-chart', icon: 'line-chart' },
            { name: 'Area Chart', shortcutId: 'charts.area-chart', icon: 'area-chart' },
            { name: 'Indicators', shortcutId: 'charts.indicator-list', icon: 'indicator-list' },
            { name: 'Objects', shortcutId: 'charts.object-list', icon: 'shapes' },
        ],
    },
    {
        category: 'Tools',
        icon: 'settings',
        items: [
            { name: 'History Center', shortcutId: 'tools.history-center', icon: 'database' },
            { name: 'Global Variables', icon: 'globe', ...lockedTerminalTool('globalVariables') },
            { name: 'MetaEditor', icon: 'code', ...lockedTerminalTool('scriptEditor') },
            { name: 'Options', shortcutId: 'tools.options', icon: 'settings' },
        ],
    },
    {
        category: 'Window',
        icon: 'grid',
        items: [
            { name: 'Tile Windows', shortcutId: 'window.tile', icon: 'grid' },
            { name: 'Cascade', shortcutId: 'window.cascade', icon: 'cascade' },
            { name: 'Tile Horizontally', shortcutId: 'window.tile-horizontal', icon: 'tile-horizontal' },
            { name: 'Tile Vertically', shortcutId: 'window.tile-vertical', icon: 'tile-vertical' },
        ],
    },
    {
        category: 'Help',
        icon: 'help-circle',
        items: [
            { name: 'Help Topics', shortcutId: 'help.shortcuts', icon: 'help-circle' },
            {
                name: 'Documentation',
                icon: 'book-open',
                disabled: true,
                unavailableReason: 'Documentation is not configured for this deployment',
            },
            { name: 'Market', icon: 'trending-up', ...lockedTerminalTool('marketplace') },
            { name: 'Signals', icon: 'signal', ...lockedTerminalTool('signalsHub') },
        ],
    },
];

const TOOLBOX_CATEGORIES: readonly ToolboxCategoryKey[] = [
    'all',
    'Trading',
    'View',
    'Charts',
    'Tools',
    'Window',
    'Help',
];

const TOOLBOX_VIEW_MODES: readonly { id: ToolboxViewMode; label: string; icon: IconName; title: string }[] = [
    { id: 'flex', label: 'Flex', icon: 'layout-list', title: 'Flex view' },
    { id: 'grid', label: 'Grid', icon: 'grid', title: 'Grid view' },
    { id: 'table', label: 'Table', icon: 'grid-3x3', title: 'Table view' },
];

const TOOLBOX_VIEW_MODE_IDS: readonly ToolboxViewMode[] = ['flex', 'grid', 'table'];

export function ToolboxTab() {
    const tr = useUiTranslation();

    const [activeCategory, setActiveCategory] = useState<ToolboxCategoryKey>(() => (
        readSessionString(SESSION_VIEW_KEYS.toolboxCategory, TOOLBOX_CATEGORIES, 'all')
    ));
    const [viewMode, setViewMode] = useState<ToolboxViewMode>(() => (
        readSessionString(SESSION_VIEW_KEYS.toolboxView, TOOLBOX_VIEW_MODE_IDS, 'grid')
    ));
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedCommandKey, setSelectedCommandKey] = useState<string | null>(null);
    const [lastExecuted, setLastExecuted] = useState<{ name: string; shortcut?: string } | null>(null);

    useEffect(() => {
        writeSessionString(SESSION_VIEW_KEYS.toolboxCategory, activeCategory);
    }, [activeCategory]);

    useEffect(() => {
        writeSessionString(SESSION_VIEW_KEYS.toolboxView, viewMode);
    }, [viewMode]);

    useEffect(() => subscribeWorkspaceViewReset(() => {
        setActiveCategory('all');
        setViewMode('grid');
        setSearchQuery('');
        setSelectedCommandKey(null);
        setLastExecuted(null);
    }), []);

    const handleSelectCategory = useCallback((category: ToolboxCategoryKey) => {
        setActiveCategory((current) => (
            category !== 'all' && current === category ? 'all' : category
        ));
    }, []);

    const normalizedQuery = searchQuery.trim().toLowerCase();

    const visibleSections = useMemo(() => {
        const byCategory = activeCategory === 'all'
            ? TOOLBOX_SECTIONS
            : TOOLBOX_SECTIONS.filter((section) => section.category === activeCategory);

        if (!normalizedQuery) return byCategory;

        return byCategory
            .map((section) => {
                const sectionMatches = tr(section.category).toLowerCase().includes(normalizedQuery)
                    || section.category.toLowerCase().includes(normalizedQuery);
                const matchingItems = sectionMatches
                    ? section.items
                    : section.items.filter((item) => {
                        const shortcut = item.shortcutId ? getTerminalShortcutHint(item.shortcutId) : '';
                        const entry = item.shortcutId
                            ? TERMINAL_SHORTCUTS.find((candidate) => candidate.id === item.shortcutId)
                            : undefined;
                        const aliases = entry ? getSearchableShortcutAliases(entry) : [];
                        return (
                            item.name.toLowerCase().includes(normalizedQuery)
                            || tr(item.name).toLowerCase().includes(normalizedQuery)
                            || shortcut.toLowerCase().includes(normalizedQuery)
                            || aliases.some((alias) => alias.toLowerCase().includes(normalizedQuery))
                        );
                    });
                return { ...section, items: matchingItems };
            })
            .filter((section) => section.items.length > 0);
    }, [activeCategory, normalizedQuery, tr]);

    const flatVisibleCommands = useMemo(() => (
        visibleSections.flatMap((section) => (
            section.items.map((item) => ({
                category: section.category,
                categoryIcon: section.icon,
                item,
                key: `${section.category}:${item.name}`,
                shortcutHint: item.shortcutId ? getTerminalShortcutHint(item.shortcutId) : '',
            }))
        ))
    ), [visibleSections]);

    const { availableCount, lockedCount } = useMemo(() => {
        let available = 0;
        let locked = 0;
        for (const entry of flatVisibleCommands) {
            if (entry.item.disabled) locked += 1;
            else available += 1;
        }
        return { availableCount: available, lockedCount: locked };
    }, [flatVisibleCommands]);

    const executeCommand = useCallback((key: string, item: ToolboxCommandItem, shortcutHint: string) => {
        if (item.disabled) return;
        setSelectedCommandKey(key);
        if (item.shortcutId) {
            runTerminalShortcutAction(item.shortcutId);
            setLastExecuted({ name: item.name, shortcut: shortcutHint || undefined });
        }
    }, []);

    const activeCategoryLabel = activeCategory === 'all' ? tr('All') : tr(activeCategory);
    const activeViewLabel = TOOLBOX_VIEW_MODES.find((mode) => mode.id === viewMode)?.label ?? 'Grid';

    return (
        <div className="rtx-toolbox-tab" data-testid="toolbox-tab" data-view-mode={viewMode}>
            {/* History-style top filter & view toolbar */}
            <div
                className="rtx-toolbox-toolbar rtx-trade-view-bar"
                role="tablist"
                aria-label={tr('Toolbox categories')}
                data-dock-inner-header="true"
            >
                <div className="rtx-toolbox-toolbar__categories">
                    {TOOLBOX_CATEGORIES.map((category) => (
                        <button
                            key={category}
                            type="button"
                            role="tab"
                            aria-selected={activeCategory === category}
                            onClick={() => handleSelectCategory(category)}
                            className="rtx-toolbox-cat-btn rtx-trade-subtab-btn"
                        >
                            {category === 'all' ? tr('All') : tr(category)}
                        </button>
                    ))}
                </div>

                <div className="rtx-toolbox-toolbar__meta">
                    <div className="rtx-toolbox-search">
                        <span className="rtx-toolbox-search__icon" aria-hidden="true">
                            <Icon name="search" size="xs" />
                        </span>
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(event) => setSearchQuery(event.target.value)}
                            placeholder={tr('Filter commands…')}
                            aria-label={tr('Filter toolbox commands')}
                            className="rtx-toolbox-search__input"
                        />
                        {searchQuery ? (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                aria-label={tr('Clear filter')}
                                title={tr('Clear filter')}
                                className="rtx-toolbox-search__clear"
                            >
                                <Icon name="x-close" size="xs" />
                            </button>
                        ) : null}
                    </div>

                    <span className="rtx-toolbox-toolbar__count">
                        {flatVisibleCommands.length} {tr('commands')}
                    </span>

                    <div
                        className="rtx-toolbox-view-switch"
                        role="group"
                        aria-label={tr('Toolbox layout view')}
                    >
                        {TOOLBOX_VIEW_MODES.map((mode) => (
                            <button
                                key={mode.id}
                                type="button"
                                data-view-mode={mode.id}
                                aria-pressed={viewMode === mode.id}
                                title={tr(mode.title)}
                                aria-label={tr(mode.title)}
                                onClick={() => setViewMode(mode.id)}
                                className="rtx-toolbox-view-btn"
                            >
                                <Icon name={mode.icon} size="xs" />
                                <span className="rtx-toolbox-view-btn__label">{tr(mode.label)}</span>
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {/* Scrollable Body Area */}
            <div
                className={`rtx-toolbox-body scrollbar-thin scrollbar-thumb-zinc-700 ${viewMode === 'table' ? '' : 'rtx-toolbox-body--padded'}`}
            >
                {flatVisibleCommands.length === 0 ? (
                    <div className="rtx-toolbox-empty" role="status">
                        <span>{tr('No commands match the current filter')}</span>
                        <button
                            type="button"
                            onClick={() => {
                                setSearchQuery('');
                                setActiveCategory('all');
                            }}
                            className="rtx-toolbox-empty__reset"
                        >
                            {tr('Reset filters')}
                        </button>
                    </div>
                ) : viewMode === 'flex' ? (
                    <div className="rtx-toolbox-flex" data-testid="toolbox-view-flex">
                        {visibleSections.map((section) => (
                            <section key={section.category} className="rtx-toolbox-flex-group">
                                <div className="rtx-toolbox-flex-group__head">
                                    <h3 className="rtx-toolbox-section__title">
                                        <span className="rtx-toolbox-icon-slot" aria-hidden="true">
                                            <Icon name={section.icon} size="xs" />
                                        </span>
                                        <span className="rtx-toolbox-section__title-text">{tr(section.category)}</span>
                                    </h3>
                                    <span className="rtx-toolbox-section__count" aria-hidden="true">
                                        {section.items.length}
                                    </span>
                                </div>
                                <div className="rtx-toolbox-flex-list">
                                    {section.items.map((item) => {
                                        const key = `${section.category}:${item.name}`;
                                        const shortcutHint = item.shortcutId ? getTerminalShortcutHint(item.shortcutId) : '';
                                        const isSelected = selectedCommandKey === key && !item.disabled;
                                        return (
                                            <button
                                                key={key}
                                                type="button"
                                                disabled={item.disabled}
                                                aria-disabled={item.disabled || undefined}
                                                aria-description={tr(item.unavailableReason)}
                                                data-selected={isSelected || undefined}
                                                className="rtx-toolbox-row rtx-toolbox-flex-card"
                                                onClick={() => executeCommand(key, item, shortcutHint)}
                                                title={tr(item.unavailableReason || item.name)}
                                            >
                                                <span className="rtx-toolbox-row__main">
                                                    <span className="rtx-toolbox-icon-slot" aria-hidden="true">
                                                        <Icon name={item.icon} size="xs" />
                                                    </span>
                                                    <span className="rtx-toolbox-command-label">{tr(item.name)}</span>
                                                </span>
                                                {item.disabled ? (
                                                    <span className="rtx-toolbox-lock" aria-hidden="true">
                                                        <Icon name="lock" size="xs" />
                                                    </span>
                                                ) : shortcutHint ? (
                                                    <kbd className="rtx-toolbox-shortcut">{shortcutHint}</kbd>
                                                ) : null}
                                            </button>
                                        );
                                    })}
                                </div>
                            </section>
                        ))}
                    </div>
                ) : viewMode === 'grid' ? (
                    <div
                        className={`rtx-toolbox-grid ${visibleSections.length === 1 ? 'rtx-toolbox-grid--single' : ''}`}
                        data-testid="toolbox-view-grid"
                    >
                        {visibleSections.map((section) => (
                            <section key={section.category} className="rtx-toolbox-section">
                                <div className="rtx-toolbox-section__head">
                                    <h3 className="rtx-toolbox-section__title">
                                        <span className="rtx-toolbox-icon-slot" aria-hidden="true">
                                            <Icon name={section.icon} size="xs" />
                                        </span>
                                        <span className="rtx-toolbox-section__title-text">{tr(section.category)}</span>
                                    </h3>
                                    <span className="rtx-toolbox-section__count" aria-hidden="true">
                                        {section.items.length}
                                    </span>
                                </div>
                                <div className="rtx-toolbox-section__items">
                                    {section.items.map((item) => {
                                        const key = `${section.category}:${item.name}`;
                                        const shortcutHint = item.shortcutId ? getTerminalShortcutHint(item.shortcutId) : '';
                                        const isSelected = selectedCommandKey === key && !item.disabled;
                                        return (
                                            <button
                                                key={key}
                                                type="button"
                                                disabled={item.disabled}
                                                aria-disabled={item.disabled || undefined}
                                                aria-description={tr(item.unavailableReason)}
                                                data-selected={isSelected || undefined}
                                                className="rtx-toolbox-row rtx-toolbox-grid-row"
                                                onClick={() => executeCommand(key, item, shortcutHint)}
                                                title={tr(item.unavailableReason || item.name)}
                                            >
                                                <span className="rtx-toolbox-row__main">
                                                    <span className="rtx-toolbox-icon-slot" aria-hidden="true">
                                                        <Icon name={item.icon} size="xs" />
                                                    </span>
                                                    <span className="rtx-toolbox-command-label">{tr(item.name)}</span>
                                                </span>
                                                {item.disabled ? (
                                                    <span className="rtx-toolbox-lock" aria-hidden="true">
                                                        <Icon name="lock" size="xs" />
                                                    </span>
                                                ) : shortcutHint ? (
                                                    <kbd className="rtx-toolbox-shortcut">{shortcutHint}</kbd>
                                                ) : null}
                                            </button>
                                        );
                                    })}
                                </div>
                            </section>
                        ))}
                    </div>
                ) : (
                    <div className="rtx-toolbox-table-wrap" data-testid="toolbox-view-table">
                        <table className="rtx-toolbox-table" aria-rowcount={flatVisibleCommands.length + 1}>
                            <thead>
                                <tr>
                                    <th className="rtx-toolbox-col--command">{tr('Command')}</th>
                                    <th className="rtx-toolbox-col--category">{tr('Category')}</th>
                                    <th className="rtx-toolbox-col--shortcut">{tr('Shortcut')}</th>
                                    <th className="rtx-toolbox-col--status">{tr('Status')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {flatVisibleCommands.map((entry, index) => {
                                    const { item, key, category, shortcutHint } = entry;
                                    const isSelected = selectedCommandKey === key && !item.disabled;
                                    return (
                                        <tr
                                            key={key}
                                            aria-selected={isSelected}
                                            data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                                            data-disabled={item.disabled || undefined}
                                            className="rtx-toolbox-table-row"
                                            onClick={() => {
                                                if (!item.disabled) executeCommand(key, item, shortcutHint);
                                            }}
                                        >
                                            <td>
                                                <button
                                                    type="button"
                                                    disabled={item.disabled}
                                                    aria-disabled={item.disabled || undefined}
                                                    aria-description={tr(item.unavailableReason)}
                                                    data-selected={isSelected || undefined}
                                                    className="rtx-toolbox-row rtx-toolbox-table-btn"
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        executeCommand(key, item, shortcutHint);
                                                    }}
                                                    title={tr(item.unavailableReason || item.name)}
                                                >
                                                    <span className="rtx-toolbox-icon-slot" aria-hidden="true">
                                                        <Icon name={item.icon} size="xs" />
                                                    </span>
                                                    <span className="rtx-toolbox-command-label">{tr(item.name)}</span>
                                                    {!item.disabled && shortcutHint ? (
                                                        <span className="sr-only"> {shortcutHint}</span>
                                                    ) : null}
                                                </button>
                                            </td>
                                            <td className="rtx-toolbox-table-cell--category">{tr(category)}</td>
                                            <td className="rtx-toolbox-table-cell--shortcut">
                                                {item.disabled ? (
                                                    <span className="rtx-toolbox-lock" aria-hidden="true">
                                                        <Icon name="lock" size="xs" />
                                                    </span>
                                                ) : shortcutHint ? (
                                                    <kbd className="rtx-toolbox-shortcut">{shortcutHint}</kbd>
                                                ) : (
                                                    '—'
                                                )}
                                            </td>
                                            <td className="rtx-toolbox-table-cell--status">
                                                {item.disabled ? (
                                                    <span className="rtx-toolbox-status-text rtx-toolbox-status-text--locked">
                                                        {tr('Locked')}
                                                    </span>
                                                ) : (
                                                    <span className="rtx-toolbox-status-text rtx-toolbox-status-text--ready">
                                                        {tr('Available')}
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* History-style fixed bottom summary bar */}
            <div className="rtx-toolbox-summary-bar" role="group" aria-label={tr('Toolbox summary')}>
                <div className="rtx-toolbox-summary-bar__metrics">
                    <span className="rtx-toolbox-summary-bar__status-icon" aria-hidden="true">
                        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                            <circle cx="6" cy="6" r="4.5" stroke="currentColor" />
                            <path d="M3.5 6h5" stroke="currentColor" />
                        </svg>
                    </span>
                    <span className="rtx-toolbox-summary-bar__metric">
                        <span>{tr('Category')}:</span>
                        <span>{activeCategoryLabel}</span>
                    </span>
                    <span className="rtx-toolbox-summary-bar__metric">
                        <span>{tr('View')}:</span>
                        <span>{tr(activeViewLabel)}</span>
                    </span>
                    <span className="rtx-toolbox-summary-bar__metric">
                        <span>{tr('Available')}:</span>
                        <span>{availableCount}</span>
                    </span>
                    <span className="rtx-toolbox-summary-bar__metric">
                        <span>{tr('Locked')}:</span>
                        <span>{lockedCount}</span>
                    </span>
                </div>
                <span className="rtx-toolbox-summary-bar__hint">
                    {lastExecuted
                        ? `${tr('Executed')}: ${tr(lastExecuted.name)}${lastExecuted.shortcut ? ` (${lastExecuted.shortcut})` : ''}`
                        : tr('Click any command or press its shortcut')}
                </span>
            </div>
        </div>
    );
}
