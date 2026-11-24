import React, { useMemo, useRef, useState } from 'react';
import { Copy, Search, Trash2 } from 'lucide-react';
import { useTesterSessionStore } from '../../../store/useTesterSessionStore';
import { copyTextToClipboard } from '../../../utils/tradeShareLink';
import { formatTesterDateTime } from '../services/reportExporter';
import type { TesterJournalEntry } from '../types';

const JOURNAL_ROW_HEIGHT = 30;
const OVERSCAN = 8;
const FALLBACK_VIEWPORT = 270;

type JournalLevelFilter = 'all' | TesterJournalEntry['level'];

export const TesterJournalTab: React.FC = () => {
  const journal = useTesterSessionStore((s) => s.journal);
  const clearJournal = useTesterSessionStore((s) => s.clearJournal);

  const [levelFilter, setLevelFilter] = useState<JournalLevelFilter>('all');
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(FALLBACK_VIEWPORT);
  const scrollRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return journal.filter((entry) => {
      if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
      if (!q) return true;
      return (
        entry.message.toLowerCase().includes(q) ||
        entry.source.toLowerCase().includes(q)
      );
    });
  }, [journal, levelFilter, query]);

  const visibleCount = Math.max(1, Math.ceil(viewportHeight / JOURNAL_ROW_HEIGHT));
  const startIndex = Math.max(0, Math.floor(scrollTop / JOURNAL_ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(filtered.length, startIndex + visibleCount + OVERSCAN * 2);
  const topSpacerHeight = startIndex * JOURNAL_ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (filtered.length - endIndex) * JOURNAL_ROW_HEIGHT);
  const visibleRows = filtered.slice(startIndex, endIndex);

  const handleCopy = async () => {
    if (filtered.length === 0) return;
    const text = filtered
      .map(
        (e) =>
          `${formatTesterDateTime(e.timeMs)}\t${e.level.toUpperCase()}\t${e.source}\t${e.message}`,
      )
      .join('\n');
    const ok = await copyTextToClipboard(text);
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 1800);
  };

  const levelToneClass = (level: TesterJournalEntry['level']) => {
    switch (level) {
      case 'error':
        return 'text-loss';
      case 'warn':
        return 'text-[var(--color-warning)]';
      case 'trade':
        return 'text-profit';
      default:
        return 'text-[var(--text-secondary)]';
    }
  };

  return (
    <div className="rtx-journal-tab h-full flex flex-col bg-[var(--bg-secondary)] text-[12px] text-[var(--text-primary)] font-sans overflow-hidden">
      {/* Toolbar */}
      <div className="rtx-journal-toolbar rtx-trade-view-bar shrink-0 flex flex-wrap items-center gap-2 px-2">
        <select
          aria-label="Tester journal level"
          value={levelFilter}
          onChange={(e) => setLevelFilter(e.target.value as JournalLevelFilter)}
          className="h-6 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-primary)] px-2 text-[11px] text-[var(--text-primary)] outline-none"
        >
          <option value="all">All Levels</option>
          <option value="info">Info</option>
          <option value="trade">Trade</option>
          <option value="warn">Warnings</option>
          <option value="error">Errors</option>
        </select>

        <div className="relative flex-1 min-w-[160px] max-w-[280px]">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-tertiary)]"
            aria-hidden="true"
          />
          <input
            type="text"
            aria-label="Filter tester journal"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter tester logs…"
            className="h-6 w-full rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-primary)] pl-6 pr-2 text-[11px] text-[var(--text-primary)] outline-none"
          />
        </div>

        <button
          type="button"
          disabled={filtered.length === 0}
          onClick={() => void handleCopy()}
          className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] hover:border-[var(--border-tertiary)] disabled:opacity-40"
        >
          <Copy className="h-3 w-3" aria-hidden="true" />
          {copied ? 'Copied' : 'Copy'}
        </button>

        <button
          type="button"
          disabled={journal.length === 0}
          onClick={clearJournal}
          className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] hover:border-[var(--border-tertiary)] disabled:opacity-40"
        >
          <Trash2 className="h-3 w-3" aria-hidden="true" />
          Clear
        </button>

        <span className="ml-auto text-[11px] font-mono text-[var(--text-secondary)]">
          {filtered.length} records
        </span>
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
        <table className="rtx-trade-table rtx-journal-table w-full border-collapse tabular-nums">
          <thead className="rtx-trade-table__head sticky top-0 z-10 text-[12px] uppercase select-none">
            <tr className="h-[30px]">
              <th className="w-44 px-2 text-left">Time (UTC)</th>
              <th className="w-20 px-2 text-center">Level</th>
              <th className="w-28 px-2 text-left">Source</th>
              <th className="px-2 text-left">Message</th>
            </tr>
          </thead>
          <tbody className="text-[13px]">
            {filtered.length === 0 && (
              <tr>
                <td colSpan={4} className="h-16 text-center text-[12px] text-[var(--text-tertiary)] italic">
                  No Strategy Tester journal entries.
                </td>
              </tr>
            )}
            {topSpacerHeight > 0 && (
              <tr aria-hidden="true" className="rtx-journal-spacer-row" style={{ height: topSpacerHeight }}>
                <td colSpan={4} className="rtx-journal-spacer-cell" style={{ height: topSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            )}
            {visibleRows.map((entry, idx) => (
              <tr
                key={entry.id}
                data-row-parity={(startIndex + idx) % 2 === 0 ? 'odd' : 'even'}
                className="rtx-trade-row rtx-journal-row h-[30px]"
              >
                <td className="px-2 whitespace-nowrap font-mono text-[12px]">
                  {formatTesterDateTime(entry.timeMs)}
                </td>
                <td className={`px-2 text-center font-mono text-[11px] uppercase ${levelToneClass(entry.level)}`}>
                  {entry.level}
                </td>
                <td className="px-2 whitespace-nowrap text-[var(--text-secondary)]">
                  {entry.source}
                </td>
                <td className="px-2 text-left">{entry.message}</td>
              </tr>
            ))}
            {bottomSpacerHeight > 0 && (
              <tr aria-hidden="true" className="rtx-journal-spacer-row" style={{ height: bottomSpacerHeight }}>
                <td colSpan={4} className="rtx-journal-spacer-cell" style={{ height: bottomSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
