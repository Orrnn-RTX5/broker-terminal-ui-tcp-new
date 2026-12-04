import React from 'react';
import type { ChartType, Timeframe } from '../../../types/chart';
import { getActiveChartCommandTarget, getPanelIdFromChartContextId } from '../../../services/chartCommandTarget';
import { getCommittedBrokerAccountSessionScope, getCommittedBrokerAccountSessionScopeKey } from '../../../services/brokerSession';
import { openBottomDockTab } from '../../../services/bottomDockNavigation';
import { requireBarReplayAuth } from '../../../services/tradingAuthGate';
import { useAppStore } from '../../../store/useAppStore';
import { getReplayUnsupportedReason } from '../aggregation';
import { isBarReplayEnabled, isReplayTradingEnabled } from '../flags';
import { useReplayStore } from '../useReplayStore';
import { ReplayHeaderButton } from './ReplayHeaderButton';

export interface TopToolbarReplayControlProps {
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
}

const TopToolbarReplayControlInner: React.FC<TopToolbarReplayControlProps> = ({
  symbol,
  timeframe,
  chartType,
}) => {
  const activePanelId = useReplayStore((state) => state.activePanelId);
  const status = useReplayStore((state) => state.status);
  const openReplay = useReplayStore((state) => state.openReplay);
  const requestExitReplay = useReplayStore((state) => state.requestExitReplay);

  const target = getActiveChartCommandTarget(symbol, timeframe);
  const panelId = getPanelIdFromChartContextId(target.targetContextId) || 'main-chart';
  const targetSymbol = target.symbol || symbol;
  const targetTimeframe = (target.timeframe as Timeframe | undefined) || timeframe;

  const isReplayActive = status !== 'idle' && activePanelId === panelId;
  const unsupportedReason = getReplayUnsupportedReason({
    symbol: targetSymbol,
    chartType,
    timeframe: targetTimeframe,
  });

  const handleToggleReplay = () => {
    if (isReplayActive) {
      requestExitReplay();
      return;
    }
    if (!requireBarReplayAuth(targetSymbol)) return;
    if (unsupportedReason) return;

    const scopeKey = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
    const appState = useAppStore.getState();
    const tickSymbols = Object.keys(appState.ticks || {});
    const availableSymbols = tickSymbols.length > 0
      ? new Set(tickSymbols.map((sym) => sym.trim().toUpperCase()))
      : null;

    openReplay({
      panelId,
      symbol: targetSymbol,
      timeframe: targetTimeframe,
      chartType,
      accountScopeKey: scopeKey,
      isSymbolAvailable: availableSymbols
        ? (candidate) => availableSymbols.has(candidate.trim().toUpperCase())
        : undefined,
    });

    if (isReplayTradingEnabled()) {
      openBottomDockTab('Replay');
    }
  };

  return (
    <ReplayHeaderButton
      active={isReplayActive}
      disabled={!isReplayActive && Boolean(unsupportedReason)}
      disabledTooltip={unsupportedReason}
      onClick={handleToggleReplay}
    />
  );
};

export const TopToolbarReplayControl: React.FC<TopToolbarReplayControlProps> = (props) => {
  if (!isBarReplayEnabled()) return null;
  return <TopToolbarReplayControlInner {...props} />;
};
