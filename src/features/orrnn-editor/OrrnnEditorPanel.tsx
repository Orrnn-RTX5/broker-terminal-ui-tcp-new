/* Copyright (c) 2026 Orrnn */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Code2,
  Copy,
  CornerDownRight,
  FileCode2,
  Layers,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { ContextMenu, type ContextMenuItemConfig } from '../../components/ui/ContextMenu';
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

export function formatDiagnosticLine(diag: OrrnnDiagnostic): string {
  return `${diag.code} [${diag.line}:${diag.column}] ${diag.message}`;
}

export function formatAllDiagnostics(
  diagnostics: readonly OrrnnDiagnostic[],
  statusMessage: string | null,
): string {
  if (diagnostics.length > 0) {
    return diagnostics.map(formatDiagnosticLine).join('\n');
  }
  return statusMessage ?? '';
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below when navigator.clipboard is restricted.
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let copied = false;
  try {
    copied = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return copied;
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
  const editorColumnRef = useRef<HTMLDivElement>(null);
  const diagContainerRef = useRef<HTMLDivElement>(null);
  const diagListRef = useRef<HTMLDivElement>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  const [diagHeightPx, setDiagHeightPx] = useState<number>(136);
  const [diagViewMode, setDiagViewMode] = useState<'normal' | 'expanded' | 'collapsed'>('normal');
  const [selectedDiagIndex, setSelectedDiagIndex] = useState<number | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [diagContextMenu, setDiagContextMenu] = useState<{
    x: number;
    y: number;
    diagnostic: OrrnnDiagnostic | null;
    selectedText: string;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    setSelectedDiagIndex(null);
    setDiagContextMenu(null);
  }, [activeId]);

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
    setSelectedDiagIndex(null);
    setDiagContextMenu(null);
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

  const jumpToDiagnostic = useCallback(
    (diag: OrrnnDiagnostic) => {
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
    },
    [activeScript],
  );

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

  const flashCopyFeedback = useCallback((msg: string) => {
    setCopyFeedback(msg);
    if (copyFeedbackTimerRef.current !== null) {
      window.clearTimeout(copyFeedbackTimerRef.current);
    }
    copyFeedbackTimerRef.current = window.setTimeout(() => {
      setCopyFeedback(null);
      copyFeedbackTimerRef.current = null;
    }, 2200);
  }, []);

  const handleCopyText = useCallback(
    async (text: string, feedbackLabel: string) => {
      const ok = await copyTextToClipboard(text);
      if (ok) {
        flashCopyFeedback(feedbackLabel);
      }
    },
    [flashCopyFeedback],
  );

  const handleCopyAllDiagnostics = useCallback(async () => {
    const text = formatAllDiagnostics(diagnostics, statusMessage);
    if (!text) return;
    const label =
      diagnostics.length > 0 ? tr(`Copied ${diagnostics.length} diagnostic(s)`) : tr('Copied output');
    await handleCopyText(text, label);
  }, [diagnostics, handleCopyText, statusMessage, tr]);

  const handleCopyDiagnostic = useCallback(
    async (diag: OrrnnDiagnostic | null, selectedText?: string) => {
      const trimmed = selectedText?.trim() ?? '';
      if (trimmed) {
        await handleCopyText(trimmed, tr('Copied selection'));
        return;
      }
      if (diag) {
        await handleCopyText(formatDiagnosticLine(diag), tr('Copied 1 diagnostic'));
        return;
      }
      if (selectedDiagIndex !== null && diagnostics[selectedDiagIndex]) {
        await handleCopyText(formatDiagnosticLine(diagnostics[selectedDiagIndex]), tr('Copied 1 diagnostic'));
        return;
      }
      await handleCopyAllDiagnostics();
    },
    [diagnostics, handleCopyAllDiagnostics, handleCopyText, selectedDiagIndex, tr],
  );

  const handleSelectAllDiagnostics = useCallback(() => {
    if (typeof window === 'undefined' || !diagListRef.current || !window.getSelection || typeof document.createRange !== 'function') {
      return;
    }
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(diagListRef.current);
    sel.removeAllRanges();
    sel.addRange(range);
  }, []);

  const handleClearDiagnostics = useCallback(() => {
    if (!activeScript) return;
    updateActiveScript({ lastCompile: null });
    setStatusMessage(null);
    setSelectedDiagIndex(null);
    setDiagContextMenu(null);
  }, [activeScript, updateActiveScript]);

  const toggleDiagExpanded = useCallback(() => {
    setDiagViewMode((mode) => (mode === 'expanded' ? 'normal' : 'expanded'));
  }, []);

  const toggleDiagCollapsed = useCallback(() => {
    setDiagViewMode((mode) => (mode === 'collapsed' ? 'normal' : 'collapsed'));
  }, []);

  const handleDiagResizeMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      resizeCleanupRef.current?.();
      const startY = e.clientY;
      const measuredHeight = diagContainerRef.current?.getBoundingClientRect().height || diagHeightPx;
      const startHeight = diagViewMode === 'collapsed' ? 72 : Math.max(72, measuredHeight);
      if (diagViewMode !== 'normal') {
        setDiagViewMode('normal');
        setDiagHeightPx(startHeight);
      }

      const prevCursor = document.body.style.cursor;
      document.body.style.cursor = 'row-resize';

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const deltaY = startY - moveEvent.clientY;
        const colHeight = editorColumnRef.current?.clientHeight || 600;
        const maxH = Math.max(220, colHeight - 80);
        const nextHeight = Math.round(Math.max(72, Math.min(maxH, startHeight + deltaY)));
        setDiagHeightPx(nextHeight);
      };

      const cleanup = () => {
        document.body.style.cursor = prevCursor;
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', cleanup);
        resizeCleanupRef.current = null;
      };

      resizeCleanupRef.current = cleanup;
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', cleanup);
    },
    [diagHeightPx, diagViewMode],
  );

  const openDiagContextMenu = useCallback(
    (e: React.MouseEvent, diagnostic: OrrnnDiagnostic | null, index: number | null) => {
      e.preventDefault();
      e.stopPropagation();
      if (index !== null) {
        setSelectedDiagIndex(index);
      }
      const selectedText = typeof window !== 'undefined' ? (window.getSelection()?.toString().trim() ?? '') : '';
      setDiagContextMenu({
        x: e.clientX,
        y: e.clientY,
        diagnostic,
        selectedText,
      });
    },
    [],
  );

  const handleDiagnosticsKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void handleCopyAllDiagnostics();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'c') {
        const selected = typeof window !== 'undefined' ? window.getSelection()?.toString() ?? '' : '';
        if (!selected) {
          e.preventDefault();
          const diag = selectedDiagIndex !== null ? diagnostics[selectedDiagIndex] ?? null : null;
          void handleCopyDiagnostic(diag);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        handleSelectAllDiagnostics();
      }
    },
    [diagnostics, handleCopyAllDiagnostics, handleCopyDiagnostic, handleSelectAllDiagnostics, selectedDiagIndex],
  );

  const diagContextMenuItems = useMemo<ContextMenuItemConfig[]>(() => {
    if (!diagContextMenu) return [];
    const clickedDiag = diagContextMenu.diagnostic;
    const hasAnyOutput = diagnostics.length > 0 || Boolean(statusMessage);
    const items: ContextMenuItemConfig[] = [];

    if (clickedDiag) {
      items.push({
        label: `Go to Line [${clickedDiag.line}:${clickedDiag.column}]`,
        icon: <CornerDownRight className="h-3.5 w-3.5" aria-hidden="true" />,
        action: () => jumpToDiagnostic(clickedDiag),
      });
      items.push({ divider: true });
    }

    items.push(
      {
        label: diagContextMenu.selectedText ? 'Copy Selection' : 'Copy',
        icon: <Copy className="h-3.5 w-3.5" aria-hidden="true" />,
        shortcut: 'Ctrl+C',
        disabled: !diagContextMenu.selectedText && !clickedDiag && !hasAnyOutput,
        action: () => void handleCopyDiagnostic(clickedDiag, diagContextMenu.selectedText),
      },
      {
        label: diagnostics.length > 0 ? `Copy All (${diagnostics.length})` : 'Copy All',
        icon: <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />,
        shortcut: 'Ctrl+Shift+C',
        disabled: !hasAnyOutput,
        action: () => void handleCopyAllDiagnostics(),
      },
      {
        label: 'Select All',
        shortcut: 'Ctrl+A',
        disabled: !hasAnyOutput,
        action: () => handleSelectAllDiagnostics(),
      },
      { divider: true },
      {
        label: diagViewMode === 'expanded' ? 'Restore Panel Size' : 'Expand Panel',
        icon:
          diagViewMode === 'expanded' ? (
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          ),
        action: toggleDiagExpanded,
      },
      {
        label: diagViewMode === 'collapsed' ? 'Show Output' : 'Minimize Output',
        icon:
          diagViewMode === 'collapsed' ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          ),
        action: toggleDiagCollapsed,
      },
      { divider: true },
      {
        label: 'Clear Output',
        icon: <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: !hasAnyOutput,
        action: handleClearDiagnostics,
      },
    );

    return items;
  }, [
    diagContextMenu,
    diagViewMode,
    diagnostics,
    handleClearDiagnostics,
    handleCopyAllDiagnostics,
    handleCopyDiagnostic,
    handleSelectAllDiagnostics,
    jumpToDiagnostic,
    statusMessage,
    toggleDiagCollapsed,
    toggleDiagExpanded,
  ]);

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
        <div ref={editorColumnRef} className="flex min-w-0 flex-1 flex-col overflow-hidden">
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

          {/* Draggable Horizontal Splitter */}
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={tr('Resize diagnostics panel')}
            data-testid="orrnn-diagnostics-resizer"
            onMouseDown={handleDiagResizeMouseDown}
            onDoubleClick={toggleDiagExpanded}
            title={tr('Drag to resize diagnostics panel (double-click to expand/restore)')}
            className="h-1.5 shrink-0 cursor-row-resize border-t border-[var(--border-primary)] bg-[var(--bg-tertiary)] transition-colors hover:bg-[var(--color-info)]"
          />

          {/* Compiler Output / Diagnostics Strip */}
          <div
            ref={diagContainerRef}
            data-testid="orrnn-diagnostics-panel"
            data-panel-mode={diagViewMode}
            style={
              diagViewMode === 'collapsed'
                ? undefined
                : diagViewMode === 'expanded'
                  ? { height: '70%', minHeight: '220px' }
                  : { height: `${diagHeightPx}px`, minHeight: '72px' }
            }
            className="flex shrink-0 flex-col bg-[var(--bg-secondary)]"
          >
            <div
              onDoubleClick={toggleDiagExpanded}
              onContextMenu={(e) => openDiagContextMenu(e, null, null)}
              className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-1 text-[11px]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-medium text-[var(--text-secondary)]">
                  {tr('Diagnostics & Compiler Output')}
                  {diagnostics.length > 0 ? ` (${diagnostics.length})` : ''}
                </span>
                {copyFeedback && (
                  <span
                    data-testid="orrnn-copy-feedback"
                    className="truncate text-[10px] font-medium text-[var(--color-info)]"
                  >
                    {copyFeedback}
                  </span>
                )}
              </div>
              <div className="flex min-w-0 items-center gap-1.5">
                {statusMessage && (
                  <span
                    role="status"
                    style={{ fontFamily: 'var(--font-mono)' }}
                    className={`truncate text-[11px] select-text ${
                      activeScript?.lastCompile?.ok === false
                        ? 'text-[var(--color-loss)]'
                        : 'text-[var(--color-profit)]'
                    }`}
                  >
                    {statusMessage}
                  </span>
                )}
                <button
                  type="button"
                  data-testid="orrnn-diagnostics-copy-all-btn"
                  title={tr('Copy all diagnostics (Ctrl+Shift+C)')}
                  aria-label={tr('Copy all diagnostics')}
                  disabled={diagnostics.length === 0 && !statusMessage}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCopyAllDiagnostics();
                  }}
                  className="inline-flex h-5 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--border-tertiary)] disabled:opacity-40"
                >
                  <ClipboardCopy className="h-3 w-3" aria-hidden="true" />
                  {tr('Copy All')}
                </button>
                <button
                  type="button"
                  data-testid="orrnn-diagnostics-expand-btn"
                  title={diagViewMode === 'expanded' ? tr('Restore Panel Size') : tr('Expand Panel')}
                  aria-label={diagViewMode === 'expanded' ? tr('Restore Panel Size') : tr('Expand Panel')}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleDiagExpanded();
                  }}
                  className="inline-flex h-5 w-5 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] text-[var(--text-secondary)] hover:border-[var(--border-tertiary)] hover:text-[var(--text-primary)]"
                >
                  {diagViewMode === 'expanded' ? (
                    <Minimize2 className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="h-3 w-3" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  data-testid="orrnn-diagnostics-collapse-btn"
                  title={diagViewMode === 'collapsed' ? tr('Show Output') : tr('Minimize Output')}
                  aria-label={diagViewMode === 'collapsed' ? tr('Show Output') : tr('Minimize Output')}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleDiagCollapsed();
                  }}
                  className="inline-flex h-5 w-5 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] text-[var(--text-secondary)] hover:border-[var(--border-tertiary)] hover:text-[var(--text-primary)]"
                >
                  {diagViewMode === 'collapsed' ? (
                    <ChevronUp className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-3 w-3" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
            {diagViewMode !== 'collapsed' && (
              <div
                ref={diagListRef}
                data-testid="orrnn-diagnostics-output"
                tabIndex={0}
                onKeyDown={handleDiagnosticsKeyDown}
                onContextMenu={(e) => openDiagContextMenu(e, null, null)}
                className="flex-1 overflow-y-auto px-3 py-1.5 text-[11px] select-text focus:outline-none"
              >
                {diagnostics.length === 0 ? (
                  <div className="flex items-center gap-2 text-[var(--text-secondary)] select-text">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-profit)]" aria-hidden="true" />
                    <span>
                      {activeScript?.lastCompile?.ok
                        ? `Valid .rx5 binary (${activeScript.lastCompile.rx5Sha256?.slice(0, 16)}...)`
                        : tr('Ready to compile .orrnn -> .rx5')}
                    </span>
                  </div>
                ) : (
                  <div role="listbox" aria-label={tr('Compiler diagnostics')} className="space-y-1 select-text">
                    {diagnostics.map((d, idx) => {
                      const isRowSelected = selectedDiagIndex === idx;
                      return (
                        <div
                          key={`${d.code}-${d.line}-${idx}`}
                          role="option"
                          tabIndex={0}
                          aria-selected={isRowSelected}
                          data-testid="orrnn-diagnostic-row"
                          onClick={() => {
                            setSelectedDiagIndex(idx);
                            const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
                            if (!sel) {
                              jumpToDiagnostic(d);
                            }
                          }}
                          onDoubleClick={() => jumpToDiagnostic(d)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              jumpToDiagnostic(d);
                            }
                          }}
                          onContextMenu={(e) => openDiagContextMenu(e, d, idx)}
                          className={`flex w-full cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-left select-text ${
                            isRowSelected
                              ? 'border-[var(--color-info-dim)] bg-[var(--bg-quaternary)]'
                              : 'border-transparent hover:bg-[var(--bg-quaternary)]'
                          }`}
                        >
                          {d.severity === 'error' ? (
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-loss)]" aria-hidden="true" />
                          ) : (
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
                          )}
                          <span
                            style={{ fontFamily: 'var(--font-mono)' }}
                            className="shrink-0 font-semibold text-[var(--color-loss)] select-text"
                          >
                            {d.code}
                          </span>
                          <span className="shrink-0 text-[var(--text-tertiary)] select-text">
                            [{d.line}:{d.column}]
                          </span>
                          <span className="min-w-0 break-words text-[var(--text-primary)] select-text">{d.message}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {diagContextMenu && (
        <ContextMenu
          items={diagContextMenuItems}
          position={{ x: diagContextMenu.x, y: diagContextMenu.y }}
          variant="theme"
          density="compact"
          onClose={() => setDiagContextMenu(null)}
        />
      )}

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
