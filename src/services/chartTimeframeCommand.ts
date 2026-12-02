import { getActiveChartCommandTarget, getPanelIdFromChartContextId } from './chartCommandTarget';
import { useDockLayoutStore } from '../store/useDockLayoutStore';
import { CANDLE_TIMEFRAMES } from '../utils/timeframeBoundary';
import { normalizeBackendCandleTimeframeOrNull } from '../utils/candleApi';

export const CHART_TIMEFRAMES = CANDLE_TIMEFRAMES;
export type ChartCommandTimeframe = typeof CHART_TIMEFRAMES[number];

/** Apply a timeframe to its dock panel without changing sibling chart props. */
export function applyChartTimeframeCommand(
  payload: { timeframe?: unknown; targetContextId?: string; panelId?: string } | undefined,
  setDefaultTimeframe: (timeframe: ChartCommandTimeframe) => void,
): boolean {
  const rawTf = typeof payload?.timeframe === 'string' ? payload.timeframe : '';
  const timeframe = CHART_TIMEFRAMES.includes(rawTf as ChartCommandTimeframe)
    ? (rawTf as ChartCommandTimeframe)
    : (rawTf === 'MN1' ? normalizeBackendCandleTimeframeOrNull(rawTf) : null);
  if (!payload || !timeframe) return false;
  const activeTarget = getActiveChartCommandTarget();
  const targetContextId = payload.targetContextId ?? (payload.panelId ? undefined : activeTarget.targetContextId);
  const panelId = getPanelIdFromChartContextId(targetContextId) ?? payload.panelId;
  if (panelId) {
    // Only the panel's timeframe is updated; its opaque broker symbol stays intact.
    useDockLayoutStore.getState().updatePanelProps(panelId, { props: { timeframe } });
  } else if (!targetContextId || targetContextId === activeTarget.targetContextId) {
    // A legacy non-dock chart still consumes the App-level default prop.
    setDefaultTimeframe(timeframe);
  }
  return true;
}
