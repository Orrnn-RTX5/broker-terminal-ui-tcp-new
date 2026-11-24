import React, { useMemo, useState } from 'react';
import { Grid3x3 } from 'lucide-react';
import type { OptimizationPassResult } from './OptResultsTable';

export type HeatmapMetricKey =
  | 'result'
  | 'forwardResult'
  | 'profit'
  | 'forwardProfit'
  | 'profitFactor'
  | 'drawdownPct'
  | 'sharpeRatio';

export const HEATMAP_METRIC_OPTIONS: readonly { value: HeatmapMetricKey; label: string; invertBetter?: boolean }[] = [
  { value: 'result', label: 'Result (Criterion)' },
  { value: 'forwardResult', label: 'Forward Result' },
  { value: 'profit', label: 'Profit' },
  { value: 'forwardProfit', label: 'Forward Profit' },
  { value: 'profitFactor', label: 'Profit Factor' },
  { value: 'drawdownPct', label: 'Drawdown %', invertBetter: true },
  { value: 'sharpeRatio', label: 'Sharpe Ratio' },
] as const;

export interface HeatmapCell {
  xIndex: number;
  yIndex: number;
  xValue: number | string | boolean;
  yValue: number | string | boolean;
  value: number | null;
  passId: number | null;
  pass: OptimizationPassResult | null;
  /** Signed intensity in [-1, 1]: +1 is strongest profit/best, -1 is worst/loss, 0 is neutral/untested. */
  normalizedScore: number;
}

export interface HeatmapMatrix {
  xParam: string;
  yParam: string;
  xValues: Array<number | string | boolean>;
  yValues: Array<number | string | boolean>;
  cells: HeatmapCell[][];
  minValue: number;
  maxValue: number;
  populatedCount: number;
}

const compareAxisValues = (a: number | string | boolean, b: number | string | boolean): number => {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { numeric: true });
};

const getMetricNumber = (pass: OptimizationPassResult, metric: HeatmapMetricKey): number | null => {
  const raw = pass[metric];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
};

const formatAxisValue = (value: number | string | boolean): string => {
  if (typeof value === 'boolean') return value ? 'T' : 'F';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  }
  return value;
};

export function buildHeatmapMatrix(
  results: readonly OptimizationPassResult[],
  xParam: string,
  yParam: string,
  metric: HeatmapMetricKey = 'result',
  invertBetter = metric === 'drawdownPct',
): HeatmapMatrix {
  if (!xParam || !yParam || xParam === yParam || results.length === 0) {
    return {
      xParam,
      yParam,
      xValues: [],
      yValues: [],
      cells: [],
      minValue: 0,
      maxValue: 0,
      populatedCount: 0,
    };
  }

  const xSet = new Map<string, number | string | boolean>();
  const ySet = new Map<string, number | string | boolean>();
  const bestByCoord = new Map<string, { value: number; pass: OptimizationPassResult }>();

  for (const pass of results) {
    const xv = pass.params[xParam];
    const yv = pass.params[yParam];
    if (xv === undefined || yv === undefined) continue;
    const xKey = `${typeof xv}:${String(xv)}`;
    const yKey = `${typeof yv}:${String(yv)}`;
    xSet.set(xKey, xv);
    ySet.set(yKey, yv);

    const metricVal = getMetricNumber(pass, metric);
    if (metricVal === null) continue;
    const coordKey = `${xKey}\0${yKey}`;
    const existing = bestByCoord.get(coordKey);
    const isBetter = !existing || (invertBetter ? metricVal < existing.value : metricVal > existing.value);
    if (isBetter) {
      bestByCoord.set(coordKey, { value: metricVal, pass });
    }
  }

  const xValues = Array.from(xSet.values()).sort(compareAxisValues);
  const yValues = Array.from(ySet.values()).sort(compareAxisValues);

  let minValue = Number.POSITIVE_INFINITY;
  let maxValue = Number.NEGATIVE_INFINITY;
  let populatedCount = 0;

  for (const entry of bestByCoord.values()) {
    populatedCount += 1;
    if (entry.value < minValue) minValue = entry.value;
    if (entry.value > maxValue) maxValue = entry.value;
  }

  if (populatedCount === 0) {
    minValue = 0;
    maxValue = 0;
  }

  const maxAbs = Math.max(Math.abs(minValue), Math.abs(maxValue), 1e-9);
  const range = Math.max(1e-9, maxValue - minValue);

  const cells: HeatmapCell[][] = yValues.map((yv, yIndex) => (
    xValues.map((xv, xIndex) => {
      const coordKey = `${typeof xv}:${String(xv)}\0${typeof yv}:${String(yv)}`;
      const entry = bestByCoord.get(coordKey);
      if (!entry) {
        return {
          xIndex,
          yIndex,
          xValue: xv,
          yValue: yv,
          value: null,
          passId: null,
          pass: null,
          normalizedScore: 0,
        };
      }

      let normalizedScore: number;
      if (invertBetter) {
        // Lower drawdown is better (positive score); higher drawdown leans toward loss.
        const fractionFromBest = (entry.value - minValue) / range;
        normalizedScore = 1 - fractionFromBest * 2;
      } else if (minValue < 0 && maxValue > 0) {
        normalizedScore = entry.value >= 0
          ? entry.value / Math.max(1e-9, maxValue)
          : entry.value / Math.max(1e-9, Math.abs(minValue));
      } else if (maxValue <= 0) {
        normalizedScore = entry.value / maxAbs;
      } else {
        normalizedScore = maxValue === minValue ? 0.75 : 0.25 + 0.75 * ((entry.value - minValue) / range);
      }

      return {
        xIndex,
        yIndex,
        xValue: xv,
        yValue: yv,
        value: entry.value,
        passId: entry.pass.passId,
        pass: entry.pass,
        normalizedScore: Math.max(-1, Math.min(1, normalizedScore)),
      };
    })
  ));

  return {
    xParam,
    yParam,
    xValues,
    yValues,
    cells,
    minValue,
    maxValue,
    populatedCount,
  };
}

export interface HeatmapVisualStyle {
  fill: string;
  fillOpacity: number;
  tone: 'profit' | 'loss' | 'neutral';
}

export function getHeatmapCellStyle(cell: Pick<HeatmapCell, 'value' | 'normalizedScore'>): HeatmapVisualStyle {
  if (cell.value === null) {
    return {
      fill: 'var(--bg-elevated)',
      fillOpacity: 1,
      tone: 'neutral',
    };
  }
  if (cell.normalizedScore > 0.01) {
    return {
      fill: 'var(--color-profit)',
      fillOpacity: Number((0.2 + 0.75 * Math.min(1, cell.normalizedScore)).toFixed(3)),
      tone: 'profit',
    };
  }
  if (cell.normalizedScore < -0.01) {
    return {
      fill: 'var(--color-loss)',
      fillOpacity: Number((0.2 + 0.75 * Math.min(1, Math.abs(cell.normalizedScore))).toFixed(3)),
      tone: 'loss',
    };
  }
  return {
    fill: 'var(--bg-elevated)',
    fillOpacity: 1,
    tone: 'neutral',
  };
}

export interface OptHeatmap2DProps {
  results: readonly OptimizationPassResult[];
  parameterNames: readonly string[];
  xParam?: string;
  yParam?: string;
  onChangeAxes?: (xParam: string, yParam: string) => void;
  metric?: HeatmapMetricKey;
  onChangeMetric?: (metric: HeatmapMetricKey) => void;
  selectedPassId?: number | null;
  onSelectPass?: (pass: OptimizationPassResult) => void;
  tr?: (text: string) => string;
}

const defaultTr = (text: string): string => text;

export const OptHeatmap2D: React.FC<OptHeatmap2DProps> = ({
  results,
  parameterNames,
  xParam: controlledX,
  yParam: controlledY,
  onChangeAxes,
  metric: controlledMetric,
  onChangeMetric,
  selectedPassId = null,
  onSelectPass,
  tr = defaultTr,
}) => {
  const [internalX, setInternalX] = useState<string>(parameterNames[0] ?? '');
  const [internalY, setInternalY] = useState<string>(parameterNames[1] ?? parameterNames[0] ?? '');
  const [internalMetric, setInternalMetric] = useState<HeatmapMetricKey>('result');
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);

  const activeX = controlledX ?? (parameterNames.includes(internalX) ? internalX : (parameterNames[0] ?? ''));
  const activeY = controlledY ?? (
    parameterNames.includes(internalY) && internalY !== activeX
      ? internalY
      : (parameterNames.find((name) => name !== activeX) ?? '')
  );
  const activeMetric = controlledMetric ?? internalMetric;

  const metricMeta = HEATMAP_METRIC_OPTIONS.find((opt) => opt.value === activeMetric);
  const matrix = useMemo(
    () => buildHeatmapMatrix(results, activeX, activeY, activeMetric, Boolean(metricMeta?.invertBetter)),
    [activeMetric, activeX, activeY, metricMeta?.invertBetter, results],
  );

  const handleXChange = (nextX: string) => {
    setInternalX(nextX);
    const nextY = nextX === activeY ? (parameterNames.find((p) => p !== nextX) ?? '') : activeY;
    setInternalY(nextY);
    onChangeAxes?.(nextX, nextY);
  };

  const handleYChange = (nextY: string) => {
    setInternalY(nextY);
    const nextX = nextY === activeX ? (parameterNames.find((p) => p !== nextY) ?? '') : activeX;
    setInternalX(nextX);
    onChangeAxes?.(nextX, nextY);
  };

  const handleMetricChange = (nextMetric: HeatmapMetricKey) => {
    setInternalMetric(nextMetric);
    onChangeMetric?.(nextMetric);
  };

  const cellWidth = 42;
  const cellHeight = 28;
  const padLeft = 72;
  const padTop = 24;
  const padRight = 20;
  const padBottom = 38;
  const cols = Math.max(1, matrix.xValues.length);
  const rows = Math.max(1, matrix.yValues.length);
  const svgWidth = padLeft + cols * cellWidth + padRight;
  const svgHeight = padTop + rows * cellHeight + padBottom;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
      data-testid="opt-heatmap-2d-root"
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
            <Grid3x3 className="h-3.5 w-3.5" aria-hidden="true" />
            {tr('2D Parameter Heatmap')}
          </span>

          <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span>{tr('X Axis')}</span>
            <select
              aria-label={tr('Heatmap X Axis')}
              value={activeX}
              disabled={parameterNames.length < 2}
              onChange={(event) => handleXChange(event.target.value)}
              className="rounded-sm px-2 py-1 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-primary)',
                border: '1px solid var(--border-secondary)',
                color: 'var(--text-primary)',
              }}
            >
              {parameterNames.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span>{tr('Y Axis')}</span>
            <select
              aria-label={tr('Heatmap Y Axis')}
              value={activeY}
              disabled={parameterNames.length < 2}
              onChange={(event) => handleYChange(event.target.value)}
              className="rounded-sm px-2 py-1 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-primary)',
                border: '1px solid var(--border-secondary)',
                color: 'var(--text-primary)',
              }}
            >
              {parameterNames.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span>{tr('Metric')}</span>
            <select
              aria-label={tr('Heatmap Metric')}
              value={activeMetric}
              onChange={(event) => handleMetricChange(event.target.value as HeatmapMetricKey)}
              className="rounded-sm px-2 py-1 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-primary)',
                border: '1px solid var(--border-secondary)',
                color: 'var(--text-primary)',
              }}
            >
              {HEATMAP_METRIC_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{tr(option.label)}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ backgroundColor: 'var(--color-loss)' }}
              aria-hidden="true"
            />
            {tr('Weak')}
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-secondary)' }}
              aria-hidden="true"
            />
            {tr('Untested')}
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ backgroundColor: 'var(--color-profit)' }}
              aria-hidden="true"
            />
            {tr('Optimal')}
          </span>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {parameterNames.length < 2 || matrix.xValues.length === 0 || matrix.yValues.length === 0 ? (
          <div
            className="flex h-full min-h-[160px] items-center justify-center rounded-sm text-[12px]"
            style={{
              backgroundColor: 'var(--bg-primary)',
              border: '1px solid var(--border-primary)',
              color: 'var(--text-tertiary)',
            }}
          >
            {parameterNames.length < 2
              ? tr('Select at least 2 optimized parameters to render a 2D heatmap.')
              : tr('No optimization passes match the selected X/Y parameter pair yet.')}
          </div>
        ) : (
          <svg
            role="img"
            aria-label={tr('2D Parameter Heatmap')}
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            width={svgWidth}
            height={svgHeight}
            className="block max-w-full"
            style={{
              backgroundColor: 'var(--bg-primary)',
              border: '1px solid var(--border-primary)',
              fontFamily: 'var(--font-mono)',
            }}
          >
            <text
              x={padLeft + (cols * cellWidth) / 2}
              y={svgHeight - 6}
              textAnchor="middle"
              fontSize="11"
              fill="var(--text-secondary)"
            >
              {activeX}
            </text>
            <text
              x={14}
              y={padTop + (rows * cellHeight) / 2}
              textAnchor="middle"
              fontSize="11"
              fill="var(--text-secondary)"
              transform={`rotate(-90 14 ${padTop + (rows * cellHeight) / 2})`}
            >
              {activeY}
            </text>

            {matrix.xValues.map((xv, xIdx) => (
              <text
                key={`x-${String(xv)}`}
                x={padLeft + xIdx * cellWidth + cellWidth / 2}
                y={svgHeight - 22}
                textAnchor="middle"
                fontSize="10"
                fill="var(--text-secondary)"
              >
                {formatAxisValue(xv)}
              </text>
            ))}

            {matrix.yValues.map((yv, yIdx) => {
              const displayRow = rows - 1 - yIdx;
              return (
                <text
                  key={`y-${String(yv)}`}
                  x={padLeft - 8}
                  y={padTop + displayRow * cellHeight + cellHeight / 2 + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--text-secondary)"
                >
                  {formatAxisValue(yv)}
                </text>
              );
            })}

            {matrix.cells.map((rowCells, yIdx) => {
              const displayRow = rows - 1 - yIdx;
              return rowCells.map((cell) => {
                const style = getHeatmapCellStyle(cell);
                const isSelected = cell.passId !== null && selectedPassId === cell.passId;
                const x = padLeft + cell.xIndex * cellWidth;
                const y = padTop + displayRow * cellHeight;
                return (
                  <g key={`${cell.xIndex}-${cell.yIndex}`}>
                    <rect
                      x={x + 1}
                      y={y + 1}
                      width={cellWidth - 2}
                      height={cellHeight - 2}
                      rx={2}
                      fill={style.fill}
                      fillOpacity={style.fillOpacity}
                      stroke={isSelected ? 'var(--text-primary)' : 'var(--border-primary)'}
                      strokeWidth={isSelected ? 2 : 1}
                      data-heatmap-cell="true"
                      data-heatmap-tone={style.tone}
                      data-pass-id={cell.passId ?? undefined}
                      className={cell.pass ? 'cursor-pointer' : undefined}
                      onMouseEnter={() => setHoveredCell(cell)}
                      onMouseLeave={() => setHoveredCell(null)}
                      onClick={() => {
                        if (cell.pass) onSelectPass?.(cell.pass);
                      }}
                    >
                      <title>
                        {`${activeX}=${formatAxisValue(cell.xValue)}, ${activeY}=${formatAxisValue(cell.yValue)}: ${
                          cell.value !== null ? cell.value.toFixed(2) : 'Untested'
                        }`}
                      </title>
                    </rect>
                    {cell.value !== null && (
                      <text
                        x={x + cellWidth / 2}
                        y={y + cellHeight / 2 + 3}
                        textAnchor="middle"
                        fontSize="9"
                        fill="var(--text-primary)"
                        pointerEvents="none"
                      >
                        {Math.abs(cell.value) >= 1000 ? `${(cell.value / 1000).toFixed(1)}k` : cell.value.toFixed(1)}
                      </text>
                    )}
                  </g>
                );
              });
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
        {hoveredCell ? (
          <span>
            {activeX}={formatAxisValue(hoveredCell.xValue)} · {activeY}={formatAxisValue(hoveredCell.yValue)} ·{' '}
            {hoveredCell.value !== null
              ? `${tr('Value')}: ${hoveredCell.value.toFixed(2)} (${tr('Pass')} #${hoveredCell.passId})`
              : tr('Untested')}
          </span>
        ) : (
          <span>
            {tr('Populated cells')}: {matrix.populatedCount} · {tr('Range')}: {matrix.minValue.toFixed(2)} .. {matrix.maxValue.toFixed(2)}
          </span>
        )}
        <span>{tr('Click any cell to inspect pass')}</span>
      </div>
    </div>
  );
};
