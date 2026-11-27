/* Copyright (c) 2026 Orrnn */

export {
  OrrnnEditorPanel,
  DEFAULT_ORRNN_TEMPLATES,
  type OrrnnEditorPanelProps,
  type OrrnnScriptTemplate,
} from './OrrnnEditorPanel';
export {
  IndicatorInputsDialog,
  type IndicatorInputsDialogProps,
} from './IndicatorInputsDialog';
export {
  StrategyPropertiesDialog,
  type StrategyPropertiesDialogProps,
  type StrategyPropertiesResult,
} from './StrategyPropertiesDialog';
export {
  OrrnnCompilerService,
  OrrnnWorkspaceSyncService,
  base64ToUint8,
  uint8ToBase64,
  createClientOriginId,
  createScriptUuid,
  deriveIndicatorInstanceUuid,
  type CompilerWorkerClientPort,
  type WorkspaceSyncServiceOptions,
} from './orrnnCompilerService';
export {
  OrrnnIndicatorHost,
  OrrnnDrawingsPrimitive,
  resolveOrrnnColorToken,
  resolveOrrnnColorWithAlpha,
  type HostedIndicatorEntry,
  type IndicatorWorkerClientPort,
  type RenderedPrimitiveSnapshot,
  type ResolvedOrrnnColor,
} from './orrnnIndicatorHost';
export {
  compileOrrnnSource,
  OBC_MAGIC,
  Op,
  MARKET_FIELDS,
  ACCOUNT_FIELDS,
  type CompiledBytecodeProgram,
  type CompiledFunctionMeta,
} from './orrnnCompilerCore';
export { OrrnnVm, OrrnnIndicatorVm, OrrnnStrategyVm, OrrnnAlgoVm, type OrrnnVmPolicy } from './orrnnVmCore';
export {
  encodeRx5Package,
  decodeAndVerifyRx5,
  decodeAndVerifyRx5Async,
  ed25519VerifyAsync,
  encodeCanonicalCbor,
  decodeCanonicalCbor,
  castagnoliCrc32c,
  sha256Bytes,
  sha256Hex,
  RX5_MAGIC,
  RX5_MAX_PACKAGE_BYTES,
  RX5_FLAG_PROTECTED,
  RX5_FLAG_SERVER_ONLY,
} from './orrnnRx5Codec';
export {
  ORRNN_API_CATALOG,
  extractCursorTokenContext,
  matchOrrnnAutocomplete,
  type OrrnnApiEntry,
  type CursorTokenContext,
} from './orrnnApiCatalog';
export {
  signRx5PackageBytes,
  type SignedRx5Result,
} from './orrnnRx5Sign';
export {
  LOCAL_ORRNN_CHANGED_EVENT,
  folderForScriptMode,
  notifyLocalOrrnnChanged,
  getLocalOrrnnInfo,
  listLocalOrrnnScripts,
  saveLocalOrrnnScript,
  readLocalRx5Bytes,
  deleteLocalOrrnnScript,
  openLocalDataFolder,
  loadPersistedBotSettings,
  savePersistedBotSettings,
  listPersistedBotSettings,
  deletePersistedBotSettings,
  decodeLocalRx5ManifestTitle,
  type LocalOrrnnFolder,
  type LocalOrrnnScriptEntry,
  type LocalOrrnnDataInfo,
  type PersistedLocalBotSettings,
} from './orrnnLocalStorage';
export {
  LocalAlgoRunnerManager,
  localAlgoRunner,
  buildLocalBotKey,
  type LocalBotLogEntry,
  type LocalAttachedBotState,
  type AttachLocalBotInput,
  type LocalAlgoRunnerDeps,
} from './localAlgoRunner';
export * from './orrnnTypes';
