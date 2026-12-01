import { memo, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { getLiveQuotesVersion, subscribeLiveQuotes } from '../../../services/liveQuotes';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { createLiveAccountMetrics } from '../../../hooks/useLiveAccountMetrics';
import { useAppStore } from '../../../store/useAppStore';
import './exposure-tab.css';
import { isAccountMetricStale, type TradeAccountMetricInput } from '../../../components/BottomDock.trade';
import type { HeldAccountMetrics } from '../../../services/accountMetrics';
import {
  buildExposureSummaryForMetrics,
  formatExposureVolume,
  getExposureGraphPercent,
  type ExposureAccountInput,
  type ExposurePositionInput,
  type ExposureSummary,
} from '../../../components/BottomDock.exposure';

const METRIC_UNAVAILABLE = '\u2014';

const noPositions: readonly ExposurePositionInput[] = [];

export type ExposureTabProps = {
  positions: ExposurePositionInput[];
  metricsPositions?: readonly unknown[];
  formatMoney: (value: number | undefined | null) => string;
  account: (ExposureAccountInput & TradeAccountMetricInput & { metricsScope?: string }) | null;
  active?: boolean;
  storeBackedAccount?: boolean;
};

const getAssetBadgeStyle = (asset: string) => {
  const code = asset.toUpperCase();
  if (code === 'USD') return { icon: '$', badgeClass: 'bg-amber-500/15 border-amber-500/40 text-amber-400', textClass: 'text-amber-400' };
  if (code === 'EUR') return { icon: '\u20ac', badgeClass: 'bg-sky-500/15 border-sky-500/40 text-sky-400', textClass: 'text-sky-400' };
  if (code === 'GBP') return { icon: '\u00a3', badgeClass: 'bg-purple-500/15 border-purple-500/40 text-purple-400', textClass: 'text-purple-400' };
  if (code === 'JPY') return { icon: '\u00a5', badgeClass: 'bg-rose-500/15 border-rose-500/40 text-rose-400', textClass: 'text-rose-400' };
  if (code === 'XAU') return { icon: '\ud83e\ude99', badgeClass: 'bg-yellow-500/20 border-yellow-500/50 text-yellow-300', textClass: 'text-yellow-300' };
  if (code === 'XAG') return { icon: '\ud83e\ude88', badgeClass: 'bg-slate-400/20 border-slate-400/50 text-slate-300', textClass: 'text-slate-300' };
  if (code === 'BTC') return { icon: '\u20bf', badgeClass: 'bg-orange-500/20 border-orange-500/50 text-orange-400', textClass: 'text-orange-400' };
  if (code === 'ETH') return { icon: '\u039e', badgeClass: 'bg-indigo-500/20 border-indigo-500/50 text-indigo-400', textClass: 'text-indigo-400' };
  return { icon: '$', badgeClass: 'bg-amber-500/15 border-amber-500/40 text-amber-400', textClass: 'text-amber-400' };
};

// A held figure (stale or margin-unavailable envelope) is greyed by text-zinc-500 plus the data-metrics-stale opacity
// rule in mt5-toolbox-surfaces.css, and is italic. It drops the rtx-exposure-account-value class, whose skin rule
// would override the grey colour.
const accountValueClass = (held: boolean) => (held ? 'italic tabular-nums text-zinc-500' : 'rtx-exposure-account-value');

const ExposureAccountBar = memo(function ExposureAccountBar({ source, formatMoney, tr }: {
  source: ReturnType<typeof createLiveAccountMetrics>;
  formatMoney: ExposureTabProps['formatMoney'];
  tr: ReturnType<typeof useUiTranslation>;
}) {
  const metrics = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
  const staleLabel = tr('Stale account metric');
  const renderAccountMetric = (field: keyof HeldAccountMetrics, label: string) => {
    const stale = isAccountMetricStale(metrics, field);
    const value = metrics[field];
    return (
      <span className="rtx-exposure-account-metric">
        <span className="rtx-exposure-account-label">{tr(label)}</span>
        <span className={accountValueClass(stale)} data-metrics-stale={stale ? 'true' : undefined} title={stale ? staleLabel : undefined} aria-description={stale ? staleLabel : undefined}>
          {field === 'marginLevel' && value !== null ? value.toFixed(2) + '%' : value === null ? METRIC_UNAVAILABLE : formatMoney(value)}
        </span>
      </span>
    );
  };

  return (
    <div className="rtx-exposure-account-bar">
      {renderAccountMetric('balance', 'Balance:')}
      {metrics.credit !== null && metrics.credit !== 0 && renderAccountMetric('credit', 'Credit:')}
      {renderAccountMetric('equity', 'Equity:')}
      {renderAccountMetric('margin', 'Margin:')}
      {renderAccountMetric('freeMargin', 'Free margin:')}
      {renderAccountMetric('marginLevel', 'Level:')}
    </div>
  );
});

export function ExposureTab({ positions, metricsPositions = positions, formatMoney, account: rawAccount, active = true, storeBackedAccount }: ExposureTabProps) {
  const tr = useUiTranslation();
  const displayOverride = useAppStore(state => storeBackedAccount ? state.accountDisplayOverride : null);
  const account = displayOverride ?? rawAccount;
  const source = useMemo(() => createLiveAccountMetrics(account, metricsPositions, storeBackedAccount),
    [account, metricsPositions, storeBackedAccount]);
  return (
    <div className="rtx-exposure-tab flex h-full bg-[#0a0b0e] text-[13px] font-normal">
      <div className="flex min-w-0 flex-1 flex-col">
        <ExposureTable positions={positions} currency={account?.currency} scope={account?.metricsScope} active={active} hasAccount={account !== null}
          source={source} formatMoney={formatMoney} tr={tr} />
        <ExposureAccountBar source={source} formatMoney={formatMoney} tr={tr} />
      </div>
    </div>
  );
}

type ExposureTableInputs = {
  positions: ExposureTabProps['positions'];
  currency: string | null | undefined;
  scope: string | undefined;
  active: boolean;
  hasAccount: boolean;
  source: ReturnType<typeof createLiveAccountMetrics>;
};

type HeldExposure = Pick<ExposureTableInputs, 'scope' | 'currency'> & { margin: number | null; summary: ExposureSummary };

type ExposureTableSnapshot = HeldExposure & {
  held: ExposureSummary | null;
  rows: ExposureSummary['rows'];
  cashStale: boolean;
  holdAssets: boolean;
  remember: boolean;
};

function createHeldExposure() {
  let last: HeldExposure | null = null;
  return {
    get: () => last,
    set: (value: HeldExposure | null) => { last = value; },
  };
}

function createExposureTableSource(
  { positions, currency, scope, active, hasAccount, source }: ExposureTableInputs,
  previous: ReturnType<typeof createHeldExposure>,
) {
  const hasPositions = Boolean(positions && positions.length > 0);
  let version = -1;
  let freeMargin: number | null;
  let serverMarksOnly: boolean;
  let snapshot!: ExposureTableSnapshot;

  const refresh = () => {
    const metrics = source.getSnapshot();
    const { margin } = metrics;
    const cashStale = isAccountMetricStale(metrics, 'freeMargin');
    const assetsStale = Boolean(metrics.envelopeStale) || isAccountMetricStale(metrics, 'margin');
    const useServerMarks = assetsStale || cashStale;
    const quoteVersion = hasPositions && !useServerMarks ? getLiveQuotesVersion() : -1;
    const last = previous.get();
    const sameAccount = last !== null && last.scope === scope && last.currency === currency;
    const holdAssets = assetsStale || (cashStale && sameAccount && last.margin === margin);
    const held = active && hasAccount && holdAssets && sameAccount ? last.summary : null;
    const remember = active && hasAccount && !holdAssets;
    // Cash-only staleness can arrive with a new margin. Show the server-marked
    // replacement as held immediately, then retain it when the frame commits.
    const holdReplacement = cashStale && remember;
    const displayHoldAssets = holdAssets || holdReplacement;
    const sameMetrics = snapshot && snapshot.margin === margin && snapshot.cashStale === cashStale
      && snapshot.holdAssets === displayHoldAssets;
    if (snapshot && sameMetrics && (holdReplacement || snapshot.held === held)
      && version === quoteVersion && freeMargin === metrics.freeMargin
      && serverMarksOnly === useServerMarks) return snapshot;

    version = quoteVersion;
    freeMargin = metrics.freeMargin;
    serverMarksOnly = useServerMarks;
    const exposure = held && held.cashValue === freeMargin ? held
      : buildExposureSummaryForMetrics(held ? noPositions : positions, currency, margin, freeMargin, serverMarksOnly);
    const displayedHeld = holdReplacement ? exposure : held;
    if (snapshot && sameMetrics && snapshot.held === displayedHeld && snapshot.summary === exposure) return snapshot;

    let rows = exposure.rows;
    if (held && held !== exposure) {
      const merged = [...rows, ...held.rows.filter(row => !row.isCash)];
      const maxAbsValue = merged.reduce((max, row) => row.isCash && (row.value ?? 0) < 0
        ? max : Math.max(max, Math.abs(row.value ?? 0)), 1);
      rows = merged.map(row => ({ ...row, graphPercent: getExposureGraphPercent(row, maxAbsValue) }));
    }
    snapshot = { scope, currency, summary: exposure, held: displayedHeld, rows, margin, cashStale, holdAssets: displayHoldAssets, remember };
    return snapshot;
  };
  refresh();
  const getSnapshot = () => snapshot;

  const subscribe = (notify: () => void) => {
    let stopQuotes: (() => void) | undefined;
    let published = getSnapshot();
    const update = () => {
      const next = refresh();
      if (hasPositions && !serverMarksOnly) {
        stopQuotes ??= subscribeLiveQuotes(update);
      } else if (stopQuotes) {
        stopQuotes();
        stopQuotes = undefined;
      }
      if (published !== next) {
        published = next;
        notify();
      }
    };
    const stopMetrics = source.subscribe(update);
    update();
    return () => {
      stopQuotes?.();
      stopMetrics();
    };
  };
  return { getSnapshot, subscribe };
}

function ExposureTable({ positions, currency, scope, active, hasAccount, source, formatMoney, tr }: ExposureTableInputs & {
  formatMoney: ExposureTabProps['formatMoney'];
  tr: ReturnType<typeof useUiTranslation>;
}) {
  const hasPositions = Boolean(positions && positions.length > 0);
  const [selectedAsset, setSelectedAsset] = useState<string | null>(null);
  const [previous] = useState(createHeldExposure);
  const table = useMemo(() => createExposureTableSource(
    { active, currency, hasAccount, positions, scope, source }, previous,
  ), [active, currency, hasAccount, positions, previous, scope, source]);
  const snapshot = useSyncExternalStore(table.subscribe, table.getSnapshot, table.getSnapshot);
  // Held rows must come from the last displayed account state.
  useLayoutEffect(() => {
    if (!active) return;
    const last = previous.get();
    if (snapshot.remember && (last?.summary !== snapshot.summary || last.scope !== scope
      || last.currency !== currency || last.margin !== snapshot.margin)) {
      previous.set(snapshot);
    } else if (!hasAccount || (!snapshot.remember && (last?.scope !== scope || last?.currency !== currency))) {
      previous.set(null);
    }
  }, [active, currency, hasAccount, previous, scope, snapshot]);
  const { summary: exposure, held, rows, cashStale, holdAssets } = snapshot;
  const { accountCurrency, cashValue, freeMarginAvailable } = exposure;
  const { hasMarginAllocation } = held ?? exposure;
  const showCashPlaceholder = cashValue === null || cashValue === 0;
  const staleLabel = tr('Stale account metric');
  const formatAccountMetric = (value: number | null) => value === null ? METRIC_UNAVAILABLE : formatMoney(value);

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="rtx-exposure-table w-full min-w-[720px] table-fixed border-collapse text-left">
        <thead className="sticky top-0 z-10 border-b border-[#20222a] bg-[#0d0f14] text-[11px] font-semibold uppercase tracking-wider text-zinc-400" data-dock-inner-header="true">
          <tr className="h-[32px]">
            <th className="w-[140px] p-1.5 pl-3">{tr('Assets')}</th>
            <th className="w-[130px] p-1.5 text-right">{tr('Volume')}</th>
            <th className="w-[130px] p-1.5 text-right">{tr('Rate')}</th>
            <th className="w-[140px] p-1.5 text-right"><span>{accountCurrency}</span>{hasMarginAllocation && (' · ' + tr('Margin allocation'))}</th>
            <th className="p-1.5 text-center">{tr('Graph')}</th>
          </tr>
        </thead>
        <tbody className="font-mono text-[12.5px] leading-[20px] text-zinc-200">
          {!hasPositions && !hasAccount && (
            <tr><td colSpan={5} className="h-20 text-center text-zinc-500">{tr('No active asset exposure')}</td></tr>
          )}
          {showCashPlaceholder && (
            <tr
              data-testid={freeMarginAvailable ? 'exposure-cash-leg-zero' : 'exposure-cash-leg-unavailable'}
              data-row-parity="odd"
              data-metrics-stale={cashStale ? 'true' : undefined}
              title={cashStale ? staleLabel : undefined}
              aria-description={cashStale ? staleLabel : undefined}
              className={`rtx-exposure-row h-[34px] border-b border-zinc-800/90 bg-[#111318]${cashStale ? ' italic' : ''}`}
            >
              <td className="p-1.5 pl-3 font-sans font-semibold text-amber-400">{accountCurrency}</td>
              <td className="p-1.5 text-right text-zinc-500">{METRIC_UNAVAILABLE}</td>
              <td className="p-1.5 text-right text-zinc-500">{METRIC_UNAVAILABLE}</td>
              <td className="p-1.5 text-right text-zinc-500">{formatAccountMetric(cashValue)}</td>
              <td className="p-1.5 px-4 align-middle" />
            </tr>
          )}
          {rows.map((row, index) => {
            const isLong = row.shortValue === 0;
            const badge = getAssetBadgeStyle(row.asset);
            const absoluteIndex = (showCashPlaceholder ? 1 : 0) + index;
            const heldRow = row.isCash ? cashStale : holdAssets;
            return (
              <tr
                key={row.isCash ? 'cash' : row.asset}
                aria-selected={selectedAsset === (row.isCash ? 'cash' : row.asset)}
                data-row-parity={absoluteIndex % 2 === 0 ? 'odd' : 'even'}
                data-metrics-stale={heldRow ? 'true' : undefined}
                title={heldRow ? staleLabel : undefined}
                aria-description={heldRow ? staleLabel : undefined}
                onClick={() => setSelectedAsset(row.isCash ? 'cash' : row.asset)}
                className={`rtx-exposure-row h-[34px] border-b border-zinc-800/90 transition-colors hover:bg-white/[0.03] ${index % 2 === 0 ? 'bg-[#111318]' : 'bg-[#0e0f14]'}${heldRow ? ' italic' : ''}`}
              >
                <td className="p-1.5 pl-3 font-sans font-semibold">
                  <div className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className={`rtx-exposure-asset-badge inline-flex h-[17px] w-[17px] items-center justify-center rounded-[3px] border text-[9.5px] font-bold ${badge.badgeClass}`}>
                      {badge.icon}
                    </span>
                    <span className={`rtx-exposure-asset-name ${badge.textClass}`}>{row.asset}</span>
                  </div>
                </td>
                <td className="p-1.5 text-right font-medium text-zinc-300">
                  {formatExposureVolume(row.asset, row.volume)}
                </td>
                <td className="p-1.5 text-right text-zinc-400">
                  {row.rate.toFixed(5)}
                </td>
                <td className={`p-1.5 text-right ${row.value === null ? 'text-zinc-500' : isLong ? 'font-semibold text-white' : 'font-semibold text-rose-400'}`}>
                  {formatAccountMetric(row.value)}
                </td>
                <td className="p-1.5 px-4 align-middle">
                  {row.value !== null && row.value !== 0 && row.graphPercent > 0 && (
                    <div className="rtx-exposure-graph-track relative h-[13px] w-full min-w-[120px] overflow-hidden rounded-[3px] border border-white/[0.04] bg-[#161820]">
                      <div
                        className={`rtx-exposure-graph-fill rtx-exposure-graph-fill--${isLong ? 'positive' : 'negative'} absolute top-0 h-full rounded-[2px] transition-all duration-300 ${isLong
                          ? 'left-0 bg-gradient-to-r from-[#0284c7] to-[#38bdf8] shadow-[0_0_8px_rgba(56,189,248,0.3)]'
                          : 'right-0 bg-gradient-to-r from-[#e11d48] to-[#f43f5e] shadow-[0_0_8px_rgba(244,63,94,0.3)]'}`}
                        style={{ width: `${Math.max(1.5, Math.min(100, row.graphPercent))}%` }}
                      />
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
