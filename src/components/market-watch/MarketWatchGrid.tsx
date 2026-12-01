import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MarketWatchLastPrice } from '../../hooks/useLastMarketWatchQuotes';
import type { ContextMenuItemConfig } from '../ui/ContextMenu';
import {
  MARKET_WATCH_COLUMN_HEADERS,
  type MarketWatchColumnId,
  type MarketWatchOptions,
  type MarketWatchSortMode,
} from '../../utils/marketWatchView';
import { normalizeSymbol } from './marketWatchPanelModel';
import { MarketWatchRow } from './MarketWatchRow';

type Translate = (source: string, values?: Record<string, unknown>) => string;

interface MarketWatchGridProps {
  actionableSymbolSet: ReadonlySet<string>;
  chartOpenableSymbolSet: ReadonlySet<string>;
  /** Broker catalog price digits by normalized symbol (rows without published digits are absent). */
  catalogPriceDigits?: ReadonlyMap<string, number>;
  closedDailyChanges: ReadonlyMap<string, number>;
  columns: readonly MarketWatchColumnId[];
  getContextMenuItems: (symbol: string) => ContextMenuItemConfig[];
  getInstrumentSources?: (symbol: string) => readonly unknown[];
  footer?: ReactNode;
  isSymbolListLoading: boolean;
  lastPrices: ReadonlyMap<string, MarketWatchLastPrice>;
  liveQuoteSymbolSet: ReadonlySet<string>;
  marketWatchOptions: MarketWatchOptions;
  /**
   * Rows drawn in full (visible rows plus overscan). Other rows render as placeholders with the
   * same height and ref. null/undefined: draw every row in full.
   */
  fullRowSymbolSet?: ReadonlySet<string> | null;
  marketWatchRowRefCallbacks: ReadonlyMap<string, (node: HTMLTableRowElement | null) => void>;
  marketWatchSelectionSymbol: string;
  onContextSelect: (symbol: string) => void;
  onShowAll: () => void;
  onSymbolSelect: (symbol: string) => void;
  quoteEligibleSymbols: readonly string[];
  rows: readonly string[];
  setMarketWatchViewportRef: (node: HTMLElement | null) => void;
  setSortMode: (mode: MarketWatchSortMode) => void;
  sortMode: MarketWatchSortMode;
  showRows?: boolean;
  translate: Translate;
}

/** Responsive Market Watch grid, including row visibility binding and theme state. */
export const MarketWatchGrid = ({
  actionableSymbolSet,
  chartOpenableSymbolSet,
  catalogPriceDigits,
  closedDailyChanges,
  columns,
  getContextMenuItems,
  getInstrumentSources,
  footer,
  isSymbolListLoading,
  lastPrices,
  liveQuoteSymbolSet,
  marketWatchOptions,
  fullRowSymbolSet = null,
  marketWatchRowRefCallbacks,
  marketWatchSelectionSymbol,
  onContextSelect,
  onShowAll,
  onSymbolSelect,
  quoteEligibleSymbols,
  rows,
  setMarketWatchViewportRef,
  setSortMode,
  sortMode,
  showRows = true,
  translate,
}: MarketWatchGridProps) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [panelWidth, setPanelWidth] = useState(0);
  const [isLightSkin, setIsLightSkin] = useState(false);

  // Row handlers keep a fixed identity (so memoized rows do not re-render when the panel does)
  // and read the latest props at event time.
  const latestRef = useRef({ actionableSymbolSet, getContextMenuItems, onContextSelect, onSymbolSelect });
  useLayoutEffect(() => {
    latestRef.current = { actionableSymbolSet, getContextMenuItems, onContextSelect, onSymbolSelect };
  });
  const handleSymbolClick = useCallback((symbol: string) => latestRef.current.onSymbolSelect(symbol), []);
  const handleSymbolContextSelect = useCallback((symbol: string) => latestRef.current.onContextSelect(symbol), []);
  const handleSymbolDoubleClick = useCallback((symbol: string) => {
    if (latestRef.current.actionableSymbolSet.has(symbol)) {
      window.dispatchEvent(new CustomEvent('openOrderDialog', { detail: { symbol } }));
    }
  }, []);
  const buildContextMenuItems = useCallback(
    (symbol: string) => latestRef.current.getContextMenuItems(symbol),
    [],
  );

  const bindViewport = useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node;
    setMarketWatchViewportRef(node);
  }, [setMarketWatchViewportRef]);

  useEffect(() => {
    const ownerDocument = containerRef.current?.ownerDocument;
    if (!ownerDocument) return;
    const releaseRowFocus = (event: PointerEvent) => {
      const focused = ownerDocument.activeElement;
      if (!(focused instanceof HTMLElement)
        || !focused.classList.contains('rtx-market-watch__row')
        || !containerRef.current?.contains(focused)
        || !(event.target instanceof Node)
        || focused.contains(event.target)) return;
      // Canvas tools can prevent the normal pointer focus transfer. Release
      // just this list's row before those handlers run, retaining its symbol.
      focused.blur();
    };
    ownerDocument.addEventListener('pointerdown', releaseRowFocus, true);
    return () => ownerDocument.removeEventListener('pointerdown', releaseRowFocus, true);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const update = () => setIsLightSkin(root.classList.contains('rtx-skin-untitled-light'));
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const readWidth = () => {
      // Measure outer border-box width (offsetWidth) rather than contentRect so
      // vertical scrollbar appearance/disappearance when closing Navigator
      // cannot toggle column-width breakpoints and cause a brief shrink jump.
      const nextWidth = Math.round(element.offsetWidth);
      if (nextWidth > 0) {
        setPanelWidth((prev) => (prev === nextWidth ? prev : nextWidth));
      }
    };
    readWidth();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const measured = Math.round(
        element.offsetWidth
        || entry?.borderBoxSize?.[0]?.inlineSize
        || entry?.contentRect?.width
        || 0,
      );
      if (measured > 0) {
        setPanelWidth((prev) => (prev === measured ? prev : measured));
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const columnHeaders = MARKET_WATCH_COLUMN_HEADERS;
  const hasSeparateDailyChangePrice = columns.includes('dailyChangePrice');
  const showInlineLiveChangeActualValue = marketWatchOptions.showLiveChangeActualValue && !hasSeparateDailyChangePrice;
  const isLaptopViewport = typeof window !== 'undefined'
    && (window.innerWidth <= 1720 || window.innerHeight <= 920 || (panelWidth > 0 && panelWidth <= 260));
  const columnWidths = useMemo<Partial<Record<MarketWatchColumnId, number>>>(() => ({
    symbol: isLaptopViewport ? 86 : 78,
    bid: showInlineLiveChangeActualValue ? 58 : 74,
    ask: showInlineLiveChangeActualValue ? 58 : 74,
    last: 80,
    high: 80,
    low: 80,
    volume: 76,
    spread: 64,
    time: marketWatchOptions.showMilliseconds ? 104 : 82,
    dailyChange: showInlineLiveChangeActualValue ? (isLaptopViewport ? 88 : 96) : 76,
    dailyChangePrice: 76,
    source: 110,
    accruedInterest: 102,
    initialMargin: 94,
    maintenanceMargin: 118,
    initialBuyMargin: 112,
    initialSellMargin: 112,
    settlementPrice: 102,
    dealsVolume: 92,
    openInterest: 92,
    averageWeightedPrice: 138,
    theoreticalPrice: 106,
  }), [isLaptopViewport, marketWatchOptions.showMilliseconds, showInlineLiveChangeActualValue]);
  const compactColumnWidths = useMemo<Partial<Record<MarketWatchColumnId, number>>>(() => ({
    symbol: 70,
    bid: showInlineLiveChangeActualValue ? 58 : 62,
    ask: showInlineLiveChangeActualValue ? 58 : 62,
    last: 64,
    high: 64,
    low: 64,
    volume: 64,
    spread: 50,
    time: marketWatchOptions.showMilliseconds ? 92 : 70,
    dailyChange: showInlineLiveChangeActualValue ? 86 : 54,
    dailyChangePrice: 62,
    source: 86,
    accruedInterest: 84,
    initialMargin: 78,
    maintenanceMargin: 96,
    initialBuyMargin: 92,
    initialSellMargin: 92,
    settlementPrice: 84,
    dealsVolume: 76,
    openInterest: 76,
    averageWeightedPrice: 108,
    theoreticalPrice: 88,
  }), [marketWatchOptions.showMilliseconds, showInlineLiveChangeActualValue]);
  const totalBaseColumnWidth = Math.max(
    1,
    columns.reduce((total, column) => total + (columnWidths[column] ?? 82), 0),
  );
  const autoArrangeMinimumWidth = Math.max(
    1,
    columns.reduce((total, column) => total + (compactColumnWidths[column] ?? 68), 0),
  );
  const tableMinimumWidth = 118 + columns.reduce(
    (total, column) => total + (column === 'symbol' ? 0 : (columnWidths[column] ?? 82)),
    0,
  );
  const effectiveTableMinWidth = marketWatchOptions.autoArrange
    ? autoArrangeMinimumWidth
    : tableMinimumWidth;
  const isHorizontalOverflow = panelWidth > 0 && panelWidth < effectiveTableMinWidth;

  return (
    <div
      ref={containerRef}
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
      className="rtx-market-watch__table"
    >
      {showRows && (
        <div
          ref={bindViewport}
          style={{
            flex: '0 1 auto',
            overflowY: 'auto',
            overflowX: 'auto',
            minWidth: 0,
            minHeight: 0,
          }}
          className="rtx-market-watch__table-scroll mw-scrollbar"
        >
          {rows.length === 0 ? (
        isSymbolListLoading ? (
          <div
            className="rtx-market-watch__loading-skeleton"
            style={{
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              minHeight: 0,
              minWidth: 220,
              width: '100%',
            }}
          >
            <div
              aria-hidden="true"
              style={{
                display: 'grid',
                gridTemplateColumns: '1.2fr 1fr 1fr 1.1fr',
                gap: 6,
                padding: '0 6px',
                height: 24,
                alignItems: 'center',
                borderBottom: '1px solid var(--border-primary, rgba(148, 163, 184, 0.14))',
                background: 'var(--bg-secondary, rgba(255, 255, 255, 0.02))',
                fontSize: 11,
                color: 'var(--text-secondary, #64748b)',
              }}
            >
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{translate(columnHeaders.symbol)}</span>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }}>{translate(columnHeaders.bid)}</span>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }}>{translate(columnHeaders.ask)}</span>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }}>{translate(columnHeaders.dailyChange)}</span>
            </div>
            <div aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', padding: '4px 0' }}>
              {[56, 68, 52, 64, 58, 60].map((symbolWidth, idx) => (
                <div
                  key={idx}
                  className="animate-pulse"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1.2fr 1fr 1fr 1.1fr',
                    gap: 8,
                    padding: '6px 8px',
                    alignItems: 'center',
                    borderBottom: '1px solid rgba(148, 163, 184, 0.06)',
                    animationDelay: `${idx * 90}ms`,
                  }}
                >
                  <span style={{ height: 10, width: `${symbolWidth}%`, borderRadius: 3, background: 'rgba(148, 163, 184, 0.16)' }} />
                  <span style={{ height: 10, width: '72%', margin: '0 auto', borderRadius: 3, background: 'rgba(148, 163, 184, 0.12)' }} />
                  <span style={{ height: 10, width: '72%', margin: '0 auto', borderRadius: 3, background: 'rgba(148, 163, 184, 0.12)' }} />
                  <span style={{ height: 10, width: '64%', marginLeft: 'auto', borderRadius: 3, background: 'rgba(148, 163, 184, 0.12)' }} />
                </div>
              ))}
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                padding: '10px 8px',
                color: 'var(--text-secondary, #64748b)',
              }}
            >
              <span
                aria-hidden="true"
                className="animate-spin"
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: '50%',
                  border: '1.75px solid currentColor',
                  borderTopColor: 'transparent',
                  flexShrink: 0,
                }}
              />
              <span className="rtx-market-watch__empty-text" style={{ fontSize: 11, color: 'var(--text-secondary, #64748b)' }}>
                {translate('Loading symbols...')}
              </span>
            </div>
          </div>
        ) : (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 72,
            gap: 8,
            color: '#222226',
          }}>
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.4 }}>
              <line x1="18" y1="20" x2="18" y2="10" />
              <line x1="12" y1="20" x2="12" y2="4" />
              <line x1="6" y1="20" x2="6" y2="14" />
            </svg>
            <span className="rtx-market-watch__empty-text" style={{ fontSize: 11, color: '#50505a' }}>
              {translate('No live symbols')}
            </span>
            {quoteEligibleSymbols.length > 0 && (
              <button
                type="button"
                onClick={onShowAll}
                style={{
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: 3,
                  background: 'rgba(255,255,255,0.04)',
                  color: 'var(--rtx-light-text-muted, #808088)',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  fontSize: 10,
                  padding: '4px 8px',
                }}
              >
                {translate('Show all symbols')}
              </button>
            )}
          </div>
        )
      ) : (
        <table
          className={`rtx-market-watch__grid${marketWatchOptions.showGrid ? ' rtx-market-watch__grid--lines' : ''}`}
          data-wide={panelWidth >= 320 ? 'true' : undefined}
          data-compact={panelWidth > 0 && panelWidth <= 265 ? 'true' : undefined}
          data-horizontal-scroll={isHorizontalOverflow ? 'true' : undefined}
          style={{
            width: '100%',
            minWidth: effectiveTableMinWidth,
            borderCollapse: 'collapse',
            tableLayout: 'fixed',
          }}
        >
          <colgroup>
            {columns.map((column) => {
              const baseWidth = isHorizontalOverflow
                ? (compactColumnWidths[column] ?? 68)
                : (columnWidths[column] ?? 82);
              const totalWidth = isHorizontalOverflow
                ? autoArrangeMinimumWidth
                : totalBaseColumnWidth;
              const style = marketWatchOptions.autoArrange
                ? { width: `${((baseWidth / totalWidth) * 100).toFixed(2)}%` }
                : column === 'symbol'
                  ? undefined
                  : {
                    width: panelWidth > tableMinimumWidth
                      ? Math.round((columnWidths[column] ?? 82) * (panelWidth / tableMinimumWidth))
                      : (columnWidths[column] ?? 82),
                  };
              return <col key={column} style={style} />;
            })}
          </colgroup>
          <thead>
            <tr style={{ borderBottom: 'none' }}>
              {columns.map((column) => {
                const sortableMode: MarketWatchSortMode = column === 'symbol'
                  ? 'symbol'
                  : column === 'dailyChange'
                    ? (sortMode === 'gainers' ? 'losers' : 'gainers')
                    : column === 'dailyChangePrice' ? (sortMode === 'change-desc' ? 'change-asc' : 'change-desc')
                    : column === 'volume' ? 'volume' : null;
                const isSortable = column === 'symbol' || column === 'dailyChange' || column === 'dailyChangePrice' || column === 'volume';
                const isSorted = (column === 'symbol' && sortMode === 'symbol')
                  || (column === 'volume' && sortMode === 'volume')
                  || (column === 'dailyChange' && (sortMode === 'gainers' || sortMode === 'losers'));
                const amountSorted = column === 'dailyChangePrice' && (sortMode === 'change-asc' || sortMode === 'change-desc');
                return (
                  <th
                    key={column}
                    className={`rtx-market-watch__column-heading${column === 'symbol' || column === 'bid' || column === 'ask' ? ` rtx-market-watch__column-heading--${column}` : ''}`}
                    onClick={isSortable ? () => setSortMode(sortableMode) : undefined}
                    onKeyDown={isSortable ? (event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      setSortMode(sortableMode);
                    } : undefined}
                    tabIndex={isSortable ? 0 : undefined}
                    title={isSortable ? translate('Sort by {{value0}}', { value0: columnHeaders[column] }) : undefined}
                    aria-sort={isSorted || amountSorted
                      ? (sortMode === 'gainers' || sortMode === 'change-desc' || sortMode === 'volume' ? 'descending' : 'ascending')
                      : 'none'}
                    style={{
                      textAlign: column === 'symbol' || column === 'source'
                        ? 'left'
                        : 'right',
                      padding: '0 5px',
                      fontSize: 12,
                      fontWeight: 400,
                      lineHeight: '23px',
                      color: 'var(--text-primary)',
                      letterSpacing: 'normal',
                      background: 'var(--bg-secondary)',
                      position: 'sticky',
                      top: 0,
                      zIndex: 10,
                      textTransform: 'none',
                      whiteSpace: 'nowrap',
                      cursor: isSortable ? 'pointer' : 'default',
                    }}
                  >
                    {translate(columnHeaders[column])}
                    {(isSorted || amountSorted) && (
                      <span
                        className="rtx-market-watch__sort-arrow"
                        aria-hidden="true"
                        data-descending={sortMode === 'gainers' || sortMode === 'change-desc' || sortMode === 'volume'}
                      />
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((symbol) => (
              fullRowSymbolSet && !fullRowSymbolSet.has(symbol) && symbol !== marketWatchSelectionSymbol ? (
                // Off-screen row: same height and ref (so visibility tracking and scrollIntoView
                // keep working), but no tick/metadata subscriptions and no cells to render.
                <tr
                  key={symbol}
                  ref={marketWatchRowRefCallbacks.get(symbol)}
                  aria-hidden="true"
                  data-rtx-market-watch-placeholder=""
                  style={{ height: 20 }}
                >
                  <td colSpan={Math.max(1, columns.length)} style={{ padding: 0, border: 'none' }} />
                </tr>
              ) : (
              <MarketWatchRow
                key={symbol}
                symbol={symbol}
                isSelected={symbol === marketWatchSelectionSymbol}
                isLive={liveQuoteSymbolSet.has(symbol)}
                isChartOpenable={chartOpenableSymbolSet.has(symbol)}
                onSymbolClick={handleSymbolClick}
                onSymbolContextSelect={handleSymbolContextSelect}
                onSymbolDoubleClick={handleSymbolDoubleClick}
                getContextMenuItems={buildContextMenuItems}
                columns={columns}
                showMilliseconds={marketWatchOptions.showMilliseconds}
                showLiveChangeActualValue={marketWatchOptions.showLiveChangeActualValue}
                isLightSkin={isLightSkin}
                closedDailyChange={closedDailyChanges.get(symbol)}
                lastPrice={lastPrices.get(symbol)}
                getInstrumentSources={getInstrumentSources}
                catalogPriceDigits={catalogPriceDigits?.get(normalizeSymbol(symbol)) ?? null}
                symbolUniverse={quoteEligibleSymbols}
                rowRef={marketWatchRowRefCallbacks.get(symbol)}
              />
              )
            ))}
          </tbody>
        </table>
      )}
        </div>
      )}
      {(!showRows || (!isSymbolListLoading && (rows.length > 0 || quoteEligibleSymbols.length > 0))) && footer}
    </div>
  );
};
