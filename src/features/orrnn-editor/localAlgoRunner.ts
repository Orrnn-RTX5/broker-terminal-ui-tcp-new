/* Copyright (c) 2026 Orrnn */

import { tradingV2Api } from '../../api/trade';
import { ORDER_FEEDBACK_EVENT } from '../../contracts/terminalEvents';
import { getChartIndicatorBridge, type OHLCData } from '../../services/indicatorManager';
import { resolveTickFromLookup, useAppStore, type Order } from '../../store/useAppStore';
import { isAutomationAllowed, useSettingsStore } from '../../store/useSettingsStore';
import { useSystemJournalStore } from '../../store/useSystemJournalStore';
import type {
  ModifyPositionRequest,
  PendingOrderType,
  PlaceOrderRequest,
  PlacePendingOrderRequest,
  TradeSide,
} from '../../types/api';
import type {
  AccountStateInput,
  BarInput,
  OrderIntentAction,
  OrderIntentOutput,
  TickInput,
} from './orrnnTypes';
import { OrrnnAlgoVm } from './orrnnVmCore';

export interface LocalBotLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface LocalAttachedBotState {
  /** Unique key per chart panel + symbol tab: "<contextId>::<SYMBOL>". */
  botKey: string;
  contextId: string;
  scriptId: string;
  name: string;
  symbol: string;
  timeframe: string;
  rx5Sha256: string;
  attachedAt: string;
  algoTradingEnabled: boolean;
  status: 'running' | 'paused_algo_off' | 'error';
  lastError: string | null;
  lastOrderNote: string | null;
  ordersSubmitted: number;
  ordersBlocked: number;
  barsProcessed: number;
  /** Newest-first activity log (capped). */
  logs: LocalBotLogEntry[];
}

export interface AttachLocalBotInput {
  contextId: string;
  scriptId: string;
  name: string;
  symbol: string;
  timeframe: string;
  rx5Bytes: Uint8Array;
  rx5Sha256?: string;
  inputs?: Record<string, number | boolean | string>;
  warmupBars?: BarInput[];
}

export interface LocalAlgoRunnerDeps {
  isAlgoEnabled?: () => boolean;
  placeOrder?: typeof tradingV2Api.placeOrder;
  placePendingOrder?: typeof tradingV2Api.placePendingOrder;
  closePosition?: typeof tradingV2Api.closePosition;
  modifyPosition?: typeof tradingV2Api.modifyPosition;
  cancelPendingOrder?: typeof tradingV2Api.cancelPendingOrder;
  getAccountLogin?: () => number | null;
  getAccountState?: (symbol: string) => AccountStateInput;
  getOpenPositionsForSymbol?: (symbol: string) => Array<{ ticket: number | string; volume: number; symbol: string }>;
  getPendingOrdersForSymbol?: (symbol: string) => Array<{ ticket: number | string; symbol: string }>;
  logJournal?: (level: 'info' | 'warning' | 'error', message: string) => void;
}

interface AttachedBotRecord {
  botKey: string;
  contextId: string;
  vm: OrrnnAlgoVm;
  state: LocalAttachedBotState;
  formingBar: BarInput | null;
  lastClosedBar: BarInput | null;
  lastClosedBarTime: number | null;
  orderTimestamps: number[];
  dispatchedBarSignals: Set<string>;
  lastBlockedLogAt: number;
}

const MAX_ORDERS_PER_WINDOW = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;
const BLOCKED_LOG_THROTTLE_MS = 10_000;

const ENTRY_ACTIONS = new Set<OrderIntentAction>([
  'buy',
  'sell',
  'buy_limit',
  'sell_limit',
  'buy_stop',
  'sell_stop',
]);

const TIMEFRAME_SECONDS: Record<string, number> = {
  M1: 60,
  '1M': 60,
  M5: 300,
  '5M': 300,
  M15: 900,
  '15M': 900,
  M30: 1800,
  '30M': 1800,
  H1: 3600,
  '1H': 3600,
  H4: 14400,
  '4H': 14400,
  D1: 86400,
  '1D': 86400,
  W1: 604800,
  '1W': 604800,
  MN: 2592000,
  MN1: 2592000,
  '1MN': 2592000,
};

function timeframeToSeconds(tf: string): number {
  const key = String(tf || 'M1').trim().toUpperCase();
  return TIMEFRAME_SECONDS[key] ?? 60;
}

function normalizeSymbolKey(symbol: string | undefined | null): string {
  return String(symbol || '').trim().toUpperCase();
}

const KEY_SEPARATOR = '::';
const MAX_BOT_LOGS = 100;

/** Unique local-bot key per chart panel + symbol tab, so tabs never replace each other. */
export function buildLocalBotKey(contextId: string, symbol: string): string {
  const ctx = String(contextId || '').trim();
  const sepIdx = ctx.lastIndexOf(KEY_SEPARATOR);
  if (sepIdx >= 0) {
    return `${ctx.slice(0, sepIdx)}${KEY_SEPARATOR}${normalizeSymbolKey(ctx.slice(sepIdx + KEY_SEPARATOR.length))}`;
  }
  return `${ctx}${KEY_SEPARATOR}${normalizeSymbolKey(symbol)}`;
}

function cloneState(state: LocalAttachedBotState): LocalAttachedBotState {
  return { ...state, logs: state.logs.slice() };
}

function toEpochSeconds(rawTime: unknown): number {
  const n = Number(rawTime);
  if (!Number.isFinite(n)) return Math.floor(Date.now() / 1000);
  return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
}

function dispatchOrderFeedback(message: string, type: 'success' | 'error'): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(
    new CustomEvent(ORDER_FEEDBACK_EVENT, {
      detail: { message, type },
    }),
  );
}

function resolveWarmupBarsFromBridge(contextId: string): BarInput[] {
  const bridge = getChartIndicatorBridge(contextId);
  if (!bridge) return [];

  const manager = bridge.getIndicatorManager() as unknown as {
    getOHLCData?: () => OHLCData[];
    ohlcData?: OHLCData[];
  } | undefined;
  const rawOhlc = manager?.getOHLCData?.() ?? manager?.ohlcData;
  if (Array.isArray(rawOhlc) && rawOhlc.length > 0) {
    const bars: BarInput[] = [];
    for (let i = 0; i < rawOhlc.length; i++) {
      const candle = rawOhlc[i];
      const timeSec = toEpochSeconds(candle?.time);
      if (!Number.isFinite(timeSec)) continue;
      bars.push({
        time: timeSec,
        open: Number(candle.open),
        high: Number(candle.high),
        low: Number(candle.low),
        close: Number(candle.close),
        volume: Number(candle.volume ?? 0),
        barIndex: i,
        isBarClosed: true,
        isRealtime: false,
      });
    }
    return bars;
  }

  const host = bridge.getOrrnnHost?.() as unknown as {
    getBars?: () => readonly BarInput[];
    bars?: readonly BarInput[];
  } | undefined;
  const hostBars = host?.getBars?.() ?? host?.bars;
  return Array.isArray(hostBars) ? hostBars.slice() : [];
}

function defaultGetAccountLogin(): number | null {
  const raw = useAppStore.getState().accountId;
  if (!raw) return null;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function defaultGetAccountState(symbol: string): AccountStateInput {
  const appState = useAppStore.getState();
  const target = normalizeSymbolKey(symbol);
  const matching = appState.positions.filter((pos) => normalizeSymbolKey(pos.symbol) === target);

  let positionSize = 0;
  let weightedPriceSum = 0;
  let totalAbsVol = 0;
  let positionPnl = 0;

  for (let i = 0; i < matching.length; i++) {
    const pos = matching[i];
    const vol = Number(pos.volume ?? pos.quantity ?? 0);
    const absVol = Math.abs(vol);
    const openPrice = Number(pos.openPrice ?? pos.open_price ?? pos.price_open ?? 0);
    const pnl = Number(pos.unrealizedPnL ?? pos.unrealized_pl ?? pos.profit ?? 0);
    const isSell = String(pos.side || '').trim().toUpperCase() === 'SELL';

    if (Number.isFinite(absVol) && absVol > 0) {
      positionSize += isSell ? -absVol : absVol;
      totalAbsVol += absVol;
      if (Number.isFinite(openPrice) && openPrice > 0) {
        weightedPriceSum += openPrice * absVol;
      }
    }
    if (Number.isFinite(pnl)) {
      positionPnl += pnl;
    }
  }

  const balance = Number(appState.account?.balance ?? 0);
  const equity = Number(appState.account?.equity ?? balance);
  const freeMargin = Number(appState.account?.freeMargin ?? 0);
  const margin = Number(appState.account?.margin ?? 0);

  return {
    balance: Number.isFinite(balance) ? balance : 0,
    equity: Number.isFinite(equity) ? equity : 0,
    freeMargin: Number.isFinite(freeMargin) ? freeMargin : 0,
    margin: Number.isFinite(margin) ? margin : 0,
    positionSize,
    positionAvgPrice: totalAbsVol > 0 ? weightedPriceSum / totalAbsVol : 0,
    positionPnl,
    positionCount: matching.length,
  };
}

function defaultGetOpenPositionsForSymbol(symbol: string): Array<{ ticket: number | string; volume: number; symbol: string }> {
  const target = normalizeSymbolKey(symbol);
  return useAppStore.getState().positions
    .filter((pos) => normalizeSymbolKey(pos.symbol) === target)
    .map((pos) => ({
      ticket: pos.id,
      volume: Number(pos.volume ?? pos.quantity ?? 0),
      symbol: pos.symbol,
    }));
}

function defaultGetPendingOrdersForSymbol(symbol: string): Array<{ ticket: number | string; symbol: string }> {
  const target = normalizeSymbolKey(symbol);
  const state = useAppStore.getState() as unknown as { pendingOrders?: Order[]; orders?: Order[] };
  const rows = state.pendingOrders ?? state.orders ?? [];
  return rows
    .filter((ord) => (
      normalizeSymbolKey(ord.symbol) === target
      && (!ord.status || ord.status === 'PENDING')
    ))
    .map((ord) => ({
      ticket: (ord as unknown as { ticket?: number | string }).ticket ?? ord.id,
      symbol: ord.symbol,
    }));
}

function defaultLogJournal(level: 'info' | 'warning' | 'error', message: string): void {
  const formatted = level === 'info' ? message : `[${level.toUpperCase()}] ${message}`;
  useSystemJournalStore.getState().addLog('Trade', formatted, 'Algo EA');
}

export class LocalAlgoRunnerManager {
  private readonly bots = new Map<string, AttachedBotRecord>();
  private readonly listeners = new Set<() => void>();
  private deps: LocalAlgoRunnerDeps;
  private unsubAppStore: (() => void) | null = null;
  private unsubSettingsStore: (() => void) | null = null;

  constructor(deps: LocalAlgoRunnerDeps = {}) {
    this.deps = { ...deps };
  }

  private isAlgoEnabled(): boolean {
    if (this.deps.isAlgoEnabled) {
      return Boolean(this.deps.isAlgoEnabled());
    }
    return isAutomationAllowed(useSettingsStore.getState().automation);
  }

  private getAccountLogin(): number | null {
    return this.deps.getAccountLogin ? this.deps.getAccountLogin() : defaultGetAccountLogin();
  }

  private getAccountState(symbol: string): AccountStateInput {
    return this.deps.getAccountState ? this.deps.getAccountState(symbol) : defaultGetAccountState(symbol);
  }

  private getOpenPositionsForSymbol(symbol: string): Array<{ ticket: number | string; volume: number; symbol: string }> {
    return this.deps.getOpenPositionsForSymbol
      ? this.deps.getOpenPositionsForSymbol(symbol)
      : defaultGetOpenPositionsForSymbol(symbol);
  }

  private getPendingOrdersForSymbol(symbol: string): Array<{ ticket: number | string; symbol: string }> {
    return this.deps.getPendingOrdersForSymbol
      ? this.deps.getPendingOrdersForSymbol(symbol)
      : defaultGetPendingOrdersForSymbol(symbol);
  }

  private logJournal(level: 'info' | 'warning' | 'error', message: string): void {
    if (this.deps.logJournal) {
      this.deps.logJournal(level, message);
      return;
    }
    defaultLogJournal(level, message);
  }

  /** Writes to the terminal Journal and to the bot's own activity log. */
  private botLog(bot: AttachedBotRecord, level: 'info' | 'warning' | 'error', message: string): void {
    bot.state.logs.unshift({
      id: `${bot.botKey}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      level: level === 'warning' ? 'warn' : level,
      message,
    });
    if (bot.state.logs.length > MAX_BOT_LOGS) {
      bot.state.logs.length = MAX_BOT_LOGS;
    }
    this.logJournal(level, message);
  }

  private resolveBots(contextIdOrKey: string, symbol?: string): AttachedBotRecord[] {
    const raw = String(contextIdOrKey || '').trim();
    if (symbol) {
      const exact = this.bots.get(buildLocalBotKey(raw, symbol));
      return exact ? [exact] : [];
    }
    const direct = this.bots.get(raw);
    if (direct) return [direct];
    return Array.from(this.bots.values()).filter((bot) => bot.contextId === raw);
  }

  private resolveOne(contextIdOrKey: string, symbol?: string): AttachedBotRecord | undefined {
    return this.resolveBots(contextIdOrKey, symbol)[0];
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getAttachedBot(contextIdOrKey: string, symbol?: string): LocalAttachedBotState | null {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    return bot ? cloneState(bot.state) : null;
  }

  getBotForChart(contextIdOrKey: string, symbol?: string): LocalAttachedBotState | null {
    return this.getAttachedBot(contextIdOrKey, symbol);
  }

  listAttachedBots(): LocalAttachedBotState[] {
    return Array.from(this.bots.values(), (bot) => cloneState(bot.state));
  }

  private ensureStoreSubscriptions(): void {
    if (this.unsubAppStore || this.unsubSettingsStore) return;

    this.unsubSettingsStore = useSettingsStore.subscribe((state, prevState) => {
      if (this.bots.size === 0) return;
      const prevEnabled = isAutomationAllowed(prevState.automation);
      const nextEnabled = isAutomationAllowed(state.automation);
      const effectiveEnabled = this.deps.isAlgoEnabled ? this.isAlgoEnabled() : nextEnabled;

      let changed = false;
      const toggleNote = `Algo Trading toggled ${effectiveEnabled ? 'ON' : 'OFF'}`;
      for (const bot of this.bots.values()) {
        if (bot.state.algoTradingEnabled !== effectiveEnabled || prevEnabled !== nextEnabled) {
          bot.state.algoTradingEnabled = effectiveEnabled;
          if (bot.state.status !== 'error') {
            bot.state.status = effectiveEnabled ? 'running' : 'paused_algo_off';
          }
          bot.state.logs.unshift({
            id: `${bot.botKey}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            timestamp: new Date().toISOString(),
            level: effectiveEnabled ? 'info' : 'warn',
            message: effectiveEnabled ? `${toggleNote} — bot can now take trades` : `${toggleNote} — bot paused (orders blocked)`,
          });
          if (bot.state.logs.length > MAX_BOT_LOGS) bot.state.logs.length = MAX_BOT_LOGS;
          changed = true;
        }
      }
      if (changed) {
        this.logJournal(effectiveEnabled ? 'info' : 'warning', toggleNote);
        this.notify();
      }
    });

    this.unsubAppStore = useAppStore.subscribe((state, prevState) => {
      if (this.bots.size === 0) return;

      if (state.account !== prevState.account || state.positions !== prevState.positions) {
        for (const bot of this.bots.values()) {
          bot.vm.setAccountState(this.getAccountState(bot.state.symbol));
        }
      }

      if (state.ticks !== prevState.ticks) {
        for (const bot of this.bots.values()) {
          const nextTick =
            resolveTickFromLookup(state.ticks, state.tickLookup, bot.state.symbol)
            ?? state.ticks[bot.state.symbol];
          if (!nextTick) continue;

          const prevTick =
            resolveTickFromLookup(prevState.ticks, prevState.tickLookup, bot.state.symbol)
            ?? prevState.ticks[bot.state.symbol];
          const nextTs = Number(nextTick.sourceTimestamp ?? nextTick.timestamp ?? 0);
          const prevTs = prevTick ? Number(prevTick.sourceTimestamp ?? prevTick.timestamp ?? 0) : -1;
          const changed =
            !prevTick
            || (nextTick !== prevTick && (
              nextTick.bid !== prevTick.bid
              || nextTick.ask !== prevTick.ask
              || nextTs !== prevTs
            ));

          if (changed) {
            void this.feedTick(bot.botKey, {
              time: toEpochSeconds(nextTs || Date.now()),
              bid: nextTick.bid,
              ask: nextTick.ask,
              volume: nextTick.volume ?? 0,
            });
          }
        }
      }
    });
  }

  private teardownStoreSubscriptionsIfEmpty(): void {
    if (this.bots.size > 0) return;
    this.unsubAppStore?.();
    this.unsubAppStore = null;
    this.unsubSettingsStore?.();
    this.unsubSettingsStore = null;
  }

  async attachBot(input: AttachLocalBotInput): Promise<LocalAttachedBotState> {
    const vm = new OrrnnAlgoVm();
    try {
      if (input.inputs) {
        vm.setInputOverrides(input.inputs);
      }

      const handle = await vm.loadRx5(input.rx5Bytes, undefined, { allowServerOnly: true });
      const symbol = input.symbol.trim();
      const timeframe = String(input.timeframe || 'M1').trim().toUpperCase() || 'M1';

      vm.setAccountState(this.getAccountState(symbol));

      const rawWarmup = input.warmupBars
        ? input.warmupBars.slice()
        : resolveWarmupBarsFromBridge(input.contextId);
      const sortedWarmup = rawWarmup
        .map((bar) => ({ ...bar, time: toEpochSeconds(bar.time) }))
        .sort((a, b) => a.time - b.time);

      let lastClosedBar: BarInput | null = null;
      let lastClosedBarTime: number | null = null;

      for (let i = 0; i < sortedWarmup.length; i++) {
        const bar: BarInput = {
          ...sortedWarmup[i],
          barIndex: i,
          isBarClosed: true,
          isRealtime: false,
        };
        const stepRes = vm.stepBar(bar);
        if (!stepRes.ok) {
          throw new Error(stepRes.error?.message ?? 'Algo warmup failed');
        }
        lastClosedBar = bar;
        lastClosedBarTime = bar.time;
      }

      // Discard historical order intents produced during warmup replay.
      vm.drainOrderIntents();

      const botKey = buildLocalBotKey(input.contextId, symbol);
      const previous = this.bots.get(botKey);
      if (previous) {
        previous.vm.dispose();
        this.bots.delete(botKey);
      }

      const algoTradingEnabled = this.isAlgoEnabled();
      const state: LocalAttachedBotState = {
        botKey,
        contextId: input.contextId,
        scriptId: input.scriptId,
        name: input.name || handle.manifest.title || 'Algo EA',
        symbol,
        timeframe,
        rx5Sha256: input.rx5Sha256 || handle.sha256,
        attachedAt: new Date().toISOString(),
        algoTradingEnabled,
        status: algoTradingEnabled ? 'running' : 'paused_algo_off',
        lastError: null,
        lastOrderNote: null,
        ordersSubmitted: 0,
        ordersBlocked: 0,
        barsProcessed: sortedWarmup.length,
        logs: [],
      };

      const record: AttachedBotRecord = {
        botKey,
        contextId: input.contextId,
        vm,
        state,
        formingBar: null,
        lastClosedBar,
        lastClosedBarTime,
        orderTimestamps: [],
        dispatchedBarSignals: new Set<string>(),
        lastBlockedLogAt: 0,
      };

      this.bots.set(botKey, record);
      this.ensureStoreSubscriptions();

      const attachNote = `Attached local EA "${state.name}" on ${state.symbol} (${state.timeframe})`;
      this.botLog(record, 'info', attachNote);
      if (!algoTradingEnabled) {
        this.botLog(record, 'warning', 'Algo Trading is OFF — click "Algo Trading" in the top toolbar to allow trades');
      }
      dispatchOrderFeedback(
        algoTradingEnabled ? attachNote : `${attachNote} — Algo Trading OFF`,
        'success',
      );
      this.notify();
      return cloneState(state);
    } catch (err) {
      vm.dispose();
      this.teardownStoreSubscriptionsIfEmpty();
      throw err;
    }
  }

  /**
   * Detach a local bot. With `symbol`, detaches only that chart tab's bot; with an exact
   * bot key, detaches that bot; with a bare panel contextId, detaches every bot on the panel.
   */
  detachBot(contextIdOrKey: string, symbol?: string): boolean {
    const targets = this.resolveBots(contextIdOrKey, symbol);
    if (targets.length === 0) return false;
    for (const bot of targets) {
      bot.vm.dispose();
      this.bots.delete(bot.botKey);
      this.logJournal('info', `Detached local EA "${bot.state.name}" from ${bot.state.symbol} (${bot.state.timeframe})`);
    }
    this.teardownStoreSubscriptionsIfEmpty();
    this.notify();
    return true;
  }

  /** Detach every bot attached to any symbol tab of a chart panel (used when the panel closes). */
  detachBotsForPanel(contextId: string): number {
    const raw = String(contextId || '').trim();
    const targets = Array.from(this.bots.values()).filter((bot) => bot.contextId === raw);
    if (targets.length === 0) return 0;
    for (const bot of targets) {
      bot.vm.dispose();
      this.bots.delete(bot.botKey);
      this.logJournal('info', `Detached local EA "${bot.state.name}" from ${bot.state.symbol} (${bot.state.timeframe})`);
    }
    this.teardownStoreSubscriptionsIfEmpty();
    this.notify();
    return targets.length;
  }

  detachAll(): void {
    if (this.bots.size === 0) {
      this.teardownStoreSubscriptionsIfEmpty();
      return;
    }
    for (const bot of this.bots.values()) {
      bot.vm.dispose();
    }
    this.bots.clear();
    this.teardownStoreSubscriptionsIfEmpty();
    this.notify();
  }

  dispose(): void {
    this.detachAll();
    this.listeners.clear();
  }

  feedBar(contextIdOrKey: string, bar: BarInput, symbol?: string): Promise<void> {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    if (!bot) return Promise.resolve();

    bot.vm.setAccountState(this.getAccountState(bot.state.symbol));
    const normalizedTime = toEpochSeconds(bar.time);
    const normalizedBar: BarInput = { ...bar, time: normalizedTime };

    const res = bot.vm.stepBar(normalizedBar);
    if (!res.ok) {
      const errMsg = res.error?.message ?? 'Algo bar execution error';
      bot.state.status = 'error';
      bot.state.lastError = errMsg;
      this.botLog(bot, 'error', `EA "${bot.state.name}" error: ${errMsg}`);
      this.notify();
      return Promise.resolve();
    }

    bot.state.barsProcessed += 1;
    if (bot.state.status === 'error') {
      const enabled = this.isAlgoEnabled();
      bot.state.algoTradingEnabled = enabled;
      bot.state.status = enabled ? 'running' : 'paused_algo_off';
      bot.state.lastError = null;
    }

    if (normalizedBar.isBarClosed !== false) {
      bot.formingBar = null;
      bot.lastClosedBar = normalizedBar;
      bot.lastClosedBarTime = normalizedTime;
    } else {
      bot.formingBar = normalizedBar;
    }

    const intents = bot.vm.drainOrderIntents();
    if (intents.length === 0) {
      this.notify();
      return Promise.resolve();
    }
    return this.dispatchOrderIntents(bot, intents);
  }

  feedTick(contextIdOrKey: string, tick: TickInput, symbol?: string): Promise<void> {
    const bot = this.resolveOne(contextIdOrKey, symbol);
    if (!bot) return Promise.resolve();

    bot.vm.setAccountState(this.getAccountState(bot.state.symbol));
    const tickTimeSec = toEpochSeconds(tick.time);
    const tfSec = timeframeToSeconds(bot.state.timeframe);
    const bucketTime = Math.floor(tickTimeSec / tfSec) * tfSec;

    if (bot.lastClosedBarTime !== null && bucketTime < bot.lastClosedBarTime) {
      return Promise.resolve();
    }

    const mid = Number.isFinite(tick.bid) && Number.isFinite(tick.ask)
      ? (tick.bid + tick.ask) / 2
      : Number(tick.bid || tick.ask || 0);
    const collectedIntents: OrderIntentOutput[] = [];

    if (bot.formingBar && bucketTime > bot.formingBar.time) {
      const closedBar: BarInput = {
        ...bot.formingBar,
        isBarClosed: true,
        isRealtime: true,
      };
      const closeRes = bot.vm.stepBar(closedBar);
      if (!closeRes.ok) {
        const errMsg = closeRes.error?.message ?? 'Algo bar rollover error';
        bot.state.status = 'error';
        bot.state.lastError = errMsg;
        this.botLog(bot, 'error', `EA "${bot.state.name}" rollover error: ${errMsg}`);
        this.notify();
        return Promise.resolve();
      }
      bot.state.barsProcessed += 1;
      bot.lastClosedBar = closedBar;
      bot.lastClosedBarTime = closedBar.time;
      bot.formingBar = null;
      collectedIntents.push(...bot.vm.drainOrderIntents());
    }

    if (!bot.formingBar) {
      if (bot.lastClosedBarTime === bucketTime && bot.lastClosedBar) {
        bot.formingBar = {
          ...bot.lastClosedBar,
          high: Math.max(bot.lastClosedBar.high, mid),
          low: Math.min(bot.lastClosedBar.low, mid),
          close: mid,
          volume: (bot.lastClosedBar.volume || 0) + (tick.volume ?? 0),
          bid: tick.bid,
          ask: tick.ask,
          isBarClosed: false,
          isRealtime: true,
        };
      } else {
        const seedBar: BarInput = {
          time: bucketTime,
          open: mid,
          high: mid,
          low: mid,
          close: mid,
          volume: 0,
          bid: tick.bid,
          ask: tick.ask,
          isBarClosed: false,
          isRealtime: true,
        };
        const seedRes = bot.vm.stepBar(seedBar);
        if (!seedRes.ok) {
          const errMsg = seedRes.error?.message ?? 'Algo bar seed error';
          bot.state.status = 'error';
          bot.state.lastError = errMsg;
          this.botLog(bot, 'error', `EA "${bot.state.name}" seed error: ${errMsg}`);
          this.notify();
          return Promise.resolve();
        }
        bot.vm.drainOrderIntents();
        bot.formingBar = {
          ...seedBar,
          volume: tick.volume ?? 0,
        };
      }
    } else {
      bot.formingBar = {
        ...bot.formingBar,
        high: Math.max(bot.formingBar.high, mid),
        low: Math.min(bot.formingBar.low, mid),
        close: mid,
        volume: (bot.formingBar.volume || 0) + (tick.volume ?? 0),
        bid: tick.bid,
        ask: tick.ask,
      };
    }

    const tickRes = bot.vm.stepTick({
      time: tickTimeSec,
      bid: tick.bid,
      ask: tick.ask,
      volume: tick.volume,
    });
    if (!tickRes.ok) {
      const errMsg = tickRes.error?.message ?? 'Algo tick execution error';
      bot.state.status = 'error';
      bot.state.lastError = errMsg;
      this.botLog(bot, 'error', `EA "${bot.state.name}" tick error: ${errMsg}`);
      this.notify();
      return Promise.resolve();
    }

    if (bot.state.status === 'error') {
      const enabled = this.isAlgoEnabled();
      bot.state.algoTradingEnabled = enabled;
      bot.state.status = enabled ? 'running' : 'paused_algo_off';
      bot.state.lastError = null;
    }

    collectedIntents.push(...bot.vm.drainOrderIntents());
    if (collectedIntents.length === 0) {
      return Promise.resolve();
    }
    return this.dispatchOrderIntents(bot, collectedIntents);
  }

  private dispatchOrderIntents(bot: AttachedBotRecord, intents: OrderIntentOutput[]): Promise<void> {
    const algoEnabled = this.isAlgoEnabled();
    bot.state.algoTradingEnabled = algoEnabled;

    if (!algoEnabled) {
      bot.state.status = 'paused_algo_off';
      bot.state.ordersBlocked += intents.length;
      bot.state.lastOrderNote = `Blocked ${intents.length} order intent(s): Algo Trading is OFF`;
      const now = Date.now();
      if (now - bot.lastBlockedLogAt >= BLOCKED_LOG_THROTTLE_MS) {
        bot.lastBlockedLogAt = now;
        this.botLog(bot, 
          'warning',
          `EA "${bot.state.name}" (${bot.state.symbol}) blocked ${intents.length} order(s): Algo Trading is disabled`,
        );
      }
      this.notify();
      return Promise.resolve();
    }

    if (bot.state.status !== 'error') {
      bot.state.status = 'running';
    }

    const tasks: Array<Promise<void>> = [];
    const now = Date.now();

    for (let i = 0; i < intents.length; i++) {
      const intent = intents[i];
      const signalKey = `${intent.action}:${intent.barIndex}`;

      if (ENTRY_ACTIONS.has(intent.action)) {
        if (bot.dispatchedBarSignals.has(signalKey)) {
          continue;
        }
      }

      while (bot.orderTimestamps.length > 0 && now - bot.orderTimestamps[0] > RATE_LIMIT_WINDOW_MS) {
        bot.orderTimestamps.shift();
      }
      if (bot.orderTimestamps.length >= MAX_ORDERS_PER_WINDOW) {
        bot.state.ordersBlocked += 1;
        bot.state.lastOrderNote = `Rate limit exceeded (max ${MAX_ORDERS_PER_WINDOW} orders per 60s)`;
        if (now - bot.lastBlockedLogAt >= BLOCKED_LOG_THROTTLE_MS) {
          bot.lastBlockedLogAt = now;
          this.botLog(bot, 
            'warning',
            `EA "${bot.state.name}" (${bot.state.symbol}) rate-limited: max ${MAX_ORDERS_PER_WINDOW} orders per 60s`,
          );
        }
        continue;
      }

      if (ENTRY_ACTIONS.has(intent.action)) {
        if (bot.dispatchedBarSignals.size > 200) {
          bot.dispatchedBarSignals.clear();
        }
        bot.dispatchedBarSignals.add(signalKey);
      }
      bot.orderTimestamps.push(now);

      tasks.push(this.executeSingleIntent(bot, intent));
    }

    if (tasks.length === 0) {
      this.notify();
      return Promise.resolve();
    }

    return Promise.all(tasks).then(() => {
      this.notify();
    });
  }

  private async executeSingleIntent(bot: AttachedBotRecord, intent: OrderIntentOutput): Promise<void> {
    const symbol = (intent.symbol || bot.state.symbol).trim();
    const login = this.getAccountLogin();

    const placeOrderFn = this.deps.placeOrder ?? tradingV2Api.placeOrder;
    const placePendingOrderFn = this.deps.placePendingOrder ?? tradingV2Api.placePendingOrder;
    const closePositionFn = this.deps.closePosition ?? tradingV2Api.closePosition;
    const modifyPositionFn = this.deps.modifyPosition ?? tradingV2Api.modifyPosition;
    const cancelPendingOrderFn = this.deps.cancelPendingOrder ?? tradingV2Api.cancelPendingOrder;

    const needsLiveAccountForMarket =
      (intent.action === 'buy' || intent.action === 'sell') && !this.deps.placeOrder && login === null;
    const needsLiveAccountForPending =
      (intent.action === 'buy_limit' || intent.action === 'sell_limit' || intent.action === 'buy_stop' || intent.action === 'sell_stop')
      && !this.deps.placePendingOrder
      && login === null;

    if (needsLiveAccountForMarket || needsLiveAccountForPending) {
      const msg = 'No active trading account login; cannot submit live algo order';
      bot.state.ordersBlocked += 1;
      bot.state.lastError = msg;
      bot.state.lastOrderNote = msg;
      this.botLog(bot, 'error', `EA "${bot.state.name}": ${msg}`);
      dispatchOrderFeedback(msg, 'error');
      return;
    }

    const effectiveLogin = login ?? 0;

    try {
      switch (intent.action) {
        case 'buy':
        case 'sell': {
          const side: TradeSide = intent.action;
          const volume = intent.volume && intent.volume > 0 ? intent.volume : 0.01;
          const req: PlaceOrderRequest = {
            login: effectiveLogin,
            ...(login !== null ? { account_login: login } : {}),
            symbol,
            side,
            volume,
            ...(intent.sl !== undefined && Number.isFinite(intent.sl) && intent.sl > 0
              ? { price_sl: intent.sl, sl: intent.sl }
              : {}),
            ...(intent.tp !== undefined && Number.isFinite(intent.tp) && intent.tp > 0
              ? { price_tp: intent.tp, tp: intent.tp }
              : {}),
            ...(intent.comment ? { comment: intent.comment } : {}),
          };
          await placeOrderFn(req);
          bot.state.ordersSubmitted += 1;
          bot.state.lastError = null;
          bot.state.lastOrderNote = `${side.toUpperCase()} ${volume} ${symbol}`;
          this.botLog(bot, 'info', `EA "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`EA "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'buy_limit':
        case 'sell_limit':
        case 'buy_stop':
        case 'sell_stop': {
          const orderType: PendingOrderType = intent.action;
          const side: TradeSide = intent.action.startsWith('buy') ? 'buy' : 'sell';
          const volume = intent.volume && intent.volume > 0 ? intent.volume : 0.01;
          if (intent.price === undefined || !Number.isFinite(intent.price) || intent.price <= 0) {
            throw new Error(`Missing valid price for ${intent.action}`);
          }
          const req: PlacePendingOrderRequest = {
            login: effectiveLogin,
            ...(login !== null ? { account_login: login } : {}),
            symbol,
            side,
            type: orderType,
            volume,
            price: intent.price,
            ...(intent.sl !== undefined && Number.isFinite(intent.sl) && intent.sl > 0
              ? { price_sl: intent.sl, sl: intent.sl }
              : {}),
            ...(intent.tp !== undefined && Number.isFinite(intent.tp) && intent.tp > 0
              ? { price_tp: intent.tp, tp: intent.tp }
              : {}),
            ...(intent.comment ? { comment: intent.comment } : {}),
          };
          await placePendingOrderFn(req);
          bot.state.ordersSubmitted += 1;
          bot.state.lastError = null;
          bot.state.lastOrderNote = `${orderType.toUpperCase()} ${volume} ${symbol} @ ${intent.price}`;
          this.botLog(bot, 'info', `EA "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`EA "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'close': {
          if (intent.ticket !== undefined && Number.isFinite(intent.ticket)) {
            await closePositionFn(intent.ticket, {
              ...(intent.volume && intent.volume > 0 ? { volume: intent.volume } : {}),
              ...(login !== null ? { account_login: login } : {}),
            });
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastOrderNote = `CLOSE #${intent.ticket} (${symbol})`;
          } else {
            const openPositions = this.getOpenPositionsForSymbol(symbol);
            if (openPositions.length === 0) {
              bot.state.lastOrderNote = `CLOSE skipped: no open position for ${symbol}`;
              return;
            }
            if (intent.volume && intent.volume > 0) {
              const first = openPositions[0];
              const vol = first.volume > 0 ? Math.min(intent.volume, first.volume) : intent.volume;
              await closePositionFn(first.ticket, {
                volume: vol,
                ...(login !== null ? { account_login: login } : {}),
              });
              bot.state.ordersSubmitted += 1;
            } else {
              for (const pos of openPositions) {
                await closePositionFn(
                  pos.ticket,
                  login !== null ? { account_login: login } : undefined,
                );
                bot.state.ordersSubmitted += 1;
              }
            }
            bot.state.lastError = null;
            bot.state.lastOrderNote = `CLOSE ${symbol}`;
          }
          this.botLog(bot, 'info', `EA "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`EA "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'close_all': {
          const openPositions = this.getOpenPositionsForSymbol(symbol);
          if (openPositions.length === 0) {
            bot.state.lastOrderNote = `CLOSE_ALL skipped: no open positions for ${symbol}`;
            return;
          }
          for (const pos of openPositions) {
            await closePositionFn(
              pos.ticket,
              login !== null ? { account_login: login } : undefined,
            );
            bot.state.ordersSubmitted += 1;
          }
          bot.state.lastError = null;
          bot.state.lastOrderNote = `CLOSE_ALL ${openPositions.length} position(s) (${symbol})`;
          this.botLog(bot, 'info', `EA "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`EA "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'modify': {
          const changes: ModifyPositionRequest = {
            ...(intent.sl !== undefined && Number.isFinite(intent.sl) ? { price_sl: intent.sl } : {}),
            ...(intent.tp !== undefined && Number.isFinite(intent.tp) ? { price_tp: intent.tp } : {}),
            ...(intent.comment ? { comment: intent.comment } : {}),
          };
          if (intent.ticket !== undefined && Number.isFinite(intent.ticket)) {
            await modifyPositionFn(intent.ticket, changes);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastOrderNote = `MODIFY #${intent.ticket} (${symbol})`;
          } else {
            const openPositions = this.getOpenPositionsForSymbol(symbol);
            if (openPositions.length === 0) {
              bot.state.lastOrderNote = `MODIFY skipped: no open positions for ${symbol}`;
              return;
            }
            for (const pos of openPositions) {
              await modifyPositionFn(pos.ticket, changes);
              bot.state.ordersSubmitted += 1;
            }
            bot.state.lastError = null;
            bot.state.lastOrderNote = `MODIFY ${openPositions.length} position(s) (${symbol})`;
          }
          this.botLog(bot, 'info', `EA "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`EA "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'cancel': {
          if (intent.ticket !== undefined && Number.isFinite(intent.ticket)) {
            await cancelPendingOrderFn(intent.ticket);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastOrderNote = `CANCEL #${intent.ticket} (${symbol})`;
          } else {
            const pending = this.getPendingOrdersForSymbol(symbol);
            if (pending.length === 0) {
              bot.state.lastOrderNote = `CANCEL skipped: no pending order for ${symbol}`;
              return;
            }
            await cancelPendingOrderFn(pending[0].ticket);
            bot.state.ordersSubmitted += 1;
            bot.state.lastError = null;
            bot.state.lastOrderNote = `CANCEL #${pending[0].ticket} (${symbol})`;
          }
          this.botLog(bot, 'info', `EA "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`EA "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }

        case 'cancel_all': {
          const pending = this.getPendingOrdersForSymbol(symbol);
          if (pending.length === 0) {
            bot.state.lastOrderNote = `CANCEL_ALL skipped: no pending orders for ${symbol}`;
            return;
          }
          for (const ord of pending) {
            await cancelPendingOrderFn(ord.ticket);
            bot.state.ordersSubmitted += 1;
          }
          bot.state.lastError = null;
          bot.state.lastOrderNote = `CANCEL_ALL ${pending.length} order(s) (${symbol})`;
          this.botLog(bot, 'info', `EA "${bot.state.name}": ${bot.state.lastOrderNote}`);
          dispatchOrderFeedback(`EA "${bot.state.name}": ${bot.state.lastOrderNote}`, 'success');
          break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      bot.state.lastError = msg;
      bot.state.lastOrderNote = `${intent.action.toUpperCase()} failed: ${msg}`;
      this.botLog(bot, 'error', `EA "${bot.state.name}" (${symbol}): ${bot.state.lastOrderNote}`);
      dispatchOrderFeedback(`EA "${bot.state.name}": ${bot.state.lastOrderNote}`, 'error');
    }
  }
}

export const localAlgoRunner = new LocalAlgoRunnerManager();
