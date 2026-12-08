/**
 * cTrader-style on-chart position controls.
 *
 * Builds the DOM for the per-position control bar rendered on the entry line
 * (volume + live Pips / money chips + Reverse / Double / Close buttons), the
 * SL/TP level bars (grip + Pips / money chips + remove button) and the docked
 * SL/TP drag handles shown next to the entry bar before a level exists.
 *
 * The TradingChart overlay positions these elements; this module only builds
 * them and owns the shared math/formatting so it stays unit-testable.
 */

import { getExposureContractSize } from '../components/BottomDock.exposure';
import { translateUi as tr } from '../hooks/useUiTranslation';
import { getPipSizeFromDigits } from './symbolUtils';

// Presentation-only updates keep the original nodes and their trading action
// listeners intact when the language changes. Detached overlays remain GC-able.
const chartUiBindings = new WeakMap<HTMLElement, () => void>();
export const bindChartUiTranslation = (element: HTMLElement, update: () => void): void => {
  chartUiBindings.set(element, update);
  element.dataset.chartUiBound = 'true';
  update();
};
export const refreshChartUiTranslations = (host: ParentNode): void => {
  host.querySelectorAll<HTMLElement>('[data-chart-ui-bound]').forEach(element => {
    chartUiBindings.get(element)?.();
  });
};

export type ChartTradeSide = 'BUY' | 'SELL';
export type ChartTradeLevelRole = 'SL' | 'TP';

// ---------------------------------------------------------------------------
// Position action event (consumed by App.tsx)
// ---------------------------------------------------------------------------

export const CHART_POSITION_ACTION_EVENT = 'rtx:chart-position-action';

export type ChartPositionActionType = 'close' | 'reverse' | 'double';

export interface ChartPositionActionDetail {
  action: ChartPositionActionType;
  ticket: number;
  symbol: string;
}

export const dispatchChartPositionAction = (detail: ChartPositionActionDetail): void => {
  if (typeof window === 'undefined') return;
  const ticket = Number(detail?.ticket);
  if (!Number.isFinite(ticket) || ticket <= 0) return;
  window.dispatchEvent(new CustomEvent<ChartPositionActionDetail>(CHART_POSITION_ACTION_EVENT, {
    detail: { ...detail, ticket },
  }));
};

// ---------------------------------------------------------------------------
// Modify-position dialog event (consumed by the persistent App shell)
// ---------------------------------------------------------------------------

export const CHART_POSITION_MODIFY_EVENT = 'rtx:chart-position-modify';
export const CHART_PENDING_ORDER_CANCEL_EVENT = 'rtx:chart-pending-order-cancel';
export const CHART_TRADE_LEVEL_CLICK_SLOP_PX = 4;

export interface ChartPositionModifyDetail {
  ticket: number;
  symbol: string;
  sessionScope: string;
  kind?: 'position' | 'pending-order';
  mode?: 'modify' | 'close';
}

export const dispatchChartPositionModify = (detail: ChartPositionModifyDetail): void => {
  if (typeof window === 'undefined') return;
  const ticket = Number(detail?.ticket);
  const symbol = String(detail?.symbol ?? '').trim();
  const sessionScope = String(detail?.sessionScope ?? '').trim();
  if (!Number.isSafeInteger(ticket) || ticket <= 0 || !symbol || !sessionScope) return;
  window.dispatchEvent(new CustomEvent<ChartPositionModifyDetail>(CHART_POSITION_MODIFY_EVENT, {
    detail: {
      ticket,
      symbol,
      sessionScope,
      ...(detail.kind ? { kind: detail.kind } : {}),
      ...(detail.mode ? { mode: detail.mode } : {}),
    },
  }));
};

export interface ChartPositionIdentity {
  id?: unknown;
  ticket?: unknown;
  symbol?: unknown;
}

export const resolveChartPositionModifyTarget = <T extends ChartPositionIdentity>(
  detail: ChartPositionModifyDetail | null | undefined,
  currentSessionScope: string,
  positions: readonly T[],
): T | null => {
  const ticket = Number(detail?.ticket);
  const symbol = String(detail?.symbol ?? '').trim().toUpperCase();
  if (
    !Number.isSafeInteger(ticket)
    || ticket <= 0
    || !symbol
    || !detail?.sessionScope
    || detail.sessionScope !== currentSessionScope
  ) return null;

  return positions.find(position => (
    Number(position.id ?? position.ticket) === ticket
    && String(position.symbol ?? '').trim().toUpperCase() === symbol
  )) ?? null;
};

/**
 * Latches once a level gesture exceeds click slop. Returning to the starting
 * point must remain a drag so a completed drag can never open the dialog.
 */
export const hasChartTradeLevelGestureDragged = (
  pointerDownY: number,
  currentY: number,
  alreadyDragged = false,
): boolean => alreadyDragged
  || !Number.isFinite(pointerDownY)
  || !Number.isFinite(currentY)
  || Math.abs(currentY - pointerDownY) >= CHART_TRADE_LEVEL_CLICK_SLOP_PX;

// ---------------------------------------------------------------------------
// Pip / money math
// ---------------------------------------------------------------------------

/**
 * Pip size from broker digits, via the terminal's single pip rule
 * (getPipSizeFromDigits: 5 -> 0.0001, 3 -> 0.01, 2 -> 0.01), so the chart
 * shows the same pip count as the spread and order panels. Null when the
 * symbol's precision is unknown (no guessed pip).
 */
export const getPipSize = (digits: number | null | undefined): number | null => getPipSizeFromDigits(digits);

/** Signed pip distance from entry to `price` in the direction of the trade. */
export const computeSignedPips = (
  side: ChartTradeSide,
  entryPrice: number,
  price: number,
  digits: number | null | undefined,
): number | null => {
  const pipSize = getPipSize(digits);
  if (pipSize === null) return null;
  if (!Number.isFinite(entryPrice) || !Number.isFinite(price)) return Number.NaN;
  const diff = side === 'SELL' ? entryPrice - price : price - entryPrice;
  return diff / pipSize;
};

export interface TradeMoneyEstimateInput {
  symbol: string;
  side: ChartTradeSide;
  volume: number;
  entryPrice: number;
  price: number;
  contractSize?: number;
}

/**
 * Quote-currency P/L estimate at `price`. Used as fallback only — when the
 * backend reports live profit for the position, callers scale that instead so
 * cross-currency conversion stays backend-authoritative.
 */
export const estimateTradeMoneyAtPrice = (input: TradeMoneyEstimateInput): number | null => {
  const { symbol, side, volume, entryPrice, price } = input;
  if (!(volume > 0) || !(entryPrice > 0) || !(price > 0)) return null;
  // Broker contract size only (caller row, then catalog); unknown -> no
  // estimate rather than a symbol-name lot multiplier.
  const contractSize = getExposureContractSize({ symbol, contractSize: input.contractSize });
  if (contractSize === null) return null;
  const direction = side === 'SELL' ? -1 : 1;
  const money = (price - entryPrice) * direction * volume * contractSize;
  return Number.isFinite(money) ? money : null;
};

export interface TradeLevelMoneyInput {
  symbol: string;
  side: ChartTradeSide;
  volume: number;
  entryPrice: number;
  levelPrice: number;
  digits: number;
  /** Live backend profit for the position, when known. */
  backendPnl?: number | null;
  /** Live close price for the position (bid for BUY, ask for SELL). */
  currentPrice?: number | null;
  contractSize?: number;
}

/**
 * Projected money at a level. Scales the backend-reported live profit by pip
 * distance when a usable baseline exists (keeps account-currency conversion
 * backend-authoritative); otherwise falls back to the contract-size estimate.
 */
export const estimateTradeLevelMoney = (input: TradeLevelMoneyInput): number | null => {
  const levelPips = computeSignedPips(input.side, input.entryPrice, input.levelPrice, input.digits);
  if (!Number.isFinite(levelPips)) return null;
  const backendPnl = Number(input.backendPnl);
  const currentPips = input.currentPrice == null
    ? Number.NaN
    : computeSignedPips(input.side, input.entryPrice, Number(input.currentPrice), input.digits);
  if (Number.isFinite(backendPnl) && Number.isFinite(currentPips) && Math.abs(currentPips) >= 1) {
    return backendPnl * (levelPips / currentPips);
  }
  return estimateTradeMoneyAtPrice({
    symbol: input.symbol,
    side: input.side,
    volume: input.volume,
    entryPrice: input.entryPrice,
    price: input.levelPrice,
    contractSize: input.contractSize,
  });
};

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** Non-breaking space keeps grouped numbers on one line inside the chips. */
export const THOUSANDS_SEPARATOR = '\u00a0';

const groupThousands = (intPart: string): string => intPart.replace(/\B(?=(\d{3})+(?!\d))/g, THOUSANDS_SEPARATOR);

export const formatMoneyLabel = (value: number | null | undefined): string => {
  if (value == null) return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  const sign = numeric < 0 ? '-' : '';
  const [intPart, decPart] = Math.abs(numeric).toFixed(2).split('.');
  return `${sign}${groupThousands(intPart)}.${decPart}`;
};

export const formatPipsLabel = (pips: number | null | undefined): string => {
  if (pips == null) return '—';
  const numeric = Number(pips);
  if (!Number.isFinite(numeric)) return '—';
  const sign = numeric < 0 ? '-' : '';
  const [intPart, decPart] = Math.abs(numeric).toFixed(1).split('.');
  return `${sign}${groupThousands(intPart)}.${decPart}`;
};

export const formatVolumeLots = (volume: number): string => {
  const numeric = Number(volume);
  if (!Number.isFinite(numeric)) return '0';
  const fixed = numeric.toFixed(2);
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
};

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

export const TRADE_CONTROL_SIDE_COLORS: Record<ChartTradeSide, string> = {
  BUY: '#22c55e',
  SELL: '#ef4444',
};

const TRADE_CONTROL_LIGHT_SIDE_COLORS: Record<ChartTradeSide, string> = {
  BUY: '#2563eb',
  SELL: '#dc2626',
};

const TRADE_CONTROL_DARK_ENTRY_METRIC_COLORS: Record<ChartTradeSide, string> = {
  BUY: '#2962ff',
  SELL: '#ef4444',
};

export const TRADE_CONTROL_ACTION_COLOR = '#2563eb';
const TRADE_CONTROL_ACTION_HOVER_COLOR = '#3b82f6';
export const TRADE_CONTROL_SHARE_COLOR = '#5b6472';
const TRADE_CONTROL_SHARE_HOVER_COLOR = '#6f7a8a';

// Chart backgrounds can be customized independently of the app theme. Keep
// the dark position controls on an opaque charcoal surface so chart lines do
// not show through the labels, and reserve color for trade meaning.
export const DARK_CHART_TRADE_COLORS = {
  surface: '#191a1e',
  border: '#94a3b8',
  divider: '#4b5563',
  action: '#e5e7eb',
  text: '#ffffff',
  actionIcon: '#f4f4f6',
  actionHover: '#292a30',
  buy: '#72b0ff',
  sell: '#ff8589',
  pendingBuy: '#72b0ff',
  pendingSell: '#ff8589',
  buyBackground: '#191a1e',
  sellBackground: '#191a1e',
  tp: '#4ade80',
  sl: '#fbbf24',
  profit: '#72b0ff',
  loss: '#ff8589',
} as const;

// Small overlay labels need readable side colors on softly tinted surfaces.
// Chart backgrounds remain authoritative when choosing the light palette.
export const LIGHT_CHART_TRADE_COLORS = {
  surface: '#ffffff',
  border: '#52647b',
  divider: '#b0bdce',
  action: '#172033',
  actionHover: '#e2e8f0',
  buy: '#153eaa',
  sell: '#981b24',
  pendingBuy: '#153eaa',
  pendingSell: '#981b24',
  tp: '#05564f',
  sl: '#664300',
  profit: '#153eaa',
  loss: '#981b24',
} as const;

interface TradeControlSurface {
  chipBackground: string;
  chipText: string;
  dockBackground: string;
  dockBorder: string;
  dockText: string;
  shadow: string;
}

// Chip surfaces are fully opaque: with many stacked positions the Pips/USD
// text must stay readable over lines, candles and neighbouring bars.
const getTradeControlSurface = (isLightSurface: boolean): TradeControlSurface => (
  isLightSurface
    ? {
      chipBackground: '#ffffff',
      chipText: '#182230',
      dockBackground: '#ffffff',
      dockBorder: '#697b91',
      dockText: '#334155',
      shadow: '0 1px 3px rgba(15,23,42,0.12)',
    }
    : {
      chipBackground: '#10151c',
      chipText: '#e6ecf5',
      dockBackground: '#10151c',
      dockBorder: '#6f7683',
      dockText: '#c3cad6',
      shadow: '0 2px 8px rgba(0,0,0,0.32)',
    }
);

// ---------------------------------------------------------------------------
// SVG glyphs
// ---------------------------------------------------------------------------

const sideArrowSvg = (side: ChartTradeSide): string => (
  side === 'SELL'
    ? '<svg width="9" height="10" viewBox="0 0 10 12" aria-hidden="true"><path d="M5 10.6 1.4 6.6h2.2V1.4h2.8v5.2h2.2Z" fill="#fff"/></svg>'
    : '<svg width="9" height="10" viewBox="0 0 10 12" aria-hidden="true"><path d="M5 1.4 8.6 5.4H6.4v5.2H3.6V5.4H1.4Z" fill="#fff"/></svg>'
);

const shareSvg = '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="#fff" stroke-width="1.4"><circle cx="10.8" cy="3" r="1.9"/><circle cx="3.2" cy="7" r="1.9"/><circle cx="10.8" cy="11" r="1.9"/><path d="M4.9 6.1 9.1 3.9M4.9 7.9l4.2 2.2"/></svg>';
const reverseSvg = '<svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.4 12V7.1a3.6 3.6 0 0 1 7.2 0v3.1"/><path d="M8.5 8.3l2.1 2.4 2.1-2.4"/></svg>';
const doubleSvg = '<svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.4 11.6V3.4"/><path d="M2.1 5.7 4.4 3.4l2.3 2.3"/><path d="M9.6 11.6V3.4"/><path d="M7.3 5.7 9.6 3.4l2.3 2.3"/></svg>';
const closeSvg = '<svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"><path d="M3.6 3.6l6.8 6.8M10.4 3.6l-6.8 6.8"/></svg>';

// Use the terminal's 16-unit outline grid at a legible optical size inside
// the compact buttons. Keep all four actions on the same stroke and baseline.
const webActionSvg = (path: string): string => `<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex:none"><path d="${path}"/></svg>`;
const webShareSvg = webActionSvg('M6 5.5H4.5a2.5 2.5 0 0 0 0 5H6M10 5.5h1.5a2.5 2.5 0 0 1 0 5H10M5.5 8h5');
const webDoubleSvg = webActionSvg('M11 2H3a1 1 0 0 0-1 1v8M6 5h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z');
const webReverseSvg = webActionSvg('M3.5 13V7.6a3.6 3.6 0 0 1 7.2 0v3.6M8.5 9l2.2 2.4L12.9 9');
const webCloseSvg = webActionSvg('M4 4l8 8M12 4l-8 8');

// ---------------------------------------------------------------------------
// DOM builders
// ---------------------------------------------------------------------------

const CHIP_FONT = "font-size:10px;font-family:Consolas,'Courier New',monospace;font-weight:700;line-height:14px;letter-spacing:0.01em;";

const stopOverlayInteraction = (event: Event): void => {
  event.stopPropagation();
};

const createControlButton = (
  variant: 'share' | 'reverse' | 'double' | 'close' | 'remove',
  title: string,
  iconSvg: string,
  background: string,
  hoverBackground: string,
  onActivate: () => void,
  plainTextColor?: string,
): HTMLButtonElement => {
  if (plainTextColor) {
    background = 'transparent';
    hoverBackground = 'rgba(127,127,127,0.15)';
    iconSvg = iconSvg.replaceAll('#fff', 'currentColor');
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `rtx-trade-control-btn rtx-trade-control-btn--${variant}`;
  button.title = title;
  button.setAttribute('aria-label', title);
  button.innerHTML = iconSvg;
  button.style.cssText = `display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;background-color:${background};border:1px solid rgba(255,255,255,0.32);border-radius:2px;cursor:pointer;pointer-events:auto;box-sizing:border-box;flex:0 0 auto;`;
  if (plainTextColor) {
    button.style.color = plainTextColor;
    button.style.borderColor = 'transparent';
  }
  button.addEventListener('pointerdown', stopOverlayInteraction);
  button.addEventListener('mousedown', stopOverlayInteraction);
  button.addEventListener('mouseenter', () => { button.style.backgroundColor = hoverBackground; });
  button.addEventListener('mouseleave', () => { button.style.backgroundColor = background; });
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    event.preventDefault();
    onActivate();
  });
  return button;
};

const createMetricChip = (
  variant: 'pips' | 'money',
  label: string,
  initialValue: string,
  surface: TradeControlSurface,
  accentColor: string,
  filledBackground?: string,
): { chip: HTMLSpanElement; valueEl: HTMLSpanElement } => {
  const chip = document.createElement('span');
  chip.className = `rtx-trade-chip rtx-trade-chip--${variant}`;
  const background = filledBackground ?? surface.chipBackground;
  const textColor = filledBackground ? '#ffffff' : surface.chipText;
  chip.style.cssText = `display:inline-flex;align-items:center;gap:3px;padding:2px 6px;margin-left:-1px;background-color:${background};border:1px solid ${accentColor};color:${textColor};${CHIP_FONT}white-space:nowrap;box-sizing:border-box;flex:0 0 auto;`;
  const labelEl = document.createElement('span');
  labelEl.textContent = label;
  if (variant === 'pips') bindChartUiTranslation(labelEl, () => {
    labelEl.textContent = `${tr('pips')}:`;
  });
  labelEl.style.cssText = 'opacity:0.78;font-weight:600;';
  const valueEl = document.createElement('span');
  valueEl.className = 'rtx-trade-chip-value';
  valueEl.textContent = initialValue;
  chip.appendChild(labelEl);
  chip.appendChild(valueEl);
  return { chip, valueEl };
};

export interface EntryTradeControlBarOptions {
  tradeKey: string;
  ticket: number;
  symbol: string;
  side: ChartTradeSide;
  kind?: 'position' | 'pending';
  orderTypeLabel?: string;
  volume: number;
  isLightSurface: boolean;
  leftInset: number;
  /** Show entry information directly on the line without a filled ribbon. */
  plainLabel?: boolean;
  chartBackground?: string;
  currencyLabel?: string;
  title?: string;
  hoverDetails?: { ticketLabel: string; entryPriceLabel: string };
  onHoverChange?: (active: boolean) => void;
  onAction?: (action: ChartPositionActionType) => void;
  /** Renders the gray share button (copies a share URL) when provided. */
  onShare?: () => void;
}

export interface EntryTradeControlBarHandles {
  root: HTMLDivElement;
  setLiveMetrics: (pips: number | null, money: number | null) => void;
}

let tradeLevelTooltipId = 0;
interface TradeLevelHoverBinding {
  show: (event?: Event) => void;
  hide: () => void;
  dismiss: () => void;
  isHovered: () => boolean;
}
const tradeLevelHoverBindings = new WeakMap<HTMLElement, TradeLevelHoverBinding>();
const tradeLevelHoverTargets = new WeakMap<HTMLElement, Set<HTMLElement>>();

/** Share the label's feedback with its full-width, draggable price line. */
export const bindTradeLevelHoverTarget = (label: HTMLElement, target: HTMLElement): void => {
  const binding = tradeLevelHoverBindings.get(label);
  if (!binding) return;
  let targets = tradeLevelHoverTargets.get(label);
  if (!targets) {
    targets = new Set<HTMLElement>();
    tradeLevelHoverTargets.set(label, targets);
  }
  targets.add(target);
  target.removeAttribute('title');
  target.addEventListener('mouseenter', binding.show);
  target.addEventListener('mousemove', binding.show);
  target.addEventListener('mouseleave', binding.hide);
  target.addEventListener('pointerdown', binding.dismiss);
  target.addEventListener('mousedown', binding.dismiss);
  target.addEventListener('click', binding.dismiss);
};

export interface DismissTradeLevelTooltipsOptions {
  tradeKey?: string;
  role?: 'ENTRY' | 'SL' | 'TP';
  /** When supplied, only suppress hover on the matching line if the pointer is still over it. */
  pointer?: { x: number; y: number };
}

const isPointInsideElement = (element: HTMLElement, point: { x: number; y: number }): boolean => {
  const rect = element.getBoundingClientRect();
  return rect.width > 0
    && rect.height > 0
    && point.x >= rect.left
    && point.x <= rect.right
    && point.y >= rect.top
    && point.y <= rect.bottom;
};

/**
 * Dismiss active trade-level hover tooltips inside `host`. The clicked/dragged
 * line's tooltip is suppressed until the pointer leaves that line so clicking
 * or dropping a trade line never leaves the tooltip card open or flashes it
 * back on minor cursor movement.
 */
export const dismissTradeLevelHoverTooltips = (
  host: ParentNode | null | undefined,
  options?: DismissTradeLevelTooltipsOptions,
): void => {
  if (!host) return;
  host.querySelectorAll<HTMLElement>('.rtx-trade-controls').forEach((node) => {
    const binding = tradeLevelHoverBindings.get(node);
    if (!binding) return;
    const matchesTarget = Boolean(
      options?.tradeKey
      && options?.role
      && node.dataset.tradeKey === options.tradeKey
      && node.dataset.role === options.role,
    );
    if (matchesTarget) {
      if (options?.pointer) {
        const pointer = options.pointer;
        const targets = tradeLevelHoverTargets.get(node);
        const pointerOnTarget = isPointInsideElement(node, pointer)
          || (targets ? Array.from(targets).some((target) => isPointInsideElement(target, pointer)) : false);
        if (pointerOnTarget || binding.isHovered()) {
          binding.dismiss();
        } else {
          binding.hide();
        }
      } else {
        binding.dismiss();
      }
      return;
    }
    if (!options?.tradeKey) {
      binding.dismiss();
    } else {
      binding.hide();
    }
  });
};

/**
 * `[volume ⬍][Pips: x][USD: y]  [reverse][double][close]` bar anchored on the
 * entry line. The chip area doubles as the ENTRY drag handle (creates SL/TP),
 * so it keeps the `rtx-trade-level-badge` contract classes and datasets; the
 * buttons opt out of dragging via the `rtx-trade-control-btn` guard.
 */
export const createEntryTradeControlBar = (options: EntryTradeControlBarOptions): EntryTradeControlBarHandles => {
  const {
    tradeKey, ticket, symbol, side, volume, isLightSurface, leftInset,
    currencyLabel = 'USD', title, onAction, onShare,
  } = options;
  const isPending = options.kind === 'pending';
  const sideColor = isPending
    ? (isLightSurface
      ? (side === 'BUY' ? LIGHT_CHART_TRADE_COLORS.pendingBuy : LIGHT_CHART_TRADE_COLORS.pendingSell)
      : TRADE_CONTROL_SIDE_COLORS[side])
    : (isLightSurface ? TRADE_CONTROL_LIGHT_SIDE_COLORS : TRADE_CONTROL_SIDE_COLORS)[side];
  const surface = getTradeControlSurface(isLightSurface);
  const actionHoverColor = isLightSurface ? LIGHT_CHART_TRADE_COLORS.buy : TRADE_CONTROL_ACTION_HOVER_COLOR;
  const plainSideColor = isPending
    ? (isLightSurface
      ? (side === 'BUY' ? LIGHT_CHART_TRADE_COLORS.pendingBuy : LIGHT_CHART_TRADE_COLORS.pendingSell)
      : (side === 'BUY' ? DARK_CHART_TRADE_COLORS.pendingBuy : DARK_CHART_TRADE_COLORS.pendingSell))
    : (isLightSurface
      ? (side === 'BUY' ? LIGHT_CHART_TRADE_COLORS.buy : LIGHT_CHART_TRADE_COLORS.sell)
      : (side === 'BUY' ? DARK_CHART_TRADE_COLORS.buy : DARK_CHART_TRADE_COLORS.sell));
  const plainNeutralColor = isLightSurface ? '#111827' : DARK_CHART_TRADE_COLORS.text;
  const plainBackground = isLightSurface
    ? LIGHT_CHART_TRADE_COLORS.surface
    : DARK_CHART_TRADE_COLORS.surface;
  const plainBorderColor = isLightSurface ? LIGHT_CHART_TRADE_COLORS.border : DARK_CHART_TRADE_COLORS.border;
  const plainActionColor = isLightSurface ? LIGHT_CHART_TRADE_COLORS.action : DARK_CHART_TRADE_COLORS.action;

  const root = document.createElement('div');
  root.className = 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--entry';
  root.dataset.tradeKey = tradeKey;
  root.dataset.role = 'ENTRY';
  root.dataset.leftInset = String(leftInset);
  // The overlay relayout restores this display mode when unhiding the node.
  root.dataset.display = 'inline-flex';
  if (title) root.title = title;
  root.style.cssText = `position:absolute;left:${leftInset}px;display:none;align-items:center;z-index:22;pointer-events:auto;cursor:default;transform:translateY(-50%);width:max-content;box-sizing:border-box;overflow:hidden;user-select:none;touch-action:none;filter:drop-shadow(0 1px 3px rgba(0,0,0,${isLightSurface ? '0.18' : '0.4'}));`;

  const chipGroup = document.createElement('span');
  chipGroup.style.cssText = 'display:inline-flex;align-items:stretch;';

  const volumeChip = document.createElement('span');
  volumeChip.className = 'rtx-trade-chip rtx-trade-chip--volume';
  volumeChip.style.cssText = `display:inline-flex;align-items:center;gap:4px;padding:2px 7px;background-color:${sideColor};border:1px solid ${sideColor};color:#fff;${CHIP_FONT}white-space:nowrap;box-sizing:border-box;flex:0 0 auto;`;
  if (options.plainLabel) {
    const sideText = document.createElement('span');
    sideText.className = 'rtx-trade-side-label';
    sideText.style.color = 'inherit';
    sideText.style.fontWeight = '600';
    sideText.style.letterSpacing = '0.02em';
    sideText.style.setProperty('--rtx-type-weight', '600');
    bindChartUiTranslation(sideText, () => {
      sideText.textContent = `${tr(options.orderTypeLabel || side)} `;
    });
    volumeChip.appendChild(sideText);
  }
  const volumeText = document.createElement('span');
  bindChartUiTranslation(volumeText, () => {
    const lots = tr('{{value0}} lots', { value0: formatVolumeLots(volume) });
    volumeText.textContent = options.plainLabel ? formatVolumeLots(volume) : lots;
  });
  const volumeArrow = document.createElement('span');
  volumeArrow.style.cssText = 'display:inline-flex;align-items:center;';
  volumeArrow.innerHTML = sideArrowSvg(side);
  volumeChip.appendChild(volumeText);
  volumeChip.appendChild(volumeArrow);

  const darkMetricBackground = isLightSurface
    ? undefined
    : TRADE_CONTROL_DARK_ENTRY_METRIC_COLORS[side];
  const pips = createMetricChip('pips', 'Pips:', '—', surface, sideColor, darkMetricBackground);
  const money = createMetricChip('money', `${currencyLabel}:`, '—', surface, sideColor, darkMetricBackground);

  chipGroup.appendChild(volumeChip);
  chipGroup.appendChild(pips.chip);
  chipGroup.appendChild(money.chip);

  if (options.plainLabel) {
    root.classList.add('rtx-trade-controls--plain');
    root.style.setProperty('--rtx-type-size', 'max(12px, calc(var(--rtx-ui-font-size, 14px) - 2px))');
    root.style.fontSize = 'var(--rtx-type-size, 12px)';
    root.style.setProperty('--rtx-trade-entry-weight', '400');
    root.style.setProperty('--rtx-type-weight', 'var(--rtx-trade-entry-weight)');
    root.style.fontWeight = '400';
    root.style.setProperty('--rtx-type-family', 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)');
    root.style.fontFamily = 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)';
    root.style.lineHeight = '16px';
    root.style.filter = 'none';
    root.style.overflow = 'hidden';
    root.style.transform = 'translateY(-50%)';
    root.style.height = 'auto';
    root.style.minHeight = '18px';
    root.style.flexWrap = 'wrap';
    root.style.gap = '0';
    // Keep the active-position strip beside the chart's left edge. The chart
    // relayout only overrides controls explicitly marked as right-aligned.
    root.dataset.align = 'left';
    root.tabIndex = 0;
    // One opaque surface keeps chart lines out of the gaps between controls.
    // A flat one-pixel stroke supplies the border without changing drag geometry.
    root.style.backgroundColor = plainBackground;
    root.style.borderRadius = '3px';
    root.style.boxShadow = isLightSurface
      ? `0 0 0 1px ${plainBorderColor}, 0 2px 6px rgba(15, 23, 42, 0.16)`
      : `0 0 0 1px ${plainBorderColor}, 0 2px 10px rgba(0, 0, 0, 0.65)`;
    root.style.textShadow = 'none';
    chipGroup.className = 'rtx-trade-primary';
    chipGroup.style.alignItems = 'center';
    chipGroup.style.border = '1px solid transparent';
    chipGroup.style.borderRadius = '0';
    chipGroup.style.height = '18px';
    chipGroup.style.boxSizing = 'border-box';
    chipGroup.style.overflow = 'hidden';
    chipGroup.style.minWidth = '0';
    chipGroup.style.flexShrink = '0';
    chipGroup.style.padding = '0 2px 0 3px';
    chipGroup.style.gap = '7px';
    chipGroup.style.backgroundColor = plainBackground;
    for (const chip of [volumeChip, pips.chip, money.chip]) {
      chip.style.backgroundColor = 'transparent';
      chip.style.border = '0';
      chip.style.color = plainNeutralColor;
      chip.style.fontFamily = 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)';
      chip.style.fontSize = 'inherit';
      chip.style.fontWeight = '400';
      chip.style.setProperty('--rtx-type-weight', '400');
      chip.style.lineHeight = '16px';
      chip.style.letterSpacing = 'normal';
      chip.style.fontVariantNumeric = 'tabular-nums';
      chip.style.padding = '0';
      chip.style.marginLeft = '0';
      chip.style.height = '16px';
      chip.style.flexShrink = '0';
    }
    for (const metric of [pips.chip, money.chip]) {
      const label = metric.firstElementChild as HTMLElement;
      label.style.fontWeight = '400';
      label.style.setProperty('--rtx-type-weight', '400');
      label.style.opacity = '1';
    }
    // Compact entry information without the account currency word after the P/L.
    pips.chip.style.display = 'none';
    volumeChip.style.backgroundColor = plainBackground;
    volumeChip.style.color = plainSideColor;
    volumeChip.style.fontWeight = '400';
    volumeChip.style.setProperty('--rtx-type-weight', '400');
    // Explicit flex gap keeps side/volume visually separated
    // because CSS Flexbox collapses leading/trailing spaces inside flex items.
    volumeChip.style.gap = '4px';
    volumeText.style.color = plainNeutralColor;
    volumeText.style.fontWeight = '400';
    volumeText.style.setProperty('--rtx-type-weight', '400');
    money.chip.style.gap = '4px';
    money.valueEl.style.display = 'inline-block';
    money.valueEl.style.minWidth = '6ch';
    money.valueEl.style.textAlign = 'right';
    money.valueEl.style.fontVariantNumeric = 'tabular-nums';
    money.valueEl.style.fontWeight = '600';
    money.valueEl.style.setProperty('--rtx-type-weight', '600');
    money.chip.firstElementChild?.remove();
    volumeArrow.style.display = 'none';
  }

  const buttonGroup = document.createElement('span');
  buttonGroup.className = 'rtx-trade-control-actions';
  buttonGroup.style.cssText = 'display:inline-flex;align-items:center;gap:3px;margin-left:6px;flex:0 0 auto;';
  if (options.plainLabel) {
    buttonGroup.style.gap = '1px';
    buttonGroup.style.marginLeft = '0';
  }
  const emitAction = (action: ChartPositionActionType) => {
    onAction?.(action);
    if (options.kind !== 'pending') {
      dispatchChartPositionAction({ action, ticket, symbol });
    }
  };
  const plainTextColor = options.plainLabel ? plainActionColor : undefined;
  if (onShare && options.kind !== 'pending') {
    buttonGroup.appendChild(createControlButton('share', 'Copy trade share link', options.plainLabel ? webShareSvg : shareSvg, isLightSurface ? '#5f6b7a' : TRADE_CONTROL_SHARE_COLOR, isLightSurface ? '#64748b' : TRADE_CONTROL_SHARE_HOVER_COLOR, onShare, plainTextColor));
  }
  const reverseBtn = createControlButton('reverse', 'Reverse position (open the opposite side)', options.plainLabel ? webReverseSvg : reverseSvg, TRADE_CONTROL_ACTION_COLOR, actionHoverColor, () => emitAction('reverse'), plainTextColor);
  const doubleBtn = createControlButton('double', 'Double position (open the same trade again)', options.plainLabel ? webDoubleSvg : doubleSvg, TRADE_CONTROL_ACTION_COLOR, actionHoverColor, () => emitAction('double'), plainTextColor);
  if (options.kind === 'pending') {
    reverseBtn.style.display = 'none';
    doubleBtn.style.display = 'none';
  }
  buttonGroup.appendChild(reverseBtn);
  buttonGroup.appendChild(doubleBtn);
  buttonGroup.appendChild(createControlButton('close', options.kind === 'pending' ? 'Cancel pending order' : 'Close position', options.plainLabel ? webCloseSvg : closeSvg, TRADE_CONTROL_ACTION_COLOR, actionHoverColor, () => emitAction('close'), plainTextColor));

  if (options.plainLabel) {
    for (const button of buttonGroup.querySelectorAll('button')) {
      const isClose = button.classList.contains('rtx-trade-control-btn--close');
      const restingBackground = 'transparent';
      const restingColor = isLightSurface || isClose ? plainActionColor : DARK_CHART_TRADE_COLORS.actionIcon;
      button.style.width = '16px';
      button.style.height = '16px';
      button.style.color = restingColor;
      button.style.border = '0';
      button.style.borderRadius = '0';
      button.style.backgroundColor = restingBackground;
      button.querySelector('svg')?.setAttribute('stroke-width', '1.6');
      button.addEventListener('mouseenter', () => {
        button.style.backgroundColor = isLightSurface
          ? (isClose ? '#fff0f1' : LIGHT_CHART_TRADE_COLORS.actionHover)
          : isClose ? '#3b2529' : DARK_CHART_TRADE_COLORS.actionHover;
        if (isClose) button.style.color = isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss;
      });
      button.addEventListener('mouseleave', () => {
        button.style.backgroundColor = restingBackground;
        button.style.color = restingColor;
      });
    }
    const reverseButton = buttonGroup.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--reverse')!;
    const doubleButton = buttonGroup.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--double')!;
    const closeButton = buttonGroup.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--close')!;
    buttonGroup.insertBefore(doubleButton, reverseButton);
    const secondaryGroup = document.createElement('span');
    secondaryGroup.className = 'rtx-trade-secondary';
    secondaryGroup.style.cssText = `display:inline-flex;align-items:center;gap:1px;height:18px;padding:0 1px 0 2px;box-sizing:border-box;border:1px solid transparent;background-color:${plainBackground};overflow:hidden;flex:0 0 auto;`;
    for (const button of Array.from(buttonGroup.querySelectorAll<HTMLButtonElement>('button'))) {
      if (button === closeButton) continue;
      secondaryGroup.appendChild(button);
    }
    buttonGroup.prepend(secondaryGroup);
    const brackets = document.createElement('span');
    brackets.className = 'rtx-trade-brackets';
    brackets.style.cssText = `display:inline-flex;align-items:center;gap:1px;height:18px;box-sizing:border-box;border:1px solid transparent;background-color:${plainBackground};padding:0 1px;flex:0 0 auto;`;
    buttonGroup.appendChild(brackets);
    closeButton.style.borderLeft = `1px solid ${isLightSurface ? LIGHT_CHART_TRADE_COLORS.divider : DARK_CHART_TRADE_COLORS.divider}`;
    chipGroup.appendChild(closeButton);
    root.appendChild(buttonGroup);
    root.appendChild(chipGroup);
  } else {
    root.appendChild(chipGroup);
    root.appendChild(buttonGroup);
  }
  const actionTitles = {
    share: () => `${tr('Copy')} · ${tr('Trade')} URL`,
    reverse: () => `${tr('Close position')} · ${tr('New Order')}: ${tr(side === 'BUY' ? 'SELL' : 'BUY')} ${tr('{{value0}} lots', { value0: formatVolumeLots(volume) })}`,
    double: () => `${tr('New Order')}: ${tr(side)} ${tr('{{value0}} lots', { value0: formatVolumeLots(volume) })}`,
    close: () => tr('Close position'),
  };
  const compactActionHints = {
    share: () => tr('Copy trade URL'),
    reverse: () => tr('Reverse position'),
    double: () => tr('Double position'),
    close: () => tr(options.kind === 'pending' ? 'Cancel order' : 'Close position'),
  };
  const useCustomEntryTooltip = Boolean(options.plainLabel && options.hoverDetails);
  for (const [action, getTitle] of Object.entries(actionTitles)) {
    const button = root.querySelector<HTMLButtonElement>(`.rtx-trade-control-btn--${action}`);
    const getCompactHint = compactActionHints[action as keyof typeof compactActionHints];
    if (button) bindChartUiTranslation(button, () => {
      const labelText = getTitle();
      if (useCustomEntryTooltip) {
        button.removeAttribute('title');
      } else {
        button.title = labelText;
      }
      button.setAttribute('aria-label', labelText);
      button.dataset.hoverHint = useCustomEntryTooltip && getCompactHint ? getCompactHint() : labelText;
    });
  }

  if (options.plainLabel && options.hoverDetails) {
    const { ticketLabel } = options.hoverDetails;
    const normalizedTicket = String(ticketLabel || ticket).replace(/^#/, '');
    const tooltipBg = isLightSurface ? '#ffffff' : '#111622';
    const tooltipFooterBg = isLightSurface ? '#f8fafc' : '#161c2a';
    const tooltipBorder = isLightSurface ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.24)';
    const tooltipDivider = isLightSurface ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.14)';
    const tooltipPrimaryColor = isLightSurface ? '#0f172a' : '#f8fafc';
    const tooltipSecondaryColor = isLightSurface ? '#475569' : '#94a3b8';
    const tooltipShadow = isLightSurface
      ? '0 12px 28px -4px rgba(15, 23, 42, 0.15), 0 4px 10px -2px rgba(15, 23, 42, 0.08)'
      : '0 12px 28px -4px rgba(0, 0, 0, 0.72), 0 4px 10px -2px rgba(0, 0, 0, 0.45)';
    const sideBadgeBg = side === 'BUY'
      ? (isLightSurface ? '#eff6ff' : 'rgba(41, 98, 255, 0.18)')
      : (isLightSurface ? '#fef2f2' : 'rgba(239, 68, 68, 0.18)');
    const sideBadgeBorder = side === 'BUY'
      ? (isLightSurface ? 'rgba(21, 62, 170, 0.28)' : 'rgba(114, 176, 255, 0.35)')
      : (isLightSurface ? 'rgba(152, 27, 36, 0.28)' : 'rgba(255, 133, 137, 0.35)');
    const ticketChipBg = isLightSurface ? '#f1f5f9' : 'rgba(148, 163, 184, 0.12)';

    const tooltip = document.createElement('span');
    tooltip.className = 'rtx-trade-level-tooltip';
    tooltip.id = `rtx-level-tooltip-${++tradeLevelTooltipId}`;
    tooltip.setAttribute('role', 'tooltip');
    Object.assign(tooltip.style, {
      position: 'absolute', bottom: 'calc(100% + 9px)', left: '0', display: 'none',
      width: 'max-content', maxWidth: '320px', padding: '0', borderRadius: '6px',
      backgroundColor: tooltipBg, color: tooltipPrimaryColor,
      border: `1px solid ${tooltipBorder}`, borderTop: `2px solid ${plainSideColor}`,
      fontFamily: 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)',
      fontSize: '11.5px', fontWeight: '500', lineHeight: '16px', fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'normal', pointerEvents: 'none', textAlign: 'left', boxShadow: tooltipShadow,
      zIndex: '120',
    });

    const summary = document.createElement('span');
    summary.style.cssText = 'display:block;';
    const headerRow = document.createElement('span');
    headerRow.style.cssText = 'display:flex;align-items:center;gap:6px;padding:6px 10px 5px;';
    const sidePill = document.createElement('span');
    sidePill.style.cssText = `display:inline-flex;align-items:center;padding:1px 6px;border-radius:3px;font-size:10.5px;font-weight:700;line-height:14px;letter-spacing:0.03em;color:${plainSideColor};background:${sideBadgeBg};border:1px solid ${sideBadgeBorder};`;
    const spaceAfterSide = document.createTextNode(' ');
    const lotsSpan = document.createElement('span');
    lotsSpan.style.cssText = `font-size:11.5px;font-weight:600;color:${tooltipPrimaryColor};`;
    const sep1 = document.createElement('span');
    sep1.textContent = ' ';
    sep1.style.cssText = 'opacity:0;width:0;overflow:hidden;display:inline-block;';
    const ticketPill = document.createElement('span');
    ticketPill.style.cssText = `margin-left:auto;padding:1px 5px;border-radius:3px;font-size:10.5px;font-weight:600;line-height:14px;color:${tooltipSecondaryColor};background:${ticketChipBg};font-family:Consolas,'Courier New',monospace;`;
    headerRow.append(sidePill, spaceAfterSide, lotsSpan, sep1, ticketPill);
    summary.append(headerRow);

    const hint = document.createElement('span');
    hint.style.cssText = `display:flex;align-items:center;gap:6px;padding:5px 10px;font-size:11px;font-weight:500;color:${tooltipSecondaryColor};background:${tooltipFooterBg};border-top:1px solid ${tooltipDivider};border-bottom-left-radius:5px;border-bottom-right-radius:5px;`;
    const hintIcon = document.createElement('span');
    hintIcon.setAttribute('aria-hidden', 'true');
    hintIcon.style.cssText = `display:inline-flex;align-items:center;color:${plainSideColor};flex-shrink:0;`;
    hintIcon.innerHTML = '<svg width="11" height="11" viewBox="0 0 12 12" fill="none"><path d="M6 1.5V10.5M6 1.5L3.5 4M6 1.5L8.5 4M6 10.5L3.5 8M6 10.5L8.5 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const hintText = document.createElement('span');
    hint.append(hintIcon, hintText);

    const arrow = document.createElement('span');
    arrow.style.cssText = `position:absolute;top:100%;left:18px;border:5px solid transparent;border-top-color:${tooltipFooterBg};`;
    tooltip.append(summary, hint, arrow);
    root.appendChild(tooltip);
    root.style.overflow = 'visible';
    root.removeAttribute('title');
    root.setAttribute('aria-describedby', tooltip.id);

    const defaultHintText = () => tr(isPending ? 'Modify Position' : 'Add stop loss and take profit');
    let activeCustomHint: string | null = null;
    let isCompactTooltip = false;
    let activeAccentColor: string = plainSideColor;
    let activeAnchorEl: HTMLElement | null = null;
    bindChartUiTranslation(tooltip, () => {
      sidePill.textContent = tr(options.orderTypeLabel || side);
      lotsSpan.textContent = tr('{{value0}} lots', { value0: formatVolumeLots(volume) });
      ticketPill.textContent = `#${normalizedTicket}`;
      hintText.textContent = activeCustomHint ?? defaultHintText();
    });

    const compactTooltipBg = isLightSurface ? '#ffffff' : '#303030';
    const applyTooltipMode = (compact: boolean, accentColor: string) => {
      isCompactTooltip = compact;
      activeAccentColor = accentColor;
      summary.style.display = compact ? 'none' : 'block';
      tooltip.style.minWidth = compact ? '0' : '224px';
      tooltip.style.backgroundColor = compact ? compactTooltipBg : tooltipBg;
      tooltip.style.border = compact
        ? (isLightSurface ? `1px solid ${tooltipBorder}` : '0')
        : `1px solid ${tooltipBorder}`;
      tooltip.style.borderTop = compact
        ? (isLightSurface ? `1px solid ${tooltipBorder}` : '0')
        : `2px solid ${accentColor}`;
      tooltip.style.borderRadius = compact ? '4px' : '6px';
      tooltip.style.boxShadow = compact
        ? (isLightSurface ? '0 2px 8px rgba(15, 23, 42, 0.14)' : '0 2px 6px rgba(0, 0, 0, 0.45)')
        : tooltipShadow;
      hint.style.borderTop = compact ? '0' : `1px solid ${tooltipDivider}`;
      hint.style.borderTopLeftRadius = compact ? '4px' : '0';
      hint.style.borderTopRightRadius = compact ? '4px' : '0';
      hint.style.borderBottomLeftRadius = compact ? '4px' : '5px';
      hint.style.borderBottomRightRadius = compact ? '4px' : '5px';
      hint.style.background = compact ? compactTooltipBg : tooltipFooterBg;
      hint.style.color = compact ? (isLightSurface ? '#0f172a' : '#f0f3fa') : tooltipSecondaryColor;
      hint.style.fontWeight = compact ? '400' : '500';
      hint.style.fontSize = compact ? '12px' : '11px';
      hint.style.lineHeight = compact ? '16px' : '15px';
      hint.style.padding = compact ? '4px 8px' : '5px 10px';
      hintIcon.style.display = compact ? 'none' : 'inline-flex';
      hintIcon.style.color = accentColor;
    };

    let hoverSuppressed = false;
    let isHovered = false;
    const hideTooltip = () => {
      activeCustomHint = null;
      activeAnchorEl = null;
      applyTooltipMode(false, plainSideColor);
      hintText.textContent = defaultHintText();
      tooltip.style.display = 'none';
      root.style.zIndex = '22';
      options.onHoverChange?.(false);
    };
    const clearHoverSuppressionAndHide = () => {
      isHovered = false;
      hoverSuppressed = false;
      hideTooltip();
    };
    const dismissTooltip = () => {
      hoverSuppressed = true;
      hideTooltip();
      if (document.activeElement === root) root.blur();
    };
    const positionTooltip = (event?: Event) => {
      const bottomArrowColor = isCompactTooltip ? compactTooltipBg : tooltipFooterBg;
      tooltip.style.left = '0';
      tooltip.style.bottom = isCompactTooltip ? 'calc(100% + 5px)' : 'calc(100% + 9px)';
      tooltip.style.top = 'auto';
      arrow.style.left = '18px';
      arrow.style.top = '100%';
      arrow.style.bottom = 'auto';
      arrow.style.borderColor = 'transparent';
      arrow.style.borderTopColor = bottomArrowColor;

      const bounds = root.parentElement?.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const rect = tooltip.getBoundingClientRect();
      const anchorRect = activeAnchorEl?.getBoundingClientRect();
      const targetCenterX = anchorRect && anchorRect.width > 0
        ? anchorRect.left + anchorRect.width / 2
        : (event instanceof MouseEvent && Number.isFinite(event.clientX) && event.clientX > 0 ? event.clientX : null);
      if (targetCenterX !== null && bounds && rect.width > 0) {
        const desiredLeftInHost = Math.min(
          Math.max(8, targetCenterX - bounds.left - rect.width / 2),
          Math.max(8, bounds.width - rect.width - 8),
        );
        const relativeLeft = desiredLeftInHost - (rootRect.left - bounds.left);
        tooltip.style.left = `${Math.round(relativeLeft)}px`;
        const arrowLeft = Math.min(
          Math.max(6, targetCenterX - (rootRect.left + relativeLeft) - 5),
          Math.max(6, rect.width - 12),
        );
        arrow.style.left = `${Math.round(arrowLeft)}px`;
      } else if (bounds && rect.right > bounds.right - 8) {
        tooltip.style.left = `${Math.min(0, bounds.right - 8 - rect.right)}px`;
      }
      const nearTopHud = bounds && rootRect.height > 0 && (rootRect.top - bounds.top) < 88;
      if ((bounds && rect.top < bounds.top + 4) || nearTopHud) {
        tooltip.style.bottom = 'auto';
        tooltip.style.top = 'calc(100% + 9px)';
        arrow.style.top = 'auto';
        arrow.style.bottom = '100%';
        arrow.style.borderTopColor = 'transparent';
        arrow.style.borderBottomColor = isCompactTooltip ? compactTooltipBg : activeAccentColor;
      }
    };
    const showTooltip = (
      event?: Event,
      customHint?: string,
      mode?: { compact?: boolean; accentColor?: string; anchorEl?: HTMLElement | null },
    ) => {
      if (event && event.type !== 'focusin') {
        isHovered = true;
        if (hoverSuppressed) return;
        if (event instanceof MouseEvent && event.buttons !== 0) return;
      }
      activeCustomHint = customHint ?? null;
      activeAnchorEl = mode?.anchorEl ?? null;
      applyTooltipMode(Boolean(mode?.compact), mode?.accentColor ?? plainSideColor);
      hintText.textContent = activeCustomHint ?? defaultHintText();
      tooltip.style.display = 'block';
      root.style.zIndex = '100';
      options.onHoverChange?.(true);
      positionTooltip(event);
    };

    const getVolumeHint = () => `${tr(options.orderTypeLabel || side)} ${tr('{{value0}} lots', { value0: formatVolumeLots(volume) })} #${normalizedTicket}`;
    const getMoneyHint = () => {
      if (isPending) return tr('Modify order');
      const moneyVal = (money.valueEl.textContent || '0.00').trim();
      return `${tr('Profit / Loss')}: ${moneyVal} ${currencyLabel}`;
    };
    const showVolumeTooltip = (e: Event) => showTooltip(e, getVolumeHint(), {
      compact: true,
      accentColor: plainSideColor,
      anchorEl: volumeChip,
    });
    volumeChip.addEventListener('mouseenter', showVolumeTooltip);
    volumeChip.addEventListener('mousemove', showVolumeTooltip);
    volumeChip.addEventListener('mouseleave', clearHoverSuppressionAndHide);

    const showMoneyTooltip = (e: Event) => showTooltip(e, getMoneyHint(), {
      compact: true,
      accentColor: plainSideColor,
      anchorEl: money.chip,
    });
    money.chip.addEventListener('mouseenter', showMoneyTooltip);
    money.chip.addEventListener('mousemove', showMoneyTooltip);
    money.chip.addEventListener('mouseleave', clearHoverSuppressionAndHide);

    for (const btn of Array.from(root.querySelectorAll<HTMLElement>('.rtx-trade-control-btn'))) {
      const showBtnTooltip = (e: Event) => showTooltip(
        e,
        btn.dataset.hoverHint || btn.getAttribute('aria-label') || undefined,
        { compact: true, accentColor: plainSideColor, anchorEl: btn },
      );
      btn.addEventListener('mouseenter', showBtnTooltip);
      btn.addEventListener('mousemove', showBtnTooltip);
      btn.addEventListener('mouseleave', clearHoverSuppressionAndHide);
    }
    const handleDockChipHover = (e: Event) => {
      const dockChip = (e.target as Element | null)?.closest?.('.rtx-trade-dock-chip') as HTMLElement | null;
      if (!dockChip) return;
      dockChip.removeAttribute('title');
      const isSl = dockChip.dataset.role === 'SL';
      const roleAccent = isSl
        ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.sl : DARK_CHART_TRADE_COLORS.sl)
        : (isLightSurface ? LIGHT_CHART_TRADE_COLORS.tp : DARK_CHART_TRADE_COLORS.tp);
      showTooltip(e, isSl ? tr('Drag to add stop loss') : tr('Drag to add profit'), {
        compact: true,
        accentColor: roleAccent,
        anchorEl: dockChip,
      });
    };
    root.addEventListener('mouseover', handleDockChipHover);
    root.addEventListener('mousemove', handleDockChipHover);
    root.addEventListener('mouseout', (e) => {
      const dockChip = (e.target as Element | null)?.closest?.('.rtx-trade-dock-chip') as HTMLElement | null;
      if (dockChip && !dockChip.contains((e as MouseEvent).relatedTarget as Node | null)) {
        clearHoverSuppressionAndHide();
      }
    });
    root.addEventListener('mouseleave', clearHoverSuppressionAndHide);
    root.addEventListener('focusin', (event) => {
      if (event.target === root) showTooltip(event, getVolumeHint(), { compact: true, accentColor: plainSideColor, anchorEl: volumeChip });
    });
    root.addEventListener('focusout', clearHoverSuppressionAndHide);
    root.addEventListener('pointerdown', dismissTooltip);
    root.addEventListener('mousedown', dismissTooltip);
    root.addEventListener('click', dismissTooltip);
    root.addEventListener('keydown', event => { if (event.key === 'Escape') dismissTooltip(); });
    tradeLevelHoverBindings.set(root, {
      show: (event) => showTooltip(event, getVolumeHint(), { compact: true, accentColor: plainSideColor, anchorEl: volumeChip }),
      hide: clearHoverSuppressionAndHide,
      dismiss: dismissTooltip,
      isHovered: () => isHovered,
    });
  }

  let lastPipsText = '';
  let lastMoneyText = '';
  const updateMetricColor = (chip: HTMLElement, value: number | null, decimals: number) => {
    if (!options.plainLabel) return;
    const displayedValue = value != null && Number.isFinite(value) ? Number(value.toFixed(decimals)) : 0;
    chip.style.color = displayedValue > 0
      ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
      : displayedValue < 0
        ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
        : plainNeutralColor;
  };
  const setLiveMetrics = (livePips: number | null, liveMoney: number | null) => {
    const pipsText = formatPipsLabel(livePips);
    if (pipsText !== lastPipsText) {
      lastPipsText = pipsText;
      pips.valueEl.textContent = pipsText;
      updateMetricColor(pips.chip, livePips, 1);
    }
    const positiveMoney = liveMoney != null && Number.isFinite(liveMoney) && Number(liveMoney.toFixed(2)) > 0;
    const moneyText = `${options.plainLabel && positiveMoney ? '+' : ''}${formatMoneyLabel(liveMoney)}`;
    if (moneyText !== lastMoneyText) {
      lastMoneyText = moneyText;
      money.valueEl.textContent = moneyText;
      updateMetricColor(money.chip, liveMoney, 2);
    }
  };

  return { root, setLiveMetrics };
};

export interface TradeLevelControlBarOptions {
  tradeKey: string;
  role: ChartTradeLevelRole;
  side: ChartTradeSide;
  label: string;
  pips: number | null;
  money: number | null;
  isLightSurface: boolean;
  leftInset: number;
  currencyLabel?: string;
  title?: string;
  onRemove: () => void;
  hoverDetails?: { entryPrice: number; levelPrice: number; digits: number; tickSize: number };
  chartBackground?: string;
  onHoverChange?: (active: boolean) => void;
}

/**
 * `[SL][Pips: x][USD: y][✕]` bar anchored on an existing SL/TP line. The
 * chips are the drag handle for repositioning; ✕ removes the level.
 */
export const createTradeLevelControlBar = (options: TradeLevelControlBarOptions): HTMLDivElement => {
  const {
    tradeKey, role, side, label, pips, money, isLightSurface, leftInset,
    currencyLabel = 'USD', title, onRemove,
  } = options;
  const sideColor = (isLightSurface ? TRADE_CONTROL_LIGHT_SIDE_COLORS : TRADE_CONTROL_SIDE_COLORS)[side];
  const surface = getTradeControlSurface(isLightSurface);

  const root = document.createElement('div');
  root.className = `rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--level rtx-trade-controls--${role.toLowerCase()}`;
  root.dataset.tradeKey = tradeKey;
  root.dataset.role = role;
  root.dataset.leftInset = String(leftInset);
  root.dataset.display = 'inline-flex';
  if (title) root.title = title;
  root.style.cssText = `position:absolute;left:${leftInset}px;display:none;align-items:center;z-index:21;pointer-events:auto;cursor:default;transform:translateY(-50%);width:max-content;box-sizing:border-box;overflow:hidden;user-select:none;touch-action:none;filter:drop-shadow(0 1px 3px rgba(0,0,0,${isLightSurface ? '0.18' : '0.4'}));`;

  const roleChip = document.createElement('span');
  roleChip.className = 'rtx-trade-chip rtx-trade-chip--role';
  roleChip.style.cssText = `display:inline-flex;align-items:center;padding:2px 6px;background-color:${surface.chipBackground};border:1px solid ${sideColor};color:${surface.chipText};${CHIP_FONT}white-space:nowrap;box-sizing:border-box;flex:0 0 auto;`;
  const roleText = document.createElement('span');
  roleText.className = 'rtx-trade-level-drag-label';
  roleText.style.cursor = 'grab';
  bindChartUiTranslation(roleText, () => { roleText.textContent = tr(label); });
  roleChip.appendChild(roleText);

  const pipsChip = createMetricChip('pips', 'Pips:', formatPipsLabel(pips), surface, sideColor);
  const moneyChip = createMetricChip('money', `${currencyLabel}:`, formatMoneyLabel(money), surface, sideColor);

  const removeTitle = role === 'SL' ? 'Remove Stop Loss' : 'Remove Take Profit';
  const levelAccent = role === 'TP'
    ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.tp : DARK_CHART_TRADE_COLORS.tp)
    : (isLightSurface ? LIGHT_CHART_TRADE_COLORS.sl : DARK_CHART_TRADE_COLORS.sl);
  const removeButton = createControlButton('remove', removeTitle, closeSvg, sideColor, sideColor, onRemove, options.hoverDetails ? levelAccent : undefined);
  bindChartUiTranslation(removeButton, () => {
    removeButton.title = tr('Delete {{value0}}', { value0: tr(role === 'SL' ? 'Stop loss' : 'Take profit') });
    removeButton.setAttribute('aria-label', removeButton.title);
  });
  removeButton.style.width = '24px';
  removeButton.style.height = '24px';
  removeButton.style.marginLeft = '4px';

  root.appendChild(roleChip);
  if (!options.hoverDetails) root.appendChild(pipsChip.chip);
  root.appendChild(moneyChip.chip);
  root.appendChild(removeButton);
  if (options.hoverDetails) {
    root.dataset.align = 'right';
    root.style.setProperty('--rtx-type-size', 'max(12px, calc(var(--rtx-ui-font-size, 14px) - 2px))');
    root.style.setProperty('--rtx-type-weight', '500');
    root.style.filter = 'none';
    root.style.minHeight = '18px';
    root.style.backgroundColor = isLightSurface
      ? (options.chartBackground ?? '#fafbfc')
      : DARK_CHART_TRADE_COLORS.surface;
    root.style.border = `1px dotted ${levelAccent}`;
    root.style.borderRadius = '3px';
    root.style.boxShadow = isLightSurface
      ? '0 1px 4px rgba(15, 23, 42, 0.14)'
      : '0 2px 8px rgba(0, 0, 0, 0.58)';
    removeButton.style.width = '16px';
    removeButton.style.height = '16px';
    removeButton.style.marginLeft = '2px';
    for (const chip of [roleChip, pipsChip.chip, moneyChip.chip]) {
      chip.style.backgroundColor = 'transparent';
      chip.style.border = '0';
      chip.style.color = levelAccent;
      chip.style.fontFamily = 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)';
      chip.style.fontWeight = '500';
      chip.style.fontSize = '12px';
      chip.style.setProperty('--rtx-type-size', '12px');
      chip.style.setProperty('--rtx-type-weight', '500');
      chip.style.padding = '0 5px';
      chip.style.lineHeight = '16px';
      chip.style.height = '16px';
      const label = chip.firstElementChild as HTMLElement;
      label.style.fontWeight = '500';
      label.style.setProperty('--rtx-type-weight', '500');
      label.style.opacity = '1';
    }
    roleChip.style.fontWeight = '600';
    roleChip.style.setProperty('--rtx-type-weight', '600');
    roleText.style.fontWeight = '600';
    roleText.style.setProperty('--rtx-type-weight', '600');
    moneyChip.valueEl.style.fontWeight = '600';
    moneyChip.valueEl.style.setProperty('--rtx-type-weight', '600');
    const handle = document.createElement('span');
    handle.className = 'rtx-trade-level-hover-handle';
    handle.style.cssText = 'position:absolute;right:-12px;top:50%;width:6px;height:6px;transform:translateY(-50%);border:1px solid #5b9bff;border-radius:50%;background:#91baff;box-shadow:0 0 0 3px rgba(91,155,255,0.16);pointer-events:none;display:none;';
    root.appendChild(handle);
    root.style.overflow = 'visible';
    root.tabIndex = 0;
    root.removeAttribute('title');
    let hoverSuppressed = false;
    let isHovered = false;
    const hideHoverFeedback = () => {
      handle.style.display = 'none';
      root.style.borderStyle = 'dotted';
      root.style.zIndex = '21';
      options.onHoverChange?.(false);
    };
    const clearHoverSuppressionAndHide = () => {
      isHovered = false;
      hoverSuppressed = false;
      hideHoverFeedback();
    };
    const dismissHoverFeedback = () => {
      hoverSuppressed = true;
      hideHoverFeedback();
      if (document.activeElement === root) root.blur();
    };
    const showHoverFeedback = (event?: Event) => {
      if (event && event.type !== 'focusin') {
        isHovered = true;
        if (hoverSuppressed) return;
        if (event instanceof MouseEvent && event.buttons !== 0) return;
      }
      handle.style.display = 'block';
      root.style.borderStyle = 'solid';
      root.style.zIndex = '100';
      options.onHoverChange?.(true);
    };
    root.addEventListener('mouseenter', showHoverFeedback);
    root.addEventListener('mouseleave', clearHoverSuppressionAndHide);
    root.addEventListener('focusin', showHoverFeedback);
    root.addEventListener('focusout', clearHoverSuppressionAndHide);
    root.addEventListener('pointerdown', dismissHoverFeedback);
    root.addEventListener('mousedown', dismissHoverFeedback);
    root.addEventListener('click', dismissHoverFeedback);
    root.addEventListener('keydown', event => { if (event.key === 'Escape') dismissHoverFeedback(); });
    tradeLevelHoverBindings.set(root, {
      show: showHoverFeedback,
      hide: clearHoverSuppressionAndHide,
      dismiss: dismissHoverFeedback,
      isHovered: () => isHovered,
    });
  }
  return root;
};

export interface DockedLevelChipOptions {
  tradeKey: string;
  role: ChartTradeLevelRole;
  label: string;
  isLightSurface: boolean;
  leftInset: number;
  title?: string;
}

/**
 * Small `[SL]` / `[TP]` handle docked above/below the entry bar while the
 * position has no such level yet. Dragging it creates the level (existing
 * overlay drag logic picks it up via the badge class + role dataset).
 */
export const createDockedLevelChip = (options: DockedLevelChipOptions): HTMLDivElement => {
  const { tradeKey, role, label, isLightSurface, leftInset, title } = options;
  const surface = getTradeControlSurface(isLightSurface);

  const root = document.createElement('div');
  root.className = `rtx-trade-level-badge rtx-trade-controls rtx-trade-dock-chip rtx-trade-dock-chip--${role.toLowerCase()}`;
  root.dataset.tradeKey = tradeKey;
  root.dataset.role = role;
  root.dataset.leftInset = String(leftInset);
  root.dataset.display = 'inline-flex';
  bindChartUiTranslation(root, () => {
    root.title = title ?? `${tr('Add')} · ${tr(role === 'SL' ? 'Stop loss' : 'Take profit')}`;
  });
  root.style.cssText = `position:absolute;left:${leftInset}px;display:none;align-items:center;padding:1px 7px;background-color:${surface.dockBackground};border:1px solid ${surface.dockBorder};color:${surface.dockText};${CHIP_FONT}white-space:nowrap;z-index:21;pointer-events:auto;cursor:default;transform:translateY(-50%);width:max-content;box-sizing:border-box;user-select:none;touch-action:none;`;
  if (isLightSurface) {
    root.addEventListener('mouseenter', () => { root.style.borderColor = '#64748b'; });
    root.addEventListener('mouseleave', () => { root.style.borderColor = surface.dockBorder; });
  }

  const text = document.createElement('span');
  text.className = 'rtx-trade-level-drag-label';
  text.style.cursor = 'grab';
  bindChartUiTranslation(text, () => { text.textContent = label.replace(role, tr(role)); });
  root.appendChild(text);
  return root;
};

// ---------------------------------------------------------------------------
// Price-scale cluster control bars (collapsed overlapping trades)
// ---------------------------------------------------------------------------

const MAX_CLUSTER_POPOVER_ROWS = 50;

export interface ClusterEntryTradeItemSummary {
  tradeKey: string;
  ticket: number;
  symbol: string;
  side: ChartTradeSide;
  kind?: 'position' | 'pending';
  orderTypeLabel?: string;
  volume: number;
  entryPrice: number;
  entryPriceLabel: string;
  getLiveProfit?: () => number | null;
  onClose?: () => void;
  onModify?: () => void;
}

export interface ClusterEntryTradeSummaryStats {
  count: number;
  buyVolume: number;
  sellVolume: number;
  buyCount: number;
  sellCount: number;
  hasPositions: boolean;
  hasPending: boolean;
  singleOrderTypeLabel?: string;
  anchorSide: ChartTradeSide;
  anchorVolume: number;
}

export interface ClusterEntryTradeControlBarOptions {
  clusterKey: string;
  anchorTradeKey: string;
  anchorTicket: number;
  symbol: string;
  trades: readonly ClusterEntryTradeItemSummary[];
  /** Optional lazy popover trade list builder (avoids O(N) closure allocation for large clusters). */
  getTrades?: () => readonly ClusterEntryTradeItemSummary[];
  /** Optional precomputed totals (avoids rescanning huge arrays). */
  summaryStats?: ClusterEntryTradeSummaryStats;
  minPriceLabel: string;
  maxPriceLabel: string;
  isLightSurface: boolean;
  leftInset: number;
  chartBackground?: string;
  currencyLabel?: string;
  onHoverChange?: (active: boolean) => void;
  onAction?: (action: ChartPositionActionType) => void;
  onShare?: () => void;
}

export interface ClusterEntryTradeControlBarUpdate {
  anchorTradeKey: string;
  anchorTicket: number;
  minPriceLabel: string;
  maxPriceLabel: string;
  summaryStats: ClusterEntryTradeSummaryStats;
  trades?: readonly ClusterEntryTradeItemSummary[];
  getTrades?: () => readonly ClusterEntryTradeItemSummary[];
  onAction?: (action: ChartPositionActionType) => void;
  onShare?: () => void;
}

export interface ClusterEntryTradeControlBarHandles {
  root: HTMLDivElement;
  setLiveProfit: (money: number | null) => void;
  updateCluster: (next: ClusterEntryTradeControlBarUpdate) => boolean;
}

/**
 * Grouped entry bar rendered when multiple trades sit within the price scale's
 * minimum vertical spacing threshold (e.g. `BUY 0.10 (x10) -7.42`). Preserves
 * all existing webterminal controls (Share, Double, Reverse, TP/SL dock chips,
 * Close) while showing the combined lot size, `(xN)` count, and live P/L.
 * Zooming in on the right price scale splits clusters back into smaller groups
 * and individual trade bars; clicking the primary summary opens an inspect list.
 */
export const createClusterEntryTradeControlBar = (
  options: ClusterEntryTradeControlBarOptions,
): ClusterEntryTradeControlBarHandles => {
  const {
    clusterKey,
    symbol,
    isLightSurface,
    leftInset,
    currencyLabel = 'USD',
    onHoverChange,
  } = options;

  let currentAnchorTradeKey = options.anchorTradeKey;
  let currentAnchorTicket = options.anchorTicket;
  let currentTrades = options.trades;
  let currentGetTrades = options.getTrades;
  let currentMinPriceLabel = options.minPriceLabel;
  let currentMaxPriceLabel = options.maxPriceLabel;
  let currentOnAction = options.onAction;
  let currentOnShare = options.onShare;

  const computeStatsFromTrades = (list: readonly ClusterEntryTradeItemSummary[]): ClusterEntryTradeSummaryStats => {
    const c = list.length;
    const first = list[0];
    let bv = 0;
    let sv = 0;
    let bc = 0;
    let sc = 0;
    let hp = false;
    let hpend = false;
    for (let i = 0; i < c; i++) {
      const t = list[i];
      const vol = Number.isFinite(t.volume) ? t.volume : 0;
      if (t.side === 'SELL') {
        sv += vol;
        sc += 1;
      } else {
        bv += vol;
        bc += 1;
      }
      if (t.kind === 'pending') hpend = true;
      else hp = true;
    }
    const ap = hpend && !hp;
    const singleType = ap && first?.orderTypeLabel && list.every(t => t.orderTypeLabel === first.orderTypeLabel)
      ? first.orderTypeLabel
      : undefined;
    return {
      count: c,
      buyVolume: bv,
      sellVolume: sv,
      buyCount: bc,
      sellCount: sc,
      hasPositions: hp,
      hasPending: hpend,
      singleOrderTypeLabel: singleType,
      anchorSide: first?.side === 'SELL' ? 'SELL' : 'BUY',
      anchorVolume: first?.volume ?? (bv + sv),
    };
  };

  let stats: ClusterEntryTradeSummaryStats = options.summaryStats ?? computeStatsFromTrades(currentTrades);
  const initialIsMixedSides = stats.buyCount > 0 && stats.sellCount > 0;
  const initialAllPending = stats.hasPending && !stats.hasPositions;
  const initialHasPositions = stats.hasPositions;
  const initialAnchorSide = stats.anchorSide;
  const getTotalVolume = () => stats.buyVolume + stats.sellVolume;

  const buyColor = isLightSurface ? LIGHT_CHART_TRADE_COLORS.buy : DARK_CHART_TRADE_COLORS.buy;
  const sellColor = isLightSurface ? LIGHT_CHART_TRADE_COLORS.sell : DARK_CHART_TRADE_COLORS.sell;
  const neutralAccentColor = isLightSurface ? '#475569' : '#b9bcc6';
  const accentColor = initialIsMixedSides
    ? neutralAccentColor
    : (initialAnchorSide === 'SELL' ? sellColor : buyColor);
  const plainNeutralColor = isLightSurface ? '#111827' : DARK_CHART_TRADE_COLORS.text;
  const plainBackground = isLightSurface
    ? LIGHT_CHART_TRADE_COLORS.surface
    : DARK_CHART_TRADE_COLORS.surface;
  const plainBorderColor = isLightSurface ? LIGHT_CHART_TRADE_COLORS.border : DARK_CHART_TRADE_COLORS.border;
  const plainActionColor = isLightSurface ? LIGHT_CHART_TRADE_COLORS.action : DARK_CHART_TRADE_COLORS.action;
  const actionHoverColor = isLightSurface ? LIGHT_CHART_TRADE_COLORS.buy : TRADE_CONTROL_ACTION_HOVER_COLOR;

  const root = document.createElement('div');
  root.className = 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--entry rtx-trade-controls--plain rtx-trade-controls--cluster';
  root.dataset.clusterKey = clusterKey;
  root.dataset.clusterCount = String(stats.count);
  if (currentAnchorTradeKey) root.dataset.anchorTradeKey = currentAnchorTradeKey;
  root.dataset.role = 'ENTRY';
  root.dataset.align = 'left';
  root.dataset.leftInset = String(leftInset);
  root.dataset.display = 'inline-flex';
  root.tabIndex = 0;
  root.style.cssText = `position:absolute;left:${leftInset}px;display:none;align-items:center;flex-wrap:wrap;gap:0;z-index:22;pointer-events:auto;cursor:default;transform:translateY(-50%);width:max-content;min-height:18px;height:auto;box-sizing:border-box;overflow:visible;user-select:none;touch-action:none;background-color:${plainBackground};border-radius:3px;box-shadow:${isLightSurface ? `0 0 0 1px ${plainBorderColor}, 0 2px 6px rgba(15, 23, 42, 0.16)` : `0 0 0 1px ${plainBorderColor}, 0 2px 10px rgba(0, 0, 0, 0.65)`};line-height:16px;font-weight:400;text-shadow:none;`;
  root.style.setProperty('--rtx-type-size', 'max(12px, calc(var(--rtx-ui-font-size, 14px) - 2px))');
  root.style.fontSize = 'var(--rtx-type-size, 12px)';
  root.style.setProperty('--rtx-trade-entry-weight', '400');
  root.style.setProperty('--rtx-type-weight', '400');
  root.style.setProperty('--rtx-type-family', 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)');
  root.style.fontFamily = 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)';

  // Preserve the exact left-hand control strip (Share, Double, Reverse, TP/SL dock brackets)
  const buttonGroup = document.createElement('span');
  buttonGroup.className = 'rtx-trade-control-actions';
  buttonGroup.style.cssText = 'display:inline-flex;align-items:center;gap:1px;margin-left:0;flex:0 0 auto;';

  const emitAction = (action: ChartPositionActionType) => {
    currentOnAction?.(action);
    if (!initialAllPending && currentAnchorTicket > 0) {
      dispatchChartPositionAction({ action, ticket: currentAnchorTicket, symbol });
    }
  };

  const secondaryGroup = document.createElement('span');
  secondaryGroup.className = 'rtx-trade-secondary';
  secondaryGroup.style.cssText = `display:inline-flex;align-items:center;gap:1px;height:18px;padding:0 1px 0 2px;box-sizing:border-box;border:1px solid transparent;background-color:${plainBackground};overflow:hidden;flex:0 0 auto;`;

  if (currentOnShare && !initialAllPending) {
    secondaryGroup.appendChild(createControlButton(
      'share',
      'Copy trade share link',
      webShareSvg,
      isLightSurface ? '#5f6b7a' : TRADE_CONTROL_SHARE_COLOR,
      isLightSurface ? '#64748b' : TRADE_CONTROL_SHARE_HOVER_COLOR,
      () => currentOnShare?.(),
      plainActionColor,
    ));
  }
  const doubleBtn = createControlButton(
    'double',
    'Double position (open the same trade again)',
    webDoubleSvg,
    TRADE_CONTROL_ACTION_COLOR,
    actionHoverColor,
    () => emitAction('double'),
    plainActionColor,
  );
  const reverseBtn = createControlButton(
    'reverse',
    'Reverse position (open the opposite side)',
    webReverseSvg,
    TRADE_CONTROL_ACTION_COLOR,
    actionHoverColor,
    () => emitAction('reverse'),
    plainActionColor,
  );
  if (initialAllPending) {
    doubleBtn.style.display = 'none';
    reverseBtn.style.display = 'none';
  }
  secondaryGroup.append(doubleBtn, reverseBtn);

  const brackets = document.createElement('span');
  brackets.className = 'rtx-trade-brackets';
  brackets.style.cssText = `display:inline-flex;align-items:center;gap:1px;height:18px;box-sizing:border-box;border:1px solid transparent;background-color:${plainBackground};padding:0 1px;flex:0 0 auto;`;

  buttonGroup.append(secondaryGroup, brackets);

  const closeButton = createControlButton(
    'close',
    initialAllPending ? 'Cancel pending order' : 'Close position',
    webCloseSvg,
    TRADE_CONTROL_ACTION_COLOR,
    actionHoverColor,
    () => emitAction('close'),
    plainActionColor,
  );

  for (const button of [...Array.from(secondaryGroup.querySelectorAll('button')), closeButton]) {
    const isClose = button.classList.contains('rtx-trade-control-btn--close');
    const restingBackground = 'transparent';
    const restingColor = isLightSurface || isClose ? plainActionColor : DARK_CHART_TRADE_COLORS.actionIcon;
    button.style.width = '16px';
    button.style.height = '16px';
    button.style.color = restingColor;
    button.style.border = '0';
    button.style.borderRadius = '0';
    button.style.backgroundColor = restingBackground;
    button.querySelector('svg')?.setAttribute('stroke-width', '1.6');
    button.addEventListener('mouseenter', () => {
      button.style.backgroundColor = isLightSurface
        ? (isClose ? '#fff0f1' : LIGHT_CHART_TRADE_COLORS.actionHover)
        : isClose ? '#3b2529' : DARK_CHART_TRADE_COLORS.actionHover;
      if (isClose) button.style.color = isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss;
    });
    button.addEventListener('mouseleave', () => {
      button.style.backgroundColor = restingBackground;
      button.style.color = restingColor;
    });
  }
  closeButton.style.borderLeft = `1px solid ${isLightSurface ? LIGHT_CHART_TRADE_COLORS.divider : DARK_CHART_TRADE_COLORS.divider}`;

  const primaryGroup = document.createElement('span');
  primaryGroup.className = 'rtx-trade-primary';
  primaryGroup.style.cssText = `display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 2px 0 3px;box-sizing:border-box;border:1px solid transparent;background-color:${plainBackground};font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;`;

  const sideVolGroup = document.createElement('span');
  sideVolGroup.className = 'rtx-trade-chip rtx-trade-chip--volume';
  sideVolGroup.style.cssText = 'display:inline-flex;align-items:center;gap:3px;height:16px;line-height:16px;white-space:nowrap;';

  let updateSideVolText: () => void;
  if (initialIsMixedSides) {
    const buyLabel = document.createElement('span');
    buyLabel.className = 'rtx-trade-side-label';
    buyLabel.style.cssText = `color:${buyColor};font-weight:600;letter-spacing:0.02em;`;
    buyLabel.style.setProperty('--rtx-type-weight', '600');
    const buyVolSpan = document.createElement('span');
    buyVolSpan.style.cssText = `color:${plainNeutralColor};font-weight:400;`;
    const slashSpan = document.createElement('span');
    slashSpan.textContent = '/';
    slashSpan.style.cssText = `color:${isLightSurface ? '#64748b' : '#94a3b8'};margin:0 1px;`;
    const sellLabel = document.createElement('span');
    sellLabel.className = 'rtx-trade-side-label';
    sellLabel.style.cssText = `color:${sellColor};font-weight:600;letter-spacing:0.02em;`;
    sellLabel.style.setProperty('--rtx-type-weight', '600');
    const sellVolSpan = document.createElement('span');
    sellVolSpan.style.cssText = `color:${plainNeutralColor};font-weight:400;`;
    let lastBuyVol = '';
    let lastSellVol = '';
    updateSideVolText = () => {
      buyLabel.textContent = tr('BUY');
      const nextBuy = formatVolumeLots(stats.buyVolume);
      if (nextBuy !== lastBuyVol) {
        lastBuyVol = nextBuy;
        buyVolSpan.textContent = nextBuy;
      }
      sellLabel.textContent = tr('SELL');
      const nextSell = formatVolumeLots(stats.sellVolume);
      if (nextSell !== lastSellVol) {
        lastSellVol = nextSell;
        sellVolSpan.textContent = nextSell;
      }
    };
    bindChartUiTranslation(sideVolGroup, updateSideVolText);
    sideVolGroup.append(buyLabel, buyVolSpan, slashSpan, sellLabel, sellVolSpan);
  } else {
    const sideLabel = document.createElement('span');
    sideLabel.className = 'rtx-trade-side-label';
    sideLabel.style.cssText = `color:${accentColor};font-weight:600;letter-spacing:0.02em;`;
    sideLabel.style.setProperty('--rtx-type-weight', '600');
    const volSpan = document.createElement('span');
    volSpan.style.cssText = `color:${plainNeutralColor};font-weight:400;`;
    let lastSideWord = '';
    let lastVolText = '';
    updateSideVolText = () => {
      const labelWord = stats.singleOrderTypeLabel || stats.anchorSide || 'BUY';
      const translatedSide = tr(labelWord);
      if (translatedSide !== lastSideWord) {
        lastSideWord = translatedSide;
        sideLabel.textContent = translatedSide;
      }
      const nextVol = formatVolumeLots(stats.anchorVolume);
      if (nextVol !== lastVolText) {
        lastVolText = nextVol;
        volSpan.textContent = nextVol;
      }
    };
    bindChartUiTranslation(sideVolGroup, updateSideVolText);
    sideVolGroup.append(sideLabel, volSpan);
  }

  const countBadge = document.createElement('span');
  countBadge.className = 'rtx-trade-cluster-count';
  let lastCountText = `(x${stats.count})`;
  countBadge.textContent = lastCountText;
  countBadge.style.cssText = `display:inline-flex;align-items:center;padding:0;height:16px;font-size:11px;font-weight:600;line-height:16px;color:${accentColor};background-color:transparent;font-variant-numeric:tabular-nums;`;
  countBadge.style.setProperty('--rtx-type-weight', '600');

  primaryGroup.append(sideVolGroup, countBadge);

  let moneyChip: HTMLSpanElement | null = null;
  let moneyValueEl: HTMLSpanElement | null = null;
  let lastMoneyText = '';
  let lastLiveMoney: number | null = null;

  if (initialHasPositions) {
    moneyChip = document.createElement('span');
    moneyChip.className = 'rtx-trade-chip rtx-trade-chip--money';
    moneyChip.style.cssText = `display:inline-flex;align-items:center;gap:3px;height:16px;line-height:16px;color:${plainNeutralColor};font-variant-numeric:tabular-nums;`;
    moneyValueEl = document.createElement('span');
    moneyValueEl.className = 'rtx-trade-chip-value';
    moneyValueEl.textContent = '—';
    // Match single entry bars (min-width: 6ch) so rapid P/L updates do not
    // shrink/expand the live trade pill horizontally on every tick.
    moneyValueEl.style.cssText = 'display:inline-block;min-width:6ch;text-align:right;font-variant-numeric:tabular-nums;font-weight:600;';
    moneyValueEl.style.setProperty('--rtx-type-weight', '600');
    moneyChip.appendChild(moneyValueEl);
    primaryGroup.appendChild(moneyChip);
  }

  primaryGroup.appendChild(closeButton);
  root.append(buttonGroup, primaryGroup);

  const actionTitles = {
    share: () => `${tr('Copy')} · ${tr('Trade')} URL`,
    reverse: () => `${tr('Close position')} · ${tr('New Order')}: ${tr(stats.anchorSide === 'BUY' ? 'SELL' : 'BUY')} ${tr('{{value0}} lots', { value0: formatVolumeLots(stats.anchorVolume || getTotalVolume()) })}`,
    double: () => `${tr('New Order')}: ${tr(stats.anchorSide)} ${tr('{{value0}} lots', { value0: formatVolumeLots(stats.anchorVolume || getTotalVolume()) })}`,
    close: () => tr(initialAllPending ? 'Cancel pending order' : 'Close position'),
  };
  const compactActionHints = {
    share: () => tr('Copy trade URL'),
    reverse: () => tr('Reverse position'),
    double: () => tr('Double position'),
    close: () => tr(initialAllPending ? 'Cancel order' : 'Close position'),
  };
  for (const [action, getTitle] of Object.entries(actionTitles)) {
    const button = root.querySelector<HTMLButtonElement>(`.rtx-trade-control-btn--${action}`);
    const getCompactHint = compactActionHints[action as keyof typeof compactActionHints];
    if (button) bindChartUiTranslation(button, () => {
      const labelText = getTitle();
      button.removeAttribute('title');
      button.setAttribute('aria-label', labelText);
      button.dataset.hoverHint = getCompactHint ? getCompactHint() : labelText;
    });
  }

  // Match the live trade bar's compact single-line hover tooltip (no large 2-row cluster popup).
  const tooltipBg = isLightSurface ? '#ffffff' : '#111622';
  const tooltipFooterBg = isLightSurface ? '#f8fafc' : '#161c2a';
  const tooltipBorder = isLightSurface ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.24)';
  const tooltipDivider = isLightSurface ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.14)';
  const tooltipPrimaryColor = isLightSurface ? '#0f172a' : '#f8fafc';
  const tooltipSecondaryColor = isLightSurface ? '#475569' : '#94a3b8';
  const tooltipShadow = isLightSurface
    ? '0 12px 28px -4px rgba(15, 23, 42, 0.15), 0 4px 10px -2px rgba(15, 23, 42, 0.08)'
    : '0 12px 28px -4px rgba(0, 0, 0, 0.72), 0 4px 10px -2px rgba(0, 0, 0, 0.45)';
  const compactTooltipBg = isLightSurface ? '#ffffff' : '#303030';
  const compactTooltipText = isLightSurface ? '#0f172a' : '#f0f3fa';
  const compactTooltipShadow = isLightSurface
    ? '0 2px 8px rgba(15, 23, 42, 0.14)'
    : '0 2px 6px rgba(0, 0, 0, 0.45)';

  const tooltip = document.createElement('span');
  tooltip.className = 'rtx-trade-level-tooltip';
  tooltip.id = `rtx-level-tooltip-${++tradeLevelTooltipId}`;
  tooltip.setAttribute('role', 'tooltip');
  Object.assign(tooltip.style, {
    position: 'absolute',
    bottom: 'calc(100% + 5px)',
    left: '0',
    display: 'none',
    width: 'max-content',
    maxWidth: '320px',
    minWidth: '0',
    padding: '0',
    borderRadius: '4px',
    backgroundColor: compactTooltipBg,
    color: compactTooltipText,
    border: isLightSurface ? `1px solid ${tooltipBorder}` : '0',
    fontFamily: 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)',
    fontSize: '12px',
    fontWeight: '400',
    lineHeight: '15px',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    textAlign: 'left',
    boxShadow: compactTooltipShadow,
    zIndex: '120',
  });

  const tooltipHint = document.createElement('span');
  tooltipHint.style.cssText = `display:block;padding:4px 8px;font-size:12px;font-weight:400;line-height:15px;color:${compactTooltipText};background:${compactTooltipBg};border-radius:4px;`;

  const tooltipArrow = document.createElement('span');
  tooltipArrow.style.cssText = `position:absolute;top:100%;left:18px;border:5px solid transparent;border-top-color:${compactTooltipBg};`;

  tooltip.append(tooltipHint, tooltipArrow);
  root.appendChild(tooltip);
  root.setAttribute('aria-describedby', tooltip.id);

  const getVolumeHint = () => {
    const sideSummary = initialIsMixedSides
      ? `${tr('BUY')} ${formatVolumeLots(stats.buyVolume)} / ${tr('SELL')} ${formatVolumeLots(stats.sellVolume)}`
      : `${tr(stats.singleOrderTypeLabel || stats.anchorSide || 'BUY')} ${tr('{{value0}} lots', { value0: formatVolumeLots(stats.anchorVolume) })}`;
    return `${sideSummary} (x${stats.count})`;
  };
  const getMoneyHint = () => {
    if (initialAllPending) return tr('Modify order');
    const moneyVal = (moneyValueEl?.textContent || '0.00').trim();
    return `${tr('Profit / Loss')}: ${moneyVal} ${currencyLabel}`;
  };
  const getPriceRangeText = () => (
    currentMinPriceLabel === currentMaxPriceLabel
      ? `@ ${currentMaxPriceLabel}`
      : `${currentMinPriceLabel} – ${currentMaxPriceLabel}`
  );
  const updateRootAriaLabel = () => {
    root.setAttribute('aria-label', `${getVolumeHint()} ${getPriceRangeText()}`);
  };
  bindChartUiTranslation(tooltip, updateRootAriaLabel);

  // Click-to-inspect popover for accessing individual trades in a cluster
  let popoverEl: HTMLDivElement | null = null;
  let popoverLiveValueEl: HTMLSpanElement | null = null;
  let detachPopoverListeners: (() => void) | null = null;

  const closePopover = () => {
    if (detachPopoverListeners) {
      detachPopoverListeners();
      detachPopoverListeners = null;
    }
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
      popoverLiveValueEl = null;
    }
    root.style.zIndex = '22';
  };

  const openPopover = () => {
    closePopover();
    tooltip.style.display = 'none';

    const resolvedTrades = currentGetTrades ? currentGetTrades() : currentTrades;
    const totalCount = stats.count;
    const totalVolume = getTotalVolume();

    const popover = document.createElement('div');
    popover.className = 'rtx-trade-cluster-popover';
    popover.style.cssText = `position:absolute;left:0;top:calc(100% + 6px);min-width:250px;max-width:340px;background-color:${tooltipBg};color:${tooltipPrimaryColor};border:1px solid ${tooltipBorder};border-top:2px solid ${accentColor};border-radius:6px;box-shadow:${tooltipShadow};z-index:140;pointer-events:auto;cursor:default;overflow:hidden;font-family:var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif);font-size:11.5px;line-height:16px;font-variant-numeric:tabular-nums;`;
    popover.addEventListener('pointerdown', stopOverlayInteraction);
    popover.addEventListener('mousedown', stopOverlayInteraction);
    popover.addEventListener('wheel', stopOverlayInteraction);
    popover.addEventListener('click', stopOverlayInteraction);

    const header = document.createElement('div');
    header.style.cssText = `display:flex;align-items:center;gap:6px;padding:6px 8px;background:${tooltipFooterBg};border-bottom:1px solid ${tooltipDivider};font-weight:600;`;
    const titleSpan = document.createElement('span');
    titleSpan.textContent = `${totalCount} ${tr('Trades')} · ${formatVolumeLots(totalVolume)}`;
    titleSpan.style.cssText = `color:${tooltipPrimaryColor};white-space:nowrap;`;
    header.appendChild(titleSpan);

    if (initialHasPositions) {
      const pnlSpan = document.createElement('span');
      pnlSpan.style.cssText = 'margin-left:auto;font-weight:600;white-space:nowrap;';
      pnlSpan.textContent = lastMoneyText ? `${lastMoneyText} ${currencyLabel}` : '—';
      if (lastLiveMoney != null && Number.isFinite(lastLiveMoney)) {
        const rounded = Number(lastLiveMoney.toFixed(2));
        pnlSpan.style.color = rounded > 0
          ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
          : rounded < 0
            ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
            : tooltipSecondaryColor;
      }
      popoverLiveValueEl = pnlSpan;
      header.appendChild(pnlSpan);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'rtx-trade-control-btn';
    dismissBtn.setAttribute('aria-label', tr('Close'));
    dismissBtn.innerHTML = webCloseSvg;
    dismissBtn.style.cssText = `display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;margin-left:${initialHasPositions ? '4px' : 'auto'};border:0;border-radius:3px;background:transparent;color:${plainActionColor};cursor:pointer;`;
    dismissBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      closePopover();
    });
    header.appendChild(dismissBtn);
    popover.appendChild(header);

    const list = document.createElement('div');
    list.style.cssText = 'max-height:220px;overflow-y:auto;padding:2px 0;';
    const visibleCount = Math.min(resolvedTrades.length, MAX_CLUSTER_POPOVER_ROWS);
    for (let i = 0; i < visibleCount; i++) {
      const item = resolvedTrades[i];
      const row = document.createElement('div');
      row.className = 'rtx-trade-cluster-popover-row';
      row.dataset.tradeKey = item.tradeKey;
      row.style.cssText = `display:flex;align-items:center;gap:6px;padding:4px 8px;border-bottom:1px solid ${tooltipDivider};white-space:nowrap;`;
      row.addEventListener('mouseenter', () => {
        row.style.backgroundColor = isLightSurface ? '#f1f5f9' : 'rgba(148, 163, 184, 0.1)';
      });
      row.addEventListener('mouseleave', () => {
        row.style.backgroundColor = 'transparent';
      });

      const itemSideColor = item.side === 'SELL' ? sellColor : buyColor;
      const sideEl = document.createElement('span');
      sideEl.textContent = tr(item.orderTypeLabel || item.side);
      sideEl.style.cssText = `color:${itemSideColor};font-weight:600;min-width:34px;`;

      const volEl = document.createElement('span');
      volEl.textContent = formatVolumeLots(item.volume);
      volEl.style.cssText = `color:${tooltipPrimaryColor};`;

      const priceEl = document.createElement('span');
      priceEl.textContent = `@ ${item.entryPriceLabel}`;
      priceEl.style.cssText = `color:${tooltipSecondaryColor};font-family:Consolas,'Courier New',monospace;font-size:11px;`;

      const ticketEl = document.createElement('span');
      ticketEl.textContent = item.ticket > 0 ? `#${item.ticket}` : '';
      ticketEl.style.cssText = `color:${tooltipSecondaryColor};font-family:Consolas,'Courier New',monospace;font-size:10.5px;`;

      row.append(sideEl, volEl, priceEl, ticketEl);

      if (item.kind !== 'pending' && item.getLiveProfit) {
        const profitVal = item.getLiveProfit();
        const profitEl = document.createElement('span');
        const rounded = profitVal != null && Number.isFinite(profitVal) ? Number(profitVal.toFixed(2)) : 0;
        const prefix = rounded > 0 ? '+' : '';
        profitEl.textContent = `${prefix}${formatMoneyLabel(profitVal)}`;
        profitEl.style.cssText = `margin-left:auto;font-weight:600;color:${rounded > 0 ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit) : rounded < 0 ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss) : tooltipSecondaryColor};`;
        row.appendChild(profitEl);
      }

      if (item.onModify) {
        row.style.cursor = 'pointer';
        row.addEventListener('dblclick', (event) => {
          event.stopPropagation();
          closePopover();
          item.onModify?.();
        });
      }

      if (item.onClose || (item.kind !== 'pending' && item.ticket > 0)) {
        const rowCloseBtn = document.createElement('button');
        rowCloseBtn.type = 'button';
        rowCloseBtn.className = 'rtx-trade-control-btn rtx-trade-control-btn--close';
        const closeLabel = item.kind === 'pending' ? tr('Cancel order') : tr('Close position');
        rowCloseBtn.setAttribute('aria-label', `${closeLabel} #${item.ticket}`);
        rowCloseBtn.title = closeLabel;
        rowCloseBtn.innerHTML = webCloseSvg;
        rowCloseBtn.style.cssText = `display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;padding:0;margin-left:${item.kind === 'pending' ? 'auto' : '2px'};border:0;border-radius:2px;background:transparent;color:${plainActionColor};cursor:pointer;flex:0 0 auto;`;
        rowCloseBtn.addEventListener('mouseenter', () => {
          rowCloseBtn.style.backgroundColor = isLightSurface ? '#fff0f1' : '#3b2529';
          rowCloseBtn.style.color = isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss;
        });
        rowCloseBtn.addEventListener('mouseleave', () => {
          rowCloseBtn.style.backgroundColor = 'transparent';
          rowCloseBtn.style.color = plainActionColor;
        });
        rowCloseBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          event.preventDefault();
          if (item.onClose) {
            item.onClose();
          } else if (item.ticket > 0) {
            dispatchChartPositionAction({ action: 'close', ticket: item.ticket, symbol: item.symbol });
          }
          closePopover();
        });
        row.appendChild(rowCloseBtn);
      }

      list.appendChild(row);
    }
    popover.appendChild(list);

    if (totalCount > visibleCount) {
      const moreFooter = document.createElement('div');
      moreFooter.style.cssText = `padding:5px 8px;font-size:11px;color:${tooltipSecondaryColor};background:${tooltipFooterBg};border-top:1px solid ${tooltipDivider};text-align:center;`;
      moreFooter.textContent = `+${totalCount - visibleCount} ${tr('more')} · ${tr('Zoom price scale to separate')}`;
      popover.appendChild(moreFooter);
    }

    root.appendChild(popover);
    popoverEl = popover;
    root.style.zIndex = '130';

    // Flip popover above the bar if it would clip past the bottom of the chart host
    const bounds = root.parentElement?.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();
    if (bounds && popRect.height > 0 && popRect.bottom > bounds.bottom - 8) {
      popover.style.top = 'auto';
      popover.style.bottom = 'calc(100% + 6px)';
    }

    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (!root.isConnected || !root.contains(event.target as Node | null)) {
        closePopover();
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || !root.isConnected) {
        closePopover();
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    document.addEventListener('keydown', handleEscape, true);
    detachPopoverListeners = () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  };

  const positionTooltip = (anchorEl?: HTMLElement | null) => {
    tooltip.style.left = '0';
    tooltip.style.bottom = 'calc(100% + 5px)';
    tooltip.style.top = 'auto';
    tooltipArrow.style.left = '18px';
    tooltipArrow.style.top = '100%';
    tooltipArrow.style.bottom = 'auto';
    tooltipArrow.style.borderColor = 'transparent';
    tooltipArrow.style.borderTopColor = compactTooltipBg;

    const bounds = root.parentElement?.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const rect = tooltip.getBoundingClientRect();
    const anchorRect = anchorEl?.getBoundingClientRect();
    if (anchorRect && anchorRect.width > 0 && bounds && rect.width > 0) {
      const centerX = anchorRect.left + anchorRect.width / 2;
      const desiredLeft = Math.min(
        Math.max(8, centerX - bounds.left - rect.width / 2),
        Math.max(8, bounds.width - rect.width - 8),
      );
      tooltip.style.left = `${Math.round(desiredLeft - (rootRect.left - bounds.left))}px`;
      const arrowLeft = Math.min(
        Math.max(8, centerX - (bounds.left + desiredLeft) - 5),
        Math.max(8, rect.width - 18),
      );
      tooltipArrow.style.left = `${Math.round(arrowLeft)}px`;
    } else if (bounds && rect.right > bounds.right - 8) {
      tooltip.style.left = `${Math.min(0, bounds.right - 8 - rect.right)}px`;
    }
    const nearTopHud = bounds && rootRect.height > 0 && (rootRect.top - bounds.top) < 88;
    if ((bounds && rect.top < bounds.top + 4) || nearTopHud) {
      tooltip.style.bottom = 'auto';
      tooltip.style.top = 'calc(100% + 5px)';
      tooltipArrow.style.top = 'auto';
      tooltipArrow.style.bottom = '100%';
      tooltipArrow.style.borderTopColor = 'transparent';
      tooltipArrow.style.borderBottomColor = compactTooltipBg;
    }
  };

  const showTooltip = (
    event?: Event,
    customHint?: string,
    anchorEl?: HTMLElement | null,
  ) => {
    if (popoverEl) return;
    if (event instanceof MouseEvent && event.buttons !== 0) return;
    if (!customHint) return;
    tooltipHint.textContent = customHint;
    tooltip.style.display = 'block';
    root.style.zIndex = '100';
    onHoverChange?.(true);
    positionTooltip(anchorEl ?? null);
  };
  const hideTooltip = () => {
    tooltip.style.display = 'none';
    if (!popoverEl) root.style.zIndex = '22';
    onHoverChange?.(false);
  };

  const showVolumeTooltip = (e: Event) => showTooltip(e, getVolumeHint(), sideVolGroup);
  sideVolGroup.addEventListener('mouseenter', showVolumeTooltip);
  sideVolGroup.addEventListener('mousemove', showVolumeTooltip);
  sideVolGroup.addEventListener('mouseleave', hideTooltip);
  countBadge.addEventListener('mouseenter', showVolumeTooltip);
  countBadge.addEventListener('mousemove', showVolumeTooltip);
  countBadge.addEventListener('mouseleave', hideTooltip);

  if (moneyChip) {
    const showMoneyTooltip = (e: Event) => showTooltip(e, getMoneyHint(), moneyChip);
    moneyChip.addEventListener('mouseenter', showMoneyTooltip);
    moneyChip.addEventListener('mousemove', showMoneyTooltip);
    moneyChip.addEventListener('mouseleave', hideTooltip);
  }

  for (const btn of Array.from(root.querySelectorAll<HTMLElement>('.rtx-trade-control-btn'))) {
    const showBtnTooltip = (e: Event) => showTooltip(
      e,
      btn.dataset.hoverHint || btn.getAttribute('aria-label') || undefined,
      btn,
    );
    btn.addEventListener('mouseenter', showBtnTooltip);
    btn.addEventListener('mousemove', showBtnTooltip);
    btn.addEventListener('mouseleave', hideTooltip);
  }
  const handleDockChipHover = (e: Event) => {
    const dockChip = (e.target as Element | null)?.closest?.('.rtx-trade-dock-chip') as HTMLElement | null;
    if (!dockChip) return;
    dockChip.removeAttribute('title');
    const isSl = dockChip.dataset.role === 'SL';
    showTooltip(e, isSl ? tr('Drag to add stop loss') : tr('Drag to add profit'), dockChip);
  };
  root.addEventListener('mouseover', handleDockChipHover);
  root.addEventListener('mousemove', handleDockChipHover);
  root.addEventListener('mouseout', (e) => {
    const dockChip = (e.target as Element | null)?.closest?.('.rtx-trade-dock-chip') as HTMLElement | null;
    if (dockChip && !dockChip.contains((e as MouseEvent).relatedTarget as Node | null)) {
      hideTooltip();
    }
  });

  primaryGroup.addEventListener('pointerdown', stopOverlayInteraction);
  primaryGroup.addEventListener('mousedown', stopOverlayInteraction);
  primaryGroup.addEventListener('click', (event) => {
    if ((event.target as Element | null)?.closest('.rtx-trade-control-btn')) return;
    event.stopPropagation();
    event.preventDefault();
    if (popoverEl) closePopover();
    else openPopover();
  });

  root.addEventListener('mouseenter', () => {
    if (!popoverEl) onHoverChange?.(true);
  });
  root.addEventListener('mouseleave', hideTooltip);
  root.addEventListener('focusin', (event) => {
    if (event.target === root) showTooltip(event, getVolumeHint(), sideVolGroup);
  });
  root.addEventListener('focusout', (event) => {
    if (!root.contains(event.relatedTarget as Node | null)) hideTooltip();
  });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      hideTooltip();
      closePopover();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (popoverEl) closePopover();
      else openPopover();
    }
  });

  const setLiveProfit = (liveMoney: number | null) => {
    lastLiveMoney = liveMoney;
    if (!moneyChip || !moneyValueEl) return;
    const positiveMoney = liveMoney != null && Number.isFinite(liveMoney) && Number(liveMoney.toFixed(2)) > 0;
    const moneyText = `${positiveMoney ? '+' : ''}${formatMoneyLabel(liveMoney)}`;
    if (moneyText !== lastMoneyText) {
      lastMoneyText = moneyText;
      moneyValueEl.textContent = moneyText;
      const displayedValue = liveMoney != null && Number.isFinite(liveMoney) ? Number(liveMoney.toFixed(2)) : 0;
      const color = displayedValue > 0
        ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
        : displayedValue < 0
          ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
          : plainNeutralColor;
      moneyChip.style.color = color;
      if (popoverLiveValueEl) {
        popoverLiveValueEl.textContent = `${moneyText} ${currencyLabel}`;
        popoverLiveValueEl.style.color = color;
      }
    }
  };

  const updateCluster = (next: ClusterEntryTradeControlBarUpdate): boolean => {
    const nextIsMixed = next.summaryStats.buyCount > 0 && next.summaryStats.sellCount > 0;
    const nextAllPending = next.summaryStats.hasPending && !next.summaryStats.hasPositions;
    const nextHasPositions = next.summaryStats.hasPositions;
    if (
      nextIsMixed !== initialIsMixedSides
      || nextAllPending !== initialAllPending
      || nextHasPositions !== initialHasPositions
      || (!initialIsMixedSides && next.summaryStats.anchorSide !== initialAnchorSide)
    ) {
      return false;
    }

    stats = next.summaryStats;
    currentAnchorTradeKey = next.anchorTradeKey;
    currentAnchorTicket = next.anchorTicket;
    currentMinPriceLabel = next.minPriceLabel;
    currentMaxPriceLabel = next.maxPriceLabel;
    if (next.trades) currentTrades = next.trades;
    if (next.getTrades !== undefined) currentGetTrades = next.getTrades;
    if (next.onAction !== undefined) currentOnAction = next.onAction;
    if (next.onShare !== undefined) currentOnShare = next.onShare;

    root.dataset.clusterCount = String(stats.count);
    if (currentAnchorTradeKey) root.dataset.anchorTradeKey = currentAnchorTradeKey;
    updateSideVolText();
    const nextCountText = `(x${stats.count})`;
    if (nextCountText !== lastCountText) {
      lastCountText = nextCountText;
      countBadge.textContent = nextCountText;
    }
    updateRootAriaLabel();
    return true;
  };

  return { root, setLiveProfit, updateCluster };
};

export interface ClusterLevelControlBarOptions {
  clusterKey: string;
  anchorTradeKey: string;
  clusterTradeKeys: readonly string[];
  role: ChartTradeLevelRole;
  count: number;
  totalMoney: number | null;
  minPriceLabel: string;
  maxPriceLabel: string;
  isLightSurface: boolean;
  leftInset: number;
  currencyLabel?: string;
  chartBackground?: string;
  onRemove: () => void;
  onHoverChange?: (active: boolean) => void;
}

/**
 * Grouped right-aligned SL / TP control bar rendered when multiple stop-loss or
 * take-profit levels collapse within the price scale's minimum vertical gap.
 * Retains drag-to-reposition and remove (`✕`) controls across the cluster.
 */
export const createClusterLevelControlBar = (options: ClusterLevelControlBarOptions): HTMLDivElement => {
  const {
    clusterKey,
    anchorTradeKey,
    clusterTradeKeys,
    role,
    count,
    totalMoney,
    minPriceLabel,
    maxPriceLabel,
    isLightSurface,
    leftInset,
    currencyLabel = 'USD',
    chartBackground,
    onRemove,
    onHoverChange,
  } = options;

  const levelAccent = role === 'TP'
    ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.tp : DARK_CHART_TRADE_COLORS.tp)
    : (isLightSurface ? LIGHT_CHART_TRADE_COLORS.sl : DARK_CHART_TRADE_COLORS.sl);

  const root = document.createElement('div');
  root.className = `rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--level rtx-trade-controls--${role.toLowerCase()} rtx-trade-controls--cluster`;
  root.dataset.clusterKey = clusterKey;
  root.dataset.clusterCount = String(count);
  root.dataset.tradeKey = anchorTradeKey;
  root.dataset.clusterTradeKeys = clusterTradeKeys.join(',');
  root.dataset.role = role;
  root.dataset.align = 'right';
  root.dataset.leftInset = String(leftInset);
  root.dataset.display = 'inline-flex';
  root.tabIndex = 0;
  root.style.cssText = `position:absolute;left:${leftInset}px;display:none;align-items:center;gap:4px;z-index:21;pointer-events:auto;cursor:default;transform:translateY(-50%);width:max-content;min-height:18px;padding:0 4px 0 6px;box-sizing:border-box;overflow:visible;user-select:none;touch-action:none;background-color:${isLightSurface ? (chartBackground ?? '#fafbfc') : DARK_CHART_TRADE_COLORS.surface};border:1px dotted ${levelAccent};border-radius:3px;box-shadow:${isLightSurface ? '0 1px 4px rgba(15, 23, 42, 0.14)' : '0 2px 8px rgba(0, 0, 0, 0.58)'};color:${levelAccent};font-family:var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif);font-size:12px;font-weight:500;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap;`;
  root.style.setProperty('--rtx-type-size', '12px');
  root.style.setProperty('--rtx-type-weight', '500');

  const roleChip = document.createElement('span');
  roleChip.className = 'rtx-trade-chip rtx-trade-chip--role';
  roleChip.style.cssText = 'display:inline-flex;align-items:center;font-weight:600;';
  roleChip.style.setProperty('--rtx-type-weight', '600');
  const roleDragLabel = document.createElement('span');
  roleDragLabel.className = 'rtx-trade-level-drag-label';
  roleDragLabel.style.cssText = 'cursor:grab;font-weight:600;';
  roleDragLabel.style.setProperty('--rtx-type-weight', '600');
  roleChip.appendChild(roleDragLabel);

  const countSpan = document.createElement('span');
  countSpan.className = 'rtx-trade-cluster-count';
  countSpan.textContent = `(x${count})`;
  countSpan.style.cssText = 'font-size:11px;font-weight:600;opacity:0.9;';
  countSpan.style.setProperty('--rtx-type-weight', '600');

  const moneySpan = document.createElement('span');
  moneySpan.className = 'rtx-trade-chip rtx-trade-chip--money';
  moneySpan.style.cssText = 'font-weight:600;';
  moneySpan.style.setProperty('--rtx-type-weight', '600');
  moneySpan.textContent = `${currencyLabel}: ${formatMoneyLabel(totalMoney)}`;

  const removeTitle = role === 'SL' ? 'Remove Stop Loss' : 'Remove Take Profit';
  const removeButton = createControlButton('remove', removeTitle, closeSvg, levelAccent, levelAccent, onRemove, levelAccent);
  removeButton.style.width = '16px';
  removeButton.style.height = '16px';
  removeButton.style.marginLeft = '2px';
  bindChartUiTranslation(removeButton, () => {
    removeButton.title = tr('Delete {{value0}}', { value0: tr(role === 'SL' ? 'Stop loss' : 'Take profit') });
    removeButton.setAttribute('aria-label', removeButton.title);
  });

  const handle = document.createElement('span');
  handle.className = 'rtx-trade-level-hover-handle';
  handle.style.cssText = 'position:absolute;right:-12px;top:50%;width:6px;height:6px;transform:translateY(-50%);border:1px solid #5b9bff;border-radius:50%;background:#91baff;box-shadow:0 0 0 3px rgba(91,155,255,0.16);pointer-events:none;display:none;';

  const priceRangeText = minPriceLabel === maxPriceLabel
    ? `@ ${maxPriceLabel}`
    : `${minPriceLabel} – ${maxPriceLabel}`;

  bindChartUiTranslation(root, () => {
    roleDragLabel.textContent = tr(role);
    const label = `${tr(role)} (x${count}) ${priceRangeText} · ${tr('Zoom price scale to separate')}`;
    root.title = label;
    root.setAttribute('aria-label', label);
  });

  root.append(roleChip, countSpan, moneySpan, removeButton, handle);

  root.addEventListener('mouseenter', () => {
    handle.style.display = 'block';
    root.style.borderStyle = 'solid';
    root.style.zIndex = '100';
    onHoverChange?.(true);
  });
  root.addEventListener('mouseleave', () => {
    handle.style.display = 'none';
    root.style.borderStyle = 'dotted';
    root.style.zIndex = '21';
    onHoverChange?.(false);
  });

  return root;
};
