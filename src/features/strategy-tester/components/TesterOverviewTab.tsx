import React from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useTesterSessionStore } from '../../../store/useTesterSessionStore';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import type { TesterReport } from '../types';

function formatHoldingDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

interface MetricItem {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'profit' | 'loss' | 'neutral';
}

function buildOverviewGroups(report: TesterReport): readonly { title: string; items: readonly MetricItem[] }[] {
  const digits = resolveAccountCurrencyDigits({ currency: report.depositCurrency });
  const fmtMoney = (v: number) => `${formatAccountAmount(v, digits)} ${report.depositCurrency}`;
  const fmtSignedMoney = (v: number) => {
    const formatted = fmtMoney(v);
    return v > 0 ? `+${formatted}` : formatted;
  };
  const pct = (won: number, total: number) =>
    total > 0 ? `${((won / total) * 100).toFixed(1)}%` : '0.0%';

  return [
    {
      title: 'Profitability & Ratios',
      items: [
        { label: 'Initial Deposit', value: fmtMoney(report.initialDeposit) },
        {
          label: 'Total Net Profit',
          value: fmtSignedMoney(report.totalNetProfit),
          tone: report.totalNetProfit > 0 ? 'profit' : report.totalNetProfit < 0 ? 'loss' : 'neutral',
        },
        { label: 'Gross Profit', value: fmtMoney(report.grossProfit), tone: 'profit' },
        { label: 'Gross Loss', value: fmtMoney(report.grossLoss), tone: 'loss' },
        { label: 'Profit Factor', value: report.profitFactor.toFixed(2) },
        { label: 'Expected Payoff', value: fmtMoney(report.expectedPayoff) },
        { label: 'Recovery Factor', value: report.recoveryFactor.toFixed(2) },
        { label: 'Sharpe Ratio', value: report.sharpeRatio.toFixed(2) },
        { label: 'Sortino Ratio', value: (report.sortinoRatio ?? 0).toFixed(2) },
        { label: 'AHPR', value: report.ahpr.toFixed(4) },
        { label: 'GHPR', value: report.ghpr.toFixed(4) },
      ],
    },
    {
      title: 'Drawdown & Regression',
      items: [
        { label: 'Balance DD Absolute', value: fmtMoney(report.balanceDrawdownAbs) },
        {
          label: 'Balance DD Maximal',
          value: `${fmtMoney(report.balanceDrawdownMax)} (${report.balanceDrawdownMaxPct.toFixed(2)}%)`,
        },
        {
          label: 'Balance DD Relative',
          value: `${report.balanceDrawdownRelPct.toFixed(2)}% (${fmtMoney(report.balanceDrawdownRelAbs)})`,
        },
        { label: 'Equity DD Absolute', value: fmtMoney(report.equityDrawdownAbs) },
        {
          label: 'Equity DD Maximal',
          value: `${fmtMoney(report.equityDrawdownMax)} (${report.equityDrawdownMaxPct.toFixed(2)}%)`,
        },
        {
          label: 'Equity DD Relative',
          value: `${report.equityDrawdownRelPct.toFixed(2)}% (${fmtMoney(report.equityDrawdownRelAbs)})`,
        },
        { label: 'LR Correlation', value: report.lrCorrelation.toFixed(3) },
        { label: 'LR Standard Error', value: report.lrStandardError.toFixed(2) },
        {
          label: 'Z-Score (Confidence)',
          value: `${report.zScore.toFixed(2)} (${report.zScoreConfidencePct.toFixed(1)}%)`,
        },
        { label: 'Min Margin Level', value: `${report.marginLevelMinPct.toFixed(2)}%` },
      ],
    },
    {
      title: 'Trades, Streaks & Costs',
      items: [
        { label: 'Total Trades', value: String(report.totalTrades) },
        { label: 'Total Deals / Orders', value: `${report.totalDeals} / ${report.totalOrders}` },
        {
          label: 'Short Trades (Won)',
          value: `${report.shortTradesTotal} (${report.shortTradesWon} / ${pct(report.shortTradesWon, report.shortTradesTotal)})`,
        },
        {
          label: 'Long Trades (Won)',
          value: `${report.longTradesTotal} (${report.longTradesWon} / ${pct(report.longTradesWon, report.longTradesTotal)})`,
        },
        {
          label: 'Profit / Loss Trades',
          value: `${report.profitTradesCount} / ${report.lossTradesCount}`,
        },
        { label: 'Largest Profit Trade', value: fmtMoney(report.largestProfitTrade), tone: 'profit' },
        { label: 'Largest Loss Trade', value: fmtMoney(report.largestLossTrade), tone: 'loss' },
        { label: 'Average Profit Trade', value: fmtMoney(report.averageProfitTrade) },
        { label: 'Average Loss Trade', value: fmtMoney(report.averageLossTrade) },
        {
          label: 'Max Consecutive Wins',
          value: `${report.maxConsecutiveWinsCount} (${fmtMoney(report.maxConsecutiveWinsAmount)})`,
        },
        {
          label: 'Max Consecutive Losses',
          value: `${report.maxConsecutiveLossesCount} (${fmtMoney(report.maxConsecutiveLossesAmount)})`,
        },
        {
          label: 'Avg Consecutive Wins / Losses',
          value: `${report.avgConsecutiveWins.toFixed(1)} / ${report.avgConsecutiveLosses.toFixed(1)}`,
        },
        {
          label: 'Holding Time (Min / Avg / Max)',
          value: `${formatHoldingDuration(report.minHoldingTimeSec)} / ${formatHoldingDuration(report.avgHoldingTimeSec)} / ${formatHoldingDuration(report.maxHoldingTimeSec)}`,
        },
        {
          label: 'Commission / Swap / Fee',
          value: `${fmtMoney(report.totalCommission)} / ${fmtMoney(report.totalSwap)} / ${fmtMoney(report.totalFee)}`,
        },
      ],
    },
    {
      title: 'History Quality & Execution Parity',
      items: [
        { label: 'History Quality', value: `${report.historyQualityPct.toFixed(1)}%` },
        { label: 'Bars / Ticks', value: `${report.barsCount} / ${report.ticksCount}` },
        { label: 'Symbols Tested', value: String(report.symbolsCount) },
        { label: 'Modeling Mode', value: report.modelingMode },
        { label: 'Margin Mode / Leverage', value: `${report.marginMode} · 1:${report.leverage}` },
        { label: 'OHLC Ambiguity Policy', value: report.ohlcPolicy },
        { label: 'Stops Level', value: `${report.stopsLevelPoints} pts` },
        { label: 'Freeze Level', value: `${report.freezeLevelPoints} pts` },
        { label: 'Elapsed Runtime', value: `${report.elapsedMs.toFixed(0)} ms` },
      ],
    },
  ];
}

export const TesterOverviewTab: React.FC = () => {
  const report = useTesterSessionStore((s) => s.report);

  if (!report) {
    return (
      <div className="h-full flex items-center justify-center bg-[var(--bg-secondary)] p-4 text-[12px] text-[var(--text-tertiary)] italic">
        Run a strategy backtest to view the MT5 performance overview and 30+ metrics.
      </div>
    );
  }

  const groups = buildOverviewGroups(report);

  return (
    <div className="h-full overflow-auto bg-[var(--bg-secondary)] p-3 text-[12px] text-[var(--text-primary)] font-sans space-y-3">
      {/* Live Parity / Freeze Level Badge */}
      <div
        role="status"
        data-testid="tester-freeze-parity-badge"
        className={
          report.freezeLevelLiveParityWarning
            ? 'flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--color-warning)] bg-[var(--color-warning-dim)] px-3 py-2 text-[12px] text-[var(--color-warning)]'
            : 'flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-2 text-[12px] text-[var(--text-secondary)]'
        }
      >
        {report.freezeLevelLiveParityWarning ? (
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
        ) : (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-profit)]" aria-hidden="true" />
        )}
        <div className="space-y-0.5">
          <div className="font-semibold">
            {report.freezeLevelLiveParityWarning
              ? 'Live Parity Notice — freeze_level Simulation'
              : 'Live Parity Verified'}
          </div>
          <div className="text-[11px] opacity-90">
            {report.freezeLevelLiveParityWarning
              ? report.freezeLevelWarningText ||
                `Simulator enforces freeze_level (${report.freezeLevelPoints} pts) & stops_level (${report.stopsLevelPoints} pts); verify live gateway broker rules before live deployment.`
              : `Simulated execution matches broker stops_level (${report.stopsLevelPoints} pts) and freeze_level (${report.freezeLevelPoints} pts).`}
          </div>
        </div>
      </div>

      {/* Metrics Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {groups.map((group) => (
          <section
            key={group.title}
            className="rounded-[var(--radius-md)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] p-3"
          >
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] border-b border-[var(--border-primary)] pb-1.5 mb-2">
              {group.title}
            </h3>
            <dl className="divide-y divide-[var(--border-primary)]">
              {group.items.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-3 py-1 text-[12px]"
                >
                  <dt className="text-[var(--text-secondary)] truncate">{item.label}</dt>
                  <dd
                    className={`font-mono tabular-nums text-right shrink-0 ${
                      item.tone === 'profit'
                        ? 'text-profit'
                        : item.tone === 'loss'
                          ? 'text-loss'
                          : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {item.value}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
};
