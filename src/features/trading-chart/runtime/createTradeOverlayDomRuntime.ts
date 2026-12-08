import type { RefObject } from 'react';
import type { ISeriesApi, SeriesType } from 'lightweight-charts';
import api from '../../../services/api';
import { useAppStore, type Order } from '../../../store/useAppStore';
import { getLiveQuote } from '../../../services/liveQuotes';
import { getLivePositionPrice, getLivePositionProfit } from '../../../services/livePositionMetrics';
import { formatChartAxisPrice, getPricePointFromDigits } from '../../../utils/chartPriceScale';
import { rememberTradeHistoryPositionLevels } from '../../../utils/tradeHistoryLevelCache';
import {
  bindChartUiTranslation,
  bindTradeLevelHoverTarget,
  computeSignedPips,
  createClusterEntryTradeControlBar,
  createClusterLevelControlBar,
  createDockedLevelChip,
  createEntryTradeControlBar,
  createTradeLevelControlBar,
  DARK_CHART_TRADE_COLORS,
  dispatchChartPositionAction,
  dispatchChartPositionModify,
  formatMoneyLabel,
  formatVolumeLots,
  LIGHT_CHART_TRADE_COLORS,
  estimateTradeLevelMoney,
  estimateTradeMoneyAtPrice,
  type ClusterEntryTradeItemSummary,
  type ClusterEntryTradeSummaryStats,
} from '../../../utils/chartTradeControls';
import { buildTradeHistoryBadgeText, formatTradeHistoryGmtTime } from '../../../utils/chartTradeHistoryPresentation';
import { buildTradeShareUrl, copyTextToClipboard } from '../../../utils/tradeShareLink';
import {
  normalizeTradeLevelDragPrice,
  protectionLevelViolation,
  roundProtectionLevelToGrid,
  tradeLevelModifyPatch,
} from '../../../utils/tradeLevelDrag';
import { readRegisteredSymbolPriceSpec } from '../../../services/dailyChangePriceModeRegistry';
import { readTradeValidationQuote } from '../../../services/tradeValidationQuote';
import { describeProtectionRefusal, formatOrderError } from '../../../utils/orderError';
import {
  handleStalePositionRefusal,
  isPositionKnownClosed,
  refuseSendForClosedPosition,
  requestPositionsRefresh,
} from '../../../utils/stalePositionRefusal';
import type { Timeframe, TradingViewChartTheme } from '../../../types/chart';
import { CHART_AXIS_FONT_FAMILY, clampAlpha, colorWithAlpha } from '../presentation/chartTheme';
import {
  getTradeOverlayCardPalette,
  getTradePlotClipLayer,
  placeTradeMarkerTooltip,
  TRADE_LEVEL_BADGE_LEFT_INSET_PX,
  TRADE_LEVEL_BADGE_STACK_OFFSET_PX,
  TRADE_LEVEL_HIT_AREA_PX,
  TRADE_LEVEL_OPTIMISTIC_GRACE_MS,
  type TradeOverlayCardTone,
  type TradeSide,
} from '../presentation/tradeOverlayPresentation';
import { formatTradeLotGroupKey, type TradePriceCluster } from '../presentation/tradeOverlayClustering';
import type { createTradeOverlayModelRuntime } from './createTradeOverlayModelRuntime';
import {
  getEntryLineColor,
  TRADE_BUY_COLOR,
  TRADE_ENTRY_LINE_BUY_COLOR,
  TRADE_ENTRY_LINE_SELL_COLOR,
  TRADE_PENDING_BUY_LINE_COLOR,
  TRADE_PENDING_SELL_LINE_COLOR,
  TRADE_SELL_COLOR,
} from './tradeOverlayRuntimeConstants';
import type {
  ActiveTradeSnapshot,
  EntryTradeControlOptions,
  HistoryNodeLayoutCache,
  OverlayNodeData,
  PriceLevelOptions,
  TradeLevelModifyRequestId,
  TradeLevelOverride,
  TradeLevelRole,
  TradeOverlayLayer,
  TradePositionRecord,
} from './tradeRuntimeContracts';

type TradeOverlayModelRuntime = ReturnType<typeof createTradeOverlayModelRuntime>;

type CreateTradeOverlayDomRuntimeOptions = {
  activeOverlayNodeDataRef: RefObject<OverlayNodeData[]>;
  activeOverlayNodesRef: RefObject<HTMLElement[]>;
  activeTradeSnapshotsRef: RefObject<Map<string, ActiveTradeSnapshot>>;
  brokerAccountSessionScope: string;
  chartThemeRef: RefObject<TradingViewChartTheme>;
  digits: number | null;
  historyOverlayNodeDataRef: RefObject<OverlayNodeData[]>;
  historyOverlayNodesRef: RefObject<HTMLElement[]>;
  isChartSurfaceLight: () => boolean;
  overlayRef: RefObject<HTMLDivElement | null>;
  pendingTradeLevelModifyRequestsRef: RefObject<Map<string, TradeLevelModifyRequestId>>;
  persistTradeLevelOverrides: () => void;
  prevTimeframeRef: RefObject<Timeframe>;
  seriesRef: RefObject<ISeriesApi<SeriesType> | null>;
  timeframe: Timeframe;
  tr: <T>(source: T, values?: Record<string, unknown>) => T;
  tradeControlLiveUpdatersRef: RefObject<Array<(positionsByTicket?: ReadonlyMap<number, TradePositionRecord>) => void>>;
  tradeLevelLastKnownLevelsRef: RefObject<Map<string, TradeLevelOverride>>;
  tradeLevelModifyRequestSeqRef: RefObject<TradeLevelModifyRequestId>;
  tradeLevelOptimisticGraceUntilRef: RefObject<Map<string, number>>;
  tradeLevelOverridesRef: RefObject<Map<string, TradeLevelOverride>>;
} & Pick<TradeOverlayModelRuntime,
  | 'deleteTradeLevelState'
  | 'formatTradeLevelBadgePrice'
  | 'getTradeLevelStateKeys'
  | 'getTradeTicketLabel'
  | 'resolveSymbolTick'
  | 'setTradeLevelState'
>;

export interface EntryClusterOverlayHandle {
  update: (
    cluster: TradePriceCluster<ActiveTradeSnapshot>,
    tradeLevels?: ReadonlyMap<string, TradeLevelOverride>,
  ) => boolean;
}

const MAX_CLUSTER_POPOVER_BUILD_ROWS = 50;
const EAGER_CLUSTER_DRAG_KEY_LIMIT = 200;

export const createTradeOverlayDomRuntime = ({
  activeOverlayNodeDataRef,
  activeOverlayNodesRef,
  activeTradeSnapshotsRef,
  brokerAccountSessionScope,
  chartThemeRef,
  deleteTradeLevelState,
  digits,
  formatTradeLevelBadgePrice,
  getTradeLevelStateKeys,
  getTradeTicketLabel,
  historyOverlayNodeDataRef,
  historyOverlayNodesRef,
  isChartSurfaceLight,
  overlayRef,
  pendingTradeLevelModifyRequestsRef,
  persistTradeLevelOverrides,
  prevTimeframeRef,
  resolveSymbolTick,
  seriesRef,
  setTradeLevelState,
  timeframe,
  tr,
  tradeControlLiveUpdatersRef,
  tradeLevelLastKnownLevelsRef,
  tradeLevelModifyRequestSeqRef,
  tradeLevelOptimisticGraceUntilRef,
  tradeLevelOverridesRef,
}: CreateTradeOverlayDomRuntimeOptions) => {
    const createCollisionOffsetFactory = () => {
      const offsets = new Map<string, number>();

      return (_role: TradeLevelRole, price: number) => {
        const y = seriesRef.current?.priceToCoordinate(price);
        const bucket = y == null || !Number.isFinite(y)
          ? (digits === null ? String(price) : price.toFixed(digits))
          : String(Math.round(y / 18));
        const key = bucket;
        const offsetIndex = offsets.get(key) ?? 0;
        offsets.set(key, offsetIndex + 1);
        return offsetIndex;
      };
    };

    const newHistoryLayoutCache = (): HistoryNodeLayoutCache => ({ placed: false, live: false, styles: {} });

    // O(1) index of active overlay nodes by (tradeKey, role) so building controls
    // for N open positions stays O(N) instead of O(N^2) scanning activeOverlayNodesRef.
    let indexedActiveNodesArray: HTMLElement[] | null = null;
    const activeNodesByTradeRole = new Map<string, HTMLElement[]>();

    const syncActiveNodeIndex = () => {
      const current = activeOverlayNodesRef.current;
      if (indexedActiveNodesArray === current) return;
      indexedActiveNodesArray = current;
      activeNodesByTradeRole.clear();
      for (let i = 0; i < current.length; i++) {
        const el = current[i];
        const tradeKey = el.dataset.tradeKey;
        const role = el.dataset.role;
        if (!tradeKey || !role) continue;
        const bucketKey = `${tradeKey}\0${role}`;
        let bucket = activeNodesByTradeRole.get(bucketKey);
        if (!bucket) {
          bucket = [];
          activeNodesByTradeRole.set(bucketKey, bucket);
        }
        bucket.push(el);
      }
    };

    const indexActiveOverlayNode = (element: HTMLElement) => {
      syncActiveNodeIndex();
      const tradeKey = element.dataset.tradeKey;
      const role = element.dataset.role;
      if (!tradeKey || !role) return;
      const bucketKey = `${tradeKey}\0${role}`;
      let bucket = activeNodesByTradeRole.get(bucketKey);
      if (!bucket) {
        bucket = [];
        activeNodesByTradeRole.set(bucketKey, bucket);
      }
      bucket.push(element);
    };

    const getActiveNodesForTradeRole = (tradeKey: string, role: string): HTMLElement[] => {
      syncActiveNodeIndex();
      const bucket = activeNodesByTradeRole.get(`${tradeKey}\0${role}`);
      return bucket ? bucket.slice() : [];
    };

    const appendOverlayNode = (element: HTMLElement, node: OverlayNodeData, layer: TradeOverlayLayer) => {
      const nodesRef = layer === 'active' ? activeOverlayNodesRef : historyOverlayNodesRef;
      const dataRef = layer === 'active' ? activeOverlayNodeDataRef : historyOverlayNodeDataRef;
      const overlayEl = overlayRef.current;
      if (overlayEl) {
        const clipsToPlot = node.kind === 'segment' || node.kind === 'marker';
        (clipsToPlot ? getTradePlotClipLayer(overlayEl) : overlayEl).appendChild(element);
      }
      if (layer === 'active') syncActiveNodeIndex();
      nodesRef.current.push(element);
      dataRef.current.push(node);
      if (layer === 'active') indexActiveOverlayNode(element);
    };

    const appendActiveInteractionNode = (element: HTMLElement, node: OverlayNodeData) => {
      const host = overlayRef.current?.parentElement ?? overlayRef.current;
      host?.appendChild(element);
      syncActiveNodeIndex();
      activeOverlayNodesRef.current.push(element);
      activeOverlayNodeDataRef.current.push(node);
      indexActiveOverlayNode(element);
    };

    const appendTradeControls = (control: HTMLElement, price: number) => {
      appendActiveInteractionNode(control, { kind: 'price-badge', price });
    };

    const appendHistoryInteractionNode = (element: HTMLElement, node: OverlayNodeData) => {
      const host = overlayRef.current?.parentElement ?? overlayRef.current;
      if (host) (node.kind === 'marker' ? getTradePlotClipLayer(host) : host).appendChild(element);
      historyOverlayNodesRef.current.push(element);
      historyOverlayNodeDataRef.current.push(node);
    };

    const createArrowSvg = (side: TradeSide) => {
      // MT5-style filled execution arrows with crisp white outline: blue for BUY fills, red for SELL fills.
      const color = side === 'BUY' ? '#2962ff' : '#f23645';
      const path = side === 'BUY'
        ? 'M6 1L10.5 6H7.75V10.5H4.25V6H1.5Z'
        : 'M6 11L1.5 6H4.25V1.5H7.75V6H10.5Z';
      return `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" style="display:block;overflow:visible"><path d="${path}" fill="${color}" stroke="#ffffff" stroke-width="1.2" stroke-linejoin="round" paint-order="stroke fill"/></svg>`;
    };

    const createTradeMarker = (side: TradeSide, price: number, time: number, title: string, layer: TradeOverlayLayer, opacity = 1, resolveTime?: () => number | null, lifecycle: 'open' | 'close' = 'open', historyPositionSide: TradeSide = side, executionTime = time) => {
      const marker = document.createElement('div');
      marker.className = `rtx-trade-marker rtx-trade-marker--${layer} rtx-trade-marker--${lifecycle}`;
      marker.dataset.tradeLifecycle = lifecycle;
      if (layer === 'active') marker.title = title;
      const isHistoryMarker = layer === 'history';
      const markerWidth = 12;
      const markerHeight = 12;
      marker.innerHTML = createArrowSvg(side);
      marker.style.cssText = `position:absolute;display:none;width:${markerWidth}px;height:${markerHeight}px;z-index:${isHistoryMarker ? 20 : 16};pointer-events:none;opacity:${opacity};filter:none;`;
      appendOverlayNode(marker, { kind: 'marker', price, time, markerSide: side, resolveTime, markerAnchor: 'candle', pixelOffsetY: side === 'BUY' ? -1 : 1, layoutCache: isHistoryMarker ? newHistoryLayoutCache() : undefined }, layer);

      if (layer !== 'history') return;

      const lightSurface = isChartSurfaceLight();
      const palette = getTradeOverlayCardPalette(side, lightSurface);
      const lifecycleLabel = lifecycle === 'open' ? 'OPEN' : 'CLOSE';
      const timeLabel = formatTradeHistoryGmtTime(executionTime, { includeSeconds: true });
      const accessibleLabel = buildTradeHistoryBadgeText({
        positionSide: historyPositionSide,
        lifecycle: lifecycleLabel,
        price,
        digits,
        time: executionTime,
        includeSeconds: true,
      });
      const hoverTarget = document.createElement('div');
      hoverTarget.className = `rtx-trade-marker-hover-target rtx-trade-marker-hover-target--${lifecycle}`;
      hoverTarget.dataset.tradeLifecycle = lifecycle;
      hoverTarget.dataset.hoverPrice = title;
      hoverTarget.dataset.hoverTime = timeLabel;
      hoverTarget.dataset.positionSide = historyPositionSide;
      hoverTarget.dataset.historyAccessibleLabel = accessibleLabel;
      hoverTarget.setAttribute('role', 'img');
      hoverTarget.setAttribute('aria-label', accessibleLabel.replace(
        `${historyPositionSide} ${lifecycleLabel}`,
        `${tr(historyPositionSide)} ${tr(lifecycle === 'open' ? 'Open' : 'Close')}`,
      ));
      hoverTarget.tabIndex = 0;
      hoverTarget.style.cssText = 'position:absolute;display:none;width:32px;height:36px;z-index:22;pointer-events:auto;cursor:help;background:transparent;';

      const tooltip = document.createElement('span');
      tooltip.className = 'rtx-trade-marker__price-tooltip';
      const verticalPosition = side === 'BUY'
        ? 'bottom:calc(100% + 7px);'
        : 'top:calc(100% + 7px);';
      const tooltipBackground = lightSurface ? '#ffffff' : '#111827';
      const tooltipText = lightSurface ? '#182230' : '#f8fafc';
      tooltip.style.cssText = `position:absolute;left:50%;${verticalPosition}display:block;min-width:148px;padding:0;border:1px solid ${palette.border};border-radius:6px;background:${tooltipBackground};color:${tooltipText};font-size:var(--rtx-ui-font-size, 14px);font-family:${CHART_AXIS_FONT_FAMILY};font-variant-numeric:tabular-nums;line-height:16px;white-space:nowrap;pointer-events:none;opacity:0;visibility:hidden;transform:translateX(-50%);transition:opacity 90ms ease;box-shadow:0 6px 18px rgba(0,0,0,0.38);overflow:hidden;`;

      const tooltipHeader = document.createElement('span');
      tooltipHeader.className = 'rtx-trade-marker__tooltip-header';
      tooltipHeader.textContent = `${tr(historyPositionSide)} ${tr(lifecycle === 'open' ? 'Open' : 'Close')}`;
      tooltipHeader.style.cssText = `display:block;padding:3px 8px;border-bottom:1px solid ${colorWithAlpha(palette.border, 0.5, palette.border)};background:${palette.background};color:${palette.text};font-size:var(--rtx-ui-font-size, 14px);font-weight:var(--rtx-font-weight-heading, 500);letter-spacing:0.075em;`;

      const tooltipDetails = document.createElement('span');
      tooltipDetails.className = 'rtx-trade-marker__tooltip-details';
      tooltipDetails.style.cssText = 'display:grid;grid-template-columns:auto 1fr;column-gap:10px;row-gap:1px;padding:4px 8px 5px;';
      const detailLabelColor = lightSurface ? '#475569' : '#98a2b3';
      const appendTooltipDetail = (labelText: string, valueText: string) => {
        const label = document.createElement('span');
        label.dataset.chartUiLabel = labelText;
        label.textContent = tr(labelText);
        label.style.cssText = `color:${detailLabelColor};font-weight:var(--rtx-font-weight-control, 400);`;
        const value = document.createElement('span');
        value.textContent = valueText;
        value.style.cssText = `color:${tooltipText};font-weight:var(--rtx-font-weight-body, 400);text-align:right;`;
        tooltipDetails.append(label, value);
      };
      appendTooltipDetail('Price', title);
      appendTooltipDetail('Time', timeLabel);
      tooltip.append(tooltipHeader, tooltipDetails);

      const setPriceTooltipVisible = (visible: boolean) => {
        if (visible) placeTradeMarkerTooltip(hoverTarget, tooltip);
        tooltip.style.opacity = visible ? '1' : '0';
        tooltip.style.visibility = visible ? 'visible' : 'hidden';
      };
      hoverTarget.addEventListener('pointerenter', () => setPriceTooltipVisible(true));
      hoverTarget.addEventListener('pointerleave', () => setPriceTooltipVisible(false));
      hoverTarget.addEventListener('focus', () => setPriceTooltipVisible(true));
      hoverTarget.addEventListener('blur', () => setPriceTooltipVisible(false));
      hoverTarget.appendChild(tooltip);
      appendHistoryInteractionNode(
        hoverTarget,
        { kind: 'marker', price, time, markerSide: side, resolveTime, markerAnchor: 'candle', pixelOffsetY: side === 'BUY' ? -1 : 1, layoutCache: newHistoryLayoutCache() },
      );
    };

    const createTradeHistoryLine = (
      price: number,
      time: number,
      endPrice: number,
      endTime: number,
      color: string,
      opacity: number,
      arrowSides?: { start: TradeSide; end: TradeSide },
    ) => {
      const line = document.createElement('div');
      line.className = 'rtx-trade-history-line';
      line.style.cssText = `position:absolute;display:none;height:0.75px;background-image:repeating-linear-gradient(to right, ${color} 0 3px, transparent 3px 5px);background-repeat:repeat-x;border:0;z-index:17;pointer-events:none;opacity:${clampAlpha(opacity)};transform-origin:0 50%;will-change:transform,width;`;
      appendOverlayNode(line, {
        kind: 'segment',
        price,
        time,
        endPrice,
        endTime,
        startMarkerSide: arrowSides?.start,
        endMarkerSide: arrowSides?.end,
        layoutCache: newHistoryLayoutCache(),
      }, 'history');
    };

    const createPriceLevel = (labelText: string, price: number, color: string, options: PriceLevelOptions = {}) => {
      if (!(price > 0)) return;

      const line = document.createElement('div');
      line.className = options.role ? `rtx-trade-level-line rtx-trade-level-line--${options.role.toLowerCase()}` : 'rtx-trade-level-line';
      if (options.tradeKey) line.dataset.tradeKey = options.tradeKey;
      if (options.role) line.dataset.role = options.role;
      const lineColor = options.lineColor ?? color;
      const lineWidth = options.lineWidthPx ?? 1;
      const lineOpacity = options.role === 'SL' || options.role === 'TP' ? 0.9 : 1;
      line.style.cssText = `position:absolute;display:none;height:0;border-top:${lineWidth}px dashed ${lineColor};z-index:12;pointer-events:none;opacity:${lineOpacity};`;
      appendOverlayNode(line, { kind: 'horizontal-line', price }, 'active');

      if (options.tradeKey && options.role) {
        const hitArea = document.createElement('div');
        hitArea.className = 'rtx-trade-level-hit-area';
        hitArea.dataset.tradeKey = options.tradeKey;
        hitArea.dataset.role = options.role;
        bindChartUiTranslation(hitArea, () => {
          const title = options.getTitle?.() ?? options.title ?? '';
          if (options.role === 'ENTRY' || options.role === 'SL' || options.role === 'TP') {
            hitArea.setAttribute('aria-label', title);
          } else hitArea.title = title;
        });
        hitArea.style.cssText = `position:absolute;display:none;height:${TRADE_LEVEL_HIT_AREA_PX}px;transform:translateY(-50%);z-index:15;pointer-events:auto;background:transparent;touch-action:none;`;
        hitArea.style.cursor = 'default';
        appendActiveInteractionNode(hitArea, { kind: 'price-hit-area', price });
      }

      // 'none' keeps the line + drag hit-area but hands labelling over to the
      // cTrader-style control bars built alongside.
      if (options.labelVariant === 'none') return;

      const badge = document.createElement('div');
      bindChartUiTranslation(badge, () => {
        const text = options.getLabel?.() ?? labelText;
        const roleLabel = options.role === 'SL' || options.role === 'TP' ? tr(options.role) : '';
        if (options.tradeKey && roleLabel && text.startsWith(roleLabel)) {
          const dragLabel = document.createElement('span');
          dragLabel.className = 'rtx-trade-level-drag-label';
          dragLabel.style.cursor = 'grab';
          dragLabel.textContent = roleLabel;
          badge.replaceChildren(dragLabel, document.createTextNode(text.slice(roleLabel.length)));
        } else {
          badge.textContent = text;
        }
        badge.title = options.getTitle?.() ?? options.title ?? '';
      });
      badge.className = 'rtx-trade-level-badge';
      if (options.tradeKey && options.role) {
        badge.dataset.tradeKey = options.tradeKey;
        badge.dataset.role = options.role;
      }
      const upperLabel = labelText.trim().toUpperCase();
      const tone: TradeOverlayCardTone = options.role === 'TP' || upperLabel.startsWith('TP')
        ? 'TP'
        : options.role === 'SL' || upperLabel.startsWith('SL')
          ? 'SL'
          : upperLabel.startsWith('SELL')
            ? 'SELL'
            : 'BUY';
      const palette = getTradeOverlayCardPalette(tone, isChartSurfaceLight());
      const offsetIndex = options.badgeOffsetIndex ?? 0;
      const offsetX = offsetIndex * TRADE_LEVEL_BADGE_STACK_OFFSET_PX;
      const leftInset = TRADE_LEVEL_BADGE_LEFT_INSET_PX + offsetX;
      const canDrag = Boolean(options.tradeKey && options.role);
      const isLineTextLabel = options.labelVariant === 'lineText';
      if (isLineTextLabel) badge.classList.add('rtx-trade-level-badge--line-text');
      badge.dataset.leftInset = String(leftInset);
      badge.dataset.display = isLineTextLabel ? 'block' : 'inline-flex';
      badge.style.cssText = isLineTextLabel
        ? `position:absolute;left:${leftInset}px;display:none;padding:0 2px;background:transparent;border:0;color:${color};font-size:var(--rtx-ui-font-size, 14px);font-family:Consolas,'Courier New',monospace;font-weight:var(--rtx-font-weight-control, 400);line-height:14px;white-space:nowrap;z-index:21;pointer-events:${canDrag ? 'auto' : 'none'};border-radius:0;transform:none;width:max-content;max-width:calc(100% - ${leftInset + 12}px);box-sizing:border-box;text-align:left;touch-action:none;letter-spacing:0;text-shadow:none;text-rendering:optimizeLegibility;`
        : `position:absolute;left:${leftInset}px;display:none;align-items:center;justify-content:center;padding:1px 6px;background:${palette.background};border:1px solid ${palette.border};color:${palette.text};font-size:var(--rtx-ui-font-size, 14px);font-family:Consolas,'Courier New',monospace;font-weight:var(--rtx-font-weight-control, 400);white-space:nowrap;z-index:21;pointer-events:${canDrag ? 'auto' : 'none'};border-radius:2px;transform:translateY(-50%);width:max-content;min-width:52px;max-width:calc(100% - ${leftInset + 12}px);box-sizing:border-box;text-align:center;touch-action:none;text-rendering:optimizeLegibility;${palette.shadow}`;
      badge.style.cursor = 'default';
      appendOverlayNode(badge, { kind: 'price-badge', price }, 'active');
    };

    // â”€â”€ cTrader-style position controls â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const getAccountCurrencyLabel = (): string => {
      const currency = String(useAppStore.getState().account?.currency || '').trim().toUpperCase();
      return currency || 'USD';
    };

    const getLocalizedTradeTitle = (trade: ActiveTradeSnapshot, role?: 'SL' | 'TP', price?: number) => [
      tr(trade.side),
      tr('{{value0}} lots', { value0: trade.volume }),
      tr('Ticket: {{value0}}', { value0: getTradeTicketLabel(trade.key) || trade.key }),
      role
        ? tr(role === 'SL' ? 'Stop Loss: {{value0}}' : 'Take Profit: {{value0}}', { value0: price ? formatTradeLevelBadgePrice(price) : '—' })
        : tr('Open price: {{value0}}', { value0: formatTradeLevelBadgePrice(trade.entryPrice) }),
      tr(role ? 'Modify Position' : 'Add stop loss and take profit'),
    ].join(' · ');

    const getTradeTicket = (tradeKey: string): number => {
      const raw = tradeKey.replace(/^(trade|order):/, '');
      if (!/^\d+$/.test(raw)) return 0;
      const ticket = Number(raw);
      return Number.isSafeInteger(ticket) && ticket > 0 ? ticket : 0;
    };

    let cachedStorePositionsRef: readonly unknown[] | null = null;
    const cachedStorePositionsByTicket = new Map<number, TradePositionRecord>();

    const findStorePosition = (
      ticket: number,
      positionsByTicket?: ReadonlyMap<number, TradePositionRecord>,
    ): TradePositionRecord | null => {
      if (!ticket) return null;
      if (positionsByTicket) return positionsByTicket.get(ticket) ?? null;
      const positions = useAppStore.getState().positions;
      if (!Array.isArray(positions)) return null;
      if (cachedStorePositionsRef !== positions) {
        cachedStorePositionsRef = positions;
        cachedStorePositionsByTicket.clear();
        for (let i = 0; i < positions.length; i++) {
          const position = positions[i] as TradePositionRecord;
          const posTicket = Number(position.id ?? position.ticket);
          if (Number.isSafeInteger(posTicket) && posTicket > 0 && !cachedStorePositionsByTicket.has(posTicket)) {
            cachedStorePositionsByTicket.set(posTicket, position);
          }
        }
      }
      return cachedStorePositionsByTicket.get(ticket) ?? null;
    };

    const getTradeClosePrice = (trade: ActiveTradeSnapshot): number => {
      const lq = getLiveQuote(trade.symbol);
      if (lq) {
        const qPrice = trade.side === 'BUY' ? Number(lq.bid) : Number(lq.ask);
        if (Number.isFinite(qPrice) && qPrice > 0) return qPrice;
      }
      const tick = resolveSymbolTick(useAppStore.getState().ticks);
      const closeQuote = trade.side === 'BUY' ? Number(tick?.bid) : Number(tick?.ask);
      if (Number.isFinite(closeQuote) && closeQuote > 0) return closeQuote;
      const live = activeTradeSnapshotsRef.current.get(trade.key)?.currentPrice ?? trade.currentPrice;
      return Number.isFinite(live) && live > 0 ? live : trade.entryPrice;
    };

    // Projected money at a level. Uses live profit + matching live currentPrice.
    const estimateMoneyAtLevel = (trade: ActiveTradeSnapshot, levelPrice: number): number | null => {
      const position = findStorePosition(getTradeTicket(trade.key));
      const livePnl = position ? getLivePositionProfit(position) : null;
      const currentPrice = (position ? getLivePositionPrice(position) : null) ?? getTradeClosePrice(trade);
      return estimateTradeLevelMoney({
        symbol: trade.symbol,
        side: trade.side,
        volume: trade.volume,
        entryPrice: trade.entryPrice,
        levelPrice,
        digits,
        backendPnl: livePnl !== null && Number.isFinite(livePnl) ? livePnl : null,
        currentPrice,
        contractSize: Number(position?.contractSize ?? position?.contract_size) || undefined,
      });
    };

    const addTradeAxisPriceLine = (key: string, price: number, color: string) => {
      if (!(price > 0) || !seriesRef.current) return;
      const badge = document.createElement('div');
      badge.className = 'rtx-trade-axis-price-badge';
      badge.dataset.tradeAxisKey = key;
      badge.textContent = seriesRef.current.priceFormatter().format(price);
      if (digits !== null && Math.abs(price) >= 1000) {
        badge.textContent = formatChartAxisPrice(price, digits);
      }
      const lightSurface = isChartSurfaceLight();
      const lightEntryColors = new Map<string, string>([
        [TRADE_ENTRY_LINE_BUY_COLOR, LIGHT_CHART_TRADE_COLORS.buy],
        [TRADE_ENTRY_LINE_SELL_COLOR, LIGHT_CHART_TRADE_COLORS.sell],
        [TRADE_PENDING_BUY_LINE_COLOR, LIGHT_CHART_TRADE_COLORS.pendingBuy],
        [TRADE_PENDING_SELL_LINE_COLOR, LIGHT_CHART_TRADE_COLORS.pendingSell],
      ]);
      const axisColor = lightSurface ? (lightEntryColors.get(color) ?? color) : color;
      const borderColor = lightSurface ? axisColor : colorWithAlpha(axisColor, 0.48, axisColor);
      const background = chartThemeRef.current.background ?? (lightSurface ? '#fafbfc' : '#000000');
      badge.style.cssText = `position:absolute;display:none;right:0;height:18px;align-items:center;justify-content:center;padding:0 6px;box-sizing:border-box;border:1px solid ${borderColor};border-radius:3px;background-color:${background};background-image:none;color:${axisColor};font-family:${CHART_AXIS_FONT_FAMILY};font-size:12px;font-weight:600;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;transform:translateY(-50%);pointer-events:none;z-index:8;`;
      badge.style.setProperty('--rtx-type-size', '12px');
      badge.style.setProperty('--rtx-type-weight', '600');
      badge.style.setProperty('--rtx-type-family', CHART_AXIS_FONT_FAMILY);
      appendActiveInteractionNode(badge, { kind: 'axis-price-badge', price });
    };

    // Presentation groups use the exact entry price, never a rounded label or
    // screen coordinate. They never own a ticket's SL/TP or trading actions.
    const createEntryPriceLevels = (
      trades: readonly ActiveTradeSnapshot[],
      liveTradeKeys: ReadonlySet<string>,
    ) => {
      const groups = new Map<number, ActiveTradeSnapshot[]>();
      for (const trade of trades) {
        if (!Number.isFinite(trade.entryPrice) || !(trade.entryPrice > 0)) continue;
        const group = groups.get(trade.entryPrice) ?? [];
        group.push(trade);
        groups.set(trade.entryPrice, group);
      }
      for (const [price, group] of groups) {
        const first = group[0];
        const sameSideAndKind = group.every(
          trade => trade.side === first.side && (trade.kind === 'pending') === (first.kind === 'pending'),
        );
        const color = sameSideAndKind
          ? getEntryLineColor(first.side, first.kind)
          : chartThemeRef.current.axisText || (isChartSurfaceLight() ? '#475569' : '#b9bcc6');
        const owner = group.length === 1 && liveTradeKeys.has(first.key) ? first : undefined;
        createPriceLevel('', price, color, {
          role: 'ENTRY',
          // A shared price line cannot choose which position to modify.
          tradeKey: owner?.key,
          getTitle: () => group.map(trade => getLocalizedTradeTitle(trade)).join('\n'),
          labelVariant: 'none',
          lineColor: color,
        });
        addTradeAxisPriceLine(`entry-price:${price}`, price, color);
      }
    };

    // Optimistic SL/TP submission used by the level-bar âœ• buttons. Mirrors the
    // drag-release flow: override immediately, then reconcile or roll back.
    const submitTradeLevelChange = (
      tradeObj: ActiveTradeSnapshot,
      nextLevels: TradeLevelOverride,
      previousLevels: TradeLevelOverride,
      role: 'SL' | 'TP',
    ) => {
      const ticket = getTradeTicket(tradeObj.key);
      if (!ticket) return;
      // Pre-send check: a level whose position already closed must not reach the modify API.
      if (isPositionKnownClosed(ticket)) {
        window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
          detail: { message: refuseSendForClosedPosition(ticket, { refresh: requestPositionsRefresh, tr }), type: 'error' },
        }));
        return;
      }
      if (getTradeLevelStateKeys(tradeObj).some(key => pendingTradeLevelModifyRequestsRef.current.has(key))) {
        window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
          detail: { message: `${tr('Modify Position')}: ${tr('Processing...')}`, type: 'error' },
        }));
        return;
      }
      // Normalize to the symbol grid, then block broker-invalid levels
      // before sending (same rule as the drag path; the server stays final
      // authority for race cases). Broker catalog spec only: never the
      // chart's name-table digits, quote digits (the tick normalizer may
      // fill them from the name table) or a default. Unknown precision sends
      // the level unrounded and the check degrades to side-only.
      const submitSpec = readRegisteredSymbolPriceSpec(tradeObj.symbol);
      const submitDigits = submitSpec.digits;
      const submitTickSize = submitSpec.tickSize;
      const submitPrice = normalizeTradeLevelDragPrice(
        roundProtectionLevelToGrid(role === 'SL' ? nextLevels.sl || 0 : nextLevels.tp || 0, submitDigits, submitTickSize),
        submitDigits,
      );
      nextLevels = {
        ...nextLevels,
        ...(role === 'SL' ? { sl: submitPrice } : { tp: submitPrice }),
      };
      // Validated locally only against a fresh Market Watch quote (same source as the
      // chart and Market Watch rows). Without one the request is sent and the server decides.
      const submitQuote = submitPrice > 0 ? readTradeValidationQuote(tradeObj.symbol) : null;
      const submitViolation = submitQuote
        ? protectionLevelViolation({
          side: String(tradeObj.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
          role,
          price: submitPrice,
          bid: submitQuote.bid,
          ask: submitQuote.ask,
          digits: submitDigits,
          tickSize: submitTickSize,
        })
        : null;
      if (submitViolation) {
        window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
          detail: { message: submitViolation, type: 'error' },
        }));
        return;
      }
      // Mark the request pending only once it will really be sent, so a
      // refused level never leaves the trade stuck in "Processing...".
      const requestId = tradeLevelModifyRequestSeqRef.current + 1;
      tradeLevelModifyRequestSeqRef.current = requestId;
      const requestKeys = getTradeLevelStateKeys(tradeObj);
      const optimisticGraceUntil = Date.now() + TRADE_LEVEL_OPTIMISTIC_GRACE_MS;
      requestKeys.forEach((key) => pendingTradeLevelModifyRequestsRef.current.set(key, requestId));
      requestKeys.forEach((key) => tradeLevelOptimisticGraceUntilRef.current.set(key, optimisticGraceUntil));
      const isCurrentRequest = () => requestKeys.some((key) => (
        pendingTradeLevelModifyRequestsRef.current.get(key) === requestId
      ));
      const clearCurrentRequest = () => {
        requestKeys.forEach((key) => {
          if (pendingTradeLevelModifyRequestsRef.current.get(key) === requestId) {
            pendingTradeLevelModifyRequestsRef.current.delete(key);
          }
        });
      };

      setTradeLevelState(tradeLevelOverridesRef.current, tradeObj, { sl: nextLevels.sl || 0, tp: nextLevels.tp || 0 });
      setTradeLevelState(tradeLevelLastKnownLevelsRef.current, tradeObj, { sl: nextLevels.sl || 0, tp: nextLevels.tp || 0 });
      persistTradeLevelOverrides();
      rememberTradeHistoryPositionLevels([
        {
          id: ticket,
          symbol: tradeObj.symbol,
          side: tradeObj.side,
          volume: tradeObj.volume,
          entryPrice: tradeObj.entryPrice,
          entryTime: tradeObj.entryTime,
          sl: nextLevels.sl || 0,
          tp: nextLevels.tp || 0,
          price_sl: nextLevels.sl || 0,
          price_tp: nextLevels.tp || 0,
        },
      ], useAppStore.getState().accountId);
      window.dispatchEvent(new CustomEvent('rtx:flush-trade-overlay'));
      window.dispatchEvent(new CustomEvent('rtx:trade-modified', {
        detail: {
          id: ticket,
          symbol: tradeObj.symbol,
          sl: nextLevels.sl || 0,
          tp: nextLevels.tp || 0,
          sessionScope: brokerAccountSessionScope,
        },
      }));

      const submitPromise = tradeObj.kind === 'pending'
        ? api.orders.modifyPendingOrder(ticket, {
            price: tradeObj.entryPrice,
            ...(role === 'SL' ? { price_sl: nextLevels.sl || 0 } : { price_tp: nextLevels.tp || 0 }),
          })
        : api.positions.modifyPosition(ticket, tradeLevelModifyPatch(role, role === 'SL' ? nextLevels.sl || 0 : nextLevels.tp || 0));

      submitPromise
        .then(() => {
          if (!isCurrentRequest()) return;
          clearCurrentRequest();
          if (tradeObj.kind === 'pending') {
            const loginId = Number.parseInt(String(useAppStore.getState().accountId ?? ''), 10);
            if (Number.isFinite(loginId) && loginId > 0) {
              void api.orders.getPendingOrders(loginId)
                .then((orders) => useAppStore.getState().setOrders(orders as unknown as Order[]))
                .catch(() => undefined);
            }
          } else {
            window.setTimeout(() => window.dispatchEvent(new Event('rtx:force-refresh-positions')), 250);
          }
        })
        .catch((err) => {
          if (!isCurrentRequest()) return;
          clearCurrentRequest();
          requestKeys.forEach((key) => tradeLevelOptimisticGraceUntilRef.current.delete(key));
          console.error('[Chart] Failed to update SL/TP from level bar:', err);
          if ((previousLevels.sl || 0) > 0 || (previousLevels.tp || 0) > 0) {
            setTradeLevelState(tradeLevelOverridesRef.current, tradeObj, previousLevels);
            setTradeLevelState(tradeLevelLastKnownLevelsRef.current, tradeObj, previousLevels);
          } else {
            deleteTradeLevelState(tradeLevelOverridesRef.current, tradeObj);
            deleteTradeLevelState(tradeLevelLastKnownLevelsRef.current, tradeObj);
          }
          persistTradeLevelOverrides();
          window.dispatchEvent(new CustomEvent('rtx:flush-trade-overlay'));
          window.dispatchEvent(new CustomEvent('rtx:trade-modified', {
            detail: {
              id: ticket,
              symbol: tradeObj.symbol,
              sl: previousLevels.sl || 0,
              tp: previousLevels.tp || 0,
              sessionScope: brokerAccountSessionScope,
            },
          }));
          // Name the offending level against the live quote when the server
          // refused the geometry (never a bare "Failed").
          const staleMessage = handleStalePositionRefusal(err, ticket, { refresh: requestPositionsRefresh, tr });
          if (staleMessage) {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
              detail: { message: staleMessage, type: 'error' },
            }));
            return;
          }
          const domQuote = readTradeValidationQuote(tradeObj.symbol);
          const domRefusal = describeProtectionRefusal(err, {
            side: String(tradeObj.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
            sl: nextLevels.sl || 0,
            tp: nextLevels.tp || 0,
            bid: domQuote?.bid ?? 0,
            ask: domQuote?.ask ?? 0,
            digits: submitDigits,
          });
          window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
            detail: { message: domRefusal ?? formatOrderError(err), type: 'error' },
          }));
        });
    };

    const createEntryControlsForTrade = (
      trade: ActiveTradeSnapshot,
      levels: TradeLevelOverride,
      options: EntryTradeControlOptions = {},
    ) => {
      const ticket = getTradeTicket(trade.key);
      if (!ticket) return;
      const lightSurface = isChartSurfaceLight();
      const ticketLabel = getTradeTicketLabel(trade.key);
      const entryPriceLabel = formatTradeLevelBadgePrice(trade.entryPrice);
      const currencyLabel = getAccountCurrencyLabel();

      const entryNodes = getActiveNodesForTradeRole(trade.key, 'ENTRY');

      const controlBar = createEntryTradeControlBar({
        tradeKey: trade.key,
        ticket,
        symbol: trade.symbol,
        side: trade.side,
        kind: trade.kind,
        orderTypeLabel: trade.orderType ? trade.orderType.replace(/_/g, ' ').toUpperCase() : undefined,
        volume: trade.volume,
        isLightSurface: lightSurface,
        plainLabel: true,
        chartBackground: chartThemeRef.current.background,
        leftInset: TRADE_LEVEL_BADGE_LEFT_INSET_PX,
        currencyLabel,
        hoverDetails: {
          ticketLabel: ticketLabel || `#${ticket}`,
          entryPriceLabel,
        },
        onHoverChange: active => {
          for (const node of entryNodes) {
            if (node.classList.contains('rtx-trade-level-line')) node.style.opacity = active ? '1' : '0.9';
          }
        },
        title: `${trade.side} ${trade.volume} ${ticketLabel} @ ${entryPriceLabel}. Drag above/below to create TP or SL.`,
        onAction: (action) => {
          if (trade.kind === 'pending' && action === 'close') {
            void api.orders.cancelOrder(String(ticket))
              .then(() => {
                const loginId = Number.parseInt(String(useAppStore.getState().accountId ?? ''), 10);
                if (Number.isFinite(loginId) && loginId > 0) {
                  return api.orders.getPendingOrders(loginId).then((orders) => {
                    useAppStore.getState().setOrders(orders as unknown as Order[]);
                  });
                }
              })
              .catch((err) => {
                window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                  detail: { message: formatOrderError(err), type: 'error' },
                }));
              });
          }
        },
        onShare: () => {
          const shareUrl = buildTradeShareUrl({
            version: 1,
            ticket,
            symbol: trade.symbol,
            timeframe: String(prevTimeframeRef.current || timeframe),
            side: trade.side,
            volume: trade.volume,
            entryPrice: trade.entryPrice,
            entryTime: trade.entryTime,
            sl: levels.sl || 0,
            tp: levels.tp || 0,
          });
          void copyTextToClipboard(shareUrl).then((copied) => {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
              detail: copied
                ? { message: `${tr('Copied')} · ${tr('Trade')} URL: ${ticketLabel || trade.symbol}`, type: 'success' }
                : { message: `${tr('Copy')} · ${tr('Failed')}`, type: 'error' },
            }));
          });
        },
      });
      controlBar.root.dataset.entryPrice = String(trade.entryPrice);
      bindChartUiTranslation(controlBar.root, () => {
        controlBar.root.setAttribute('aria-label', getLocalizedTradeTitle(trade));
      });
      // Entry controls retain their actual price for placement centered on the line.
      appendTradeControls(controlBar.root, trade.entryPrice);
      for (const node of entryNodes) {
        if (node.classList.contains('rtx-trade-level-hit-area')) bindTradeLevelHoverTarget(controlBar.root, node);
      }

      const refreshLiveMetrics = (positionsByTicket?: ReadonlyMap<number, TradePositionRecord>) => {
        const position = findStorePosition(ticket, positionsByTicket);
        const closePrice = (position ? getLivePositionPrice(position) : null) ?? getTradeClosePrice(trade);
        const pips = computeSignedPips(trade.side, trade.entryPrice, closePrice, digits);
        const livePnl = position ? getLivePositionProfit(position) : null;
        const estimatedMoney = estimateTradeMoneyAtPrice({
          symbol: trade.symbol,
          side: trade.side,
          volume: trade.volume,
          entryPrice: trade.entryPrice,
          price: closePrice,
        });
        const money = livePnl !== null && Number.isFinite(livePnl)
          ? livePnl
          : estimatedMoney ?? (trade.kind !== 'pending' && pips === 0 ? 0 : null);
        controlBar.setLiveMetrics(pips, money);
      };
      tradeControlLiveUpdatersRef.current.push(refreshLiveMetrics);
      refreshLiveMetrics();

      if (options.showAxisPriceLine !== false) {
        addTradeAxisPriceLine(`${trade.key}:entry`, trade.entryPrice, getEntryLineColor(trade.side, trade.kind));
      }

      // Keep both levels reachable from the entry strip, including when an
      // existing level's price is outside the visible chart scale.
      const appendDockChip = (chip: HTMLElement, role: 'SL' | 'TP') => {
        const accent = role === 'TP'
          ? (lightSurface ? LIGHT_CHART_TRADE_COLORS.tp : '#089981')
          : (lightSurface ? LIGHT_CHART_TRADE_COLORS.sl : '#ff9800');
        const restingBackground = 'transparent';
        const hoverBackground = lightSurface
          ? LIGHT_CHART_TRADE_COLORS.actionHover
          : DARK_CHART_TRADE_COLORS.actionHover;
        Object.assign(chip.style, {
          position: 'static', display: 'inline-flex', transform: 'none',
          fontWeight: '600', fontFamily: 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)', fontSize: '11px', letterSpacing: '0.02em',
          color: accent, padding: '0 2px', height: '16px', lineHeight: '14px', boxSizing: 'border-box',
          minWidth: 'auto', justifyContent: 'center', alignItems: 'center', flex: '0 0 auto',
          backgroundColor: restingBackground,
          border: '0', borderRadius: '2px', textShadow: 'none',
        });
        chip.style.setProperty('--rtx-type-size', '11px');
        chip.style.setProperty('--rtx-type-weight', '600');
        const dragLabel = chip.querySelector<HTMLElement>('.rtx-trade-level-drag-label');
        if (dragLabel) {
          dragLabel.style.fontSize = '11px';
          dragLabel.style.fontWeight = '600';
          dragLabel.style.letterSpacing = '0.02em';
          dragLabel.style.setProperty('--rtx-type-size', '11px');
          dragLabel.style.setProperty('--rtx-type-weight', '600');
        }
        chip.addEventListener('mouseenter', () => {
          chip.style.backgroundColor = hoverBackground;
        });
        chip.addEventListener('mouseleave', () => {
          chip.style.backgroundColor = restingBackground;
        });
        const brackets = controlBar.root.querySelector<HTMLElement>('.rtx-trade-brackets')
          ?? controlBar.root.querySelector<HTMLElement>('.rtx-trade-control-actions')
          ?? controlBar.root;
        const before = role === 'TP' ? brackets.querySelector('.rtx-trade-dock-chip--sl') : null;
        brackets.insertBefore(chip, before);
      };
      if (!(levels.sl > 0)) {
        const slChip = createDockedLevelChip({
          tradeKey: trade.key,
          role: 'SL',
          label: 'SL',
          isLightSurface: lightSurface,
          leftInset: TRADE_LEVEL_BADGE_LEFT_INSET_PX,
          title: 'Drag to add stop loss',
        });
        bindChartUiTranslation(slChip, () => {
          slChip.removeAttribute('title');
          slChip.setAttribute('aria-label', getLocalizedTradeTitle(trade, 'SL'));
        });
        appendDockChip(slChip, 'SL');
      }
      if (!(levels.tp > 0)) {
        const tpChip = createDockedLevelChip({
          tradeKey: trade.key,
          role: 'TP',
          label: 'TP',
          isLightSurface: lightSurface,
          leftInset: TRADE_LEVEL_BADGE_LEFT_INSET_PX,
          title: 'Drag to add profit',
        });
        bindChartUiTranslation(tpChip, () => {
          tpChip.removeAttribute('title');
          tpChip.setAttribute('aria-label', getLocalizedTradeTitle(trade, 'TP'));
        });
        appendDockChip(tpChip, 'TP');
      }
      const brackets = controlBar.root.querySelector<HTMLElement>('.rtx-trade-brackets');
      if (brackets && brackets.childElementCount === 0) {
        brackets.style.display = 'none';
      }
    };

    const createLevelControlsForTrade = (
      trade: ActiveTradeSnapshot,
      role: 'SL' | 'TP',
      levels: TradeLevelOverride,
    ) => {
      const levelPrice = role === 'SL' ? levels.sl : levels.tp;
      if (!(levelPrice > 0)) return;
      const lightSurface = isChartSurfaceLight();
      const ticketLabel = getTradeTicketLabel(trade.key);
      const levelNodes = getActiveNodesForTradeRole(trade.key, role);
      const levelBar = createTradeLevelControlBar({
        tradeKey: trade.key,
        role,
        side: trade.side,
        label: role,
        pips: computeSignedPips(trade.side, trade.entryPrice, levelPrice, digits),
        money: estimateMoneyAtLevel(trade, levelPrice),
        hoverDetails: {
          entryPrice: trade.entryPrice,
          levelPrice,
          digits,
          tickSize: getPricePointFromDigits(digits),
        },
        chartBackground: chartThemeRef.current.background,
        onHoverChange: active => {
          for (const node of levelNodes) {
            if (node.classList.contains('rtx-trade-level-line')) node.style.opacity = active ? '1' : '0.9';
          }
        },
        isLightSurface: lightSurface,
        leftInset: TRADE_LEVEL_BADGE_LEFT_INSET_PX,
        currencyLabel: getAccountCurrencyLabel(),
        title: `${role === 'SL' ? 'Stop Loss' : 'Take Profit'} for ${ticketLabel || trade.key} @ ${formatTradeLevelBadgePrice(levelPrice)}. Drag to move.`,
        onRemove: () => submitTradeLevelChange(
          trade,
          role === 'SL' ? { sl: 0, tp: levels.tp || 0 } : { sl: levels.sl || 0, tp: 0 },
          { sl: levels.sl || 0, tp: levels.tp || 0 },
          role,
        ),
      });
      bindChartUiTranslation(levelBar, () => {
        const title = getLocalizedTradeTitle(trade, role, levelPrice);
        levelBar.setAttribute('aria-label', title);
      });
      // Match the line hit-area's host so the bar's z-index can put its
      // remove button above that full-width drag target. The drawing overlay
      // creates a lower stacking context, regardless of the bar's z-index.
      appendTradeControls(levelBar, levelPrice);
      for (const node of levelNodes) {
        if (node.classList.contains('rtx-trade-level-hit-area')) bindTradeLevelHoverTarget(levelBar, node);
      }
      addTradeAxisPriceLine(
        `${trade.key}:${role.toLowerCase()}`,
        levelPrice,
        role === 'TP'
          ? (lightSurface ? LIGHT_CHART_TRADE_COLORS.tp : DARK_CHART_TRADE_COLORS.tp)
          : (lightSurface ? LIGHT_CHART_TRADE_COLORS.sl : DARK_CHART_TRADE_COLORS.sl),
      );
    };

    const resolveTradeLiveMoney = (
      trade: ActiveTradeSnapshot,
      positionsByTicket?: ReadonlyMap<number, TradePositionRecord>,
      preparsedTicket?: number,
    ): number | null => {
      if (trade.kind === 'pending') return null;
      const ticket = preparsedTicket !== undefined ? preparsedTicket : getTradeTicket(trade.key);
      const position = findStorePosition(ticket, positionsByTicket);
      const closePrice = (position ? getLivePositionPrice(position) : null) ?? getTradeClosePrice(trade);
      const livePnl = position ? getLivePositionProfit(position) : null;
      if (livePnl !== null && Number.isFinite(livePnl)) return livePnl;
      const estimated = estimateTradeMoneyAtPrice({
        symbol: trade.symbol,
        side: trade.side,
        volume: trade.volume,
        entryPrice: trade.entryPrice,
        price: closePrice,
        contractSize: Number(position?.contractSize ?? position?.contract_size) || undefined,
      });
      if (estimated !== null && Number.isFinite(estimated)) return estimated;
      const pips = computeSignedPips(trade.side, trade.entryPrice, closePrice, digits);
      return pips === 0 ? 0 : null;
    };

    const formatAxisPriceText = (price: number): string => {
      if (digits !== null && Math.abs(price) >= 1000) {
        return formatChartAxisPrice(price, digits);
      }
      return seriesRef.current ? seriesRef.current.priceFormatter().format(price) : formatTradeLevelBadgePrice(price);
    };

    const inspectEntryCluster = (
      cluster: TradePriceCluster<ActiveTradeSnapshot>,
      tradeLevels?: ReadonlyMap<string, TradeLevelOverride>,
    ) => {
      const items = cluster.items;
      const first = items[0];
      let anchorTrade: ActiveTradeSnapshot | null = null;
      let buyVolume = 0;
      let sellVolume = 0;
      let buyCount = 0;
      let sellCount = 0;
      let hasPositions = false;
      let hasPending = false;
      let sameSideAndKind = true;
      let anyMissingSl = false;
      let anyMissingTp = false;
      const firstIsPending = first.kind === 'pending';
      const firstOrderType = first.orderType ? first.orderType.replace(/_/g, ' ').toUpperCase() : undefined;
      let sameOrderType = Boolean(firstOrderType);

      for (let i = 0; i < items.length; i += 1) {
        const trade = items[i];
        const isPending = trade.kind === 'pending';
        if (!isPending && !anchorTrade) anchorTrade = trade;
        const vol = Number.isFinite(trade.volume) ? trade.volume : 0;
        if (trade.side === 'SELL') {
          sellVolume += vol;
          sellCount += 1;
        } else {
          buyVolume += vol;
          buyCount += 1;
        }
        if (isPending) hasPending = true;
        else hasPositions = true;
        if (trade.side !== first.side || isPending !== firstIsPending) {
          sameSideAndKind = false;
        }
        if (sameOrderType) {
          const ot = trade.orderType ? trade.orderType.replace(/_/g, ' ').toUpperCase() : undefined;
          if (ot !== firstOrderType) sameOrderType = false;
        }
        if (!anyMissingSl || !anyMissingTp) {
          const levels = tradeLevels?.get(trade.key);
          if (!anyMissingSl && !((levels ? levels.sl : trade.sl || 0) > 0)) anyMissingSl = true;
          if (!anyMissingTp && !((levels ? levels.tp : trade.tp || 0) > 0)) anyMissingTp = true;
        }
      }

      const resolvedAnchor = anchorTrade ?? first;
      const allPending = hasPending && !hasPositions;
      const summaryStats: ClusterEntryTradeSummaryStats = {
        count: items.length,
        buyVolume,
        sellVolume,
        buyCount,
        sellCount,
        hasPositions,
        hasPending,
        singleOrderTypeLabel: allPending && sameOrderType ? firstOrderType : undefined,
        anchorSide: first.side,
        anchorVolume: first.volume,
      };
      return {
        first,
        anchorTrade: resolvedAnchor,
        anchorTicket: getTradeTicket(resolvedAnchor.key),
        anchorTicketLabel: getTradeTicketLabel(resolvedAnchor.key),
        sameSideAndKind,
        allPending,
        anyMissingSl,
        anyMissingTp,
        summaryStats,
      };
    };

    const buildClusterTradeSummaries = (
      items: readonly ActiveTradeSnapshot[],
    ): ClusterEntryTradeItemSummary[] => {
      const limit = Math.min(items.length, MAX_CLUSTER_POPOVER_BUILD_ROWS);
      const summaries: ClusterEntryTradeItemSummary[] = new Array(limit);
      for (let i = 0; i < limit; i += 1) {
        const trade = items[i];
        const ticket = getTradeTicket(trade.key);
        summaries[i] = {
          tradeKey: trade.key,
          ticket,
          symbol: trade.symbol,
          side: trade.side,
          kind: trade.kind,
          orderTypeLabel: trade.orderType ? trade.orderType.replace(/_/g, ' ').toUpperCase() : undefined,
          volume: trade.volume,
          entryPrice: trade.entryPrice,
          entryPriceLabel: formatTradeLevelBadgePrice(trade.entryPrice),
          getLiveProfit: () => resolveTradeLiveMoney(trade, undefined, ticket),
          onClose: ticket > 0
            ? () => {
              if (trade.kind === 'pending') {
                void api.orders.cancelOrder(String(ticket))
                  .then(() => {
                    const loginId = Number.parseInt(String(useAppStore.getState().accountId ?? ''), 10);
                    if (Number.isFinite(loginId) && loginId > 0) {
                      return api.orders.getPendingOrders(loginId).then((orders) => {
                        useAppStore.getState().setOrders(orders as unknown as Order[]);
                      });
                    }
                  })
                  .catch((err) => {
                    window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                      detail: { message: formatOrderError(err), type: 'error' },
                    }));
                  });
              } else {
                dispatchChartPositionAction({ action: 'close', ticket, symbol: trade.symbol });
              }
            }
            : undefined,
          onModify: ticket > 0
            ? () => {
              dispatchChartPositionModify({
                ticket,
                symbol: trade.symbol,
                sessionScope: brokerAccountSessionScope,
                kind: trade.kind === 'pending' ? 'pending-order' : 'position',
              });
            }
            : undefined,
        };
      }
      return summaries;
    };

    const createEntryClusterOverlay = (
      cluster: TradePriceCluster<ActiveTradeSnapshot>,
      tradeLevels?: ReadonlyMap<string, TradeLevelOverride>,
    ): EntryClusterOverlayHandle | null => {
      if (cluster.items.length < 2) return null;
      let currentCluster = cluster;
      let currentTradeLevels = tradeLevels;
      let info = inspectEntryCluster(cluster, tradeLevels);
      const initialLightSurface = isChartSurfaceLight();
      const initialSameSideAndKind = info.sameSideAndKind;
      const initialAnyMissingSl = info.anyMissingSl;
      const initialAnyMissingTp = info.anyMissingTp;
      const color = info.sameSideAndKind
        ? getEntryLineColor(info.first.side, info.first.kind)
        : chartThemeRef.current.axisText || (initialLightSurface ? '#475569' : '#b9bcc6');

      const lineIndex = activeOverlayNodesRef.current.length;
      createPriceLevel('', cluster.anchorPrice, color, {
        role: 'ENTRY',
        labelVariant: 'none',
        lineColor: color,
      });
      const clusterLine = activeOverlayNodesRef.current[lineIndex];
      const lineNodeData = activeOverlayNodeDataRef.current[lineIndex];

      const axisIndex = activeOverlayNodesRef.current.length;
      addTradeAxisPriceLine(`entry-cluster:${cluster.clusterKey}`, cluster.anchorPrice, color);
      const axisBadge = activeOverlayNodesRef.current[axisIndex];
      const axisNodeData = activeOverlayNodeDataRef.current[axisIndex];

      const buildShareHandler = () => {
        const { anchorTrade, anchorTicket, anchorTicketLabel } = info;
        if (!(anchorTicket > 0)) return undefined;
        return () => {
          const levels = currentTradeLevels?.get(anchorTrade.key) ?? { sl: anchorTrade.sl || 0, tp: anchorTrade.tp || 0 };
          const shareUrl = buildTradeShareUrl({
            version: 1,
            ticket: anchorTicket,
            symbol: anchorTrade.symbol,
            timeframe: String(prevTimeframeRef.current || timeframe),
            side: anchorTrade.side,
            volume: anchorTrade.volume,
            entryPrice: anchorTrade.entryPrice,
            entryTime: anchorTrade.entryTime,
            sl: levels.sl || 0,
            tp: levels.tp || 0,
          });
          void copyTextToClipboard(shareUrl).then((copied) => {
            window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
              detail: copied
                ? { message: `${tr('Copied')} · ${tr('Trade')} URL: ${anchorTicketLabel || anchorTrade.symbol}`, type: 'success' }
                : { message: `${tr('Copy')} · ${tr('Failed')}`, type: 'error' },
            }));
          });
        };
      };

      const handleAction = (action: 'close' | 'reverse' | 'double') => {
        if (info.allPending && action === 'close' && info.anchorTicket > 0) {
          void api.orders.cancelOrder(String(info.anchorTicket))
            .then(() => {
              const loginId = Number.parseInt(String(useAppStore.getState().accountId ?? ''), 10);
              if (Number.isFinite(loginId) && loginId > 0) {
                return api.orders.getPendingOrders(loginId).then((orders) => {
                  useAppStore.getState().setOrders(orders as unknown as Order[]);
                });
              }
            })
            .catch((err) => {
              window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
                detail: { message: formatOrderError(err), type: 'error' },
              }));
            });
        }
      };

      const getPopoverTrades = () => buildClusterTradeSummaries(currentCluster.items);

      const clusterBar = createClusterEntryTradeControlBar({
        clusterKey: cluster.clusterKey,
        anchorTradeKey: info.anchorTrade.key,
        anchorTicket: info.anchorTicket,
        symbol: info.anchorTrade.symbol,
        trades: [],
        getTrades: getPopoverTrades,
        summaryStats: info.summaryStats,
        minPriceLabel: formatTradeLevelBadgePrice(cluster.minPrice),
        maxPriceLabel: formatTradeLevelBadgePrice(cluster.maxPrice),
        isLightSurface: initialLightSurface,
        leftInset: TRADE_LEVEL_BADGE_LEFT_INSET_PX,
        chartBackground: chartThemeRef.current.background,
        currencyLabel: getAccountCurrencyLabel(),
        onHoverChange: (active) => {
          if (clusterLine?.classList.contains('rtx-trade-level-line')) {
            clusterLine.style.opacity = active ? '1' : '0.9';
          }
        },
        onAction: handleAction,
        onShare: buildShareHandler(),
      });

      // Keep the docked TP / SL drag chips on the clustered bar just like single-trade bars.
      const appendClusterDockChip = (chip: HTMLElement, role: 'SL' | 'TP') => {
        const accent = role === 'TP'
          ? (initialLightSurface ? LIGHT_CHART_TRADE_COLORS.tp : '#089981')
          : (initialLightSurface ? LIGHT_CHART_TRADE_COLORS.sl : '#ff9800');
        const restingBackground = 'transparent';
        const hoverBackground = initialLightSurface
          ? LIGHT_CHART_TRADE_COLORS.actionHover
          : DARK_CHART_TRADE_COLORS.actionHover;
        Object.assign(chip.style, {
          position: 'static', display: 'inline-flex', transform: 'none',
          fontWeight: '600', fontFamily: 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)', fontSize: '11px', letterSpacing: '0.02em',
          color: accent, padding: '0 2px', height: '16px', lineHeight: '14px', boxSizing: 'border-box',
          minWidth: 'auto', justifyContent: 'center', alignItems: 'center', flex: '0 0 auto',
          backgroundColor: restingBackground,
          border: '0', borderRadius: '2px', textShadow: 'none',
        });
        chip.style.setProperty('--rtx-type-size', '11px');
        chip.style.setProperty('--rtx-type-weight', '600');
        const dragLabel = chip.querySelector<HTMLElement>('.rtx-trade-level-drag-label');
        if (dragLabel) {
          dragLabel.style.fontSize = '11px';
          dragLabel.style.fontWeight = '600';
          dragLabel.style.letterSpacing = '0.02em';
          dragLabel.style.setProperty('--rtx-type-size', '11px');
          dragLabel.style.setProperty('--rtx-type-weight', '600');
        }
        chip.addEventListener('mouseenter', () => {
          chip.style.backgroundColor = hoverBackground;
        });
        chip.addEventListener('mouseleave', () => {
          chip.style.backgroundColor = restingBackground;
        });
        const brackets = clusterBar.root.querySelector<HTMLElement>('.rtx-trade-brackets')
          ?? clusterBar.root.querySelector<HTMLElement>('.rtx-trade-control-actions')
          ?? clusterBar.root;
        const before = role === 'TP' ? brackets.querySelector('.rtx-trade-dock-chip--sl') : null;
        brackets.insertBefore(chip, before);
      };

      const syncDockChipTradeKeys = (chip: HTMLElement | null, force = false) => {
        if (!chip) return;
        chip.dataset.tradeKey = info.anchorTrade.key;
        if (!force && currentCluster.items.length > EAGER_CLUSTER_DRAG_KEY_LIMIT) {
          // Huge clusters hydrate clusterTradeKeys lazily on pointerdown to avoid
          // serializing hundreds of kilobytes into DOM attributes on every fill.
          delete chip.dataset.clusterTradeKeys;
          return;
        }
        const keys: string[] = [];
        const anchorSide = info.anchorTrade.side;
        const anchorPending = info.anchorTrade.kind === 'pending';
        const anchorLotBucket = formatTradeLotGroupKey(info.anchorTrade.volume);
        for (let i = 0; i < currentCluster.items.length; i += 1) {
          const trade = currentCluster.items[i];
          if (
            trade.side === anchorSide
            && (trade.kind === 'pending') === anchorPending
            && formatTradeLotGroupKey(trade.volume) === anchorLotBucket
          ) {
            keys.push(trade.key);
          }
        }
        chip.dataset.clusterTradeKeys = keys.join(',');
      };

      let slChip: HTMLElement | null = null;
      let tpChip: HTMLElement | null = null;
      if (info.anyMissingSl) {
        slChip = createDockedLevelChip({
          tradeKey: info.anchorTrade.key,
          role: 'SL',
          label: 'SL',
          isLightSurface: initialLightSurface,
          leftInset: TRADE_LEVEL_BADGE_LEFT_INSET_PX,
          title: 'Drag to add stop loss',
        });
        syncDockChipTradeKeys(slChip);
        slChip.addEventListener('pointerdown', () => syncDockChipTradeKeys(slChip, true), true);
        bindChartUiTranslation(slChip, () => {
          slChip!.removeAttribute('title');
          slChip!.setAttribute('aria-label', getLocalizedTradeTitle(info.anchorTrade, 'SL'));
        });
        appendClusterDockChip(slChip, 'SL');
      }
      if (info.anyMissingTp) {
        tpChip = createDockedLevelChip({
          tradeKey: info.anchorTrade.key,
          role: 'TP',
          label: 'TP',
          isLightSurface: initialLightSurface,
          leftInset: TRADE_LEVEL_BADGE_LEFT_INSET_PX,
          title: 'Drag to add profit',
        });
        syncDockChipTradeKeys(tpChip);
        tpChip.addEventListener('pointerdown', () => syncDockChipTradeKeys(tpChip, true), true);
        bindChartUiTranslation(tpChip, () => {
          tpChip!.removeAttribute('title');
          tpChip!.setAttribute('aria-label', getLocalizedTradeTitle(info.anchorTrade, 'TP'));
        });
        appendClusterDockChip(tpChip, 'TP');
      }
      const brackets = clusterBar.root.querySelector<HTMLElement>('.rtx-trade-brackets');
      if (brackets && brackets.childElementCount === 0) {
        brackets.style.display = 'none';
      }

      clusterBar.root.dataset.entryPrice = String(cluster.anchorPrice);
      const barIndex = activeOverlayNodesRef.current.length;
      appendTradeControls(clusterBar.root, cluster.anchorPrice);
      const barNodeData = activeOverlayNodeDataRef.current[barIndex];

      const buildPositionMembers = (items: readonly ActiveTradeSnapshot[]) => {
        const list: Array<{ ticket: number; trade: ActiveTradeSnapshot }> = [];
        for (let i = 0; i < items.length; i += 1) {
          const trade = items[i];
          if (trade.kind !== 'pending') {
            list.push({ ticket: getTradeTicket(trade.key), trade });
          }
        }
        return list;
      };

      let positionMembers = buildPositionMembers(cluster.items);
      const refreshClusterLiveMetrics = (positionsByTicket?: ReadonlyMap<number, TradePositionRecord>) => {
        if (positionMembers.length === 0) return;
        let totalMoney = 0;
        let hasAnyValue = false;
        for (let i = 0; i < positionMembers.length; i += 1) {
          const member = positionMembers[i];
          const money = resolveTradeLiveMoney(member.trade, positionsByTicket, member.ticket);
          if (money !== null && Number.isFinite(money)) {
            totalMoney += money;
            hasAnyValue = true;
          }
        }
        clusterBar.setLiveProfit(hasAnyValue ? totalMoney : null);
      };
      if (positionMembers.length > 0) {
        tradeControlLiveUpdatersRef.current.push(refreshClusterLiveMetrics);
        refreshClusterLiveMetrics();
      }

      return {
        update: (
          nextCluster: TradePriceCluster<ActiveTradeSnapshot>,
          nextTradeLevels?: ReadonlyMap<string, TradeLevelOverride>,
        ): boolean => {
          if (nextCluster.items.length < 2) return false;
          if (isChartSurfaceLight() !== initialLightSurface) return false;
          const nextInfo = inspectEntryCluster(nextCluster, nextTradeLevels);
          if (
            nextInfo.sameSideAndKind !== initialSameSideAndKind
            || nextInfo.anyMissingSl !== initialAnyMissingSl
            || nextInfo.anyMissingTp !== initialAnyMissingTp
          ) {
            return false;
          }
          const updatedBar = clusterBar.updateCluster({
            anchorTradeKey: nextInfo.anchorTrade.key,
            anchorTicket: nextInfo.anchorTicket,
            minPriceLabel: formatTradeLevelBadgePrice(nextCluster.minPrice),
            maxPriceLabel: formatTradeLevelBadgePrice(nextCluster.maxPrice),
            summaryStats: nextInfo.summaryStats,
            getTrades: getPopoverTrades,
            onAction: handleAction,
            onShare: buildShareHandler(),
          });
          if (!updatedBar) return false;

          currentCluster = nextCluster;
          currentTradeLevels = nextTradeLevels;
          info = nextInfo;

          if (lineNodeData) lineNodeData.price = nextCluster.anchorPrice;
          if (axisNodeData) axisNodeData.price = nextCluster.anchorPrice;
          if (axisBadge) {
            const nextAxisPrice = formatAxisPriceText(nextCluster.anchorPrice);
            if (axisBadge.textContent !== nextAxisPrice) {
              axisBadge.textContent = nextAxisPrice;
            }
          }
          if (barNodeData) barNodeData.price = nextCluster.anchorPrice;
          clusterBar.root.dataset.entryPrice = String(nextCluster.anchorPrice);
          syncDockChipTradeKeys(slChip);
          syncDockChipTradeKeys(tpChip);

          positionMembers = buildPositionMembers(nextCluster.items);
          refreshClusterLiveMetrics();
          return true;
        },
      };
    };

    const createLevelClusterOverlay = (
      cluster: TradePriceCluster<{ trade: ActiveTradeSnapshot; price: number; levels: TradeLevelOverride }>,
      role: 'SL' | 'TP',
    ) => {
      if (cluster.items.length < 2) return;
      const anchorMember = cluster.items[0];
      const lightSurface = isChartSurfaceLight();
      const lineColor = role === 'TP' ? TRADE_BUY_COLOR : TRADE_SELL_COLOR;
      const axisColor = role === 'TP'
        ? (lightSurface ? LIGHT_CHART_TRADE_COLORS.tp : DARK_CHART_TRADE_COLORS.tp)
        : (lightSurface ? LIGHT_CHART_TRADE_COLORS.sl : DARK_CHART_TRADE_COLORS.sl);

      const lineIndex = activeOverlayNodesRef.current.length;
      createPriceLevel('', cluster.anchorPrice, lineColor, {
        role,
        labelVariant: 'none',
        lineColor,
      });
      const clusterLine = activeOverlayNodesRef.current[lineIndex];
      addTradeAxisPriceLine(
        `level-cluster:${role.toLowerCase()}:${cluster.clusterKey}`,
        cluster.anchorPrice,
        axisColor,
      );

      let totalMoney = 0;
      let hasAnyMoney = false;
      for (let i = 0; i < cluster.items.length; i++) {
        const member = cluster.items[i];
        const money = estimateMoneyAtLevel(member.trade, member.price);
        if (money !== null && Number.isFinite(money)) {
          totalMoney += money;
          hasAnyMoney = true;
        }
      }

      const anchorLotBucket = formatTradeLotGroupKey(anchorMember.trade.volume);
      const matchingSideKeys = cluster.items
        .filter(member => (
          member.trade.side === anchorMember.trade.side
          && (member.trade.kind === 'pending') === (anchorMember.trade.kind === 'pending')
          && formatTradeLotGroupKey(member.trade.volume) === anchorLotBucket
        ))
        .map(member => member.trade.key);

      const levelBar = createClusterLevelControlBar({
        clusterKey: `${role.toLowerCase()}:${cluster.clusterKey}`,
        anchorTradeKey: anchorMember.trade.key,
        clusterTradeKeys: matchingSideKeys,
        role,
        count: cluster.items.length,
        totalMoney: hasAnyMoney ? totalMoney : null,
        minPriceLabel: formatTradeLevelBadgePrice(cluster.minPrice),
        maxPriceLabel: formatTradeLevelBadgePrice(cluster.maxPrice),
        isLightSurface: lightSurface,
        leftInset: TRADE_LEVEL_BADGE_LEFT_INSET_PX,
        currencyLabel: getAccountCurrencyLabel(),
        chartBackground: chartThemeRef.current.background,
        onRemove: () => {
          for (const member of cluster.items) {
            submitTradeLevelChange(
              member.trade,
              role === 'SL' ? { sl: 0, tp: member.levels.tp || 0 } : { sl: member.levels.sl || 0, tp: 0 },
              { sl: member.levels.sl || 0, tp: member.levels.tp || 0 },
              role,
            );
          }
        },
        onHoverChange: (active) => {
          if (clusterLine?.classList.contains('rtx-trade-level-line')) {
            clusterLine.style.opacity = active ? '1' : '0.9';
          }
        },
      });
      appendTradeControls(levelBar, cluster.anchorPrice);
    };

    const createClusterTradeMarker = ({
      executionSide,
      historyPositionSide,
      lifecycle,
      layer,
      anchorPrice,
      anchorTime,
      count,
      totalVolume,
      minPrice,
      maxPrice,
      minExecutionTime,
      maxExecutionTime,
      totalProfit,
      opacity = 1,
    }: {
      executionSide: TradeSide;
      historyPositionSide: TradeSide;
      lifecycle: 'open' | 'close';
      layer: TradeOverlayLayer;
      anchorPrice: number;
      anchorTime: number;
      count: number;
      totalVolume: number;
      minPrice: number;
      maxPrice: number;
      minExecutionTime: number;
      maxExecutionTime: number;
      totalProfit?: number | null;
      opacity?: number;
    }) => {
      const marker = document.createElement('div');
      marker.className = `rtx-trade-marker rtx-trade-marker--${layer} rtx-trade-marker--${lifecycle} rtx-trade-marker--cluster`;
      marker.dataset.tradeLifecycle = lifecycle;
      marker.dataset.clusterCount = String(count);
      const isHistoryMarker = layer === 'history';
      const minPriceLabel = formatTradeLevelBadgePrice(minPrice);
      const maxPriceLabel = formatTradeLevelBadgePrice(maxPrice);
      const priceRangeText = minPriceLabel === maxPriceLabel
        ? maxPriceLabel
        : `${minPriceLabel} – ${maxPriceLabel}`;
      if (layer === 'active') {
        marker.title = `${historyPositionSide} ${formatVolumeLots(totalVolume)} (x${count}) @ ${priceRangeText}`;
      }

      const lightSurface = isChartSurfaceLight();
      // Keep the candle plot clean: render only the crisp 12x12 execution arrow
      // with no permanent `xN` pill cluttering the candles (details show on hover).
      marker.innerHTML = createArrowSvg(executionSide);
      marker.style.cssText = `position:absolute;display:none;width:12px;height:12px;z-index:${isHistoryMarker ? 20 : 16};pointer-events:none;opacity:${opacity};filter:none;`;
      appendOverlayNode(
        marker,
        {
          kind: 'marker',
          price: anchorPrice,
          time: anchorTime,
          markerSide: executionSide,
          markerAnchor: 'candle',
          pixelOffsetY: executionSide === 'BUY' ? -1 : 1,
          layoutCache: isHistoryMarker ? newHistoryLayoutCache() : undefined,
        },
        layer,
      );

      if (layer !== 'history') return;

      const palette = getTradeOverlayCardPalette(executionSide, lightSurface);
      const lifecycleLabel = lifecycle === 'open' ? 'OPEN' : 'CLOSE';
      const minTimeLabel = formatTradeHistoryGmtTime(minExecutionTime, { includeSeconds: true });
      const maxTimeLabel = formatTradeHistoryGmtTime(maxExecutionTime, { includeSeconds: true });
      const timeRangeText = minTimeLabel === maxTimeLabel || !minTimeLabel || !maxTimeLabel
        ? (maxTimeLabel || minTimeLabel)
        : `${minTimeLabel} – ${maxTimeLabel}`;
      const accessibleLabel = `${historyPositionSide} ${lifecycleLabel} (x${count}) · ${priceRangeText}${timeRangeText ? ` · ${timeRangeText}` : ''}`;

      const hoverTarget = document.createElement('div');
      hoverTarget.className = `rtx-trade-marker-hover-target rtx-trade-marker-hover-target--${lifecycle} rtx-trade-marker-hover-target--cluster`;
      hoverTarget.dataset.tradeLifecycle = lifecycle;
      hoverTarget.dataset.clusterCount = String(count);
      hoverTarget.dataset.hoverPrice = priceRangeText;
      hoverTarget.dataset.hoverTime = timeRangeText;
      hoverTarget.dataset.positionSide = historyPositionSide;
      hoverTarget.dataset.historyAccessibleLabel = accessibleLabel;
      hoverTarget.setAttribute('role', 'img');
      hoverTarget.setAttribute('aria-label', accessibleLabel.replace(
        `${historyPositionSide} ${lifecycleLabel}`,
        `${tr(historyPositionSide)} ${tr(lifecycle === 'open' ? 'Open' : 'Close')}`,
      ));
      hoverTarget.tabIndex = 0;
      hoverTarget.style.cssText = 'position:absolute;display:none;width:32px;height:36px;z-index:22;pointer-events:auto;cursor:help;background:transparent;';

      const tooltip = document.createElement('span');
      tooltip.className = 'rtx-trade-marker__price-tooltip';
      const verticalPosition = executionSide === 'BUY'
        ? 'bottom:calc(100% + 7px);'
        : 'top:calc(100% + 7px);';
      const tooltipBackground = lightSurface ? '#ffffff' : '#111827';
      const tooltipText = lightSurface ? '#182230' : '#f8fafc';
      tooltip.style.cssText = `position:absolute;left:50%;${verticalPosition}display:block;min-width:168px;padding:0;border:1px solid ${palette.border};border-radius:6px;background:${tooltipBackground};color:${tooltipText};font-size:var(--rtx-ui-font-size, 14px);font-family:${CHART_AXIS_FONT_FAMILY};font-variant-numeric:tabular-nums;line-height:16px;white-space:nowrap;pointer-events:none;opacity:0;visibility:hidden;transform:translateX(-50%);transition:opacity 90ms ease;box-shadow:0 6px 18px rgba(0,0,0,0.38);overflow:hidden;`;

      const tooltipHeader = document.createElement('span');
      tooltipHeader.className = 'rtx-trade-marker__tooltip-header';
      tooltipHeader.textContent = `${tr(historyPositionSide)} ${tr(lifecycle === 'open' ? 'Open' : 'Close')} (x${count})`;
      tooltipHeader.style.cssText = `display:block;padding:3px 8px;border-bottom:1px solid ${colorWithAlpha(palette.border, 0.5, palette.border)};background:${palette.background};color:${palette.text};font-size:var(--rtx-ui-font-size, 14px);font-weight:var(--rtx-font-weight-heading, 500);letter-spacing:0.075em;`;

      const tooltipDetails = document.createElement('span');
      tooltipDetails.className = 'rtx-trade-marker__tooltip-details';
      tooltipDetails.style.cssText = 'display:grid;grid-template-columns:auto 1fr;column-gap:10px;row-gap:1px;padding:4px 8px 5px;';
      const detailLabelColor = lightSurface ? '#475569' : '#98a2b3';
      const appendTooltipDetail = (labelText: string, valueText: string, valueColor?: string) => {
        const label = document.createElement('span');
        label.dataset.chartUiLabel = labelText;
        label.textContent = tr(labelText);
        label.style.cssText = `color:${detailLabelColor};font-weight:var(--rtx-font-weight-control, 400);`;
        const value = document.createElement('span');
        value.textContent = valueText;
        value.style.cssText = `color:${valueColor ?? tooltipText};font-weight:var(--rtx-font-weight-body, 400);text-align:right;`;
        tooltipDetails.append(label, value);
      };
      appendTooltipDetail('Trades', String(count));
      appendTooltipDetail('Volume', formatVolumeLots(totalVolume));
      appendTooltipDetail('Price', priceRangeText);
      if (timeRangeText) appendTooltipDetail('Time', timeRangeText);
      if (lifecycle === 'close' && totalProfit != null && Number.isFinite(totalProfit)) {
        const rounded = Number(totalProfit.toFixed(2));
        const profitColor = rounded > 0
          ? (lightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
          : rounded < 0
            ? (lightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
            : tooltipText;
        appendTooltipDetail('Profit', `${rounded > 0 ? '+' : ''}${formatMoneyLabel(totalProfit)}`, profitColor);
      }
      tooltip.append(tooltipHeader, tooltipDetails);

      const setPriceTooltipVisible = (visible: boolean) => {
        if (visible) placeTradeMarkerTooltip(hoverTarget, tooltip);
        tooltip.style.opacity = visible ? '1' : '0';
        tooltip.style.visibility = visible ? 'visible' : 'hidden';
      };
      hoverTarget.addEventListener('pointerenter', () => setPriceTooltipVisible(true));
      hoverTarget.addEventListener('pointerleave', () => setPriceTooltipVisible(false));
      hoverTarget.addEventListener('focus', () => setPriceTooltipVisible(true));
      hoverTarget.addEventListener('blur', () => setPriceTooltipVisible(false));
      hoverTarget.appendChild(tooltip);
      appendHistoryInteractionNode(
        hoverTarget,
        {
          kind: 'marker',
          price: anchorPrice,
          time: anchorTime,
          markerSide: executionSide,
          markerAnchor: 'candle',
          pixelOffsetY: executionSide === 'BUY' ? -1 : 1,
          layoutCache: newHistoryLayoutCache(),
        },
      );
    };

    // â”€â”€ end cTrader-style position controls â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€


  return {
    createCollisionOffsetFactory,
    createTradeMarker,
    createClusterTradeMarker,
    createTradeHistoryLine,
    createPriceLevel,
    getLocalizedTradeTitle,
    getTradeTicket,
    addTradeAxisPriceLine,
    createEntryPriceLevels,
    createEntryControlsForTrade,
    createLevelControlsForTrade,
    createEntryClusterOverlay,
    createLevelClusterOverlay,
  };
};
