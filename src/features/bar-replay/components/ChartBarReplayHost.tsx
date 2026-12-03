import React, { useEffect, useState, type RefObject } from 'react';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import type { Candle, Timeframe } from '../../../types/chart';
import { openBottomDockTab } from '../../../services/bottomDockNavigation';
import { isBarReplayEnabled, isReplayTradingEnabled } from '../flags';
import { useReplayStore } from '../useReplayStore';
import { ReplayBarSelectorOverlay } from './ReplayBarSelectorOverlay';
import { ReplayDatePickerModal } from './ReplayDatePickerModal';
import { ReplayExitConfirmModal } from './ReplayExitConfirmModal';
import { ReplayQuickTradeOverlay } from './ReplayQuickTradeOverlay';
import { ReplayResumeModal } from './ReplayResumeModal';
import { ReplaySessionSummaryModal } from './ReplaySessionSummaryModal';
import { ReplayStatusBadge } from './ReplayStatusBadge';
import { ReplayToolbar } from './ReplayToolbar';
import { ReplayTradeOverlays } from './ReplayTradeOverlays';

export interface ChartBarReplayHostProps {
  panelId: string;
  symbol?: string;
  timeframe: Timeframe;
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<SeriesType> | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  chartBackground?: string;
  showQuickTrading?: boolean;
  priceDigits?: number;
  minVolume?: number;
  maxVolume?: number;
  volumeStep?: number;
  getCandlesForSelection: () => readonly Candle[];
}

const ChartBarReplayHostInner: React.FC<ChartBarReplayHostProps> = ({
  panelId,
  symbol,
  timeframe,
  chartRef,
  seriesRef,
  containerRef,
  chartBackground,
  showQuickTrading = true,
  priceDigits,
  minVolume,
  maxVolume,
  volumeStep,
  getCandlesForSelection,
}) => {
  const activePanelId = useReplayStore((state) => state.activePanelId);
  const status = useReplayStore((state) => state.status);
  const cursorSec = useReplayStore((state) => state.cursorSec);
  const speed = useReplayStore((state) => state.speed);
  const replaySymbol = useReplayStore((state) => state.symbol);
  const replayTimeframe = useReplayStore((state) => state.timeframe);
  const toolbarMode = useReplayStore((state) => state.toolbarMode);
  const toolbarHidden = useReplayStore((state) => state.toolbarHidden);
  const syncAllPanels = useReplayStore((state) => state.syncAllPanels);
  const dataRevision = useReplayStore((state) => state.dataRevision);
  const notice = useReplayStore((state) => state.notice);
  const datePickerOpen = useReplayStore((state) => state.datePickerOpen);
  const exitConfirmOpen = useReplayStore((state) => state.exitConfirmOpen);
  const resumePromptSession = useReplayStore((state) => state.resumePromptSession);
  const summaryModal = useReplayStore((state) => state.summaryModal);

  const selectBarTime = useReplayStore((state) => state.selectBarTime);
  const selectDateTime = useReplayStore((state) => state.selectDateTime);
  const selectFirstAvailableDay = useReplayStore((state) => state.selectFirstAvailableDay);
  const continueSavedSession = useReplayStore((state) => state.continueSavedSession);
  const startNewSession = useReplayStore((state) => state.startNewSession);
  const pause = useReplayStore((state) => state.pause);
  const cancelExitReplay = useReplayStore((state) => state.cancelExitReplay);
  const confirmExitReplay = useReplayStore((state) => state.confirmExitReplay);
  const exitReplay = useReplayStore((state) => state.exitReplay);
  const setDatePickerOpen = useReplayStore((state) => state.setDatePickerOpen);
  const setSettingsOpen = useReplayStore((state) => state.setSettingsOpen);
  const dismissNotice = useReplayStore((state) => state.dismissNotice);
  const dismissSummaryModal = useReplayStore((state) => state.dismissSummaryModal);

  const isForThisPanel = activePanelId === panelId && status !== 'idle';
  const isSyncedSecondaryPanel = (
    syncAllPanels
    && status !== 'idle'
    && status !== 'selecting'
    && activePanelId !== null
    && activePanelId !== panelId
    && cursorSec !== null
  );
  const isSyncedSameSymbol = Boolean(
    isSyncedSecondaryPanel
    && symbol
    && replaySymbol
    && symbol.trim().toUpperCase() === replaySymbol.trim().toUpperCase(),
  );
  const needsChartInstances = isForThisPanel || isSyncedSecondaryPanel;
  const tradingEnabled = isReplayTradingEnabled();
  const effectiveTimeframe = isForThisPanel ? (replayTimeframe ?? timeframe) : timeframe;

  const [chartInstance, setChartInstance] = useState<IChartApi | null>(null);
  const [seriesInstance, setSeriesInstance] = useState<ISeriesApi<SeriesType> | null>(null);

  useEffect(() => {
    const syncInstances = () => {
      if (!needsChartInstances) {
        setChartInstance((prev) => (prev === null ? prev : null));
        setSeriesInstance((prev) => (prev === null ? prev : null));
        return;
      }
      const nextChart = chartRef.current;
      const nextSeries = seriesRef.current;
      setChartInstance((prev) => (prev === nextChart ? prev : nextChart));
      setSeriesInstance((prev) => (prev === nextSeries ? prev : nextSeries));
    };
    const frameId = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(syncInstances)
      : null;
    if (frameId === null) {
      const timerId = setTimeout(syncInstances, 0);
      return () => clearTimeout(timerId);
    }
    return () => window.cancelAnimationFrame(frameId);
  }, [chartRef, dataRevision, needsChartInstances, seriesRef, status]);

  const handleOpenSettings = () => {
    setSettingsOpen(true);
    if (tradingEnabled) {
      openBottomDockTab('Replay');
    }
  };

  return (
    <>
      {isForThisPanel && (
        <>
          <ReplayStatusBadge
            status={status}
            cursorSec={cursorSec}
            timeframe={effectiveTimeframe}
            speed={speed}
            notice={notice}
            isSimulatedTradingActive={tradingEnabled && status !== 'selecting'}
            onDismissNotice={dismissNotice}
          />

          <ReplayBarSelectorOverlay
            active={status === 'selecting' && !resumePromptSession && !datePickerOpen && !exitConfirmOpen}
            chart={chartInstance}
            containerRef={containerRef}
            timeframe={effectiveTimeframe}
            candles={getCandlesForSelection()}
            toolbarMode={toolbarMode}
            toolbarHidden={toolbarHidden}
            onSelectBarTime={(timeSec) => {
              void selectBarTime(timeSec, getCandlesForSelection());
            }}
            onOpenDatePicker={() => setDatePickerOpen(true)}
            onCancel={() => {
              if (cursorSec !== null) {
                pause();
              } else {
                exitReplay({ saveSession: false, showSummary: false });
              }
            }}
          />

          {!resumePromptSession && (
            <ReplayToolbar
              panelId={panelId}
              timeframe={effectiveTimeframe}
              showSettingsButton={false}
              onOpenSettings={handleOpenSettings}
            />
          )}

          <ReplayDatePickerModal
            open={datePickerOpen}
            initialTimeSec={cursorSec}
            onSelectDate={(timeSec) => {
              setDatePickerOpen(false);
              void selectDateTime(timeSec);
            }}
            onSelectFirstAvailable={() => {
              setDatePickerOpen(false);
              void selectFirstAvailableDay();
            }}
            onClose={() => setDatePickerOpen(false)}
          />

          <ReplayResumeModal
            session={resumePromptSession}
            onContinue={() => {
              void continueSavedSession();
            }}
            onStartNew={startNewSession}
            onCancel={() => exitReplay({ saveSession: false, showSummary: false })}
          />

          <ReplayExitConfirmModal
            open={exitConfirmOpen}
            onCancel={cancelExitReplay}
            onConfirm={confirmExitReplay}
          />

          {tradingEnabled && status !== 'selecting' && !resumePromptSession && (
            <>
              <ReplayQuickTradeOverlay
                panelId={panelId}
                visible={showQuickTrading}
                priceDigits={priceDigits}
                minVolume={minVolume}
                maxVolume={maxVolume}
                volumeStep={volumeStep}
              />
              <ReplayTradeOverlays
                panelId={panelId}
                symbol={symbol}
                timeframe={effectiveTimeframe}
                chart={chartInstance}
                series={seriesInstance}
                containerRef={containerRef}
                chartBackground={chartBackground}
                dataRevision={dataRevision}
              />
            </>
          )}
        </>
      )}

      {/* Synced secondary chart panel indicator + shared symbol trade overlays */}
      {isSyncedSecondaryPanel && (
        <>
          <ReplayStatusBadge
            status={status}
            cursorSec={cursorSec}
            timeframe={effectiveTimeframe}
            speed={speed}
            notice={null}
            isSimulatedTradingActive={tradingEnabled && isSyncedSameSymbol}
            isSyncedPanel
            onDismissNotice={dismissNotice}
          />
          {tradingEnabled && isSyncedSameSymbol && (
            <ReplayTradeOverlays
              panelId={panelId}
              symbol={symbol}
              timeframe={effectiveTimeframe}
              chart={chartInstance}
              series={seriesInstance}
              containerRef={containerRef}
              chartBackground={chartBackground}
              dataRevision={dataRevision}
            />
          )}
        </>
      )}

      {/* Summary modal remains visible right after replay exits */}
      {summaryModal && (
        <ReplaySessionSummaryModal
          summary={summaryModal}
          onClose={dismissSummaryModal}
        />
      )}
    </>
  );
};

export const ChartBarReplayHost: React.FC<ChartBarReplayHostProps> = (props) => {
  if (!isBarReplayEnabled()) return null;
  return <ChartBarReplayHostInner {...props} />;
};
