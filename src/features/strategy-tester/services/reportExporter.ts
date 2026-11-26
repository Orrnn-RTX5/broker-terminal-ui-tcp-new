/**
 * Strategy Tester Report Exporters (STEP-15):
 * - Offline self-contained HTML with inline SVG Balance/Equity curve (XSS-escaped)
 * - Formula-injection-safe CSV (`=`, `+`, `-`, `@`, `\t`, `\r` neutralized)
 * - Structured JSON export
 *
 * Style invariant: ZERO hardcoded hex colors, rgb/rgba color calls, or injected font-face rules.
 */

import { escapeHtml } from '../../bottom-dock/reporting';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import type {
  TesterConfig,
  TesterDealRecord,
  TesterEquityPoint,
  TesterInputEntry,
  TesterOrderRecord,
  TesterReport,
} from '../types';

const FORMULA_TRIGGER_RE = /^(?:[\t\r]|[ ]*[=+\-@])/;

/**
 * Escapes any spreadsheet formula-injection trigger (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * and wraps RFC 4180 CSV fields cleanly.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  let text = String(value);
  if (FORMULA_TRIGGER_RE.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r']/.test(text) || text.startsWith(' ') || text.endsWith(' ')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function formatTesterDateTime(timeMs: number): string {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return '-';
  const d = new Date(timeMs);
  if (Number.isNaN(d.getTime())) return '-';
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${d.getUTCFullYear()}.${pad2(d.getUTCMonth() + 1)}.${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}.${pad3(d.getUTCMilliseconds())}`;
}

export function exportReportToCsv(
  report: TesterReport,
  deals: readonly TesterDealRecord[],
): string {
  const lines: string[] = [];

  lines.push(['Section', 'Metric', 'Value'].map(escapeCsvCell).join(','));
  const summaryRows: Array<[string, string | number]> = [
    ['Script', report.scriptTitle],
    ['Symbol', report.symbol],
    ['Timeframe', report.timeframe],
    ['Modeling Mode', report.modelingMode],
    ['OHLC Ambiguity Policy', report.ohlcPolicy],
    ['Initial Deposit', report.initialDeposit],
    ['Deposit Currency', report.depositCurrency],
    ['Total Net Profit', report.totalNetProfit],
    ['Gross Profit', report.grossProfit],
    ['Gross Loss', report.grossLoss],
    ['Balance Drawdown Absolute', report.balanceDrawdownAbs],
    ['Balance Drawdown Maximal', report.balanceDrawdownMax],
    ['Balance Drawdown Relative %', report.balanceDrawdownRelPct],
    ['Equity Drawdown Absolute', report.equityDrawdownAbs],
    ['Equity Drawdown Maximal', report.equityDrawdownMax],
    ['Equity Drawdown Relative %', report.equityDrawdownRelPct],
    ['Profit Factor', report.profitFactor],
    ['Expected Payoff', report.expectedPayoff],
    ['Recovery Factor', report.recoveryFactor],
    ['Sharpe Ratio', report.sharpeRatio],
    ['Sortino Ratio', report.sortinoRatio ?? 0],
    ['AHPR', report.ahpr],
    ['GHPR', report.ghpr],
    ['LR Correlation', report.lrCorrelation],
    ['LR Standard Error', report.lrStandardError],
    ['Z-Score', report.zScore],
    ['Total Trades', report.totalTrades],
    ['Total Deals', report.totalDeals],
    ['Total Orders', report.totalOrders],
    ['Stops Level (pts)', report.stopsLevelPoints],
    ['Freeze Level (pts)', report.freezeLevelPoints],
    ['Freeze Level Live Parity Warning', report.freezeLevelLiveParityWarning ? 'Yes' : 'No'],
  ];

  for (const [metric, val] of summaryRows) {
    lines.push(['Summary', metric, val].map(escapeCsvCell).join(','));
  }

  lines.push('');
  lines.push(
    [
      'Ticket',
      'Order',
      'Position',
      'Time (UTC)',
      'Symbol',
      'Type',
      'Direction',
      'Volume',
      'Price',
      'S/L',
      'T/P',
      'Commission',
      'Swap',
      'Fee',
      'Profit',
      'Balance',
      'Comment',
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  for (const deal of deals) {
    lines.push(
      [
        deal.ticket,
        deal.orderTicket,
        deal.positionId,
        formatTesterDateTime(deal.timeMs),
        deal.symbol,
        deal.type,
        deal.direction,
        deal.volume,
        deal.price,
        deal.sl,
        deal.tp,
        deal.commission,
        deal.swap,
        deal.fee,
        deal.profit,
        deal.balance,
        deal.comment,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return lines.join('\n') + '\n';
}

export interface TesterJsonExportPayload {
  readonly exportedAtUtc: string;
  readonly config: TesterConfig;
  readonly inputs: Record<string, TesterInputEntry>;
  readonly report: TesterReport;
  readonly equityCurve: readonly TesterEquityPoint[];
  readonly deals: readonly TesterDealRecord[];
  readonly orders: readonly TesterOrderRecord[];
}

export function exportReportToJson(payload: Omit<TesterJsonExportPayload, 'exportedAtUtc'>): string {
  const envelope: TesterJsonExportPayload = {
    exportedAtUtc: new Date().toISOString(),
    ...payload,
  };
  return JSON.stringify(envelope, null, 2);
}

function buildInlineReportSvg(equityCurve: readonly TesterEquityPoint[]): string {
  if (equityCurve.length === 0) {
    return '<div class="empty">No equity curve points recorded.</div>';
  }
  const width = 760;
  const height = 200;
  const padX = 16;
  const padY = 16;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const pt of equityCurve) {
    if (Number.isFinite(pt.balance)) {
      minVal = Math.min(minVal, pt.balance);
      maxVal = Math.max(maxVal, pt.balance);
    }
    if (Number.isFinite(pt.equity)) {
      minVal = Math.min(minVal, pt.equity);
      maxVal = Math.max(maxVal, pt.equity);
    }
  }
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return '<div class="empty">Invalid equity curve values.</div>';
  }
  const span = Math.max(1e-6, maxVal - minVal);
  const toX = (idx: number) =>
    equityCurve.length <= 1 ? padX : padX + (idx / (equityCurve.length - 1)) * plotW;
  const toY = (val: number) => padY + plotH - ((val - minVal) / span) * plotH;

  const balancePts = equityCurve
    .map((pt, idx) => `${toX(idx).toFixed(1)},${toY(pt.balance).toFixed(1)}`)
    .join(' ');
  const equityPts = equityCurve
    .map((pt, idx) => `${toX(idx).toFixed(1)},${toY(pt.equity).toFixed(1)}`)
    .join(' ');

  return [
    `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Balance and Equity Curve">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="whitesmoke" stroke="gainsboro" />`,
    `<polyline fill="none" stroke="steelblue" stroke-width="2" points="${balancePts}" />`,
    `<polyline fill="none" stroke="seagreen" stroke-width="1.5" stroke-dasharray="4 2" points="${equityPts}" />`,
    '</svg>',
  ].join('');
}

export function exportReportToHtml(
  report: TesterReport,
  equityCurve: readonly TesterEquityPoint[],
  deals: readonly TesterDealRecord[],
): string {
  const digits = resolveAccountCurrencyDigits({ currency: report.depositCurrency });
  const fmtMoney = (n: number) => `${formatAccountAmount(n, digits)} ${escapeHtml(report.depositCurrency)}`;
  const svg = buildInlineReportSvg(equityCurve);

  const metricPairs: Array<[string, string]> = [
    ['History Quality', `${report.historyQualityPct.toFixed(1)}%`],
    ['Bars / Ticks', `${report.barsCount} / ${report.ticksCount}`],
    ['Initial Deposit', fmtMoney(report.initialDeposit)],
    ['Total Net Profit', fmtMoney(report.totalNetProfit)],
    ['Gross Profit', fmtMoney(report.grossProfit)],
    ['Gross Loss', fmtMoney(report.grossLoss)],
    ['Balance DD Absolute', fmtMoney(report.balanceDrawdownAbs)],
    ['Balance DD Maximal', `${fmtMoney(report.balanceDrawdownMax)} (${report.balanceDrawdownMaxPct.toFixed(2)}%)`],
    ['Balance DD Relative', `${report.balanceDrawdownRelPct.toFixed(2)}% (${fmtMoney(report.balanceDrawdownRelAbs)})`],
    ['Equity DD Absolute', fmtMoney(report.equityDrawdownAbs)],
    ['Equity DD Maximal', `${fmtMoney(report.equityDrawdownMax)} (${report.equityDrawdownMaxPct.toFixed(2)}%)`],
    ['Equity DD Relative', `${report.equityDrawdownRelPct.toFixed(2)}% (${fmtMoney(report.equityDrawdownRelAbs)})`],
    ['Profit Factor', report.profitFactor.toFixed(2)],
    ['Expected Payoff', fmtMoney(report.expectedPayoff)],
    ['Recovery Factor', report.recoveryFactor.toFixed(2)],
    ['Sharpe Ratio', report.sharpeRatio.toFixed(2)],
    ['Sortino Ratio', (report.sortinoRatio ?? 0).toFixed(2)],
    ['AHPR / GHPR', `${report.ahpr.toFixed(4)} / ${report.ghpr.toFixed(4)}`],
    ['LR Correlation / StdErr', `${report.lrCorrelation.toFixed(3)} / ${report.lrStandardError.toFixed(2)}`],
    ['Z-Score (Confidence)', `${report.zScore.toFixed(2)} (${report.zScoreConfidencePct.toFixed(1)}%)`],
    ['Min Margin Level', `${report.marginLevelMinPct.toFixed(2)}%`],
    ['Total Trades / Deals', `${report.totalTrades} / ${report.totalDeals}`],
    ['Long Trades (Won)', `${report.longTradesTotal} (${report.longTradesWon})`],
    ['Short Trades (Won)', `${report.shortTradesTotal} (${report.shortTradesWon})`],
    ['Largest Profit / Loss', `${fmtMoney(report.largestProfitTrade)} / ${fmtMoney(report.largestLossTrade)}`],
    ['Average Profit / Loss', `${fmtMoney(report.averageProfitTrade)} / ${fmtMoney(report.averageLossTrade)}`],
    ['Max Consecutive Wins', `${report.maxConsecutiveWinsCount} (${fmtMoney(report.maxConsecutiveWinsAmount)})`],
    ['Max Consecutive Losses', `${report.maxConsecutiveLossesCount} (${fmtMoney(report.maxConsecutiveLossesAmount)})`],
    ['Commission / Swap / Fee', `${fmtMoney(report.totalCommission)} / ${fmtMoney(report.totalSwap)} / ${fmtMoney(report.totalFee)}`],
  ];

  const metricsHtml = metricPairs
    .map(
      ([label, val]) =>
        `<div class="metric"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(val)}</span></div>`,
    )
    .join('');

  const dealsHtml = deals
    .slice(0, 5000)
    .map(
      (d) => `<tr>
<td>${escapeHtml(d.ticket)}</td>
<td>${escapeHtml(formatTesterDateTime(d.timeMs))}</td>
<td>${escapeHtml(d.symbol)}</td>
<td>${escapeHtml(d.type)}</td>
<td>${escapeHtml(d.direction)}</td>
<td>${escapeHtml(d.volume)}</td>
<td>${escapeHtml(d.price)}</td>
<td>${escapeHtml(formatAccountAmount(d.commission, digits))}</td>
<td>${escapeHtml(formatAccountAmount(d.swap, digits))}</td>
<td>${escapeHtml(formatAccountAmount(d.profit, digits))}</td>
<td>${escapeHtml(formatAccountAmount(d.balance, digits))}</td>
<td>${escapeHtml(d.comment)}</td>
</tr>`,
    )
    .join('');

  const freezeBanner = report.freezeLevelLiveParityWarning
    ? `<div class="parity-badge">Live Parity Notice: ${escapeHtml(
        report.freezeLevelWarningText ||
          `freeze_level (${report.freezeLevelPoints} pts) is enforced in simulation; verify live gateway broker rules before deploying.`,
      )}</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>RTX5 Strategy Tester Report — ${escapeHtml(report.scriptTitle)}</title>
<style>
body{font-family:'Segoe UI',sans-serif;font-size:12px;color:CanvasText;background:Canvas;margin:20px}
h1,h2{margin:0 0 10px 0;font-weight:600}
.meta{color:GrayText;margin-bottom:14px}
.parity-badge{border:1px solid goldenrod;background:lightyellow;color:black;padding:8px 10px;margin-bottom:14px}
.metrics{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:6px 16px;margin-bottom:18px}
.metric{display:flex;justify-content:space-between;border-bottom:1px solid gainsboro;padding:4px 0}
.label{color:GrayText}
.value{font-weight:600;font-variant-numeric:tabular-nums}
.chart{margin-bottom:18px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{border:1px solid gainsboro;padding:4px 6px;text-align:center;white-space:nowrap}
th{background:whitesmoke;font-weight:600}
</style>
</head>
<body>
<h1>${escapeHtml(report.scriptTitle)} — Strategy Tester Report</h1>
<div class="meta">${escapeHtml(report.symbol)} · ${escapeHtml(report.timeframe)} · ${escapeHtml(report.modelingMode)} · ${escapeHtml(report.dateFrom)} to ${escapeHtml(report.dateTo)}</div>
${freezeBanner}
<div class="metrics">${metricsHtml}</div>
<h2>Balance &amp; Equity Curve</h2>
<div class="chart">${svg}</div>
<h2>Deals (${deals.length})</h2>
<table>
<thead><tr><th>Ticket</th><th>Time (UTC)</th><th>Symbol</th><th>Type</th><th>Direction</th><th>Volume</th><th>Price</th><th>Commission</th><th>Swap</th><th>Profit</th><th>Balance</th><th>Comment</th></tr></thead>
<tbody>${dealsHtml}</tbody>
</table>
</body>
</html>`;
}
