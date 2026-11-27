/* Copyright (c) 2026 Orrnn */

export const HOST_MAX_GAS_PER_BAR = 2_000_000 as const;
export const HOST_MAX_HEAP_BYTES = 16 * 1024 * 1024;
export const MAX_TA_RING_LEN = 50_000 as const;
export const MAX_COLLECTIONS = 4_096 as const;
export const MAX_COLLECTION_ELEMS = 100_000 as const;
export const MAX_BOXES = 500 as const;
export const MAX_LINES = 500 as const;
export const MAX_LABELS = 500 as const;
export const MAX_POLYLINES = 100 as const;
export const MAX_TABLES = 20 as const;
export const MAX_MARKERS = 2_000 as const;
export const MAX_ALERTS = 500 as const;
export const MAX_SECURITY_STREAMS = 16 as const;
export const MAX_SECURITY_LOOKBACK = 50_000 as const;

export type OrrnnScriptMode = 'indicator' | 'strategy' | 'algo';
export type OrrnnEngineKind = 'orrnn-vm-v1' | 'js-ir';
export type OrrnnDiagnosticSeverity = 'error' | 'warning' | 'info';

export type Rx5InputType =
  | 'int'
  | 'float'
  | 'bool'
  | 'string'
  | 'color'
  | 'timeframe'
  | 'symbol'
  | 'source'
  | 'enum';

export interface Rx5ManifestInput {
  id: string;
  title?: string;
  type: Rx5InputType;
  defval: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  optimizable: boolean;
  group?: string;
  tooltip?: string;
  unit?: string;
}

export interface Rx5ManifestPermissions {
  place_orders: boolean;
  modify_orders: boolean;
  simulated_orders: boolean;
  read_account: boolean;
  request_history: boolean;
  emit_alerts: boolean;
  gpu_compute: boolean;
}

export interface Rx5Manifest {
  id: string;
  title: string;
  version: string;
  author_id: string;
  engine_kind: OrrnnEngineKind;
  mode: OrrnnScriptMode;
  overlay: boolean;
  separate_pane: boolean;
  inputs: Rx5ManifestInput[];
  required_symbols: string[];
  required_tfs: string[];
  max_bars_back: number;
  permissions: Rx5ManifestPermissions;
  gas_limit_per_bar: number;
  max_heap_bytes: number;
}

export type Rx5PlotStyle = 'line' | 'histogram' | 'columns' | 'area' | 'step' | 'circles';

export interface Rx5PlotSchema {
  id: string;
  title: string;
  style: Rx5PlotStyle;
  color?: string;
  line_width?: number;
  pane: number;
}

export interface Rx5HLineSchema {
  id: string;
  title: string;
  price: number;
  color?: string;
  line_style?: 'solid' | 'dashed' | 'dotted';
  line_width?: number;
}

export interface Rx5AlertSchema {
  id: string;
  title: string;
  message?: string;
}

export type Rx5VisualPlotDef = Rx5PlotSchema;
export type Rx5VisualHLineDef = Rx5HLineSchema;
export type Rx5VisualAlertDef = Rx5AlertSchema;

export interface Rx5VisualSchema {
  plots: Rx5PlotSchema[];
  hlines: Rx5HLineSchema[];
  drawings: string[];
  alerts: Rx5AlertSchema[];
}

export interface OrrnnDiagnostic {
  code: string;
  severity: OrrnnDiagnosticSeverity;
  message: string;
  line: number;
  column: number;
  endColumn?: number;
}

export interface CompileOptions {
  scriptId?: string;
  version?: string;
  authorId?: string;
  includeSourceMap?: boolean;
  gpuCheck?: boolean;
  compiledUtc?: number;
  flags?: number;
  serverOnly?: boolean;
  gasLimitPerBar?: number;
  maxHeapBytes?: number;
  /** Optional 32-byte Ed25519 public key (if signing externally or with authorPrivKey). */
  authorPubKey?: Uint8Array;
  /** Optional 32-byte Ed25519 seed or 64-byte private key for synchronous signing. */
  authorPrivKey?: Uint8Array;
  /** Alias of authorPrivKey matching runtime-contract. */
  signingPrivateKey?: Uint8Array;
  /** Optional 64-byte Ed25519 signature over "RX5-PKG-V1|" || contentSha256. */
  authorSig?: Uint8Array;
  /** Optional custom synchronous signer returning 64-byte Ed25519 signature over msg. */
  signFn?: (msg: Uint8Array) => Uint8Array;
}

export interface CompileResult {
  ok: boolean;
  diagnostics: OrrnnDiagnostic[];
  rx5Bytes?: Uint8Array;
  rx5Sha256?: string;
  manifest?: Rx5Manifest;
  visualSchema?: Rx5VisualSchema;
  compileTimeMs: number;
}

export interface BarInput {
  time: number;
  closeTime?: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  barIndex?: number;
  bid?: number;
  ask?: number;
  isBarClosed?: boolean;
  isRealtime?: boolean;
}

export interface TickInput {
  time: number;
  bid: number;
  ask: number;
  volume?: number;
}

export interface SymbolInfoInput {
  symbol?: string;
  baseCurrency?: string;
  quoteCurrency?: string;
  tickSize?: number;
  point?: number;
  tickValue?: number;
  contractSize?: number;
  digits?: number;
  minLot?: number;
  maxLot?: number;
  lotStep?: number;
  volumeLimit?: number;
  stopsLevel?: number;
  freezeLevel?: number;
  spread?: number;
  marginCurrency?: string;
  calcMode?: string;
  swapLong?: number;
  swapShort?: number;
  commissionPerLot?: number;
  marginRate?: number;
  quoteToAccountRate?: number;
}

export interface PositionSnapshot {
  ticket: string | number;
  symbol: string;
  side: 'buy' | 'sell';
  volume: number;
  openPrice: number;
  currentPrice: number;
  sl: number;
  tp: number;
  profit: number;
  swap: number;
  commission: number;
  magic: number;
  comment: string;
  openTime: number;
  botId?: string;
}

export type PendingOrderType =
  | 'buy_limit'
  | 'sell_limit'
  | 'buy_stop'
  | 'sell_stop'
  | 'buy_stop_limit'
  | 'sell_stop_limit';

export interface PendingOrderSnapshot {
  ticket: string | number;
  symbol: string;
  type: PendingOrderType;
  volume: number;
  price: number;
  stopLimitPrice?: number;
  sl: number;
  tp: number;
  magic: number;
  comment: string;
  setupTime: number;
  expiration: number;
  botId?: string;
}

export interface TradeEventInput {
  type: 'fill' | 'partial_fill' | 'close' | 'cancel' | 'reject' | 'modify' | '';
  ticket?: string | number;
  symbol?: string;
  volume?: number;
  price?: number;
  profit?: number;
  comment?: string;
  intentId?: string;
  dealTicket?: string | number;
}

export type OrderExecutionStatus =
  | 'intent_generated'
  | 'submitted'
  | 'accepted'
  | 'partially_filled'
  | 'filled'
  | 'rejected'
  | 'canceled'
  | 'expired'
  | 'unknown';

export interface OrderExecutionResult {
  intentId: string;
  status: OrderExecutionStatus;
  ticket?: string | number;
  dealTicket?: string | number;
  filledVolume?: number;
  remainingVolume?: number;
  price?: number;
  rejectCode?: string;
  rejectReason?: string;
  latencyMs?: number;
  updatedTimeMs?: number;
}

export interface HistoryOrderSnapshot {
  ticket: string | number;
  clientOrderId?: string;
  symbol: string;
  status: string;
  filledVolume: number;
  remainingVolume: number;
  price: number;
  rejectCode?: string;
  rejectReason?: string;
  magic?: number;
  time?: number;
}

export interface HistoryDealSnapshot {
  ticket: string | number;
  orderTicket?: string | number;
  symbol: string;
  side: 'buy' | 'sell' | string;
  volume: number;
  price: number;
  profit: number;
  commission: number;
  swap: number;
  time: number;
  magic: number;
  comment?: string;
}

export interface AccountStateInput {
  balance: number;
  equity: number;
  freeMargin: number;
  margin: number;
  positionSize: number;
  positionAvgPrice: number;
  positionPnl: number;
  positionCount: number;
  positions?: PositionSnapshot[];
  orders?: PendingOrderSnapshot[];
  currency?: string;
  leverage?: number;
  marginLevel?: number;
  stopOutLevel?: number;
  accountMode?: 'netting' | 'hedging';
  isDemo?: boolean;
  botId?: string;
  botMagic?: number;
  snapshotVersion?: number;
  snapshotTimeMs?: number;
  tradeAllowed?: boolean;
  algoAllowed?: boolean;
  historyOrders?: HistoryOrderSnapshot[];
  historyDeals?: HistoryDealSnapshot[];
  executionResults?: OrderExecutionResult[];
}

export interface PlotPoint {
  time: number;
  value: number;
  color?: string;
}

export interface PlotSeriesOutput {
  id: string;
  title: string;
  style: Rx5PlotStyle;
  color?: string;
  lineWidth: number;
  overlay: boolean;
  paneIndex: number;
  hasPointColors?: boolean;
  points: PlotPoint[];
}

export interface MarkerOutput {
  id: string;
  time: number;
  position: 'aboveBar' | 'belowBar' | 'inBar';
  shape: 'arrowUp' | 'arrowDown' | 'circle' | 'square';
  color?: string;
  text?: string;
  size?: number;
}

export interface HLineOutput {
  id: string;
  title: string;
  price: number;
  color?: string;
  lineStyle: 'solid' | 'dashed' | 'dotted';
  lineWidth: number;
  paneIndex: number;
}

export interface BoxOutput {
  id: string;
  leftTime: number;
  rightTime: number;
  topPrice: number;
  bottomPrice: number;
  borderColor?: string;
  bgColor?: string;
  borderWidth?: number;
  borderStyle?: 'solid' | 'dashed' | 'dotted';
  extend?: 'none' | 'left' | 'right' | 'both';
  text?: string;
  textColor?: string;
  textHAlign?: 'left' | 'center' | 'right';
  textVAlign?: 'top' | 'center' | 'bottom';
  textSize?: 'tiny' | 'small' | 'normal' | 'large' | 'huge';
  paneIndex: number;
}

export interface LineOutput {
  id: string;
  x1Time: number;
  y1Price: number;
  x2Time: number;
  y2Price: number;
  color?: string;
  width?: number;
  style?: 'solid' | 'dashed' | 'dotted';
  extend?: 'none' | 'left' | 'right' | 'both';
  paneIndex: number;
}

export interface LabelOutput {
  id: string;
  time: number;
  price: number;
  text: string;
  color?: string;
  textColor?: string;
  style?: 'label_up' | 'label_down' | 'label_left' | 'label_right' | 'label_center' | 'label_none' | 'none';
  size?: 'tiny' | 'small' | 'normal' | 'large' | 'huge';
  paneIndex: number;
}

export interface TableCellOutput {
  col: number;
  row: number;
  text: string;
  textColor?: string;
  bgColor?: string;
}

export interface TableOutput {
  id: string;
  position: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'middle_right';
  columns: number;
  rows: number;
  borderColor?: string;
  bgColor?: string;
  cells: TableCellOutput[];
  paneIndex: number;
}

export interface PolylinePointOutput {
  time: number;
  price: number;
}

export interface PolylineOutput {
  id: string;
  points: PolylinePointOutput[];
  curved?: boolean;
  closed?: boolean;
  lineColor?: string;
  fillColor?: string;
  lineWidth?: number;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  paneIndex: number;
}

export interface FillOutput {
  id: string;
  plot1Id: string;
  plot2Id: string;
  color?: string;
  title?: string;
  paneIndex: number;
}

export interface BgColorPointOutput {
  time: number;
  color: string;
}

export interface BgColorOutput {
  id: string;
  paneIndex: number;
  points: BgColorPointOutput[];
}

export interface BarColorPointOutput {
  time: number;
  color: string;
}

export interface BarColorOutput {
  id: string;
  points: BarColorPointOutput[];
}

export interface AlertOutput {
  id: string;
  title: string;
  message: string;
  time: number;
}

export type OrderIntentAction =
  | 'buy'
  | 'sell'
  | 'buy_limit'
  | 'sell_limit'
  | 'buy_stop'
  | 'sell_stop'
  | 'buy_stop_limit'
  | 'sell_stop_limit'
  | 'modify'
  | 'close'
  | 'close_partial'
  | 'close_side'
  | 'close_by'
  | 'close_all'
  | 'cancel'
  | 'cancel_all';

export interface OrderIntentOutput {
  intentId?: string;
  action: OrderIntentAction;
  symbol?: string;
  side?: 'buy' | 'sell';
  volume?: number;
  price?: number;
  stopLimitPrice?: number;
  sl?: number;
  tp?: number;
  ticket?: number;
  ticketId?: string;
  counterTicketId?: string;
  magic?: number;
  expiration?: number;
  scope?: 'owned' | 'all';
  filling?: 'fok' | 'ioc' | 'return';
  maxDeviation?: number;
  comment?: string;
  reduceOnly?: boolean;
  barTime: number;
  barIndex: number;
}

export interface RuntimeOutputs {
  plots: PlotSeriesOutput[];
  markers: MarkerOutput[];
  hlines: HLineOutput[];
  boxes: BoxOutput[];
  lines: LineOutput[];
  labels: LabelOutput[];
  tables: TableOutput[];
  polylines: PolylineOutput[];
  fills: FillOutput[];
  bgColors: BgColorOutput[];
  barColors: BarColorOutput[];
  orderIntents: OrderIntentOutput[];
  alerts: AlertOutput[];
}

export interface RuntimeStepResult {
  ok: boolean;
  gasUsed: number;
  heapBytes: number;
  error?: OrrnnDiagnostic;
}

export interface LoadedScriptHandle {
  id: string;
  sha256: string;
  manifest: Rx5Manifest;
  visualSchema: Rx5VisualSchema;
}

export interface LoadRx5Options {
  allowServerOnly?: boolean;
}

export interface IOrrnnCompiler {
  compileToRx5(source: string, opts?: CompileOptions): Promise<Uint8Array>;
}

export interface IOrrnnRuntime {
  loadRx5(bytes: Uint8Array, verifyKey?: Uint8Array, opts?: LoadRx5Options): Promise<LoadedScriptHandle>;
  stepBar(bar: BarInput): RuntimeStepResult;
  stepTick(tick: TickInput): RuntimeStepResult;
  getOutputs(): RuntimeOutputs;
  getStateSnapshot(): Uint8Array;
  restoreStateSnapshot(snapshot: Uint8Array): void;
  dispose(): void;
}

export class GasLimitError extends Error {
  readonly code = 'ORR3001';
  constructor(message = 'Execution gas limit exceeded') {
    super(message);
    this.name = 'GasLimitError';
  }
}

export class HeapLimitError extends Error {
  readonly code = 'ORR3002';
  constructor(message = 'VM heap limit exceeded') {
    super(message);
    this.name = 'HeapLimitError';
  }
}

export class PermissionDeniedError extends Error {
  readonly code = 'ORR3003';
  constructor(message = 'Script permission denied') {
    super(message);
    this.name = 'PermissionDeniedError';
  }
}

export class SignatureVerificationError extends Error {
  readonly code = 'ORR3004';
  constructor(message = 'RX5 integrity or signature verification failed') {
    super(message);
    this.name = 'SignatureVerificationError';
  }
}

export type IndicatorScopeMode = 'symbol_all_tf' | 'symbol_tf';

export interface UserScriptRecord {
  rev?: number;
  script_id: string;
  broker_id: string;
  account_login: number;
  name: string;
  mode: OrrnnScriptMode;
  source_orrnn: string;
  rx5_sha256: string;
  rx5_base64?: string;
  rx5_bytes_b64?: string;
  manifest?: Rx5Manifest;
  version: number;
  entity_rev?: number;
  deleted_at?: string | null;
  updated_at: string;
}

export interface ChartIndicatorInstance {
  rev?: number;
  instance_id: string;
  broker_id: string;
  account_login: number;
  symbol: string;
  timeframe: string;
  scope_mode: IndicatorScopeMode;
  script_id: string;
  builtin_id?: string | null;
  pane_id: string;
  inputs_json: Record<string, number | boolean | string>;
  style_json: Record<string, unknown>;
  visible: boolean;
  z_order: number;
  entity_rev: number;
  deleted_at?: string | null;
  updated_by_client: string;
  updated_at: string;
}

export interface WorkspaceSyncDelta {
  rev: number;
  entity_type: 'indicator' | 'algo' | 'script' | 'drawing';
  entity_id: string;
  op: 'upsert' | 'delete' | 'status';
  payload_json?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  origin_client_id: string;
  deleted_at?: string | null;
  created_at?: string;
}

export interface WorkspaceSnapshot {
  rev: number;
  scripts: UserScriptRecord[];
  indicators: ChartIndicatorInstance[];
}

export interface IWorkspaceSyncAdapter {
  getSnapshot(symbol?: string, timeframe?: string): Promise<WorkspaceSnapshot>;
  fetchScriptRx5?(scriptId: string): Promise<Uint8Array | null>;
  isDeletedTombstone?(entityType: 'indicator' | 'script', id: string): boolean;
  upsertScript(script: Omit<UserScriptRecord, 'updated_at'> & { base_version?: number }): Promise<UserScriptRecord>;
  deleteScript(scriptId: string): Promise<void>;
  upsertIndicator(
    instance: Omit<ChartIndicatorInstance, 'updated_at'> & { base_entity_rev?: number },
  ): Promise<ChartIndicatorInstance>;
  deleteIndicator(instanceId: string): Promise<void>;
  subscribe(listener: (delta: WorkspaceSyncDelta) => void): () => void;
  close(): void;
}
