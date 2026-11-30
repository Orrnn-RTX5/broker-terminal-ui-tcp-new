/**
 * Tier-1 Hard Transport Kill-Switch for Bar Replay.
 *
 * Checked synchronously at every real-order wire egress choke point:
 * 1. `src/services/binaryTcpOrderClient.ts` (`sendBinaryTcpOrder`)
 * 2. `src/services/dealing/dealingOrderClient.ts` (`sendRawBinaryOrderFrame`)
 * 3. `src/api/client.ts` (`executeRequest` for order/position mutation endpoints)
 * 4. `src/api/tradeSocket.ts` (`TradeWebSocketClient` mutation methods)
 *
 * Designed for O(1) zero-allocation pass-through when replay is off.
 */

export const REPLAY_LIVE_ORDER_BLOCKED_CODE = 'REPLAY_MODE_LIVE_ORDER_BLOCKED';
export const REPLAY_TRADING_DISABLED_TOOLTIP = 'Trading is disabled during replay';

export class ReplayLiveOrderBlockedError extends Error {
  readonly code = REPLAY_LIVE_ORDER_BLOCKED_CODE;
  readonly status = 403;
  readonly retryable = false;
  readonly channel: string;

  constructor(channel = 'unknown') {
    super('Live trading is disabled while Bar Replay is active');
    this.name = 'ReplayLiveOrderBlockedError';
    this.channel = channel;
  }
}

let activeReplayPanels = new Set<string>();
let liveTradingBlocked = false;

export const isReplayLiveTradingBlocked = (): boolean => liveTradingBlocked;

export const registerReplayLiveTradingBlock = (panelId: string): void => {
  activeReplayPanels.add(panelId);
  liveTradingBlocked = true;
};

export const unregisterReplayLiveTradingBlock = (panelId: string): void => {
  activeReplayPanels.delete(panelId);
  liveTradingBlocked = activeReplayPanels.size > 0;
};

export const clearAllReplayLiveTradingBlocks = (): void => {
  activeReplayPanels = new Set<string>();
  liveTradingBlocked = false;
};

export const assertLiveOrdersAllowed = (channel: string): void => {
  if (liveTradingBlocked) {
    throw new ReplayLiveOrderBlockedError(channel);
  }
};
