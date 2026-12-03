import { resolveDailyChangeDisplayDigits } from '../../services/dailyChangePriceModeRegistry';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, type CSSProperties, type DragEvent, type FC, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import type { MarketWatchLastPrice } from '../../hooks/useLastMarketWatchQuotes';
import { useTick } from '../../store/useAppStore';
import {
  getChartDirectionalQuoteColors,
  selectChartPropertiesForQuote,
  useChartSettingsStore,
} from '../../store/useChartSettingsStore';
import {
  resolveMarketWatchDisplayMetadata,
  mayUseClosedDailyChange,
  useMarketWatchDisplayMetadata,
} from '../../store/useMarketWatchDisplayMetadataStore';
import { formatSpreadDisplay } from '../../utils/spread';
import { formatDailyChange } from '../../utils/dailyChange';
import { dailyChangeDescription } from '../../utils/dailyChangeSession';
import { readCurrentMarketWatchDailyChangePrice, describeCurrentMarketWatchDailyChange } from '../../services/marketWatchDailyChangeCache';
import { formatMarketWatchTime, type MarketWatchColumnId } from '../../utils/marketWatchView';
import { getMarketWatchSymbolLabel } from '../../utils/marketWatchSource';
import { PriceDisplay } from '../ui/PriceDisplay';
import {
  formatLastPriceTime,
  getLatestMarketWatchTimestamp,
  hasMarketWatchQuote,
  readFiniteDailyChange,
  resolveMarketWatchPriceDigits,
} from './marketWatchPanelModel';
import { resolveMarketWatchExtendedColumn } from './marketWatchSymbolDetailsModel';

const MARKET_WATCH_QUOTE_UP_COLOR = 'var(--color-quote-up)';
const MARKET_WATCH_QUOTE_DOWN_COLOR = '#ff5858';
const MUTED_COLOR_STYLE: CSSProperties = { color: 'var(--mw-desktop-muted, #64748b)' };
const MUTED_DASH_NODE = <span style={MUTED_COLOR_STYLE}>—</span>;
const DIRECTION_PLACEHOLDER_NODE = <span style={{ width: 10, flexShrink: 0, display: 'inline-block' }} />;
const DIRECTION_UP_PATH = <path d="M2 8L8 2M3.5 2H8V6.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />;
const DIRECTION_DOWN_PATH = <path d="M2 2L8 8M3.5 8H8V3.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />;

const ROW_BASE_SELECTED_STYLE: CSSProperties = {
  height: 20,
  cursor: 'pointer',
  borderBottom: 'none',
  background: 'var(--bg-quaternary)',
  boxShadow: 'none',
};
const ROW_BASE_UNSELECTED_STYLE: CSSProperties = {
  height: 20,
  cursor: 'pointer',
  borderBottom: 'none',
  background: 'var(--bg-secondary)',
  boxShadow: 'none',
};
const SYMBOL_CELL_STYLE: CSSProperties = { padding: '3px 6px', whiteSpace: 'nowrap', maxWidth: 0 };
const SYMBOL_CONTENT_STYLE: CSSProperties = { display: 'flex', alignItems: 'center', columnGap: 3, minWidth: 0 };
const SYMBOL_LABEL_STYLE: CSSProperties = {
  flex: '1 1 auto',
  minWidth: 0,
  fontSize: 13,
  fontWeight: 500,
  color: 'var(--text-primary)',
  letterSpacing: 'normal',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};
const PRICE_CELL_STYLE: CSSProperties = { padding: '3px 4px', textAlign: 'right', opacity: 1 };
const LAST_CLOSE_WRAPPER_STYLE: CSSProperties = {
  display: 'inline-flex',
  justifyContent: 'flex-end',
  alignItems: 'baseline',
  flexWrap: 'wrap',
  gap: '0 6px',
  color: 'var(--text-primary)',
};
const LAST_CLOSE_INNER_STYLE: CSSProperties = { fontSize: 13, fontWeight: 500, fontVariantNumeric: 'tabular-nums' };
const EMPTY_ASK_STYLE: CSSProperties = { fontSize: 13, color: 'var(--mw-desktop-muted, #64748b)' };
const METRIC_CELL_STYLE: CSSProperties = { padding: '3px 5px', textAlign: 'right', opacity: 1 };
const LAST_TEXT_LIVE_STYLE: CSSProperties = { fontSize: 13, fontWeight: 500, fontVariantNumeric: 'tabular-nums', opacity: 1 };
const LAST_TEXT_STALE_STYLE: CSSProperties = { fontSize: 13, fontWeight: 500, fontVariantNumeric: 'tabular-nums', opacity: 0.72 };
const METRIC_TEXT_LIVE_STYLE: CSSProperties = { fontSize: 13, fontVariantNumeric: 'tabular-nums', opacity: 1 };
const METRIC_TEXT_STALE_STYLE: CSSProperties = { fontSize: 13, fontVariantNumeric: 'tabular-nums', opacity: 0.72 };
const TIME_TEXT_LIVE_STYLE: CSSProperties = { fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', opacity: 1 };
const TIME_TEXT_STALE_STYLE: CSSProperties = { fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', opacity: 0.72 };
const SOURCE_CELL_STYLE: CSSProperties = { padding: '3px 5px', textAlign: 'left', opacity: 1 };
const SOURCE_TEXT_LIVE_STYLE: CSSProperties = { display: 'block', maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, opacity: 1 };
const SOURCE_TEXT_STALE_STYLE: CSSProperties = { display: 'block', maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, opacity: 0.72 };
const DAILY_CHANGE_CELL_STYLE: CSSProperties = { padding: '3px 4px', textAlign: 'center', opacity: 1 };
const OPACITY_FULL_STYLE: CSSProperties = { opacity: 1 };
const OPACITY_STALE_STYLE: CSSProperties = { opacity: 0.72 };

const renderMarketWatchNumber = (symbol: string, value: unknown, digits: number | undefined): ReactNode => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed !== 0
    ? <PriceDisplay price={parsed} symbol={symbol} digits={digits} />
    : MUTED_DASH_NODE;
};

const CORE_MARKET_WATCH_COLUMN_SET = new Set<MarketWatchColumnId>([
  'symbol',
  'bid',
  'ask',
  'last',
  'high',
  'low',
  'volume',
  'spread',
  'time',
  'dailyChangePrice',
  'dailyChange',
  'source',
]);

interface ColumnFlags {
  showAsk: boolean;
  showLast: boolean;
  showHigh: boolean;
  showLow: boolean;
  showVolume: boolean;
  showSpread: boolean;
  showTime: boolean;
  showDailyChange: boolean;
  showDailyChangePrice: boolean;
  showSource: boolean;
  extendedColumns: readonly MarketWatchColumnId[];
}

const columnFlagsCache = new WeakMap<readonly MarketWatchColumnId[], ColumnFlags>();

const getColumnFlags = (columns: readonly MarketWatchColumnId[]): ColumnFlags => {
  const cached = columnFlagsCache.get(columns);
  if (cached) return cached;

  let showAsk = false;
  let showLast = false;
  let showHigh = false;
  let showLow = false;
  let showVolume = false;
  let showSpread = false;
  let showTime = false;
  let showDailyChange = false;
  let showDailyChangePrice = false;
  let showSource = false;
  const extendedColumns: MarketWatchColumnId[] = [];

  for (let i = 0; i < columns.length; i += 1) {
    const col = columns[i];
    switch (col) {
      case 'ask': showAsk = true; break;
      case 'last': showLast = true; break;
      case 'high': showHigh = true; break;
      case 'low': showLow = true; break;
      case 'volume': showVolume = true; break;
      case 'spread': showSpread = true; break;
      case 'time': showTime = true; break;
      case 'dailyChange': showDailyChange = true; break;
      case 'dailyChangePrice': showDailyChangePrice = true; break;
      case 'source': showSource = true; break;
      default:
        if (!CORE_MARKET_WATCH_COLUMN_SET.has(col)) {
          extendedColumns.push(col);
        }
        break;
    }
  }

  const flags: ColumnFlags = {
    showAsk,
    showLast,
    showHigh,
    showLow,
    showVolume,
    showSpread,
    showTime,
    showDailyChange,
    showDailyChangePrice,
    showSource,
    extendedColumns,
  };
  columnFlagsCache.set(columns, flags);
  return flags;
};

const resolveLastQuoteDirection = (
  previous: { symbol: string; value: number; direction: 'up' | 'down' | null },
  symbol: string,
  value: number,
): 'up' | 'down' | null => {
  if (previous.symbol !== symbol) return null;
  if (value !== previous.value) {
    return value > 0 && previous.value > 0
      ? (value > previous.value ? 'up' : 'down')
      : previous.direction;
  }
  return previous.direction;
};

function useLastQuoteDirection(symbol: string, value: number): 'up' | 'down' | null {
  const trackerRef = useRef<{
    symbol: string;
    value: number;
    direction: 'up' | 'down' | null;
  }>({ symbol, value, direction: null });

  // eslint-disable-next-line react-hooks/refs -- reads committed previous quote synchronously to compute direction without render-phase setState; ref mutates only on commit
  const direction = resolveLastQuoteDirection(trackerRef.current, symbol, value);

  useLayoutEffect(() => {
    trackerRef.current = { symbol, value, direction };
  });

  return direction;
}

interface MarketWatchRowProps {
  symbol: string;
  rowParity: 'odd' | 'even';
  isSelected: boolean;
  isLive: boolean;
  isChartOpenable: boolean;
  /** Stable handlers shared by every row; the row passes its own symbol. */
  onSymbolClick: (symbol: string) => void;
  onSymbolContextMenu: (symbol: string, event: ReactMouseEvent<HTMLTableRowElement>) => void;
  onSymbolDoubleClick: (symbol: string) => void;
  columns: readonly MarketWatchColumnId[];
  showMilliseconds: boolean;
  showLiveChangeActualValue?: boolean;
  isLightSkin: boolean;
  closedDailyChange?: number | null;
  lastPrice?: MarketWatchLastPrice;
  /** Stable lookup; only called when an extended column is shown. */
  getInstrumentSources?: (symbol: string) => readonly unknown[];
  /** Broker catalog price digits for this symbol; null when the catalog publishes none. */
  catalogPriceDigits?: number | null;
  symbolUniverse: readonly string[];
  rowRef?: (node: HTMLTableRowElement | null) => void;
  paused?: boolean;
}

const MarketWatchRowImpl: FC<MarketWatchRowProps> = ({
  symbol,
  rowParity,
  isSelected,
  isLive,
  isChartOpenable,
  onSymbolClick,
  onSymbolContextMenu,
  onSymbolDoubleClick,
  columns,
  showMilliseconds,
  showLiveChangeActualValue = false,
  isLightSkin,
  closedDailyChange,
  lastPrice,
  getInstrumentSources,
  catalogPriceDigits,
  symbolUniverse,
  rowRef,
  paused = false,
}) => {
  const tr = useUiTranslation();
  const displaySymbol = getMarketWatchSymbolLabel(symbol, symbolUniverse);
  const tick = useTick(paused ? '' : symbol);
  const directionalPaletteKey = useChartSettingsStore((state) => {
    const props = selectChartPropertiesForQuote(state, symbol);
    const palette = getChartDirectionalQuoteColors(props, {
      isAdvancedUntitledLight: isLightSkin,
    });
    return `${palette.isDefaultPalette ? '1' : '0'}\u0000${palette.upColor}\u0000${palette.downColor}`;
  });
  const [defaultPaletteFlag, rawUpColor, rawDownColor] = useMemo(
    () => directionalPaletteKey.split('\u0000'),
    [directionalPaletteKey],
  );
  const isDefaultPalette = defaultPaletteFlag === '1';
  const quoteUpColor = isDefaultPalette ? MARKET_WATCH_QUOTE_UP_COLOR : rawUpColor;
  const quoteDownColor = isDefaultPalette ? MARKET_WATCH_QUOTE_DOWN_COLOR : rawDownColor;
  const directionDownColor = isDefaultPalette ? 'var(--color-loss)' : rawDownColor;
  const displayMetadata = useMarketWatchDisplayMetadata(paused ? '' : symbol);
  const resolvedDisplayMetadata = resolveMarketWatchDisplayMetadata(tick, displayMetadata);
  const hasTickQuote = hasMarketWatchQuote(tick);
  const fallbackPrice = hasTickQuote ? undefined : lastPrice;
  const quote = hasTickQuote ? tick : fallbackPrice?.kind === 'quote' ? fallbackPrice : undefined;
  const lastClose = fallbackPrice?.kind === 'close' ? fallbackPrice : undefined;
  const lastPriceTitle = fallbackPrice
    ? `${tr(fallbackPrice.kind === 'close' ? 'Last close' : 'Last quote')} · ${formatLastPriceTime(fallbackPrice.asOf)}`
    : undefined;
  const bidDirection = hasTickQuote ? tick?.bidDirection ?? 'none' : 'none';
  const askDirection = hasTickQuote ? tick?.askDirection ?? 'none' : 'none';
  const bid = quote?.bid ?? 0;
  const ask = quote?.ask ?? 0;
  const rawQuoteSides = quote as { rawBid?: unknown; rawAsk?: unknown } | undefined;
  // Broker data only (catalog row, registered spec, live tick); unknown renders raw.
  const priceDigits = resolveMarketWatchPriceDigits(
    symbol,
    catalogPriceDigits,
    tick?.digits,
    bid,
    ask,
    rawQuoteSides?.rawBid,
    rawQuoteSides?.rawAsk,
  ) ?? undefined;
  const dailyPct = readFiniteDailyChange(resolvedDisplayMetadata.dailyChange)
    ?? (mayUseClosedDailyChange(resolvedDisplayMetadata) ? readFiniteDailyChange(closedDailyChange) : null);

  const hasData = hasMarketWatchQuote(quote);
  const hasDailyData = dailyPct !== null;
  const dailyAmount = readFiniteDailyChange(resolvedDisplayMetadata.dailyChangePrice)
    ?? (closedDailyChange != null && mayUseClosedDailyChange(resolvedDisplayMetadata) ? readFiniteDailyChange(readCurrentMarketWatchDailyChangePrice(symbol)) : null);
  const {
    showAsk,
    showLast,
    showHigh,
    showLow,
    showVolume,
    showSpread,
    showTime,
    showDailyChange,
    showDailyChangePrice,
    showSource,
    extendedColumns,
  } = getColumnFlags(columns);
  const referenceCurrentPrice = bid > 0 ? bid : (lastClose && lastClose.close > 0 ? lastClose.close : 0);
  const tickPreviousClose = readFiniteDailyChange(tick?.close);
  const inlineDailyAmount = showLiveChangeActualValue && !showDailyChangePrice && hasDailyData
    ? (dailyAmount
      ?? (tickPreviousClose !== null && tickPreviousClose > 0 && bid > 0
        ? bid - tickPreviousClose
        : (referenceCurrentPrice > 0 && 100 + dailyPct > 0
          ? referenceCurrentPrice - referenceCurrentPrice / (1 + dailyPct / 100)
          : null)))
    : null;
  const baseDailyDigits = resolveDailyChangeDisplayDigits(symbol, tick?.digits ?? priceDigits);
  let effectiveDailyDigits = baseDailyDigits;
  if (baseDailyDigits !== null && (inlineDailyAmount !== null || dailyAmount !== null)) {
    const candidateAmount = inlineDailyAmount ?? dailyAmount;
    if (candidateAmount !== null && Number.isFinite(candidateAmount)) {
      const absAmount = Math.abs(candidateAmount);
      if (absAmount > 0 && Number(absAmount.toFixed(baseDailyDigits)) === 0) {
        effectiveDailyDigits = Math.min(5, Math.max(baseDailyDigits, Math.ceil(-Math.log10(absAmount))));
      }
    }
  }
  const dailyTitle = (closedDailyChange != null && mayUseClosedDailyChange(resolvedDisplayMetadata) ? describeCurrentMarketWatchDailyChange(symbol) : dailyChangeDescription(resolvedDisplayMetadata.daily));
  const bidLastDirection = useLastQuoteDirection(symbol, bid);
  const askLastDirection = useLastQuoteDirection(symbol, ask);
  const rawBidDirection = hasTickQuote ? (bidDirection !== 'none' ? bidDirection : bidLastDirection) : null;
  const rawAskDirection = hasTickQuote ? (askDirection !== 'none' ? askDirection : askLastDirection) : null;
  const dailyPositive = hasDailyData && dailyPct > 0;
  const dailyNegative = hasDailyData && dailyPct < 0;
  const fallbackRowDirection: 'up' | 'down' | null = hasTickQuote
    ? (dailyNegative
      ? 'down'
      : dailyPositive
        ? 'up'
        : (tickPreviousClose !== null && tickPreviousClose > 0 && bid > 0 && bid < tickPreviousClose ? 'down' : 'up'))
    : null;
  const resolvedBidDirection = rawBidDirection ?? rawAskDirection;
  const resolvedAskDirection = rawAskDirection ?? rawBidDirection;
  const resolvedRowDirection = resolvedBidDirection ?? fallbackRowDirection;
  const bidToneClass = resolvedBidDirection;
  const askToneClass = resolvedAskDirection;
  const quoteDataOpacity = isLive ? 1 : hasData ? 0.72 : 0.45;
  const dailyDataOpacity = isLive ? 1 : hasDailyData ? 0.72 : 0.45;
  const instrumentSources = useMemo(
    () => (extendedColumns.length > 0 ? getInstrumentSources?.(symbol) : undefined),
    [extendedColumns, getInstrumentSources, symbol],
  );
  // Time follows the newest market event that supplies a displayed value. A
  // Last/Daily-only exchange event is still a real Market Watch update even
  // though it must never be promoted to an executable Bid or Ask.
  const quoteTimestamp = getLatestMarketWatchTimestamp(
    hasTickQuote ? tick?.sourceTimestamp ?? tick?.timestamp : undefined,
    resolvedDisplayMetadata.timestamp,
  ) ?? fallbackPrice?.asOf;

  const handleDragStart = useCallback((event: DragEvent<HTMLTableRowElement>) => {
    if (!isChartOpenable) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData('text/plain', symbol);
    event.dataTransfer.effectAllowed = 'copyMove';
  }, [isChartOpenable, symbol]);

  const handleClick = useCallback((event: ReactMouseEvent<HTMLTableRowElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    onSymbolClick(symbol);
  }, [onSymbolClick, symbol]);

  const handleContextMenu = useCallback((event: ReactMouseEvent<HTMLTableRowElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    onSymbolContextMenu(symbol, event);
  }, [onSymbolContextMenu, symbol]);

  const handleDoubleClick = useCallback((event: ReactMouseEvent<HTMLTableRowElement>) => {
    event.preventDefault();
    onSymbolDoubleClick(symbol);
  }, [onSymbolDoubleClick, symbol]);

  const rowStyle = useMemo<CSSProperties>(() => {
    const base = isSelected ? ROW_BASE_SELECTED_STYLE : ROW_BASE_UNSELECTED_STYLE;
    if (isDefaultPalette) return base;
    return {
      ...base,
      '--rtx-quote-up': quoteUpColor,
      '--rtx-quote-down': quoteDownColor,
      '--rtx-light-quote-up': quoteUpColor,
      '--rtx-light-quote-down': quoteDownColor,
      '--mw-desktop-quote-up': quoteUpColor,
      '--mw-desktop-quote-down': quoteDownColor,
      '--color-profit': quoteUpColor,
      '--color-loss': quoteDownColor,
    } as CSSProperties;
  }, [isDefaultPalette, isSelected, quoteDownColor, quoteUpColor]);

  const directionArrowColor = resolvedRowDirection === 'up' ? quoteUpColor : directionDownColor;
  const directionArrowStyle = useMemo<CSSProperties>(
    () => ({ flexShrink: 0, color: directionArrowColor, opacity: quoteDataOpacity }),
    [directionArrowColor, quoteDataOpacity],
  );

  const bidColor = hasData
    ? (resolvedBidDirection ?? 'down') === 'up' ? quoteUpColor : quoteDownColor
    : 'var(--mw-desktop-muted, #64748b)';
  const bidOpacity = hasData ? 1 : quoteDataOpacity;
  const bidPriceStyle = useMemo<CSSProperties>(() => ({
    display: 'inline-block',
    fontSize: 13,
    fontWeight: 500,
    color: bidColor,
    opacity: bidOpacity,
    padding: '1px 4px',
    borderRadius: 3,
    background: 'transparent',
    transition: 'color 0.25s',
    letterSpacing: 'normal',
    fontVariantNumeric: 'tabular-nums',
  }), [bidColor, bidOpacity]);

  const askColor = hasData
    ? (resolvedAskDirection ?? 'up') === 'down' ? quoteDownColor : quoteUpColor
    : '#36363e';
  const askOpacity = hasData ? 1 : quoteDataOpacity;
  const askPriceStyle = useMemo<CSSProperties>(() => ({
    display: 'inline-block',
    fontSize: 13,
    fontWeight: 500,
    color: askColor,
    opacity: askOpacity,
    padding: '1px 4px',
    borderRadius: 3,
    background: 'transparent',
    transition: 'color 0.25s',
    letterSpacing: 'normal',
    fontVariantNumeric: 'tabular-nums',
  }), [askColor, askOpacity]);

  const dailyAmountColor = dailyAmount === null || dailyAmount === 0
    ? 'var(--text-primary)'
    : dailyAmount > 0 ? quoteUpColor : quoteDownColor;
  const dailyPriceCellStyle = useMemo<CSSProperties>(() => ({
    padding: '3px 4px',
    textAlign: 'center',
    fontVariantNumeric: 'tabular-nums',
    color: dailyAmountColor,
    opacity: 1,
  }), [dailyAmountColor]);

  const dailyChangeColor = !hasDailyData
    ? '#50505a'
    : dailyPositive
      ? quoteUpColor
      : dailyNegative
        ? quoteDownColor
        : 'var(--text-primary)';
  const dailyChangeOpacity = resolvedDisplayMetadata.daily?.status === 'stale'
    ? 0.72
    : hasDailyData ? 1 : dailyDataOpacity;
  const dailyChangeSpanStyle = useMemo<CSSProperties>(() => ({
    fontSize: 13,
    fontWeight: 500,
    color: dailyChangeColor,
    opacity: dailyChangeOpacity,
    letterSpacing: 'normal',
    fontVariantNumeric: 'tabular-nums',
  }), [dailyChangeColor, dailyChangeOpacity]);

  const metricTextStyle = isLive ? METRIC_TEXT_LIVE_STYLE : METRIC_TEXT_STALE_STYLE;
  const lastTextStyle = isLive ? LAST_TEXT_LIVE_STYLE : LAST_TEXT_STALE_STYLE;
  const timeTextStyle = isLive ? TIME_TEXT_LIVE_STYLE : TIME_TEXT_STALE_STYLE;
  const sourceTextStyle = isLive ? SOURCE_TEXT_LIVE_STYLE : SOURCE_TEXT_STALE_STYLE;

  return (
      <tr
        ref={rowRef}
        data-symbol={symbol}
        data-row-parity={rowParity}
        draggable={isChartOpenable}
        onDragStart={handleDragStart}
        tabIndex={isSelected ? 0 : -1}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        onDoubleClick={handleDoubleClick}
        style={rowStyle}
        className={`${!isSelected ? 'mw-row ' : ''}rtx-market-watch__row${isSelected ? ' rtx-market-watch__row--selected' : ''}${!isLive ? ' rtx-market-watch__row--stale' : ''}`}
        data-custom-quote-palette={!isDefaultPalette ? 'true' : undefined}
        aria-selected={isSelected}
        aria-disabled={!isChartOpenable}
        title={!isChartOpenable ? tr('{{value0}} chart is currently unavailable', { value0: displaySymbol }) : undefined}
      >
        <td style={SYMBOL_CELL_STYLE}>
          <div className="rtx-market-watch__symbol-content" style={SYMBOL_CONTENT_STYLE}>
            {hasData && resolvedRowDirection === 'up' && (
              <svg className="rtx-market-watch__direction rtx-market-watch__direction--up" width="10" height="10" viewBox="0 0 10 10" fill="none" style={directionArrowStyle}>
                {DIRECTION_UP_PATH}
              </svg>
            )}
            {hasData && resolvedRowDirection === 'down' && (
              <svg className="rtx-market-watch__direction rtx-market-watch__direction--down" width="10" height="10" viewBox="0 0 10 10" fill="none" style={directionArrowStyle}>
                {DIRECTION_DOWN_PATH}
              </svg>
            )}
            {(!hasData || !resolvedRowDirection) && DIRECTION_PLACEHOLDER_NODE}
            <span aria-label={displaySymbol} className="rtx-market-watch__symbol" style={SYMBOL_LABEL_STYLE}>
              {displaySymbol}
            </span>
          </div>
        </td>

        {lastClose ? <>
          <td title={lastPriceTitle} style={PRICE_CELL_STYLE}>
            <span className="rtx-market-watch__last-close" style={LAST_CLOSE_WRAPPER_STYLE}>
              <span style={LAST_CLOSE_INNER_STYLE}>
                <PriceDisplay price={lastClose.close} symbol={symbol} digits={priceDigits} />
              </span>
            </span>
          </td>
          {showAsk && (
            <td style={PRICE_CELL_STYLE}>
              <span className="rtx-market-watch__price rtx-market-watch__price--ask rtx-market-watch__price--empty" style={EMPTY_ASK_STYLE}>—</span>
            </td>
          )}
        </> : <>
          <td title={lastPriceTitle} style={PRICE_CELL_STYLE}>
            <span className={`rtx-market-watch__price rtx-market-watch__price--bid${bidToneClass ? ` rtx-market-watch__price--${bidToneClass}` : ''}${!hasData ? ' rtx-market-watch__price--empty' : ''}`} style={bidPriceStyle}>
              {hasData ? <PriceDisplay price={bid} symbol={symbol} digits={priceDigits} /> : '—'}
            </span>
          </td>

          {showAsk && (
            <td title={lastPriceTitle} style={PRICE_CELL_STYLE}>
              <span className={`rtx-market-watch__price rtx-market-watch__price--ask${askToneClass ? ` rtx-market-watch__price--${askToneClass}` : ''}${!hasData ? ' rtx-market-watch__price--empty' : ''}`} style={askPriceStyle}>
                {hasData ? <PriceDisplay price={ask} symbol={symbol} digits={priceDigits} /> : '—'}
              </span>
            </td>
          )}
        </>}

        {showLast && (
          <td style={METRIC_CELL_STYLE}>
            <span className="rtx-market-watch__last" style={lastTextStyle}>
              {renderMarketWatchNumber(symbol, resolvedDisplayMetadata.last, priceDigits)}
            </span>
          </td>
        )}
        {showHigh && (
          <td style={METRIC_CELL_STYLE}>
            <span className="rtx-market-watch__high" style={metricTextStyle}>
              {renderMarketWatchNumber(symbol, tick?.high ?? tick?.high24h, priceDigits)}
            </span>
          </td>
        )}
        {showLow && (
          <td style={METRIC_CELL_STYLE}>
            <span className="rtx-market-watch__low" style={metricTextStyle}>
              {renderMarketWatchNumber(symbol, tick?.low ?? tick?.low24h, priceDigits)}
            </span>
          </td>
        )}
        {showVolume && (
          <td style={METRIC_CELL_STYLE}>
            <span className="rtx-market-watch__volume" style={metricTextStyle}>
              {Number.isFinite(Number(tick?.volume)) ? Number(tick?.volume).toLocaleString() : '—'}
            </span>
          </td>
        )}
        {showSpread && (
          <td style={METRIC_CELL_STYLE}>
            <span className="rtx-market-watch__spread" style={metricTextStyle}>
              {hasData ? formatSpreadDisplay(symbol, tick?.spread, bid, ask, tick?.digits) : '—'}
            </span>
          </td>
        )}
        {showTime && (
          <td style={METRIC_CELL_STYLE}>
            <span className="rtx-market-watch__time" style={timeTextStyle}>
              {formatMarketWatchTime(quoteTimestamp, showMilliseconds)}
            </span>
          </td>
        )}
        {showDailyChangePrice && (
          <td title={dailyTitle} data-status={resolvedDisplayMetadata.daily?.status} data-field="daily-change-price" style={dailyPriceCellStyle}>
            <span
              className={`rtx-market-watch__daily-price${dailyAmount !== null && dailyAmount > 0 ? ' rtx-market-watch__daily--up' : ''}${dailyAmount !== null && dailyAmount < 0 ? ' rtx-market-watch__daily--down' : ''}`}
              style={isLive && resolvedDisplayMetadata.daily?.status !== 'stale' ? OPACITY_FULL_STYLE : OPACITY_STALE_STYLE}
            >
              {formatDailyChange(dailyAmount, effectiveDailyDigits)}
            </span>
          </td>
        )}
        {showDailyChange && (
          <td title={dailyTitle} data-status={resolvedDisplayMetadata.daily?.status} data-field="daily-change-percent" style={DAILY_CHANGE_CELL_STYLE}>
            <span className={`rtx-market-watch__daily${!hasDailyData ? ' rtx-market-watch__daily--empty' : ''}${dailyPositive ? ' rtx-market-watch__daily--up' : ''}${dailyNegative ? ' rtx-market-watch__daily--down' : ''}`} style={dailyChangeSpanStyle}>
              {hasDailyData
                ? (inlineDailyAmount !== null
                  ? `${formatDailyChange(inlineDailyAmount, effectiveDailyDigits)} (${formatDailyChange(dailyPct, 2, true)})`
                  : formatDailyChange(dailyPct, 2, true))
                : <span style={MUTED_COLOR_STYLE}>{!tick && !displayMetadata ? '…' : '—'}</span>}
            </span>
          </td>
        )}
        {showSource && (
          <td className="rtx-market-watch__source-cell" title={tick?.lp || ''} style={SOURCE_CELL_STYLE}>
            <span className="rtx-market-watch__source" style={sourceTextStyle}>
              {tick?.lp || '—'}
            </span>
          </td>
        )}
        {extendedColumns.map((column) => {
          const resolved = resolveMarketWatchExtendedColumn({
            column,
            tick,
            lastPrice,
            displayLast: resolvedDisplayMetadata.last,
            instrumentSources,
            priceDigits,
          });
          return (
            <td
              key={column}
              data-field={column}
              style={METRIC_CELL_STYLE}
            >
              <span className={`rtx-market-watch__${column}`} style={metricTextStyle}>
                {resolved.kind === 'price' && resolved.numericValue !== null && resolved.numericValue !== 0 ? (
                  <PriceDisplay price={resolved.numericValue} symbol={symbol} digits={priceDigits} />
                ) : resolved.formatted !== null ? (
                  resolved.formatted
                ) : (
                  MUTED_DASH_NODE
                )}
              </span>
            </td>
          );
        })}
      </tr>
  );
};

/** Memoized: a row re-renders only when its own props change or its store subscriptions fire. */
export const MarketWatchRow = memo(MarketWatchRowImpl);
