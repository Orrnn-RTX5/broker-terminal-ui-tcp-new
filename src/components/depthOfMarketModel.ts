// Pure Depth of Market helpers (order routing, typography, ladder price
// split, own position/order indexing). Kept out of DepthOfMarket.tsx so that
// file exports components only (react-refresh/only-export-components).

import { stripFloatPrecisionNoise } from '../utils/symbolUtils';

/** Splits a formatted price so the pip digits can carry visual emphasis. */
export const splitPipDigits = (formattedPrice: string): [string, string] => (
  formattedPrice.replace(/[.,]/g, '').length > 2
    ? [formattedPrice.slice(0, -2), formattedPrice.slice(-2)]
    : ['', formattedPrice]
);

/**
 * Ladder price split from catalog digits. Unknown precision (null) renders
 * the raw value with no pip emphasis instead of guessing a format.
 */
export const splitLadderPrice = (price: number, digits: number | null): [string, string] => (
  digits === null ? [String(price), ''] : splitPipDigits(price.toFixed(digits))
);

export type DepthOrderExecution = 'market' | 'limit' | 'stop';

// MT5 rule: a BUY clicked above the live ask is a buy_stop (else buy_limit);
// a SELL clicked below the live bid is a sell_stop (else sell_limit).
// Unknown quote fails closed to 'limit' (previous behavior).
export const depthExecutionForLevel = (
  side: DepthOrderRequest['side'],
  price: number,
  bestBid: number,
  bestAsk: number,
): 'limit' | 'stop' => {
  if (!Number.isFinite(price) || price <= 0) return 'limit';
  if (side === 'BUY' && Number.isFinite(bestAsk) && bestAsk > 0 && price > bestAsk) return 'stop';
  if (side === 'SELL' && Number.isFinite(bestBid) && bestBid > 0 && price < bestBid) return 'stop';
  return 'limit';
};

export interface DepthOrderRequest {
    side: 'BUY' | 'SELL';
    price: number;
    volume: number;
    execution: DepthOrderExecution;
    priceSl?: number;
    priceTp?: number;
}

export const buildDepthOrderRequest = (
  side: DepthOrderRequest['side'],
  price: number,
  volume: number,
  execution: DepthOrderExecution,
  digits: number | null,
  stopLossPoints = 0,
  takeProfitPoints = 0,
): DepthOrderRequest => {
  const request: DepthOrderRequest = { side, price, volume, execution };

  // Unknown precision: omit digits-dependent protection rounding rather than
  // guessing a point size. The base price passes through raw.
  if (digits === null) return request;

  const point = 10 ** -Math.max(0, digits);
  const roundPrice = (value: number) => Number(value.toFixed(Math.max(0, digits)));

  if (price > 0 && stopLossPoints > 0) {
    request.priceSl = roundPrice(
      side === 'BUY' ? price - (stopLossPoints * point) : price + (stopLossPoints * point),
    );
  }
  if (price > 0 && takeProfitPoints > 0) {
    request.priceTp = roundPrice(
      side === 'BUY' ? price + (takeProfitPoints * point) : price - (takeProfitPoints * point),
    );
  }

  return request;
};

export interface DepthDialogDraft {
  side: 'BUY' | 'SELL';
  orderType?: string;
  price?: number;
  volume?: number;
  sl?: number;
  tp?: number;
  slPoints?: number;
  tpPoints?: number;
}

/**
 * Builds the `openNewOrder` dialog draft from a resolved DOM order request so
 * non-One-Click clicks carry DOM volume and SL/TP levels into OrderPanelDialog.
 */
export const buildDepthDialogDraft = (
  request: DepthOrderRequest,
  slPoints = 0,
  tpPoints = 0,
  orderType?: string,
): DepthDialogDraft => ({
  side: request.side,
  ...(orderType ? { orderType } : {}),
  ...(request.execution !== 'market' && request.price > 0 ? { price: request.price } : {}),
  ...(request.volume > 0 ? { volume: request.volume } : {}),
  ...(request.priceSl !== undefined && request.priceSl > 0 ? { sl: request.priceSl } : {}),
  ...(request.priceTp !== undefined && request.priceTp > 0 ? { tp: request.priceTp } : {}),
  ...(slPoints > 0 ? { slPoints } : {}),
  ...(tpPoints > 0 ? { tpPoints } : {}),
});

export const readDepthTypography = () => {
  const style = typeof document === 'undefined' ? null : getComputedStyle(document.documentElement);
  const readNumber = (name: string, fallback: number) => {
    const value = Number.parseFloat(style?.getPropertyValue(name) || '');
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const fontSize = readNumber('--rtx-ui-font-size', 14);
  const lineHeight = Math.ceil(fontSize * 1.5);
  const isLight = typeof document !== 'undefined' && document.documentElement.classList.contains('rtx-skin-untitled-light');
  const fontFamily = style?.getPropertyValue(isLight ? '--rtx-ui-font-family' : '--font-mono').trim();
  return {
    fontSize,
    lineHeight,
    rowHeight: Math.max(26, lineHeight + 5),
    bodyWeight: readNumber('--rtx-font-weight-body', 400),
    controlWeight: readNumber('--rtx-font-weight-control', 400),
    headingWeight: readNumber('--rtx-font-weight-heading', 500),
    // Canvas2D needs a resolved font string, not CSS custom-property syntax.
    fontFamily: fontFamily && !fontFamily.includes('var(')
      ? fontFamily
      : isLight ? "'Segoe UI', Tahoma, Arial, sans-serif" : "'Courier New', monospace",
  };
};

export interface DepthOwnPositionInput {
  symbol?: string | null;
  side?: string | null;
  volume?: number | null;
  volume_lots?: number | null;
  lots?: number | null;
  quantity?: number | null;
  openPrice?: number | null;
  open_price?: number | null;
  price_open?: number | null;
}

export interface DepthOwnOrderInput {
  symbol?: string | null;
  type?: string | null;
  side?: string | null;
  volume?: number | null;
  price?: number | null;
  triggerPrice?: number | null;
  status?: string | null;
}

export type DepthOwnSide = 'BUY' | 'SELL' | 'MIXED';

export interface DepthOwnLevelSummary {
  priceKey: string;
  buyPositionCount: number;
  buyPositionVolume: number;
  sellPositionCount: number;
  sellPositionVolume: number;
  totalPositionVolume: number;
  netPositionSide: DepthOwnSide | null;
  positionLabel: string;
  positionTooltip: string;
  limitOrderCount: number;
  stopOrderCount: number;
  stopLimitOrderCount: number;
  buyOrderVolume: number;
  sellOrderVolume: number;
  totalOrderCount: number;
  totalOrderVolume: number;
  orderSide: DepthOwnSide | null;
  orderLabel: string;
  orderTooltip: string;
}

const normalizeDepthSymbol = (symbol: unknown): string => String(symbol ?? '').trim().toUpperCase();

/** Canonical price key matching ladder row precision (raw when digits are null). */
export const toDepthLevelPriceKey = (price: number, digits: number | null): string => {
  if (!Number.isFinite(price) || price <= 0) return '';
  if (digits === null || !Number.isFinite(digits)) return String(stripFloatPrecisionNoise(price));
  const safeDigits = Math.max(0, Math.min(8, Math.trunc(digits)));
  return price.toFixed(safeDigits);
};

/** Formats lot volumes cleanly for compact ladder badges and tooltips. */
export const formatDepthLotVolume = (volume: number): string => {
  const cleaned = stripFloatPrecisionNoise(volume);
  if (!Number.isFinite(cleaned) || cleaned <= 0) return '0.00';
  const twoDecimals = Number(cleaned.toFixed(2));
  if (Math.abs(cleaned - twoDecimals) < 1e-6) {
    return twoDecimals.toFixed(2);
  }
  return String(Number(cleaned.toFixed(4)));
};

interface MutableOwnLevelAccumulator {
  buyPositionCount: number;
  buyPositionVolume: number;
  sellPositionCount: number;
  sellPositionVolume: number;
  limitOrderCount: number;
  stopOrderCount: number;
  stopLimitOrderCount: number;
  otherOrderCount: number;
  buyOrderVolume: number;
  sellOrderVolume: number;
}

const createOwnAccumulator = (): MutableOwnLevelAccumulator => ({
  buyPositionCount: 0,
  buyPositionVolume: 0,
  sellPositionCount: 0,
  sellPositionVolume: 0,
  limitOrderCount: 0,
  stopOrderCount: 0,
  stopLimitOrderCount: 0,
  otherOrderCount: 0,
  buyOrderVolume: 0,
  sellOrderVolume: 0,
});

const resolveSingleOrderKind = (acc: MutableOwnLevelAccumulator): 'LIMIT' | 'STOP' | 'STOP_LIMIT' | 'OTHER' | 'MIXED' => {
  const present: Array<'LIMIT' | 'STOP' | 'STOP_LIMIT' | 'OTHER'> = [];
  if (acc.limitOrderCount > 0) present.push('LIMIT');
  if (acc.stopOrderCount > 0) present.push('STOP');
  if (acc.stopLimitOrderCount > 0) present.push('STOP_LIMIT');
  if (acc.otherOrderCount > 0) present.push('OTHER');
  return present.length === 1 ? present[0] : 'MIXED';
};

const orderTagForKind = (kind: ReturnType<typeof resolveSingleOrderKind>): string => {
  if (kind === 'LIMIT') return 'LMT';
  if (kind === 'STOP') return 'STP';
  if (kind === 'STOP_LIMIT') return 'STL';
  return 'ORD';
};

const orderKindDisplayName = (kind: ReturnType<typeof resolveSingleOrderKind>): string => {
  if (kind === 'LIMIT') return 'Limit';
  if (kind === 'STOP') return 'Stop';
  if (kind === 'STOP_LIMIT') return 'Stop Limit';
  return 'Order';
};

const sideTagFor = (side: DepthOwnSide | null): string => {
  if (side === 'BUY') return 'B';
  if (side === 'SELL') return 'S';
  return 'B/S';
};

/**
 * Indexes the trader's own open positions and active pending orders for `symbol`
 * onto canonical price-level keys so ladder rows can look them up in O(1).
 */
export const buildDepthOwnLevelMap = (
  symbol: string,
  positions: readonly DepthOwnPositionInput[] | null | undefined,
  orders: readonly DepthOwnOrderInput[] | null | undefined,
  digits: number | null,
): Map<string, DepthOwnLevelSummary> => {
  const result = new Map<string, DepthOwnLevelSummary>();
  const targetSymbol = normalizeDepthSymbol(symbol);
  if (!targetSymbol) return result;

  const accumulators = new Map<string, MutableOwnLevelAccumulator>();
  const ensureAcc = (priceKey: string) => {
    let acc = accumulators.get(priceKey);
    if (!acc) {
      acc = createOwnAccumulator();
      accumulators.set(priceKey, acc);
    }
    return acc;
  };

  if (positions) {
    for (let i = 0; i < positions.length; i++) {
      const pos = positions[i];
      if (!pos || normalizeDepthSymbol(pos.symbol) !== targetSymbol) continue;
      const side = String(pos.side ?? '').trim().toUpperCase();
      if (side !== 'BUY' && side !== 'SELL') continue;
      const rawPrice = Number(pos.openPrice ?? pos.open_price ?? pos.price_open ?? 0);
      const rawVolume = Number(pos.volume ?? pos.volume_lots ?? pos.lots ?? pos.quantity ?? 0);
      if (!Number.isFinite(rawPrice) || rawPrice <= 0 || !Number.isFinite(rawVolume) || rawVolume <= 0) continue;
      const priceKey = toDepthLevelPriceKey(rawPrice, digits);
      if (!priceKey) continue;
      const acc = ensureAcc(priceKey);
      if (side === 'BUY') {
        acc.buyPositionCount += 1;
        acc.buyPositionVolume += rawVolume;
      } else {
        acc.sellPositionCount += 1;
        acc.sellPositionVolume += rawVolume;
      }
    }
  }

  if (orders) {
    for (let i = 0; i < orders.length; i++) {
      const ord = orders[i];
      if (!ord || normalizeDepthSymbol(ord.symbol) !== targetSymbol) continue;
      const status = String(ord.status ?? 'PENDING').trim().toUpperCase();
      if (status !== 'PENDING') continue;
      const side = String(ord.side ?? '').trim().toUpperCase();
      if (side !== 'BUY' && side !== 'SELL') continue;
      const rawPrice = Number(
        ord.price !== null && ord.price !== undefined && Number(ord.price) > 0
          ? ord.price
          : (ord.triggerPrice ?? 0),
      );
      const rawVolume = Number(ord.volume ?? 0);
      if (!Number.isFinite(rawPrice) || rawPrice <= 0 || !Number.isFinite(rawVolume) || rawVolume <= 0) continue;
      const priceKey = toDepthLevelPriceKey(rawPrice, digits);
      if (!priceKey) continue;
      const acc = ensureAcc(priceKey);
      const ordType = String(ord.type ?? 'LIMIT').trim().toUpperCase();
      if (ordType === 'LIMIT') acc.limitOrderCount += 1;
      else if (ordType === 'STOP') acc.stopOrderCount += 1;
      else if (ordType === 'STOP_LIMIT') acc.stopLimitOrderCount += 1;
      else acc.otherOrderCount += 1;
      if (side === 'BUY') acc.buyOrderVolume += rawVolume;
      else acc.sellOrderVolume += rawVolume;
    }
  }

  accumulators.forEach((acc, priceKey) => {
    const buyPosVol = stripFloatPrecisionNoise(acc.buyPositionVolume);
    const sellPosVol = stripFloatPrecisionNoise(acc.sellPositionVolume);
    const totalPosVol = stripFloatPrecisionNoise(buyPosVol + sellPosVol);
    const netPositionSide: DepthOwnSide | null =
      buyPosVol > 0 && sellPosVol > 0
        ? 'MIXED'
        : buyPosVol > 0
          ? 'BUY'
          : sellPosVol > 0
            ? 'SELL'
            : null;

    let positionLabel = '';
    let positionTooltip = '';
    if (netPositionSide === 'BUY') {
      const volText = formatDepthLotVolume(buyPosVol);
      positionLabel = `POS B ${volText}`;
      positionTooltip = acc.buyPositionCount > 1
        ? `BUY ${volText} lots (${acc.buyPositionCount})`
        : `BUY ${volText} lots`;
    } else if (netPositionSide === 'SELL') {
      const volText = formatDepthLotVolume(sellPosVol);
      positionLabel = `POS S ${volText}`;
      positionTooltip = acc.sellPositionCount > 1
        ? `SELL ${volText} lots (${acc.sellPositionCount})`
        : `SELL ${volText} lots`;
    } else if (netPositionSide === 'MIXED') {
      const buyText = formatDepthLotVolume(buyPosVol);
      const sellText = formatDepthLotVolume(sellPosVol);
      positionLabel = `POS B/S ${formatDepthLotVolume(totalPosVol)}`;
      positionTooltip = `BUY ${buyText} lots (${acc.buyPositionCount}), SELL ${sellText} lots (${acc.sellPositionCount})`;
    }

    const totalOrderCount =
      acc.limitOrderCount + acc.stopOrderCount + acc.stopLimitOrderCount + acc.otherOrderCount;
    const buyOrdVol = stripFloatPrecisionNoise(acc.buyOrderVolume);
    const sellOrdVol = stripFloatPrecisionNoise(acc.sellOrderVolume);
    const totalOrdVol = stripFloatPrecisionNoise(buyOrdVol + sellOrdVol);
    const orderSide: DepthOwnSide | null =
      buyOrdVol > 0 && sellOrdVol > 0
        ? 'MIXED'
        : buyOrdVol > 0
          ? 'BUY'
          : sellOrdVol > 0
            ? 'SELL'
            : null;

    let orderLabel = '';
    let orderTooltip = '';
    if (orderSide !== null && totalOrderCount > 0) {
      const singleKind = resolveSingleOrderKind(acc);
      orderLabel = `${orderTagForKind(singleKind)} ${sideTagFor(orderSide)} ${formatDepthLotVolume(totalOrdVol)}`;

      if (singleKind !== 'MIXED' && orderSide !== 'MIXED') {
        const sideText = orderSide === 'BUY' ? 'Buy' : 'Sell';
        const volText = formatDepthLotVolume(totalOrdVol);
        orderTooltip = totalOrderCount > 1
          ? `${sideText} ${orderKindDisplayName(singleKind)} ${volText} lots (${totalOrderCount})`
          : `${sideText} ${orderKindDisplayName(singleKind)} ${volText} lots`;
      } else {
        const kindParts: string[] = [];
        if (acc.limitOrderCount > 0) kindParts.push(`${acc.limitOrderCount} Limit`);
        if (acc.stopOrderCount > 0) kindParts.push(`${acc.stopOrderCount} Stop`);
        if (acc.stopLimitOrderCount > 0) kindParts.push(`${acc.stopLimitOrderCount} Stop Limit`);
        if (acc.otherOrderCount > 0) kindParts.push(`${acc.otherOrderCount} Order`);
        const sideParts: string[] = [];
        if (buyOrdVol > 0) sideParts.push(`BUY ${formatDepthLotVolume(buyOrdVol)}`);
        if (sellOrdVol > 0) sideParts.push(`SELL ${formatDepthLotVolume(sellOrdVol)}`);
        orderTooltip = `${totalOrderCount} orders (${kindParts.join(', ')}) — ${sideParts.join(', ')} lots`;
      }
    }

    result.set(priceKey, {
      priceKey,
      buyPositionCount: acc.buyPositionCount,
      buyPositionVolume: buyPosVol,
      sellPositionCount: acc.sellPositionCount,
      sellPositionVolume: sellPosVol,
      totalPositionVolume: totalPosVol,
      netPositionSide,
      positionLabel,
      positionTooltip,
      limitOrderCount: acc.limitOrderCount,
      stopOrderCount: acc.stopOrderCount,
      stopLimitOrderCount: acc.stopLimitOrderCount,
      buyOrderVolume: buyOrdVol,
      sellOrderVolume: sellOrdVol,
      totalOrderCount,
      totalOrderVolume: totalOrdVol,
      orderSide,
      orderLabel,
      orderTooltip,
    });
  });

  return result;
};
