import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  type SetStateAction,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import type { ClosePositionAction } from '../../../contracts/tradeActions';
import type { ToolboxTradePosition } from '../../../hooks/useToolboxTradeData';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { useAppStore, type Account } from '../../../store/useAppStore';
import { useLiveAccountMetrics } from '../../../hooks/useLiveAccountMetrics';
import { getLiveQuotesVersion, subscribeLiveQuotes } from '../../../services/liveQuotes';
import {
  applyLiveQuoteToPosition,
  type LiveRowCacheEntry,
  type TradeOverrideEntry,
} from '../../../services/livePositionMetrics';
import {
  resolveTradeProfit,
  toBackendFinancialNumber,
} from '../../../components/BottomDock.trade';
import { getExposureContractSize } from '../../../components/BottomDock.exposure';
import { dispatchChartPositionAction } from '../../../utils/chartTradeControls';
import { buildTradeShareUrl, copyTextToClipboard } from '../../../utils/tradeShareLink';
import { Icon } from '../../../components/ui/Icon';
import {
  COPYABLE_CELL_CLASS,
  handleCopyableCellContextMenu,
  isCopyableCellValue,
  stopCopyableCellDoubleClick,
} from '../ticketSelection';
import { TradeMetricValue, UnavailableTradeMetric } from './TradeMetricValue';
import {
  computeTradeChangePercent,
  computeTradeMarketValue,
  formatTradeChangePercentValue,
  formatTradeGroupedNumber,
  getTradeColumnDef,
  METRIC_UNAVAILABLE,
  readTradeMagicNumber,
  TRADE_COLUMN_DEFS,
  TRADE_COLUMN_HOVER_COMMENTS,
  TRADE_FOOTER_METRIC_COMMENTS,
  TRADE_FIXED_COLUMN_DEFS,
  type TradeColumnDef,
  type TradeColumnKey,
  type TradeColumnWidthKey,
  type TradeColumnWidths,
  type TradeFooterMetricDef,
  type TradeFooterMetricKey,
  type TradeProfitMode,
  type TradeSortColumn,
  type TradeSortState,
  type TradeVolumeMode,
} from './tradeTabModel';

type TradeTableProps = {
  account: Account | null;
  autoArrange?: boolean;
  columnWidths: TradeColumnWidths;
  /** Pending placement rows followed by the sorted open positions (raw, without live prices). */
  displayedLivePositions: ToolboxTradePosition[];
  /** Open positions only (no pending rows): source of the live footer aggregates. */
  metricsPositions: readonly ToolboxTradePosition[];
  /** Optimistic SL/TP edits applied to rows at render time. */
  tradeOverrides?: Record<number, TradeOverrideEntry>;
  metricsNow: number;
  totalSwap: number;
  totalCommission: number;
  openCount: number;
  formatMarginLevel: (value: number | null) => string;
  error: string | null;
  footerCloseColumnWidth: string;
  footerMetricMenuOpen: boolean;
  footerProfitColumnWidth: string;
  formatMoney: (value: number | null | undefined) => string;
  formatTradeLevel: (value: unknown, symbol: string, positionDigits?: unknown) => string;
  formatTradePoints: (position: ToolboxTradePosition) => string;
  formatTradePrice: (value: unknown, symbol: string, positionDigits?: unknown) => string;
  formatTradeTime: (value?: number | string | null) => string;
  formatTradeVolume: (position: ToolboxTradePosition) => number | string;
  getPositionKey: (position: ToolboxTradePosition) => string;
  getTradeContractSize?: (position: ToolboxTradePosition) => number | null;
  getTradePointsValue: (position: ToolboxTradePosition) => number | null;
  handleTradeContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    position?: ToolboxTradePosition,
  ) => void;
  isColumnVisible: (key: TradeColumnKey) => boolean;
  loading: boolean;
  onClosePosition: ClosePositionAction;
  onOpenCloseDialog?: (position: ToolboxTradePosition) => void;
  oneClickTrading?: boolean;
  openModifyPosition: (position: ToolboxTradePosition) => void;
  profitMode: TradeProfitMode;
  readOnly?: boolean;
  resizingColumn: TradeColumnWidthKey | null;
  selectedPositionKey: string | null;
  setColumnWidths: Dispatch<SetStateAction<TradeColumnWidths>>;
  setSelectedPositionKey: Dispatch<SetStateAction<string | null>>;
  showGrid?: boolean;
  sortState: TradeSortState;
  startColumnResize: (event: ReactMouseEvent, key: TradeColumnWidthKey) => void;
  toggleFooterMetricMenu: (trigger: HTMLButtonElement, position?: { x: number; y: number }) => void;
  toggleSort: (column: TradeSortColumn) => void;
  visibleFooterMetrics: TradeFooterMetricDef[];
  visibleOptionalColumnCount: number;
  visibleTradeColumns: TradeColumnDef[];
  visibleTradeTableWidth: number;
  volumeMode?: TradeVolumeMode;
};

type TradeTableRowProps = Pick<TradeTableProps,
  | 'formatMoney'
  | 'formatTradeLevel'
  | 'formatTradePoints'
  | 'formatTradePrice'
  | 'formatTradeTime'
  | 'formatTradeVolume'
  | 'getTradePointsValue'
  | 'handleTradeContextMenu'
  | 'isColumnVisible'
  | 'onClosePosition'
  | 'onOpenCloseDialog'
  | 'oneClickTrading'
  | 'openModifyPosition'
  | 'profitMode'
  | 'readOnly'
  | 'setSelectedPositionKey'
> & {
  position: ToolboxTradePosition;
  positionKey: string;
  isSelected: boolean;
  rowParity: 'odd' | 'even';
  showGrid: boolean;
  volumeMode: TradeVolumeMode;
  getTradeContractSize: (position: ToolboxTradePosition) => number | null;
  tr: ReturnType<typeof useUiTranslation>;
  modifyPositionLabel: string;
  contextMenuLabel: string;
};

// Row windowing: above WINDOW_THRESHOLD rows only the visible rows (+ overscan) are rendered.
const WINDOW_THRESHOLD = 40;
const WINDOW_OVERSCAN = 10;
const WINDOW_DEFAULT_ROWS = 30;
const WINDOW_DEFAULT_ROW_HEIGHT = 30;
const noopSubscribe = () => () => {};
const zeroSnapshot = () => 0;

const TRADE_COLUMN_INDEX_BY_KEY = TRADE_COLUMN_DEFS.reduce((acc, column, index) => {
  acc[column.key] = index;
  return acc;
}, {} as Record<TradeColumnKey, number>);

const SHARE_ICON_SVG = (
  <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="geometricPrecision" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11.5" cy="3.5" r="1.75" />
    <circle cx="4" cy="8" r="1.75" />
    <circle cx="11.5" cy="12.5" r="1.75" />
    <path d="M5.5 7.1 10 4.4M5.5 8.9 10 11.6" />
  </svg>
);

const REVERSE_ICON_SVG = (
  <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="geometricPrecision" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4.5 12.5V7a3.5 3.5 0 0 1 7 0v4.5" />
    <path d="M9.25 9.5 11.5 11.75 13.75 9.5" />
  </svg>
);

const DOUBLE_ICON_SVG = (
  <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="geometricPrecision" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5.5 12.5V3.5" />
    <path d="M3.5 5.5 5.5 3.5 7.5 5.5" />
    <path d="M11.5 12.5V3.5" />
    <path d="M9.5 5.5 11.5 3.5 13.5 5.5" />
  </svg>
);

const CLOSE_ICON_SVG = (
  <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="geometricPrecision" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round">
    <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
  </svg>
);

const TradeTableRow = memo(function TradeTableRow({
  position,
  positionKey,
  isSelected,
  rowParity,
  showGrid,
  volumeMode,
  getTradeContractSize,
  tr,
  modifyPositionLabel,
  contextMenuLabel,
  formatMoney,
  formatTradeLevel,
  formatTradePoints,
  formatTradePrice,
  formatTradeTime,
  formatTradeVolume,
  getTradePointsValue,
  handleTradeContextMenu,
  isColumnVisible,
  onClosePosition,
  onOpenCloseDialog,
  oneClickTrading,
  openModifyPosition,
  profitMode,
  readOnly = false,
  setSelectedPositionKey,
}: TradeTableRowProps) {
  const latestPositionRef = useRef(position);
  useLayoutEffect(() => {
    latestPositionRef.current = position;
  }, [position]);

  const cellDividerClass = showGrid ? 'border-r border-zinc-800/45' : '';
  const placementState = position.placementState;
  const isPendingPlacement = Boolean(placementState && !['filled', 'confirmed'].includes(placementState));
  const isActionDisabled = isPendingPlacement || readOnly;
  const isTerminalPlacementFailure = placementState === 'rejected' || placementState === 'expired';
  const placementPlaceholder = isTerminalPlacementFailure ? '-' : '…';
  const positionId = position.id;
  const ticket = position.ticket ?? position.id;
  const symbolLabel = position.symbol ?? '-';
  const openTime = position.time_create
    ?? position.openTime ?? position.open_time ?? position.time_open ?? position.time ?? position.chartEntryTime;
  const sideLabel = String(position.side ?? '').toLowerCase() || '-';
  const rawLots = Number(position.volume);
  const rawOpenPrice = Number(
    position.price_open ?? position.open_price ?? position.openPrice ?? position.entryPrice
    ?? position.chartEntryPrice ?? position.price,
  );
  const rawStopLoss = position.price_sl ?? position.sl;
  const rawTakeProfit = position.price_tp ?? position.tp;
  const positionDigits = (position as { digits?: unknown }).digits;
  const accountLoginLabel = String(position.account_login ?? '-');
  const placementError = position.placementErrorCode
    ? (position.placementErrorMessage
      ? `${position.placementErrorCode}: ${position.placementErrorMessage}`
      : String(position.placementErrorCode))
    : (position.placementErrorMessage ? String(position.placementErrorMessage) : '');
  const commentLabel = String(placementError || position.comment || '-');

  const showTicket = isColumnVisible('ticket');
  const showTime = isColumnVisible('time');
  const showVolume = isColumnVisible('volume');
  const volumeLabel = showVolume || volumeMode === 'lots' ? String(formatTradeVolume(position)) : '';
  const lotsLabel = volumeMode === 'lots'
    ? volumeLabel
    : (Number.isFinite(rawLots) ? rawLots.toFixed(2) : '0.00');
  const showPriceOpen = isColumnVisible('priceOpen');
  const showSl = isColumnVisible('sl');
  const showTp = isColumnVisible('tp');
  const showPriceCurrent = isColumnVisible('priceCurrent');
  const showMarketValue = isColumnVisible('marketValue');
  const showCommission = isColumnVisible('commission');
  const showSwap = isColumnVisible('swap');
  const showTimeUpdate = isColumnVisible('timeUpdate');
  const showChangePercent = isColumnVisible('changePercent');
  const showMagicNumber = isColumnVisible('magicNumber');
  const showProfit = isColumnVisible('profit');
  const rawMagicNumber = showMagicNumber ? readTradeMagicNumber(position as never) : '';

  // Quotes change current price and P/L far more often than position identity,
  // entry details or protection levels. Preserve that presentation per row.
  const normalizedSide = String(position.side ?? '').trim().toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const {
    placementLabel, ticketLabel, timeLabel, openPriceLabel, stopLossLabel, takeProfitLabel,
    volumeTitleLabel, magicNumberLabel, magicNumberTitle,
    placementSummary, rowComment, stopLossTitle, takeProfitTitle,
    stopLossActionLabel, takeProfitActionLabel,
    shareActionLabel, shareTitle,
    reverseActionLabel, reverseTitle,
    doubleActionLabel, doubleTitle,
    closeActionLabel, closeTitle,
  } = useMemo(() => {
    const placementLabel = placementState === 'accepted' ? tr('Accepted')
      : placementState === 'processing' ? tr('Processing')
        : placementState === 'rejected' ? tr('Rejected')
          : placementState === 'expired' ? tr('Expired') : '--';
    const ticketLabel = isPendingPlacement ? placementLabel : String(ticket ?? '-');
    const timeLabel = showTime ? formatTradeTime(openTime) : '';
    const openPriceLabel = !showPriceOpen ? '' : isPendingPlacement ? placementPlaceholder : formatTradePrice(rawOpenPrice, symbolLabel, positionDigits);
    const stopLossLabel = showSl ? formatTradeLevel(rawStopLoss, symbolLabel, positionDigits) : '';
    const takeProfitLabel = showTp ? formatTradeLevel(rawTakeProfit, symbolLabel, positionDigits) : '';
    const volumeTitleLabel = showVolume
      ? tr(volumeMode === 'lots' ? 'Volume: {{value0}} lots' : 'Amount: {{value0}}', { value0: volumeLabel })
      : '';
    const magicNumberLabel = showMagicNumber ? rawMagicNumber : '';
    const magicNumberTitle = showMagicNumber ? tr('Magic Number: {{value0}}', { value0: magicNumberLabel }) : '';
    const rowSummary = [symbolLabel, tr(sideLabel), tr('{{value0}} lots', { value0: lotsLabel })].join(' · ');
    const placementSummary = `${placementLabel} · ${rowSummary}${isTerminalPlacementFailure ? `: ${placementError || tr('Order failed')}` : ''}`;
    const rowComment = isPendingPlacement
      ? placementSummary
      : `${rowSummary}\n${tr('Ticket: {{value0}}', { value0: ticketLabel })}\n${modifyPositionLabel} · ${contextMenuLabel}`;
    const sameSideDirection = normalizedSide === 'SELL' ? tr('Sell') : tr('Buy');
    const oppositeSideDirection = normalizedSide === 'SELL' ? tr('Buy') : tr('Sell');
    const shareBaseLabel = tr('Share position');
    const reverseBaseLabel = `${tr('Reverse position')} (${tr('Trade')} ${lotsLabel} ${tr('Lots')} ${oppositeSideDirection})`;
    const doubleBaseLabel = `${tr('Double position')} (${tr('Trade')} ${lotsLabel} ${tr('Lots')} ${sameSideDirection})`;
    return {
      placementLabel, ticketLabel, timeLabel, openPriceLabel, stopLossLabel, takeProfitLabel,
      volumeTitleLabel, magicNumberLabel, magicNumberTitle,
      placementSummary, rowComment,
      stopLossTitle: showSl ? `${tr('Stop Loss: {{value0}}', { value0: stopLossLabel })} · ${modifyPositionLabel}` : '',
      takeProfitTitle: showTp ? `${tr('Take Profit: {{value0}}', { value0: takeProfitLabel })} · ${modifyPositionLabel}` : '',
      stopLossActionLabel: showSl ? `${modifyPositionLabel} · ${tr('Stop Loss:')} #${positionId}` : '',
      takeProfitActionLabel: showTp ? `${modifyPositionLabel} · ${tr('Take Profit:')} #${positionId}` : '',
      shareActionLabel: isPendingPlacement ? `${placementLabel} · ${shareBaseLabel}` : shareBaseLabel,
      shareTitle: isPendingPlacement ? rowComment : shareBaseLabel,
      reverseActionLabel: isPendingPlacement ? `${placementLabel} · ${reverseBaseLabel}` : reverseBaseLabel,
      reverseTitle: isPendingPlacement ? rowComment : reverseBaseLabel,
      doubleActionLabel: isPendingPlacement ? `${placementLabel} · ${doubleBaseLabel}` : doubleBaseLabel,
      doubleTitle: isPendingPlacement ? rowComment : doubleBaseLabel,
      closeActionLabel: isPendingPlacement ? placementLabel : tr('Close position {{value0}}', { value0: ticket }),
      closeTitle: isPendingPlacement ? rowComment : tr('Close position {{value0}}', { value0: ticketLabel }),
    };
  }, [
    contextMenuLabel, formatTradeLevel, formatTradePrice, formatTradeTime, isPendingPlacement,
    isTerminalPlacementFailure, lotsLabel, modifyPositionLabel, normalizedSide, openTime, placementError, placementPlaceholder,
    placementState, positionDigits, positionId, rawMagicNumber, rawOpenPrice, rawStopLoss, rawTakeProfit,
    showMagicNumber, showPriceOpen, showSl, showTime, showTp, showVolume,
    sideLabel, symbolLabel, ticket, tr, volumeLabel, volumeMode,
  ]);

  // Rows built by applyLiveQuoteToPosition already carry the live profit; other rows resolve it here.
  const profitValue = !showProfit
    ? null
    : (position as { profitSource?: unknown }).profitSource !== undefined
      ? ((position as { livePnL?: number | null }).livePnL ?? null)
      : (resolveTradeProfit(position).value as number | null);
  const pointsValue = showProfit && profitMode === 'points' ? getTradePointsValue(position) : null;
  const profitIsPositive = !showProfit
    ? false
    : profitMode === 'points'
      ? pointsValue !== null && pointsValue >= 0
      : profitValue !== null && profitValue >= 0;
  const profitIsAvailable = !showProfit
    ? false
    : profitMode === 'points'
      ? pointsValue !== null
      : profitValue !== null;
  const needLivePrice = showPriceCurrent || showMarketValue || showChangePercent;
  const rawCurrentPrice = !needLivePrice
    ? null
    : position.hasBackendCurrentPrice === false
      ? null : toBackendFinancialNumber(position.price_current ?? position.current_price ?? position.currentPrice);
  const currentPriceLabel = !showPriceCurrent
    ? ''
    : isPendingPlacement ? placementPlaceholder
      : rawCurrentPrice === null ? METRIC_UNAVAILABLE : formatTradePrice(rawCurrentPrice, symbolLabel, positionDigits);
  const effectiveMarketPrice = rawCurrentPrice !== null && Number.isFinite(rawCurrentPrice) && rawCurrentPrice > 0
    ? rawCurrentPrice
    : rawOpenPrice;
  const marketValue = !showMarketValue || isPendingPlacement
    ? null
    : computeTradeMarketValue(effectiveMarketPrice, position.volume, getTradeContractSize(position));
  const marketValueLabel = !showMarketValue
    ? ''
    : isPendingPlacement || marketValue === null
      ? METRIC_UNAVAILABLE
      : formatTradeGroupedNumber(marketValue, 2);
  const changePercent = !showChangePercent || isPendingPlacement
    ? null
    : computeTradeChangePercent(rawOpenPrice, rawCurrentPrice);
  const changePercentLabel = !showChangePercent
    ? ''
    : isPendingPlacement
      ? METRIC_UNAVAILABLE
      : formatTradeChangePercentValue(changePercent);
  const changePercentColorClass = isPendingPlacement || changePercent === null
    ? 'text-zinc-500'
    : changePercent > 0
      ? 'text-profit'
      : changePercent < 0
        ? 'text-loss'
        : 'text-zinc-100';
  const profitLabel = !showProfit
    ? ''
    : isPendingPlacement ? placementPlaceholder
      : profitMode === 'points' ? formatTradePoints(position)
        : profitValue === null || Number.isNaN(profitValue) ? METRIC_UNAVAILABLE : formatMoney(profitValue);
  const profitTitleLabel = useMemo(() => tr(profitMode === 'points' ? 'Profit Points' : 'Profit'), [profitMode, tr]);
  const swap = position.swap;
  const swapLabel = useMemo(() => (showSwap ? formatMoney(swap) : ''), [formatMoney, showSwap, swap]);
  const commission = position.commission;
  const commissionLabel = useMemo(() => (showCommission ? formatMoney(commission) : ''), [commission, formatMoney, showCommission]);
  const updateTime = position.time_update;
  const timeUpdateLabel = useMemo(() => (showTimeUpdate ? formatTradeTime(updateTime) : ''), [formatTradeTime, showTimeUpdate, updateTime]);

  const isSelectableSymbol = !isPendingPlacement && isCopyableCellValue(symbolLabel);
  const isSelectableTicket = !isPendingPlacement && isCopyableCellValue(ticketLabel);
  const isSelectableTime = !isPendingPlacement && isCopyableCellValue(timeLabel);
  const isSelectableTimeUpdate = !isPendingPlacement && isCopyableCellValue(timeUpdateLabel);

  const leadingCells = useMemo(() => (
    <Fragment>
      {/* symbol */}
      <td
        className={`pl-4 pr-1.5 py-[2px] ${cellDividerClass} text-left font-normal text-zinc-100 whitespace-nowrap${isSelectableSymbol ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
        title={tr('Symbol: {{value0}}', { value0: symbolLabel })}
        onDoubleClick={isSelectableSymbol ? stopCopyableCellDoubleClick : undefined}
        onContextMenu={isSelectableSymbol ? handleCopyableCellContextMenu : undefined}
      >
        {isPendingPlacement && !showTicket ? (
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{symbolLabel}</span>
            <span className={`truncate ${isTerminalPlacementFailure ? 'text-loss' : 'text-zinc-400'}`}>{placementLabel}</span>
          </span>
        ) : <span>{symbolLabel}</span>}
      </td>

      {/* ticket */}
      {showTicket && (
        <td
          className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 font-normal tabular-nums truncate${isSelectableTicket ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
          title={isPendingPlacement ? placementSummary : tr('Ticket: {{value0}}', { value0: ticketLabel })}
          onDoubleClick={isSelectableTicket ? stopCopyableCellDoubleClick : undefined}
          onContextMenu={isSelectableTicket ? handleCopyableCellContextMenu : undefined}
        >
          {ticketLabel}
        </td>
      )}

      {/* time_create */}
      {showTime && (
        <td
          className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 whitespace-nowrap${isSelectableTime ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
          title={tr('Open time: {{value0}}', { value0: timeLabel })}
          onDoubleClick={isSelectableTime ? stopCopyableCellDoubleClick : undefined}
          onContextMenu={isSelectableTime ? handleCopyableCellContextMenu : undefined}
        >
          {timeLabel}
        </td>
      )}

      {/* side */}
      {isColumnVisible('side') && (
        <td className={`rtx-trade-side-cell px-1.5 py-[2px] ${cellDividerClass} text-center font-normal text-[13px] text-zinc-100`} title={tr('Type: {{value0}}', { value0: tr(sideLabel) })}>
          <div className="flex items-center justify-center">
            <span>{tr(sideLabel)}</span>
          </div>
        </td>
      )}

      {/* volume */}
      {showVolume && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center font-normal text-zinc-100 tabular-nums`} title={volumeTitleLabel}>
          {volumeLabel}
        </td>
      )}

      {/* price_open */}
      {showPriceOpen && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums`} title={tr('Open price: {{value0}}', { value0: openPriceLabel })}>
          {openPriceLabel}
        </td>
      )}
    </Fragment>
  ), [cellDividerClass, isColumnVisible, isPendingPlacement, isSelectableSymbol, isSelectableTicket, isSelectableTime, isTerminalPlacementFailure, openPriceLabel, placementLabel, placementSummary, showPriceOpen, showTicket, showTime, showVolume, sideLabel, symbolLabel, ticketLabel, timeLabel, tr, volumeLabel, volumeTitleLabel]);

  const accountCells = useMemo(() => (
    <Fragment>
      {/* commission */}
      {showCommission && (
        <td
          className={`px-1.5 py-[2px] ${cellDividerClass} text-center tabular-nums ${Number(commission) < 0 ? 'text-[#f87171]' : 'text-zinc-100'}`}
          title={tr('Commission: {{value0}}', { value0: commissionLabel })}
        >
          {commissionLabel}
        </td>
      )}

      {/* swap */}
      {showSwap && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums`} title={tr('Swap: {{value0}}', { value0: swapLabel })}>{swapLabel}</td>
      )}

      {/* account_login */}
      {isColumnVisible('accountLogin') && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 whitespace-nowrap tabular-nums`} title={tr('Account login: {{value0}}', { value0: accountLoginLabel })}>
          {accountLoginLabel}
        </td>
      )}
    </Fragment>
  ), [accountLoginLabel, cellDividerClass, commission, commissionLabel, isColumnVisible, showCommission, showSwap, swapLabel, tr]);

  const updatedTimeCell = useMemo(() => (
    showTimeUpdate ? (
      <td
        className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 whitespace-nowrap tabular-nums${isSelectableTimeUpdate ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
        title={tr('Last update: {{value0}}', { value0: timeUpdateLabel })}
        onDoubleClick={isSelectableTimeUpdate ? stopCopyableCellDoubleClick : undefined}
        onContextMenu={isSelectableTimeUpdate ? handleCopyableCellContextMenu : undefined}
      >
        {timeUpdateLabel}
      </td>
    ) : null
  ), [cellDividerClass, isSelectableTimeUpdate, showTimeUpdate, timeUpdateLabel, tr]);

  const magicNumberCell = useMemo(() => (
    showMagicNumber ? (
      <td
        className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 font-normal tabular-nums`}
        title={magicNumberTitle}
      >
        {magicNumberLabel}
      </td>
    ) : null
  ), [cellDividerClass, magicNumberLabel, magicNumberTitle, showMagicNumber]);

  const commentCell = useMemo(() => (
    <Fragment>
      {/* comment */}
      {isColumnVisible('comment') && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 truncate`} title={tr('Comment: {{value0}}', { value0: commentLabel })}>
          {commentLabel}
        </td>
      )}
    </Fragment>
  ), [cellDividerClass, commentLabel, isColumnVisible, tr]);

  const slCell = useMemo(() => {
    if (!showSl) return null;
    return (
      <td
        className={`rtx-trade-sl-cell px-0 py-[2px] ${cellDividerClass} text-center tabular-nums`}
        title={stopLossTitle}
        onClick={(event) => {
          event.stopPropagation();
          if (isActionDisabled) return;
          setSelectedPositionKey(positionKey);
          openModifyPosition(latestPositionRef.current);
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          if (isActionDisabled) return;
          setSelectedPositionKey(positionKey);
          openModifyPosition(latestPositionRef.current);
        }}
      >
        <button
          type="button"
          className={`rtx-trade-sl-value w-full cursor-pointer bg-transparent px-1 text-center font-normal ${Number(rawStopLoss) > 0 ? 'text-[#ff7676]' : 'text-zinc-100'}`}
          disabled={isActionDisabled}
          aria-label={stopLossActionLabel}
        >
          {stopLossLabel}
        </button>
      </td>
    );
  }, [cellDividerClass, isActionDisabled, openModifyPosition, positionKey, rawStopLoss, setSelectedPositionKey, showSl, stopLossActionLabel, stopLossLabel, stopLossTitle]);

  const tpCell = useMemo(() => {
    if (!showTp) return null;
    return (
      <td
        className={`rtx-trade-tp-cell px-0 py-[2px] ${cellDividerClass} text-center tabular-nums`}
        title={takeProfitTitle}
        onClick={(event) => {
          event.stopPropagation();
          if (isActionDisabled) return;
          setSelectedPositionKey(positionKey);
          openModifyPosition(latestPositionRef.current);
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          if (isActionDisabled) return;
          setSelectedPositionKey(positionKey);
          openModifyPosition(latestPositionRef.current);
        }}
      >
        <button
          type="button"
          className={`rtx-trade-tp-value w-full cursor-pointer bg-transparent px-1 text-center font-normal ${Number(rawTakeProfit) > 0 ? 'text-profit' : 'text-zinc-100'}`}
          disabled={isActionDisabled}
          aria-label={takeProfitActionLabel}
        >
          {takeProfitLabel}
        </button>
      </td>
    );
  }, [cellDividerClass, isActionDisabled, openModifyPosition, positionKey, rawTakeProfit, setSelectedPositionKey, showTp, takeProfitActionLabel, takeProfitLabel, takeProfitTitle]);

  const positionVolume = position.volume;
  const actionsCell = useMemo(() => (
    <td
      className="pl-2.5 pr-4 py-[2px] text-center whitespace-nowrap"
      onDoubleClick={(event) => {
        event.stopPropagation();
      }}
    >
      <div className="rtx-trade-row-actions flex items-center justify-center gap-[7px]">
        <button
          type="button"
          aria-label={shareActionLabel}
          title={shareTitle}
          disabled={isPendingPlacement}
          onClick={(event) => {
            event.stopPropagation();
            if (isPendingPlacement) return;
            const numericTicket = Number(ticket ?? positionId);
            const parsedTime = typeof openTime === 'number'
              ? (openTime > 1_000_000_000_000 ? Math.floor(openTime / 1000) : Math.floor(openTime))
              : typeof openTime === 'string' && openTime.trim()
                ? Math.floor(new Date(openTime).getTime() / 1000)
                : 0;
            const shareUrl = buildTradeShareUrl({
              version: 1,
              ticket: Number.isFinite(numericTicket) && numericTicket > 0 ? Math.floor(numericTicket) : 0,
              symbol: symbolLabel,
              timeframe: String(useAppStore.getState().timeframe || 'M1'),
              side: normalizedSide,
              volume: Number(positionVolume) || 0,
              entryPrice: Number.isFinite(rawOpenPrice) && rawOpenPrice > 0 ? rawOpenPrice : 0,
              entryTime: Number.isFinite(parsedTime) && parsedTime > 0 ? parsedTime : 0,
              sl: Number(rawStopLoss) || 0,
              tp: Number(rawTakeProfit) || 0,
            });
            void copyTextToClipboard(shareUrl);
          }}
          className="rtx-trade-action-button rtx-trade-share-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-zinc-100 transition-colors hover:border-zinc-500/70 hover:bg-[#4b5262] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 disabled:cursor-default disabled:opacity-45"
        >
          {SHARE_ICON_SVG}
        </button>

        <button
          type="button"
          aria-label={reverseActionLabel}
          title={reverseTitle}
          disabled={isActionDisabled}
          onClick={(event) => {
            event.stopPropagation();
            if (isActionDisabled) return;
            const targetTicket = Number(positionId ?? ticket);
            if (!Number.isFinite(targetTicket) || targetTicket <= 0) return;
            dispatchChartPositionAction({
              action: 'reverse',
              ticket: targetTicket,
              symbol: symbolLabel,
            });
          }}
          className="rtx-trade-action-button rtx-trade-reverse-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-zinc-100 transition-colors hover:border-zinc-500/70 hover:bg-[#4b5262] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 disabled:cursor-default disabled:opacity-45"
        >
          {REVERSE_ICON_SVG}
        </button>

        <button
          type="button"
          aria-label={doubleActionLabel}
          title={doubleTitle}
          disabled={isActionDisabled}
          onClick={(event) => {
            event.stopPropagation();
            if (isActionDisabled) return;
            const targetTicket = Number(positionId ?? ticket);
            if (!Number.isFinite(targetTicket) || targetTicket <= 0) return;
            dispatchChartPositionAction({
              action: 'double',
              ticket: targetTicket,
              symbol: symbolLabel,
            });
          }}
          className="rtx-trade-action-button rtx-trade-double-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-zinc-100 transition-colors hover:border-zinc-500/70 hover:bg-[#4b5262] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 disabled:cursor-default disabled:opacity-45"
        >
          {DOUBLE_ICON_SVG}
        </button>

        <button
          type="button"
          aria-label={closeActionLabel}
          title={closeTitle}
          disabled={isActionDisabled}
          onClick={(event) => {
            event.stopPropagation();
            if (isActionDisabled) return;
            const currentPos = latestPositionRef.current;
            if (onOpenCloseDialog && oneClickTrading !== true) {
              onOpenCloseDialog(currentPos);
              return;
            }
            onClosePosition(currentPos.id);
          }}
          className="rtx-trade-action-button rtx-trade-close-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-[13px] font-normal leading-none text-zinc-100 transition-colors hover:border-red-500/70 hover:bg-[#dc2626] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-400 disabled:cursor-default disabled:opacity-45"
        >
          {isPendingPlacement ? (
            isTerminalPlacementFailure ? '!' : '…'
          ) : CLOSE_ICON_SVG}
        </button>
      </div>
    </td>
  ), [
    closeActionLabel, closeTitle, doubleActionLabel, doubleTitle, isActionDisabled, isPendingPlacement,
    isTerminalPlacementFailure, normalizedSide, onClosePosition, onOpenCloseDialog, oneClickTrading, openTime,
    positionId, positionVolume, rawOpenPrice, rawStopLoss, rawTakeProfit, reverseActionLabel, reverseTitle,
    shareActionLabel, shareTitle, symbolLabel, ticket,
  ]);

  const handleRowClick = useCallback(() => {
    if (!isPendingPlacement) setSelectedPositionKey(positionKey);
  }, [isPendingPlacement, positionKey, setSelectedPositionKey]);

  const handleRowDoubleClick = useCallback(() => {
    if (isActionDisabled) return;
    setSelectedPositionKey(positionKey);
    openModifyPosition(latestPositionRef.current);
  }, [isActionDisabled, openModifyPosition, positionKey, setSelectedPositionKey]);

  const handleRowContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    event.stopPropagation();
    if (isPendingPlacement) {
      event.preventDefault();
      return;
    }
    handleTradeContextMenu(event, latestPositionRef.current);
  }, [handleTradeContextMenu, isPendingPlacement]);

  return (
    <tr
      title={rowComment}
      data-placement-state={isPendingPlacement ? placementState : undefined}
      data-row-parity={rowParity}
      aria-selected={isSelected}
      className={`rtx-trade-row h-[30px] ${isSelected ? 'rtx-trade-row--selected' : ''} transition-colors group cursor-default`}
      onClick={handleRowClick}
      onDoubleClick={handleRowDoubleClick}
      onContextMenu={handleRowContextMenu}
    >
      {leadingCells}

      {slCell}

      {tpCell}

      {/* price_current */}
      {showPriceCurrent && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 font-normal tabular-nums`} title={tr('Current price: {{value0}}', { value0: currentPriceLabel })}>
          {currentPriceLabel}
        </td>
      )}

      {/* market_value */}
      {showMarketValue && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 font-normal tabular-nums`} title={tr('Market Value: {{value0}}', { value0: marketValueLabel })}>
          {marketValueLabel}
        </td>
      )}

      {accountCells}

      {updatedTimeCell}

      {/* change_percent */}
      {showChangePercent && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center font-normal tabular-nums ${changePercentColorClass}`} title={tr('Change %: {{value0}}', { value0: changePercentLabel })}>
          {changePercentLabel}
        </td>
      )}

      {magicNumberCell}

      {commentCell}

      {/* profit */}
      {showProfit && (
        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center font-normal tabular-nums ${!profitIsAvailable ? 'text-zinc-500' : profitIsPositive ? 'rtx-trade-profit-value--positive text-profit' : 'rtx-trade-profit-value--negative text-loss'}`} title={`${profitTitleLabel}: ${profitLabel}`}>
          {profitLabel}
        </td>
      )}

      {actionsCell}
    </tr>
  );
});

const filterVisibleTradePositions = (positions: ToolboxTradePosition[]): ToolboxTradePosition[] => {
  for (let i = 0; i < positions.length; i += 1) {
    const state = positions[i].placementState;
    if (state === 'rejected' || state === 'expired' || state === 'failed') {
      return positions.filter((position) => (
        position.placementState !== 'rejected'
        && position.placementState !== 'expired'
        && position.placementState !== 'failed'
      ));
    }
  }
  return positions;
};

export function TradeTable({
  account,
  autoArrange = true,
  columnWidths,
  displayedLivePositions,
  metricsPositions,
  tradeOverrides,
  metricsNow,
  totalSwap,
  totalCommission,
  openCount,
  formatMarginLevel,
  error,
  footerCloseColumnWidth,
  footerMetricMenuOpen,
  footerProfitColumnWidth,
  formatMoney,
  formatTradeLevel,
  formatTradePoints,
  formatTradePrice,
  formatTradeTime,
  formatTradeVolume,
  getPositionKey,
  getTradeContractSize = getExposureContractSize,
  getTradePointsValue,
  handleTradeContextMenu,
  isColumnVisible,
  loading,
  onClosePosition,
  onOpenCloseDialog,
  oneClickTrading,
  openModifyPosition,
  profitMode,
  readOnly = false,
  resizingColumn,
  selectedPositionKey,
  setColumnWidths,
  setSelectedPositionKey,
  showGrid = true,
  sortState,
  startColumnResize,
  toggleFooterMetricMenu,
  toggleSort,
  visibleFooterMetrics,
  visibleOptionalColumnCount,
  visibleTradeColumns,
  visibleTradeTableWidth,
  volumeMode = 'lots',
}: TradeTableProps) {
  const tr = useUiTranslation();
  const visibleLivePositions = useMemo(
    () => filterVisibleTradePositions(displayedLivePositions),
    [displayedLivePositions],
  );
  const headerShellRef = useRef<HTMLDivElement | null>(null);
  const headerBarRef = useRef<HTMLDivElement | null>(null);
  const headerTableRef = useRef<HTMLTableElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const footerScrollRef = useRef<HTMLDivElement | null>(null);

  const syncFooterHorizontalScroll = useCallback(() => {
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    const left = scroller.scrollLeft;
    const headerBar = headerBarRef.current;
    if (headerBar && headerBar.scrollLeft !== left) {
      headerBar.scrollLeft = left;
    }
    const footer = footerScrollRef.current;
    if (footer && footer.scrollLeft !== left) {
      footer.scrollLeft = left;
    }
  }, []);

  const totalRows = visibleLivePositions.length;
  const windowed = totalRows > WINDOW_THRESHOLD;
  const [win, setWin] = useState({ first: 0, rows: WINDOW_DEFAULT_ROWS });
  const [rowHeight, setRowHeight] = useState(WINDOW_DEFAULT_ROW_HEIGHT);
  const rowHeightRef = useRef(WINDOW_DEFAULT_ROW_HEIGHT);
  const hasMeasuredRowHeightRef = useRef(false);

  const updateWindow = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const rh = rowHeightRef.current;
    const first = Math.max(0, Math.floor(container.scrollTop / rh));
    const rows = container.clientHeight > 0 ? Math.ceil(container.clientHeight / rh) + 1 : WINDOW_DEFAULT_ROWS;
    setWin((previous) => (previous.first === first && previous.rows === rows ? previous : { first, rows }));
  }, []);

  const handleScroll = useCallback(() => {
    syncFooterHorizontalScroll();
    if (windowed) updateWindow();
  }, [syncFooterHorizontalScroll, windowed, updateWindow]);

  const handleHeaderWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    const scroller = scrollContainerRef.current;
    if (!scroller || event.deltaX === 0) return;
    scroller.scrollLeft += event.deltaX;
    syncFooterHorizontalScroll();
  }, [syncFooterHorizontalScroll]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!windowed || !container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(updateWindow);
    observer.observe(container);
    return () => observer.disconnect();
  }, [windowed, updateWindow]);

  // Measure the row height once when windowing first applies (no layout reads on quote renders).
  const hasRows = totalRows > 0;
  useLayoutEffect(() => {
    if (!windowed || hasMeasuredRowHeightRef.current || !hasRows) return;
    const row = scrollContainerRef.current?.querySelector<HTMLElement>('tbody > tr:not([data-rtx-spacer])');
    const measured = row?.offsetHeight ?? 0;
    if (measured > 0) {
      hasMeasuredRowHeightRef.current = true;
      if (Math.abs(measured - rowHeightRef.current) > 0.25) {
        rowHeightRef.current = measured;
        setRowHeight(measured);
        updateWindow();
      }
    }
  }, [windowed, hasRows, updateWindow]);

  // Clamp scrollTop and resync the window whenever the list shrinks, grows or crosses the threshold,
  // so closing rows while scrolled can never leave an empty window.
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (totalRows === 0) {
      container.scrollTop = 0;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- window state must follow the scroll container synchronously
      setWin((prev) => (prev.first === 0 && prev.rows === WINDOW_DEFAULT_ROWS ? prev : { first: 0, rows: WINDOW_DEFAULT_ROWS }));
      return;
    }
    const visibleHeight = container.clientHeight > 0 ? container.clientHeight : win.rows * rowHeight;
    const maxScrollTop = Math.max(0, totalRows * rowHeight - visibleHeight);
    if (container.scrollTop > maxScrollTop) container.scrollTop = maxScrollTop;
    if (!windowed) {
      setWin((prev) => (prev.first === 0 ? prev : { ...prev, first: 0 }));
      return;
    }
    updateWindow();
    // win.rows is read only as the fallback height; the window is resynced by updateWindow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalRows, windowed, rowHeight, updateWindow]);

  useLayoutEffect(() => {
    const scroller = scrollContainerRef.current;
    const footer = footerScrollRef.current;
    if (!scroller || !footer) return undefined;

    const syncChromeLayout = () => {
      const scrollbarGutter = Math.max(0, scroller.offsetWidth - scroller.clientWidth);
      const gutterPadding = scrollbarGutter > 0 ? `${scrollbarGutter}px` : '';
      const scrollLeft = scroller.scrollLeft;
      const bodyTableWidth = tableRef.current?.getBoundingClientRect().width ?? 0;

      const headerShell = headerShellRef.current;
      if (headerShell && headerShell.style.paddingRight !== gutterPadding) {
        headerShell.style.paddingRight = gutterPadding;
      }
      const headerTable = headerTableRef.current;
      if (headerTable) {
        const nextWidth = bodyTableWidth > 0
          ? `${bodyTableWidth}px`
          : (autoArrange ? '100%' : `${visibleTradeTableWidth}px`);
        const nextMinWidth = bodyTableWidth > 0 ? `${bodyTableWidth}px` : `${visibleTradeTableWidth}px`;
        if (headerTable.style.width !== nextWidth) headerTable.style.width = nextWidth;
        if (headerTable.style.minWidth !== nextMinWidth) headerTable.style.minWidth = nextMinWidth;
      }
      const headerBar = headerBarRef.current;
      if (headerBar && headerBar.scrollLeft !== scrollLeft) {
        headerBar.scrollLeft = scrollLeft;
      }

      if (footer.style.paddingRight !== gutterPadding) {
        footer.style.paddingRight = gutterPadding;
      }
      if (footer.scrollLeft !== scrollLeft) {
        footer.scrollLeft = scrollLeft;
      }
    };

    syncChromeLayout();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncChromeLayout) : null;
    observer?.observe(scroller);
    if (tableRef.current) observer?.observe(tableRef.current);
    return () => observer?.disconnect();
    // Row count is intentionally not a dependency: the table's height changes with every added or
    // removed row, which already fires this ResizeObserver, so the observer is not torn down per trade.
  }, [autoArrange, visibleTradeTableWidth]);

  let columnVisibilityMask = 0;
  for (let i = 0; i < TRADE_COLUMN_DEFS.length; i += 1) {
    if (isColumnVisible(TRADE_COLUMN_DEFS[i].key)) {
      columnVisibilityMask |= (1 << i);
    }
  }
  const stableIsColumnVisible = useCallback(
    (key: TradeColumnKey) => (columnVisibilityMask & (1 << TRADE_COLUMN_INDEX_BY_KEY[key])) !== 0,
    [columnVisibilityMask],
  );

  const closeColumnWidth = Math.max(columnWidths.close || 0, TRADE_FIXED_COLUMN_DEFS.close.minWidth);
  const headerDividerClass = showGrid ? 'border-r border-zinc-700/70' : '';

  const { tableColgroup, tableHead } = useMemo(() => {
    const toColumnWidthStyle = (width: number) => (
      autoArrange && visibleTradeTableWidth > 0 ? `${(width / visibleTradeTableWidth) * 100}%` : `${width}px`
    );

    const renderColumnResizeHandle = (key: TradeColumnWidthKey) => (
      <button
        type="button"
        aria-label={tr('Resize {{value0}} column', { value0: tr(getTradeColumnDef(key).label) })}
        title={tr('Resize {{value0}} column', { value0: tr(getTradeColumnDef(key).label) })}
        tabIndex={-1}
        className={`absolute right-0 top-0 z-20 h-full w-[5px] translate-x-1/2 cursor-default border-0 bg-transparent p-0 ${resizingColumn === key ? 'bg-sky-400/70' : 'hover:bg-sky-400/50'}`}
        onMouseDown={(event) => startColumnResize(event, key)}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setColumnWidths(previous => ({
            ...previous,
            [key]: getTradeColumnDef(key).defaultWidth,
          }));
        }}
      />
    );

    const renderSortableHeader = (
      key: TradeColumnWidthKey,
      label: string,
      sortColumn: TradeSortColumn,
    ) => {
      const isSymbolColumn = key === 'symbol';
      return (
        <th
          key={key}
          className={`relative py-[3px] whitespace-nowrap ${headerDividerClass} ${isSymbolColumn ? 'pl-4 pr-1.5 text-left' : 'px-1.5 text-center'}`}
          style={{ width: toColumnWidthStyle(columnWidths[key]) }}
          title={tr(TRADE_COLUMN_HOVER_COMMENTS[key])}
          aria-sort={sortState?.column === sortColumn ? (sortState.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
        >
          <button
            type="button"
            title={tr('Sort by {{value0}}', { value0: tr(label) })}
            onClick={() => toggleSort(sortColumn)}
            className={`relative flex w-full cursor-default items-center whitespace-nowrap hover:text-white ${isSymbolColumn ? 'justify-start pl-0 pr-2 text-left' : 'justify-center px-2 text-center'}`}
          >
            <span className="whitespace-nowrap">{tr(label)}</span>
            <span className="absolute right-0 inline-block w-[8px] text-center text-zinc-500">
              {sortState?.column === sortColumn ? (sortState.direction === 'asc' ? '^' : 'v') : ''}
            </span>
          </button>
          {renderColumnResizeHandle(key)}
        </th>
      );
    };

    const renderHeader = (column: TradeColumnDef) => {
      const displayLabel = column.key === 'volume' && volumeMode === 'amounts' ? 'Amount' : column.label;
      return (
        <th
          key={column.key}
          className={`relative px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}
          style={{ width: toColumnWidthStyle(columnWidths[column.key]) }}
          title={tr(TRADE_COLUMN_HOVER_COMMENTS[column.key])}
        >
          <span className="block px-2 whitespace-nowrap">{tr(displayLabel)}</span>
          {renderColumnResizeHandle(column.key)}
        </th>
      );
    };

    return {
      tableColgroup: (
        <colgroup>
          <col style={{ width: toColumnWidthStyle(columnWidths.symbol) }} />
          {visibleTradeColumns.map(column => (
            <col key={column.key} style={{ width: toColumnWidthStyle(columnWidths[column.key]) }} />
          ))}
          <col style={{ width: toColumnWidthStyle(closeColumnWidth) }} />
        </colgroup>
      ),
      tableHead: (
        <thead className="rtx-trade-table__head sticky top-0 bg-[#17181c] text-[#c9cfdb] z-10 font-normal text-[12px] leading-[18px] uppercase border-y border-zinc-700/70 select-none shadow-[0_1px_0_0_rgba(255,255,255,0.04)]">
          <tr className="h-[30px]">
            {renderSortableHeader('symbol', 'Symbol', 'symbol')}
            {visibleTradeColumns.map(column => {
              if (column.key === 'ticket') return renderSortableHeader('ticket', column.label, 'ticket');
              if (column.key === 'time') return renderSortableHeader('time', column.label, 'time_create');
              if (column.key === 'profit') return renderSortableHeader('profit', column.label, 'profit');
              return renderHeader(column);
            })}
            <th
              className="pl-2.5 pr-4 py-[3px] text-center whitespace-nowrap"
              style={{ width: toColumnWidthStyle(closeColumnWidth) }}
              aria-label={tr('Close position')}
              title={tr(TRADE_COLUMN_HOVER_COMMENTS.close)}
            >
              <span className="block px-2 whitespace-nowrap">{tr('Actions')}</span>
            </th>
          </tr>
        </thead>
      ),
    };
  }, [
    autoArrange, closeColumnWidth, columnWidths, headerDividerClass, resizingColumn, setColumnWidths, sortState,
    startColumnResize, toggleSort, tr, visibleTradeColumns, visibleTradeTableWidth, volumeMode,
  ]);

  // Clamp the window during render so closing rows while scrolled never renders an empty window.
  const maxFirst = Math.max(0, totalRows - win.rows);
  const clampedFirst = Math.min(win.first, maxFirst);
  const winFrom = windowed ? Math.max(0, clampedFirst - WINDOW_OVERSCAN) : 0;
  const winTo = windowed ? Math.min(totalRows, clampedFirst + win.rows + WINDOW_OVERSCAN) : totalRows;

  // Account publications update the footer without reformatting every trade row.
  const tableBody = (
    <TradeTableBody
      displayedLivePositions={visibleLivePositions}
      tradeOverrides={tradeOverrides}
      windowed={windowed}
      winFrom={winFrom}
      winTo={winTo}
      rowHeight={rowHeight}
      error={error}
      formatMoney={formatMoney}
      formatTradeLevel={formatTradeLevel}
      formatTradePoints={formatTradePoints}
      formatTradePrice={formatTradePrice}
      formatTradeTime={formatTradeTime}
      formatTradeVolume={formatTradeVolume}
      getPositionKey={getPositionKey}
      getTradeContractSize={getTradeContractSize}
      getTradePointsValue={getTradePointsValue}
      handleTradeContextMenu={handleTradeContextMenu}
      isColumnVisible={stableIsColumnVisible}
      loading={loading}
      onClosePosition={onClosePosition}
      onOpenCloseDialog={onOpenCloseDialog}
      oneClickTrading={oneClickTrading}
      openModifyPosition={openModifyPosition}
      profitMode={profitMode}
      readOnly={readOnly}
      selectedPositionKey={selectedPositionKey}
      setSelectedPositionKey={setSelectedPositionKey}
      showGrid={showGrid}
      tr={tr}
      visibleOptionalColumnCount={visibleOptionalColumnCount}
      volumeMode={volumeMode}
    />
  );

  const handleContainerContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    handleTradeContextMenu(event);
  }, [handleTradeContextMenu]);

  const tableStyle = useMemo(() => ({
    width: autoArrange ? '100%' : visibleTradeTableWidth,
    minWidth: visibleTradeTableWidth,
    fontFamily: '"Segoe UI", Tahoma, Arial, sans-serif',
    fontVariantNumeric: 'tabular-nums' as const,
    tableLayout: 'fixed' as const,
  }), [autoArrange, visibleTradeTableWidth]);

  const emptyStateStyle = useMemo(() => ({
    minWidth: `max(100%, ${visibleTradeTableWidth}px)`,
  }), [visibleTradeTableWidth]);

  return (
    <div className="rtx-trade-table-panel flex flex-1 min-h-0 flex-col overflow-hidden">
      {/* Column header stays fixed at the top outside vertical scrolling (matches HistoryTab). */}
      <div
        ref={headerShellRef}
        className="rtx-trade-header-shell shrink-0 z-10 overflow-hidden"
        onWheel={handleHeaderWheel}
        onContextMenu={handleContainerContextMenu}
      >
        <div
          ref={headerBarRef}
          className="rtx-trade-header-bar w-full overflow-hidden"
        >
          <table
            ref={headerTableRef}
            className="rtx-trade-header-table rtx-trade-table w-full shrink-0 text-center border-collapse"
            data-auto-arrange={autoArrange ? 'true' : 'false'}
            data-grid={showGrid ? 'true' : 'false'}
            style={tableStyle}
          >
            {tableColgroup}
            {tableHead}
          </table>
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        onContextMenu={handleContainerContextMenu}
        className={`rtx-trade-scroll flex flex-1 min-h-0 flex-col ${visibleLivePositions.length === 0 ? 'overflow-x-auto overflow-y-hidden' : 'overflow-auto'} overscroll-y-none scrollbar-thin scrollbar-thumb-zinc-700`}
      >
        <table
          className="rtx-trade-table w-full shrink-0 text-center border-collapse"
          ref={tableRef}
          data-auto-arrange={autoArrange ? 'true' : 'false'}
          data-grid={showGrid ? 'true' : 'false'}
          style={tableStyle}
        >
          {tableColgroup}
          {tableBody}
        </table>

        {visibleLivePositions.length === 0 && !loading && !error && (
          <div
            className="rtx-trade-empty-state flex flex-1 min-h-0 w-max min-w-full items-center justify-center text-center text-xs italic text-zinc-400"
            style={emptyStateStyle}
          >
            {tr('No open positions')}
          </div>
        )}
      </div>

      {/* Account summary stays fixed at the bottom outside vertical scrolling. */}
      <TradeTableFooter
        scrollRef={footerScrollRef}
        account={account}
        metricsPositions={metricsPositions}
        metricsNow={metricsNow}
        totalSwap={totalSwap}
        totalCommission={totalCommission}
        openCount={openCount}
        visibleTradeTableWidth={visibleTradeTableWidth}
        visibleFooterMetrics={visibleFooterMetrics}
        footerMetricMenuOpen={footerMetricMenuOpen}
        footerProfitColumnWidth={footerProfitColumnWidth}
        footerCloseColumnWidth={footerCloseColumnWidth}
        isColumnVisible={stableIsColumnVisible}
        formatMoney={formatMoney}
        formatMarginLevel={formatMarginLevel}
        showGrid={showGrid}
        toggleFooterMetricMenu={toggleFooterMetricMenu}
        tr={tr}
      />
    </div>
  );
}

type TradeTableBodyProps = Pick<TradeTableProps,
  | 'displayedLivePositions'
  | 'tradeOverrides'
  | 'error'
  | 'formatMoney'
  | 'formatTradeLevel'
  | 'formatTradePoints'
  | 'formatTradePrice'
  | 'formatTradeTime'
  | 'formatTradeVolume'
  | 'getPositionKey'
  | 'getTradePointsValue'
  | 'handleTradeContextMenu'
  | 'isColumnVisible'
  | 'loading'
  | 'onClosePosition'
  | 'onOpenCloseDialog'
  | 'oneClickTrading'
  | 'openModifyPosition'
  | 'profitMode'
  | 'readOnly'
  | 'selectedPositionKey'
  | 'setSelectedPositionKey'
  | 'visibleOptionalColumnCount'
> & {
  windowed: boolean;
  winFrom: number;
  winTo: number;
  rowHeight: number;
  showGrid: boolean;
  volumeMode: TradeVolumeMode;
  getTradeContractSize: (position: ToolboxTradePosition) => number | null;
  tr: ReturnType<typeof useUiTranslation>;
};

// Subscribes to live quotes itself and applies the latest price to the visible rows at render time;
// a quote batch costs O(visible rows), independent of the number of open trades.
const TradeTableBody = memo(function TradeTableBody({
  displayedLivePositions,
  tradeOverrides,
  windowed,
  winFrom,
  winTo,
  rowHeight,
  error,
  formatMoney,
  formatTradeLevel,
  formatTradePoints,
  formatTradePrice,
  formatTradeTime,
  formatTradeVolume,
  getPositionKey,
  getTradeContractSize,
  getTradePointsValue,
  handleTradeContextMenu,
  isColumnVisible,
  loading,
  onClosePosition,
  onOpenCloseDialog,
  oneClickTrading,
  openModifyPosition,
  profitMode,
  readOnly = false,
  selectedPositionKey,
  setSelectedPositionKey,
  showGrid,
  tr,
  visibleOptionalColumnCount,
  volumeMode,
}: TradeTableBodyProps) {
  const totalRows = displayedLivePositions.length;
  const quotesActive = totalRows > 0;
  const quotesVersion = useSyncExternalStore(
    quotesActive ? subscribeLiveQuotes : noopSubscribe,
    quotesActive ? getLiveQuotesVersion : zeroSnapshot,
    zeroSnapshot,
  );
  const liveRowCache = useMemo(() => new WeakMap<object, LiveRowCacheEntry>(), []);
  const modifyPositionLabel = useMemo(() => tr('Modify Position'), [tr]);
  const contextMenuLabel = useMemo(() => tr('Context menu'), [tr]);

  const { sliceFrom, slice, sliceKeys } = useMemo(() => {
    const from = windowed ? winFrom : 0;
    const to = windowed ? winTo : totalRows;
    const nextSlice = windowed ? displayedLivePositions.slice(from, to) : displayedLivePositions;
    const seenKeys = new Map<string, number>();
    const keys = nextSlice.map((rawPosition) => {
      const baseKey = getPositionKey(rawPosition);
      let dupIndex = seenKeys.get(baseKey) ?? 0;
      let rowKey = dupIndex === 0 ? baseKey : `${baseKey}#${dupIndex}`;
      while (seenKeys.has(rowKey)) {
        dupIndex += 1;
        rowKey = `${baseKey}#${dupIndex}`;
      }
      seenKeys.set(baseKey, dupIndex + 1);
      seenKeys.set(rowKey, 1);
      return { baseKey, rowKey };
    });
    return { sliceFrom: from, slice: nextSlice, sliceKeys: keys };
  }, [displayedLivePositions, getPositionKey, totalRows, winFrom, winTo, windowed]);

  return useMemo(() => {
    return (
      <tbody className="divide-y divide-zinc-800/90 text-[#d8dde8] text-[13px] leading-[19.5px] font-normal">
        {totalRows === 0 && (loading || error) && (
          <tr>
            <td colSpan={visibleOptionalColumnCount + 2} className="h-16 text-center text-zinc-600 text-xs italic">
              {loading ? tr('Loading open positions...') : error}
            </td>
          </tr>
        )}
        {winFrom > 0 && (
          <tr aria-hidden="true" data-rtx-spacer style={{ height: winFrom * rowHeight }}>
            <td colSpan={visibleOptionalColumnCount + 2} style={{ padding: 0, border: 0 }} />
          </tr>
        )}
        {slice.map((rawPosition, sliceIndex) => {
          const absoluteIndex = sliceFrom + sliceIndex;
          const position = applyLiveQuoteToPosition(rawPosition, tradeOverrides?.[rawPosition?.id], liveRowCache);
          const { baseKey, rowKey } = sliceKeys[sliceIndex];
          return (
            <TradeTableRow
              key={rowKey}
              position={position}
              positionKey={baseKey}
              isSelected={selectedPositionKey === baseKey}
              rowParity={absoluteIndex % 2 === 0 ? 'odd' : 'even'}
              showGrid={showGrid}
              volumeMode={volumeMode}
              getTradeContractSize={getTradeContractSize}
              tr={tr}
              modifyPositionLabel={modifyPositionLabel}
              contextMenuLabel={contextMenuLabel}
              formatMoney={formatMoney}
              formatTradeLevel={formatTradeLevel}
              formatTradePoints={formatTradePoints}
              formatTradePrice={formatTradePrice}
              formatTradeTime={formatTradeTime}
              formatTradeVolume={formatTradeVolume}
              getTradePointsValue={getTradePointsValue}
              handleTradeContextMenu={handleTradeContextMenu}
              isColumnVisible={isColumnVisible}
              onClosePosition={onClosePosition}
              onOpenCloseDialog={onOpenCloseDialog}
              oneClickTrading={oneClickTrading}
              openModifyPosition={openModifyPosition}
              profitMode={profitMode}
              readOnly={readOnly}
              setSelectedPositionKey={setSelectedPositionKey}
            />
          );
        })}
        {windowed && winTo < totalRows && (
          <tr aria-hidden="true" data-rtx-spacer style={{ height: (totalRows - winTo) * rowHeight }}>
            <td colSpan={visibleOptionalColumnCount + 2} style={{ padding: 0, border: 0 }} />
          </tr>
        )}
      </tbody>
    );
    // quotesVersion is the change signal for the live quotes read inside applyLiveQuoteToPosition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    quotesVersion, tradeOverrides, totalRows, rowHeight, windowed, winFrom, winTo,
    slice, sliceFrom, sliceKeys, error, formatMoney, formatTradeLevel, formatTradePoints,
    formatTradePrice, formatTradeTime, formatTradeVolume, getTradeContractSize, getTradePointsValue,
    handleTradeContextMenu, isColumnVisible, loading, modifyPositionLabel, contextMenuLabel,
    onClosePosition, onOpenCloseDialog, oneClickTrading, openModifyPosition,
    profitMode, readOnly, selectedPositionKey, setSelectedPositionKey, showGrid, tr, visibleOptionalColumnCount, volumeMode,
  ]);
});

type TradeTableFooterProps = {
  scrollRef: RefObject<HTMLDivElement | null>;
  account: Account | null;
  metricsPositions: readonly ToolboxTradePosition[];
  metricsNow: number;
  totalSwap: number;
  totalCommission: number;
  openCount: number;
  visibleTradeTableWidth: number;
  visibleFooterMetrics: TradeFooterMetricDef[];
  footerMetricMenuOpen: boolean;
  footerProfitColumnWidth: string;
  footerCloseColumnWidth: string;
  isColumnVisible: (key: TradeColumnKey) => boolean;
  formatMoney: (value: number | null | undefined) => string;
  formatMarginLevel: (value: number | null) => string;
  showGrid: boolean;
  toggleFooterMetricMenu: (trigger: HTMLButtonElement, position?: { x: number; y: number }) => void;
  tr: ReturnType<typeof useUiTranslation>;
};

// The footer subscribes to live quotes itself, so a quote batch re-renders only this footer and the
// visible rows, never the whole TradeTab. Totals are O(numSymbols) (see livePositionAggregates).
const TradeTableFooter = memo(function TradeTableFooter({
  scrollRef,
  account,
  metricsPositions,
  metricsNow,
  totalSwap,
  totalCommission,
  openCount,
  visibleTradeTableWidth,
  visibleFooterMetrics,
  footerMetricMenuOpen,
  footerProfitColumnWidth,
  footerCloseColumnWidth,
  isColumnVisible,
  formatMoney,
  formatMarginLevel,
  showGrid,
  toggleFooterMetricMenu,
  tr,
}: TradeTableFooterProps) {
  const res = useLiveAccountMetrics(account, metricsPositions, metricsNow);
  const accountBalance = res.balance;
  const accountCredit = res.credit;
  const liveEquity = res.equity;
  const margin = res.margin;
  const liveFreeMargin = res.freeMargin;
  const liveMarginLevel = res.marginLevel;
  const totalLivePnL = res.floatingPnL;
  const floatingProfitColor = totalLivePnL !== null && totalLivePnL > 0
    ? 'text-profit'
    : totalLivePnL !== null && totalLivePnL < 0 ? 'text-loss' : 'text-zinc-100';
  const floatingProfitLabel = totalLivePnL === null ? METRIC_UNAVAILABLE : formatMoney(totalLivePnL);
  const accountCurrency = account?.currency || 'USD';

  const footerLabels = useMemo(() => ({
    selectMetrics: tr('Select footer metrics'),
    footerMetrics: tr('Footer metrics'),
    positions: tr('Positions'),
    balance: tr('Balance'),
    credit: tr('Credit'),
    equity: tr('Equity'),
    margin: tr('Margin'),
    freeMargin: tr('Free margin'),
    marginLevel: tr('Level'),
    swap: tr('Swap'),
    commission: tr('Commission'),
    comments: {
      positions: tr(TRADE_FOOTER_METRIC_COMMENTS.positions),
      balance: tr(TRADE_FOOTER_METRIC_COMMENTS.balance),
      credit: tr(TRADE_FOOTER_METRIC_COMMENTS.credit),
      equity: tr(TRADE_FOOTER_METRIC_COMMENTS.equity),
      margin: tr(TRADE_FOOTER_METRIC_COMMENTS.margin),
      freeMargin: tr(TRADE_FOOTER_METRIC_COMMENTS.freeMargin),
      marginLevel: tr(TRADE_FOOTER_METRIC_COMMENTS.marginLevel),
      swap: tr(TRADE_FOOTER_METRIC_COMMENTS.swap),
      commission: tr(TRADE_FOOTER_METRIC_COMMENTS.commission),
    } satisfies Record<TradeFooterMetricKey, string>,
  }), [tr]);

  const staticFooterTitles = useMemo(() => ({
    positions: `${footerLabels.comments.positions}: ${openCount}`,
    balance: `${footerLabels.comments.balance}: ${accountBalance === null ? METRIC_UNAVAILABLE : `${formatMoney(accountBalance)} ${accountCurrency}`}`,
    credit: `${footerLabels.comments.credit}: ${accountCredit === null ? METRIC_UNAVAILABLE : `${formatMoney(accountCredit)} ${accountCurrency}`}`,
    margin: `${footerLabels.comments.margin}: ${margin === null ? METRIC_UNAVAILABLE : formatMoney(margin)}`,
    swap: `${footerLabels.comments.swap}: ${formatMoney(totalSwap)}`,
    commission: `${footerLabels.comments.commission}: ${formatMoney(totalCommission)}`,
  }), [accountBalance, accountCredit, accountCurrency, footerLabels, formatMoney, margin, openCount, totalCommission, totalSwap]);

  const renderFooterMetricValue = (key: TradeFooterMetricKey) => {
    switch (key) {
      case 'positions':
        return <TradeMetricValue value={openCount} />;
      case 'balance':
        return accountBalance === null ? <UnavailableTradeMetric /> : <TradeMetricValue value={accountBalance} formatFn={formatMoney} />;
      case 'credit':
        return accountCredit === null ? <UnavailableTradeMetric /> : <TradeMetricValue value={accountCredit} formatFn={formatMoney} />;
      case 'equity':
        return liveEquity === null
          ? <UnavailableTradeMetric />
          : <TradeMetricValue value={liveEquity} formatFn={formatMoney} flashDirection={false} />;
      case 'margin':
        return margin === null ? <UnavailableTradeMetric /> : <TradeMetricValue value={margin} formatFn={formatMoney} />;
      case 'freeMargin':
        return liveFreeMargin === null
          ? <UnavailableTradeMetric />
          : <TradeMetricValue value={liveFreeMargin} formatFn={formatMoney} flashDirection={false} />;
      case 'marginLevel': {
        const marginLevelColor = liveMarginLevel !== null && liveMarginLevel > 0
          ? (liveMarginLevel < 50 ? 'text-rose-400 font-semibold' : liveMarginLevel < 100 ? 'text-yellow-400 font-semibold' : undefined)
          : undefined;
        return liveMarginLevel === null
          ? <UnavailableTradeMetric />
          : <TradeMetricValue value={liveMarginLevel} formatFn={formatMarginLevel} defaultColor={marginLevelColor} flashDirection={false} />;
      }
      case 'swap':
        return <TradeMetricValue value={totalSwap} formatFn={formatMoney} defaultColor={totalSwap < 0 ? 'text-[#f87171]' : 'text-zinc-300'} />;
      case 'commission':
        return <TradeMetricValue value={totalCommission} formatFn={formatMoney} defaultColor={totalCommission < 0 ? 'text-[#f87171]' : 'text-zinc-300'} />;
      default:
        return null;
    }
  };

  const getFooterMetricComment = (key: TradeFooterMetricKey) => {
    switch (key) {
      case 'positions':
        return staticFooterTitles.positions;
      case 'balance':
        return staticFooterTitles.balance;
      case 'credit':
        return staticFooterTitles.credit;
      case 'equity':
        return `${footerLabels.comments.equity}: ${liveEquity === null ? METRIC_UNAVAILABLE : formatMoney(liveEquity)}`;
      case 'margin':
        return staticFooterTitles.margin;
      case 'freeMargin':
        return `${footerLabels.comments.freeMargin}: ${liveFreeMargin === null ? METRIC_UNAVAILABLE : formatMoney(liveFreeMargin)}`;
      case 'marginLevel':
        return `${footerLabels.comments.marginLevel}: ${formatMarginLevel(liveMarginLevel)}`;
      case 'swap':
        return staticFooterTitles.swap;
      case 'commission':
        return staticFooterTitles.commission;
    }
  };

  const profitColumnVisible = isColumnVisible('profit');
  const footerInnerStyle = useMemo(
    () => ({ minWidth: `max(100%, ${visibleTradeTableWidth}px)` }),
    [visibleTradeTableWidth],
  );
  const footerProfitStyle = useMemo(
    () => (profitColumnVisible ? { width: footerProfitColumnWidth, flex: `0 0 ${footerProfitColumnWidth}` } : undefined),
    [footerProfitColumnWidth, profitColumnVisible],
  );
  const footerCloseStyle = useMemo(
    () => ({ width: footerCloseColumnWidth, flex: `0 0 ${footerCloseColumnWidth}` }),
    [footerCloseColumnWidth],
  );

  return (
      <div
        ref={scrollRef}
        className="rtx-trade-footer z-10 shrink-0 overflow-hidden bg-[#191a1e] border-t border-zinc-700 w-full text-[13px] font-normal text-zinc-300 tabular-nums"
        data-grid={showGrid ? 'true' : 'false'}
        data-metrics-publication-token={account?.publicationToken}
        data-metrics-calculation-version={account?.calculationVersion}
        data-metrics-margin-calculation-version={account?.marginCalculationVersion}
        data-metrics-configuration-version={account?.configurationVersion}
        data-metrics-status={account?.metricsStatus ?? (liveEquity === null ? 'unavailable' : 'valid')}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.rtx-trade-footer-status');
          if (trigger) toggleFooterMetricMenu(trigger, { x: event.clientX, y: event.clientY });
        }}
      >
        <div className="rtx-trade-footer-inner flex w-max min-w-full items-center py-1" style={footerInnerStyle}>
          <div className="rtx-trade-footer-metrics flex min-w-0 items-center gap-3 px-1.5">
            <button
              type="button"
              className="rtx-trade-footer-status inline-flex h-5 w-5 shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-700/70 bg-zinc-950/35 px-0 text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
              title={footerLabels.selectMetrics}
              aria-label={footerLabels.footerMetrics}
              aria-haspopup="menu"
              aria-expanded={footerMetricMenuOpen}
              onClick={(event) => {
                event.stopPropagation();
                toggleFooterMetricMenu(event.currentTarget);
              }}
            >
              <Icon name="plus-circle" size="xs" className="text-current shrink-0" />
            </button>
            {visibleFooterMetrics.map(metric => (
              <span key={metric.key} className="rtx-trade-footer-metric" title={getFooterMetricComment(metric.key)}>
                <span className="rtx-trade-metric-label text-zinc-500">{footerLabels[metric.key]}</span>
                {renderFooterMetricValue(metric.key)}
              </span>
            ))}
          </div>
          <div className="min-w-2 flex-1" />
          {Boolean(account?.calculationVersion || account?.marginCalculationVersion) && (
            <span
              className="rtx-trade-footer-calc shrink-0 text-zinc-500"
              title={`Calculation ${account?.calculationVersion || 'unknown'} · margin ${account?.marginCalculationVersion || 'unknown'} · ${account?.metricsStatus || (liveEquity === null ? 'unavailable' : 'valid')}`}
              data-testid="trade-footer-calculation-badge"
            >
              {account?.calculationVersion || '—'}
              {' · margin '}
              {account?.marginCalculationVersion || '—'}
              {' · '}
              {account?.metricsStatus || (liveEquity === null ? 'unavailable' : 'valid')}
            </span>
          )}
          {account?.marketClosed && <span className="shrink-0 text-zinc-500">Market closed</span>}
          <span
            className={`rtx-trade-footer-floating ${profitColumnVisible ? `rtx-trade-footer-floating--profit justify-center ${showGrid ? 'border-r border-zinc-800/45' : ''}` : 'justify-end'} inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-center font-normal leading-none ${floatingProfitColor}`}
            style={footerProfitStyle}
            title={tr('Floating P/L: {{value0}} {{value1}}', { value0: floatingProfitLabel, value1: accountCurrency })}
          >
            {totalLivePnL === null
              ? <UnavailableTradeMetric />
              : (
                <TradeMetricValue
                  value={totalLivePnL}
                  formatFn={formatMoney}
                  defaultColor={floatingProfitColor}
                  flashDirection={false}
                />
              )}
            <span className="rtx-trade-footer-currency">{accountCurrency}</span>
          </span>
          <span className="rtx-trade-footer-close-spacer shrink-0" style={footerCloseStyle} aria-hidden="true" />
        </div>
      </div>
  );
});
