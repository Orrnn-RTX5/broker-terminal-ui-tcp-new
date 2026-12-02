import { useEffect, useState } from 'react';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import { formatBrokerServerTime, getBrokerServerNowMs } from '../../services/brokerServerClock';

const readClock = () => {
  const serverNowMs = getBrokerServerNowMs();
  const nowMs = serverNowMs ?? Date.now();
  return { nowMs, synced: serverNowMs !== null, ...formatBrokerServerTime(nowMs) };
};

// Kept separate so the title's ticking clock never re-renders the quote table.
export function MarketWatchServerClock({ variant = 'footer' }: { variant?: 'footer' | 'header' }) {
  const tr = useUiTranslation();
  const [clock, setClock] = useState(readClock);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(readClock()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (variant === 'header') {
    const headerTitle = `${tr('Market Watch')}: ${clock.time} (${clock.zoneLabel})`;
    return (
      <span
        className="rtx-market-watch__title-clock"
        data-server-clock-synced={clock.synced}
        title={headerTitle}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          flex: '1 1 auto',
          minWidth: 0,
          maxWidth: '100%',
          overflow: 'hidden',
          whiteSpace: 'nowrap',
        }}
      >
        <span
          className="rtx-market-watch__title-label"
          style={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {tr('Market Watch')}:{' '}
        </span>
        <time
          dateTime={new Date(clock.nowMs).toISOString()}
          title={`${tr('Server')} (${clock.zoneLabel})`}
          className="rtx-market-watch__title-time tabular-nums"
          style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
        >
          {clock.time}
        </time>
      </span>
    );
  }
  return (
    <div
      className="rtx-market-watch__server-clock flex h-6 shrink-0 items-center justify-start gap-1.5 border-t px-2 border-[#2a3342] text-[12px] leading-none text-zinc-300 select-none [.rtx-advanced-view_&]:border-zinc-400 [.rtx-advanced-view_&]:text-black"
      data-server-clock-synced={clock.synced}
    >
      <span className="text-zinc-500 [.rtx-advanced-view_&]:text-zinc-600">{tr('Server')}</span>
      <time dateTime={new Date(clock.nowMs).toISOString()} title={`${tr('Server')} (${clock.zoneLabel})`} className="font-mono tabular-nums">
        {clock.time} {clock.zoneLabel}
      </time>
    </div>
  );
}
