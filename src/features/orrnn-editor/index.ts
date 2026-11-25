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
export { compileOrrnnSource, OBC_MAGIC, Op, MARKET_FIELDS } from './orrnnCompilerCore';
export { OrrnnIndicatorVm } from './orrnnVmCore';
export {
  encodeRx5Package,
  decodeAndVerifyRx5,
  encodeCanonicalCbor,
  decodeCanonicalCbor,
  castagnoliCrc32c,
  sha256Bytes,
  sha256Hex,
  RX5_MAGIC,
  RX5_MAX_PACKAGE_BYTES,
} from './orrnnRx5Codec';
export * from './orrnnTypes';
