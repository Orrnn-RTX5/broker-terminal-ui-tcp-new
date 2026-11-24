import React, { useMemo, useState } from 'react';
import { ScatterChart } from 'lucide-react';
import type { ForwardSplitMode, OptimizationPassResult } from './OptResultsTable';

export interface ForwardScatterPoint {
  passId: number;
  inSample: number;
  outOfSample: number;
  profit: number;
  forwardProfit: number;
  classification: 'robust' | 'overfit' | 'underperformed';
  pass: OptimizationPassResult;
}

export interface ForwardCorrelationSummary {
  sampleCount: number;
  pearsonR: number | null;
  retentionRatePct: number;
  robustCount: number;
  overfitCount: number;
  points: ForwardScatterPoint[];
  slope: number | null;
  intercept: number | null;
}

export function computeInSampleOutOfSampleCorrelation(
  results: readonly OptimizationPassResult[],
  metric: 'result' | 'profit' = 'result',
): ForwardCorrelationSummary {
  const points: ForwardScatterPoint[] = [];
  for (const pass of results) {
    const isVal = metric === 'profit' ? pass.profit : pass.result;
    const oosRaw = metric === 'profit' ? pass.forwardProfit : pass.forwardResult;
    if (
      !Number.isFinite(isVal)
      || oosRaw === null
      || oosRaw === undefined
      || !Number.isFinite(oosRaw)
    ) {
      continue;
    }
    const classification: ForwardScatterPoint['classification'] =
      isVal >= 0 && oosRaw >= 0
        ? 'robust'
        : isVal >= 0 && oosRaw < 0
          ? 'overfit'
          : 'underperformed';
    points.push({
      passId: pass.passId,
      inSample: isVal,
      outOfSample: oosRaw,
      profit: pass.profit,
      forwardProfit: pass.forwardProfit ?? oosRaw,
      classification,
      pass,
    });
  }

  const sampleCount = points.length;
  if (sampleCount === 0) {
    return {
      sampleCount: 0,
      pearsonR: null,
      retentionRatePct: 0,
      robustCount: 0,
      overfitCount: 0,
      points: [],
      slope: null,
      intercept: null,
    };
  }

  let robustCount = 0;
  let overfitCount = 0;
  let sumX = 0;
  let sumY = 0;
  for (const pt of points) {
    if (pt.classification === 'robust') robustCount += 1;
    if (pt.classification === 'overfit') overfitCount += 1;
    sumX += pt.inSample;
    sumY += pt.outOfSample;
  }

  const meanX = sumX / sampleCount;
  const meanY = sumY / sampleCount;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (const pt of points) {
    const dx = pt.inSample - meanX;
    const dy = pt.outOfSample - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }

  const pearsonR = sampleCount >= 2 && denX > 0 && denY > 0
    ? num / Math.sqrt(denX * denY)
    : null;
  const slope = sampleCount >= 2 && denX > 0 ? num / denX : null;
  const intercept = slope !== null ? meanY - slope * meanX : null;
  const positiveIsTotal = robustCount + overfitCount;
  const retentionRatePct = positiveIsTotal > 0 ? (robustCount / positiveIsTotal) * 100 : 0;

  return {
    sampleCount,
    pearsonR,
    retentionRatePct,
    robustCount,
    overfitCount,
    points,
    slope,
    intercept,
  };
}

export interface ForwardScatterPlotProps {
  results: readonly OptimizationPassResult[];
  forwardSplit: ForwardSplitMode;
  customForwardDate?: string;
  metric?: 'result' | 'profit';
  onChangeMetric?: (metric: 'result' | 'profit') => void;
  selectedPassId?: number | null;
  onSelectPass?: (pass: OptimizationPassResult) => void;
  tr?: (text: string) => string;
}

const defaultTr = (text: string): string => text;

export const ForwardScatterPlot: React.FC<ForwardScatterPlotProps> = ({
  results,
  forwardSplit,
  customForwardDate,
  metric: controlledMetric,
  onChangeMetric,
  selectedPassId = null,
  onSelectPass,
  tr = defaultTr,
}) => {
  const [internalMetric, setInternalMetric] = useState<'result' | 'profit'>('result');
  const [hoveredPoint, setHoveredPoint] = useState<ForwardScatterPoint | null>(null);
  const activeMetric = controlledMetric ?? internalMetric;

  const summary = useMemo(
    () => computeInSampleOutOfSampleCorrelation(results, activeMetric),
    [activeMetric, results],
  );

  const handleMetricChange = (nextMetric: 'result' | 'profit') => {
    setInternalMetric(nextMetric);
    onChangeMetric?.(nextMetric);
  };

  const width = 560;
  const height = 280;
  const padLeft = 58;
  const padRight = 24;
  const padTop = 20;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const domain = useMemo(() => {
    if (summary.points.length === 0) {
      return { minX: -100, maxX: 100, minY: -100, maxY: 100 };
    }
    let minX = 0;
    let maxX = 0;
    let minY = 0;
    let maxY = 0;
    for (const pt of summary.points) {
      if (pt.inSample < minX) minX = pt.inSample;
      if (pt.inSample > maxX) maxX = pt.inSample;
      if (pt.outOfSample < minY) minY = pt.outOfSample;
      if (pt.outOfSample > maxY) maxY = pt.outOfSample;
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    return {
      minX: minX - spanX * 0.08,
      maxX: maxX + spanX * 0.08,
      minY: minY - spanY * 0.08,
      maxY: maxY + spanY * 0.08,
    };
  }, [summary.points]);

  const toX = (val: number): number => (
    padLeft + ((val - domain.minX) / Math.max(1e-9, domain.maxX - domain.minX)) * plotW
  );
  const toY = (val: number): number => (
    padTop + plotH - ((val - domain.minY) / Math.max(1e-9, domain.maxY - domain.minY)) * plotH
  );

  const zeroX = toX(0);
  const zeroY = toY(0);

  const regressionCoords = useMemo(() => {
    if (summary.slope === null || summary.intercept === null) return null;
    const x1 = domain.minX;
    const x2 = domain.maxX;
    const y1 = summary.slope * x1 + summary.intercept;
    const y2 = summary.slope * x2 + summary.intercept;
    const mapX = (val: number) => (
      padLeft + ((val - domain.minX) / Math.max(1e-9, domain.maxX - domain.minX)) * plotW
    );
    const mapY = (val: number) => (
      padTop + plotH - ((val - domain.minY) / Math.max(1e-9, domain.maxY - domain.minY)) * plotH
    );
    return {
      x1: mapX(x1),
      y1: Math.max(padTop, Math.min(padTop + plotH, mapY(y1))),
      x2: mapX(x2),
      y2: Math.max(padTop, Math.min(padTop + plotH, mapY(y2))),
    };
  }, [domain.maxX, domain.maxY, domain.minX, domain.minY, plotH, plotW, summary.intercept, summary.slope]);

  const splitBadgeText = forwardSplit === 'custom' && customForwardDate
    ? `${tr('Custom')}: ${customForwardDate}`
    : forwardSplit === 'no'
      ? tr('Forward Split: Off')
      : `${tr('Forward Split')}: ${forwardSplit}`;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
      data-testid="forward-scatter-plot-root"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-[12px]"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderBottom: '1px solid var(--border-primary)',
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
            <ScatterChart className="h-3.5 w-3.5" aria-hidden="true" />
            {tr('IS vs OOS Forward Correlation')}
          </span>
          <span
            className="rounded-sm px-2 py-0.5 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-quaternary)',
              border: '1px solid var(--border-primary)',
              color: 'var(--text-secondary)',
            }}
          >
            {splitBadgeText}
          </span>
          <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span>{tr('Axis Metric')}</span>
            <select
              aria-label={tr('Forward Scatter Metric')}
              value={activeMetric}
              onChange={(event) => handleMetricChange(event.target.value as 'result' | 'profit')}
              className="rounded-sm px-2 py-1 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-primary)',
                border: '1px solid var(--border-secondary)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="result">{tr('Fitness Result')}</option>
              <option value="profit">{tr('Net Profit')}</option>
            </select>
          </label>
        </div>

        <div
          className="flex flex-wrap items-center gap-3 text-[11px]"
          style={{ color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}
        >
          <span>
            {tr('Pearson r')}:{' '}
            <strong style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
              {summary.pearsonR !== null ? summary.pearsonR.toFixed(3) : '—'}
            </strong>
          </span>
          <span>
            {tr('OOS Retention')}:{' '}
            <strong style={{ color: 'var(--color-profit)', fontFamily: 'var(--font-mono)' }}>
              {summary.retentionRatePct.toFixed(1)}%
            </strong>
          </span>
          <span>
            {tr('Robust')}: <strong style={{ color: 'var(--color-profit)' }}>{summary.robustCount}</strong>
          </span>
          <span>
            {tr('Overfit')}: <strong style={{ color: 'var(--color-loss)' }}>{summary.overfitCount}</strong>
          </span>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {forwardSplit === 'no' && summary.sampleCount === 0 ? (
          <div
            className="flex h-full min-h-[160px] items-center justify-center rounded-sm px-4 text-center text-[12px]"
            style={{
              backgroundColor: 'var(--bg-primary)',
              border: '1px solid var(--border-primary)',
              color: 'var(--text-tertiary)',
            }}
          >
            {tr('Select a Forward Split (1/2, 1/3, 1/4, or Custom Date) to re-run Top 25% (100..1000) passes out-of-sample with zero lookahead.')}
          </div>
        ) : summary.sampleCount === 0 ? (
          <div
            className="flex h-full min-h-[160px] items-center justify-center rounded-sm px-4 text-center text-[12px]"
            style={{
              backgroundColor: 'var(--bg-primary)',
              border: '1px solid var(--border-primary)',
              color: 'var(--text-tertiary)',
            }}
          >
            {tr('Waiting for Forward Out-of-Sample passes to populate scatter correlation.')}
          </div>
        ) : (
          <svg
            role="img"
            aria-label={tr('In-Sample vs Out-of-Sample Forward Correlation Scatter')}
            viewBox={`0 0 ${width} ${height}`}
            className="block w-full max-w-[720px]"
            style={{
              backgroundColor: 'var(--bg-primary)',
              border: '1px solid var(--border-primary)',
              fontFamily: 'var(--font-mono)',
            }}
          >
            <rect
              x={padLeft}
              y={padTop}
              width={plotW}
              height={plotH}
              fill="none"
              stroke="var(--border-primary)"
              strokeWidth="1"
            />
            {zeroX >= padLeft && zeroX <= padLeft + plotW && (
              <line
                x1={zeroX}
                y1={padTop}
                x2={zeroX}
                y2={padTop + plotH}
                stroke="var(--border-secondary)"
                strokeDasharray="3 3"
              />
            )}
            {zeroY >= padTop && zeroY <= padTop + plotH && (
              <line
                x1={padLeft}
                y1={zeroY}
                x2={padLeft + plotW}
                y2={zeroY}
                stroke="var(--border-secondary)"
                strokeDasharray="3 3"
              />
            )}
            {regressionCoords && (
              <line
                x1={regressionCoords.x1}
                y1={regressionCoords.y1}
                x2={regressionCoords.x2}
                y2={regressionCoords.y2}
                stroke="var(--color-info)"
                strokeWidth="1.5"
                strokeDasharray="5 3"
              />
            )}

            <text
              x={padLeft + plotW / 2}
              y={height - 8}
              textAnchor="middle"
              fontSize="11"
              fill="var(--text-secondary)"
            >
              {tr('In-Sample (IS)')}
            </text>
            <text
              x={16}
              y={padTop + plotH / 2}
              textAnchor="middle"
              fontSize="11"
              fill="var(--text-secondary)"
              transform={`rotate(-90 16 ${padTop + plotH / 2})`}
            >
              {tr('Out-of-Sample (OOS)')}
            </text>

            {summary.points.map((pt) => {
              const cx = toX(pt.inSample);
              const cy = toY(pt.outOfSample);
              const isSelected = selectedPassId === pt.passId;
              const pointColor =
                pt.classification === 'robust'
                  ? 'var(--color-profit)'
                  : pt.classification === 'overfit'
                    ? 'var(--color-loss)'
                    : 'var(--text-secondary)';
              return (
                <circle
                  key={pt.passId}
                  cx={cx}
                  cy={cy}
                  r={isSelected ? 5.5 : 4}
                  fill={pointColor}
                  fillOpacity={0.85}
                  stroke={isSelected ? 'var(--color-warning)' : 'var(--bg-primary)'}
                  strokeWidth={isSelected ? 2 : 1}
                  data-scatter-pass-id={pt.passId}
                  data-scatter-class={pt.classification}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredPoint(pt)}
                  onMouseLeave={() => setHoveredPoint(null)}
                  onClick={() => onSelectPass?.(pt.pass)}
                >
                  <title>
                    {`Pass #${pt.passId}: IS=${pt.inSample.toFixed(2)}, OOS=${pt.outOfSample.toFixed(2)}`}
                  </title>
                </circle>
              );
            })}
          </svg>
        )}
      </div>

      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-[11px]"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderTop: '1px solid var(--border-primary)',
          color: 'var(--text-secondary)',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {hoveredPoint ? (
          <span>
            {tr('Pass')} #{hoveredPoint.passId} · IS: {hoveredPoint.inSample.toFixed(2)} · OOS: {hoveredPoint.outOfSample.toFixed(2)} ·{' '}
            {tr('Classification')}: {hoveredPoint.classification}
          </span>
        ) : (
          <span>{tr('Samples')}: {summary.sampleCount} · {tr('Zero-leakage OOS verification')}</span>
        )}
        <span>{tr('Click any point to select pass')}</span>
      </div>
    </div>
  );
};
