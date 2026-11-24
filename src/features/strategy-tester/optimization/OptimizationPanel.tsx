import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Cpu,
  Download,
  Grid3x3,
  Info,
  Play,
  RotateCcw,
  ScatterChart,
  SlidersHorizontal,
  Square,
  Upload,
  Zap,
} from 'lucide-react';
import {
  FITNESS_CRITERIA,
  OptResultsTable,
  type FitnessCriterion,
  type ForwardSplitMode,
  type OptimizationPassResult,
} from './OptResultsTable';
import { OptHeatmap2D } from './OptHeatmap2D';
import { ForwardScatterPlot } from './ForwardScatterPlot';

export type ComputeBackendMode = 'auto' | 'cpu' | 'gpu';
export type OptimizationMode = 'disabled' | 'grid' | 'genetic' | 'all_symbols';
export type OptimizationParamType = 'int' | 'float' | 'bool' | 'enum' | 'string';

export const MAX_TDR_DISPATCH_MS = 150;
export const MAX_GPU_VRAM_MB = 512;
export const CANCEL_SLA_MS = 200;

export const COMPUTE_BACKEND_OPTIONS: readonly {
  value: ComputeBackendMode;
  label: string;
  shortDescription: string;
}[] = [
  {
    value: 'auto',
    label: 'Auto (Hybrid CPU + GPU)',
    shortDescription: 'GPU screens parameter grid; CPU 10^18 exact engine verifies Top 50-200.',
  },
  {
    value: 'cpu',
    label: 'CPU Multi-Core Only',
    shortDescription: 'Executes across bounded worker threads or native clientcore pool.',
  },
  {
    value: 'gpu',
    label: 'GPU Accelerated (WebGPU / Native)',
    shortDescription: 'Scaled-integer WGSL micro-dispatches (<=150ms) + CPU exact verification.',
  },
] as const;

export const OPTIMIZATION_MODE_OPTIONS: readonly {
  value: OptimizationMode;
  label: string;
}[] = [
  { value: 'disabled', label: 'Disabled' },
  { value: 'grid', label: 'Slow Complete Grid' },
  { value: 'genetic', label: 'Fast Genetic Algorithm' },
  { value: 'all_symbols', label: 'All Symbols in Market Watch' },
] as const;

export const FORWARD_SPLIT_OPTIONS: readonly {
  value: ForwardSplitMode;
  label: string;
}[] = [
  { value: 'no', label: 'No' },
  { value: '1/2', label: '1/2' },
  { value: '1/3', label: '1/3' },
  { value: '1/4', label: '1/4' },
  { value: 'custom', label: 'Custom Date' },
] as const;

export interface OptimizationParameterSpec {
  name: string;
  label?: string;
  type: OptimizationParamType;
  value: number | string | boolean;
  defaultValue?: number | string | boolean;
  optimize: boolean;
  start: number;
  step: number;
  stop: number;
  min?: number;
  max?: number;
  options?: readonly string[];
}

export interface OptimizationManifestInputEntry {
  name: string;
  label?: string;
  type: OptimizationParamType;
  defaultValue: number | string | boolean;
  start?: number;
  step?: number;
  stop?: number;
  min?: number;
  max?: number;
  options?: readonly string[];
}

export interface OptimizationManifestInput {
  scriptName?: string;
  flagGpuCompatible: boolean;
  gpuIneligibleReason?: string;
  inputs: readonly OptimizationManifestInputEntry[];
}

export interface GpuCapabilityInfo {
  webGpuSupported: boolean;
  nativeGpuSupported?: boolean;
  adapterName?: string;
  deviceLost?: boolean;
  maxVramBudgetMb?: number;
  maxDispatchMs?: number;
  cpuWorkers?: number;
}

export interface ComputeBackendResolution {
  requested: ComputeBackendMode;
  effective: 'cpu' | 'hybrid' | 'gpu';
  badgeText: string;
  detailText: string;
  tone: 'info' | 'warning' | 'neutral';
  usesGpu: boolean;
}

export type OptimizationRunPhase =
  | 'idle'
  | 'running_cpu'
  | 'gpu_screening'
  | 'cpu_verifying'
  | 'forward_oos'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface OptimizationProgress {
  phase: OptimizationRunPhase;
  completedPasses: number;
  totalPasses: number;
  elapsedMs: number;
  passesPerSec?: number;
  dedupCacheHits?: number;
  generation?: number;
  cancelLatencyMs?: number | null;
  errorMessage?: string | null;
}

export interface ParameterValidationResult {
  name: string;
  valid: boolean;
  stepCount: number;
  error: string | null;
}

export interface OptimizationConfigSummary {
  computeBackend: ComputeBackendMode;
  optimizationMode: OptimizationMode;
  fitnessCriterion: FitnessCriterion;
  forwardSplit: ForwardSplitMode;
  customForwardDate: string;
  parameters: OptimizationParameterSpec[];
  totalCombinations: number;
  valid: boolean;
  validationErrors: string[];
}

export function probeGpuCapability(override?: Partial<GpuCapabilityInfo>): GpuCapabilityInfo {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { gpu?: unknown; hardwareConcurrency?: number }) : undefined;
  const detectedWebGpu = Boolean(nav && 'gpu' in nav && nav.gpu !== undefined && nav.gpu !== null);
  const hwCores = nav && typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 1
    ? nav.hardwareConcurrency
    : 4;
  const defaultWorkers = Math.max(1, Math.min(hwCores - 1, 8));

  return {
    webGpuSupported: override?.webGpuSupported ?? detectedWebGpu,
    nativeGpuSupported: override?.nativeGpuSupported ?? false,
    adapterName: override?.adapterName,
    deviceLost: override?.deviceLost ?? false,
    maxVramBudgetMb: override?.maxVramBudgetMb ?? MAX_GPU_VRAM_MB,
    maxDispatchMs: override?.maxDispatchMs ?? MAX_TDR_DISPATCH_MS,
    cpuWorkers: override?.cpuWorkers ?? defaultWorkers,
  };
}

export function buildParametersFromManifest(
  manifest?: OptimizationManifestInput | null,
): OptimizationParameterSpec[] {
  if (!manifest || manifest.inputs.length === 0) return [];
  return manifest.inputs.map((entry) => {
    if (entry.type === 'bool') {
      return {
        name: entry.name,
        label: entry.label,
        type: 'bool',
        value: Boolean(entry.defaultValue),
        defaultValue: Boolean(entry.defaultValue),
        optimize: false,
        start: 0,
        step: 1,
        stop: 1,
        min: 0,
        max: 1,
      };
    }
    if (entry.type === 'enum') {
      const optionCount = entry.options?.length ?? 1;
      return {
        name: entry.name,
        label: entry.label,
        type: 'enum',
        value: entry.defaultValue,
        defaultValue: entry.defaultValue,
        optimize: false,
        start: entry.start ?? 0,
        step: entry.step ?? 1,
        stop: entry.stop ?? Math.max(0, optionCount - 1),
        min: 0,
        max: Math.max(0, optionCount - 1),
        options: entry.options,
      };
    }
    if (entry.type === 'string') {
      return {
        name: entry.name,
        label: entry.label,
        type: 'string',
        value: String(entry.defaultValue),
        defaultValue: String(entry.defaultValue),
        optimize: false,
        start: 0,
        step: 0,
        stop: 0,
      };
    }
    const val = typeof entry.defaultValue === 'number' && Number.isFinite(entry.defaultValue)
      ? entry.defaultValue
      : 0;
    const defaultStep = entry.step ?? (entry.type === 'int' ? 1 : 0.1);
    const defaultStart = entry.start ?? val;
    const defaultStop = entry.stop ?? (entry.type === 'int' ? val + defaultStep * 10 : Number((val + defaultStep * 10).toFixed(6)));
    return {
      name: entry.name,
      label: entry.label,
      type: entry.type,
      value: val,
      defaultValue: val,
      optimize: false,
      start: defaultStart,
      step: defaultStep,
      stop: defaultStop,
      min: entry.min,
      max: entry.max,
    };
  });
}

export function computeParameterStepCount(start: number, step: number, stop: number): number {
  if (!Number.isFinite(start) || !Number.isFinite(step) || !Number.isFinite(stop)) return 0;
  if (step <= 0 || stop < start) return 0;
  const rawSteps = (stop - start) / step;
  if (!Number.isFinite(rawSteps) || rawSteps < 0) return 0;
  return Math.floor(rawSteps + 1e-9) + 1;
}

export function validateParameterRange(param: OptimizationParameterSpec): ParameterValidationResult {
  if (param.type === 'string') {
    return {
      name: param.name,
      valid: !param.optimize,
      stepCount: 1,
      error: param.optimize ? 'String inputs cannot be optimized numerically.' : null,
    };
  }
  if (!param.optimize) {
    return { name: param.name, valid: true, stepCount: 1, error: null };
  }
  if (!Number.isFinite(param.start) || !Number.isFinite(param.step) || !Number.isFinite(param.stop)) {
    return {
      name: param.name,
      valid: false,
      stepCount: 0,
      error: `${param.name}: Start, Step, and Stop must be finite numbers.`,
    };
  }
  if (param.step <= 0) {
    return {
      name: param.name,
      valid: false,
      stepCount: 0,
      error: `${param.name}: Step must be greater than 0.`,
    };
  }
  if (param.stop < param.start) {
    return {
      name: param.name,
      valid: false,
      stepCount: 0,
      error: `${param.name}: Stop must be greater than or equal to Start.`,
    };
  }
  if (param.min !== undefined && param.start < param.min) {
    return {
      name: param.name,
      valid: false,
      stepCount: 0,
      error: `${param.name}: Start (${param.start}) is below minimum (${param.min}).`,
    };
  }
  if (param.max !== undefined && param.stop > param.max) {
    return {
      name: param.name,
      valid: false,
      stepCount: 0,
      error: `${param.name}: Stop (${param.stop}) exceeds maximum (${param.max}).`,
    };
  }
  if (param.type === 'int' && (!Number.isInteger(param.start) || !Number.isInteger(param.step) || !Number.isInteger(param.stop))) {
    return {
      name: param.name,
      valid: false,
      stepCount: 0,
      error: `${param.name}: Integer parameter requires whole-number Start/Step/Stop.`,
    };
  }
  const stepCount = computeParameterStepCount(param.start, param.step, param.stop);
  if (stepCount <= 0) {
    return {
      name: param.name,
      valid: false,
      stepCount: 0,
      error: `${param.name}: Parameter range yields 0 steps.`,
    };
  }
  return { name: param.name, valid: true, stepCount, error: null };
}

export function validateAllParameters(
  params: readonly OptimizationParameterSpec[],
  mode: OptimizationMode,
  customForwardDate = '',
  forwardSplit: ForwardSplitMode = 'no',
  dateBounds?: { from?: string; to?: string },
): {
  valid: boolean;
  totalCombinations: number;
  byName: Record<string, ParameterValidationResult>;
  errors: string[];
} {
  const byName: Record<string, ParameterValidationResult> = {};
  const errors: string[] = [];
  let totalCombinations = 1;
  let checkedCount = 0;

  for (const param of params) {
    const res = validateParameterRange(param);
    byName[param.name] = res;
    if (!res.valid && res.error) {
      errors.push(res.error);
    }
    if (param.optimize) {
      checkedCount += 1;
      if (res.stepCount > 0) {
        totalCombinations = Math.min(Number.MAX_SAFE_INTEGER, totalCombinations * res.stepCount);
      } else {
        totalCombinations = 0;
      }
    }
  }

  if (mode === 'disabled') {
    totalCombinations = 1;
  } else if (mode !== 'all_symbols' && checkedCount === 0) {
    totalCombinations = 0;
    errors.push('Select at least one parameter to optimize (or switch mode to Disabled / All Symbols).');
  }

  if (forwardSplit === 'custom') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customForwardDate)) {
      errors.push('Custom Forward Split requires a valid split date (YYYY-MM-DD).');
    } else if (dateBounds?.from && dateBounds?.to) {
      if (customForwardDate <= dateBounds.from || customForwardDate >= dateBounds.to) {
        errors.push(`Custom Forward Date must sit strictly between ${dateBounds.from} and ${dateBounds.to}.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    totalCombinations,
    byName,
    errors,
  };
}

export function resolveComputeBackendStatus(
  requested: ComputeBackendMode,
  flagGpuCompatible: boolean,
  capability: GpuCapabilityInfo,
  mode: OptimizationMode,
  gpuIneligibleReason?: string,
): ComputeBackendResolution {
  if (mode === 'disabled') {
    return {
      requested,
      effective: 'cpu',
      badgeText: 'CPU Single-Pass (Exact)',
      detailText: 'Single backtest pass always executes sequentially on exact 10^18 CPU.',
      tone: 'neutral',
      usesGpu: false,
    };
  }

  if (!flagGpuCompatible) {
    return {
      requested,
      effective: 'cpu',
      badgeText: 'CPU Mode — dynamic features used',
      detailText: gpuIneligibleReason || 'Script uses dynamic state (map.*/strings/unbounded loops); running on CPU Multi-Core Workers.',
      tone: 'warning',
      usesGpu: false,
    };
  }

  if (capability.deviceLost) {
    return {
      requested,
      effective: 'cpu',
      badgeText: 'CPU Fallback — GPU device lost',
      detailText: 'WebGPU device lost; safely resumed on CPU Multi-Core Workers.',
      tone: 'warning',
      usesGpu: false,
    };
  }

  const hasGpu = Boolean(capability.webGpuSupported || capability.nativeGpuSupported);
  if (requested !== 'cpu' && !hasGpu) {
    return {
      requested,
      effective: 'cpu',
      badgeText: 'CPU Fallback — WebGPU unavailable',
      detailText: `Running across ${capability.cpuWorkers ?? 1} CPU workers (WebGPU adapter not detected).`,
      tone: 'warning',
      usesGpu: false,
    };
  }

  if (requested === 'cpu') {
    return {
      requested,
      effective: 'cpu',
      badgeText: `CPU Multi-Core (${capability.cpuWorkers ?? 1} workers)`,
      detailText: '10^18 fixed-point simulation across bounded OPFS/Disk workers.',
      tone: 'neutral',
      usesGpu: false,
    };
  }

  const dispatchCap = capability.maxDispatchMs ?? MAX_TDR_DISPATCH_MS;
  const vramCap = capability.maxVramBudgetMb ?? MAX_GPU_VRAM_MB;
  if (requested === 'gpu') {
    return {
      requested,
      effective: 'gpu',
      badgeText: 'GPU Accelerated (WGSL → CPU Exact Verify)',
      detailText: `Scaled-int WGSL <=${dispatchCap}ms TDR slice, <=${vramCap}MB VRAM + Top-winner exact CPU verify.`,
      tone: 'info',
      usesGpu: true,
    };
  }

  return {
    requested,
    effective: 'hybrid',
    badgeText: 'Auto Hybrid (GPU Screen → CPU Exact Verify)',
    detailText: `GPU screens batches (<=${dispatchCap}ms slices, <=${vramCap}MB VRAM) while CPU verifies Top winners.`,
    tone: 'info',
    usesGpu: true,
  };
}

export interface OptimizationPanelProps {
  manifest?: OptimizationManifestInput | null;
  initialParameters?: OptimizationParameterSpec[];
  computeBackend?: ComputeBackendMode;
  onComputeBackendChange?: (backend: ComputeBackendMode) => void;
  optimizationMode?: OptimizationMode;
  onOptimizationModeChange?: (mode: OptimizationMode) => void;
  fitnessCriterion?: FitnessCriterion;
  onFitnessCriterionChange?: (criterion: FitnessCriterion) => void;
  forwardSplit?: ForwardSplitMode;
  onForwardSplitChange?: (split: ForwardSplitMode) => void;
  customForwardDate?: string;
  onCustomForwardDateChange?: (date: string) => void;
  dateBounds?: { from?: string; to?: string };
  marketWatchSymbols?: readonly string[];
  gpuCapability?: Partial<GpuCapabilityInfo>;
  progress?: OptimizationProgress;
  results?: readonly OptimizationPassResult[];
  onStartOptimization?: (config: OptimizationConfigSummary) => void;
  onCancelOptimization?: () => void;
  onApplyPass?: (pass: OptimizationPassResult) => void;
  onImportSet?: () => void;
  onExportSet?: (params: readonly OptimizationParameterSpec[]) => void;
  tr?: (text: string) => string;
}

const defaultTr = (text: string): string => text;

export const OptimizationPanel: React.FC<OptimizationPanelProps> = ({
  manifest = null,
  initialParameters,
  computeBackend: controlledBackend,
  onComputeBackendChange,
  optimizationMode: controlledMode,
  onOptimizationModeChange,
  fitnessCriterion: controlledCriterion,
  onFitnessCriterionChange,
  forwardSplit: controlledForwardSplit,
  onForwardSplitChange,
  customForwardDate: controlledCustomDate,
  onCustomForwardDateChange,
  dateBounds,
  marketWatchSymbols = [],
  gpuCapability: gpuCapabilityOverride,
  progress: controlledProgress,
  results = [],
  onStartOptimization,
  onCancelOptimization,
  onApplyPass,
  onImportSet,
  onExportSet,
  tr = defaultTr,
}) => {
  const [internalBackend, setInternalBackend] = useState<ComputeBackendMode>('auto');
  const [internalMode, setInternalMode] = useState<OptimizationMode>('genetic');
  const [internalCriterion, setInternalCriterion] = useState<FitnessCriterion>('complex_criterion_max');
  const [internalForwardSplit, setInternalForwardSplit] = useState<ForwardSplitMode>('no');
  const [internalCustomDate, setInternalCustomDate] = useState<string>('');
  const seededParameters = useMemo<OptimizationParameterSpec[]>(
    () => (
      initialParameters
        ? initialParameters.map((item) => ({ ...item }))
        : buildParametersFromManifest(manifest)
    ),
    [initialParameters, manifest],
  );
  const manifestIdentity = manifest ?? initialParameters ?? null;
  const [editsState, setEditsState] = useState<{
    source: unknown;
    overrides: Record<string, Partial<OptimizationParameterSpec>>;
  }>({ source: manifestIdentity, overrides: {} });
  const parameters = useMemo<OptimizationParameterSpec[]>(() => {
    const activeOverrides = editsState.source === manifestIdentity ? editsState.overrides : {};
    return seededParameters.map((item) => {
      const patch = activeOverrides[item.name];
      return patch ? { ...item, ...patch } : item;
    });
  }, [editsState, manifestIdentity, seededParameters]);
  const [activeSubTab, setActiveSubTab] = useState<'parameters' | 'results' | 'heatmap' | 'forward'>('parameters');
  const [selectedPassId, setSelectedPassId] = useState<number | null>(null);
  const [internalCancelLatencyMs, setInternalCancelLatencyMs] = useState<number | null>(null);
  const [internalCancelRequested, setInternalCancelRequested] = useState(false);

  const activeBackend = controlledBackend ?? internalBackend;
  const activeMode = controlledMode ?? internalMode;
  const activeCriterion = controlledCriterion ?? internalCriterion;
  const activeForwardSplit = controlledForwardSplit ?? internalForwardSplit;
  const activeCustomDate = controlledCustomDate ?? internalCustomDate;

  const capability = useMemo(
    () => probeGpuCapability(gpuCapabilityOverride),
    [gpuCapabilityOverride],
  );

  const flagGpuCompatible = manifest?.flagGpuCompatible ?? true;
  const backendStatus = useMemo(
    () => resolveComputeBackendStatus(
      activeBackend,
      flagGpuCompatible,
      capability,
      activeMode,
      manifest?.gpuIneligibleReason,
    ),
    [activeBackend, activeMode, capability, flagGpuCompatible, manifest?.gpuIneligibleReason],
  );

  const validation = useMemo(
    () => validateAllParameters(parameters, activeMode, activeCustomDate, activeForwardSplit, dateBounds),
    [activeCustomDate, activeForwardSplit, activeMode, dateBounds, parameters],
  );

  const optimizedParamNames = useMemo(() => {
    const checked = parameters.filter((p) => p.optimize && p.type !== 'string').map((p) => p.name);
    if (checked.length >= 2) return checked;
    return parameters.filter((p) => p.type !== 'string').map((p) => p.name);
  }, [parameters]);

  const isRunning = Boolean(
    controlledProgress
    && (controlledProgress.phase === 'running_cpu'
      || controlledProgress.phase === 'gpu_screening'
      || controlledProgress.phase === 'cpu_verifying'
      || controlledProgress.phase === 'forward_oos'),
  );
  const cancelInProgress = isRunning && internalCancelRequested;

  const progressPct = useMemo(() => {
    if (!controlledProgress || controlledProgress.totalPasses <= 0) return 0;
    return Math.max(0, Math.min(100, (controlledProgress.completedPasses / controlledProgress.totalPasses) * 100));
  }, [controlledProgress]);

  const handleBackendChange = (next: ComputeBackendMode) => {
    setInternalBackend(next);
    onComputeBackendChange?.(next);
  };

  const handleModeChange = (next: OptimizationMode) => {
    setInternalMode(next);
    onOptimizationModeChange?.(next);
  };

  const handleCriterionChange = (next: FitnessCriterion) => {
    setInternalCriterion(next);
    onFitnessCriterionChange?.(next);
  };

  const handleForwardSplitChange = (next: ForwardSplitMode) => {
    setInternalForwardSplit(next);
    onForwardSplitChange?.(next);
  };

  const handleCustomDateChange = (next: string) => {
    setInternalCustomDate(next);
    onCustomForwardDateChange?.(next);
  };

  const updateParam = useCallback((name: string, patch: Partial<OptimizationParameterSpec>) => {
    setEditsState((prev) => {
      const baseOverrides = prev.source === manifestIdentity ? prev.overrides : {};
      return {
        source: manifestIdentity,
        overrides: {
          ...baseOverrides,
          [name]: { ...(baseOverrides[name] ?? {}), ...patch },
        },
      };
    });
  }, [manifestIdentity]);

  const handleResetDefaults = useCallback(() => {
    setEditsState({ source: manifestIdentity, overrides: {} });
  }, [manifestIdentity]);

  const handleStart = useCallback(() => {
    setInternalCancelLatencyMs(null);
    setInternalCancelRequested(false);
    onStartOptimization?.({
      computeBackend: activeBackend,
      optimizationMode: activeMode,
      fitnessCriterion: activeCriterion,
      forwardSplit: activeForwardSplit,
      customForwardDate: activeCustomDate,
      parameters,
      totalCombinations: validation.totalCombinations,
      valid: validation.valid,
      validationErrors: validation.errors,
    });
  }, [
    activeBackend,
    activeCriterion,
    activeCustomDate,
    activeForwardSplit,
    activeMode,
    onStartOptimization,
    parameters,
    validation.errors,
    validation.totalCombinations,
    validation.valid,
  ]);

  const handleCancel = useCallback(() => {
    const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    setInternalCancelRequested(true);
    onCancelOptimization?.();
    const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    setInternalCancelLatencyMs(Math.max(0, Number((endMs - startMs).toFixed(2))));
  }, [onCancelOptimization]);

  const handleSelectAndApplyPass = useCallback((pass: OptimizationPassResult) => {
    setSelectedPassId(pass.passId);
    setEditsState((prev) => {
      const baseOverrides = prev.source === manifestIdentity ? prev.overrides : {};
      const nextOverrides = { ...baseOverrides };
      for (const param of seededParameters) {
        if (Object.prototype.hasOwnProperty.call(pass.params, param.name)) {
          nextOverrides[param.name] = {
            ...(nextOverrides[param.name] ?? {}),
            value: pass.params[param.name],
          };
        }
      }
      return {
        source: manifestIdentity,
        overrides: nextOverrides,
      };
    });
    onApplyPass?.(pass);
  }, [manifestIdentity, onApplyPass, seededParameters]);

  const badgeStyle: React.CSSProperties =
    backendStatus.tone === 'warning'
      ? {
          backgroundColor: 'var(--color-warning-dim)',
          border: '1px solid var(--color-warning)',
          color: 'var(--color-warning)',
        }
      : backendStatus.tone === 'info'
        ? {
            backgroundColor: 'var(--color-info-dim)',
            border: '1px solid var(--color-info)',
            color: 'var(--color-info)',
          }
        : {
            backgroundColor: 'var(--bg-quaternary)',
            border: '1px solid var(--border-secondary)',
            color: 'var(--text-secondary)',
          };

  const effectiveCancelMs = controlledProgress?.cancelLatencyMs ?? internalCancelLatencyMs;

  return (
    <div
      className="flex h-full min-h-0 flex-col select-none"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
      data-testid="optimization-panel-root"
    >
      {/* Top Configuration Strip */}
      <div
        className="flex flex-col gap-2 px-3 py-2 text-[12px]"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderBottom: '1px solid var(--border-primary)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            {/* Compute Backend Selector */}
            <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              <span>{tr('Compute')}</span>
              <select
                aria-label={tr('Compute Backend')}
                value={activeBackend}
                disabled={isRunning}
                onChange={(event) => handleBackendChange(event.target.value as ComputeBackendMode)}
                className="rounded-sm px-2 py-1 text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  border: '1px solid var(--border-secondary)',
                  color: 'var(--text-primary)',
                }}
              >
                {COMPUTE_BACKEND_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
                ))}
              </select>
            </label>

            {/* Capability / Fallback Badge */}
            <span
              data-testid="compute-capability-badge"
              title={tr(backendStatus.detailText)}
              className="inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-[11px] font-medium"
              style={badgeStyle}
            >
              {backendStatus.usesGpu ? (
                <Zap className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : backendStatus.tone === 'warning' ? (
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              ) : (
                <Cpu className="h-3 w-3 shrink-0" aria-hidden="true" />
              )}
              <span>{tr(backendStatus.badgeText)}</span>
            </span>

            {/* Optimization Mode Selector */}
            <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              <span>{tr('Optimization')}</span>
              <select
                aria-label={tr('Optimization Mode')}
                value={activeMode}
                disabled={isRunning}
                onChange={(event) => handleModeChange(event.target.value as OptimizationMode)}
                className="rounded-sm px-2 py-1 text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  border: '1px solid var(--border-secondary)',
                  color: 'var(--text-primary)',
                }}
              >
                {OPTIMIZATION_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
                ))}
              </select>
            </label>

            {/* 7 Fitness Criteria Selector */}
            <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              <span>{tr('Criterion')}</span>
              <select
                aria-label={tr('Fitness Criterion')}
                value={activeCriterion}
                disabled={isRunning || activeMode === 'disabled'}
                onChange={(event) => handleCriterionChange(event.target.value as FitnessCriterion)}
                className="rounded-sm px-2 py-1 text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  border: '1px solid var(--border-secondary)',
                  color: 'var(--text-primary)',
                }}
              >
                {FITNESS_CRITERIA.map((opt) => (
                  <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
                ))}
              </select>
            </label>

            {/* Forward Split Selector */}
            <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              <span>{tr('Forward')}</span>
              <select
                aria-label={tr('Forward Split')}
                value={activeForwardSplit}
                disabled={isRunning || activeMode === 'disabled'}
                onChange={(event) => handleForwardSplitChange(event.target.value as ForwardSplitMode)}
                className="rounded-sm px-2 py-1 text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  border: '1px solid var(--border-secondary)',
                  color: 'var(--text-primary)',
                }}
              >
                {FORWARD_SPLIT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{tr(opt.label)}</option>
                ))}
              </select>
            </label>

            {activeForwardSplit === 'custom' && (
              <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                <span>{tr('Split Date')}</span>
                <input
                  type="date"
                  aria-label={tr('Custom Forward Date')}
                  value={activeCustomDate}
                  min={dateBounds?.from}
                  max={dateBounds?.to}
                  disabled={isRunning}
                  onChange={(event) => handleCustomDateChange(event.target.value)}
                  className="rounded-sm px-2 py-0.5 text-[12px]"
                  style={{
                    backgroundColor: 'var(--bg-primary)',
                    border: '1px solid var(--border-secondary)',
                    color: 'var(--text-primary)',
                    fontFamily: 'var(--font-mono)',
                  }}
                />
              </label>
            )}
          </div>

          {/* Action Controls */}
          <div className="flex items-center gap-2">
            {isRunning ? (
              <button
                type="button"
                onClick={handleCancel}
                data-testid="optimization-cancel-btn"
                className="inline-flex items-center gap-1.5 rounded-sm px-3 py-1 text-[12px] font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--color-loss-dim)',
                  border: '1px solid var(--color-loss)',
                  color: 'var(--color-loss)',
                }}
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{cancelInProgress ? tr('Cancelling...') : tr('Cancel')}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!validation.valid}
                onClick={handleStart}
                data-testid="optimization-start-btn"
                className="inline-flex items-center gap-1.5 rounded-sm px-3 py-1 text-[12px] font-medium cursor-pointer disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  backgroundColor: 'var(--color-profit-dim)',
                  border: '1px solid var(--color-profit)',
                  color: 'var(--text-primary)',
                }}
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tr('Start Optimization')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Status / Progress / Constraints Row */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 text-[11px]"
          style={{ color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <span>
              {tr('Combinations')}:{' '}
              <strong style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
                {validation.totalCombinations.toLocaleString()}
              </strong>
            </span>
            {activeMode === 'genetic' && (
              <span className="inline-flex items-center gap-1">
                <Info className="h-3 w-3" aria-hidden="true" />
                {tr('Fast GA: step-index chromosomes · O(1) dedup · P=64..256 · 10% elitism · 25-gen convergence')}
              </span>
            )}
            {activeMode === 'all_symbols' && (
              <span>
                {tr('Market Watch scope')}: {marketWatchSymbols.length} {tr('symbols')}
              </span>
            )}
            {activeForwardSplit !== 'no' && (
              <span>
                {tr('Zero-leakage OOS re-run of Top clamp(25%, 100..1000)')}
              </span>
            )}
          </div>

          {controlledProgress && (
            <div className="flex items-center gap-2.5">
              <span>
                {tr('Phase')}: <strong style={{ color: 'var(--text-primary)' }}>{controlledProgress.phase}</strong>
              </span>
              <span style={{ fontFamily: 'var(--font-mono)' }}>
                {controlledProgress.completedPasses}/{controlledProgress.totalPasses} ({progressPct.toFixed(0)}%)
              </span>
              {controlledProgress.dedupCacheHits !== undefined && (
                <span style={{ fontFamily: 'var(--font-mono)' }}>
                  {tr('Cache hits')}: {controlledProgress.dedupCacheHits}
                </span>
              )}
              {effectiveCancelMs !== null && (
                <span
                  data-testid="cancel-latency-badge"
                  style={{
                    color: effectiveCancelMs <= CANCEL_SLA_MS ? 'var(--color-profit)' : 'var(--color-warning)',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  {tr('Cancel')}: {effectiveCancelMs}ms
                </span>
              )}
            </div>
          )}
        </div>

        {/* Live Progress Bar */}
        {controlledProgress && controlledProgress.totalPasses > 0 && (
          <div
            role="progressbar"
            aria-valuenow={Math.round(progressPct)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1.5 w-full overflow-hidden rounded-sm"
            style={{ backgroundColor: 'var(--bg-quaternary)' }}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${progressPct}%`,
                backgroundColor: controlledProgress.phase === 'cancelled'
                  ? 'var(--color-warning)'
                  : controlledProgress.phase === 'error'
                    ? 'var(--color-loss)'
                    : 'var(--color-profit)',
              }}
            />
          </div>
        )}

        {/* Validation Errors */}
        {!validation.valid && (
          <div
            role="alert"
            data-testid="optimization-validation-errors"
            className="flex items-start gap-2 rounded-sm px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--color-loss-dimmer)',
              border: '1px solid var(--color-loss-dim)',
              color: 'var(--color-loss)',
            }}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <div className="flex flex-col gap-0.5">
              {validation.errors.map((err) => (
                <span key={err}>{err}</span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Sub-Navigation Bar */}
      <div
        className="rtx-trade-view-bar flex shrink-0 items-center justify-between gap-2 px-2"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderBottom: '1px solid var(--border-primary)',
        }}
      >
        <div className="flex h-full items-center gap-1" role="tablist" aria-label={tr('Optimization views')}>
          {(
            [
              { id: 'parameters', label: 'Parameters', icon: SlidersHorizontal },
              { id: 'results', label: `Results (${results.length})`, icon: BarChart3 },
              { id: 'heatmap', label: '2D Heatmap', icon: Grid3x3 },
              { id: 'forward', label: 'Forward Scatter', icon: ScatterChart },
            ] as const
          ).map(({ id, label, icon: TabIcon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeSubTab === id}
              onClick={() => setActiveSubTab(id)}
              className="rtx-trade-subtab-btn inline-flex items-center gap-1.5 px-3 text-[12px]"
              style={{
                color: activeSubTab === id ? 'var(--text-primary)' : 'var(--text-secondary)',
                backgroundColor: activeSubTab === id ? 'var(--bg-secondary)' : 'transparent',
              }}
            >
              <TabIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tr(label)}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          {onImportSet && (
            <button
              type="button"
              onClick={onImportSet}
              className="inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-quaternary)',
                border: '1px solid var(--border-primary)',
                color: 'var(--text-secondary)',
              }}
            >
              <Upload className="h-3 w-3" aria-hidden="true" />
              <span>{tr('Import .set')}</span>
            </button>
          )}
          {onExportSet && (
            <button
              type="button"
              onClick={() => onExportSet(parameters)}
              className="inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-quaternary)',
                border: '1px solid var(--border-primary)',
                color: 'var(--text-secondary)',
              }}
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              <span>{tr('Export .set')}</span>
            </button>
          )}
          <button
            type="button"
            disabled={isRunning}
            onClick={handleResetDefaults}
            className="inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] cursor-pointer disabled:opacity-40"
            style={{
              backgroundColor: 'var(--bg-quaternary)',
              border: '1px solid var(--border-primary)',
              color: 'var(--text-secondary)',
            }}
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>{tr('Reset')}</span>
          </button>
        </div>
      </div>

      {/* Sub-Tab Content */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {activeSubTab === 'parameters' && (
          <div className="rtx-trade-scroll h-full overflow-auto" data-testid="optimization-param-grid">
            <table
              className="rtx-trade-table w-full border-collapse text-[12px]"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              <thead
                className="rtx-trade-table__head sticky top-0 z-10 select-none"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  borderBottom: '1px solid var(--border-primary)',
                  color: 'var(--text-secondary)',
                }}
              >
                <tr className="h-[30px]">
                  <th className="w-20 px-2 text-center text-[11px] font-medium uppercase">{tr('Optimize')}</th>
                  <th className="px-2 text-left text-[11px] font-medium uppercase">{tr('Param')}</th>
                  <th className="w-28 px-2 text-right text-[11px] font-medium uppercase">{tr('Value')}</th>
                  <th className="w-28 px-2 text-right text-[11px] font-medium uppercase">{tr('Start')}</th>
                  <th className="w-28 px-2 text-right text-[11px] font-medium uppercase">{tr('Step')}</th>
                  <th className="w-28 px-2 text-right text-[11px] font-medium uppercase">{tr('Stop')}</th>
                  <th className="w-20 px-2 text-right text-[11px] font-medium uppercase">{tr('Steps')}</th>
                </tr>
              </thead>
              <tbody>
                {parameters.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="h-24 text-center text-[12px]"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      {tr('Load a compiled .rx5 script manifest to populate optimization parameters.')}
                    </td>
                  </tr>
                ) : parameters.map((param, index) => {
                  const rowValidation = validation.byName[param.name];
                  const isNumericRange = param.type === 'int' || param.type === 'float';
                  const isOptimizable = param.type !== 'string';
                  const rowBg = index % 2 === 0 ? 'var(--bg-secondary)' : 'var(--bg-tertiary)';
                  return (
                    <tr
                      key={param.name}
                      data-param-row={param.name}
                      className="rtx-trade-row h-[30px]"
                      style={{
                        height: '30px',
                        backgroundColor: rowBg,
                        borderBottom: '1px solid var(--border-primary)',
                      }}
                    >
                      <td className="px-2 text-center">
                        <input
                          type="checkbox"
                          aria-label={`${tr('Optimize')} ${param.name}`}
                          checked={param.optimize}
                          disabled={!isOptimizable || isRunning}
                          onChange={(event) => updateParam(param.name, { optimize: event.target.checked })}
                        />
                      </td>
                      <td className="px-2 text-left font-medium">
                        <div className="flex items-center gap-1.5">
                          <span>{param.label || param.name}</span>
                          <span
                            className="rounded-sm px-1 text-[10px]"
                            style={{
                              backgroundColor: 'var(--bg-quaternary)',
                              color: 'var(--text-tertiary)',
                              fontFamily: 'var(--font-mono)',
                            }}
                          >
                            {param.type}
                          </span>
                        </div>
                      </td>
                      <td className="px-2 text-right">
                        {param.type === 'bool' ? (
                          <input
                            type="checkbox"
                            aria-label={`${param.name} ${tr('Value')}`}
                            checked={Boolean(param.value)}
                            disabled={isRunning}
                            onChange={(event) => updateParam(param.name, { value: event.target.checked })}
                          />
                        ) : param.type === 'enum' && param.options ? (
                          <select
                            aria-label={`${param.name} ${tr('Value')}`}
                            value={String(param.value)}
                            disabled={isRunning}
                            onChange={(event) => updateParam(param.name, { value: event.target.value })}
                            className="w-full rounded-sm px-1.5 py-0.5 text-[12px]"
                            style={{
                              backgroundColor: 'var(--bg-primary)',
                              border: '1px solid var(--border-secondary)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            {param.options.map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type={isNumericRange ? 'number' : 'text'}
                            aria-label={`${param.name} ${tr('Value')}`}
                            value={String(param.value)}
                            step={param.type === 'int' ? 1 : 'any'}
                            disabled={isRunning}
                            onChange={(event) => updateParam(param.name, {
                              value: isNumericRange ? Number(event.target.value) : event.target.value,
                            })}
                            className="w-full rounded-sm px-1.5 py-0.5 text-right text-[12px]"
                            style={{
                              backgroundColor: 'var(--bg-primary)',
                              border: '1px solid var(--border-secondary)',
                              color: 'var(--text-primary)',
                              fontFamily: 'var(--font-mono)',
                            }}
                          />
                        )}
                      </td>
                      <td className="px-2 text-right">
                        <input
                          type="number"
                          aria-label={`${param.name} ${tr('Start')}`}
                          value={Number.isFinite(param.start) ? param.start : ''}
                          disabled={!isOptimizable || !param.optimize || isRunning}
                          step={param.type === 'int' ? 1 : 'any'}
                          onChange={(event) => updateParam(param.name, { start: Number(event.target.value) })}
                          className="w-full rounded-sm px-1.5 py-0.5 text-right text-[12px] disabled:opacity-45"
                          style={{
                            backgroundColor: 'var(--bg-primary)',
                            border: '1px solid var(--border-secondary)',
                            color: 'var(--text-primary)',
                            fontFamily: 'var(--font-mono)',
                          }}
                        />
                      </td>
                      <td className="px-2 text-right">
                        <input
                          type="number"
                          aria-label={`${param.name} ${tr('Step')}`}
                          value={Number.isFinite(param.step) ? param.step : ''}
                          disabled={!isOptimizable || !param.optimize || isRunning}
                          step={param.type === 'int' ? 1 : 'any'}
                          onChange={(event) => updateParam(param.name, { step: Number(event.target.value) })}
                          className="w-full rounded-sm px-1.5 py-0.5 text-right text-[12px] disabled:opacity-45"
                          style={{
                            backgroundColor: 'var(--bg-primary)',
                            border: '1px solid var(--border-secondary)',
                            color: 'var(--text-primary)',
                            fontFamily: 'var(--font-mono)',
                          }}
                        />
                      </td>
                      <td className="px-2 text-right">
                        <input
                          type="number"
                          aria-label={`${param.name} ${tr('Stop')}`}
                          value={Number.isFinite(param.stop) ? param.stop : ''}
                          disabled={!isOptimizable || !param.optimize || isRunning}
                          step={param.type === 'int' ? 1 : 'any'}
                          onChange={(event) => updateParam(param.name, { stop: Number(event.target.value) })}
                          className="w-full rounded-sm px-1.5 py-0.5 text-right text-[12px] disabled:opacity-45"
                          style={{
                            backgroundColor: 'var(--bg-primary)',
                            border: '1px solid var(--border-secondary)',
                            color: 'var(--text-primary)',
                            fontFamily: 'var(--font-mono)',
                          }}
                        />
                      </td>
                      <td
                        className="px-2 text-right font-mono"
                        data-param-steps={param.name}
                        style={{
                          fontFamily: 'var(--font-mono)',
                          color: rowValidation && !rowValidation.valid
                            ? 'var(--color-loss)'
                            : param.optimize
                              ? 'var(--color-profit)'
                              : 'var(--text-tertiary)',
                        }}
                      >
                        {rowValidation?.valid ? (
                          <span className="inline-flex items-center gap-1">
                            {param.optimize && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
                            {rowValidation.stepCount}
                          </span>
                        ) : (
                          tr('Err')
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {activeSubTab === 'results' && (
          <OptResultsTable
            results={results}
            forwardEnabled={activeForwardSplit !== 'no'}
            criterion={activeCriterion}
            selectedPassId={selectedPassId}
            onSelectPass={(pass) => setSelectedPassId(pass.passId)}
            onApplyPass={handleSelectAndApplyPass}
            parameterNames={parameters.filter((p) => p.optimize).map((p) => p.name)}
            showSymbolColumn={activeMode === 'all_symbols'}
            tr={tr}
          />
        )}

        {activeSubTab === 'heatmap' && (
          <OptHeatmap2D
            results={results}
            parameterNames={optimizedParamNames}
            selectedPassId={selectedPassId}
            onSelectPass={(pass) => setSelectedPassId(pass.passId)}
            tr={tr}
          />
        )}

        {activeSubTab === 'forward' && (
          <ForwardScatterPlot
            results={results}
            forwardSplit={activeForwardSplit}
            customForwardDate={activeCustomDate}
            selectedPassId={selectedPassId}
            onSelectPass={(pass) => setSelectedPassId(pass.passId)}
            tr={tr}
          />
        )}
      </div>
    </div>
  );
};
