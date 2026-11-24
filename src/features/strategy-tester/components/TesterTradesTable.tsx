import React, { useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useTesterSessionStore } from '../../../store/useTesterSessionStore';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import { formatTesterDateTime } from '../services/reportExporter';
import type { TesterDealRecord, TesterOrderRecord } from '../types';

export const TESTER_ROW_HEIGHT = 30;
const OVERSCAN = 8;
const FALLBACK_VIEWPORT = 270;

type TradesViewMode = 'deals' | 'orders' | 'both';

type UnifiedRow =
  | { kind: 'deal'; key: string; timeMs: number; deal: TesterDealRecord }
  | { kind: 'order'; key: string; timeMs: number; order: TesterOrderRecord };

export const TesterTradesTable: React.FC = () => {
  const deals = useTesterSessionStore((s) => s.deals);
  const orders = useTesterSessionStore((s) => s.orders);
  const report = useTesterSessionStore((s) => s.report);
  const config = useTesterSessionStore((s) => s.config);

  const [viewMode, setViewMode] = useState<TradesViewMode>('deals');
  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(FALLBACK_VIEWPORT);
  const scrollRef = useRef<HTMLDivElement>(null);

  const currency = report?.depositCurrency ?? config.depositCurrency;
  const digits = resolveAccountCurrencyDigits({ currency });

  const rows = useMemo<UnifiedRow[]>(() => {
    const q = query.trim().toLowerCase();
    const list: UnifiedRow[] = [];

    if (viewMode === 'deals' || viewMode === 'both') {
      for (const deal of deals) {
        if (
          q &&
          !deal.symbol.toLowerCase().includes(q) &&
          !deal.comment.toLowerCase().includes(q) &&
          !String(deal.ticket).includes(q)
        ) {
          continue;
        }
        list.push({
          kind: 'deal',
          key: `deal:${deal.id}:${deal.ticket}`,
          timeMs: deal.timeMs,
          deal,
        });
      }
    }

    if (viewMode === 'orders' || viewMode === 'both') {
      for (const order of orders) {
        if (
          q &&
          !order.symbol.toLowerCase().includes(q) &&
          !order.comment.toLowerCase().includes(q) &&
          !String(order.ticket).includes(q)
        ) {
          continue;
        }
        list.push({
          kind: 'order',
          key: `order:${order.id}:${order.ticket}`,
          timeMs: order.timeMs,
          order,
        });
      }
    }

    if (viewMode === 'both') {
      list.sort((a, b) => a.timeMs - b.timeMs);
    }
    return list;
  }, [deals, orders, query, viewMode]);

  const totals = useMemo(() => {
    let profit = 0;
    let commission = 0;
    let swap = 0;
    let fee = 0;
    for (const d of deals) {
      profit += d.profit;
      commission += d.commission;
      swap += d.swap;
      fee += d.fee;
    }
    return { profit, commission, swap, fee };
  }, [deals]);

  const visibleCount = Math.max(1, Math.ceil(viewportHeight / TESTER_ROW_HEIGHT));
  const startIndex = Math.max(0, Math.floor(scrollTop / TESTER_ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(rows.length, startIndex + visibleCount + OVERSCAN * 2);
  const topSpacerHeight = startIndex * TESTER_ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (rows.length - endIndex) * TESTER_ROW_HEIGHT);
  const visibleRows = rows.slice(startIndex, endIndex);

  const moneyClass = (v: number) =>
    v > 0 ? 'text-profit' : v < 0 ? 'text-loss' : 'text-[var(--text-primary)]';

  return (
    <div className="rtx-history-tab h-full flex flex-col bg-[var(--bg-secondary)] text-[12px] text-[var(--text-primary)] font-sans overflow-hidden">
      {/* Sub-toolbar */}
      <div
        className="rtx-history-toolbar rtx-trade-view-bar shrink-0 flex items-center justify-between gap-2 px-2"
        role="tablist"
        aria-label="Backtest trades view"
      >
        <div className="flex h-full items-center">
          {(
            [
              ['deals', `Deals (${deals.length})`],
              ['orders', `Orders (${orders.length})`],
              ['both', 'Orders & Deals'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={viewMode === id}
              onClick={() => {
                setViewMode(id);
                setScrollTop(0);
                if (scrollRef.current) scrollRef.current.scrollTop = 0;
              }}
              className="rtx-trade-subtab-btn"
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative ml-auto w-48 shrink-0">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-tertiary)]"
            aria-hidden="true"
          />
          <input
            type="text"
            aria-label="Filter backtest deals and orders"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter ticket, symbol…"
            className="h-5 w-full rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-primary)] pl-6 pr-2 text-[11px] text-[var(--text-primary)] outline-none"
          />
        </div>
      </div>

      {/* Table */}
      <div
        ref={scrollRef}
        className="rtx-trade-scroll flex-1 min-h-0 overflow-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          setScrollTop(el.scrollTop);
          if (el.clientHeight > 0 && el.clientHeight !== viewportHeight) {
            setViewportHeight(el.clientHeight);
          }
        }}
      >
        <table
          className="rtx-trade-table rtx-history-table w-full text-center border-collapse tabular-nums"
          aria-rowcount={rows.length + 1}
        >
          <thead className="rtx-trade-table__head sticky top-0 z-10 text-[12px] uppercase select-none">
            <tr className="h-[30px]">
              <th className="px-2">Time (UTC)</th>
              <th className="px-2">Ticket</th>
              <th className="px-2">Symbol</th>
              <th className="px-2">Type</th>
              <th className="px-2">Dir / State</th>
              <th className="px-2">Volume</th>
              <th className="px-2">Price</th>
              <th className="px-2">S/L</th>
              <th className="px-2">T/P</th>
              <th className="px-2">Comm.</th>
              <th className="px-2">Swap</th>
              <th className="px-2">Profit</th>
              <th className="px-2">Balance</th>
              <th className="px-2">Comment</th>
            </tr>
          </thead>
          <tbody className="text-[13px]">
            {rows.length === 0 && (
              <tr>
                <td colSpan={14} className="h-16 text-center text-[12px] text-[var(--text-tertiary)] italic">
                  No backtest {viewMode === 'orders' ? 'orders' : 'deals'} recorded.
                </td>
              </tr>
            )}
            {topSpacerHeight > 0 && (
              <tr aria-hidden="true" className="rtx-history-spacer-row" style={{ height: topSpacerHeight }}>
                <td colSpan={14} style={{ height: topSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            )}
            {visibleRows.map((row, idx) => {
              const absIndex = startIndex + idx;
              const isSelected = row.key === selectedKey;
              if (row.kind === 'deal') {
                const d = row.deal;
                return (
                  <tr
                    key={row.key}
                    aria-selected={isSelected}
                    data-row-parity={absIndex % 2 === 0 ? 'odd' : 'even'}
                    onClick={() => setSelectedKey(row.key)}
                    className={`rtx-trade-row rtx-history-row h-[30px] cursor-default ${isSelected ? 'rtx-trade-row--selected' : ''}`}
                  >
                    <td className="px-2 whitespace-nowrap font-mono text-[12px]">{formatTesterDateTime(d.timeMs)}</td>
                    <td className="px-2 whitespace-nowrap font-mono">{d.ticket}</td>
                    <td className="px-2 whitespace-nowrap">{d.symbol}</td>
                    <td className="px-2 whitespace-nowrap">{d.type}</td>
                    <td className="px-2 whitespace-nowrap">{d.direction}</td>
                    <td className="px-2 whitespace-nowrap font-mono">{d.volume.toFixed(2)}</td>
                    <td className="px-2 whitespace-nowrap font-mono">{d.price}</td>
                    <td className="px-2 whitespace-nowrap font-mono">{d.sl || '0.00'}</td>
                    <td className="px-2 whitespace-nowrap font-mono">{d.tp || '0.00'}</td>
                    <td className={`px-2 whitespace-nowrap font-mono ${moneyClass(d.commission)}`}>
                      {formatAccountAmount(d.commission, digits)}
                    </td>
                    <td className={`px-2 whitespace-nowrap font-mono ${moneyClass(d.swap)}`}>
                      {formatAccountAmount(d.swap, digits)}
                    </td>
                    <td className={`px-2 whitespace-nowrap font-mono ${moneyClass(d.profit)}`}>
                      {formatAccountAmount(d.profit, digits)}
                    </td>
                    <td className="px-2 whitespace-nowrap font-mono">
                      {formatAccountAmount(d.balance, digits)}
                    </td>
                    <td className="px-2 whitespace-nowrap text-left">{d.comment || '-'}</td>
                  </tr>
                );
              }
              const o = row.order;
              return (
                <tr
                  key={row.key}
                  aria-selected={isSelected}
                  data-row-parity={absIndex % 2 === 0 ? 'odd' : 'even'}
                  onClick={() => setSelectedKey(row.key)}
                  className={`rtx-trade-row rtx-history-row h-[30px] cursor-default ${isSelected ? 'rtx-trade-row--selected' : ''}`}
                >
                  <td className="px-2 whitespace-nowrap font-mono text-[12px]">{formatTesterDateTime(o.timeMs)}</td>
                  <td className="px-2 whitespace-nowrap font-mono">{o.ticket}</td>
                  <td className="px-2 whitespace-nowrap">{o.symbol}</td>
                  <td className="px-2 whitespace-nowrap">{o.type}</td>
                  <td className="px-2 whitespace-nowrap">{o.state}</td>
                  <td className="px-2 whitespace-nowrap font-mono">
                    {o.filledVolume.toFixed(2)} / {o.volume.toFixed(2)}
                  </td>
                  <td className="px-2 whitespace-nowrap font-mono">{o.price}</td>
                  <td className="px-2 whitespace-nowrap font-mono">{o.sl || '0.00'}</td>
                  <td className="px-2 whitespace-nowrap font-mono">{o.tp || '0.00'}</td>
                  <td className="px-2 whitespace-nowrap">—</td>
                  <td className="px-2 whitespace-nowrap">—</td>
                  <td className="px-2 whitespace-nowrap">—</td>
                  <td className="px-2 whitespace-nowrap">—</td>
                  <td className="px-2 whitespace-nowrap text-left">{o.comment || '-'}</td>
                </tr>
              );
            })}
            {bottomSpacerHeight > 0 && (
              <tr aria-hidden="true" className="rtx-history-spacer-row" style={{ height: bottomSpacerHeight }}>
                <td colSpan={14} style={{ height: bottomSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Summary Footer */}
      <div className="rtx-trade-footer shrink-0 border-t border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-1 flex flex-wrap items-center gap-4 text-[12px] font-mono tabular-nums">
        <span>Deals: {deals.length}</span>
        <span>Orders: {orders.length}</span>
        <span>
          Commission:{' '}
          <strong className={moneyClass(totals.commission)}>
            {formatAccountAmount(totals.commission, digits)} {currency}
          </strong>
        </span>
        <span>
          Swap:{' '}
          <strong className={moneyClass(totals.swap)}>
            {formatAccountAmount(totals.swap, digits)} {currency}
          </strong>
        </span>
        <span>
          Fee:{' '}
          <strong className={moneyClass(totals.fee)}>
            {formatAccountAmount(totals.fee, digits)} {currency}
          </strong>
        </span>
        <span className="ml-auto">
          Net Profit:{' '}
          <strong className={moneyClass(totals.profit)}>
            {formatAccountAmount(totals.profit, digits)} {currency}
          </strong>
        </span>
      </div>
    </div>
  );
};
