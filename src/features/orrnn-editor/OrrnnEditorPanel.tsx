/* Copyright (c) 2026 Orrnn */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Code2,
  FileCode2,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import { IndicatorInputsDialog } from './IndicatorInputsDialog';
import {
  OrrnnCompilerService,
  createScriptUuid,
  deriveIndicatorInstanceUuid,
  uint8ToBase64,
} from './orrnnCompilerService';
import type { OrrnnIndicatorHost } from './orrnnIndicatorHost';
import type {
  CompileResult,
  IndicatorScopeMode,
  IWorkspaceSyncAdapter,
  OrrnnDiagnostic,
  UserScriptRecord,
} from './orrnnTypes';

export interface OrrnnScriptTemplate {
  id: string;
  name: string;
  source: string;
}

export const DEFAULT_ORRNN_TEMPLATES: readonly OrrnnScriptTemplate[] = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    name: 'Orrnn EMA Cross',
    source: `//@orrnn=1
indicator("Orrnn EMA Cross", overlay = true, max_bars_back = 500)

let fast_len = input.int(9, title = "Fast EMA", min = 1, max = 200)
let slow_len = input.int(21, title = "Slow EMA", min = 2, max = 500)

let fast = ta.ema(close, fast_len)
let slow = ta.ema(close, slow_len)

plot(fast, title = "Fast EMA", color = color.info, linewidth = 2)
plot(slow, title = "Slow EMA", color = color.warning, linewidth = 2)
plot_shape(ta.crossover(fast, slow), title = "Bullish Cross", shape = "arrow_up", location = "belowbar", color = color.profit)
plot_shape(ta.crossunder(fast, slow), title = "Bearish Cross", shape = "arrow_down", location = "abovebar", color = color.loss)
`,
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    name: 'Orrnn RSI Oscillator',
    source: `//@orrnn=1
indicator("Orrnn RSI Oscillator", overlay = false, max_bars_back = 500)

let rsi_len = input.int(14, title = "RSI Period", min = 2, max = 100)
let r = ta.rsi(close, rsi_len)

plot(r, title = "RSI", color = color.info, linewidth = 2)
hline(70, title = "Overbought", color = color.loss, linestyle = "dashed")
hline(30, title = "Oversold", color = color.profit, linestyle = "dashed")
`,
  },
  {
    id: '10000000-0000-4000-8000-000000000003',
    name: 'Orrnn Range & Table',
    source: `//@orrnn=1
indicator("Orrnn Range & Table", overlay = true, max_bars_back = 500)

let lookback = input.int(20, title = "Range Bars", min = 5, max = 200)
let hi = ta.highest(high, lookback)
let lo = ta.lowest(low, lookback)

plot(hi, title = "Range High", color = color.profit, linewidth = 1)
plot(lo, title = "Range Low", color = color.loss, linewidth = 1)
draw.table("summary", position = "top_right", columns = 2, rows = 2)
draw.table_cell("summary", 0, 0, "Range Hi")
draw.table_cell("summary", 1, 0, hi)
draw.table_cell("summary", 0, 1, "Range Lo")
draw.table_cell("summary", 1, 1, lo)
`,
  },
];

export interface OrrnnEditorPanelProps {
  compilerService?: OrrnnCompilerService;
  indicatorHost?: OrrnnIndicatorHost | null;
  syncService?: IWorkspaceSyncAdapter | null;
  symbol?: string;
  timeframe?: string;
  initialScripts?: UserScriptRecord[];
  onScriptApplied?: (instanceId: string, scriptId: string) => void;
}

interface EditorScriptItem {
  scriptId: string;
  name: string;
  source: string;
  version: number;
  lastCompile: CompileResult | null;
  synced: boolean;
}

function makeScriptId(): string {
  return createScriptUuid();
}

export const OrrnnEditorPanel: React.FC<OrrnnEditorPanelProps> = ({
  compilerService,
  indicatorHost,
  syncService,
  symbol = 'EURUSD',
  timeframe = 'M1',
  initialScripts,
  onScriptApplied,
}) => {
  const tr = useUiTranslation();
  const ownedCompilerRef = useRef<OrrnnCompilerService | null>(null);
  const compiler = useMemo(() => {
    if (compilerService) return compilerService;
    if (!ownedCompilerRef.current) ownedCompilerRef.current = new OrrnnCompilerService();
    return ownedCompilerRef.current;
  }, [compilerService]);

  useEffect(() => {
    return () => {
      ownedCompilerRef.current?.dispose();
      ownedCompilerRef.current = null;
    };
  }, []);

  const [scripts, setScripts] = useState<EditorScriptItem[]>(() => {
    if (initialScripts && initialScripts.length > 0) {
      return initialScripts.map((s) => ({
        scriptId: s.script_id,
        name: s.name,
        source: s.source_orrnn,
        version: s.version,
        lastCompile: null,
        synced: true,
      }));
    }
    return DEFAULT_ORRNN_TEMPLATES.map((tpl) => ({
      scriptId: tpl.id,
      name: tpl.name,
      source: tpl.source,
      version: 1,
      lastCompile: null,
      synced: false,
    }));
  });

  const [activeId, setActiveId] = useState<string>(() => scripts[0]?.scriptId ?? DEFAULT_ORRNN_TEMPLATES[0].id);
  const [isCompiling, setIsCompiling] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [inputsDialogOpen, setInputsDialogOpen] = useState(false);
  const [inputOverridesByScript, setInputOverridesByScript] = useState<
    Record<string, Record<string, number | boolean | string>>
  >({});
  const [visibleOnChart, setVisibleOnChart] = useState(true);
  const [scopeMode, setScopeMode] = useState<IndicatorScopeMode>('symbol_all_tf');

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!syncService) return undefined;
    let cancelled = false;
    const mergeRecord = (rec: UserScriptRecord) => {
      if (!rec?.script_id || rec.deleted_at) return;
      setScripts((prev) => {
        const idx = prev.findIndex((item) => item.scriptId === rec.script_id);
        const nextItem: EditorScriptItem = {
          scriptId: rec.script_id,
          name: rec.name,
          source: rec.source_orrnn,
          version: rec.version || 1,
          lastCompile: idx >= 0 && prev[idx].source === rec.source_orrnn ? prev[idx].lastCompile : null,
          synced: true,
        };
        if (idx < 0) return [...prev, nextItem];
        const updated = prev.slice();
        updated[idx] = nextItem;
        return updated;
      });
    };

    void syncService
      .getSnapshot()
      .then((snap) => {
        if (cancelled) return;
        for (const rec of snap.scripts ?? []) {
          mergeRecord(rec);
        }
      })
      .catch(() => undefined);

    const unsub = syncService.subscribe((delta) => {
      if (cancelled || delta.entity_type !== 'script') return;
      if (delta.op === 'delete') {
        setScripts((prev) => {
          if (prev.length <= 1) return prev;
          const next = prev.filter((item) => item.scriptId !== delta.entity_id);
          if (next.length > 0 && next.length !== prev.length) {
            setActiveId((cur) => (cur === delta.entity_id ? next[0].scriptId : cur));
          }
          return next;
        });
        return;
      }
      if (delta.op === 'upsert') {
        const payload = (delta.payload_json ?? delta.payload) as UserScriptRecord | undefined;
        if (payload?.script_id) {
          mergeRecord(payload);
        }
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [syncService]);

  const activeScript = useMemo(
    () => scripts.find((s) => s.scriptId === activeId) ?? scripts[0],
    [activeId, scripts],
  );
  const activeInputOverrides = activeScript ? inputOverridesByScript[activeScript.scriptId] : undefined;

  const lineCount = useMemo(
    () => Math.max(1, (activeScript?.source ?? '').split('\n').length),
    [activeScript?.source],
  );

  const updateActiveScript = useCallback(
    (patch: Partial<EditorScriptItem>) => {
      if (!activeScript) return;
      setScripts((prev) =>
        prev.map((item) => (item.scriptId === activeScript.scriptId ? { ...item, ...patch } : item)),
      );
    },
    [activeScript],
  );

  const runCompile = useCallback(async (): Promise<CompileResult | null> => {
    if (!activeScript) return null;
    setIsCompiling(true);
    setStatusMessage(null);
    try {
      const result = await compiler.compile(activeScript.source, {
        scriptId: activeScript.scriptId,
        version: `${activeScript.version}.0.0`,
        includeSourceMap: true,
      });
      updateActiveScript({ lastCompile: result });
      if (result.ok && result.rx5Bytes) {
        setStatusMessage(
          `Compiled .rx5 (${result.rx5Bytes.byteLength} B, ${result.compileTimeMs.toFixed(1)} ms)`,
        );
      } else {
        setStatusMessage(`Compile failed (${result.diagnostics.length} diagnostic(s))`);
      }
      return result;
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setIsCompiling(false);
    }
  }, [activeScript, compiler, updateActiveScript]);

  const handleSaveSync = useCallback(async () => {
    if (!activeScript) return;
    setIsSyncing(true);
    setStatusMessage(null);
    try {
      const compiled = activeScript.lastCompile?.ok ? activeScript.lastCompile : await runCompile();
      if (!compiled?.ok || !compiled.rx5Bytes || !compiled.manifest || !compiled.rx5Sha256) {
        return;
      }
      if (syncService) {
        const rx5Base64 = uint8ToBase64(compiled.rx5Bytes);
        const saved = await syncService.upsertScript({
          script_id: activeScript.scriptId,
          broker_id: '',
          account_login: 0,
          name: activeScript.name,
          mode: compiled.manifest.mode,
          source_orrnn: activeScript.source,
          rx5_sha256: compiled.rx5Sha256,
          rx5_base64: rx5Base64,
          rx5_bytes_b64: rx5Base64,
          manifest: compiled.manifest,
          version: activeScript.version,
          base_version: activeScript.synced ? activeScript.version : undefined,
        });
        updateActiveScript({ version: saved.version, synced: true });
        setStatusMessage(`Synced '${saved.name}' (v${saved.version})`);
      } else {
        updateActiveScript({ synced: true });
        setStatusMessage(`Saved '${activeScript.name}' locally (.rx5 ${compiled.rx5Sha256.slice(0, 12)})`);
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSyncing(false);
    }
  }, [activeScript, runCompile, syncService, updateActiveScript]);

  const handleApplyToChart = useCallback(
    async (overrideInputs?: Record<string, number | boolean | string>, nextVisible?: boolean, nextScope?: IndicatorScopeMode) => {
      if (!activeScript) return;
      setIsApplying(true);
      setStatusMessage(null);
      try {
        const compiled = activeScript.lastCompile?.ok ? activeScript.lastCompile : await runCompile();
        if (!compiled?.ok || !compiled.rx5Bytes || !compiled.manifest) {
          return;
        }
        if (syncService && !activeScript.synced) {
          const rx5Base64 = uint8ToBase64(compiled.rx5Bytes);
          const saved = await syncService.upsertScript({
            script_id: activeScript.scriptId,
            broker_id: '',
            account_login: 0,
            name: activeScript.name,
            mode: compiled.manifest.mode,
            source_orrnn: activeScript.source,
            rx5_sha256: compiled.rx5Sha256 ?? '',
            rx5_base64: rx5Base64,
            rx5_bytes_b64: rx5Base64,
            manifest: compiled.manifest,
            version: activeScript.version,
            base_version: undefined,
          });
          updateActiveScript({ version: saved.version, synced: true });
        }
        if (!indicatorHost) {
          setStatusMessage('Compiled .rx5 ready (no chart host connected)');
          return;
        }
        const instanceId = deriveIndicatorInstanceUuid(activeScript.scriptId, symbol);
        const hosted = await indicatorHost.addOrReplaceIndicator({
          instanceId,
          scriptId: activeScript.scriptId,
          rx5Bytes: compiled.rx5Bytes,
          inputs: overrideInputs ?? activeInputOverrides,
          visible: nextVisible ?? visibleOnChart,
          symbol,
          timeframe,
          scopeMode: nextScope ?? scopeMode,
        });
        setStatusMessage(
          `Applied '${hosted.title}' on Pane ${hosted.paneIndex} (${hosted.lastElapsedMs.toFixed(1)} ms)`,
        );
        onScriptApplied?.(instanceId, activeScript.scriptId);
      } catch (err) {
        setStatusMessage(err instanceof Error ? err.message : String(err));
      } finally {
        setIsApplying(false);
      }
    },
    [
      activeInputOverrides,
      activeScript,
      indicatorHost,
      onScriptApplied,
      runCompile,
      scopeMode,
      symbol,
      syncService,
      timeframe,
      updateActiveScript,
      visibleOnChart,
    ],
  );

  const handleCreateScript = () => {
    const num = scripts.length + 1;
    const name = `Custom Script ${num}`;
    const newItem: EditorScriptItem = {
      scriptId: makeScriptId(),
      name,
      source: `//@orrnn=1\nindicator("${name}", overlay = true, max_bars_back = 500)\n\nlet len = input.int(14, title = "Length", min = 1, max = 500)\nlet ma = ta.sma(close, len)\nplot(ma, title = "SMA", color = color.info, linewidth = 2)\n`,
      version: 1,
      lastCompile: null,
      synced: false,
    };
    setScripts((prev) => [...prev, newItem]);
    setActiveId(newItem.scriptId);
    setStatusMessage(`Created '${name}'`);
  };

  const handleDeleteScript = async (scriptId: string) => {
    if (scripts.length <= 1) return;
    if (syncService) {
      await syncService.deleteScript(scriptId).catch(() => undefined);
    }
    setScripts((prev) => {
      const next = prev.filter((item) => item.scriptId !== scriptId);
      if (activeId === scriptId && next[0]) setActiveId(next[0].scriptId);
      return next;
    });
  };

  const jumpToDiagnostic = (diag: OrrnnDiagnostic) => {
    const el = textareaRef.current;
    if (!el || !activeScript) return;
    const lines = activeScript.source.split('\n');
    let offset = 0;
    for (let i = 0; i < Math.min(diag.line - 1, lines.length); i++) {
      offset += lines[i].length + 1;
    }
    offset += Math.max(0, diag.column - 1);
    el.focus();
    el.setSelectionRange(offset, offset);
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const nextSource = `${target.value.slice(0, start)}  ${target.value.slice(end)}`;
      updateActiveScript({ source: nextSource, lastCompile: null, synced: false });
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void handleSaveSync();
    } else if (e.key === 'F7' || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'b')) {
      e.preventDefault();
      void runCompile();
    }
  };

  const diagnostics = activeScript?.lastCompile?.diagnostics ?? [];
  const compiledManifest = activeScript?.lastCompile?.manifest ?? null;

  return (
    <div
      data-testid="orrnn-editor-panel"
      style={{ fontFamily: 'var(--font-sans)' }}
      className="flex h-full min-h-0 w-full flex-col bg-[var(--bg-secondary)] text-[var(--text-primary)] select-none"
    >
      {/* Top IDE Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--color-info-dim)] bg-[var(--color-info-dim)] text-[var(--color-info)]">
            <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <input
            type="text"
            aria-label={tr('Script name')}
            value={activeScript?.name ?? ''}
            onChange={(e) => updateActiveScript({ name: e.currentTarget.value, synced: false })}
            className="h-7 w-48 min-w-0 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
          />
          {compiledManifest && (
            <span className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
              <Layers className="h-3 w-3" aria-hidden="true" />
              {compiledManifest.mode} · {compiledManifest.overlay ? tr('Overlay (Pane 0)') : tr('Sub-Pane')}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleCreateScript}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-tertiary)]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            {tr('New')}
          </button>

          <button
            type="button"
            onClick={() => void runCompile()}
            disabled={isCompiling}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-info)] bg-[var(--color-info-dim)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)] disabled:opacity-50"
          >
            {isCompiling ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-info)]" aria-hidden="true" />
            )}
            {tr('Compile')}
          </button>

          <button
            type="button"
            onClick={() => void handleSaveSync()}
            disabled={isSyncing}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-tertiary)] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            {tr('Save / Sync')}
          </button>

          <button
            type="button"
            onClick={async () => {
              const res = activeScript?.lastCompile?.ok ? activeScript.lastCompile : await runCompile();
              if (res?.ok && res.manifest) setInputsDialogOpen(true);
            }}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-tertiary)]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            {tr('Inputs')}
          </button>

          <button
            type="button"
            onClick={() => void handleApplyToChart()}
            disabled={isApplying}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-profit)] bg-[var(--color-profit-dimmer)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5 text-[var(--color-profit)]" aria-hidden="true" />
            {tr('Apply to Chart')}
          </button>
        </div>
      </div>

      {/* Main Split: Script Explorer + Monospace Editor */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Script List */}
        <aside className="flex w-48 shrink-0 flex-col border-r border-[var(--border-primary)] bg-[var(--bg-secondary)]">
          <div className="border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            {tr('Orrnn Scripts (.orrnn)')}
          </div>
          <div className="flex-1 overflow-y-auto py-1">
            {scripts.map((item) => {
              const isSelected = item.scriptId === activeScript?.scriptId;
              return (
                <div
                  key={item.scriptId}
                  className={`group flex items-center justify-between gap-1 px-2.5 py-1.5 text-[11px] cursor-pointer border-l-2 ${
                    isSelected
                      ? 'border-[var(--color-info)] bg-[var(--bg-quaternary)] text-[var(--text-primary)] font-medium'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)]'
                  }`}
                  onClick={() => setActiveId(item.scriptId)}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--color-info)]" aria-hidden="true" />
                    <span className="truncate">{item.name}</span>
                  </span>
                  {scripts.length > 1 && (
                    <button
                      type="button"
                      aria-label={tr(`Delete ${item.name}`)}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteScript(item.scriptId);
                      }}
                      className="opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--color-loss)]"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        {/* Code Editor + Diagnostics */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="relative flex min-h-0 flex-1 overflow-hidden bg-[var(--bg-primary)]">
            <div
              ref={gutterRef}
              aria-hidden="true"
              style={{ fontFamily: 'var(--font-mono)' }}
              className="w-10 shrink-0 overflow-hidden border-r border-[var(--border-primary)] bg-[var(--bg-secondary)] py-2 pr-2 text-right text-[11px] leading-[18px] text-[var(--text-tertiary)] select-none"
            >
              {Array.from({ length: lineCount }, (_, idx) => (
                <div key={idx}>{idx + 1}</div>
              ))}
            </div>
            <textarea
              ref={textareaRef}
              aria-label={tr('Orrnn source editor')}
              spellCheck={false}
              value={activeScript?.source ?? ''}
              onChange={(e) =>
                updateActiveScript({
                  source: e.currentTarget.value,
                  lastCompile: null,
                  synced: false,
                })
              }
              onKeyDown={handleEditorKeyDown}
              onScroll={(e) => {
                if (gutterRef.current) {
                  gutterRef.current.scrollTop = e.currentTarget.scrollTop;
                }
              }}
              style={{ fontFamily: 'var(--font-mono)' }}
              className="h-full w-full flex-1 resize-none border-0 bg-transparent px-3 py-2 text-[12px] leading-[18px] text-[var(--text-primary)] focus:outline-none select-text"
            />
          </div>

          {/* Compiler Output / Diagnostics Strip */}
          <div className="flex max-h-36 min-h-[72px] shrink-0 flex-col border-t border-[var(--border-primary)] bg-[var(--bg-secondary)]">
            <div className="flex items-center justify-between border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-1 text-[11px]">
              <span className="font-medium text-[var(--text-secondary)]">
                {tr('Diagnostics & Compiler Output')}
                {diagnostics.length > 0 ? ` (${diagnostics.length})` : ''}
              </span>
              {statusMessage && (
                <span
                  role="status"
                  style={{ fontFamily: 'var(--font-mono)' }}
                  className={`truncate text-[11px] ${
                    activeScript?.lastCompile?.ok === false
                      ? 'text-[var(--color-loss)]'
                      : 'text-[var(--color-profit)]'
                  }`}
                >
                  {statusMessage}
                </span>
              )}
            </div>
            <div className="flex-1 overflow-y-auto px-3 py-1.5 text-[11px]">
              {diagnostics.length === 0 ? (
                <div className="flex items-center gap-2 text-[var(--text-secondary)]">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-profit)]" aria-hidden="true" />
                  <span>
                    {activeScript?.lastCompile?.ok
                      ? `Valid .rx5 binary (${activeScript.lastCompile.rx5Sha256?.slice(0, 16)}...)`
                      : tr('Ready to compile .orrnn -> .rx5')}
                  </span>
                </div>
              ) : (
                <ul className="space-y-1">
                  {diagnostics.map((d, idx) => (
                    <li key={`${d.code}-${d.line}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => jumpToDiagnostic(d)}
                        className="flex w-full items-start gap-2 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-left hover:bg-[var(--bg-quaternary)]"
                      >
                        {d.severity === 'error' ? (
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-loss)]" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
                        )}
                        <span
                          style={{ fontFamily: 'var(--font-mono)' }}
                          className="shrink-0 font-semibold text-[var(--color-loss)]"
                        >
                          {d.code}
                        </span>
                        <span className="text-[var(--text-tertiary)]">
                          [{d.line}:{d.column}]
                        </span>
                        <span className="text-[var(--text-primary)]">{d.message}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>

      <IndicatorInputsDialog
        isOpen={inputsDialogOpen}
        manifest={compiledManifest}
        initialValues={activeInputOverrides}
        initialVisible={visibleOnChart}
        initialScopeMode={scopeMode}
        onApply={({ inputs, visible, scopeMode: nextScope }) => {
          if (activeScript) {
            setInputOverridesByScript((prev) => ({
              ...prev,
              [activeScript.scriptId]: inputs,
            }));
          }
          setVisibleOnChart(visible);
          setScopeMode(nextScope);
          void handleApplyToChart(inputs, visible, nextScope);
        }}
        onClose={() => setInputsDialogOpen(false)}
      />
    </div>
  );
};

export default OrrnnEditorPanel;
