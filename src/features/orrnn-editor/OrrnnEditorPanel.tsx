/* Copyright (c) 2026 Orrnn */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Code2,
  Copy,
  CornerDownRight,
  FileCode2,
  FolderOpen,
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
import { getActiveChartCommandTarget } from '../../services/chartCommandTarget';
import {
  getActiveChartIndicatorBridge,
  getChartIndicatorBridge,
  type ChartIndicatorBridge,
  type IndicatorManager,
} from '../../services/indicatorManager';
import { useAppStore } from '../../store/useAppStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import {
  liveBotsService,
  type AlgoBotInstance,
  type LiveBotsService,
} from '../live-bots/liveBotsService';
import { IndicatorInputsDialog } from './IndicatorInputsDialog';
import {
  StrategyPropertiesDialog,
  type StrategyPropertiesResult,
} from './StrategyPropertiesDialog';
import { localAlgoRunner, type LocalAttachedBotState } from './localAlgoRunner';
import {
  extractCursorTokenContext,
  matchOrrnnAutocomplete,
  type OrrnnApiEntry,
} from './orrnnApiCatalog';
import {
  OrrnnCompilerService,
  createScriptUuid,
  deriveIndicatorInstanceUuid,
  uint8ToBase64,
} from './orrnnCompilerService';
import type { HostedIndicatorEntry, OrrnnIndicatorHost } from './orrnnIndicatorHost';
import {
  LOCAL_ORRNN_CHANGED_EVENT,
  deleteLocalOrrnnScript,
  folderForScriptMode,
  listLocalOrrnnScripts,
  loadPersistedBotSettings,
  localFolderDisplayName,
  openLocalDataFolder,
  saveLocalOrrnnScript,
  savePersistedBotSettings,
  type LocalOrrnnScriptEntry,
} from './orrnnLocalStorage';
import { signRx5PackageBytes } from './orrnnRx5Sign';
import type {
  BarInput,
  CompileResult,
  IndicatorScopeMode,
  IWorkspaceSyncAdapter,
  OrrnnDiagnostic,
  OrrnnScriptMode,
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
  liveBotsAdapter?: Pick<LiveBotsService, 'upsertBot'> | null;
  symbol?: string;
  timeframe?: string;
  initialScripts?: UserScriptRecord[];
  onScriptApplied?: (instanceId: string, scriptId: string) => void;
  onBotDeployed?: (bot: AlgoBotInstance) => void;
}

interface EditorScriptItem {
  scriptId: string;
  name: string;
  source: string;
  version: number;
  lastCompile: CompileResult | null;
  synced: boolean;
  serverSynced?: boolean;
}

function makeScriptId(): string {
  return createScriptUuid();
}

function inferEditorScriptMode(source: string, fallback: OrrnnScriptMode = 'indicator'): OrrnnScriptMode {
  if (/^\s*algo\s*\(/m.test(source)) return 'algo';
  if (/^\s*strategy\s*\(/m.test(source)) return 'strategy';
  if (/^\s*indicator\s*\(/m.test(source)) return 'indicator';
  return fallback;
}

type WarmupBarLike = {
  time: unknown;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  barIndex?: number;
  isBarClosed?: boolean;
};

function normalizeWarmupBars(raw: readonly WarmupBarLike[] | null | undefined): BarInput[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: BarInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i];
    const timeSec = Number(b?.time);
    if (!Number.isFinite(timeSec)) continue;
    out.push({
      time: timeSec,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume ?? 0,
      barIndex: typeof b.barIndex === 'number' ? b.barIndex : i,
      isBarClosed: b.isBarClosed ?? (i < raw.length - 1),
    });
  }
  return out.length > 0 ? out : undefined;
}

function extractWarmupBarsFromBridge(bridge: ChartIndicatorBridge | null): BarInput[] | undefined {
  if (!bridge) return undefined;
  const mgr = bridge.getIndicatorManager?.() as
    | (IndicatorManager & { getOHLCData?: () => readonly WarmupBarLike[] })
    | undefined;
  const host = bridge.getOrrnnHost?.() as { getBars?: () => readonly WarmupBarLike[] } | undefined;
  return normalizeWarmupBars(mgr?.getOHLCData?.() ?? host?.getBars?.());
}

function deriveBotMagicNumber(scriptId: string, symbol: string): number {
  const raw = `${scriptId}:${symbol.toUpperCase()}`;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h = Math.imul(h ^ raw.charCodeAt(i), 16777619) >>> 0;
  }
  return 100000 + (h % 899999);
}

function buildStarterAlgoSource(name: string): string {
  return `//@orrnn=1
algo("${name}", overlay = true, max_bars_back = 500)

let fast_len = input.int(9, title = "Fast EMA", min = 1, max = 200)
let slow_len = input.int(21, title = "Slow EMA", min = 2, max = 500)
let lots = input.float(0.01, title = "Lot Size", min = 0.01, max = 10, step = 0.01)

let fast = ta.ema(close, fast_len)
let slow = ta.ema(close, slow_len)

plot(fast, title = "Fast EMA", color = color.info, linewidth = 2)
plot(slow, title = "Slow EMA", color = color.warning, linewidth = 2)

if ta.crossover(fast, slow) and position.size <= 0 {
  if position.size < 0 {
    trade.close_all(comment = "ReverseLong")
  }
  trade.buy(lots = lots, comment = "EMACrossLong")
}
if ta.crossunder(fast, slow) and position.size >= 0 {
  if position.size > 0 {
    trade.close_all(comment = "ReverseShort")
  }
  trade.sell(lots = lots, comment = "EMACrossShort")
}
`;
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
  liveBotsAdapter,
  symbol = 'EURUSD',
  timeframe = 'M1',
  initialScripts,
  onScriptApplied,
  onBotDeployed,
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
        serverSynced: true,
      }));
    }
    return DEFAULT_ORRNN_TEMPLATES.map((tpl) => ({
      scriptId: tpl.id,
      name: tpl.name,
      source: tpl.source,
      version: 1,
      lastCompile: null,
      synced: false,
      serverSynced: false,
    }));
  });

  const [activeId, setActiveId] = useState<string>(() => scripts[0]?.scriptId ?? DEFAULT_ORRNN_TEMPLATES[0].id);
  const [isCompiling, setIsCompiling] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [isAttachingLocal, setIsAttachingLocal] = useState(false);
  const [isDeployingBot, setIsDeployingBot] = useState(false);
  const [isRemovingFromChart, setIsRemovingFromChart] = useState(false);
  const [chartIndicators, setChartIndicators] = useState<HostedIndicatorEntry[]>(
    () => indicatorHost?.getIndicators() ?? [],
  );
  const [localAttachedBots, setLocalAttachedBots] = useState<LocalAttachedBotState[]>(
    () => localAlgoRunner.listAttachedBots(),
  );
  const algoTradingEnabled = useSettingsStore((state) => state.automation.enableStrategies);
  const storePositions = useAppStore((state) => state.positions);
  const storeTicks = useAppStore((state) => state.ticks);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [inputsDialogOpen, setInputsDialogOpen] = useState(false);
  const [strategyPropsOpen, setStrategyPropsOpen] = useState(false);
  const [strategyPropsSubmitting, setStrategyPropsSubmitting] = useState(false);
  const [strategyPropsUnsafeWarning, setStrategyPropsUnsafeWarning] = useState<string | null>(null);
  const [strategyPropsForceKey, setStrategyPropsForceKey] = useState<string | null>(null);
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
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const dirtyScriptIdsRef = useRef<Set<string>>(new Set());
  const pinnedInitialIdsRef = useRef<Set<string>>(
    new Set((initialScripts ?? []).map((s) => s.script_id)),
  );

  const [diagHeightPx, setDiagHeightPx] = useState<number>(136);
  const [diagViewMode, setDiagViewMode] = useState<'normal' | 'expanded' | 'collapsed'>('normal');
  const [selectedDiagIndex, setSelectedDiagIndex] = useState<number | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [acOpen, setAcOpen] = useState(false);
  const [acItems, setAcItems] = useState<OrrnnApiEntry[]>([]);
  const [acSelectedIdx, setAcSelectedIdx] = useState(0);
  const [acSpan, setAcSpan] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const [hoverApiEntry, setHoverApiEntry] = useState<OrrnnApiEntry | null>(null);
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
          serverSynced: true,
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
        const payload = (delta.payload_json ?? delta.payload) as unknown as UserScriptRecord | undefined;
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

  useEffect(() => {
    let cancelled = false;
    const hydrateLocalScripts = () => {
      void listLocalOrrnnScripts()
        .then((entries: LocalOrrnnScriptEntry[]) => {
          if (cancelled || !Array.isArray(entries) || entries.length === 0) return;
          setScripts((prev) => {
            const next = prev.slice();
            let changed = false;
            for (const local of entries) {
              const localSource = local.sourceOrrnn ?? '';
              const idx = next.findIndex(
                (item) =>
                  (local.scriptId && item.scriptId === local.scriptId) ||
                  item.name.trim().toLowerCase() === local.name.trim().toLowerCase(),
              );
              if (idx >= 0) {
                const existing = next[idx];
                const isActiveDirty =
                  existing.scriptId === activeIdRef.current &&
                  dirtyScriptIdsRef.current.has(existing.scriptId);
                const isPinnedInitial = pinnedInitialIdsRef.current.has(existing.scriptId);
                if (!isActiveDirty && !isPinnedInitial) {
                  const nextSource = localSource || existing.source;
                  const nextSynced = existing.synced || Boolean(local.hasRx5 || local.rx5Sha256);
                  if (
                    nextSource !== existing.source ||
                    local.name !== existing.name ||
                    nextSynced !== existing.synced
                  ) {
                    next[idx] = {
                      ...existing,
                      name: local.name || existing.name,
                      source: nextSource,
                      lastCompile: nextSource !== existing.source ? null : existing.lastCompile,
                      synced: nextSynced,
                    };
                    changed = true;
                  }
                }
              } else if (localSource) {
                next.push({
                  scriptId: local.scriptId || deriveIndicatorInstanceUuid(local.folder, local.name),
                  name: local.name,
                  source: localSource,
                  version: 1,
                  lastCompile: null,
                  synced: Boolean(local.hasRx5 || local.rx5Sha256),
                  serverSynced: false,
                });
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        })
        .catch(() => undefined);
    };

    hydrateLocalScripts();
    if (typeof window !== 'undefined') {
      window.addEventListener(LOCAL_ORRNN_CHANGED_EVENT, hydrateLocalScripts);
      return () => {
        cancelled = true;
        window.removeEventListener(LOCAL_ORRNN_CHANGED_EVENT, hydrateLocalScripts);
      };
    }
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setLocalAttachedBots(localAlgoRunner.listAttachedBots());
    return localAlgoRunner.subscribe(() => {
      setLocalAttachedBots(localAlgoRunner.listAttachedBots());
    });
  }, []);

  useEffect(() => {
    if (!indicatorHost) {
      setChartIndicators([]);
      return undefined;
    }
    setChartIndicators(indicatorHost.getIndicators());
    return indicatorHost.subscribe(() => {
      setChartIndicators(indicatorHost.getIndicators());
    });
  }, [indicatorHost]);

  const activeScript = useMemo(
    () => scripts.find((s) => s.scriptId === activeId) ?? scripts[0],
    [activeId, scripts],
  );
  const activeInputOverrides = activeScript ? inputOverridesByScript[activeScript.scriptId] : undefined;
  const activeScriptMode = useMemo<OrrnnScriptMode>(
    () =>
      activeScript?.lastCompile?.manifest?.mode ??
      inferEditorScriptMode(activeScript?.source ?? '', 'indicator'),
    [activeScript],
  );
  const activeLocalBot = useMemo(
    () =>
      activeScript
        ? localAttachedBots.find(
            (bot) =>
              bot.scriptId === activeScript.scriptId ||
              bot.name.trim().toLowerCase() === activeScript.name.trim().toLowerCase(),
          ) ?? null
        : null,
    [activeScript, localAttachedBots],
  );
  const activeChartInstance = useMemo(() => {
    if (!activeScript) return null;
    const derivedId = deriveIndicatorInstanceUuid(activeScript.scriptId, symbol);
    return (
      chartIndicators.find(
        (entry) => entry.scriptId === activeScript.scriptId || entry.instanceId === derivedId,
      ) ?? null
    );
  }, [activeScript, chartIndicators, symbol]);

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
      if (result.ok && result.rx5Bytes && result.manifest) {
        let pkgBytes = result.rx5Bytes;
        let pkgSha = result.rx5Sha256 ?? '';
        if (result.manifest.mode === 'algo') {
          const signedPkg = await signRx5PackageBytes(result.rx5Bytes);
          pkgBytes = signedPkg.rx5Bytes;
          pkgSha = signedPkg.rx5Sha256;
        }
        const compiledResult: CompileResult = {
          ...result,
          rx5Bytes: pkgBytes,
          rx5Sha256: pkgSha,
        };
        dirtyScriptIdsRef.current.delete(activeScript.scriptId);
        updateActiveScript({ lastCompile: compiledResult, synced: true });
        await saveLocalOrrnnScript({
          scriptId: activeScript.scriptId,
          name: activeScript.name,
          mode: result.manifest.mode,
          sourceOrrnn: activeScript.source,
          rx5Bytes: pkgBytes,
          rx5Sha256: pkgSha,
        });
        const folder = folderForScriptMode(result.manifest.mode);
        setStatusMessage(
          `Compiled .rx5 & saved locally: ${localFolderDisplayName(folder)}\\${activeScript.name}.rx5 (${pkgBytes.byteLength} B, ${result.compileTimeMs.toFixed(1)} ms)`,
        );
        return compiledResult;
      }
      updateActiveScript({ lastCompile: result });
      setStatusMessage(`Compile failed (${result.diagnostics.length} diagnostic(s))`);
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
      const pkg =
        compiled.manifest.mode === 'algo'
          ? await signRx5PackageBytes(compiled.rx5Bytes)
          : { rx5Bytes: compiled.rx5Bytes, rx5Sha256: compiled.rx5Sha256 };
      await saveLocalOrrnnScript({
        scriptId: activeScript.scriptId,
        name: activeScript.name,
        mode: compiled.manifest.mode,
        sourceOrrnn: activeScript.source,
        rx5Bytes: pkg.rx5Bytes,
        rx5Sha256: pkg.rx5Sha256,
      });
      dirtyScriptIdsRef.current.delete(activeScript.scriptId);
      updateActiveScript({ synced: true });
      const folder = folderForScriptMode(compiled.manifest.mode);
      setStatusMessage(
        `Saved '${activeScript.name}' locally: ${localFolderDisplayName(folder)}\\${activeScript.name}.orrnn + .rx5 (${pkg.rx5Sha256.slice(0, 12)})`,
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSyncing(false);
    }
  }, [activeScript, runCompile, updateActiveScript]);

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
        if (syncService && !activeScript.serverSynced) {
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
          updateActiveScript({ version: saved.version, synced: true, serverSynced: true });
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
    const scriptId = makeScriptId();
    const newItem: EditorScriptItem = {
      scriptId,
      name,
      source: `//@orrnn=1\nindicator("${name}", overlay = true, max_bars_back = 500)\n\nlet len = input.int(14, title = "Length", min = 1, max = 500)\nlet ma = ta.sma(close, len)\nplot(ma, title = "SMA", color = color.info, linewidth = 2)\n`,
      version: 1,
      lastCompile: null,
      synced: false,
      serverSynced: false,
    };
    dirtyScriptIdsRef.current.add(scriptId);
    setScripts((prev) => [...prev, newItem]);
    setActiveId(newItem.scriptId);
    setStatusMessage(`Created '${name}'`);
  };

  const handleCreateBot = () => {
    const num = scripts.length + 1;
    const name = `Custom Bot ${num}`;
    const scriptId = makeScriptId();
    const newItem: EditorScriptItem = {
      scriptId,
      name,
      source: buildStarterAlgoSource(name),
      version: 1,
      lastCompile: null,
      synced: false,
      serverSynced: false,
    };
    dirtyScriptIdsRef.current.add(scriptId);
    setScripts((prev) => [...prev, newItem]);
    setActiveId(newItem.scriptId);
    setStatusMessage(`Created bot script '${name}'`);
  };

  const handleRunLocalBot = useCallback(async () => {
    if (!activeScript) return;
    setIsAttachingLocal(true);
    setStatusMessage(null);
    try {
      const compiled = activeScript.lastCompile?.ok ? activeScript.lastCompile : await runCompile();
      if (!compiled?.ok || !compiled.rx5Bytes || !compiled.manifest) {
        return;
      }
      if (compiled.manifest.mode !== 'algo') {
        setStatusMessage(
          'Only algo(...) scripts can run locally on chart — click "New Bot" or declare algo(...)',
        );
        return;
      }

      const signedPkg = await signRx5PackageBytes(compiled.rx5Bytes);
      const target = getActiveChartCommandTarget(symbol, timeframe);
      const bridge =
        (target.targetContextId ? getChartIndicatorBridge(target.targetContextId) : null) ??
        getActiveChartIndicatorBridge();
      const contextId = target.targetContextId || bridge?.contextId || 'active-chart';
      const targetSymbol =
        (target.symbol || bridge?.getSymbol?.() || symbol || 'EURUSD').trim().toUpperCase() || 'EURUSD';
      const targetTimeframe =
        (target.timeframe || bridge?.getTimeframe?.() || timeframe || 'M1').trim() || 'M1';
      const warmupBars = extractWarmupBarsFromBridge(bridge);

      const inputs: Record<string, number | boolean | string> = {};
      for (const inp of compiled.manifest.inputs) {
        inputs[inp.id] = inp.defval;
      }
      const persisted = loadPersistedBotSettings(activeScript.scriptId, targetSymbol);
      if (persisted?.inputs) {
        Object.assign(inputs, persisted.inputs);
      }
      if (activeInputOverrides) {
        Object.assign(inputs, activeInputOverrides);
      }

      await localAlgoRunner.attachBot({
        contextId,
        scriptId: activeScript.scriptId,
        name: activeScript.name,
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        rx5Bytes: signedPkg.rx5Bytes,
        rx5Sha256: signedPkg.rx5Sha256,
        inputs,
        warmupBars,
      });

      const isAlgoOn = useSettingsStore.getState().automation.enableStrategies;
      if (!isAlgoOn) {
        setStatusMessage(
          `Running '${activeScript.name}' locally on ${targetSymbol} ${targetTimeframe} (Algo Trading is OFF — click Algo Trading in Top Toolbar to enable orders)`,
        );
      } else {
        setStatusMessage(
          `Running '${activeScript.name}' locally on ${targetSymbol} ${targetTimeframe} (chart live execution active)`,
        );
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsAttachingLocal(false);
    }
  }, [activeInputOverrides, activeScript, runCompile, symbol, timeframe]);

  const handleDeployBot = useCallback(async () => {
    if (!activeScript) return;
    setIsDeployingBot(true);
    setStatusMessage(null);
    try {
      const compiled = activeScript.lastCompile?.ok ? activeScript.lastCompile : await runCompile();
      if (!compiled?.ok || !compiled.rx5Bytes || !compiled.manifest) {
        return;
      }
      if (compiled.manifest.mode !== 'algo') {
        setStatusMessage(
          'Only algo(...) scripts can be deployed as live bots — click "New Bot" or declare algo(...)',
        );
        return;
      }
      if (!syncService) {
        setStatusMessage('Sign in to a Demo account to deploy live bots');
        return;
      }

      const signedPkg = await signRx5PackageBytes(compiled.rx5Bytes);
      const rx5Base64 = uint8ToBase64(signedPkg.rx5Bytes);
      const saved = await syncService.upsertScript({
        script_id: activeScript.scriptId,
        broker_id: '',
        account_login: 0,
        name: activeScript.name,
        mode: compiled.manifest.mode,
        source_orrnn: activeScript.source,
        rx5_sha256: signedPkg.rx5Sha256,
        rx5_base64: rx5Base64,
        rx5_bytes_b64: rx5Base64,
        manifest: compiled.manifest,
        version: activeScript.version,
        base_version: activeScript.serverSynced ? activeScript.version : undefined,
      });
      updateActiveScript({ version: saved.version, synced: true, serverSynced: true });

      const inputsJson: Record<string, unknown> = {};
      for (const inp of compiled.manifest.inputs) {
        inputsJson[inp.id] = inp.defval;
      }
      if (activeInputOverrides) {
        Object.assign(inputsJson, activeInputOverrides);
      }

      const targetSymbol = symbol.trim().toUpperCase() || 'EURUSD';
      const targetTimeframe = timeframe.trim() || 'M1';
      const botClient = liveBotsAdapter ?? liveBotsService;
      const deployed = await botClient.upsertBot(createScriptUuid(), {
        script_id: activeScript.scriptId,
        rx5_sha256: signedPkg.rx5Sha256,
        symbol: targetSymbol,
        timeframe: targetTimeframe,
        inputs_json: inputsJson,
        risk_limits_json: {
          max_lots: 1.0,
          max_daily_loss_pct: 5.0,
          max_orders_per_min: 30,
          allowed_symbols: [targetSymbol],
        },
        magic_number: deriveBotMagicNumber(activeScript.scriptId, targetSymbol),
        base_entity_rev: 0,
      });

      setStatusMessage(
        `Deployed bot '${activeScript.name}' (${targetSymbol} ${targetTimeframe}) — click Start in Live Bots`,
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('rtx:live-bots-refresh', { detail: { botId: deployed.bot_id } }),
        );
      }
      onBotDeployed?.(deployed);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsDeployingBot(false);
    }
  }, [
    activeInputOverrides,
    activeScript,
    liveBotsAdapter,
    onBotDeployed,
    runCompile,
    symbol,
    syncService,
    timeframe,
    updateActiveScript,
  ]);

  const handleRemoveFromChart = useCallback(async () => {
    if (!indicatorHost || !activeChartInstance) return;
    setIsRemovingFromChart(true);
    setStatusMessage(null);
    try {
      await indicatorHost.removeIndicator(activeChartInstance.instanceId);
      setStatusMessage(`Removed '${activeChartInstance.title}' from chart`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRemovingFromChart(false);
    }
  }, [activeChartInstance, indicatorHost]);

  const handleDeleteScript = async (scriptId: string) => {
    if (scripts.length <= 1) return;
    const target = scripts.find((item) => item.scriptId === scriptId);
    if (target) {
      const mode = target.lastCompile?.manifest?.mode ?? inferEditorScriptMode(target.source);
      await deleteLocalOrrnnScript(folderForScriptMode(mode), target.name).catch(() => false);
    }
    if (syncService) {
      await syncService.deleteScript(scriptId).catch(() => undefined);
    }
    dirtyScriptIdsRef.current.delete(scriptId);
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

  const syncAutocompleteFromCursor = useCallback(
    (source: string, cursorPos: number, forceOpen = false) => {
      const ctx = extractCursorTokenContext(source, cursorPos);
      setHoverApiEntry(ctx.callEntry);
      const isNamespacePrefix = ctx.token.includes('.') && /^[a-z][a-z0-9_.]*$/i.test(ctx.token);
      if (forceOpen || isNamespacePrefix) {
        const matches = matchOrrnnAutocomplete(ctx.token, 10);
        const exactOnly = !forceOpen && matches.length === 1 && matches[0].name === ctx.token;
        if (matches.length > 0 && !exactOnly) {
          setAcItems(matches);
          setAcSelectedIdx(0);
          setAcSpan({ start: ctx.start, end: cursorPos });
          setAcOpen(true);
          return;
        }
      }
      setAcOpen(false);
    },
    [],
  );

  const applyAutocompleteItem = useCallback(
    (entry: OrrnnApiEntry) => {
      if (!activeScript) return;
      const before = activeScript.source.slice(0, acSpan.start);
      const after = activeScript.source.slice(acSpan.end);
      const nextSource = `${before}${entry.name}${after}`;
      const nextCursor = before.length + entry.name.length;
      dirtyScriptIdsRef.current.add(activeScript.scriptId);
      updateActiveScript({ source: nextSource, lastCompile: null, synced: false });
      setAcOpen(false);
      setHoverApiEntry(entry);
      const el = textareaRef.current;
      if (el) {
        requestAnimationFrame(() => {
          el.focus();
          el.selectionStart = el.selectionEnd = nextCursor;
        });
      }
    },
    [acSpan.end, acSpan.start, activeScript, updateActiveScript],
  );

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const target = e.currentTarget;
    if ((e.ctrlKey || e.metaKey) && e.code === 'Space') {
      e.preventDefault();
      syncAutocompleteFromCursor(target.value, target.selectionStart, true);
      return;
    }
    if (acOpen && acItems.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAcSelectedIdx((prev) => (prev + 1) % acItems.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAcSelectedIdx((prev) => (prev - 1 + acItems.length) % acItems.length);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setAcOpen(false);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const item = acItems[acSelectedIdx] ?? acItems[0];
        if (item) applyAutocompleteItem(item);
        return;
      }
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const nextSource = `${target.value.slice(0, start)}  ${target.value.slice(end)}`;
      if (activeScript) dirtyScriptIdsRef.current.add(activeScript.scriptId);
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

  const activeChartTarget = useMemo(() => {
    const target = getActiveChartCommandTarget(symbol, timeframe);
    const bridge =
      (target.targetContextId ? getChartIndicatorBridge(target.targetContextId) : null) ??
      getActiveChartIndicatorBridge();
    const activeContextId = target.targetContextId || bridge?.contextId || 'active-chart';
    const activeSymbol =
      (target.symbol || bridge?.getSymbol?.() || symbol || 'EURUSD').trim().toUpperCase() || 'EURUSD';
    const activeTimeframe =
      (target.timeframe || bridge?.getTimeframe?.() || timeframe || 'M1').trim() || 'M1';
    return { activeContextId, activeSymbol, activeTimeframe };
  }, [symbol, timeframe, strategyPropsOpen]);

  const strategyOpenPositionsCount = useMemo(() => {
    const sym = activeChartTarget.activeSymbol;
    return storePositions.filter((pos) => String(pos.symbol || '').trim().toUpperCase() === sym).length;
  }, [activeChartTarget.activeSymbol, storePositions]);

  const strategyAvailableSymbols = useMemo(() => {
    const keys = Object.keys(storeTicks || {});
    return keys.length > 0 ? keys : undefined;
  }, [storeTicks]);

  const strategyPersistedSettings = useMemo(() => {
    if (!activeScript || !strategyPropsOpen) return null;
    return loadPersistedBotSettings(activeScript.scriptId, activeChartTarget.activeSymbol);
  }, [activeChartTarget.activeSymbol, activeScript, strategyPropsOpen]);

  const strategyAttachedBot = useMemo(() => {
    if (!activeScript || !strategyPropsOpen) return null;
    const byChart = localAlgoRunner.getAttachedBot(
      activeChartTarget.activeContextId,
      activeChartTarget.activeSymbol,
    );
    if (byChart && byChart.scriptId === activeScript.scriptId) return byChart;
    const byContext = localAlgoRunner.getAttachedBot(activeChartTarget.activeContextId);
    if (byContext && byContext.scriptId === activeScript.scriptId) return byContext;
    return null;
  }, [
    activeChartTarget.activeContextId,
    activeChartTarget.activeSymbol,
    activeScript,
    localAttachedBots,
    strategyPropsOpen,
  ]);

  const strategyInitialValues = useMemo(() => {
    const merged: Record<string, number | boolean | string> = {};
    if (compiledManifest) {
      for (const inp of compiledManifest.inputs) {
        merged[inp.id] = inp.defval;
      }
    }
    if (strategyPersistedSettings?.inputs) {
      Object.assign(merged, strategyPersistedSettings.inputs);
    }
    if (strategyAttachedBot?.inputs) {
      Object.assign(merged, strategyAttachedBot.inputs);
    }
    if (activeInputOverrides) {
      Object.assign(merged, activeInputOverrides);
    }
    return merged;
  }, [activeInputOverrides, compiledManifest, strategyAttachedBot, strategyPersistedSettings]);

  const handleStrategyPropertiesConfirm = useCallback(
    async (payload: StrategyPropertiesResult) => {
      if (!activeScript) return;
      setStrategyPropsSubmitting(true);
      try {
        const target = getActiveChartCommandTarget(symbol, timeframe);
        const bridge =
          (target.targetContextId ? getChartIndicatorBridge(target.targetContextId) : null) ??
          getActiveChartIndicatorBridge();
        const activeContextId = target.targetContextId || bridge?.contextId || 'active-chart';
        const activeSymbol =
          (target.symbol || bridge?.getSymbol?.() || symbol || 'EURUSD').trim().toUpperCase() || 'EURUSD';
        const activeTimeframe =
          (target.timeframe || bridge?.getTimeframe?.() || timeframe || 'M1').trim() || 'M1';

        const attachedOnChart =
          localAlgoRunner.getAttachedBot(activeContextId, activeSymbol) ??
          localAlgoRunner.getAttachedBot(activeContextId);
        const isSameScriptAttached = attachedOnChart?.scriptId === activeScript.scriptId;

        if (isSameScriptAttached && attachedOnChart) {
          const submissionKey = JSON.stringify(payload.inputs);
          const forceApply = strategyPropsForceKey === submissionKey;
          const updateRes = await localAlgoRunner.updateBotInputs(
            attachedOnChart.botKey,
            payload.inputs,
            {
              symbol: activeSymbol,
              allowLiveTrading: payload.allowLiveTrading,
              visible: payload.visible,
              allowedTimeframes: payload.allowedTimeframes,
              forceApplyWithOpenPositions: forceApply,
            },
          );
          if (!updateRes.ok) {
            if (updateRes.unsafeReasons && updateRes.unsafeReasons.length > 0 && !forceApply) {
              setStrategyPropsForceKey(submissionKey);
              setStrategyPropsUnsafeWarning(
                `${updateRes.unsafeReasons.join('; ')} — Click OK again to confirm and apply.`,
              );
              return;
            }
            setStatusMessage(updateRes.error ?? 'Failed to update local bot inputs');
            return;
          }
        }

        setInputOverridesByScript((prev) => ({
          ...prev,
          [activeScript.scriptId]: payload.inputs,
        }));
        setVisibleOnChart(payload.visible);
        savePersistedBotSettings({
          scriptId: activeScript.scriptId,
          symbol: activeSymbol,
          timeframe: activeTimeframe,
          inputs: payload.inputs,
          allowLiveTrading: payload.allowLiveTrading,
          visible: payload.visible,
          ...(payload.allowedTimeframes.length > 0
            ? { allowedTimeframes: payload.allowedTimeframes }
            : {}),
          updatedAt: new Date().toISOString(),
        });
        setStatusMessage(
          isSameScriptAttached
            ? `Updated running strategy inputs for '${activeScript.name}' (${activeSymbol} ${activeTimeframe})`
            : `Saved strategy inputs for '${activeScript.name}' (${activeSymbol} ${activeTimeframe})`,
        );
        setStrategyPropsUnsafeWarning(null);
        setStrategyPropsForceKey(null);
        setStrategyPropsOpen(false);
      } finally {
        setStrategyPropsSubmitting(false);
      }
    },
    [activeScript, strategyPropsForceKey, symbol, timeframe],
  );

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
            onChange={(e) => {
              if (activeScript) dirtyScriptIdsRef.current.add(activeScript.scriptId);
              updateActiveScript({ name: e.currentTarget.value, synced: false });
            }}
            className="h-7 w-48 min-w-0 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
          />
          {compiledManifest && (
            <span className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
              <Layers className="h-3 w-3" aria-hidden="true" />
              {compiledManifest.mode} · {compiledManifest.overlay ? tr('Overlay (Pane 0)') : tr('Sub-Pane')}
            </span>
          )}
          {activeLocalBot && (
            <span
              data-testid="orrnn-local-bot-badge"
              title={tr('Local chart bot attached to chart')}
              className={`inline-flex items-center gap-1 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[10px] font-medium ${
                algoTradingEnabled
                  ? 'border-[var(--color-profit)] bg-[var(--color-profit-dimmer)] text-[var(--color-profit)]'
                  : 'border-[var(--color-warning)] bg-[var(--color-warning-dim)] text-[var(--color-warning)]'
              }`}
            >
              <Bot className="h-3 w-3" aria-hidden="true" />
              {activeLocalBot.symbol} {activeLocalBot.timeframe} ·{' '}
              {algoTradingEnabled ? tr('Algo ON') : tr('Algo OFF')}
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
            data-testid="orrnn-new-bot-btn"
            onClick={handleCreateBot}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-tertiary)]"
          >
            <Bot className="h-3.5 w-3.5 text-[var(--color-info)]" aria-hidden="true" />
            {tr('New Bot')}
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
            data-testid="orrnn-save-local-btn"
            title={tr('Compile & Save .orrnn + .rx5 locally (Ctrl+S)')}
            onClick={() => void handleSaveSync()}
            disabled={isSyncing}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-tertiary)] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            {tr('Save Local')}
          </button>

          <button
            type="button"
            data-testid="orrnn-data-folder-btn"
            title={tr('Open local Orrnn data folder')}
            onClick={() => {
              void openLocalDataFolder(folderForScriptMode(activeScriptMode)).then((res) => {
                if (res?.message) {
                  setStatusMessage(res.message);
                } else if (res?.path) {
                  setStatusMessage(`Local data folder: ${res.path}`);
                }
              });
            }}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-tertiary)]"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            {tr('Data Folder')}
          </button>

          <button
            type="button"
            onClick={async () => {
              const res = activeScript?.lastCompile?.ok ? activeScript.lastCompile : await runCompile();
              if (res?.ok && res.manifest) {
                if (res.manifest.mode === 'algo' || activeScriptMode === 'algo') {
                  setStrategyPropsUnsafeWarning(null);
                  setStrategyPropsForceKey(null);
                  setStrategyPropsOpen(true);
                } else {
                  setInputsDialogOpen(true);
                }
              }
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

          <button
            type="button"
            data-testid="orrnn-remove-chart-btn"
            onClick={() => void handleRemoveFromChart()}
            disabled={!activeChartInstance || isRemovingFromChart}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-loss)] bg-[var(--color-loss-dimmer)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)] disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5 text-[var(--color-loss)]" aria-hidden="true" />
            {tr('Remove from Chart')}
          </button>

          {activeScriptMode === 'algo' && (
            <button
              type="button"
              data-testid="orrnn-run-local-btn"
              title={tr('Run signed .rx5 locally on active chart (chart mode, zero server upload)')}
              onClick={() => void handleRunLocalBot()}
              disabled={isAttachingLocal}
              className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-profit)] bg-[var(--color-profit-dimmer)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)] disabled:opacity-50"
            >
              {isAttachingLocal ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--color-profit)]" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5 text-[var(--color-profit)]" aria-hidden="true" />
              )}
              {tr('Run Local (Chart)')}
            </button>
          )}

          <button
            type="button"
            data-testid="orrnn-deploy-bot-btn"
            title={tr('Optional: Upload signed .rx5 to 24/7 server runner (rtx5-algo)')}
            onClick={() => void handleDeployBot()}
            disabled={isDeployingBot}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-warning)] bg-[var(--color-warning-dim)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)] disabled:opacity-50"
          >
            {isDeployingBot ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--color-warning)]" aria-hidden="true" />
            ) : (
              <Bot className="h-3.5 w-3.5 text-[var(--color-warning)]" aria-hidden="true" />
            )}
            {tr('Deploy 24/7')}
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
              onChange={(e) => {
                const nextValue = e.currentTarget.value;
                const cursor = e.currentTarget.selectionStart;
                if (activeScript) dirtyScriptIdsRef.current.add(activeScript.scriptId);
                updateActiveScript({
                  source: nextValue,
                  lastCompile: null,
                  synced: false,
                });
                syncAutocompleteFromCursor(nextValue, cursor, false);
              }}
              onClick={(e) => syncAutocompleteFromCursor(e.currentTarget.value, e.currentTarget.selectionStart, false)}
              onKeyUp={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || (!acOpen && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))) {
                  syncAutocompleteFromCursor(e.currentTarget.value, e.currentTarget.selectionStart, false);
                }
              }}
              onKeyDown={handleEditorKeyDown}
              onScroll={(e) => {
                if (gutterRef.current) {
                  gutterRef.current.scrollTop = e.currentTarget.scrollTop;
                }
              }}
              style={{ fontFamily: 'var(--font-mono)' }}
              className="h-full w-full flex-1 resize-none border-0 bg-transparent px-3 py-2 text-[12px] leading-[18px] text-[var(--text-primary)] focus:outline-none select-text"
            />
            {acOpen && acItems.length > 0 && (
              <div
                role="listbox"
                aria-label={tr('Orrnn autocomplete')}
                data-testid="orrnn-autocomplete-popup"
                className="absolute bottom-2 left-12 z-20 max-h-48 w-96 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] py-1 shadow-lg"
              >
                {acItems.map((item, idx) => {
                  const isSel = idx === acSelectedIdx;
                  return (
                    <button
                      key={item.name}
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      onMouseDown={(ev) => {
                        ev.preventDefault();
                        applyAutocompleteItem(item);
                      }}
                      className={`flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left text-[11px] ${
                        isSel
                          ? 'bg-[var(--bg-quaternary)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span style={{ fontFamily: 'var(--font-mono)' }} className="font-medium text-[var(--color-info)]">
                        {item.name}
                      </span>
                      <span className="truncate text-[10px] text-[var(--text-tertiary)]">{item.summary}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {hoverApiEntry && (
            <div
              data-testid="orrnn-api-hint"
              className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-primary)] bg-[var(--bg-secondary)] px-3 py-1 text-[10px]"
            >
              <span style={{ fontFamily: 'var(--font-mono)' }} className="truncate font-medium text-[var(--color-info)]">
                {hoverApiEntry.signature}
              </span>
              <span className="truncate text-[var(--text-secondary)]">{hoverApiEntry.summary}</span>
            </div>
          )}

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

      <StrategyPropertiesDialog
        isOpen={strategyPropsOpen}
        manifest={compiledManifest}
        scriptName={activeScript?.name}
        symbol={activeChartTarget.activeSymbol}
        timeframe={activeChartTarget.activeTimeframe}
        mode={strategyAttachedBot ? 'edit' : 'attach'}
        initialValues={strategyInitialValues}
        initialAllowLiveTrading={
          strategyAttachedBot?.allowLiveTrading ??
          strategyPersistedSettings?.allowLiveTrading ??
          true
        }
        initialVisible={
          strategyAttachedBot?.visible ??
          strategyPersistedSettings?.visible ??
          visibleOnChart
        }
        initialAllowedTimeframes={
          strategyAttachedBot?.allowedTimeframes ??
          strategyPersistedSettings?.allowedTimeframes
        }
        openPositionsCount={strategyOpenPositionsCount}
        availableSymbols={strategyAvailableSymbols}
        unsafeChangeWarning={strategyPropsUnsafeWarning}
        isSubmitting={strategyPropsSubmitting}
        onConfirm={handleStrategyPropertiesConfirm}
        onClose={() => {
          setStrategyPropsOpen(false);
          setStrategyPropsUnsafeWarning(null);
          setStrategyPropsForceKey(null);
        }}
      />
    </div>
  );
};

export default OrrnnEditorPanel;
