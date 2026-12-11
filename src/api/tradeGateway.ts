import { apiClient } from './client';
import { normalizeAccountMetrics } from '../services/accountMetrics';
import type { Account, Position, Trade } from '../store/useAppStore';
import { API_V2_BASE_URL, RTX5_WS_URL } from '../config/api';
import { debugLog, redactUrlForDebugLog } from '../utils/debugLogging';
import { decodeJwtPayload } from '../utils/jwt';
import { resolvePositionOpenTime } from '../services/tradePositionTime';
import { enrichTradesWithCachedLevels } from '../utils/tradeHistoryLevelCache';
import { normalizeCandleApiQueryParams } from '../utils/candleApi';
import { readBackendNumber } from '../services/backendAccountMetrics';
import { getAccessToken } from '../services/brokerSession';
import { resolveSpecDigits, stripFloatPrecisionNoise } from '../utils/symbolUtils';

export type GatewayAccount = {
  login?: number;
  name?: string;
  currency?: string;
  /** Canonical account-currency display scale from the gateway (0..18). */
  currency_digits?: number;
  leverage?: number;
  group?: string;
  balance?: number;
  credit?: number;
  equity?: number;
  margin?: number;
  used_margin?: number;
  margin_used?: number;
  margin_free?: number;
  free_margin?: number;
  margin_available?: number;
  margin_level?: number;
  marginLevel?: number;
  floating?: number;
  floating_pnl?: number;
  profit?: number;
  unrealized_pl?: number;
  status?: string;
  created_at?: number;
};

export type GatewayPosition = {
  ticket?: number;
  position_id?: number;
  account_login?: number;
  symbol?: string;
  side?: string;
  action?: string | number;
  /** Canonical account-currency display scale from the gateway (0..18). */
  currency_digits?: number;
  volume?: number;
  volume_lots?: number;
  price_open?: number;
  open_price?: number;
  price_current?: number;
  current_price?: number;
  price_sl?: number | null;
  sl?: number | null;
  price_tp?: number | null;
  tp?: number | null;
  profit?: number;
  unrealized_pl?: number;
  unrealizedPnL?: number;
  swap?: number;
  storage?: number;
  commission?: number;
  time_create?: number;
  time_create_msc?: number;
  time_open?: number;
  time_msc?: number;
  time_ms?: number;
  time?: number;
  comment?: string;
  magic?: number;
  digits?: number;
  contract_size?: number;
  contractSize?: number;
  state_version?: string | number;
  state_version_text?: string;
  protection_version?: string | number;
  price_time_msc?: number;
  pnl_available?: boolean;
  margin?: number;
  used_margin?: number;
  margin_available?: boolean;
  hasBackendMargin?: boolean;
  hasBackendProfit?: boolean;
  hasBackendCurrentPrice?: boolean;
};

export type GatewayDeal = {
  ticket?: number;
  deal?: number;
  order_ticket?: number | null;
  order?: number;
  position_ticket?: number;
  position_id?: number;
  position_identifier?: number;
  position?: number;
  account_login?: number;
  symbol?: string;
  side?: string;
  action?: string | number;
  type?: string | number;
  entry?: string | number;
  volume?: number;
  volume_closed?: number;
  price?: number;
  price_position?: number;
  profit?: number;
  swap?: number;
  commission?: number;
  fee?: number;
  magic?: number;
  comment?: string;
  digits?: number;
  contract_size?: number;
  contractSize?: number;
  time?: number;
  time_ms?: number;
  canceled?: boolean;
  canceled_at?: number;
};

export type GatewayClosedPosition = GatewayPosition & {
  price_close?: number;
  reason?: string;
  duration_seconds?: number;
  time_open?: number;
  time_close?: number;
};

export type GatewayOrder = {
  ticket?: number;
  account_login?: number;
  symbol?: string;
  type?: string;
  side?: string;
  volume?: number;
  price?: number;
  price_open?: number;
  open_price?: number;
  price_sl?: number | null;
  price_tp?: number | null;
  status?: string;
  comment?: string;
  time_create?: number;
  time_setup?: number;
  time_done?: number;
  magic?: number;
  digits?: number;
  contract_size?: number;
  contractSize?: number;
};

export type TradeHistoryDataSet = {
  positions: Trade[];
  deals: Trade[];
  orders: Trade[];
  errors: {
    positions: string | null;
    deals: string | null;
    orders: string | null;
  };
};

type DealHistoryRead = { deals: Trade[]; error: string | null };

export type TradeGatewaySnapshot = {
  account: Account | null;
  positions: Position[];
  deals: Trade[];
};

export const getStoredAccountLogin = (): number | null => {
  if (typeof window === 'undefined') return null;

  const candidates = [
    localStorage.getItem('rtx_saved_username'),
    localStorage.getItem('rtx_last_login'),
    localStorage.getItem('account_login'),
  ];

  for (const candidate of candidates) {
    const parsed = Number.parseInt(candidate || '', 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  const token = getAccessToken();
  if (!token) return null;

  // NOTE: this claim is read from an UNVERIFIED token (the client cannot check
  // the signature) and is used only as a best-effort hint. The gateway remains
  // the sole authority for which account a token may act on.
  const payload = decodeJwtPayload(token);
  if (!payload) return null;
  const parsed = Number.parseInt(
    String(payload.account_login ?? payload.login ?? ''),
    10
  );
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const toIsoFromSeconds = (value?: number | string | null): string => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  const ms = numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
  return new Date(ms).toISOString();
};

const finiteNumberOrUndefined = (value: unknown): number | undefined => {
  const next = Number(value);
  return Number.isFinite(next) && next > 0 ? next : undefined;
};

const finiteValueOrUndefined = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const next = Number(value);
  return Number.isFinite(next) ? next : undefined;
};

const historyTime = (trade: Trade): number => {
  const parsed = Date.parse(trade.closeTime || trade.openTime || '');
  return Number.isFinite(parsed) ? parsed : 0;
};

const normalizeDealEntryKind = (value: unknown): string => {
  const entry = String(value ?? '').trim().toLowerCase();
  if (entry === '0') return 'entry_in';
  if (entry === '1' || entry === '3') return 'entry_out';
  if (entry === '2') return 'entry_inout';
  return entry;
};

const dealEntryKind = (trade: Trade): string =>
  normalizeDealEntryKind(trade.entry) || String(trade.type ?? '').trim().toLowerCase();

const isEntryInDeal = (trade: Trade): boolean => {
  const entry = dealEntryKind(trade);
  return entry === 'entry_in' || entry === 'in' || entry.endsWith('_in');
};

const isEntryOutDeal = (trade: Trade): boolean => {
  const entry = dealEntryKind(trade);
  return (
    entry === 'entry_out' ||
    entry === 'out' ||
    entry === 'entry_out_by' ||
    entry === 'out_by' ||
    entry.endsWith('_out')
  );
};

const isEntryInOutDeal = (trade: Trade): boolean => {
  const entry = dealEntryKind(trade);
  return entry === 'entry_inout' || entry === 'inout' || entry.endsWith('_inout');
};

const isClosedHistoryTrade = (trade: Trade): boolean => {
  const status = String(trade.status ?? '').toLowerCase();
  const type = String(trade.type ?? '').toLowerCase();
  return (
    status === 'closed' ||
    type === 'closed' ||
    type === 'closed_position' ||
    isEntryOutDeal(trade) ||
    isEntryInOutDeal(trade)
  );
};

const historyPositionKey = (trade: Trade): string | null => {
  const positionId = finiteNumberOrUndefined(trade.positionId);
  if (positionId) return `${trade.symbol}:position:${positionId}`;

  const looksLikePositionRow = trade.type === 'closed_position' || trade.type === 'closed';
  if (looksLikePositionRow && finiteNumberOrUndefined(trade.id)) {
    return `${trade.symbol}:position:${trade.id}`;
  }

  return null;
};

const sortDealsChronologically = (deals: Trade[]): Trade[] =>
  deals
    .map((deal, index) => ({ deal, index }))
    .sort((a, b) => historyTime(a.deal) - historyTime(b.deal) || a.index - b.index)
    .map(({ deal }) => deal);

const asStandaloneClosedDeal = (deal: Trade): Trade => ({
  ...deal,
  status: 'closed',
  historySource: 'deal',
});

const oppositeDealSide = (side: unknown): string => {
  const upper = String(side ?? '').trim().toUpperCase();
  if (upper === 'BUY') return 'SELL';
  if (upper === 'SELL') return 'BUY';
  return upper;
};

type DealWithReversalMetadata = Trade & {
  volumeClosed?: number;
  pricePosition?: number;
  positionIdentifier?: number;
  priorPositionTicket?: number;
};

const synthesizeOpeningDealFromClosingInOut = (closingDeal: DealWithReversalMetadata): DealWithReversalMetadata | null => {
  if (!isEntryInOutDeal(closingDeal)) return null;
  const side = oppositeDealSide(closingDeal.side);
  const pricePosition = finiteNumberOrUndefined(closingDeal.pricePosition) ?? 0;
  const closedVol = finiteNumberOrUndefined(closingDeal.volumeClosed);
  return {
    ...closingDeal,
    entry: 'entry_in',
    type: 'entry_in',
    side,
    volume: closedVol && closedVol <= Number(closingDeal.volume || 0) ? closedVol : closingDeal.volume,
    openPrice: stripFloatPrecisionNoise(pricePosition),
    closePrice: stripFloatPrecisionNoise(pricePosition),
    profit: 0,
    commission: 0,
    swap: 0,
    fee: 0,
  };
};

const buildClosedDealHistoryTrade = (groupDeals: Trade[], id: number): Trade | null => {
  const sorted = sortDealsChronologically(groupDeals);
  const openingDeals = sorted.filter(isEntryInDeal);
  const firstInOut = sorted.find(isEntryInOutDeal) as DealWithReversalMetadata | undefined;
  const openingDeal = openingDeals[0] ?? (firstInOut ? synthesizeOpeningDealFromClosingInOut(firstInOut) : undefined);
  const closingDeals = sorted.filter((deal) => isEntryOutDeal(deal) || isEntryInOutDeal(deal));
  const closingDeal = closingDeals.at(-1);
  if (!openingDeal || !closingDeal) return null;

  const weightedPrice = (deals: Trade[], field: 'openPrice' | 'closePrice'): number | undefined => {
    let weightedTotal = 0;
    let totalVolume = 0;
    for (const deal of deals) {
      const volume = Number(deal.volume);
      const price = Number(deal[field] ?? deal.openPrice);
      if (!Number.isFinite(volume) || volume <= 0 || !Number.isFinite(price) || price <= 0) continue;
      weightedTotal += price * volume;
      totalVolume += volume;
    }
    return totalVolume > 0 ? weightedTotal / totalVolume : undefined;
  };

  const profit = sorted.reduce((sum, deal) => sum + (deal.canceled === true ? 0 : Number(deal.profit ?? 0)), 0);
  const commission = sorted.reduce((sum, deal) => sum + Number(deal.commission ?? 0), 0);
  const swap = sorted.reduce((sum, deal) => sum + Number(deal.swap ?? 0), 0);
  const fee = sorted.reduce((sum, deal) => sum + Number(deal.fee ?? 0), 0);
  const closedVolume = closingDeals.reduce((sum, deal) => {
    const meta = deal as DealWithReversalMetadata;
    const volClosed = isEntryInOutDeal(deal)
      ? finiteNumberOrUndefined(meta.volumeClosed)
      : undefined;
    const rawVol = Number(deal.volume ?? 0);
    return sum + (volClosed && volClosed <= rawVol ? volClosed : rawVol);
  }, 0);
  const comment = [...sorted].reverse().find((deal) => String(deal.comment ?? '').trim())?.comment;
  const magicNumber = openingDeal.magicNumber ?? closingDeal.magicNumber;
  const contractSize = openingDeal.contractSize ?? closingDeal.contractSize;

  return {
    ...openingDeal,
    id,
    type: 'closed',
    status: 'closed',
    side: openingDeal.side || oppositeDealSide(closingDeal.side) || '',
    volume: closedVolume || openingDeal.volume || closingDeal.volume || 0,
    openPrice: stripFloatPrecisionNoise(weightedPrice(openingDeals.length > 0 ? openingDeals : [openingDeal], 'openPrice') ?? openingDeal.openPrice),
    closePrice: stripFloatPrecisionNoise((weightedPrice(closingDeals, 'closePrice') ?? closingDeal.closePrice ?? closingDeal.openPrice) as number),
    openTime: openingDeal.openTime,
    closeTime: closingDeal.closeTime || closingDeal.openTime,
    profit,
    commission,
    swap,
    ...(fee !== 0 ? { fee } : {}),
    ...(comment ? { comment } : {}),
    ...(magicNumber === undefined ? {} : { magicNumber }),
    ...(contractSize === undefined ? {} : { contractSize }),
    ...(resolveSpecDigits(openingDeal.digits, closingDeal.digits) !== null
      ? { digits: resolveSpecDigits(openingDeal.digits, closingDeal.digits)! }
      : {}),
    historySource: 'deal',
  };
};

const normalizedTradeSymbol = (trade: Trade): string =>
  String(trade.symbol ?? '').trim().toUpperCase();

const areOppositeExecutionSides = (openingDeal: Trade, closingDeal: Trade): boolean => {
  const openingSide = String(openingDeal.side ?? '').trim().toUpperCase();
  const closingSide = String(closingDeal.side ?? '').trim().toUpperCase();
  return (
    (openingSide === 'BUY' && closingSide === 'SELL') ||
    (openingSide === 'SELL' && closingSide === 'BUY')
  );
};

const isCompatibleUnkeyedDealPair = (openingDeal: Trade, closingDeal: Trade): boolean => {
  const openingSymbol = normalizedTradeSymbol(openingDeal);
  const closingSymbol = normalizedTradeSymbol(closingDeal);
  const openingTime = historyTime(openingDeal);
  const closingTime = historyTime(closingDeal);
  const openingVolume = Number(openingDeal.volume);
  const closingVolume = Number(closingDeal.volume);

  return (
    openingSymbol.length > 0 &&
    openingSymbol === closingSymbol &&
    areOppositeExecutionSides(openingDeal, closingDeal) &&
    openingTime > 0 &&
    closingTime > 0 &&
    openingTime <= closingTime &&
    Number.isFinite(openingVolume) &&
    Number.isFinite(closingVolume) &&
    openingVolume > 0 &&
    closingVolume > 0 &&
    openingVolume + 1e-12 >= closingVolume
  );
};

export const collapseDealHistory = (deals: Trade[]): Trade[] => {
  const explicitPositionGroups = new Map<string, Trade[]>();
  const unkeyedEntryDeals: Trade[] = [];
  const closedHistory: Trade[] = [];

  // Split ENTRY_INOUT deals that both close a prior netting position (volume_closed)
  // and open a reversed exposure (volume - volume_closed) so each leg collapses cleanly.
  const chronologicalDeals = sortDealsChronologically(deals) as DealWithReversalMetadata[];
  const followupTicketsByPriorId = new Map<number, number[]>();
  for (const deal of chronologicalDeals) {
    if (isEntryInOutDeal(deal)) continue;
    const priorId = finiteNumberOrUndefined(deal.positionIdentifier);
    const currentId = finiteNumberOrUndefined(deal.positionId);
    if (priorId && currentId && priorId !== currentId) {
      const queue = followupTicketsByPriorId.get(priorId) ?? [];
      if (!queue.includes(currentId)) queue.push(currentId);
      followupTicketsByPriorId.set(priorId, queue);
    }
  }

  const expandedDeals: DealWithReversalMetadata[] = [];
  for (const deal of chronologicalDeals) {
    if (!isEntryInOutDeal(deal)) {
      expandedDeals.push(deal);
      continue;
    }
    const totalVol = Number(deal.volume ?? 0);
    const closedVol = finiteNumberOrUndefined(deal.volumeClosed);
    const reopenedVol = closedVol && closedVol > 0 && totalVol > closedVol + 1e-9
      ? stripFloatPrecisionNoise(totalVol - closedVol)
      : 0;
    const rawPosId = finiteNumberOrUndefined(deal.positionId);
    const priorKeyId = finiteNumberOrUndefined(deal.positionIdentifier) ?? rawPosId;
    const orderTicket = finiteNumberOrUndefined(deal.orderTicket);
    let newPositionTicket = rawPosId;
    if (priorKeyId && rawPosId === priorKeyId) {
      const candidates = followupTicketsByPriorId.get(priorKeyId);
      if (orderTicket && orderTicket !== priorKeyId) {
        newPositionTicket = orderTicket;
        if (candidates) {
          const idx = candidates.indexOf(orderTicket);
          if (idx !== -1) candidates.splice(idx, 1);
        }
      } else if (candidates && candidates.length > 0) {
        newPositionTicket = candidates.shift();
      }
    }

    expandedDeals.push({
      ...deal,
      ...(priorKeyId ? { positionId: priorKeyId } : {}),
      ...(closedVol && closedVol > 0 && closedVol <= totalVol ? { volume: closedVol } : {}),
    });

    if (reopenedVol > 0) {
      expandedDeals.push({
        ...deal,
        entry: 'entry_in',
        type: 'entry_in',
        volume: reopenedVol,
        profit: 0,
        commission: 0,
        swap: 0,
        fee: 0,
        ...(newPositionTicket ? { positionId: newPositionTicket } : {}),
      });
    }
  }

  for (const deal of expandedDeals) {
    const isMtEntry = isEntryInDeal(deal) || isEntryOutDeal(deal) || isEntryInOutDeal(deal);
    const positionId = finiteNumberOrUndefined(deal.positionId);

    if (isMtEntry && positionId) {
      const key = `${deal.symbol}:position:${positionId}`;
      const existing = explicitPositionGroups.get(key) ?? [];
      existing.push(deal);
      explicitPositionGroups.set(key, existing);
      continue;
    }

    if (isMtEntry) {
      unkeyedEntryDeals.push(deal);
      continue;
    }

    closedHistory.push(deal);
  }

  for (const groupDeals of explicitPositionGroups.values()) {
    const sortedGroup = sortDealsChronologically(groupDeals);
    const openingLegs = sortedGroup.filter(isEntryInDeal);
    const closingLegs = sortedGroup.filter((d) => isEntryOutDeal(d) || isEntryInOutDeal(d));
    const positionId = finiteNumberOrUndefined(sortedGroup[0]?.positionId);

    // If a Netting lifecycle kept multiple reversal epochs under one shared positionId,
    // split them chronologically whenever an entry_inout completes an epoch before a later open.
    const inOutIndices = sortedGroup.reduce<number[]>((acc, d, idx) => {
      if (isEntryInOutDeal(d)) acc.push(idx);
      return acc;
    }, []);
    if (inOutIndices.length > 0 && (inOutIndices.length > 1 || (closingLegs.length > 1 && openingLegs.length > 1))) {
      let start = 0;
      for (const idx of inOutIndices) {
        const segment = sortedGroup.slice(start, idx + 1);
        const segId = finiteNumberOrUndefined((segment[0] as DealWithReversalMetadata | undefined)?.positionId)
          ?? positionId
          ?? segment[0]?.id;
        const collapsed = segId ? buildClosedDealHistoryTrade(segment, segId) : null;
        if (collapsed) closedHistory.push(collapsed);
        start = idx + 1;
      }
      if (start < sortedGroup.length) {
        const tail = sortedGroup.slice(start);
        const tailPosId = finiteNumberOrUndefined((tail.at(-1) as DealWithReversalMetadata | undefined)?.positionId)
          ?? positionId
          ?? tail[0]?.id;
        const collapsed = tailPosId ? buildClosedDealHistoryTrade(tail, tailPosId) : null;
        if (collapsed) closedHistory.push(collapsed);
      }
      continue;
    }

    const collapsed = positionId
      ? buildClosedDealHistoryTrade(groupDeals, positionId)
      : null;

    if (collapsed) {
      closedHistory.push(collapsed);
      continue;
    }

    for (const closingDeal of groupDeals.filter(isEntryOutDeal)) {
      closedHistory.push(asStandaloneClosedDeal(closingDeal));
    }
  }

  const unmatchedOpenings: Trade[] = [];
  for (const deal of sortDealsChronologically(unkeyedEntryDeals)) {
    if (isEntryInOutDeal(deal)) {
      const collapsed = buildClosedDealHistoryTrade([deal], deal.id);
      if (collapsed) closedHistory.push(collapsed);
      continue;
    }

    if (isEntryInDeal(deal)) {
      unmatchedOpenings.push(deal);
      continue;
    }

    if (!isEntryOutDeal(deal)) continue;

    let openingIndex = -1;
    for (let index = unmatchedOpenings.length - 1; index >= 0; index -= 1) {
      if (isCompatibleUnkeyedDealPair(unmatchedOpenings[index], deal)) {
        openingIndex = index;
        break;
      }
    }

    if (openingIndex < 0) {
      closedHistory.push(asStandaloneClosedDeal(deal));
      continue;
    }

    const [openingDeal] = unmatchedOpenings.splice(openingIndex, 1);
    const collapsed = buildClosedDealHistoryTrade([openingDeal, deal], openingDeal.id);
    if (collapsed) closedHistory.push(collapsed);
  }

  return closedHistory;
};

// REST account snapshots may omit fields. `partial` preserves the previous
// value for anything absent instead of reporting it as an unavailable zero,
// and cannot roll a value back because it only ever fills gaps.
export const normalizeAccount = (raw: GatewayAccount, previous?: Account | null): Account =>
  normalizeAccountMetrics(raw, previous, { partial: true });

type GatewayPositionInput = GatewayPosition & {
  id?: number | string;
  quantity?: number;
  openPrice?: number;
  entryPrice?: number;
  chartEntryPrice?: number;
  price?: number;
  currentPrice?: number;
  livePrice?: number;
  unrealized_pnl?: number;
};

export const normalizePosition = (raw: GatewayPosition): Position => {
  const input = raw as GatewayPositionInput & { lots?: unknown };
  const side = String(raw.side ?? raw.action ?? '').toLowerCase();
  const volume = Number(raw.volume_lots ?? input.lots ?? raw.volume ?? input.quantity ?? 0);
  const openPrice = stripFloatPrecisionNoise(Number(raw.price_open ?? raw.open_price ?? input.openPrice ?? input.entryPrice ?? input.chartEntryPrice ?? input.price ?? 0));
  const backendCurrentPrice = readBackendNumber(raw.price_current ?? raw.current_price ?? input.currentPrice ?? input.livePrice);
  const backendProfit = readBackendNumber(raw.profit ?? input.unrealized_pl ?? input.unrealized_pnl ?? input.unrealizedPnL);
  const backendMargin = readBackendNumber(raw.margin ?? raw.used_margin);
  const hasBackendCurrentPrice = raw.pnl_available !== false && raw.hasBackendCurrentPrice !== false && backendCurrentPrice !== undefined;
  const hasBackendProfit = raw.pnl_available !== false && raw.hasBackendProfit !== false && backendProfit !== undefined;
  const hasBackendMargin = raw.hasBackendMargin !== false && raw.margin_available !== false && backendMargin !== undefined && backendMargin >= 0;
  const currentPrice = hasBackendCurrentPrice ? stripFloatPrecisionNoise(backendCurrentPrice) : 0;
  const profit = hasBackendProfit ? backendProfit : 0;
  const openTime = resolvePositionOpenTime(raw);
  const sl = stripFloatPrecisionNoise(Number(raw.price_sl ?? raw.sl ?? 0));
  const tp = stripFloatPrecisionNoise(Number(raw.price_tp ?? raw.tp ?? 0));
  const digits = resolveSpecDigits(raw.digits);
  return {
    ...raw,
    id: Number((raw as { position_ticket?: unknown }).position_ticket ?? raw.ticket ?? input.id ?? raw.position_id ?? 0),
    state_version: raw.state_version_text ?? raw.state_version,
    protection_version: raw.protection_version,
    price_time_msc: raw.price_time_msc,
    symbol: (raw.symbol ?? '').toUpperCase(),
    side: side.includes('sell') || side === '1' ? 'SELL' : 'BUY',
    volume,
    volume_lots: volume,
    lots: volume,
    openPrice,
    currentPrice,
    hasBackendCurrentPrice,
    hasBackendProfit,
    ...(digits !== null ? { digits } : {}),
    ...(hasBackendMargin ? {
      margin: backendMargin,
      used_margin: backendMargin,
      margin_available: true,
      hasBackendMargin: true,
    } : (raw.margin_available === false || raw.hasBackendMargin === false ? {
      margin_available: false,
      hasBackendMargin: false,
    } : {})),
    openTime,
    sl,
    tp,
    swap: Number(raw.swap ?? raw.storage ?? 0),
    commission: Number(raw.commission ?? 0),
    unrealizedPnL: profit,
    comment: raw.comment ?? '',
    open_price: openPrice,
    price_open: openPrice,
    current_price: currentPrice,
    price_current: currentPrice,
    time_create: openTime,
    open_time: openTime,
    time: openTime,
    profit: hasBackendProfit ? profit : undefined,
    quantity: volume,
  };
};

export const normalizeDeal = (raw: GatewayDeal, index = 0): Trade => {
  const action = String(raw.action ?? raw.type ?? '').trim().toLowerCase();
  const normalizedAction = action.replace(/^deal_(?:type_)?/, '').replace(/[\s-]+/g, '_');
  const rawSide = String(raw.side ?? '').trim().toLowerCase();
  const entry = normalizeDealEntryKind(raw.entry);
  const canceled = raw.canceled === true
    || normalizedAction === 'buy_canceled'
    || normalizedAction === 'sell_canceled'
    || action === '13'
    || action === '14';
  const isSell = rawSide.includes('sell') || action.includes('sell') || action === '1' || action === '14';
  const isBuy = !isSell && (rawSide.includes('buy') || action.includes('buy') || action === '0' || action === '13');
  const side = isSell ? 'SELL' : isBuy ? 'BUY' : action.toUpperCase();
  const dealType = canceled
    ? (isSell ? 'sell_canceled' : isBuy ? 'buy_canceled' : (action || 'canceled'))
    : action;
  const canceledAt = finiteNumberOrUndefined(raw.canceled_at);
  const time = raw.time_ms ?? raw.time;
  const dealTicket = finiteNumberOrUndefined(raw.ticket ?? raw.deal ?? index);
  const positionId = finiteNumberOrUndefined(raw.position_ticket ?? raw.position_id ?? raw.position);
  const positionIdentifier = finiteNumberOrUndefined(raw.position_identifier ?? raw.position_id);
  const volumeClosed = finiteNumberOrUndefined(raw.volume_closed);
  const pricePosition = finiteNumberOrUndefined(raw.price_position);
  const fee = finiteValueOrUndefined(raw.fee);
  const magicNumber = finiteValueOrUndefined(raw.magic);
  const contractSize = finiteNumberOrUndefined(raw.contract_size ?? raw.contractSize);
  const digits = resolveSpecDigits(raw.digits);
  const comment = String(raw.comment ?? '').trim();
  const dealPrice = stripFloatPrecisionNoise(Number(raw.price ?? 0));
  return {
    id: dealTicket ?? positionId ?? index,
    symbol: raw.symbol ?? '',
    type: entry || action || 'deal',
    side,
    volume: Number(raw.volume ?? 0),
    openPrice: dealPrice,
    closePrice: dealPrice,
    openTime: toIsoFromSeconds(time),
    closeTime: toIsoFromSeconds(time),
    profit: canceled ? 0 : Number(raw.profit ?? 0),
    commission: Number(raw.commission ?? 0),
    swap: Number(raw.swap ?? 0),
    positionId,
    ...(positionIdentifier !== undefined ? { positionIdentifier } : {}),
    ...(volumeClosed !== undefined ? { volumeClosed } : {}),
    ...(pricePosition !== undefined ? { pricePosition } : {}),
    orderTicket: finiteNumberOrUndefined(raw.order_ticket ?? raw.order),
    dealTicket,
    dealType,
    entry: entry || undefined,
    ...(canceled ? { canceled: true } : {}),
    ...(canceledAt === undefined ? {} : { canceledAt }),
    ...(fee === undefined ? {} : { fee }),
    ...(magicNumber === undefined ? {} : { magicNumber }),
    ...(comment ? { comment } : {}),
    ...(contractSize === undefined ? {} : { contractSize }),
    ...(digits !== null ? { digits } : {}),
    historySource: 'deal',
  };
};

export const normalizeClosedPosition = (raw: GatewayClosedPosition, index = 0): Trade => {
  const side = String(raw.side ?? raw.action ?? '').toLowerCase();
  const magicNumber = finiteValueOrUndefined(raw.magic);
  const contractSize = finiteNumberOrUndefined(raw.contract_size ?? raw.contractSize);
  const digits = resolveSpecDigits(raw.digits);
  const comment = String(raw.comment ?? '').trim();
  return {
    id: Number(raw.ticket ?? raw.position_id ?? index),
    symbol: raw.symbol ?? '',
    type: raw.reason ?? 'closed_position',
    side: side.includes('sell') || side === '1' ? 'SELL' : 'BUY',
    volume: Number(raw.volume_lots ?? raw.volume ?? 0),
    openPrice: stripFloatPrecisionNoise(Number(raw.price_open ?? raw.open_price ?? 0)),
    closePrice: stripFloatPrecisionNoise(Number(raw.price_close ?? raw.price_current ?? raw.current_price ?? 0)),
    openTime: toIsoFromSeconds(raw.time_open ?? raw.time_create ?? raw.time_ms ?? raw.time),
    closeTime: toIsoFromSeconds(raw.time_close ?? raw.time_ms ?? raw.time),
    profit: Number(raw.profit ?? 0),
    commission: Number(raw.commission ?? 0),
    swap: Number(raw.swap ?? raw.storage ?? 0),
    sl: stripFloatPrecisionNoise(Number(raw.price_sl ?? raw.sl ?? 0)),
    tp: stripFloatPrecisionNoise(Number(raw.price_tp ?? raw.tp ?? 0)),
    status: 'closed',
    ...(magicNumber === undefined ? {} : { magicNumber }),
    ...(comment ? { comment } : {}),
    ...(contractSize === undefined ? {} : { contractSize }),
    ...(digits !== null ? { digits } : {}),
    historySource: 'closed-position',
  };
};

export const normalizeOrder = (raw: GatewayOrder, index = 0): Trade => {
  const side = String(raw.side ?? raw.type ?? '').toLowerCase();
  const setupTime = raw.time_setup ?? raw.time_create;
  const doneTime = raw.time_done ?? setupTime;
  const ticket = Number(raw.ticket ?? index);
  const orderType = String(raw.type ?? '').trim();
  const magicNumber = finiteValueOrUndefined(raw.magic);
  const contractSize = finiteNumberOrUndefined(raw.contract_size ?? raw.contractSize);
  const digits = resolveSpecDigits(raw.digits);
  const comment = String(raw.comment ?? '').trim();
  const rawStatus = String(raw.status ?? '').trim().toLowerCase();
  const unexecutedTerminal = rawStatus === 'cancelled' || rawStatus === 'canceled' || rawStatus === 'expired' || rawStatus === 'rejected';
  return {
    id: ticket,
    symbol: raw.symbol ?? '',
    type: orderType || raw.status || 'order',
    side: side.includes('sell') ? 'SELL' : side.includes('buy') ? 'BUY' : side.toUpperCase(),
    volume: Number(raw.volume ?? 0),
    openPrice: stripFloatPrecisionNoise(Number(raw.price_open ?? raw.open_price ?? raw.price ?? 0)),
    closePrice: unexecutedTerminal ? 0 : stripFloatPrecisionNoise(Number(raw.price ?? raw.price_open ?? raw.open_price ?? 0)),
    openTime: toIsoFromSeconds(setupTime),
    closeTime: toIsoFromSeconds(doneTime),
    profit: 0,
    commission: 0,
    swap: 0,
    sl: stripFloatPrecisionNoise(Number(raw.price_sl ?? 0)),
    tp: stripFloatPrecisionNoise(Number(raw.price_tp ?? 0)),
    status: raw.status,
    orderTicket: ticket,
    ...(orderType ? { orderType } : {}),
    ...(magicNumber === undefined ? {} : { magicNumber }),
    ...(comment ? { comment } : {}),
    ...(contractSize === undefined ? {} : { contractSize }),
    ...(digits !== null ? { digits } : {}),
    historySource: 'order',
  };
};

const sortHistoryRows = (rows: Trade[]): Trade[] => (
  [...rows]
    .sort((a, b) => historyTime(b) - historyTime(a))
);

/**
 * Collapses a TRUNCATED newest-first deal page (a limited read that returned `limit` rows).
 * The page can miss the entry deals of positions that opened before its oldest row, so a row
 * is only `safe` when the page provably holds the whole position: its entry-in volume equals
 * its exit volume (fully closed, nothing older missing). Standalone exit rows (entry deal not
 * in the page) and partially closed or unbalanced groups are `unverified`; the caller must not
 * store them as history unless it can tie them to a row it already holds.
 */
export const collapseTruncatedDealWindow = (deals: Trade[]): { safe: Trade[]; unverified: Trade[] } => {
  const volumes = new Map<number, { inVol: number; outVol: number }>();
  for (const deal of deals) {
    const positionId = finiteNumberOrUndefined(deal.positionId);
    if (!positionId) continue;
    const entry = volumes.get(positionId) ?? { inVol: 0, outVol: 0 };
    const volume = Number(deal.volume);
    const safeVolume = Number.isFinite(volume) && volume > 0 ? volume : 0;
    if (isEntryInDeal(deal)) entry.inVol += safeVolume;
    else if (isEntryOutDeal(deal)) entry.outVol += safeVolume;
    else if (isEntryInOutDeal(deal)) { entry.inVol += safeVolume; entry.outVol += safeVolume; }
    volumes.set(positionId, entry);
  }
  const safe: Trade[] = [];
  const unverified: Trade[] = [];
  for (const row of collapseDealHistory(deals)) {
    if (row.historySource === 'deal' && isEntryOutDeal(row)) {
      unverified.push(row);
      continue;
    }
    const entry = volumes.get(Number(row.id));
    if (entry) {
      const tolerance = Math.max(1e-9, Math.max(entry.inVol, entry.outVol) * 1e-6);
      if (entry.inVol <= 0 || Math.abs(entry.inVol - entry.outVol) > tolerance) {
        unverified.push(row);
        continue;
      }
    }
    safe.push(row);
  }
  return { safe, unverified };
};

export const buildClosedPositionHistory = (
  closedPositions: Trade[],
  deals: Trade[],
  login: number,
): Trade[] => {
  const dealHistory = collapseDealHistory(deals).filter(isClosedHistoryTrade);
  const closedPositionHistory = closedPositions.filter(isClosedHistoryTrade);
  // Deals remain the frontend source of truth while the broker's closed-
  // position endpoint is being repaired. If both sources become populated,
  // merging them duplicates every closed trade under unrelated identifiers.
  const merged = dealHistory.length > 0 ? dealHistory : closedPositionHistory;
  const seen = new Set<string>();
  const history = merged
    .filter((trade) => {
      const key = historyPositionKey(trade) ?? `${trade.type}:${trade.id}:${trade.openTime}:${trade.closeTime ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return enrichTradesWithCachedLevels(sortHistoryRows(history), login);
};

const historyRequestError = (error: unknown): string => (
  error instanceof Error ? error.message : 'History request failed'
);

type DealProgressListener = (partial: DealHistoryRead) => void;
type DealProgressFlight = {
  latest: DealHistoryRead | null;
  listeners: Set<DealProgressListener>;
};

const settledHistoryReads = new Map<string, unknown>();
const inflightHistoryReads = new Map<string, Promise<unknown>>();
const inflightDealProgress = new Map<string, DealProgressFlight>();
const activeDealPageControllers = new Map<string, AbortController>();
let historyReadGeneration = 0;
// Bumped when settled snapshots go stale (a fill happened) without ending the session: reads that
// started before the bump finish and are delivered, but are not stored as the cached result.
let settledCacheEpoch = 0;

const abortAllDealPageControllers = (): void => {
  activeDealPageControllers.forEach((controller) => {
    if (!controller.signal.aborted) {
      controller.abort(new DOMException('History load superseded', 'AbortError'));
    }
  });
  activeDealPageControllers.clear();
};

// History opens again after startup already read the same deals and closed
// positions. Reuse that result until a fill, close, or explicit refresh.
// Drops settled results (and stops new callers joining older in-flight reads) after an event that
// cannot end the session. In-flight reads are NOT cancelled: unlike clearTradeHistoryRequestCache
// this never bumps historyReadGeneration, so a read in progress still completes for its caller.
export const invalidateSettledTradeHistoryReads = (): void => {
  settledCacheEpoch += 1;
  settledHistoryReads.clear();
  inflightHistoryReads.clear();
  inflightDealProgress.clear();
};

export const clearTradeHistoryRequestCache = (): void => {
  historyReadGeneration += 1;
  settledHistoryReads.clear();
  inflightHistoryReads.clear();
  inflightDealProgress.clear();
  abortAllDealPageControllers();
};

const cachedTradeRead = <T>(key: string, force: boolean, load: () => Promise<T>): Promise<T> => {
  const flightKey = force ? `${key}\u0000force` : key;
  if (!force) {
    if (settledHistoryReads.has(key)) return Promise.resolve(settledHistoryReads.get(key) as T);
    const pending = inflightHistoryReads.get(key);
    if (pending) return pending as Promise<T>;
  } else {
    const pending = inflightHistoryReads.get(flightKey);
    if (pending) return pending as Promise<T>;
  }

  const startedEpoch = settledCacheEpoch;
  const promise = load()
    .then((value) => {
      if (inflightHistoryReads.get(flightKey) === promise && startedEpoch === settledCacheEpoch) {
        settledHistoryReads.set(key, value);
      }
      return value;
    })
    .finally(() => {
      if (inflightHistoryReads.get(flightKey) === promise) inflightHistoryReads.delete(flightKey);
    });
  inflightHistoryReads.set(flightKey, promise);
  return promise;
};

const composeTradeHistoryDataSet = (
  login: number,
  closedResult: PromiseSettledResult<Trade[]>,
  dealsResult: PromiseSettledResult<DealHistoryRead>,
  ordersResult: PromiseSettledResult<Trade[]> | null,
): TradeHistoryDataSet => {
  const closedPositions = closedResult.status === 'fulfilled' ? closedResult.value : [];
  const dealError = dealsResult.status === 'fulfilled' ? dealsResult.value.error : historyRequestError(dealsResult.reason);
  const deals = dealsResult.status === 'fulfilled' ? sortHistoryRows(dealsResult.value.deals) : [];
  const orders = ordersResult?.status === 'fulfilled' ? sortHistoryRows(ordersResult.value) : [];
  const dealPositions = dealsResult.status === 'fulfilled'
    ? buildClosedPositionHistory([], dealsResult.value.deals, login)
    : [];
  const positions = dealPositions.length > 0
    ? dealPositions
    : closedResult.status === 'fulfilled'
      ? buildClosedPositionHistory(closedPositions, [], login)
      : [];

  return {
    positions,
    deals,
    orders,
    errors: {
      positions: dealsResult.status === 'rejected'
        ? closedResult.status === 'fulfilled' && closedPositions.length > 0
          ? `${historyRequestError(dealsResult.reason)}; showing closed-position fallback`
          : historyRequestError(dealsResult.reason)
        : dealError !== null ? dealError
        : dealPositions.length === 0 && closedResult.status === 'rejected'
          ? historyRequestError(closedResult.reason)
        : null,
      deals: dealError,
      orders: ordersResult === null
        ? null
        : ordersResult.status === 'rejected'
          ? historyRequestError(ordersResult.reason)
          : null,
    },
  };
};

const ARRAY_WRAPPER_KEYS = ['data', 'items', 'results'] as const;

const arrayFrom = <T>(data: unknown, key?: string, requireArray = false): T[] => {
  const extract = (value: unknown, depth = 0): T[] | null => {
    if (Array.isArray(value)) return value as T[];
    if (!value || typeof value !== 'object' || depth > ARRAY_WRAPPER_KEYS.length) return null;

    const record = value as Record<string, unknown>;
    if (key && Array.isArray(record[key])) return record[key] as T[];

    for (const wrapperKey of ARRAY_WRAPPER_KEYS) {
      const nested = extract(record[wrapperKey], depth + 1);
      if (nested !== null) return nested;
    }

    return null;
  };

  const rows = extract(data);
  if (rows === null && requireArray) throw new Error('Deal history response is unavailable');
  return rows ?? [];
};

const DEAL_PROGRESS_THROTTLE_MS = 4_000;
const DEAL_PAGE_TRANSIENT_RETRY_DELAYS_MS = [600, 1_500, 3_000] as const;
const MIN_ADAPTIVE_HISTORY_SLICE_SIZE = 125;

const isJsonTruncationError = (caught: unknown): boolean => {
  if (caught instanceof SyntaxError) return true;
  if (!caught || typeof caught !== 'object') return false;
  const message = caught instanceof Error ? caught.message : String((caught as { message?: unknown }).message ?? '');
  return /\bjson\b|unterminated|unexpected end|unexpected token|at position \d+/i.test(message);
};

const isTransientDealPageError = (caught: unknown): boolean => {
  if (isJsonTruncationError(caught)) return true;
  if (!caught || typeof caught !== 'object') return false;
  const status = 'status' in caught ? Number((caught as { status?: unknown }).status) : Number.NaN;
  if (status === 502 || status === 503 || status === 504) return true;
  const message = caught instanceof Error ? caught.message : String((caught as { message?: unknown }).message ?? '');
  return /encrypted binary tcp|bad gateway|service unavailable|gateway timeout|timed out|failed to fetch|network error|load failed/i.test(message);
};

const sleepWithSignal = (ms: number, signal?: AbortSignal): Promise<void> => (
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('History load superseded', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('History load superseded', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  })
);

/** Financial history must include every page, not just the latest 500 deals. */
const loadAllDealPages = async (
  endpoint: string,
  login?: number,
  recentLimit?: number,
  onProgress?: DealProgressListener,
  signal?: AbortSignal,
): Promise<DealHistoryRead> => {
  // recentLimit: background refreshes read one small newest-first page instead of every page.
  const pageSize = recentLimit ?? 500;
  const generation = historyReadGeneration;
  const to = endpoint === '/account/deals' ? Math.floor(Date.now() / 1000) : undefined;
  const normalizedRows: Trade[] = [];
  const seen = new Set<string>();
  const result = (error: string | null): DealHistoryRead => ({ deals: normalizedRows.slice(), error });
  const incomplete = (reason: string) => result(`${reason}; showing ${normalizedRows.length} available deals. Older history records are unavailable.`);
  let lastProgressAt = 0;
  let stickySliceSize = pageSize;
  let jsonTruncationPages = 0;

  const fetchValidatedDealSlice = async (sliceLimit: number, sliceOffset: number): Promise<GatewayDeal[]> => {
    if (generation !== historyReadGeneration || signal?.aborted) {
      throw new Error('History session changed');
    }
    const data = await apiClient.get<GatewayDeal[] | { deals: GatewayDeal[] }>(endpoint, {
      baseUrl: API_V2_BASE_URL,
      params: { limit: sliceLimit, offset: sliceOffset, ...(to === undefined ? {} : { to }) },
      ...(signal ? { signal } : {}),
    });
    if (generation !== historyReadGeneration || signal?.aborted) {
      throw new Error('History session changed');
    }
    const parsed = arrayFrom<GatewayDeal>(data, 'deals', true);
    if (parsed.some(row => !row || typeof row !== 'object'
      || (login && row.account_login !== undefined && Number(row.account_login) !== login))) {
      throw new Error('Invalid account deal history record');
    }
    return parsed;
  };

  for (let offset = 0; offset < 500_000; offset += pageSize) {
    let page: GatewayDeal[];
    let sliceSize = stickySliceSize;
    let truncatedThisPage = false;
    for (let attempt = 0; ; attempt += 1) {
      try {
        // After a Binary TCP chunk truncation error (e.g. 128 KiB = 2 x 64 KiB chunks),
        // step down 500 -> 250 (~93 KiB) -> 125 (~46 KiB, fits in a single 64 KiB frame).
        if (sliceSize < pageSize) {
          const combined: GatewayDeal[] = [];
          for (let subOffset = 0; subOffset < pageSize; subOffset += sliceSize) {
            const want = Math.min(sliceSize, pageSize - subOffset);
            const slice = await fetchValidatedDealSlice(want, offset + subOffset);
            combined.push(...slice);
            if (slice.length < want) break;
          }
          page = combined;
        } else {
          page = await fetchValidatedDealSlice(pageSize, offset);
        }
        break;
      } catch (caught) {
        if (generation !== historyReadGeneration || signal?.aborted) throw caught;
        if (isJsonTruncationError(caught)) {
          if (!truncatedThisPage) {
            truncatedThisPage = true;
            jsonTruncationPages += 1;
          }
          if (sliceSize > MIN_ADAPTIVE_HISTORY_SLICE_SIZE) {
            sliceSize = Math.max(MIN_ADAPTIVE_HISTORY_SLICE_SIZE, Math.floor(sliceSize / 2));
            if (jsonTruncationPages >= 2) {
              stickySliceSize = Math.min(stickySliceSize, sliceSize);
            }
          }
        }
        if (
          attempt < DEAL_PAGE_TRANSIENT_RETRY_DELAYS_MS.length
          && isTransientDealPageError(caught)
        ) {
          await sleepWithSignal(DEAL_PAGE_TRANSIENT_RETRY_DELAYS_MS[attempt], signal);
          continue;
        }
        if (normalizedRows.length === 0) throw caught;
        return incomplete(`Further deal history could not be loaded: ${historyRequestError(caught)}`);
      }
    }
    let added = 0;
    for (const row of page) {
      const identity = String(row.ticket ?? row.deal ?? JSON.stringify(row));
      if (seen.has(identity)) continue;
      seen.add(identity);
      normalizedRows.push(normalizeDeal(row, normalizedRows.length));
      added += 1;
    }
    if (!added && page.length > 0) return incomplete('Broker repeated a history page');
    if (recentLimit !== undefined || page.length < pageSize) return result(null);

    const now = Date.now();
    // Emit page 0 and page 1 immediately so accounts with tens of thousands of deals
    // paint recent history within seconds, then throttle older backfill updates.
    if (onProgress && (offset <= pageSize || now - lastProgressAt >= DEAL_PROGRESS_THROTTLE_MS)) {
      lastProgressAt = now;
      onProgress(result(null));
    }
  }
  return incomplete('Deal history exceeds the supported page limit');
};

export const tradeGatewayApi = {
  getWsUrl(): string {
    return RTX5_WS_URL;
  },

  getHistoryUrl(symbol: string, timeframe = 'H1', count = 500): string {
    const params = new URLSearchParams();
    Object.entries(normalizeCandleApiQueryParams({ timeframe, count })).forEach(([key, value]) => {
      params.set(key, String(value));
    });
    return `${API_V2_BASE_URL}/candles/${encodeURIComponent(symbol)}?${params}`;
  },

  async getAccount(login: number): Promise<Account> {
    const data = await apiClient.get<GatewayAccount>(`/account/${login}`, { baseUrl: API_V2_BASE_URL });
    return normalizeAccount(data);
  },

  async getPositions(login: number): Promise<Position[]> {
    const baseUrl = API_V2_BASE_URL;
    const endpoint = `/positions/${login}`;
    const url = `${baseUrl}${endpoint}`;
    debugLog("Calling Toolbox -> Trade API:", redactUrlForDebugLog(url));
    const data = await apiClient.get<GatewayPosition[] | { positions: GatewayPosition[] }>(
      endpoint,
      {
        baseUrl,
        params: { offset: 0 },
        headers: {
          accept: 'application/json',
        },
      }
    );
    return arrayFrom<GatewayPosition>(data, 'positions').map(normalizePosition);
  },

  async getDeals(login?: number, options?: { force?: boolean; limit?: number }): Promise<Trade[]> {
    return (await this.getDealHistory(login, options)).deals;
  },

  async getDealHistory(login?: number, options?: {
    force?: boolean;
    limit?: number;
    onProgress?: DealProgressListener;
  }): Promise<DealHistoryRead> {
    // The trader route supports limit/offset; the legacy login route on some
    // brokers always repeats its latest 500 rows. JWT claims select a route
    // only; the server authorizes it and each returned account is validated.
    const payload = decodeJwtPayload(getAccessToken());
    const tokenLogin = readBackendNumber(payload?.account_login ?? payload?.login);
    const ownAccount = login === undefined || tokenLogin === login;
    const endpoint = ownAccount ? '/account/deals' : `/deals/${login}`;
    const recentLimit = options?.limit;
    const force = options?.force === true;
    const onProgress = options?.onProgress;
    const cacheKey = `deals:${login ?? 'session'}${recentLimit === undefined ? '' : `:limit${recentLimit}`}`;
    const flightKey = force ? `${cacheKey}\u0000force` : cacheKey;

    if (!force && settledHistoryReads.has(cacheKey)) {
      return Promise.resolve(settledHistoryReads.get(cacheKey) as DealHistoryRead);
    }

    let progressFlight = inflightDealProgress.get(flightKey);
    const ownsProgressFlight = !progressFlight;
    if (!progressFlight) {
      progressFlight = { latest: null, listeners: new Set() };
      inflightDealProgress.set(flightKey, progressFlight);
    }
    if (onProgress) {
      progressFlight.listeners.add(onProgress);
      if (progressFlight.latest) {
        onProgress(progressFlight.latest);
      }
    }

    const activeProgressFlight = progressFlight;
    const emitProgress: DealProgressListener = (partial) => {
      if (inflightDealProgress.get(flightKey) !== activeProgressFlight) return;
      activeProgressFlight.latest = partial;
      activeProgressFlight.listeners.forEach((listener) => listener(partial));
    };

    const promise = cachedTradeRead(cacheKey, force, async () => {
      // Cancel any superseded full deal-pagination loop for this account so live refreshes
      // or manual Refresh clicks never pile up multiple concurrent 100+ page loops.
      let loopController: AbortController | undefined;
      if (recentLimit === undefined) {
        const previous = activeDealPageControllers.get(cacheKey);
        if (previous && !previous.signal.aborted) {
          previous.abort(new DOMException('History load superseded', 'AbortError'));
        }
        loopController = new AbortController();
        activeDealPageControllers.set(cacheKey, loopController);
      }
      try {
        return await loadAllDealPages(endpoint, login, recentLimit, emitProgress, loopController?.signal);
      } catch (caught) {
        const status = caught && typeof caught === 'object' && 'status' in caught ? Number(caught.status) : null;
        if (!ownAccount || !login || (status !== 404 && status !== 501)) throw caught;
        return loadAllDealPages(`/deals/${login}`, login, recentLimit, emitProgress, loopController?.signal);
      } finally {
        if (loopController && activeDealPageControllers.get(cacheKey) === loopController) {
          activeDealPageControllers.delete(cacheKey);
        }
      }
    });

    return promise.finally(() => {
      if (onProgress) activeProgressFlight.listeners.delete(onProgress);
      if (ownsProgressFlight && inflightDealProgress.get(flightKey) === activeProgressFlight) {
        inflightDealProgress.delete(flightKey);
      }
    });
  },

  async getClosedPositions(login: number, options?: { force?: boolean; limit?: number }): Promise<Trade[]> {
    const limit = options?.limit ?? 500;
    return cachedTradeRead(`closed:${login}${options?.limit === undefined ? '' : `:limit${limit}`}`, options?.force === true, async () => {
      const data = await apiClient.get<GatewayClosedPosition[] | { positions: GatewayClosedPosition[] }>(
        `/positions/${login}/history`,
        { baseUrl: API_V2_BASE_URL, params: { limit, offset: 0 } }
      );
      return arrayFrom<GatewayClosedPosition>(data, 'positions').map(normalizeClosedPosition);
    });
  },

  async getOrders(login?: number, options?: { force?: boolean }): Promise<Trade[]> {
    const endpoint = login ? `/orders/${login}` : '/account/orders';
    return cachedTradeRead(`orders:${login ?? 'session'}`, options?.force === true, async () => {
      const pageSize = 500;
      const generation = historyReadGeneration;
      let sliceSize = pageSize;
      for (let attempt = 0; ; attempt += 1) {
        try {
          if (sliceSize < pageSize) {
            const combined: GatewayOrder[] = [];
            for (let subOffset = 0; subOffset < pageSize; subOffset += sliceSize) {
              const want = Math.min(sliceSize, pageSize - subOffset);
              const data = await apiClient.get<GatewayOrder[] | { orders: GatewayOrder[] }>(endpoint, {
                baseUrl: API_V2_BASE_URL,
                params: { limit: want, offset: subOffset },
              });
              if (generation !== historyReadGeneration) throw new Error('History session changed');
              const slice = arrayFrom<GatewayOrder>(data, 'orders');
              combined.push(...slice);
              if (slice.length < want) break;
            }
            return combined.map(normalizeOrder);
          }
          const data = await apiClient.get<GatewayOrder[] | { orders: GatewayOrder[] }>(endpoint, {
            baseUrl: API_V2_BASE_URL,
            params: { limit: pageSize, offset: 0 },
          });
          return arrayFrom<GatewayOrder>(data, 'orders').map(normalizeOrder);
        } catch (caught) {
          if (generation !== historyReadGeneration) throw caught;
          if (isJsonTruncationError(caught) && sliceSize > MIN_ADAPTIVE_HISTORY_SLICE_SIZE) {
            sliceSize = Math.max(MIN_ADAPTIVE_HISTORY_SLICE_SIZE, Math.floor(sliceSize / 2));
          }
          if (
            attempt < DEAL_PAGE_TRANSIENT_RETRY_DELAYS_MS.length
            && isTransientDealPageError(caught)
          ) {
            await sleepWithSignal(DEAL_PAGE_TRANSIENT_RETRY_DELAYS_MS[attempt]);
            continue;
          }
          throw caught;
        }
      }
    });
  },

  async getOrderHistory(login: number): Promise<Trade[]> {
    const closedPromise = this.getClosedPositions(login).catch(() => []);
    const deals = await this.getDeals(login);
    const dealHistory = buildClosedPositionHistory([], deals, login);
    if (dealHistory.length > 0) return dealHistory;
    return buildClosedPositionHistory(await closedPromise, deals, login);
  },

  async getHistoryDataSet(login: number, options?: {
    force?: boolean;
    onPartial?: (data: TradeHistoryDataSet, meta?: { dealsPending?: boolean; ordersPending?: boolean }) => void;
  }): Promise<TradeHistoryDataSet> {
    const force = options?.force === true;
    const onPartial = options?.onPartial;
    let settledClosed: PromiseSettledResult<Trade[]> | null = null;
    let settledDeals: PromiseSettledResult<DealHistoryRead> | null = null;
    let settledOrders: PromiseSettledResult<Trade[]> | null = null;
    let latestPartialDeals: DealHistoryRead | null = null;

    const emitPartial = () => {
      if (!onPartial) return;
      const dealsForPartial: PromiseSettledResult<DealHistoryRead> | null = settledDeals
        ?? (latestPartialDeals ? { status: 'fulfilled', value: latestPartialDeals } : null);
      if (!dealsForPartial && !settledOrders) return;
      const closedForPartial: PromiseSettledResult<Trade[]> = settledClosed ?? { status: 'fulfilled', value: [] };
      const effectiveDeals: PromiseSettledResult<DealHistoryRead> = dealsForPartial ?? {
        status: 'fulfilled',
        value: { deals: [], error: null },
      };
      onPartial(
        composeTradeHistoryDataSet(login, closedForPartial, effectiveDeals, settledOrders),
        {
          dealsPending: settledDeals === null,
          ordersPending: settledOrders === null,
        },
      );
    };

    // Start every source before waiting so all three endpoints overlap in flight.
    const closedPromise = this.getClosedPositions(login, { force }).then(
      (value): PromiseSettledResult<Trade[]> => {
        settledClosed = { status: 'fulfilled', value };
        return settledClosed;
      },
      (reason): PromiseSettledResult<Trade[]> => {
        settledClosed = { status: 'rejected', reason };
        return settledClosed;
      },
    );
    const dealsPromise = this.getDealHistory(login, {
      force,
      onProgress: (partial) => {
        latestPartialDeals = partial;
        emitPartial();
      },
    }).then(
      (value): PromiseSettledResult<DealHistoryRead> => {
        settledDeals = { status: 'fulfilled', value };
        return settledDeals;
      },
      (reason): PromiseSettledResult<DealHistoryRead> => {
        settledDeals = { status: 'rejected', reason };
        return settledDeals;
      },
    );
    const ordersPromise = this.getOrders(login, { force }).then(
      (value): PromiseSettledResult<Trade[]> => {
        settledOrders = { status: 'fulfilled', value };
        // Surface orders immediately while deals are still loading/paginating.
        if (settledDeals === null) {
          emitPartial();
        }
        return settledOrders;
      },
      (reason): PromiseSettledResult<Trade[]> => {
        settledOrders = { status: 'rejected', reason };
        if (settledDeals === null) {
          emitPartial();
        }
        return settledOrders;
      },
    );

    const dealsResult = await dealsPromise;
    const dealsHavePositions = dealsResult.status === 'fulfilled'
      && buildClosedPositionHistory([], dealsResult.value.deals, login).length > 0;
    // Closed-position history is only a fallback when deals fail or produce no closed rows.
    // Never block history behind a slow/broken /positions/:login/history endpoint once deals
    // have already provided the authoritative closed-position history.
    const closedResult: PromiseSettledResult<Trade[]> = dealsHavePositions
      ? (settledClosed ?? { status: 'fulfilled', value: [] })
      : await closedPromise;

    if (settledOrders === null) {
      onPartial?.(
        composeTradeHistoryDataSet(login, closedResult, dealsResult, null),
        { dealsPending: false, ordersPending: true },
      );
    }
    const ordersResult = await ordersPromise;
    return composeTradeHistoryDataSet(login, closedResult, dealsResult, ordersResult);
  },

  async getBalanceHistory(login: number, limit = 10, offset = 0) {
    return apiClient.get<Record<string, unknown>[]>(`/accounts/${login}/history`, {
      baseUrl: API_V2_BASE_URL,
      params: { limit, offset },
    });
  },

  async updateAccount() {
    throw new Error('Account updates are not supported by the trade-facing API contract');
  },
};
