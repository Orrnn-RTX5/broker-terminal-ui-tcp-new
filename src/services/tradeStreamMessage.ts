export const BINARY_TRADE_EVENT_KIND_PREFIX: Readonly<Record<number, string>> = {
  1: 'positions',
  2: 'orders',
  3: 'account',
  4: 'metrics',
  5: 'deals',
  6: 'state',
};

export interface BinaryTradeEventChannelInput {
  channel?: string | null;
  accountLogin?: number | null;
  eventKind?: number | null;
}

const BINARY_TAB_ID_GLOBAL_KEY = '__rtx5BinaryTabId';

const createBinaryTabId = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

/** Returns the per-tab module-scoped identifier shared across binary TCP stream & order requests. */
export const getBinaryTabId = (): string => {
  const bag = globalThis as Record<string, unknown>;
  const existing = bag[BINARY_TAB_ID_GLOBAL_KEY];
  if (typeof existing === 'string' && existing) {
    return existing;
  }
  const next = createBinaryTabId();
  bag[BINARY_TAB_ID_GLOBAL_KEY] = next;
  return next;
};

/** Per-tab module-scoped identifier for multi-tab binary TCP stream/order isolation. */
export const BINARY_TAB_ID: string = getBinaryTabId();

/**
 * Normalizes broker trade stream channel names (`rtx5.` prefix, plural/singular aliases,
 * `pending_orders.*` -> `orders.*`, `accounts.*` -> `account.*`, `trades.*` -> `state.*`,
 * and multi-segment `<prefix>.<broker>.<login>` -> `<prefix>.<login>`).
 */
export const normalizeTradeChannelName = (
  rawChannelValue: string | null | undefined,
  fallbackLogin?: number | null,
): string => {
  const rawChannel = typeof rawChannelValue === 'string' ? rawChannelValue.trim() : '';
  const loginSuffix = typeof fallbackLogin === 'number' && Number.isSafeInteger(fallbackLogin) && fallbackLogin > 0
    ? String(fallbackLogin)
    : '';
  if (!rawChannel) return '';

  const cleaned = rawChannel.toLowerCase().startsWith('rtx5.')
    ? rawChannel.slice('rtx5.'.length).trim()
    : rawChannel;
  const dotIndex = cleaned.indexOf('.');
  const prefix = (dotIndex >= 0 ? cleaned.slice(0, dotIndex) : cleaned).toLowerCase();
  const rest = dotIndex >= 0 ? cleaned.slice(dotIndex + 1).trim() : '';
  const lastSegment = rest.includes('.') ? rest.slice(rest.lastIndexOf('.') + 1).trim() : rest;
  const resolvedLogin = lastSegment || loginSuffix;

  if (prefix === 'positions' || prefix === 'position') {
    return resolvedLogin ? `positions.${resolvedLogin}` : 'positions';
  }
  if (prefix === 'orders' || prefix === 'order' || prefix === 'pending_orders' || prefix === 'pending_order') {
    return resolvedLogin ? `orders.${resolvedLogin}` : 'orders';
  }
  if (prefix === 'account' || prefix === 'accounts') {
    return resolvedLogin ? `account.${resolvedLogin}` : 'account';
  }
  if (prefix === 'metrics' || prefix === 'metric') {
    return resolvedLogin ? `metrics.${resolvedLogin}` : 'metrics';
  }
  if (prefix === 'deals' || prefix === 'deal') {
    return resolvedLogin ? `deals.${resolvedLogin}` : 'deals';
  }
  if (prefix === 'state' || prefix === 'trades' || prefix === 'trade') {
    return resolvedLogin ? `state.${resolvedLogin}` : 'state';
  }
  return cleaned;
};

/** Resolves and normalizes the canonical channel name for a decoded 0x3A binary trade event. */
export const normalizeBinaryTradeEventChannel = (ev: BinaryTradeEventChannelInput): string => {
  const normalized = normalizeTradeChannelName(ev.channel, ev.accountLogin);
  if (normalized) return normalized;

  const loginSuffix = typeof ev.accountLogin === 'number' && Number.isSafeInteger(ev.accountLogin) && ev.accountLogin > 0
    ? String(ev.accountLogin)
    : '';
  const kindPrefix = typeof ev.eventKind === 'number' ? BINARY_TRADE_EVENT_KIND_PREFIX[ev.eventKind] : undefined;
  if (kindPrefix) {
    return loginSuffix ? `${kindPrefix}.${loginSuffix}` : kindPrefix;
  }
  return '';
};

/** Subscription confirmations without trade data do not invalidate REST history. */
export const isTradeSubscriptionControlFrame = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const frame = value as Record<string, unknown>;
  const eventType = typeof frame.type === 'string' && frame.type.trim()
    ? frame.type
    : frame.action;
  if (typeof eventType !== 'string') return false;
  const normalizedType = eventType.trim().toLowerCase();
  if (normalizedType !== 'subscribed' && normalizedType !== 'unsubscribed') return false;

  // Some gateways attach an initial snapshot to their acknowledgement. Keep
  // those, and every unknown/data event, on the existing reconciliation path.
  return !['data', 'payload', 'order', 'orders', 'deal', 'deals']
    .some(key => frame[key] !== undefined && frame[key] !== null);
};
