import { memo, useEffect, useState } from 'react';
import { getActiveChartIndicators, subscribeActiveChartIndicators } from '../services/activeChartSource';
import { commandBus } from '../services/commandBus';
import { getActiveChartCommandTarget } from '../services/chartCommandTarget';
import type { IndicatorUpdatePatch } from '../services/indicatorManager';
import { useChartSettingsStore } from '../store/useChartSettingsStore';
import type { Timeframe } from '../types/chart';
import { IndicatorNavigator, type IndicatorInfo } from './IndicatorNavigator';

type IndicatorRequest = {
  category?: string;
  editIndicatorId?: string;
  targetContextId?: string;
  symbol?: string;
};

/** Keep opening this small, ready-to-render dialog out of the terminal render. */
export const IndicatorNavigatorHost = memo(function IndicatorNavigatorHost({
  selectedSymbol,
  timeframe,
}: { selectedSymbol: string; timeframe: Timeframe }) {
  const [request, setRequest] = useState<IndicatorRequest | null>(null);
  const [, setIndicatorSyncVersion] = useState(0);

  useEffect(() => {
    const offList = commandBus.subscribe('OPEN_INDICATOR_LIST', payload => {
      const activeTarget = getActiveChartCommandTarget();
      setRequest({
        category: payload.category,
        editIndicatorId: payload.indicatorId,
        targetContextId: payload.targetContextId ?? activeTarget.targetContextId,
        symbol: payload.symbol ?? activeTarget.symbol,
      });
    });
    const offProperties = commandBus.subscribe('OPEN_INDICATOR_PROPERTIES', payload => {
      const activeTarget = getActiveChartCommandTarget();
      setRequest({
        editIndicatorId: payload.indicatorId,
        targetContextId: payload.targetContextId ?? activeTarget.targetContextId,
        symbol: payload.symbol ?? activeTarget.symbol,
      });
    });
    return () => {
      offList();
      offProperties();
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    return subscribeActiveChartIndicators(() => {
      setIndicatorSyncVersion(version => version + 1);
    }, request.targetContextId);
  }, [request]);

  if (!request) return null;

  const resolveTarget = () => {
    const activeTarget = getActiveChartCommandTarget(selectedSymbol, timeframe);
    return {
      targetContextId: request.targetContextId ?? activeTarget.targetContextId,
      targetSymbol: request.symbol ?? activeTarget.symbol ?? selectedSymbol,
    };
  };

  const activeIndicators = getActiveChartIndicators(request.targetContextId);

  const addIndicator = (indicator: IndicatorInfo) => {
    const { targetContextId, targetSymbol } = resolveTarget();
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
        },
      });
    }
    setRequest(null);
  };

  const updateIndicator = (id: string, patch: IndicatorUpdatePatch) => {
    const { targetContextId } = resolveTarget();
    commandBus.dispatch({
      type: 'UPDATE_INDICATOR',
      payload: { id, patch, targetContextId },
    });
  };

  const removeIndicator = (id: string) => {
    const { targetContextId } = resolveTarget();
    commandBus.dispatch({
      type: 'REMOVE_INDICATOR',
      payload: { id, targetContextId },
    });
  };

  const toggleIndicator = (id: string) => {
    const { targetContextId } = resolveTarget();
    commandBus.dispatch({
      type: 'TOGGLE_INDICATOR',
      payload: { id, targetContextId },
    });
  };

  const clearAllIndicators = () => {
    const { targetContextId } = resolveTarget();
    commandBus.dispatch({
      type: 'REMOVE_ALL_INDICATORS',
      payload: { targetContextId },
    });
  };

  return (
    <IndicatorNavigator
      isOpen
      initialCategory={request.category}
      editIndicatorId={request.editIndicatorId}
      activeIndicators={activeIndicators}
      onClose={() => setRequest(null)}
      onAddIndicator={addIndicator}
      onUpdateIndicator={updateIndicator}
      onRemoveIndicator={removeIndicator}
      onToggleIndicator={toggleIndicator}
      onClearAllIndicators={clearAllIndicators}
    />
  );
});
