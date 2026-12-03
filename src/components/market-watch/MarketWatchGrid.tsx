import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import type { MarketWatchLastPrice } from '../../hooks/useLastMarketWatchQuotes';
import {
  isShortcutInput,
  isShortcutLocalScope,
  isShortcutOverlay,
} from '../../services/keyboardShortcutManager';
import { ContextMenu, type ContextMenuItemConfig } from '../ui/ContextMenu';
import {
  MARKET_WATCH_COLUMN_HEADERS,
  type MarketWatchColumnId,
  type MarketWatchOptions,
  type MarketWatchSortMode,
} from '../../utils/marketWatchView';
import { normalizeSymbol } from './marketWatchPanelModel';
import { MarketWatchRow } from './MarketWatchRow';

type Translate = (source: string, values?: Record<string, unknown>) => string;

export const MARKET_WATCH_ROW_HEIGHT = 20;
export const MARKET_WATCH_ROW_OVERSCAN = 10;
export const MARKET_WATCH_FALLBACK_VIEWPORT_HEIGHT = 360;

const CONTAINER_VISIBLE_STYLE: CSSProperties = {
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};
const CONTAINER_HIDDEN_STYLE: CSSProperties = {
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  display: 'none',
  flexDirection: 'column',
  overflow: 'hidden',
};
const VIEWPORT_VISIBLE_STYLE: CSSProperties = {
  flex: '0 1 auto',
  overflowY: 'auto',
  overflowX: 'auto',
  minWidth: 0,
  minHeight: 0,
};
const VIEWPORT_HIDDEN_STYLE: CSSProperties = {
  flex: '0 1 auto',
  display: 'none',
  overflowY: 'auto',
  overflowX: 'auto',
  minWidth: 0,
  minHeight: 0,
};
const SPACER_TD_STYLE: CSSProperties = { padding: 0, border: 'none' };
const THEAD_ROW_STYLE: CSSProperties = { borderBottom: 'none' };
const TH_BASE_STYLE: CSSProperties = {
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
};
const TH_LEFT_DEFAULT_STYLE: CSSProperties = { ...TH_BASE_STYLE, textAlign: 'left', cursor: 'default' };
const TH_LEFT_POINTER_STYLE: CSSProperties = { ...TH_BASE_STYLE, textAlign: 'left', cursor: 'pointer' };
const TH_RIGHT_DEFAULT_STYLE: CSSProperties = { ...TH_BASE_STYLE, textAlign: 'right', cursor: 'default' };
const TH_RIGHT_POINTER_STYLE: CSSProperties = { ...TH_BASE_STYLE, textAlign: 'right', cursor: 'pointer' };
const EMPTY_WRAPPER_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 72,
  gap: 8,
  color: '#222226',
};
const EMPTY_TEXT_STYLE: CSSProperties = { fontSize: 11, color: '#50505a' };
const SHOW_ALL_BTN_STYLE: CSSProperties = {
  border: '1px solid rgba(255,255,255,0.12)',
  borderRadius: 3,
  background: 'rgba(255,255,255,0.04)',
  color: 'var(--rtx-light-text-muted, #808088)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 10,
  padding: '4px 8px',
};
const EMPTY_ICON_SVG = (
  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.4 }}>
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
  </svg>
);

const computeRowWindow = (scrollTop: number, viewportHeight: number, totalRows: number) => {
  if (totalRows <= 0) {
    return { startIndex: 0, endIndex: 0, topSpacerHeight: 0, bottomSpacerHeight: 0 };
  }
  const safeHeight = viewportHeight > 0 ? viewportHeight : MARKET_WATCH_FALLBACK_VIEWPORT_HEIGHT;
  const maxScrollTop = Math.max(0, totalRows * MARKET_WATCH_ROW_HEIGHT - safeHeight);
  const effectiveScrollTop = Math.min(Math.max(0, scrollTop), maxScrollTop);
  const startIndex = Math.max(
    0,
    Math.floor(effectiveScrollTop / MARKET_WATCH_ROW_HEIGHT) - MARKET_WATCH_ROW_OVERSCAN,
  );
  const endIndex = Math.min(
    totalRows,
    Math.ceil((effectiveScrollTop + safeHeight) / MARKET_WATCH_ROW_HEIGHT) + MARKET_WATCH_ROW_OVERSCAN,
  );
  return {
    startIndex,
    endIndex,
    topSpacerHeight: startIndex * MARKET_WATCH_ROW_HEIGHT,
    bottomSpacerHeight: (totalRows - endIndex) * MARKET_WATCH_ROW_HEIGHT,
  };
};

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
  hidden?: boolean;
  isSymbolListLoading: boolean;
  lastPrices: ReadonlyMap<string, MarketWatchLastPrice>;
  liveQuoteSymbolSet: ReadonlySet<string>;
  marketWatchOptions: MarketWatchOptions;
  marketWatchRowRefCallbacks: ReadonlyMap<string, (node: HTMLTableRowElement | null) => void>;
  marketWatchSelectionSymbol: string;
  onContextSelect: (symbol: string) => void;
  onShowAll: () => void;
  onSymbolSelect: (symbol: string) => void;
  panelHidden?: boolean;
  quoteEligibleSymbols: readonly string[];
  rows: readonly string[];
  setMarketWatchViewportRef: (node: HTMLElement | null) => void;
  setSortMode: (mode: MarketWatchSortMode) => void;
  sortMode: MarketWatchSortMode;
  showRows?: boolean;
  translate: Translate;
}

/** Responsive Market Watch grid, including row visibility binding and theme state. */
export const MarketWatchGrid = memo(({
  actionableSymbolSet,
  chartOpenableSymbolSet,
  catalogPriceDigits,
  closedDailyChanges,
  columns,
  getContextMenuItems,
  getInstrumentSources,
  footer,
  hidden,
  isSymbolListLoading,
  lastPrices,
  liveQuoteSymbolSet,
  marketWatchOptions,
  marketWatchRowRefCallbacks,
  marketWatchSelectionSymbol,
  onContextSelect,
  onShowAll,
  onSymbolSelect,
  panelHidden = false,
  quoteEligibleSymbols,
  rows,
  setMarketWatchViewportRef,
  setSortMode,
  sortMode,
  showRows = true,
  translate,
}: MarketWatchGridProps) => {
  const rowsHidden = hidden ?? !showRows;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const tbodyRef = useRef<HTMLTableSectionElement | null>(null);
  const pendingFocusSymbolRef = useRef<string | null>(null);
  const totalRowsRef = useRef(rows.length);
  const lastScrollTopRef = useRef(0);
  const [panelWidth, setPanelWidth] = useState(0);
  const [isLightSkin, setIsLightSkin] = useState(false);
  const [viewportMetrics, setViewportMetrics] = useState({
    scrollTop: 0,
    height: MARKET_WATCH_FALLBACK_VIEWPORT_HEIGHT,
  });
  const [contextMenuState, setContextMenuState] = useState<{
    position: { x: number; y: number };
    items: ContextMenuItemConfig[];
  } | null>(null);

  // Row handlers keep a fixed identity (so memoized rows do not re-render when the panel does)
  // and read the latest props at event time.
  const latestRef = useRef({ actionableSymbolSet, getContextMenuItems, onContextSelect, onSymbolSelect });
  useLayoutEffect(() => {
    latestRef.current = { actionableSymbolSet, getContextMenuItems, onContextSelect, onSymbolSelect };
    totalRowsRef.current = rows.length;
  });
  const handleSymbolClick = useCallback((symbol: string) => latestRef.current.onSymbolSelect(symbol), []);
  const handleSymbolContextMenu = useCallback((symbol: string, event: ReactMouseEvent<HTMLTableRowElement>) => {
    event.preventDefault();
    latestRef.current.onContextSelect(symbol);
    setContextMenuState({
      position: { x: event.clientX, y: event.clientY },
      items: latestRef.current.getContextMenuItems(symbol),
    });
  }, []);
  const closeContextMenu = useCallback(() => setContextMenuState(null), []);
  const handleSymbolDoubleClick = useCallback((symbol: string) => {
    if (latestRef.current.actionableSymbolSet.has(symbol)) {
      window.dispatchEvent(new CustomEvent('openOrderDialog', { detail: { symbol } }));
    }
  }, []);

  const bindViewport = useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node;
    setMarketWatchViewportRef(node);
  }, [setMarketWatchViewportRef]);

  const syncViewportWindow = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const nextScrollTop = Math.max(0, node.scrollTop);
    lastScrollTopRef.current = nextScrollTop;
    const measuredHeight = node.clientHeight;
    setViewportMetrics((current) => {
      const nextHeight = measuredHeight > 0 ? measuredHeight : current.height;
      if (current.scrollTop === nextScrollTop && current.height === nextHeight) return current;
      const prevWindow = computeRowWindow(current.scrollTop, current.height, totalRowsRef.current);
      const nextWindow = computeRowWindow(nextScrollTop, nextHeight, totalRowsRef.current);
      if (
        prevWindow.startIndex === nextWindow.startIndex
        && prevWindow.endIndex === nextWindow.endIndex
        && current.height === nextHeight
      ) {
        return current;
      }
      return { scrollTop: nextScrollTop, height: nextHeight };
    });
  }, []);

  const handleViewportScroll = useCallback(() => {
    syncViewportWindow(viewportRef.current);
  }, [syncViewportWindow]);

  const handleGridKeyDown = useCallback((event: ReactKeyboardEvent<HTMLTableSectionElement>) => {
    if (rowsHidden || panelHidden || contextMenuState || rows.length === 0) return;
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    if (isShortcutInput(event.nativeEvent) || isShortcutLocalScope(event.nativeEvent) || isShortcutOverlay(event.nativeEvent)) return;

    const targetRow = event.target instanceof Element
      ? event.target.closest<HTMLTableRowElement>('tr.rtx-market-watch__row')
      : null;
    if (!targetRow) return;

    event.preventDefault();
    event.stopPropagation();

    const anchorSymbol = targetRow.dataset.symbol ?? marketWatchSelectionSymbol;
    const currentIndex = rows.indexOf(anchorSymbol);
    let targetIndex: number;
    if (event.key === 'ArrowDown') {
      targetIndex = currentIndex >= 0 ? Math.min(currentIndex + 1, rows.length - 1) : 0;
    } else if (event.key === 'ArrowUp') {
      targetIndex = currentIndex >= 0 ? Math.max(currentIndex - 1, 0) : rows.length - 1;
    } else if (event.key === 'Home') {
      targetIndex = 0;
    } else {
      targetIndex = rows.length - 1;
    }

    const nextSymbol = rows[targetIndex];
    if (!nextSymbol || nextSymbol === anchorSymbol) return;

    const viewport = viewportRef.current;
    if (viewport && viewport.clientHeight > 0) {
      const rowTop = targetIndex * MARKET_WATCH_ROW_HEIGHT;
      const rowBottom = rowTop + MARKET_WATCH_ROW_HEIGHT;
      if (rowTop < viewport.scrollTop) {
        viewport.scrollTop = rowTop;
        syncViewportWindow(viewport);
      } else if (rowBottom > viewport.scrollTop + viewport.clientHeight) {
        viewport.scrollTop = rowBottom - viewport.clientHeight;
        syncViewportWindow(viewport);
      }
    }

    pendingFocusSymbolRef.current = nextSymbol;
    latestRef.current.onSymbolSelect(nextSymbol);
  }, [contextMenuState, marketWatchSelectionSymbol, panelHidden, rows, rowsHidden, syncViewportWindow]);

  useLayoutEffect(() => {
    if (rowsHidden || panelHidden) return undefined;
    const node = viewportRef.current;
    if (!node) return undefined;
    if (lastScrollTopRef.current > 0 && node.scrollTop !== lastScrollTopRef.current) {
      node.scrollTop = lastScrollTopRef.current;
    }
    syncViewportWindow(node);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => syncViewportWindow(node));
    observer.observe(node);
    return () => observer.disconnect();
  }, [panelHidden, rows.length, rowsHidden, syncViewportWindow]);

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

  const rowWindow = useMemo(
    () => computeRowWindow(viewportMetrics.scrollTop, viewportMetrics.height, rows.length),
    [rows.length, viewportMetrics.height, viewportMetrics.scrollTop],
  );
  const windowedRows = useMemo(
    () => rows.slice(rowWindow.startIndex, rowWindow.endIndex),
    [rowWindow.endIndex, rowWindow.startIndex, rows],
  );

  useLayoutEffect(() => {
    const symbolToFocus = pendingFocusSymbolRef.current;
    if (!symbolToFocus || rowsHidden || panelHidden) return;
    const rowList = tbodyRef.current?.rows;
    if (!rowList) return;
    for (let i = 0; i < rowList.length; i += 1) {
      const row = rowList[i];
      if (row.dataset.symbol === symbolToFocus) {
        pendingFocusSymbolRef.current = null;
        row.focus({ preventScroll: true });
        break;
      }
    }
  }, [marketWatchSelectionSymbol, panelHidden, rowsHidden, windowedRows]);

  const tableStyle = useMemo<CSSProperties>(() => ({
    width: '100%',
    minWidth: effectiveTableMinWidth,
    borderCollapse: 'collapse',
    tableLayout: 'fixed',
  }), [effectiveTableMinWidth]);

  const tableColgroup = useMemo(() => (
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
  ), [
    autoArrangeMinimumWidth,
    columnWidths,
    columns,
    compactColumnWidths,
    isHorizontalOverflow,
    marketWatchOptions.autoArrange,
    panelWidth,
    tableMinimumWidth,
    totalBaseColumnWidth,
  ]);

  const tableHead = useMemo(() => (
    <thead>
      <tr style={THEAD_ROW_STYLE}>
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
          const isLeftAligned = column === 'symbol' || column === 'source';
          const thStyle = isLeftAligned
            ? (isSortable ? TH_LEFT_POINTER_STYLE : TH_LEFT_DEFAULT_STYLE)
            : (isSortable ? TH_RIGHT_POINTER_STYLE : TH_RIGHT_DEFAULT_STYLE);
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
              style={thStyle}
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
  ), [columnHeaders, columns, setSortMode, sortMode, translate]);

  return (
    <div
      ref={containerRef}
      hidden={panelHidden}
      style={panelHidden ? CONTAINER_HIDDEN_STYLE : CONTAINER_VISIBLE_STYLE}
      className="rtx-market-watch__table"
    >
      <div
        ref={bindViewport}
        hidden={rowsHidden}
        onScroll={handleViewportScroll}
        style={rowsHidden ? VIEWPORT_HIDDEN_STYLE : VIEWPORT_VISIBLE_STYLE}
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
          <div style={EMPTY_WRAPPER_STYLE}>
            {EMPTY_ICON_SVG}
            <span className="rtx-market-watch__empty-text" style={EMPTY_TEXT_STYLE}>
              {translate('No live symbols')}
            </span>
            {quoteEligibleSymbols.length > 0 && (
              <button
                type="button"
                onClick={onShowAll}
                style={SHOW_ALL_BTN_STYLE}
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
          style={tableStyle}
        >
          {tableColgroup}
          {tableHead}
          <tbody ref={tbodyRef} onKeyDown={handleGridKeyDown}>
            {rowWindow.topSpacerHeight > 0 && (
              <tr
                aria-hidden="true"
                data-rtx-spacer="top"
                style={{
                  height: rowWindow.topSpacerHeight,
                  '--rtx-spacer-height': `${rowWindow.topSpacerHeight}px`,
                } as CSSProperties}
              >
                <td colSpan={Math.max(1, columns.length)} style={SPACER_TD_STYLE} />
              </tr>
            )}
            {windowedRows.map((symbol, sliceIndex) => {
              const rowIndex = rowWindow.startIndex + sliceIndex;
              return (
                <MarketWatchRow
                  key={symbol}
                  symbol={symbol}
                  rowParity={rowIndex % 2 === 0 ? 'odd' : 'even'}
                  isSelected={symbol === marketWatchSelectionSymbol}
                  isLive={liveQuoteSymbolSet.has(symbol)}
                  isChartOpenable={chartOpenableSymbolSet.has(symbol)}
                  onSymbolClick={handleSymbolClick}
                  onSymbolContextMenu={handleSymbolContextMenu}
                  onSymbolDoubleClick={handleSymbolDoubleClick}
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
                  paused={panelHidden}
                />
              );
            })}
            {rowWindow.bottomSpacerHeight > 0 && (
              <tr
                aria-hidden="true"
                data-rtx-spacer="bottom"
                style={{
                  height: rowWindow.bottomSpacerHeight,
                  '--rtx-spacer-height': `${rowWindow.bottomSpacerHeight}px`,
                } as CSSProperties}
              >
                <td colSpan={Math.max(1, columns.length)} style={SPACER_TD_STYLE} />
              </tr>
            )}
          </tbody>
        </table>
      )}
      </div>
      {(rowsHidden || (!isSymbolListLoading && (rows.length > 0 || quoteEligibleSymbols.length > 0))) && footer}
      {!rowsHidden && contextMenuState && (
        <ContextMenu
          items={contextMenuState.items}
          position={contextMenuState.position}
          onClose={closeContextMenu}
          variant={isLightSkin ? 'mt5-light' : 'mt5-dark'}
          density="compact"
        />
      )}
    </div>
  );
});
