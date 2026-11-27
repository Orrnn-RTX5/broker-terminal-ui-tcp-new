/* Copyright (c) 2026 Orrnn */

import { OBC_MAGIC, Op } from '../features/orrnn-editor/orrnnCompilerCore';
import { encodeCanonicalCbor, encodeRx5Package, sha256Bytes } from '../features/orrnn-editor/orrnnRx5Codec';
import { OrrnnIndicatorVm } from '../features/orrnn-editor/orrnnVmCore';
import type {
  BarInput,
  LoadedScriptHandle,
  OrrnnDiagnostic,
  RuntimeOutputs,
  RuntimeStepResult,
  SymbolInfoInput,
  TickInput,
} from '../features/orrnn-editor/orrnnTypes';

let workerVmWarmed = false;

/**
 * Pre-warms RX5 decode/verify and the linear packed-bar VM path once per worker isolate
 * so the first chart indicator avoids a cold V8 JIT stall.
 */
function warmWorkerVmOnce(): void {
  if (workerVmWarmed) return;
  workerVmWarmed = true;
  try {
    const srcSha = sha256Bytes(new Uint8Array(0));
    const compiledPayload = encodeCanonicalCbor({
      magic: OBC_MAGIC,
      version: 2,
      registerCount: 4,
      varCount: 1,
      stateCount: 0,
      seriesNames: ['__mkt_close'],
      functions: [],
      stateInitPc: 0,
      initPc: 0,
      barPc: 1,
      tickPc: 1,
      instructions: [
        [Op.HALT, 0, 0, 0, 0, 0],
        [Op.LOAD_MARKET, 0, 3, 0, 0, 0],
        [Op.CALL_BUILTIN, 1, 0, 0, 0, 1],
        [Op.CALL_BUILTIN, 2, 1, 1, 1, 1],
        [Op.HALT, 0, 0, 0, 0, 0],
      ],
    });
    const rx5 = encodeRx5Package({
      manifest: {
        id: 'worker_warmup',
        title: 'Warmup',
        version: '1.0.0',
        author_id: 'system',
        engine_kind: 'orrnn-vm-v1',
        mode: 'indicator',
        overlay: true,
        separate_pane: false,
        inputs: [],
        required_symbols: [],
        required_tfs: [],
        max_bars_back: 16,
        permissions: {
          place_orders: false,
          modify_orders: false,
          simulated_orders: false,
          read_account: false,
          request_history: false,
          emit_alerts: false,
          gpu_compute: false,
        },
        gas_limit_per_bar: 10_000,
        max_heap_bytes: 256 * 1024,
      },
      constPool: encodeCanonicalCbor(['ta.sma', 'plot']),
      compiledPayload,
      visualSchema: { plots: [], hlines: [], drawings: [], alerts: [] },
      srcSha256: srcSha,
    });
    const vm = new OrrnnIndicatorVm();
    vm.loadRx5Sync(rx5);
    const bars = new Float64Array(16);
    bars[0] = 1_700_000_000; bars[1] = 1; bars[2] = 1; bars[3] = 1; bars[4] = 1; bars[5] = 1; bars[6] = 0; bars[7] = 1;
    bars[8] = 1_700_000_060; bars[9] = 1; bars[10] = 1; bars[11] = 1; bars[12] = 1; bars[13] = 1; bars[14] = 1; bars[15] = 1;
    vm.executePackedBarsForPort(bars);
    vm.dispose();
  } catch {
    // Non-fatal if environment prevents synchronous warmup
  }
}

export interface WorkerSecondarySeriesInput {
  symbol: string;
  timeframe: string;
  bars: BarInput[];
}

export interface WorkerSecondaryTickInput {
  symbol: string;
  tick: TickInput;
}

export interface WorkerSecondaryBarUpdate {
  symbol: string;
  timeframe: string;
  bar: BarInput;
}

export type IndicatorWorkerRequest =
  | {
      type: 'load';
      requestId: string;
      instanceId: string;
      rx5Bytes: Uint8Array;
      inputs?: Record<string, number | boolean | string>;
      symbolInfo?: SymbolInfoInput;
      timeframe?: string;
      secondarySeries?: WorkerSecondarySeriesInput[];
      secondaryTicks?: WorkerSecondaryTickInput[];
    }
  | {
      type: 'execute_bars';
      requestId: string;
      instanceId: string;
      rx5Bytes?: Uint8Array;
      bars?: BarInput[];
      packedBars?: Float64Array;
      inputs?: Record<string, number | boolean | string>;
      symbolInfo?: SymbolInfoInput;
      timeframe?: string;
      secondarySeries?: WorkerSecondarySeriesInput[];
      secondaryTicks?: WorkerSecondaryTickInput[];
    }
  | {
      type: 'step_bar';
      requestId: string;
      instanceId: string;
      bar: BarInput;
      symbolInfo?: SymbolInfoInput;
      timeframe?: string;
      secondaryBars?: WorkerSecondaryBarUpdate[];
    }
  | {
      type: 'step_tick';
      requestId: string;
      instanceId: string;
      tick: TickInput;
      secondaryTicks?: WorkerSecondaryTickInput[];
    }
  | {
      type: 'set_market_context';
      requestId: string;
      instanceId: string;
      symbolInfo?: SymbolInfoInput;
      timeframe?: string;
      secondarySeries?: WorkerSecondarySeriesInput[];
      secondaryTicks?: WorkerSecondaryTickInput[];
    }
  | {
      type: 'dispose';
      requestId: string;
      instanceId: string;
    };

export interface PackedPlotTransfer {
  plotIndex: number;
  data: Float64Array;
}

export interface IndicatorWorkerResponse {
  type: 'load_result' | 'execute_result' | 'step_result' | 'context_result' | 'dispose_result' | 'error';
  requestId: string;
  instanceId: string;
  handle?: LoadedScriptHandle;
  stepResult?: RuntimeStepResult;
  outputs?: RuntimeOutputs;
  packedPlots?: PackedPlotTransfer[];
  elapsedMs?: number;
  totalGasUsed?: number;
  error?: OrrnnDiagnostic | string;
}

export interface IndicatorWorkerPortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<IndicatorWorkerRequest>) => void) | null;
}

export class IndicatorWorkerRuntimeHost {
  private readonly instances = new Map<string, OrrnnIndicatorVm>();

  constructor() {
    warmWorkerVmOnce();
  }

  async handle(req: IndicatorWorkerRequest): Promise<IndicatorWorkerResponse> {
    return this.handleSync(req);
  }

  handleSync(req: IndicatorWorkerRequest): IndicatorWorkerResponse {
    return this.handleSyncWithTransfer(req, false).response;
  }

  private applyContext(
    vm: OrrnnIndicatorVm,
    ctx: {
      symbolInfo?: SymbolInfoInput;
      timeframe?: string;
      secondarySeries?: WorkerSecondarySeriesInput[];
      secondaryTicks?: WorkerSecondaryTickInput[];
    },
  ): void {
    if (ctx.symbolInfo) vm.setSymbolInfo(ctx.symbolInfo);
    if (ctx.timeframe) vm.setTimeframe(ctx.timeframe);
    if (ctx.secondarySeries) {
      for (let i = 0; i < ctx.secondarySeries.length; i++) {
        const s = ctx.secondarySeries[i];
        vm.setSecondarySeries(s.symbol, s.timeframe, s.bars);
      }
    }
    if (ctx.secondaryTicks) {
      for (let i = 0; i < ctx.secondaryTicks.length; i++) {
        const t = ctx.secondaryTicks[i];
        vm.setSecondaryTick(t.symbol, t.tick);
      }
    }
  }

  handleSyncWithTransfer(
    req: IndicatorWorkerRequest,
    forPort = true,
  ): { response: IndicatorWorkerResponse; transfer: Transferable[] } {
    const startMs = performance.now();
    const transfer: Transferable[] = [];
    try {
      switch (req.type) {
        case 'load': {
          const existing = this.instances.get(req.instanceId);
          existing?.dispose();
          const vm = new OrrnnIndicatorVm();
          if (req.inputs) vm.setInputOverrides(req.inputs);
          if (req.symbolInfo !== undefined || req.timeframe !== undefined || req.secondarySeries !== undefined || req.secondaryTicks !== undefined) {
            this.applyContext(vm, req);
          }
          const handle = vm.loadRx5Sync(req.rx5Bytes);
          this.instances.set(req.instanceId, vm);
          return {
            response: {
              type: 'load_result',
              requestId: req.requestId,
              instanceId: req.instanceId,
              handle,
              elapsedMs: performance.now() - startMs,
            },
            transfer,
          };
        }

        case 'execute_bars': {
          let vm = this.instances.get(req.instanceId);
          let handle: LoadedScriptHandle | undefined;
          const hasContext =
            req.symbolInfo !== undefined ||
            req.timeframe !== undefined ||
            req.secondarySeries !== undefined ||
            req.secondaryTicks !== undefined;
          if (!vm && req.rx5Bytes) {
            vm = new OrrnnIndicatorVm();
            if (req.inputs) vm.setInputOverrides(req.inputs);
            if (hasContext) this.applyContext(vm, req);
            handle = vm.loadRx5Sync(req.rx5Bytes);
            this.instances.set(req.instanceId, vm);
          } else if (vm && hasContext) {
            this.applyContext(vm, req);
          }
          if (!vm) {
            return {
              response: {
                type: 'error',
                requestId: req.requestId,
                instanceId: req.instanceId,
                error: `Indicator instance '${req.instanceId}' not loaded`,
              },
              transfer,
            };
          }
          if (forPort && req.packedBars) {
            const exec = vm.executePackedBarsForPort(req.packedBars, req.inputs);
            for (let i = 0; i < exec.packedPlots.length; i++) {
              transfer.push(exec.packedPlots[i].data.buffer);
            }
            return {
              response: {
                type: 'execute_result',
                requestId: req.requestId,
                instanceId: req.instanceId,
                handle,
                stepResult: exec.stepResult,
                outputs: exec.outputs,
                packedPlots: exec.packedPlots.length > 0 ? exec.packedPlots : undefined,
                totalGasUsed: exec.totalGasUsed,
                elapsedMs: performance.now() - startMs,
              },
              transfer,
            };
          }
          const exec = req.packedBars
            ? vm.executePackedBars(req.packedBars, req.inputs)
            : vm.executeBars(req.bars ?? [], req.inputs);
          return {
            response: {
              type: 'execute_result',
              requestId: req.requestId,
              instanceId: req.instanceId,
              handle,
              stepResult: exec.stepResult,
              outputs: exec.outputs,
              totalGasUsed: exec.totalGasUsed,
              elapsedMs: performance.now() - startMs,
            },
            transfer,
          };
        }

        case 'step_bar': {
          const vm = this.instances.get(req.instanceId);
          if (!vm) {
            return {
              response: {
                type: 'error',
                requestId: req.requestId,
                instanceId: req.instanceId,
                error: `Indicator instance '${req.instanceId}' not loaded`,
              },
              transfer,
            };
          }
          if (req.symbolInfo) vm.setSymbolInfo(req.symbolInfo);
          if (req.timeframe) vm.setTimeframe(req.timeframe);
          if (req.secondaryBars) {
            for (let i = 0; i < req.secondaryBars.length; i++) {
              const sb = req.secondaryBars[i];
              vm.pushSecondaryBar(sb.symbol, sb.timeframe, sb.bar);
            }
          }
          const stepResult = vm.stepBar(req.bar);
          return {
            response: {
              type: 'step_result',
              requestId: req.requestId,
              instanceId: req.instanceId,
              stepResult,
              outputs: vm.getOutputs(),
              elapsedMs: performance.now() - startMs,
            },
            transfer,
          };
        }

        case 'step_tick': {
          const vm = this.instances.get(req.instanceId);
          if (!vm) {
            return {
              response: {
                type: 'error',
                requestId: req.requestId,
                instanceId: req.instanceId,
                error: `Indicator instance '${req.instanceId}' not loaded`,
              },
              transfer,
            };
          }
          if (req.secondaryTicks) {
            for (let i = 0; i < req.secondaryTicks.length; i++) {
              const st = req.secondaryTicks[i];
              vm.setSecondaryTick(st.symbol, st.tick);
            }
          }
          const stepResult = vm.stepTick(req.tick);
          return {
            response: {
              type: 'step_result',
              requestId: req.requestId,
              instanceId: req.instanceId,
              stepResult,
              outputs: vm.getOutputs(),
              elapsedMs: performance.now() - startMs,
            },
            transfer,
          };
        }

        case 'set_market_context': {
          const vm = this.instances.get(req.instanceId);
          if (!vm) {
            return {
              response: {
                type: 'error',
                requestId: req.requestId,
                instanceId: req.instanceId,
                error: `Indicator instance '${req.instanceId}' not loaded`,
              },
              transfer,
            };
          }
          this.applyContext(vm, req);
          return {
            response: {
              type: 'context_result',
              requestId: req.requestId,
              instanceId: req.instanceId,
              elapsedMs: performance.now() - startMs,
            },
            transfer,
          };
        }

        case 'dispose': {
          const vm = this.instances.get(req.instanceId);
          if (vm) {
            vm.dispose();
            this.instances.delete(req.instanceId);
          }
          return {
            response: {
              type: 'dispose_result',
              requestId: req.requestId,
              instanceId: req.instanceId,
              elapsedMs: performance.now() - startMs,
            },
            transfer,
          };
        }
      }
    } catch (err) {
      return {
        response: {
          type: 'error',
          requestId: req.requestId,
          instanceId: req.instanceId,
          error: err instanceof Error ? err.message : String(err),
          elapsedMs: performance.now() - startMs,
        },
        transfer,
      };
    }
  }

  disposeAll(): void {
    this.instances.forEach((vm) => vm.dispose());
    this.instances.clear();
  }
}

export function attachIndicatorWorkerPort(port: IndicatorWorkerPortLike): () => void {
  const host = new IndicatorWorkerRuntimeHost();
  port.onmessage = (event: MessageEvent<IndicatorWorkerRequest>) => {
    const { response, transfer } = host.handleSyncWithTransfer(event.data, true);
    if (transfer.length === 0 && response.type === 'execute_result' && response.outputs && response.outputs.plots.length > 0) {
      const plots = response.outputs.plots;
      const packedPlots: PackedPlotTransfer[] = [];
      for (let i = 0; i < plots.length; i++) {
        const pts = plots[i].points;
        if (pts.length === 0 || plots[i].hasPointColors) continue;
        const data = new Float64Array(pts.length * 2);
        for (let j = 0; j < pts.length; j++) {
          data[j * 2] = pts[j].time;
          data[j * 2 + 1] = pts[j].value;
        }
        plots[i] = { ...plots[i], points: [] };
        packedPlots.push({ plotIndex: i, data });
        transfer.push(data.buffer);
      }
      if (packedPlots.length > 0) {
        response.packedPlots = packedPlots;
      }
    }
    if (transfer.length > 0) {
      try {
        port.postMessage(response, transfer);
      } catch {
        port.postMessage(response);
      }
    } else {
      port.postMessage(response);
    }
  };
  return () => {
    port.onmessage = null;
    host.disposeAll();
  };
}

const isDedicatedWorkerScope =
  typeof self !== 'undefined' &&
  typeof (globalThis as { Window?: unknown }).Window === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function';

if (isDedicatedWorkerScope) {
  const scope = self as unknown as IndicatorWorkerPortLike;
  attachIndicatorWorkerPort(scope);
}
