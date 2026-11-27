import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  RotateCcw,
  Search,
  Upload,
} from 'lucide-react';
import { useTesterSessionStore } from '../../../store/useTesterSessionStore';
import type { TesterInputEntry, TesterInputValue } from '../types';

export interface TesterInputsTabProps {
  onDownloadSet?: (content: string, filename: string) => void;
}

type TesterInputSection =
  | { kind: 'single'; entry: TesterInputEntry }
  | { kind: 'group'; groupName: string; entries: TesterInputEntry[] };

function resolveEntryGroup(entry: TesterInputEntry): string | undefined {
  const raw = (entry.group ?? entry.def.group ?? '').trim();
  return raw || undefined;
}

function resolveEntryTooltip(entry: TesterInputEntry): string | undefined {
  const raw = (entry.tooltip ?? entry.def.tooltip ?? '').trim();
  return raw || undefined;
}

function resolveEntryUnit(entry: TesterInputEntry): string | undefined {
  const raw = (entry.unit ?? entry.def.unit ?? '').trim();
  return raw || undefined;
}

function buildTesterInputSections(entries: readonly TesterInputEntry[]): TesterInputSection[] {
  const sections: TesterInputSection[] = [];
  const groupIdxByName = new Map<string, number>();

  for (const entry of entries) {
    const groupName = resolveEntryGroup(entry);
    if (!groupName) {
      sections.push({ kind: 'single', entry });
      continue;
    }
    const existingIdx = groupIdxByName.get(groupName);
    if (existingIdx !== undefined) {
      const section = sections[existingIdx];
      if (section.kind === 'group') {
        section.entries.push(entry);
      }
    } else {
      groupIdxByName.set(groupName, sections.length);
      sections.push({ kind: 'group', groupName, entries: [entry] });
    }
  }
  return sections;
}

export const TesterInputsTab: React.FC<TesterInputsTabProps> = ({ onDownloadSet }) => {
  const inputs = useTesterSessionStore((s) => s.inputs);
  const manifest = useTesterSessionStore((s) => s.manifest);
  const config = useTesterSessionStore((s) => s.config);
  const status = useTesterSessionStore((s) => s.status);
  const setInputValue = useTesterSessionStore((s) => s.setInputValue);
  const updateInputRange = useTesterSessionStore((s) => s.updateInputRange);
  const resetInputsToDefaults = useTesterSessionStore((s) => s.resetInputsToDefaults);
  const importSetText = useTesterSessionStore((s) => s.importSetText);
  const exportSetText = useTesterSessionStore((s) => s.exportSetText);
  const importRx5ManifestBytes = useTesterSessionStore((s) => s.importRx5ManifestBytes);

  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const setFileRef = useRef<HTMLInputElement>(null);
  const rx5FileRef = useRef<HTMLInputElement>(null);

  const isRunning = status === 'running' || status === 'downloading';

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = Object.values(inputs);
    if (!q) return list;
    return list.filter((entry) => {
      const title = (entry.def.title ?? '').toLowerCase();
      const group = (resolveEntryGroup(entry) ?? '').toLowerCase();
      return entry.def.id.toLowerCase().includes(q) || title.includes(q) || group.includes(q);
    });
  }, [inputs, query]);

  const sections = useMemo(() => buildTesterInputSections(entries), [entries]);

  const handleImportSet = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const res = importSetText(text);
    setNotice(
      `Imported ${res.appliedCount} parameter(s)` +
        (res.unknownKeys.length > 0 ? ` (${res.unknownKeys.length} unmatched)` : ''),
    );
  };

  const handleExportSet = () => {
    const content = exportSetText();
    const safeName = (config.scriptTitle || 'strategy')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-');
    const filename = `${safeName}.set`;
    if (onDownloadSet) {
      onDownloadSet(content, filename);
      setNotice(`Exported ${filename}`);
      return;
    }
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setNotice(`Exported ${filename}`);
  };

  const handleLoadRx5 = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = importRx5ManifestBytes(bytes);
      setNotice(`Loaded ${parsed.inputs.length} input(s) from ${parsed.title}`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to parse .rx5 manifest');
    }
  };

  const renderValueControl = (entry: TesterInputEntry) => {
    const { def, value } = entry;
    const unit = resolveEntryUnit(entry);
    const baseInputCls =
      'h-6 w-full min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-primary)] px-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--color-info)] disabled:opacity-50';

    let control: React.ReactNode;
    if (def.type === 'bool') {
      control = (
        <input
          type="checkbox"
          aria-label={def.title ?? def.id}
          checked={Boolean(value)}
          disabled={isRunning}
          onChange={(e) => setInputValue(def.id, e.target.checked)}
          className="h-3.5 w-3.5 accent-[var(--color-info)]"
        />
      );
    } else if (def.type === 'enum' && def.options && def.options.length > 0) {
      control = (
        <select
          aria-label={def.title ?? def.id}
          value={String(value)}
          disabled={isRunning}
          onChange={(e) => setInputValue(def.id, e.target.value)}
          className={baseInputCls}
        >
          {def.options.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      );
    } else if (def.type === 'int' || def.type === 'float') {
      control = (
        <input
          type="number"
          aria-label={def.title ?? def.id}
          value={typeof value === 'number' ? value : Number(value) || 0}
          min={def.min}
          max={def.max}
          step={def.step ?? (def.type === 'int' ? 1 : 0.01)}
          disabled={isRunning}
          onChange={(e) => {
            const num = Number(e.target.value);
            if (!Number.isFinite(num)) return;
            const next: TesterInputValue = def.type === 'int' ? Math.trunc(num) : num;
            setInputValue(def.id, next);
          }}
          className={`${baseInputCls} font-mono text-center`}
        />
      );
    } else {
      control = (
        <input
          type="text"
          aria-label={def.title ?? def.id}
          value={String(value)}
          disabled={isRunning}
          onChange={(e) => setInputValue(def.id, e.target.value)}
          className={`${baseInputCls} font-mono`}
        />
      );
    }

    if (!unit) return control;
    return (
      <div className="flex items-center justify-center gap-1">
        {control}
        <span
          data-testid={`tester-input-unit-${def.id}`}
          className="shrink-0 text-[11px] text-[var(--text-tertiary)]"
        >
          {unit}
        </span>
      </div>
    );
  };

  const renderRangeCell = (
    entry: TesterInputEntry,
    field: 'start' | 'step' | 'stop',
  ) => {
    const isNumeric = entry.def.type === 'int' || entry.def.type === 'float';
    if (!isNumeric || !entry.def.optimizable) {
      return <span className="text-[var(--text-quaternary)]">—</span>;
    }
    const rawVal = entry[field];
    return (
      <input
        type="number"
        aria-label={`${entry.def.id} ${field}`}
        value={rawVal ?? ''}
        step={entry.def.step ?? (entry.def.type === 'int' ? 1 : 0.01)}
        disabled={isRunning}
        onChange={(e) => {
          const parsed = e.target.value === '' ? undefined : Number(e.target.value);
          if (parsed !== undefined && !Number.isFinite(parsed)) return;
          updateInputRange(entry.def.id, { [field]: parsed });
        }}
        className="h-6 w-20 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-primary)] px-1 text-center font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--color-info)] disabled:opacity-50"
      />
    );
  };

  return (
    <div className="h-full flex flex-col bg-[var(--bg-secondary)] text-[12px] text-[var(--text-primary)] font-sans overflow-hidden">
      <input
        ref={setFileRef}
        type="file"
        accept=".set,.txt"
        aria-label="Import .set parameter file"
        className="hidden"
        onChange={(e) => void handleImportSet(e)}
      />
      <input
        ref={rx5FileRef}
        type="file"
        accept=".rx5"
        aria-label="Import .rx5 manifest file"
        className="hidden"
        onChange={(e) => void handleLoadRx5(e)}
      />

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-1.5 shrink-0">
        <div className="relative flex-1 min-w-[160px] max-w-[260px]">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-tertiary)]"
            aria-hidden="true"
          />
          <input
            type="text"
            aria-label="Filter inputs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter parameters…"
            className="h-6 w-full rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-primary)] pl-7 pr-2 text-[12px] text-[var(--text-primary)] outline-none"
          />
        </div>

        <button
          type="button"
          disabled={isRunning}
          onClick={() => rx5FileRef.current?.click()}
          className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] hover:border-[var(--border-tertiary)] disabled:opacity-50"
        >
          <FolderOpen className="h-3 w-3" aria-hidden="true" />
          Load .rx5
        </button>

        <button
          type="button"
          disabled={isRunning || Object.keys(inputs).length === 0}
          onClick={() => setFileRef.current?.click()}
          className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] hover:border-[var(--border-tertiary)] disabled:opacity-50"
        >
          <Upload className="h-3 w-3" aria-hidden="true" />
          Import .set
        </button>

        <button
          type="button"
          disabled={Object.keys(inputs).length === 0}
          onClick={handleExportSet}
          className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] hover:border-[var(--border-tertiary)] disabled:opacity-50"
        >
          <Download className="h-3 w-3" aria-hidden="true" />
          Export .set
        </button>

        <button
          type="button"
          disabled={isRunning || Object.keys(inputs).length === 0}
          onClick={() => {
            resetInputsToDefaults();
            setNotice('Reset inputs to manifest defaults');
          }}
          className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] hover:border-[var(--border-tertiary)] disabled:opacity-50"
        >
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          Defaults
        </button>

        <div className="ml-auto flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          {notice && <span role="status">{notice}</span>}
          <span className="font-mono">
            {manifest ? `${manifest.title} (${entries.length})` : `${entries.length} inputs`}
          </span>
        </div>
      </div>

      {/* Inputs Table */}
      <div className="rtx-trade-scroll flex-1 min-h-0 overflow-auto">
        <table className="rtx-trade-table w-full text-center border-collapse">
          <thead className="rtx-trade-table__head sticky top-0 z-10 uppercase text-[11px]">
            <tr className="h-[30px]">
              <th className="w-16 px-2">Opt</th>
              <th className="px-3 text-left">Parameter</th>
              <th className="w-20 px-2">Type</th>
              <th className="w-40 px-2">Value</th>
              <th className="w-24 px-2">Start</th>
              <th className="w-24 px-2">Step</th>
              <th className="w-24 px-2">Stop</th>
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="h-20 text-center text-[12px] text-[var(--text-tertiary)] italic">
                  No script manifest loaded. Load a compiled `.rx5` package to populate inputs.
                </td>
              </tr>
            ) : (
              (() => {
                let rowIdx = 0;
                const renderEntryRow = (entry: TesterInputEntry, indented: boolean) => {
                  const idx = rowIdx++;
                  const canOpt =
                    entry.def.optimizable &&
                    (entry.def.type === 'int' || entry.def.type === 'float');
                  const tooltip = resolveEntryTooltip(entry);
                  return (
                    <tr
                      key={entry.def.id}
                      data-row-parity={idx % 2 === 0 ? 'odd' : 'even'}
                      className="rtx-trade-row h-[30px]"
                    >
                      <td className="px-2">
                        <input
                          type="checkbox"
                          aria-label={`Optimize ${entry.def.id}`}
                          checked={entry.optimize}
                          disabled={!canOpt || isRunning}
                          onChange={(e) =>
                            updateInputRange(entry.def.id, { optimize: e.target.checked })
                          }
                          className="h-3.5 w-3.5 accent-[var(--color-info)] disabled:opacity-40"
                        />
                      </td>
                      <td
                        title={tooltip}
                        className={`${indented ? 'pl-6 pr-3' : 'px-3'} text-left font-medium text-[var(--text-primary)]`}
                      >
                        <div title={tooltip}>{entry.def.title || entry.def.id}</div>
                        {entry.def.title && entry.def.title !== entry.def.id && (
                          <div className="text-[10px] font-mono text-[var(--text-tertiary)]">
                            {entry.def.id}
                          </div>
                        )}
                      </td>
                      <td className="px-2 font-mono text-[11px] text-[var(--text-secondary)]">
                        {entry.def.type}
                      </td>
                      <td className="px-2">{renderValueControl(entry)}</td>
                      <td className="px-2">{renderRangeCell(entry, 'start')}</td>
                      <td className="px-2">{renderRangeCell(entry, 'step')}</td>
                      <td className="px-2">{renderRangeCell(entry, 'stop')}</td>
                    </tr>
                  );
                };

                return sections.map((section) => {
                  if (section.kind === 'single') {
                    return renderEntryRow(section.entry, false);
                  }
                  const isCollapsed = Boolean(collapsedGroups[section.groupName]);
                  return (
                    <React.Fragment key={`group-${section.groupName}`}>
                      <tr
                        data-testid={`tester-input-group-row-${section.groupName}`}
                        className="border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)]"
                      >
                        <td colSpan={7} className="p-0 text-left">
                          <button
                            type="button"
                            aria-expanded={!isCollapsed}
                            data-testid={`tester-input-group-toggle-${section.groupName}`}
                            onClick={() =>
                              setCollapsedGroups((prev) => ({
                                ...prev,
                                [section.groupName]: !prev[section.groupName],
                              }))
                            }
                            className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] hover:bg-[var(--bg-quaternary)] hover:text-[var(--text-primary)]"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>{section.groupName}</span>
                          </button>
                        </td>
                      </tr>
                      {!isCollapsed &&
                        section.entries.map((entry) => renderEntryRow(entry, true))}
                    </React.Fragment>
                  );
                });
              })()
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
