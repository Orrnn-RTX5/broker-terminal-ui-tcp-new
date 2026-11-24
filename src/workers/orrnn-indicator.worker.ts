/* Copyright (c) 2026 Orrnn */

import { OrrnnIndicatorVm } from '../features/orrnn-editor/orrnnVmCore';
import type {
  BarInput,
  LoadedScriptHandle,
  OrrnnDiagnostic,
  RuntimeOutputs,
  RuntimeStepResult,
  TickInput,
} from '../features/orrnn-editor/orrnnTypes';

export type IndicatorWorkerRequest =
  | {
      type: 'load';
      requestId: string;
      instanceId: string;
      rx5Bytes: Uint8Array;
      inputs?: Record<string, number | boolean | string>;
    }
  | {
      type: 'execute_bars';
      requestId: string;
      instanceId: string;
      rx5Bytes?: Uint8Array;
      bars?: BarInput[];
      packedBars?: Float64Array;
      inputs?: Record<string, number | boolean | string>;
    }
  | {
      type: 'step_bar';
      requestId: string;
      instanceId: string;
      bar: BarInput;
    }
  | {
      type: 'step_tick';
      requestId: string;
      instanceId: string;
      tick: TickInput;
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
  type: 'load_result' | 'execute_result' | 'step_result' | 'dispose_result' | 'error';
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

  async handle(req: IndicatorWorkerRequest): Promise<IndicatorWorkerResponse> {
    return this.handleSync(req);
  }

  handleSync(req: IndicatorWorkerRequest): IndicatorWorkerResponse {
    return this.handleSyncWithTransfer(req, false).response;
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
          if (!vm && req.rx5Bytes) {
            vm = new OrrnnIndicatorVm();
            handle = vm.loadRx5Sync(req.rx5Bytes);
            this.instances.set(req.instanceId, vm);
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
