import { memo, useCallback, useEffect, useState } from 'react';
import { commandBus } from '../services/commandBus';
import { getActiveChartCommandTarget } from '../services/chartCommandTarget';
import { getChartIndicatorBridge } from '../services/indicatorManager';
import { useChartSettingsStore } from '../store/useChartSettingsStore';
import { deriveIndicatorInstanceUuid } from '../features/orrnn-editor/orrnnCompilerService';
import type { Timeframe } from '../types/chart';
import {
  IndicatorNavigator,
  type IndicatorInfo,
  type OrrnnIndicatorAddRequest,
} from './IndicatorNavigator';

type IndicatorRequest = {
  category?: string;
  targetContextId?: string;
  symbol?: string;
};

/** Keep opening this small, ready-to-render dialog out of the terminal render. */
export const IndicatorNavigatorHost = memo(function IndicatorNavigatorHost({
  selectedSymbol,
  timeframe,
}: { selectedSymbol: string; timeframe: Timeframe }) {
  const [request, setRequest] = useState<IndicatorRequest | null>(null);

  useEffect(() => commandBus.subscribe('OPEN_INDICATOR_LIST', payload => {
    const activeTarget = getActiveChartCommandTarget();
    setRequest({
      category: payload.category,
      targetContextId: payload.targetContextId ?? activeTarget.targetContextId,
      symbol: payload.symbol ?? activeTarget.symbol,
    });
  }), []);

  const addIndicator = useCallback((indicator: IndicatorInfo) => {
    if (!request) return;
    const activeTarget = getActiveChartCommandTarget(selectedSymbol, timeframe);
    const targetContextId = request.targetContextId ?? activeTarget.targetContextId;
    const targetSymbol = request.symbol ?? activeTarget.symbol ?? selectedSymbol;
    if (indicator.category === 'Volume' && indicator.name === 'Volume') {
      const settings = useChartSettingsStore.getState();
      if (targetSymbol) {
        settings.updateSymbolProperty(targetSymbol, 'showTickVolumes', true);
        settings.updateSymbolProperty(targetSymbol, 'showRealVolumes', false);
      } else {
        settings.updateGlobalProperty('showTickVolumes', true);
        settings.updateGlobalProperty('showRealVolumes', false);
      }
    } else {
      commandBus.dispatch({
        type: 'ADD_INDICATOR',
        payload: {
          id: indicator.id,
          name: indicator.name,
          indicatorType: indicator.id.replace(/-\d+$/, ''),
          params: indicator.parameters ?? {},
          targetContextId,
          symbol: targetSymbol,
          ...(indicator.visible !== undefined ? { visible: indicator.visible } : {}),
          ...(indicator.styleOverrides ? { styleOverrides: indicator.styleOverrides } : {}),
          ...(indicator.visibleTimeframes ? { visibleTimeframes: indicator.visibleTimeframes } : {}),
        },
      });
    }
    setRequest(null);
  }, [request, selectedSymbol, timeframe]);

  const addOrrnnIndicator = useCallback(async (orrnnReq: OrrnnIndicatorAddRequest) => {
    if (!request) return;
    const activeTarget = getActiveChartCommandTarget(selectedSymbol, timeframe);
    const targetContextId = request.targetContextId ?? activeTarget.targetContextId;
    const targetSymbol = ((request.symbol ?? activeTarget.symbol ?? selectedSymbol) || 'EURUSD').trim().toUpperCase() || 'EURUSD';
    const targetTimeframe = ((activeTarget.timeframe ?? timeframe) || 'M1').trim() || 'M1';
    const bridge = getChartIndicatorBridge(targetContextId);
    const host = bridge?.getOrrnnHost?.();

    if (!host || typeof host.addOrReplaceIndicator !== 'function') {
      throw new Error('Open a chart first to attach an Orrnn indicator.');
    }

    let rx5Bytes = orrnnReq.rx5Bytes ?? (orrnnReq.rx5Loader ? await orrnnReq.rx5Loader() : null);
    if (!rx5Bytes || rx5Bytes.byteLength === 0) {
      const source = await orrnnReq.sourceLoader();
      if (!source) {
        throw new Error(`No source available for ${orrnnReq.name}`);
      }
      const { compileOrrnnSource } = await import('../features/orrnn-editor/orrnnCompilerCore');
      const compiled = compileOrrnnSource(source, {
        scriptId: orrnnReq.scriptId,
        authorId: orrnnReq.kind === 'catalog' ? 'orrnn-builtin' : 'local-trader',
      });
      if (!compiled.ok || !compiled.rx5Bytes) {
        throw new Error(compiled.diagnostics[0]?.message || `Failed to compile ${orrnnReq.name}`);
      }
      rx5Bytes = compiled.rx5Bytes;
    }

    await host.addOrReplaceIndicator({
      instanceId: deriveIndicatorInstanceUuid(orrnnReq.scriptId, targetSymbol),
      scriptId: orrnnReq.scriptId,
      rx5Bytes,
      symbol: targetSymbol,
      timeframe: targetTimeframe,
      ...(orrnnReq.inputs ? { inputs: orrnnReq.inputs } : {}),
      ...(orrnnReq.visible !== undefined ? { visible: orrnnReq.visible } : {}),
      ...(orrnnReq.scopeMode ? { scopeMode: orrnnReq.scopeMode } : {}),
      ...(orrnnReq.styleOverrides ? { styleOverrides: orrnnReq.styleOverrides } : {}),
      ...(orrnnReq.visibleTimeframes ? { visibleTimeframes: orrnnReq.visibleTimeframes } : {}),
    });
    setRequest(null);
  }, [request, selectedSymbol, timeframe]);

  if (!request) return null;

  return (
    <IndicatorNavigator
      isOpen
      initialCategory={request.category}
      targetContextId={request.targetContextId}
      targetSymbol={request.symbol}
      targetTimeframe={timeframe}
      onClose={() => setRequest(null)}
      onAddIndicator={addIndicator}
      onAddOrrnnIndicator={addOrrnnIndicator}
    />
  );
});
