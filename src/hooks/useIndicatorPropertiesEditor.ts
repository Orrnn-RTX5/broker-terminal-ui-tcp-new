/* Copyright (c) 2026 Orrnn */

import { useCallback, useState } from 'react';
import type {
  IndicatorInputsApplyPayload,
  IndicatorPlotStyleOverride,
} from '../features/orrnn-editor/IndicatorInputsDialog';
import { deriveIndicatorInstanceUuid } from '../features/orrnn-editor/orrnnCompilerService';
import { decodeAndVerifyRx5Async } from '../features/orrnn-editor/orrnnRx5Codec';
import type {
  IndicatorScopeMode,
  Rx5Manifest,
  Rx5VisualSchema,
} from '../features/orrnn-editor/orrnnTypes';
import {
  buildBuiltInIndicatorDialogModel,
  type BuiltInDialogConfigInput,
} from '../services/builtinIndicatorMeta';
import { getActiveChartCommandTarget } from '../services/chartCommandTarget';
import { commandBus } from '../services/commandBus';
import { getChartIndicatorBridge } from '../services/indicatorManager';

export interface OrrnnIndicatorConfigureRequest {
  kind: 'catalog' | 'local';
  id: string;
  scriptId: string;
  name: string;
  category: string;
  description: string;
  sourceLoader: () => Promise<string | null>;
  rx5Loader?: () => Promise<Uint8Array | null>;
  targetContextId?: string;
  symbol?: string;
  timeframe?: string;
  onApplied?: () => void;
  onSubmitOverride?: (payload: IndicatorInputsApplyPayload) => Promise<void> | void;
}

export interface BuiltInIndicatorConfigureRequest {
  id?: string;
  name: string;
  indicatorType: string;
  category?: string;
  parameters?: Record<string, unknown>;
  targetContextId?: string;
  symbol?: string;
  onApplied?: () => void;
  onSubmitOverride?: (payload: IndicatorInputsApplyPayload) => Promise<void> | void;
}

export type IndicatorPropertiesModalState =
  | {
      kind: 'edit-builtin';
      contextId?: string;
      id: string;
      manifest: Rx5Manifest;
      visualSchema: Rx5VisualSchema;
      initialValues: Record<string, number | boolean | string>;
      initialStyleOverrides: Record<string, IndicatorPlotStyleOverride>;
      initialVisible: boolean;
      initialVisibleTimeframes?: string[];
      onApplied?: () => void;
    }
  | {
      kind: 'edit-orrnn';
      contextId?: string;
      instanceId: string;
      manifest: Rx5Manifest;
      visualSchema: Rx5VisualSchema | null;
      initialValues: Record<string, number | boolean | string>;
      initialStyleOverrides?: Record<string, IndicatorPlotStyleOverride>;
      initialVisible: boolean;
      initialScopeMode?: IndicatorScopeMode;
      initialVisibleTimeframes?: string[];
      onApplied?: () => void;
    }
  | {
      kind: 'attach-builtin';
      targetContextId?: string;
      symbol?: string;
      id: string;
      name: string;
      indicatorType: string;
      manifest: Rx5Manifest;
      visualSchema: Rx5VisualSchema;
      initialValues: Record<string, number | boolean | string>;
      initialStyleOverrides: Record<string, IndicatorPlotStyleOverride>;
      onApplied?: () => void;
      onSubmitOverride?: (payload: IndicatorInputsApplyPayload) => Promise<void> | void;
    }
  | {
      kind: 'attach-orrnn';
      targetContextId?: string;
      symbol: string;
      timeframe: string;
      scriptId: string;
      rx5Bytes: Uint8Array;
      manifest: Rx5Manifest;
      visualSchema: Rx5VisualSchema | null;
      initialValues?: Record<string, number | boolean | string>;
      initialVisible?: boolean;
      initialScopeMode?: IndicatorScopeMode;
      initialStyleOverrides?: Record<string, IndicatorPlotStyleOverride>;
      initialVisibleTimeframes?: string[];
      onApplied?: () => void;
      onSubmitOverride?: (payload: IndicatorInputsApplyPayload) => Promise<void> | void;
    };

export function useIndicatorPropertiesEditor(options?: {
  defaultContextId?: string;
  onError?: (message: string) => void;
}) {
  const defaultContextId = options?.defaultContextId;
  const onError = options?.onError;
  const [modalState, setModalState] = useState<IndicatorPropertiesModalState | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  const reportError = useCallback(
    (err: unknown, fallback: string) => {
      const msg = err instanceof Error ? err.message : fallback;
      if (onError) {
        onError(msg);
      } else if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
          detail: { message: msg, type: 'error' },
        }));
      }
    },
    [onError],
  );

  const openEditIndicator = useCallback(
    (kind: 'builtin' | 'orrnn', id: string, overrideContextId?: string, onApplied?: () => void): boolean => {
      const contextId = overrideContextId ?? defaultContextId;
      const bridge = getChartIndicatorBridge(contextId);
      if (!bridge) return false;

      if (kind === 'builtin') {
        const cfg = bridge.getIndicatorManager().getIndicators().find((item) => item.id === id);
        if (!cfg) return false;
        const model = buildBuiltInIndicatorDialogModel(cfg as BuiltInDialogConfigInput);
        if (!model) return false;
        setModalState({
          kind: 'edit-builtin',
          contextId: bridge.contextId,
          id: cfg.id,
          manifest: model.manifest,
          visualSchema: model.visualSchema,
          initialValues: model.initialValues,
          initialStyleOverrides: model.initialStyleOverrides,
          initialVisible: model.initialVisible,
          initialVisibleTimeframes: model.initialVisibleTimeframes,
          onApplied,
        });
        return true;
      }

      const host = bridge.getOrrnnHost?.();
      const entry = host?.getIndicator?.(id) ?? host?.getIndicators().find((item) => item.instanceId === id);
      if (!entry) return false;

      setModalState({
        kind: 'edit-orrnn',
        contextId: bridge.contextId,
        instanceId: entry.instanceId,
        manifest: entry.manifest,
        visualSchema: entry.visualSchema ?? null,
        initialValues: { ...entry.inputs },
        initialStyleOverrides: entry.styleOverrides,
        initialVisible: entry.visible,
        initialScopeMode: entry.scopeMode ?? 'symbol_all_tf',
        initialVisibleTimeframes: entry.visibleTimeframes,
        onApplied,
      });
      return true;
    },
    [defaultContextId],
  );

  const openAttachBuiltIn = useCallback((req: BuiltInIndicatorConfigureRequest): boolean => {
    const model = buildBuiltInIndicatorDialogModel({
      id: req.id,
      type: req.indicatorType,
      name: req.name,
      parameters: req.parameters,
    });
    if (!model) return false;

    const activeTarget = getActiveChartCommandTarget();
    setModalState({
      kind: 'attach-builtin',
      targetContextId: req.targetContextId ?? defaultContextId ?? activeTarget.targetContextId,
      symbol: req.symbol ?? activeTarget.symbol,
      id: req.id ?? `${model.spec.canonicalType}-${Date.now()}`,
      name: req.name,
      indicatorType: req.indicatorType || model.spec.canonicalType,
      manifest: model.manifest,
      visualSchema: model.visualSchema,
      initialValues: model.initialValues,
      initialStyleOverrides: model.initialStyleOverrides,
      onApplied: req.onApplied,
      onSubmitOverride: req.onSubmitOverride,
    });
    return true;
  }, [defaultContextId]);

  const openAttachOrrnn = useCallback(async (req: OrrnnIndicatorConfigureRequest): Promise<void> => {
    setLoadingKey(req.id);
    try {
      const activeTarget = getActiveChartCommandTarget();
      const contextId = req.targetContextId ?? defaultContextId ?? activeTarget.targetContextId;
      const bridge = getChartIndicatorBridge(contextId);
      const targetSymbol = (
        (req.symbol ?? activeTarget.symbol ?? bridge?.getSymbol?.() ?? 'EURUSD').trim().toUpperCase() || 'EURUSD'
      );
      const targetTimeframe = (
        (req.timeframe ?? activeTarget.timeframe ?? bridge?.getTimeframe?.() ?? 'M1').trim() || 'M1'
      );

      let rx5Bytes = req.rx5Loader ? await req.rx5Loader() : null;
      let visualSchema: Rx5VisualSchema | null = null;
      if (!rx5Bytes || rx5Bytes.byteLength === 0) {
        const source = await req.sourceLoader();
        if (!source) {
          throw new Error(`No source available for ${req.name}`);
        }
        const { compileOrrnnSource } = await import('../features/orrnn-editor/orrnnCompilerCore');
        const compiled = compileOrrnnSource(source, {
          scriptId: req.scriptId,
          authorId: req.kind === 'catalog' ? 'orrnn-builtin' : 'local-trader',
        });
        if (!compiled.ok || !compiled.rx5Bytes) {
          throw new Error(compiled.diagnostics[0]?.message || `Failed to compile ${req.name}`);
        }
        rx5Bytes = compiled.rx5Bytes;
        visualSchema = compiled.visualSchema ?? null;
      }

      const decoded = await decodeAndVerifyRx5Async(rx5Bytes, { rejectServerOnly: false });
      const derivedId = deriveIndicatorInstanceUuid(req.scriptId, targetSymbol);
      const existing = bridge?.getOrrnnHost?.().getIndicators().find(
        (entry) => entry.scriptId === req.scriptId || entry.instanceId === derivedId,
      );

      setModalState({
        kind: 'attach-orrnn',
        targetContextId: contextId,
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        scriptId: req.scriptId,
        rx5Bytes,
        manifest: decoded.manifest,
        visualSchema: existing?.visualSchema ?? visualSchema,
        initialValues: existing?.inputs,
        initialVisible: existing?.visible ?? true,
        initialScopeMode: existing?.scopeMode ?? 'symbol_all_tf',
        initialStyleOverrides: existing?.styleOverrides,
        initialVisibleTimeframes: existing?.visibleTimeframes,
        onApplied: req.onApplied,
        onSubmitOverride: req.onSubmitOverride,
      });
    } catch (err) {
      reportError(err, `Failed to load inputs for ${req.name}.`);
    } finally {
      setLoadingKey(null);
    }
  }, [defaultContextId, reportError]);

  const toggleIndicatorVisibility = useCallback(
    (kind: 'builtin' | 'orrnn', id: string, overrideContextId?: string): void => {
      const bridge = getChartIndicatorBridge(overrideContextId ?? defaultContextId);
      if (!bridge) return;

      if (kind === 'builtin') {
        if (bridge.toggleBuiltInIndicator) {
          bridge.toggleBuiltInIndicator(id);
        } else {
          bridge.getIndicatorManager().toggleIndicator(id);
          window.dispatchEvent(new CustomEvent('indicators:changed', {
            detail: { contextId: bridge.contextId },
          }));
        }
        return;
      }

      const host = bridge.getOrrnnHost?.();
      const entry = host?.getIndicator?.(id) ?? host?.getIndicators().find((item) => item.instanceId === id);
      if (!entry || !host) return;
      host.updateIndicatorAppearance(entry.instanceId, { visible: !entry.visible });
    },
    [defaultContextId],
  );

  const removeIndicator = useCallback(
    async (kind: 'builtin' | 'orrnn', id: string, overrideContextId?: string): Promise<void> => {
      setModalState((prev) => {
        if (!prev) return null;
        if (kind === 'builtin' && prev.kind === 'edit-builtin' && prev.id === id) {
          return null;
        }
        if (kind === 'orrnn' && prev.kind === 'edit-orrnn' && prev.instanceId === id) {
          return null;
        }
        return prev;
      });

      const bridge = getChartIndicatorBridge(overrideContextId ?? defaultContextId);
      if (!bridge) return;

      if (kind === 'builtin') {
        if (bridge.removeBuiltInIndicator) {
          bridge.removeBuiltInIndicator(id);
        } else {
          bridge.getIndicatorManager().removeIndicator(id);
          window.dispatchEvent(new CustomEvent('indicators:changed', {
            detail: { contextId: bridge.contextId },
          }));
        }
        return;
      }

      const host = bridge.getOrrnnHost?.();
      if (host) {
        try {
          await host.removeIndicator(id);
        } catch (err) {
          console.warn('[useIndicatorPropertiesEditor] Failed to remove indicator:', err);
        }
      }
    },
    [defaultContextId],
  );

  const applyProperties = useCallback(
    async (payload: IndicatorInputsApplyPayload): Promise<void> => {
      const state = modalState;
      if (!state) return;

      try {
        if (state.kind === 'edit-builtin') {
          const bridge = getChartIndicatorBridge(state.contextId ?? defaultContextId);
          const nextParams: Record<string, unknown> = { ...payload.inputs };
          const updateOpts = {
            visible: payload.visible,
            styleOverrides: payload.styleOverrides,
            visibleTimeframes: payload.visibleTimeframes,
          };
          if (bridge?.updateBuiltInIndicator) {
            bridge.updateBuiltInIndicator(state.id, nextParams, updateOpts);
          } else {
            bridge?.getIndicatorManager().updateIndicator(state.id, nextParams, updateOpts);
            window.dispatchEvent(new CustomEvent('indicators:changed', {
              detail: { contextId: bridge?.contextId },
            }));
          }
          state.onApplied?.();
          return;
        }

        if (state.kind === 'edit-orrnn') {
          const bridge = getChartIndicatorBridge(state.contextId ?? defaultContextId);
          const host = bridge?.getOrrnnHost?.();
          if (!host) return;
          const inputsUnchanged = JSON.stringify(state.initialValues) === JSON.stringify(payload.inputs);
          if (inputsUnchanged) {
            host.updateIndicatorAppearance(state.instanceId, {
              visible: payload.visible,
              scopeMode: payload.scopeMode,
              styleOverrides: payload.styleOverrides,
              visibleTimeframes: payload.visibleTimeframes,
            });
          } else {
            await host.updateIndicator(state.instanceId, payload.inputs, payload.visible, {
              styleOverrides: payload.styleOverrides,
              visibleTimeframes: payload.visibleTimeframes,
              scopeMode: payload.scopeMode,
            });
          }
          state.onApplied?.();
          return;
        }

        if (state.kind === 'attach-builtin') {
          if (state.onSubmitOverride) {
            await state.onSubmitOverride(payload);
          } else {
            commandBus.dispatch({
              type: 'ADD_INDICATOR',
              payload: {
                id: state.id,
                name: state.name,
                indicatorType: state.indicatorType,
                params: { ...payload.inputs },
                targetContextId: state.targetContextId,
                symbol: state.symbol,
                visible: payload.visible,
                styleOverrides: payload.styleOverrides,
                visibleTimeframes: payload.visibleTimeframes,
              },
            });
          }
          state.onApplied?.();
          return;
        }

        if (state.kind === 'attach-orrnn') {
          if (state.onSubmitOverride) {
            await state.onSubmitOverride(payload);
          } else {
            const bridge = getChartIndicatorBridge(state.targetContextId ?? defaultContextId);
            const host = bridge?.getOrrnnHost?.();
            if (!host || typeof host.addOrReplaceIndicator !== 'function') {
              throw new Error('Open a chart first to attach an Orrnn indicator.');
            }
            await host.addOrReplaceIndicator({
              instanceId: deriveIndicatorInstanceUuid(state.scriptId, state.symbol),
              scriptId: state.scriptId,
              rx5Bytes: state.rx5Bytes,
              symbol: state.symbol,
              timeframe: state.timeframe,
              inputs: payload.inputs,
              visible: payload.visible,
              scopeMode: payload.scopeMode,
              styleOverrides: payload.styleOverrides,
              visibleTimeframes: payload.visibleTimeframes,
            });
          }
          state.onApplied?.();
        }
      } catch (err) {
        reportError(err, 'Failed to apply indicator properties.');
      }
    },
    [defaultContextId, modalState, reportError],
  );

  const closeProperties = useCallback(() => {
    setModalState(null);
  }, []);

  return {
    modalState,
    loadingKey,
    openEditIndicator,
    openAttachBuiltIn,
    openAttachOrrnn,
    toggleIndicatorVisibility,
    removeIndicator,
    applyProperties,
    closeProperties,
  };
}
