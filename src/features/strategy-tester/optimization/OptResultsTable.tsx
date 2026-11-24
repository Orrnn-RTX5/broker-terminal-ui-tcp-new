import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, CheckCircle2, Cpu, Zap } from 'lucide-react';

export type FitnessCriterion =
  | 'balance_max'
  | 'profit_factor_max'
  | 'expected_payoff_max'
  | 'drawdown_min'
  | 'recovery_factor_max'
  | 'sharpe_ratio_max'
  | 'complex_criterion_max';

export type ForwardSplitMode = 'no' | '1/2' | '1/3' | '1/4' | 'custom';

export type VerificationStage =
  | 'cpu_exact'
  | 'gpu_screened_cpu_verified'
  | 'gpu_screened_only';

export interface OptimizationPassResult {
  passId: number;
  symbol?: string;
  params: Record<string, number | string | boolean>;
  result: number;
  forwardResult?: number | null;
  profit: number;
  forwardProfit?: number | null;
  totalTrades: number;
  profitFactor: number;
  expectedPayoff: number;
  drawdownPct: number;
  recoveryFactor: number;
  sharpeRatio: number;
  complexCriterion?: number;
  verificationStage?: VerificationStage;
  isForwardPass?: boolean;
  customMetric?: number;
}

export type SortDirection = 'asc' | 'desc';

export type OptResultSortKey =
  | 'passId'
  | 'symbol'
  | 'result'
  | 'forwardResult'
  | 'profit'
  | 'forwardProfit'
  | 'totalTrades'
  | 'profitFactor'
  | 'expectedPayoff'
  | 'drawdownPct'
  | 'recoveryFactor'
  | 'sharpeRatio'
  | `param:${string}`;

export interface FitnessCriterionOption {
  value: FitnessCriterion;
  label: string;
  description: string;
}

export const FITNESS_CRITERIA: readonly FitnessCriterionOption[] = [
  {
    value: 'balance_max',
    label: 'Balance max',
    description: 'Maximize ending account balance / net profit.',
  },
  {
    value: 'profit_factor_max',
    label: 'Profit Factor max',
    description: 'Maximize gross profit divided by gross loss.',
  },
  {
    value: 'expected_payoff_max',
    label: 'Expected Payoff max',
    description: 'Maximize average mathematical expectation per trade.',
  },
  {
    value: 'drawdown_min',
    label: 'Drawdown min',
    description: 'Minimize maximal relative equity drawdown percentage.',
  },
  {
    value: 'recovery_factor_max',
    label: 'Recovery Factor max',
    description: 'Maximize net profit divided by maximal drawdown.',
  },
  {
    value: 'sharpe_ratio_max',
    label: 'Sharpe Ratio max',
    description: 'Maximize risk-adjusted return relative to volatility.',
  },
  {
    value: 'complex_criterion_max',
    label: 'Complex Criterion max',
    description: 'MT5 composite score combining profit, payoff, recovery, drawdown, and trade count.',
  },
] as const;

export function getCriterionLabel(criterion: FitnessCriterion): string {
  return FITNESS_CRITERIA.find((item) => item.value === criterion)?.label ?? 'Balance max';
}

export function computeComplexCriterion(
  pass: Pick<
    OptimizationPassResult,
    'profit' | 'totalTrades' | 'profitFactor' | 'expectedPayoff' | 'drawdownPct' | 'recoveryFactor'
  >,
): number {
  if (!Number.isFinite(pass.profit) || pass.totalTrades <= 0) return 0;
  const tradesScore = Math.min(1, Math.log10(Math.max(1, pass.totalTrades)) / 2.5);
  const pfScore = Math.min(5, Math.max(0, pass.profitFactor));
  const rfScore = Math.min(10, Math.max(0, pass.recoveryFactor));
  const ddPenalty = Math.max(0.05, 1 - Math.min(95, Math.max(0, pass.drawdownPct)) / 100);
  const sign = pass.profit >= 0 ? 1 : -1;
  const raw = Math.abs(pass.profit) * tradesScore * Math.max(0.1, pfScore) * Math.max(0.1, rfScore) * ddPenalty;
  return Number((sign * Math.sqrt(Math.max(0, raw))).toFixed(2));
}

export function getPassCriterionValue(
  pass: OptimizationPassResult,
  criterion: FitnessCriterion,
): number {
  switch (criterion) {
    case 'balance_max':
      return Number.isFinite(pass.result) ? pass.result : pass.profit;
    case 'profit_factor_max':
      return pass.profitFactor;
    case 'expected_payoff_max':
      return pass.expectedPayoff;
    case 'drawdown_min':
      return pass.drawdownPct;
    case 'recovery_factor_max':
      return pass.recoveryFactor;
    case 'sharpe_ratio_max':
      return pass.sharpeRatio;
    case 'complex_criterion_max':
      return pass.complexCriterion !== undefined
        ? pass.complexCriterion
        : computeComplexCriterion(pass);
  }
}

const compareSortValues = (
  left: number | string | boolean | null | undefined,
  right: number | string | boolean | null | undefined,
  direction: SortDirection,
): number => {
  const leftMissing = left === null || left === undefined || (typeof left === 'number' && !Number.isFinite(left));
  const rightMissing = right === null || right === undefined || (typeof right === 'number' && !Number.isFinite(right));
  if (leftMissing && rightMissing) return 0;
  if (leftMissing) return 1;
  if (rightMissing) return -1;

  let cmp: number;
  if (typeof left === 'number' && typeof right === 'number') {
    cmp = left - right;
  } else if (typeof left === 'boolean' && typeof right === 'boolean') {
    cmp = Number(left) - Number(right);
  } else {
    cmp = String(left).localeCompare(String(right), undefined, { numeric: true });
  }
  return direction === 'asc' ? cmp : -cmp;
};

const getSortFieldValue = (
  pass: OptimizationPassResult,
  sortKey: OptResultSortKey,
): number | string | boolean | null | undefined => {
  if (sortKey.startsWith('param:')) {
    const paramName = sortKey.slice('param:'.length);
    return pass.params[paramName];
  }
  switch (sortKey) {
    case 'passId':
      return pass.passId;
    case 'symbol':
      return pass.symbol ?? '';
    case 'result':
      return pass.result;
    case 'forwardResult':
      return pass.forwardResult;
    case 'profit':
      return pass.profit;
    case 'forwardProfit':
      return pass.forwardProfit;
    case 'totalTrades':
      return pass.totalTrades;
    case 'profitFactor':
      return pass.profitFactor;
    case 'expectedPayoff':
      return pass.expectedPayoff;
    case 'drawdownPct':
      return pass.drawdownPct;
    case 'recoveryFactor':
      return pass.recoveryFactor;
    case 'sharpeRatio':
      return pass.sharpeRatio;
  }
};

export function sortOptimizationResults(
  results: readonly OptimizationPassResult[],
  sortKey: OptResultSortKey,
  direction: SortDirection,
): OptimizationPassResult[] {
  return [...results].sort((a, b) => {
    const primary = compareSortValues(
      getSortFieldValue(a, sortKey),
      getSortFieldValue(b, sortKey),
      direction,
    );
    if (primary !== 0) return primary;
    return a.passId - b.passId;
  });
}

export const OPT_RESULTS_ROW_HEIGHT = 30;
const OPT_RESULTS_OVERSCAN = 8;
const OPT_RESULTS_FALLBACK_VIEWPORT = 360;

export interface OptResultsTableProps {
  results: readonly OptimizationPassResult[];
  forwardEnabled?: boolean;
  criterion?: FitnessCriterion;
  selectedPassId?: number | null;
  onSelectPass?: (pass: OptimizationPassResult) => void;
  onApplyPass?: (pass: OptimizationPassResult) => void;
  parameterNames?: readonly string[];
  showSymbolColumn?: boolean;
  tr?: (text: string) => string;
}

const defaultTr = (text: string): string => text;

const formatNumber = (value: number | null | undefined, decimals = 2): string => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(decimals);
};

const formatParamCell = (value: number | string | boolean | undefined): string => {
  if (value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return value;
};

export const OptResultsTable: React.FC<OptResultsTableProps> = ({
  results,
  forwardEnabled = false,
  criterion = 'balance_max',
  selectedPassId = null,
  onSelectPass,
  onApplyPass,
  parameterNames,
  showSymbolColumn = false,
  tr = defaultTr,
}) => {
  const [sortKey, setSortKey] = useState<OptResultSortKey>(
    criterion === 'drawdown_min' ? 'drawdownPct' : 'result',
  );
  const [sortDirection, setSortDirection] = useState<SortDirection>(
    criterion === 'drawdown_min' ? 'asc' : 'desc',
  );
  const [filterMode, setFilterMode] = useState<'all' | 'profitable' | 'forward'>('all');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(OPT_RESULTS_FALLBACK_VIEWPORT);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const updateSize = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const resolvedParamNames = useMemo(() => {
    if (parameterNames && parameterNames.length > 0) return [...parameterNames];
    const seen = new Set<string>();
    for (const row of results) {
      for (const key of Object.keys(row.params)) {
        seen.add(key);
      }
      if (seen.size >= 12) break;
    }
    return Array.from(seen);
  }, [parameterNames, results]);

  const hasSymbol = showSymbolColumn || results.some((row) => Boolean(row.symbol));
  const hasForwardColumn = forwardEnabled || results.some(
    (row) => row.forwardResult !== null && row.forwardResult !== undefined,
  );

  const filteredResults = useMemo(() => {
    if (filterMode === 'profitable') {
      return results.filter((row) => row.profit > 0);
    }
    if (filterMode === 'forward') {
      return results.filter((row) => row.forwardResult !== null && row.forwardResult !== undefined);
    }
    return results;
  }, [filterMode, results]);

  const sortedResults = useMemo(
    () => sortOptimizationResults(filteredResults, sortKey, sortDirection),
    [filteredResults, sortDirection, sortKey],
  );

  const virtualWindow = useMemo(() => {
    const count = sortedResults.length;
    if (count === 0) {
      return { startIndex: 0, endIndex: 0, topSpacerHeight: 0, bottomSpacerHeight: 0 };
    }
    const safeHeight = viewportHeight > 0 ? viewportHeight : OPT_RESULTS_FALLBACK_VIEWPORT;
    const clampedOffset = Math.max(0, Math.min(scrollTop, Math.max(0, count * OPT_RESULTS_ROW_HEIGHT - safeHeight)));
    const startIndex = Math.max(0, Math.floor(clampedOffset / OPT_RESULTS_ROW_HEIGHT) - OPT_RESULTS_OVERSCAN);
    const endIndex = Math.min(count, Math.ceil((clampedOffset + safeHeight) / OPT_RESULTS_ROW_HEIGHT) + OPT_RESULTS_OVERSCAN);
    return {
      startIndex,
      endIndex,
      topSpacerHeight: startIndex * OPT_RESULTS_ROW_HEIGHT,
      bottomSpacerHeight: (count - endIndex) * OPT_RESULTS_ROW_HEIGHT,
    };
  }, [scrollTop, sortedResults.length, viewportHeight]);

  const visibleRows = useMemo(
    () => sortedResults.slice(virtualWindow.startIndex, virtualWindow.endIndex),
    [sortedResults, virtualWindow.endIndex, virtualWindow.startIndex],
  );

  const handleToggleSort = useCallback((nextKey: OptResultSortKey) => {
    setSortKey((prevKey) => {
      if (prevKey === nextKey) {
        setSortDirection((prevDir) => (prevDir === 'asc' ? 'desc' : 'asc'));
        return prevKey;
      }
      setSortDirection(nextKey === 'passId' || nextKey === 'drawdownPct' ? 'asc' : 'desc');
      return nextKey;
    });
  }, []);

  const renderSortIcon = (key: OptResultSortKey) => {
    if (sortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 shrink-0 opacity-50" aria-hidden="true" />;
    }
    return sortDirection === 'asc'
      ? <ArrowUp className="h-3 w-3 shrink-0" aria-hidden="true" />
      : <ArrowDown className="h-3 w-3 shrink-0" aria-hidden="true" />;
  };

  const renderVerificationBadge = (stage?: VerificationStage) => {
    if (stage === 'gpu_screened_cpu_verified') {
      return (
        <span
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] leading-none"
          style={{
            backgroundColor: 'var(--color-profit-dimmer)',
            color: 'var(--color-profit)',
            border: '1px solid var(--color-profit-dim)',
          }}
          title={tr('Screened on GPU, verified cent-exact on CPU')}
        >
          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          {tr('GPU→CPU')}
        </span>
      );
    }
    if (stage === 'gpu_screened_only') {
      return (
        <span
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] leading-none"
          style={{
            backgroundColor: 'var(--color-info-dim)',
            color: 'var(--color-info)',
            border: '1px solid var(--border-secondary)',
          }}
          title={tr('GPU screened candidate')}
        >
          <Zap className="h-3 w-3" aria-hidden="true" />
          {tr('GPU Screen')}
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[11px] leading-none"
        style={{
          backgroundColor: 'var(--bg-quaternary)',
          color: 'var(--text-secondary)',
          border: '1px solid var(--border-primary)',
        }}
        title={tr('Exact CPU 10^18 fixed-point simulation')}
      >
        <Cpu className="h-3 w-3" aria-hidden="true" />
        {tr('CPU Exact')}
      </span>
    );
  };

  const renderHeaderButton = (key: OptResultSortKey, label: string, align: 'left' | 'right' | 'center' = 'right') => {
    const isSorted = sortKey === key;
    return (
      <button
        type="button"
        onClick={() => handleToggleSort(key)}
        aria-label={`${tr('Sort by')} ${tr(label)}`}
        className={`inline-flex w-full items-center gap-1 bg-transparent px-1.5 py-1 text-[11px] font-medium uppercase tracking-wide whitespace-nowrap cursor-pointer ${
          align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start'
        }`}
        style={{ color: isSorted ? 'var(--text-primary)' : 'var(--text-secondary)' }}
      >
        <span>{tr(label)}</span>
        {renderSortIcon(key)}
      </button>
    );
  };

  const totalColumns = 11 + (hasSymbol ? 1 : 0) + (hasForwardColumn ? 2 : 0) + resolvedParamNames.length;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
      data-testid="opt-results-table-root"
    >
      <div
        className="rtx-trade-view-bar flex shrink-0 items-center justify-between gap-2 px-2"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderBottom: '1px solid var(--border-primary)',
        }}
      >
        <div className="flex h-full items-center gap-1" role="tablist" aria-label={tr('Optimization result filters')}>
          {(
            [
              ['all', 'All Passes'],
              ['profitable', 'Profitable Only'],
              ['forward', 'Forward Tested'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filterMode === id}
              disabled={id === 'forward' && !hasForwardColumn}
              onClick={() => {
                setFilterMode(id);
                setScrollTop(0);
              }}
              className="rtx-trade-subtab-btn px-2.5 text-[12px] disabled:opacity-40"
              style={{
                color: filterMode === id ? 'var(--text-primary)' : 'var(--text-secondary)',
                backgroundColor: filterMode === id ? 'var(--bg-secondary)' : 'transparent',
              }}
            >
              {tr(label)}
            </button>
          ))}
        </div>
        <div
          className="flex items-center gap-3 text-[11px] whitespace-nowrap"
          style={{ color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}
        >
          <span>{tr('Criterion')}: {tr(getCriterionLabel(criterion))}</span>
          <span>{sortedResults.length} / {results.length} {tr('passes')}</span>
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className="rtx-trade-scroll min-h-0 flex-1 overflow-auto"
        style={{ backgroundColor: 'var(--bg-secondary)' }}
      >
        <table
          className="rtx-trade-table w-full border-collapse text-[12px]"
          aria-rowcount={sortedResults.length + 1}
          style={{
            fontFamily: 'var(--font-sans)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <thead
            className="rtx-trade-table__head sticky top-0 z-10 select-none"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              borderBottom: '1px solid var(--border-primary)',
            }}
          >
            <tr className="h-[30px]">
              <th aria-sort={sortKey === 'passId' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('passId', 'Pass', 'center')}
              </th>
              {hasSymbol && (
                <th aria-sort={sortKey === 'symbol' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  {renderHeaderButton('symbol', 'Symbol', 'left')}
                </th>
              )}
              <th aria-sort={sortKey === 'result' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('result', 'Result')}
              </th>
              {hasForwardColumn && (
                <th aria-sort={sortKey === 'forwardResult' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  {renderHeaderButton('forwardResult', 'Forward Result')}
                </th>
              )}
              <th aria-sort={sortKey === 'profit' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('profit', 'Profit')}
              </th>
              {hasForwardColumn && (
                <th aria-sort={sortKey === 'forwardProfit' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  {renderHeaderButton('forwardProfit', 'Forward Profit')}
                </th>
              )}
              <th aria-sort={sortKey === 'totalTrades' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('totalTrades', 'Trades')}
              </th>
              <th aria-sort={sortKey === 'profitFactor' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('profitFactor', 'Profit Factor')}
              </th>
              <th aria-sort={sortKey === 'expectedPayoff' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('expectedPayoff', 'Expected Payoff')}
              </th>
              <th aria-sort={sortKey === 'drawdownPct' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('drawdownPct', 'Drawdown %')}
              </th>
              <th aria-sort={sortKey === 'recoveryFactor' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('recoveryFactor', 'Recovery')}
              </th>
              <th aria-sort={sortKey === 'sharpeRatio' ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
                {renderHeaderButton('sharpeRatio', 'Sharpe')}
              </th>
              <th className="px-2 text-center text-[11px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                {tr('Engine')}
              </th>
              {resolvedParamNames.map((paramName) => {
                const paramKey: OptResultSortKey = `param:${paramName}`;
                return (
                  <th
                    key={paramName}
                    aria-sort={sortKey === paramKey ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                  >
                    {renderHeaderButton(paramKey, paramName)}
                  </th>
                );
              })}
              <th className="px-2 text-center text-[11px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                {tr('Action')}
              </th>
            </tr>
          </thead>
          <tbody>
            {sortedResults.length === 0 && (
              <tr>
                <td
                  colSpan={totalColumns}
                  className="h-24 text-center text-[12px]"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  {tr('No optimization passes to display yet. Configure parameters and run optimization.')}
                </td>
              </tr>
            )}
            {virtualWindow.topSpacerHeight > 0 && (
              <tr aria-hidden="true" style={{ height: virtualWindow.topSpacerHeight }}>
                <td colSpan={totalColumns} style={{ height: virtualWindow.topSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            )}
            {visibleRows.map((row, idx) => {
              const absoluteIdx = virtualWindow.startIndex + idx;
              const isSelected = selectedPassId === row.passId;
              const rowParity = absoluteIdx % 2 === 0 ? 'odd' : 'even';
              const rowBg = isSelected
                ? 'var(--color-info-dim)'
                : rowParity === 'odd'
                  ? 'var(--bg-secondary)'
                  : 'var(--bg-tertiary)';
              const profitColor = row.profit >= 0 ? 'var(--color-profit)' : 'var(--color-loss)';
              const forwardProfitColor =
                row.forwardProfit === null || row.forwardProfit === undefined
                  ? 'var(--text-tertiary)'
                  : row.forwardProfit >= 0
                    ? 'var(--color-profit)'
                    : 'var(--color-loss)';
              return (
                <tr
                  key={`${row.passId}-${row.symbol ?? ''}`}
                  data-pass-id={row.passId}
                  data-row-parity={rowParity}
                  aria-selected={isSelected}
                  onClick={() => onSelectPass?.(row)}
                  onDoubleClick={() => onApplyPass?.(row)}
                  className={`rtx-trade-row h-[30px] cursor-pointer transition-colors ${isSelected ? 'rtx-trade-row--selected' : ''}`}
                  style={{
                    height: `${OPT_RESULTS_ROW_HEIGHT}px`,
                    backgroundColor: rowBg,
                    borderBottom: '1px solid var(--border-primary)',
                  }}
                >
                  <td className="px-2 text-center font-mono" style={{ fontFamily: 'var(--font-mono)' }}>
                    {row.passId}
                  </td>
                  {hasSymbol && (
                    <td className="px-2 text-left font-medium whitespace-nowrap">
                      {row.symbol || '—'}
                    </td>
                  )}
                  <td className="px-2 text-right font-mono font-medium" style={{ fontFamily: 'var(--font-mono)' }}>
                    {formatNumber(row.result)}
                  </td>
                  {hasForwardColumn && (
                    <td
                      className="px-2 text-right font-mono"
                      style={{
                        fontFamily: 'var(--font-mono)',
                        color: row.forwardResult === null || row.forwardResult === undefined
                          ? 'var(--text-tertiary)'
                          : row.forwardResult >= 0
                            ? 'var(--color-profit)'
                            : 'var(--color-loss)',
                      }}
                    >
                      {formatNumber(row.forwardResult)}
                    </td>
                  )}
                  <td className="px-2 text-right font-mono" style={{ fontFamily: 'var(--font-mono)', color: profitColor }}>
                    {formatNumber(row.profit)}
                  </td>
                  {hasForwardColumn && (
                    <td className="px-2 text-right font-mono" style={{ fontFamily: 'var(--font-mono)', color: forwardProfitColor }}>
                      {formatNumber(row.forwardProfit)}
                    </td>
                  )}
                  <td className="px-2 text-right font-mono" style={{ fontFamily: 'var(--font-mono)' }}>
                    {row.totalTrades}
                  </td>
                  <td className="px-2 text-right font-mono" style={{ fontFamily: 'var(--font-mono)' }}>
                    {formatNumber(row.profitFactor)}
                  </td>
                  <td className="px-2 text-right font-mono" style={{ fontFamily: 'var(--font-mono)' }}>
                    {formatNumber(row.expectedPayoff)}
                  </td>
                  <td
                    className="px-2 text-right font-mono"
                    style={{
                      fontFamily: 'var(--font-mono)',
                      color: row.drawdownPct > 25 ? 'var(--color-loss)' : 'var(--text-primary)',
                    }}
                  >
                    {formatNumber(row.drawdownPct)}%
                  </td>
                  <td className="px-2 text-right font-mono" style={{ fontFamily: 'var(--font-mono)' }}>
                    {formatNumber(row.recoveryFactor)}
                  </td>
                  <td className="px-2 text-right font-mono" style={{ fontFamily: 'var(--font-mono)' }}>
                    {formatNumber(row.sharpeRatio)}
                  </td>
                  <td className="px-2 text-center whitespace-nowrap">
                    {renderVerificationBadge(row.verificationStage)}
                  </td>
                  {resolvedParamNames.map((paramName) => (
                    <td
                      key={paramName}
                      className="px-2 text-right font-mono"
                      style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}
                    >
                      {formatParamCell(row.params[paramName])}
                    </td>
                  ))}
                  <td className="px-2 text-center whitespace-nowrap">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelectPass?.(row);
                        onApplyPass?.(row);
                      }}
                      className="rounded-sm px-2 py-0.5 text-[11px] cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-quaternary)',
                        border: '1px solid var(--border-secondary)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {tr('Apply')}
                    </button>
                  </td>
                </tr>
              );
            })}
            {virtualWindow.bottomSpacerHeight > 0 && (
              <tr aria-hidden="true" style={{ height: virtualWindow.bottomSpacerHeight }}>
                <td colSpan={totalColumns} style={{ height: virtualWindow.bottomSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
