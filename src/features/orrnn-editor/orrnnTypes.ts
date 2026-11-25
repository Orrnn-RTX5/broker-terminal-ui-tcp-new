/* Copyright (c) 2026 Orrnn */

export type OrrnnScriptMode = 'indicator' | 'strategy' | 'algo';

export type OrrnnDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface OrrnnDiagnostic {
  code: string;
  severity: OrrnnDiagnosticSeverity;
  message: string;
  line: number;
  column: number;
  endColumn?: number;
}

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
  engine_kind: 'orrnn-vm-v1' | 'js-ir';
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

export interface Rx5VisualPlotDef {
  id: string;
  title: string;
  style: Rx5PlotStyle;
  color?: string;
  line_width?: number;
  pane: number;
}

export interface Rx5VisualHLineDef {
  id: string;
  title: string;
  price: number;
  color?: string;
  line_style?: 'solid' | 'dashed' | 'dotted';
  line_width?: number;
}

export interface Rx5VisualAlertDef {
  id: string;
  title: string;
  message?: string;
}

export interface Rx5VisualSchema {
  plots: Rx5VisualPlotDef[];
  hlines: Rx5VisualHLineDef[];
  drawings: string[];
  alerts: Rx5VisualAlertDef[];
}

export interface CompileOptions {
  scriptId?: string;
  authorId?: string;
  version?: string;
  includeSourceMap?: boolean;
  gpuCheck?: boolean;
  compiledUtc?: number;
  authorPubKey?: Uint8Array;
  authorSig?: Uint8Array;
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
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  barIndex?: number;
  isBarClosed?: boolean;
  isRealtime?: boolean;
  bid?: number;
  ask?: number;
}

export interface TickInput {
  time: number;
  bid: number;
  ask: number;
  volume?: number;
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
  lineWidth?: number;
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
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  lineWidth?: number;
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

export interface AlertOutput {
  id: string;
  title: string;
  message: string;
  time: number;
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
}

export interface OrderIntentOutput {
  action: string;
  symbol?: string;
  volume?: number;
  price?: number;
  sl?: number;
  tp?: number;
  ticket?: number;
  comment?: string;
  reduceOnly?: boolean;
  barTime?: number;
  barIndex?: number;
}

export interface RuntimeOutputs {
  plots: PlotSeriesOutput[];
  markers: MarkerOutput[];
  hlines: HLineOutput[];
  boxes: BoxOutput[];
  lines: LineOutput[];
  labels: LabelOutput[];
  tables: TableOutput[];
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

export interface IOrrnnCompiler {
  compileToRx5(source: string, opts?: CompileOptions): Promise<Uint8Array>;
}

export interface IOrrnnRuntime {
  loadRx5(bytes: Uint8Array, verifyKey?: Uint8Array): Promise<LoadedScriptHandle>;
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
  upsertScript(script: Omit<UserScriptRecord, 'updated_at'> & { base_version?: number }): Promise<UserScriptRecord>;
  deleteScript(scriptId: string): Promise<void>;
  upsertIndicator(
    instance: Omit<ChartIndicatorInstance, 'updated_at'> & { base_entity_rev?: number },
  ): Promise<ChartIndicatorInstance>;
  deleteIndicator(instanceId: string): Promise<void>;
  subscribe(listener: (delta: WorkspaceSyncDelta) => void): () => void;
  close(): void;
}
