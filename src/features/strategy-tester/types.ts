/**
 * Strategy Tester core contracts & domain types (STEP-15).
 *
 * Strictly isolated from live trading (`useAppStore`) and compatible with
 * `@orrnn/runtime-contract`, `@orrnn/protocol`, `@orrnn/mt5-simulator`, and
 * Desktop `clientcore` (`tester_cache.go` / `tester_runner.go`).
 */

/** Four MT5 tick modeling fidelities supported by `@orrnn/mt5-simulator`. */
export type TesterModelingMode =
  | 'open_prices'
  | 'ohlc_1m'
  | 'every_tick_generated'
  | 'every_tick_real';

/** Account accounting mode. */
export type TesterMarginMode = 'hedging' | 'netting';

/** Execution mode (`Market` vs `Instant` with requote code 10004). */
export type TesterExecutionMode = 'market' | 'instant_requote';

/** Simulated execution delay mode. */
export type TesterExecutionDelayMode = 'zero' | 'fixed' | 'random';

/** Intra-bar OHLC SL/TP ambiguity resolution policy. */
export type TesterOhlcPolicy = 'worst_case_sl_wins' | 'best_case_tp_wins';

/** Supported chart/backtest timeframes. */
export type TesterTimeframe =
  | 'M1'
  | 'M5'
  | 'M15'
  | 'M30'
  | 'H1'
  | 'H4'
  | 'D1'
  | 'W1'
  | 'MN1';

/** Supported `.rx5` Section 0x01 manifest input types. */
export type TesterInputFieldType =
  | 'int'
  | 'float'
  | 'bool'
  | 'string'
  | 'enum'
  | 'symbol'
  | 'timeframe'
  | 'source'
  | 'color';

/** Primitive parameter value accepted for a script input. */
export type TesterInputValue = number | boolean | string;

/** Parameter schema extracted from `.rx5` Section 0x01 CBOR Manifest. */
export interface TesterInputDef {
  readonly id: string;
  readonly title?: string;
  readonly type: TesterInputFieldType;
  readonly defval: TesterInputValue;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly string[];
  readonly optimizable: boolean;
  readonly group?: string;
  readonly tooltip?: string;
  readonly unit?: string;
}

/** Editable tester input state including optimization bounds. */
export interface TesterInputEntry {
  readonly def: TesterInputDef;
  readonly value: TesterInputValue;
  readonly start?: number;
  readonly step?: number;
  readonly stop?: number;
  readonly optimize: boolean;
  readonly group?: string;
  readonly tooltip?: string;
  readonly unit?: string;
}

/** Canonical `.rx5` Section 0x01 script manifest subset consumed by Strategy Tester. */
export interface TesterScriptManifest {
  readonly id: string;
  readonly title: string;
  readonly version: string;
  readonly authorId?: string;
  readonly engineKind?: 'orrnn-vm-v1' | 'js-ir';
  readonly mode: 'indicator' | 'strategy' | 'algo';
  readonly overlay?: boolean;
  readonly gpuCompatible?: boolean;
  readonly inputs: readonly TesterInputDef[];
  readonly requiredSymbols?: readonly string[];
  readonly requiredTimeframes?: readonly string[];
  readonly maxBarsBack?: number;
}

/** Strategy Tester run configuration. */
export interface TesterConfig {
  readonly scriptId: string;
  readonly scriptTitle: string;
  readonly rx5Sha256: string;
  readonly symbol: string;
  readonly timeframe: TesterTimeframe;
  readonly modelingMode: TesterModelingMode;
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly initialDeposit: number;
  readonly depositCurrency: string;
  readonly leverage: number;
  readonly marginMode: TesterMarginMode;
  readonly executionMode: TesterExecutionMode;
  readonly delayMode: TesterExecutionDelayMode;
  readonly fixedDelayMs: number;
  readonly maxRandomDelayMs: number;
  readonly ohlcPolicy: TesterOhlcPolicy;
  readonly spreadPoints: number | 'current';
  readonly visualMode: boolean;
  readonly useDesktopCache: boolean;
  readonly desktopCacheUrl: string;
  readonly desktopCacheLimitGb: number;
}

/** Complete MT5-grade Strategy Tester report (30+ metrics + parity badges). */
export interface TesterReport {
  readonly scriptTitle: string;
  readonly symbol: string;
  readonly timeframe: TesterTimeframe;
  readonly modelingMode: TesterModelingMode;
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly depositCurrency: string;
  readonly initialDeposit: number;
  readonly leverage: number;
  readonly marginMode: TesterMarginMode;
  readonly ohlcPolicy: TesterOhlcPolicy;

  // Data & quality
  readonly historyQualityPct: number;
  readonly barsCount: number;
  readonly ticksCount: number;
  readonly symbolsCount: number;

  // Headline PnL
  readonly totalNetProfit: number;
  readonly grossProfit: number;
  readonly grossLoss: number;

  // Balance & Equity Drawdowns (Absolute / Maximal / Relative)
  readonly balanceDrawdownAbs: number;
  readonly balanceDrawdownMax: number;
  readonly balanceDrawdownMaxPct: number;
  readonly balanceDrawdownRelPct: number;
  readonly balanceDrawdownRelAbs: number;
  readonly equityDrawdownAbs: number;
  readonly equityDrawdownMax: number;
  readonly equityDrawdownMaxPct: number;
  readonly equityDrawdownRelPct: number;
  readonly equityDrawdownRelAbs: number;

  // Statistical ratios & linear regression
  readonly profitFactor: number;
  readonly expectedPayoff: number;
  readonly recoveryFactor: number;
  readonly sharpeRatio: number;
  readonly sortinoRatio?: number;
  readonly ahpr: number;
  readonly ghpr: number;
  readonly lrCorrelation: number;
  readonly lrStandardError: number;
  readonly zScore: number;
  readonly zScoreConfidencePct: number;
  readonly marginLevelMinPct: number;

  // Trade breakdown
  readonly totalTrades: number;
  readonly totalDeals: number;
  readonly totalOrders: number;
  readonly shortTradesTotal: number;
  readonly shortTradesWon: number;
  readonly longTradesTotal: number;
  readonly longTradesWon: number;
  readonly profitTradesCount: number;
  readonly lossTradesCount: number;
  readonly largestProfitTrade: number;
  readonly largestLossTrade: number;
  readonly averageProfitTrade: number;
  readonly averageLossTrade: number;

  // Streaks & holding times
  readonly maxConsecutiveWinsCount: number;
  readonly maxConsecutiveWinsAmount: number;
  readonly maxConsecutiveLossesCount: number;
  readonly maxConsecutiveLossesAmount: number;
  readonly avgConsecutiveWins: number;
  readonly avgConsecutiveLosses: number;
  readonly minHoldingTimeSec: number;
  readonly maxHoldingTimeSec: number;
  readonly avgHoldingTimeSec: number;

  // Costs & execution parity metadata
  readonly totalCommission: number;
  readonly totalSwap: number;
  readonly totalFee: number;
  readonly stopsLevelPoints: number;
  readonly freezeLevelPoints: number;
  readonly freezeLevelLiveParityWarning: boolean;
  readonly freezeLevelWarningText?: string;
  readonly elapsedMs: number;
}

/** Point along the simulated Balance / Equity / Drawdown curve. */
export interface TesterEquityPoint {
  readonly timeMs: number;
  readonly barIndex: number;
  readonly balance: number;
  readonly equity: number;
  readonly drawdownAbs: number;
  readonly drawdownPct: number;
}

/** Simulated historical execution deal emitted by `@orrnn/mt5-simulator`. */
export interface TesterDealRecord {
  readonly id: string;
  readonly ticket: number;
  readonly orderTicket: number;
  readonly positionId: number;
  readonly timeMs: number;
  readonly symbol: string;
  readonly type: 'buy' | 'sell' | 'balance';
  readonly direction: 'in' | 'out' | 'in/out';
  readonly volume: number;
  readonly price: number;
  readonly sl: number;
  readonly tp: number;
  readonly commission: number;
  readonly swap: number;
  readonly fee: number;
  readonly profit: number;
  readonly balance: number;
  readonly mae?: number;
  readonly mfe?: number;
  readonly comment: string;
}

/** Simulated historical order emitted by `@orrnn/mt5-simulator`. */
export interface TesterOrderRecord {
  readonly id: string;
  readonly ticket: number;
  readonly timeMs: number;
  readonly symbol: string;
  readonly type:
    | 'buy'
    | 'sell'
    | 'buy_limit'
    | 'sell_limit'
    | 'buy_stop'
    | 'sell_stop'
    | 'buy_stop_limit'
    | 'sell_stop_limit';
  readonly state: 'filled' | 'placed' | 'canceled' | 'rejected' | 'expired' | 'requote';
  readonly volume: number;
  readonly filledVolume: number;
  readonly price: number;
  readonly sl: number;
  readonly tp: number;
  readonly fillTimeMs?: number;
  readonly comment: string;
}

/** Backtest journal log line stored in an isolated session ring buffer. */
export interface TesterJournalEntry {
  readonly id: string;
  readonly seq: number;
  readonly timeMs: number;
  readonly level: 'info' | 'warn' | 'error' | 'trade';
  readonly source: string;
  readonly message: string;
}

/** Active lifecycle state of the Strategy Tester session. */
export type TesterRunStatus =
  | 'idle'
  | 'downloading'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'error';

/** Sub-tabs rendered inside `StrategyTesterPanel`. */
export type TesterSubTabId =
  | 'settings'
  | 'inputs'
  | 'overview'
  | 'graph'
  | 'trades'
  | 'journal'
  | 'optimization';

/** Live execution progress snapshot for the current run. */
export interface TesterProgress {
  readonly completedBars: number;
  readonly totalBars: number;
  readonly pct: number;
  readonly ticksProcessed: number;
  readonly elapsedMs: number;
  readonly etaMs: number | null;
  readonly phaseLabel: string;
}

/** Disk cache statistics returned by Desktop `clientcore` `/api/v2/tester-cache/stats`. */
export interface DesktopCacheEntryMeta {
  readonly key: string;
  readonly rel_path: string;
  readonly size: number;
  readonly sha256: string;
  readonly created_at_ms: number;
  readonly last_access_ms: number;
}

/** Snapshot returned by `GET /api/v2/tester-cache/stats` on `127.0.0.1`. */
export interface DesktopCacheStats {
  readonly dir: string;
  readonly max_bytes: number;
  readonly used_bytes: number;
  readonly entry_count: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly corruption_rejects: number;
  readonly entries?: readonly DesktopCacheEntryMeta[];
}
