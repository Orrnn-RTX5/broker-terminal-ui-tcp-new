import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type WheelEvent as ReactWheelEvent } from 'react';
import { createPortal } from 'react-dom';
import api from '../../../services/api';
import { useAppStore, useTick, type Order } from '../../../store/useAppStore';
import { useConfirmStore } from '../../../store/useConfirmStore';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { resolveSymbolPriceDigits } from '../../../components/market-watch/marketWatchPanelModel';
import { formatPrice, resolveSpecDigits, stripFloatPrecisionNoise } from '../../../utils/symbolUtils';
import {
  COPYABLE_CELL_CLASS,
  handleCopyableCellContextMenu,
  isCopyableCellValue,
  stopCopyableCellDoubleClick,
} from '../ticketSelection';

export type PendingOrderView = {
  ticket: number;
  symbol: string;
  orderType: string;
  side: 'BUY' | 'SELL';
  volume: number;
  price: number;
  limitPrice?: number | null;
  sl: number;
  tp: number;
  digits?: number;
  expiry: number | null;
  timeInForce?: 'GTC' | 'DAY' | 'GTD';
  comment?: string;
  stateVersion?: number;
  timeSetup: number | null;
  status: string;
};

const toFiniteNumber = (value: unknown): number | null => {
  const n = typeof value === 'string' ? Number(value) : (value as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

const formatPendingOrderType = (orderType: string): string => (
  orderType.trim().replace(/_+/g, ' ').toUpperCase()
);

const formatExpiryTimestamp = (rawSeconds: number): string => {
  const millis = rawSeconds > 1_000_000_000_000 ? rawSeconds : rawSeconds * 1000;
  const d = new Date(millis);
  if (Number.isNaN(d.getTime())) return '—';
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

// Map one backend pending row (GET /api/v2/orders/pending/{login} shape:
// ticket, symbol, type, volume, price, price_sl/price_tp/sl_decimal,
// time_expiry, time_setup, status) to the row view. Side is derived from the
// order-type prefix (buy_*/sell_*); the list endpoint carries no side field.
// eslint-disable-next-line react-refresh/only-export-components -- shared mapper imported by PendingOrdersPanel.test.tsx
export const toPendingOrderView = (row: Record<string, unknown>): PendingOrderView | null => {
  const ticket = toFiniteNumber(row.ticket ?? row.id);
  const symbol = String(row.symbol ?? '').trim();
  const orderType = String(row.type ?? '').trim();
  if (!ticket || ticket <= 0 || !symbol || !orderType) return null;
  const lowerType = orderType.toLowerCase();
  const side: 'BUY' | 'SELL' = lowerType.startsWith('sell') ? 'SELL' : 'BUY';
  const volume = toFiniteNumber(row.volume ?? row.quantity) ?? 0;
  const price = stripFloatPrecisionNoise(toFiniteNumber(row.price ?? row.price_trigger ?? row.price_decimal) ?? 0);
  const rawLimitPrice = toFiniteNumber(row.price_limit ?? row.limitPrice);
  const limitPrice = rawLimitPrice !== null ? stripFloatPrecisionNoise(rawLimitPrice) : null;
  const sl = stripFloatPrecisionNoise(toFiniteNumber(row.price_sl ?? row.sl ?? row.sl_decimal) ?? 0);
  const tp = stripFloatPrecisionNoise(toFiniteNumber(row.price_tp ?? row.tp ?? row.tp_decimal) ?? 0);
  const digits = resolveSpecDigits(row.digits) ?? undefined;
  const expiry = toFiniteNumber(row.time_expiry ?? row.expiry ?? row.expiration);
  const rawTif = String(row.time_in_force ?? '').trim().toUpperCase();
  const timeInForce: 'GTC' | 'DAY' | 'GTD' = rawTif === 'DAY' ? 'DAY' : rawTif === 'GTD' || (expiry && expiry > 0) ? 'GTD' : 'GTC';
  const comment = typeof row.comment === 'string' ? row.comment : '';
  const stateVersion = toFiniteNumber(row.state_version) ?? undefined;
  const timeSetup = toFiniteNumber(row.time_setup ?? row.time_create);
  return {
    ticket: Math.trunc(ticket),
    symbol,
    orderType,
    side,
    volume,
    price,
    limitPrice,
    sl,
    tp,
    ...(digits !== undefined ? { digits } : {}),
    expiry,
    timeInForce,
    comment,
    stateVersion,
    timeSetup,
    status: String(row.status ?? 'pending'),
  };
};

const currentLoginId = (): number | null => {
  const login = Number.parseInt(String(useAppStore.getState().accountId ?? ''), 10);
  return Number.isFinite(login) && login > 0 ? login : null;
};

const refreshPendingOrders = async (loginId: number): Promise<void> => {
  const latest = await api.orders.getPendingOrders(loginId);
  useAppStore.getState().setOrders(latest as unknown as Order[]);
};

type PendingOrdersPanelProps = {
  onModifyOrder: (order: PendingOrderView) => void;
  onCancelOrder: (ticket: number) => Promise<void> | void;
  // Bulk handler with ONE confirm owned by the handler (SUI-T5). When wired,
  // bulk cancel delegates to it (no panel-local confirm, no per-ticket loop);
  // otherwise the panel falls back to the per-ticket no-confirm core with one
  // confirm — never through the confirming single path.
  onCancelBulkOrders?: (tickets: number[]) => Promise<void> | void;
  onCancelOrderWithoutConfirm?: (ticket: number) => Promise<void> | void;
  headerActionsHost?: HTMLElement | null;
  onEmptyContextMenu?: (event: React.MouseEvent<HTMLElement>) => void;
  readOnly?: boolean;
};

type PendingOrderRowProps = {
  order: PendingOrderView;
  index: number;
  isSelected: boolean;
  busy: boolean;
  readOnly?: boolean;
  onSelect: (ticket: number) => void;
  onModifyOrder: (order: PendingOrderView) => void;
  onCancelOrder: (ticket: number) => void;
  tr: ReturnType<typeof useUiTranslation>;
};

const PendingOrderRow = memo(function PendingOrderRow({
  order,
  index,
  isSelected,
  busy,
  readOnly = false,
  onSelect,
  onModifyOrder,
  onCancelOrder,
  tr,
}: PendingOrderRowProps) {
  const orderTick = useTick(order.symbol);
  // Spec digits only (order row, registered catalog, live tick, store catalog); unknown renders raw downstream.
  const digits = resolveSymbolPriceDigits(order.symbol, order.digits, orderTick?.digits);
  const rawCurrentMarket = order.side === 'BUY'
    ? (toFiniteNumber(orderTick?.ask) ?? toFiniteNumber(orderTick?.bid))
    : (toFiniteNumber(orderTick?.bid) ?? toFiniteNumber(orderTick?.ask));
  const currentPriceLabel = rawCurrentMarket !== null && rawCurrentMarket > 0
    ? formatPrice(rawCurrentMarket, digits)
    : '—';

  const expiryLabel = order.expiry && order.expiry > 0 ? formatExpiryTimestamp(order.expiry) : '—';
  const isSelectableExpiry = isCopyableCellValue(expiryLabel);
  const isSelectableSymbol = isCopyableCellValue(order.symbol);

  return (
    <tr
      aria-selected={isSelected}
      onClick={() => onSelect(order.ticket)}
      onDoubleClick={() => {
        if (busy || readOnly) return;
        onSelect(order.ticket);
        onModifyOrder(order);
      }}
      className="rtx-pending-order-row border-b border-zinc-800 hover:bg-zinc-800/40 cursor-pointer"
      data-ticket={order.ticket}
      data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
    >
      <td
        className={`rtx-pending-cell--ticket ${COPYABLE_CELL_CLASS} py-1 pl-4 pr-2 text-left text-zinc-300 whitespace-nowrap`}
        onDoubleClick={stopCopyableCellDoubleClick}
        onContextMenu={handleCopyableCellContextMenu}
      >
        {order.ticket}
      </td>
      <td
        className={`rtx-pending-cell--symbol${isSelectableSymbol ? ` ${COPYABLE_CELL_CLASS}` : ''} px-2 py-1 text-center text-zinc-300 whitespace-nowrap`}
        onDoubleClick={isSelectableSymbol ? stopCopyableCellDoubleClick : undefined}
        onContextMenu={isSelectableSymbol ? handleCopyableCellContextMenu : undefined}
      >
        {order.symbol}
      </td>
      <td className="rtx-pending-cell--type px-2 py-1 text-center text-zinc-400 whitespace-nowrap">{formatPendingOrderType(order.orderType)}</td>
      <td className={`rtx-pending-cell--side px-2 py-1 text-center font-semibold whitespace-nowrap ${order.side === 'BUY' ? 'text-emerald-400' : 'text-red-400'}`}>
        <span className={`rtx-pending-side-badge ${order.side === 'BUY' ? 'rtx-pending-side-badge--buy' : 'rtx-pending-side-badge--sell'}`}>
          {order.side}
        </span>
      </td>
      <td className="rtx-pending-cell--volume px-2 py-1 text-center text-zinc-300 whitespace-nowrap">{order.volume}</td>
      <td className="rtx-pending-cell--price px-2 py-1 text-center text-zinc-300 whitespace-nowrap">{formatPrice(order.price, digits)}</td>
      <td className={`rtx-pending-cell--current-price px-2 py-1 text-center whitespace-nowrap ${currentPriceLabel === '—' ? 'text-zinc-500' : 'text-zinc-300'}`}>{currentPriceLabel}</td>
      <td className={`px-2 py-1 text-center whitespace-nowrap ${order.sl > 0 ? 'text-red-400' : 'rtx-pending-cell--empty text-zinc-400'}`}>{order.sl > 0 ? formatPrice(order.sl, digits) : '—'}</td>
      <td className={`px-2 py-1 text-center whitespace-nowrap ${order.tp > 0 ? 'text-emerald-400' : 'rtx-pending-cell--empty text-zinc-400'}`}>{order.tp > 0 ? formatPrice(order.tp, digits) : '—'}</td>
      <td
        className={`px-2 py-1 text-center whitespace-nowrap ${isSelectableExpiry ? `${COPYABLE_CELL_CLASS} text-zinc-400` : 'rtx-pending-cell--empty text-zinc-400'}`}
        onDoubleClick={isSelectableExpiry ? stopCopyableCellDoubleClick : undefined}
        onContextMenu={isSelectableExpiry ? handleCopyableCellContextMenu : undefined}
      >
        {expiryLabel}
      </td>
      <td
        className="px-2 py-1 text-center whitespace-nowrap"
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          disabled={busy || readOnly}
          data-ticket={order.ticket}
          onClick={(event) => {
            event.stopPropagation();
            if (readOnly) return;
            onModifyOrder(order);
          }}
          className="rtx-pending-row-btn rtx-pending-row-btn--modify inline-flex h-[21px] items-center justify-center rounded-[3px] border border-zinc-600/60 bg-zinc-800/80 px-2 text-[11px] font-medium leading-none text-zinc-200 transition-colors hover:border-[#4597ff] hover:bg-[#4597ff] hover:text-white disabled:pointer-events-none disabled:opacity-45"
        >
          {tr('Modify')}
        </button>
      </td>
      <td
        className="px-2 py-1 text-center whitespace-nowrap"
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          disabled={busy || readOnly}
          data-ticket={order.ticket}
          onClick={(event) => {
            event.stopPropagation();
            if (readOnly) return;
            onCancelOrder(order.ticket);
          }}
          className="rtx-pending-row-btn rtx-pending-row-btn--cancel inline-flex h-[21px] items-center justify-center rounded-[3px] border border-zinc-600/60 bg-zinc-800/80 px-2 text-[11px] font-medium leading-none text-[#ff5858] transition-colors hover:border-[#ff5858] hover:bg-[#ff5858] hover:text-white disabled:pointer-events-none disabled:opacity-45"
        >
          {tr('Cancel')}
        </button>
      </td>
    </tr>
  );
});

export const PendingOrdersPanel = memo(function PendingOrdersPanel({
  onModifyOrder,
  onCancelOrder,
  onCancelBulkOrders,
  onCancelOrderWithoutConfirm,
  headerActionsHost,
  onEmptyContextMenu,
  readOnly = false,
}: PendingOrdersPanelProps) {
  const tr = useUiTranslation();
  const storeOrders = useAppStore((s) => s.orders);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedTicket, setSelectedTicket] = useState<number | null>(null);
  const headerShellRef = useRef<HTMLDivElement | null>(null);
  const headerBarRef = useRef<HTMLDivElement | null>(null);
  const headerTableRef = useRef<HTMLTableElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bodyTableRef = useRef<HTMLTableElement | null>(null);

  const orders = useMemo(() => {
    const views: PendingOrderView[] = [];
    for (const row of storeOrders ?? []) {
      const view = toPendingOrderView(row as unknown as Record<string, unknown>);
      if (view) views.push(view);
    }
    return views.sort((a, b) => a.ticket - b.ticket);
  }, [storeOrders]);

  const syncHorizontalScroll = useCallback(() => {
    const scroller = scrollContainerRef.current;
    const headerBar = headerBarRef.current;
    if (!scroller || !headerBar) return;
    if (headerBar.scrollLeft !== scroller.scrollLeft) {
      headerBar.scrollLeft = scroller.scrollLeft;
    }
  }, []);

  const handleHeaderWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    const scroller = scrollContainerRef.current;
    if (!scroller || event.deltaX === 0) return;
    scroller.scrollLeft += event.deltaX;
    syncHorizontalScroll();
  }, [syncHorizontalScroll]);

  useLayoutEffect(() => {
    const scroller = scrollContainerRef.current;
    const headerShell = headerShellRef.current;
    const headerBar = headerBarRef.current;
    const headerTable = headerTableRef.current;
    const bodyTable = bodyTableRef.current;
    if (!scroller || !headerShell || !headerBar || !headerTable || !bodyTable) return undefined;

    const syncHeaderLayout = () => {
      const scrollbarGutter = Math.max(0, scroller.offsetWidth - scroller.clientWidth);
      const gutterPadding = scrollbarGutter > 0 ? `${scrollbarGutter}px` : '';
      if (headerShell.style.paddingRight !== gutterPadding) {
        headerShell.style.paddingRight = gutterPadding;
      }
      const bodyWidth = bodyTable.getBoundingClientRect().width;
      const nextWidth = bodyWidth > 0 ? `${bodyWidth}px` : '';
      if (headerTable.style.width !== nextWidth) headerTable.style.width = nextWidth;
      if (headerBar.scrollLeft !== scroller.scrollLeft) {
        headerBar.scrollLeft = scroller.scrollLeft;
      }
    };

    syncHeaderLayout();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncHeaderLayout) : null;
    observer?.observe(scroller);
    observer?.observe(bodyTable);
    return () => observer?.disconnect();
  }, [orders.length]);

  // Single-row cancel with the same bulk-style handling: user-visible error
  // plus backend refresh (ds-19 U2 review gap). The outer handler may also
  // refresh, but the panel never relies on which handler is wired.
  const cancelOne = useCallback(async (ticket: number) => {
    if (busy || readOnly) return;
    setBusy(true);
    setError(null);
    try {
      await onCancelOrder(ticket);
      const loginId = currentLoginId();
      if (loginId) await refreshPendingOrders(loginId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel failed');
    } finally {
      setBusy(false);
    }
  }, [busy, readOnly, onCancelOrder]);

  const cancelMany = useCallback(async (mode: 'ALL' | 'BUY' | 'SELL') => {
    const targets = orders.filter((o) => mode === 'ALL' || o.side === mode);
    if (targets.length === 0 || busy || readOnly) return;
    if (onCancelBulkOrders) {
      // Single-confirm bulk path (SUI-T5): the handler owns the ONE confirm,
      // sequential per-ticket keys, refresh and rethrow.
      setBusy(true);
      setError(null);
      try {
        await onCancelBulkOrders(targets.map((o) => o.ticket));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Bulk cancel failed');
      } finally {
        setBusy(false);
      }
      return;
    }
    const confirmed = await useConfirmStore.getState().showConfirm(
      tr('Cancel'),
      mode === 'ALL'
        ? `${tr('Cancel all pending orders?')} (${targets.length})`
        : `${tr('Cancel all pending side orders?')} (${mode}, ${targets.length})`,
    );
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      // Fallback path: never through the confirming single path — use the
      // no-confirm core when wired, else the single handler (degraded: its
      // own confirm fires per ticket).
      const cancelOne = onCancelOrderWithoutConfirm ?? onCancelOrder;
      for (const order of targets) {
        await cancelOne(order.ticket);
      }
      const loginId = currentLoginId();
      if (loginId) await refreshPendingOrders(loginId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk cancel failed');
    } finally {
      setBusy(false);
    }
  }, [orders, busy, readOnly, onCancelOrder, onCancelBulkOrders, onCancelOrderWithoutConfirm, tr]);

  if (orders.length === 0) {
    return (
      <div
        className="flex flex-1 min-h-0 items-center justify-center text-xs text-zinc-500 text-center py-4"
        onContextMenu={onEmptyContextMenu}
      >
        {error ? <span className="text-red-400">{error}</span> : tr('No pending orders')}
      </div>
    );
  }

  let buyCount = 0;
  let sellCount = 0;
  for (const order of orders) {
    if (order.side === 'BUY') buyCount += 1;
    else if (order.side === 'SELL') sellCount += 1;
  }

  const bulkActionButtons = (
    <div className="rtx-pending-bulk-actions inline-flex items-center gap-1.5">
      <button
        type="button"
        disabled={busy || readOnly || buyCount === 0}
        onClick={() => void cancelMany('BUY')}
        className="rtx-pending-bulk-btn rtx-pending-bulk-btn--buy inline-flex h-[21px] items-center justify-center rounded-[3px] border border-zinc-700/80 bg-zinc-800/75 px-2.5 text-[11px] font-medium leading-none text-zinc-200 transition-colors hover:border-[#4597ff] hover:bg-[#4597ff] hover:text-white disabled:pointer-events-none disabled:opacity-40"
      >
        {tr('Cancel Buys')}
      </button>
      <button
        type="button"
        disabled={busy || readOnly || sellCount === 0}
        onClick={() => void cancelMany('SELL')}
        className="rtx-pending-bulk-btn rtx-pending-bulk-btn--sell inline-flex h-[21px] items-center justify-center rounded-[3px] border border-zinc-700/80 bg-zinc-800/75 px-2.5 text-[11px] font-medium leading-none text-zinc-200 transition-colors hover:border-[#ff5858] hover:bg-[#ff5858] hover:text-white disabled:pointer-events-none disabled:opacity-40"
      >
        {tr('Cancel Sells')}
      </button>
      <span className="rtx-pending-bulk-sep h-3.5 w-px shrink-0 bg-zinc-700/80" aria-hidden="true" />
      <button
        type="button"
        disabled={busy || readOnly}
        onClick={() => void cancelMany('ALL')}
        className="rtx-pending-bulk-btn rtx-pending-bulk-btn--all inline-flex h-[21px] items-center justify-center rounded-[3px] border border-zinc-700/80 bg-zinc-800/75 px-2.5 text-[11px] font-medium leading-none text-[#ff5858] transition-colors hover:border-[#ff5858] hover:bg-[#ff5858] hover:text-white disabled:pointer-events-none disabled:opacity-40"
      >
        {tr('Cancel All')}
      </button>
    </div>
  );

  return (
    <div className="flex flex-col min-h-0 h-full">
      {headerActionsHost ? (
        createPortal(bulkActionButtons, headerActionsHost)
      ) : (
        <div className="flex items-center justify-end gap-2 px-2 py-1">
          {bulkActionButtons}
        </div>
      )}
      {error && (
        <div className="text-xs text-red-400 bg-red-950/40 border border-red-900 rounded p-2 mx-2 mb-1">
          {error}
        </div>
      )}
      <div
        ref={headerShellRef}
        className="rtx-trade-header-shell shrink-0 z-10 overflow-hidden"
        onWheel={handleHeaderWheel}
        onContextMenu={onEmptyContextMenu}
      >
        <div ref={headerBarRef} className="rtx-trade-header-bar w-full overflow-hidden">
          <table
            ref={headerTableRef}
            className="rtx-pending-orders-table rtx-pending-orders-header-table w-full min-w-[760px] table-fixed border-collapse text-xs tabular-nums"
          >
            <colgroup>
              <col className="w-[7.5%]" />
              <col className="w-[8.5%]" />
              <col className="w-[9.5%]" />
              <col className="w-[6%]" />
              <col className="w-[6.5%]" />
              <col className="w-[9%]" />
              <col className="w-[9%]" />
              <col className="w-[8.5%]" />
              <col className="w-[8.5%]" />
              <col className="w-[12%]" />
              <col className="w-[7.5%]" />
              <col className="w-[7.5%]" />
            </colgroup>
            <thead className="rtx-trade-table__head select-none border-b border-zinc-700/80 bg-[#17181c] text-[12px] font-normal leading-[18px] text-[#c9cfdb]">
              <tr className="h-[28px]">
                <th className="py-1 pl-4 pr-2 text-left font-normal whitespace-nowrap">{tr('Ticket')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Symbol')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Type')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Side')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Volume')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Price')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Current Price')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('SL')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('TP')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Expiry')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Modify')}</th>
                <th className="px-2 py-1 text-center font-normal whitespace-nowrap">{tr('Cancel')}</th>
              </tr>
            </thead>
          </table>
        </div>
      </div>
      <div
        ref={scrollContainerRef}
        onScroll={syncHorizontalScroll}
        className="flex-1 overflow-auto overscroll-y-none min-h-0"
        onContextMenu={onEmptyContextMenu}
      >
        <table
          ref={bodyTableRef}
          className="rtx-pending-orders-table w-full min-w-[760px] table-fixed border-collapse text-xs tabular-nums"
        >
          <colgroup>
            <col className="w-[7.5%]" />
            <col className="w-[8.5%]" />
            <col className="w-[9.5%]" />
            <col className="w-[6%]" />
            <col className="w-[6.5%]" />
            <col className="w-[9%]" />
            <col className="w-[9%]" />
            <col className="w-[8.5%]" />
            <col className="w-[8.5%]" />
            <col className="w-[12%]" />
            <col className="w-[7.5%]" />
            <col className="w-[7.5%]" />
          </colgroup>
          <tbody>
            {orders.map((order, index) => (
              <PendingOrderRow
                key={order.ticket}
                order={order}
                index={index}
                isSelected={selectedTicket === order.ticket}
                busy={busy}
                readOnly={readOnly}
                onSelect={setSelectedTicket}
                onModifyOrder={onModifyOrder}
                onCancelOrder={cancelOne}
                tr={tr}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
});
