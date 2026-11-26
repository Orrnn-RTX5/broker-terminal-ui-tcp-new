import React, { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  Bot,
  Clock,
  Cpu,
  FileText,
  Hash,
  Eye,
  EyeOff,
  Lock,
  Monitor,
  OctagonX,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  localAlgoRunner,
  type LocalAttachedBotState,
} from '../orrnn-editor/localAlgoRunner';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useDialogFocusScope } from '../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../hooks/useDraggableSheet';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import {
  getAccessToken,
  getCommittedBrokerAccountSessionScope,
} from '../../services/brokerSession';
import {
  onWorkspaceSyncEvent,
  type DecodedWorkspaceSyncEvent,
  type WorkspaceSyncEventListener,
} from '../../services/binaryTcpMarketStream';
import { resolveDisplayAccountType, type TradingAccountType } from '../../services/tradingAccountType';
import { useAppStore } from '../../store/useAppStore';
import { decodeJwtPayload } from '../../utils/jwt';
import { AlgoConsentModal } from './AlgoConsentModal';
import {
  AlgoApiError,
  AlgoConflictError,
  AlgoConsentRequiredError,
  AlgoResyncRequiredError,
  DEFAULT_ALGO_WAIVER_VERSION,
  applyBotDeltaToList,
  formatShortSha256,
  liveBotsService,
  parseWorkspaceSyncPayload,
  type AlgoBotAction,
  type AlgoBotInstance,
  type AlgoBotLogEntry,
  type AlgoBotStatus,
  type AlgoConsentResponse,
  type AlgoConsentStatus,
  type AlgoWorkspaceDelta,
  type LiveBotsService,
  type WorkspaceScriptSummary,
} from './liveBotsService';

export interface LiveBotsPanelProps {
  service?: LiveBotsService;
  brokerId?: string;
  accountLogin?: number | string | null;
  accountMode?: TradingAccountType;
  isInvestor?: boolean;
  subscribeSyncEvents?: (listener: WorkspaceSyncEventListener) => () => void;
}

const MAX_LOG_ENTRIES = 250;

const STATUS_META: Record<
  AlgoBotStatus,
  { label: string; bgVar: string; textVar: string; borderVar: string }
> = {
  running: {
    label: 'running',
    bgVar: 'var(--color-profit-dim)',
    textVar: 'var(--color-profit)',
    borderVar: 'var(--color-profit)',
  },
  stopped: {
    label: 'stopped',
    bgVar: 'var(--bg-quaternary)',
    textVar: 'var(--text-secondary)',
    borderVar: 'var(--border-secondary)',
  },
  paused_divergence: {
    label: 'paused_divergence',
    bgVar: 'var(--color-warning-dim)',
    textVar: 'var(--color-warning)',
    borderVar: 'var(--color-warning)',
  },
  circuit_open: {
    label: 'circuit_open',
    bgVar: 'var(--color-loss-dimmer)',
    textVar: 'var(--color-warning)',
    borderVar: 'var(--color-warning)',
  },
  killed: {
    label: 'killed',
    bgVar: 'var(--color-loss-dim)',
    textVar: 'var(--color-loss)',
    borderVar: 'var(--color-loss)',
  },
};

interface LocalBotLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

/** Defensive view of a local (MT5 chart) bot; botKey/logs may be absent on older runners. */
type LocalBotView = LocalAttachedBotState & {
  botKey?: string;
  logs?: LocalBotLogEntry[];
};

type BotModeFilter = 'all' | 'local' | 'server';

const localBotKeyOf = (bot: LocalBotView): string => bot.botKey ?? bot.contextId;

const readLocalBots = (): LocalBotView[] => {
  try {
    const list = localAlgoRunner.listAttachedBots() as LocalBotView[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

const LOCAL_STATUS_META: Record<
  LocalAttachedBotState['status'],
  { label: string; bgVar: string; textVar: string; borderVar: string }
> = {
  running: {
    label: 'running',
    bgVar: 'var(--color-profit-dim)',
    textVar: 'var(--color-profit)',
    borderVar: 'var(--color-profit)',
  },
  paused_algo_off: {
    label: 'paused (Algo OFF)',
    bgVar: 'var(--color-warning-dim)',
    textVar: 'var(--color-warning)',
    borderVar: 'var(--color-warning)',
  },
  error: {
    label: 'error',
    bgVar: 'var(--color-loss-dim)',
    textVar: 'var(--color-loss)',
    borderVar: 'var(--color-loss)',
  },
};

const KILLED_START_TOOLTIP = 'Killed bots cannot be restarted — deploy a new bot from Automated Strategies';

const formatLogTimestamp = (value: string): string => {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  const dt = new Date(parsed);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}.${pad(dt.getUTCMonth() + 1)}.${pad(dt.getUTCDate())} ${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
};

const createLogEntry = (
  bot: Pick<AlgoBotInstance, 'bot_id' | 'rx5_sha256' | 'grant_id' | 'runner_epoch' | 'magic_number'>,
  level: AlgoBotLogEntry['level'],
  message: string,
  source = 'terminal-live-bots',
): AlgoBotLogEntry => ({
  id: `${bot.bot_id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  timestamp: new Date().toISOString(),
  level,
  bot_id: bot.bot_id,
  rx5_sha256: bot.rx5_sha256,
  grant_id: bot.grant_id,
  runner_epoch: bot.runner_epoch,
  magic_number: bot.magic_number,
  message,
  source,
});

interface KillConfirmDialogProps {
  bot: AlgoBotInstance | null;
  busy: boolean;
  onConfirm: (bot: AlgoBotInstance) => void;
  onCancel: () => void;
}

const KillConfirmDialog: React.FC<KillConfirmDialogProps> = ({
  bot,
  busy,
  onConfirm,
  onCancel,
}) => {
  const tr = useUiTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const isOpen = bot !== null;

  useDialogFocusScope({
    isOpen,
    dialogRef,
    onClose: onCancel,
    initialFocusRef: cancelRef,
    closeOnEscape: !busy,
  });

  const { dragStyle, dragHandleProps } = useDraggableSheet({
    isOpen,
    elementRef: dialogRef,
  });

  if (!bot) return null;

  return createPortal(
    <div
      className="rtx-confirm-dialog-backdrop fixed inset-0 flex items-center justify-center p-4"
      data-testid="algo-kill-confirm-backdrop"
      style={{ zIndex: 'var(--z-modal)', backgroundColor: 'transparent' }}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-shortcut-scope="local"
        data-testid="algo-kill-confirm-dialog"
        tabIndex={-1}
        className="rtx-confirm-dialog rtx-legacy-sheet flex w-full max-w-[440px] flex-col overflow-hidden"
        style={{
          ...dragStyle,
          backgroundColor: 'var(--bg-secondary)',
          color: 'var(--text-primary)',
          borderWidth: '1px',
          borderStyle: 'solid',
          borderColor: 'var(--color-loss)',
          borderRadius: 'var(--radius-md)',
          boxShadow: 'var(--shadow-xl)',
          fontFamily: 'var(--font-sans)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="rtx-confirm-dialog__header rtx-legacy-sheet__header flex items-center justify-between gap-2 px-4 py-2.5"
          style={{
            backgroundColor: 'var(--bg-tertiary)',
            borderBottomWidth: '1px',
            borderBottomStyle: 'solid',
            borderBottomColor: 'var(--border-primary)',
          }}
          {...dragHandleProps}
        >
          <div className="flex items-center gap-2">
            <OctagonX size={16} style={{ color: 'var(--color-loss)' }} aria-hidden="true" />
            <span id={titleId} className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {tr('Confirm Emergency Bot Kill')}
            </span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            aria-label={tr('Close kill confirmation')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-sm"
            style={{ color: 'var(--text-secondary)', backgroundColor: 'transparent' }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div
          id={bodyId}
          className="rtx-confirm-dialog__content rtx-legacy-sheet__body space-y-2.5 p-4 text-xs"
          style={{ backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
        >
          <p style={{ color: 'var(--text-primary)' }}>
            {tr('Killing a server-side algo bot revokes its execution grant and transitions it permanently to killed status. A killed bot cannot be restarted.')}
          </p>
          <div
            className="space-y-1 rounded p-2.5 font-mono text-2xs"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--border-primary)',
              color: 'var(--text-secondary)',
            }}
          >
            <div>Bot ID: {bot.bot_id}</div>
            <div>Script: {bot.script_name}</div>
            <div>Target: {bot.symbol} / {bot.timeframe} · Magic {bot.magic_number}</div>
            <div>Entity Rev: {bot.entity_rev} · Epoch {bot.runner_epoch}</div>
          </div>
        </div>

        <div
          className="rtx-confirm-dialog__footer rtx-legacy-sheet__footer flex items-center justify-end gap-2 px-4 py-2.5"
          style={{
            backgroundColor: 'var(--bg-tertiary)',
            borderTopWidth: '1px',
            borderTopStyle: 'solid',
            borderTopColor: 'var(--border-primary)',
          }}
        >
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rtx-confirm-dialog__cancel rounded px-3.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-quaternary)',
              color: 'var(--text-primary)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--border-secondary)',
            }}
          >
            {tr('Cancel')}
          </button>
          <button
            type="button"
            data-testid="algo-kill-confirm-button"
            onClick={() => onConfirm(bot)}
            disabled={busy}
            className="rtx-confirm-dialog__confirm rtx-confirm-dialog__confirm--danger rtx-legacy-sheet__danger inline-flex items-center gap-1.5 rounded px-4 py-1.5 text-xs font-semibold"
            style={{
              backgroundColor: 'var(--color-loss)',
              color: 'var(--text-inverse)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--color-loss)',
            }}
          >
            <OctagonX size={14} aria-hidden="true" />
            {busy ? tr('Killing Bot...') : tr('Confirm Kill')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

/**
 * Terminal Live Bots control panel synced over /api/v2/workspace/algos/* and 0x3A EventKind = 8.
 * Enforces mandatory Trader Risk Waiver e-Consent before enabling bots and handles optimistic CAS conflicts.
 */
export const LiveBotsPanel: React.FC<LiveBotsPanelProps> = ({
  service = liveBotsService,
  brokerId: propBrokerId,
  accountLogin: propAccountLogin,
  accountMode: propAccountMode,
  isInvestor: propIsInvestor,
  subscribeSyncEvents = onWorkspaceSyncEvent,
}) => {
  const tr = useUiTranslation();
  const storeAccountId = useAppStore((state) => state.accountId);
  const storeAccount = useAppStore((state) => state.account);
  const storeAccounts = useAppStore((state) => state.savedAccounts);
  const storeAuthToken = useAppStore((state) => state.authToken);

  const committedScope = getCommittedBrokerAccountSessionScope();
  const resolvedBrokerId = (propBrokerId ?? committedScope.brokerId ?? '').trim();
  const resolvedLoginRaw = propAccountLogin ?? storeAccountId ?? committedScope.accountId ?? null;
  const resolvedLoginNum = Number(resolvedLoginRaw);
  const activeLogin = Number.isFinite(resolvedLoginNum) && resolvedLoginNum > 0 ? resolvedLoginNum : null;

  const matchedAccount = useMemo(() => {
    if (!activeLogin || !Array.isArray(storeAccounts)) return undefined;
    return storeAccounts.find((item) => Number(item.login) === activeLogin);
  }, [activeLogin, storeAccounts]);

  const jwtClaims = useMemo(
    () => decodeJwtPayload(storeAuthToken ?? getAccessToken()),
    [storeAuthToken],
  );

  const [bots, setBots] = useState<AlgoBotInstance[]>([]);
  const [scripts, setScripts] = useState<WorkspaceScriptSummary[]>([]);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [logScope, setLogScope] = useState<'selected' | 'all'>('selected');
  const [logs, setLogs] = useState<AlgoBotLogEntry[]>([]);
  const [lastRev, setLastRev] = useState(0);
  const [loading, setLoading] = useState(true);
  const [mutatingBotId, setMutatingBotId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<{
    botId: string;
    message: string;
    currentEntityRev?: number;
  } | null>(null);
  const [consentStatus, setConsentStatus] = useState<AlgoConsentStatus>({
    consented: false,
    waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
    algo_live_accounts_enabled: false,
  });
  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const [pendingStartBot, setPendingStartBot] = useState<AlgoBotInstance | null>(null);
  const [killConfirmBot, setKillConfirmBot] = useState<AlgoBotInstance | null>(null);
  const [localBots, setLocalBots] = useState<LocalBotView[]>(() => readLocalBots());
  const [selectedLocalKey, setSelectedLocalKey] = useState<string | null>(null);
  const [modeFilter, setModeFilter] = useState<BotModeFilter>('all');
  /** Killed server bots are history: hidden by default unless the user opts in. */
  const [showKilledHistory, setShowKilledHistory] = useState(false);
  /** Bots killed during this session stay visible so the user sees the result and can Remove them. */
  const [sessionKilledIds, setSessionKilledIds] = useState<Set<string>>(() => new Set());
  const algoTradingEnabled = useSettingsStore((s) => s.automation.enableStrategies);

  useEffect(() => {
    const sync = () => setLocalBots(readLocalBots());
    sync();
    return localAlgoRunner.subscribe(sync);
  }, []);

  const lastRevRef = useRef(0);
  const scriptsMapRef = useRef<Map<string, string>>(new Map());
  const broadcastRef = useRef<BroadcastChannel | null>(null);
  const resyncInFlightRef = useRef(false);

  const resolvedAccountMode: TradingAccountType = useMemo(() => {
    if (propAccountMode) return propAccountMode;
    if (consentStatus.account_mode) return consentStatus.account_mode;
    const storedAccountType = typeof window !== 'undefined'
      ? window.localStorage.getItem('account_type')
      : null;
    return resolveDisplayAccountType(
      matchedAccount,
      storeAccount,
      jwtClaims,
      storedAccountType ? { account_type: storedAccountType } : undefined,
    );
  }, [propAccountMode, consentStatus.account_mode, matchedAccount, storeAccount, jwtClaims]);

  const isInvestorSession = Boolean(
    propIsInvestor
    ?? (consentStatus.investor_read_only === true
      || jwtClaims?.investor === true
      || jwtClaims?.is_investor === true
      || jwtClaims?.read_only === true),
  );

  const liveAccountsDisabled = !consentStatus.algo_live_accounts_enabled;
  const blockedRealAccount = resolvedAccountMode === 'real' && liveAccountsDisabled;

  const appendLogs = useCallback((entries: readonly AlgoBotLogEntry[]) => {
    if (entries.length === 0) return;
    setLogs((prev) => {
      const seen = new Set(prev.map((item) => item.id));
      const merged = [...entries.filter((item) => !seen.has(item.id)), ...prev];
      return merged.slice(0, MAX_LOG_ENTRIES);
    });
  }, []);

  const hydrateFromSnapshot = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setErrorBanner(null);
    try {
      const [snapshot, consent, provenanceLogs] = await Promise.all([
        service.getSnapshot({ signal }),
        service.getConsentStatus(signal),
        typeof service.getProvenanceLogs === 'function'
          ? service.getProvenanceLogs(signal).catch(() => [])
          : Promise.resolve([]),
      ]);
      if (signal?.aborted) return;

      const scriptMap = new Map<string, string>();
      for (const sc of snapshot.scripts) {
        if (sc.script_id && sc.name) scriptMap.set(sc.script_id, sc.name);
      }
      scriptsMapRef.current = scriptMap;
      lastRevRef.current = snapshot.rev;

      setScripts(snapshot.scripts);
      setBots(snapshot.bots);
      setLastRev(snapshot.rev);
      setConsentStatus(consent);
      setConflictState(null);

      setSelectedBotId((prev) => (
        prev && snapshot.bots.some((b) => b.bot_id === prev)
          ? prev
          : (snapshot.bots[0]?.bot_id ?? null)
      ));

      const seededLogs: AlgoBotLogEntry[] = [];
      for (const bot of snapshot.bots) {
        if (bot.logs && bot.logs.length > 0) {
          seededLogs.push(...bot.logs);
        } else {
          seededLogs.push(
            createLogEntry(
              bot,
              bot.status === 'circuit_open' || bot.status === 'paused_divergence' ? 'warn' : 'info',
              `Snapshot loaded: ${bot.script_name} (${bot.symbol}/${bot.timeframe}) status=${bot.status} rev=${bot.entity_rev} epoch=${bot.runner_epoch}`,
              'snapshot',
            ),
          );
        }
      }
      const combinedLogs: AlgoBotLogEntry[] = [];
      const seenLogIds = new Set<string>();
      for (const entry of [...provenanceLogs, ...seededLogs]) {
        if (seenLogIds.has(entry.id)) continue;
        seenLogIds.add(entry.id);
        combinedLogs.push(entry);
      }
      setLogs(combinedLogs.slice(0, MAX_LOG_ENTRIES));
    } catch (err) {
      if (signal?.aborted) return;
      setErrorBanner(err instanceof Error ? err.message : tr('Failed to load live bots snapshot.'));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [service, tr]);

  const applyIncrementalChanges = useCallback(async (sinceRev: number) => {
    if (resyncInFlightRef.current) return;
    resyncInFlightRef.current = true;
    try {
      let cursor = sinceRev;
      let hasMore = true;
      let guard = 0;
      while (hasMore && guard < 10) {
        guard += 1;
        const prevCursor = cursor;
        const deltaBatch = await service.getChanges(cursor);
        for (const change of deltaBatch.changes) {
          if (change.entity_type === 'algo') {
            setBots((prev) => {
              const next = applyBotDeltaToList(prev, change, scriptsMapRef.current);
              const updated = next.find((item) => item.bot_id === change.entity_id);
              if (change.op === 'delete') {
                appendLogs([
                  {
                    id: `sync-del-${change.rev}-${change.entity_id}`,
                    timestamp: change.created_at ?? new Date().toISOString(),
                    level: 'warn',
                    bot_id: change.entity_id,
                    message: `EventKind=8 catchup rev=${change.rev}: Bot deleted across synced devices`,
                    source: 'eventkind-8',
                  },
                ]);
              } else if (updated) {
                appendLogs([
                  createLogEntry(
                    updated,
                    updated.status === 'killed' || updated.status === 'circuit_open' ? 'warn' : 'info',
                    `EventKind=8 catchup rev=${change.rev}: ${change.op} -> status=${updated.status} entity_rev=${updated.entity_rev} epoch=${updated.runner_epoch}`,
                    'eventkind-8',
                  ),
                ]);
              }
              return next;
            });
          }
          if (change.rev > lastRevRef.current) {
            lastRevRef.current = change.rev;
            setLastRev(change.rev);
          }
        }
        if (deltaBatch.current_rev > lastRevRef.current) {
          lastRevRef.current = deltaBatch.current_rev;
          setLastRev(deltaBatch.current_rev);
        }
        cursor = deltaBatch.next_since_rev;
        hasMore = deltaBatch.has_more && cursor > prevCursor;
      }
    } catch (err) {
      if (err instanceof AlgoResyncRequiredError) {
        await hydrateFromSnapshot();
      } else {
        setErrorBanner(err instanceof Error ? err.message : tr('Failed to resync workspace changes.'));
      }
    } finally {
      resyncInFlightRef.current = false;
    }
  }, [appendLogs, hydrateFromSnapshot, service, tr]);

  const handleIncomingSyncFrame = useCallback((rawEvent: DecodedWorkspaceSyncEvent | Record<string, unknown>) => {
    const evLogin = 'accountLogin' in rawEvent ? Number(rawEvent.accountLogin) : 0;
    if (activeLogin && evLogin > 0 && evLogin !== activeLogin) {
      return;
    }

    const frame = parseWorkspaceSyncPayload(rawEvent);
    if (!frame) return;

    if (frame.kind === 'workspace_invalidation') {
      if (frame.rev > lastRevRef.current) {
        void applyIncrementalChanges(lastRevRef.current);
      }
      return;
    }

    if (!('op' in frame)) return;

    if (
      frame.broker_id
      && resolvedBrokerId
      && frame.broker_id !== resolvedBrokerId
    ) {
      return;
    }
    if (
      frame.account_login
      && activeLogin
      && frame.account_login !== activeLogin
    ) {
      return;
    }

    if (frame.rev <= lastRevRef.current) {
      return;
    }

    if (frame.rev > lastRevRef.current + 1 && lastRevRef.current > 0) {
      void applyIncrementalChanges(lastRevRef.current);
      return;
    }

    lastRevRef.current = frame.rev;
    setLastRev(frame.rev);

    if (frame.entity_type === 'algo') {
      setBots((prev) => {
        const next = applyBotDeltaToList(prev, frame, scriptsMapRef.current);
        const updated = next.find((item) => item.bot_id === frame.entity_id);
        if (frame.op === 'delete') {
          appendLogs([
            {
              id: `sync-del-${frame.rev}-${frame.entity_id}`,
              timestamp: frame.created_at ?? new Date().toISOString(),
              level: 'warn',
              bot_id: frame.entity_id,
              message: `EventKind=8 rev=${frame.rev}: Bot deleted across synced devices`,
              source: 'eventkind-8',
            },
          ]);
        } else if (updated) {
          appendLogs([
            createLogEntry(
              updated,
              updated.status === 'killed' || updated.status === 'circuit_open' ? 'warn' : 'info',
              `EventKind=8 rev=${frame.rev}: ${frame.op} -> status=${updated.status} entity_rev=${updated.entity_rev} epoch=${updated.runner_epoch}`,
              'eventkind-8',
            ),
          ]);
        }
        return next;
      });
      setConflictState((prev) => (prev && prev.botId === frame.entity_id ? null : prev));
    }
  }, [activeLogin, appendLogs, applyIncrementalChanges, resolvedBrokerId]);

  useEffect(() => {
    setConsentStatus((prev) => (prev.account_mode ? { ...prev, account_mode: undefined } : prev));
    const controller = new AbortController();
    void hydrateFromSnapshot(controller.signal);
    return () => controller.abort();
  }, [activeLogin, resolvedBrokerId, hydrateFromSnapshot]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleRefresh = () => {
      void hydrateFromSnapshot();
    };
    window.addEventListener('rtx:live-bots-refresh', handleRefresh);
    return () => {
      window.removeEventListener('rtx:live-bots-refresh', handleRefresh);
    };
  }, [hydrateFromSnapshot]);

  useEffect(() => {
    const unsubscribeStream = subscribeSyncEvents((ev) => {
      handleIncomingSyncFrame(ev);
    });

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined' && (resolvedBrokerId || activeLogin)) {
      const channelName = `rtx5-wsync:${resolvedBrokerId || 'default'}:${activeLogin ?? '0'}`;
      channel = new BroadcastChannel(channelName);
      broadcastRef.current = channel;
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data && typeof event.data === 'object') {
          const data = event.data as Record<string, unknown>;
          if (data.origin_client_id === service.originClientId) return;
          handleIncomingSyncFrame(data);
        }
      };
    }

    return () => {
      unsubscribeStream();
      if (channel) {
        channel.close();
      }
      if (broadcastRef.current === channel) {
        broadcastRef.current = null;
      }
    };
  }, [activeLogin, handleIncomingSyncFrame, resolvedBrokerId, service.originClientId, subscribeSyncEvents]);

  const broadcastDeltaToTabs = useCallback((delta: AlgoWorkspaceDelta) => {
    try {
      broadcastRef.current?.postMessage(delta);
    } catch {
      // BroadcastChannel may be closed during teardown.
    }
  }, []);

  const executeBotTransition = useCallback(async (bot: AlgoBotInstance, action: AlgoBotAction) => {
    setMutatingBotId(bot.bot_id);
    setErrorBanner(null);
    setConflictState(null);

    try {
      const updated = await service.transitionBot(bot.bot_id, action, bot.entity_rev);
      const nextBot: AlgoBotInstance = {
        ...bot,
        ...updated,
        script_name: updated.script_name || bot.script_name,
      };
      setBots((prev) => prev.map((item) => (item.bot_id === nextBot.bot_id ? nextBot : item)));
      if (action === 'kill' || nextBot.status === 'killed') {
        setSessionKilledIds((prev) => {
          if (prev.has(nextBot.bot_id)) return prev;
          const next = new Set(prev);
          next.add(nextBot.bot_id);
          return next;
        });
      }
      if (nextBot.rev && nextBot.rev > lastRevRef.current) {
        lastRevRef.current = nextBot.rev;
        setLastRev(nextBot.rev);
      }

      const logLevel: AlgoBotLogEntry['level'] = action === 'kill' ? 'warn' : 'info';
      appendLogs([
        createLogEntry(
          nextBot,
          logLevel,
          `Action ${action.toUpperCase()} committed (base_entity_rev=${bot.entity_rev} -> entity_rev=${nextBot.entity_rev}, status=${nextBot.status})`,
          'operator',
        ),
      ]);

      if (nextBot.rev) {
        broadcastDeltaToTabs({
          kind: 'workspace_delta',
          broker_id: nextBot.broker_id,
          account_login: nextBot.account_login,
          rev: nextBot.rev,
          entity_type: 'algo',
          entity_id: nextBot.bot_id,
          op: 'status',
          entity_rev: nextBot.entity_rev,
          payload: nextBot,
          origin_client_id: service.originClientId,
        });
      }
    } catch (err) {
      if (err instanceof AlgoConflictError) {
        setConflictState({
          botId: bot.bot_id,
          message: err.message,
          currentEntityRev: err.currentEntityRev,
        });
        appendLogs([
          createLogEntry(
            bot,
            'error',
            `Optimistic CAS conflict on ${action.toUpperCase()} (sent base_entity_rev=${bot.entity_rev}, server rev=${err.currentEntityRev ?? 'unknown'}): ${err.message}`,
            'cas-conflict',
          ),
        ]);
      } else if (err instanceof AlgoConsentRequiredError) {
        setPendingStartBot(bot);
        setConsentStatus((prev) => ({
          ...prev,
          consented: false,
          waiver_version: err.waiverVersion || prev.waiver_version,
        }));
        setConsentModalOpen(true);
      } else if (err instanceof AlgoApiError && err.status === 403) {
        setErrorBanner(err.message);
      } else {
        setErrorBanner(err instanceof Error ? err.message : tr('Failed to update bot status.'));
      }
    } finally {
      setMutatingBotId(null);
    }
  }, [appendLogs, broadcastDeltaToTabs, service, tr]);

  const handleStartClick = useCallback((bot: AlgoBotInstance) => {
    setSelectedBotId(bot.bot_id);
    if (!consentStatus.consented) {
      setPendingStartBot(bot);
      setConsentModalOpen(true);
      return;
    }
    void executeBotTransition(bot, 'start');
  }, [consentStatus.consented, executeBotTransition]);

  const handleStopClick = useCallback((bot: AlgoBotInstance) => {
    setSelectedBotId(bot.bot_id);
    void executeBotTransition(bot, 'stop');
  }, [executeBotTransition]);

  const handleKillClick = useCallback((bot: AlgoBotInstance) => {
    setSelectedBotId(bot.bot_id);
    setKillConfirmBot(bot);
  }, []);

  const handleConfirmKill = useCallback(async (bot: AlgoBotInstance) => {
    await executeBotTransition(bot, 'kill');
    setKillConfirmBot(null);
  }, [executeBotTransition]);

  /** Permanently removes a stopped/killed 24/7 server bot from the list. */
  const handleRemoveClick = useCallback(async (bot: AlgoBotInstance) => {
    if (bot.status !== 'stopped' && bot.status !== 'killed') return;
    const ok = typeof window === 'undefined' || typeof window.confirm !== 'function'
      ? true
      : window.confirm(tr('Remove server bot "{{name}}" ({{symbol}} / {{tf}}) permanently? This cannot be undone.', {
        name: bot.script_name,
        symbol: bot.symbol,
        tf: bot.timeframe,
      }));
    if (!ok) return;
    setMutatingBotId(bot.bot_id);
    setErrorBanner(null);
    try {
      await service.deleteBot(bot.bot_id, bot.entity_rev);
      setBots((prev) => prev.filter((item) => item.bot_id !== bot.bot_id));
      setSessionKilledIds((prev) => {
        if (!prev.has(bot.bot_id)) return prev;
        const next = new Set(prev);
        next.delete(bot.bot_id);
        return next;
      });
      setSelectedBotId((prev) => (prev === bot.bot_id ? null : prev));
      appendLogs([createLogEntry(bot, 'info', `Bot ${bot.bot_id} removed from server`, 'operator')]);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('rtx:live-bots-refresh', { detail: { botId: bot.bot_id } }));
      }
    } catch (err) {
      if (err instanceof AlgoConflictError) {
        setConflictState({ botId: bot.bot_id, message: err.message, currentEntityRev: err.currentEntityRev });
      } else {
        setErrorBanner(err instanceof Error ? err.message : tr('Failed to remove bot.'));
      }
    } finally {
      setMutatingBotId(null);
    }
  }, [appendLogs, service, tr]);

  const handleConsentSuccess = useCallback((result: AlgoConsentResponse) => {
    setConsentStatus((prev) => ({
      ...prev,
      consented: result.consented,
      waiver_version: result.waiver_version,
      accepted_at: result.accepted_at,
      accepted_ip: result.accepted_ip,
      ...(result.live_accounts_enabled !== undefined
        ? { algo_live_accounts_enabled: result.live_accounts_enabled }
        : {}),
      ...(result.account_mode ? { account_mode: result.account_mode } : {}),
    }));
    setConsentModalOpen(false);

    const botToStart = pendingStartBot;
    setPendingStartBot(null);
    if (botToStart) {
      appendLogs([
        createLogEntry(
          botToStart,
          'info',
          `e-Consent waiver ${result.waiver_version} accepted; starting bot ${botToStart.bot_id}`,
          'consent',
        ),
      ]);
      void executeBotTransition(botToStart, 'start');
    }
  }, [appendLogs, executeBotTransition, pendingStartBot]);

  const selectedBot = useMemo(
    () => bots.find((bot) => bot.bot_id === selectedBotId) ?? bots[0] ?? null,
    [bots, selectedBotId],
  );

  const visibleLogs = useMemo(() => {
    if (logScope === 'all' || !selectedBot) return logs;
    return logs.filter((entry) => entry.bot_id === selectedBot.bot_id);
  }, [logScope, logs, selectedBot]);

  const selectedLocalBot = useMemo<LocalBotView | null>(() => {
    if (selectedLocalKey) {
      const match = localBots.find((bot) => localBotKeyOf(bot) === selectedLocalKey);
      if (match) return match;
    }
    if (bots.length === 0 && localBots.length > 0) return localBots[0];
    return null;
  }, [bots.length, localBots, selectedLocalKey]);

  /** Killed bots from earlier sessions (history) — hidden unless "Show history" is on. */
  const killedHistoryCount = useMemo(
    () => bots.filter((bot) => bot.status === 'killed' && !sessionKilledIds.has(bot.bot_id)).length,
    [bots, sessionKilledIds],
  );

  const showLocalRows = modeFilter !== 'server';
  const showServerRows = modeFilter !== 'local';
  const visibleLocalBots = showLocalRows ? localBots : [];
  const visibleServerBots = useMemo(
    () => (showServerRows
      ? bots.filter((bot) => (
        bot.status !== 'killed' || showKilledHistory || sessionKilledIds.has(bot.bot_id)
      ))
      : []),
    [bots, sessionKilledIds, showKilledHistory, showServerRows],
  );
  const noVisibleRows = visibleLocalBots.length === 0 && visibleServerBots.length === 0;

  const handleEnableAlgoTrading = useCallback(() => {
    useSettingsStore.getState().updateAutomationSettings({ enableStrategies: true });
  }, []);

  const handleLocalStop = useCallback((key: string) => {
    localAlgoRunner.detachBot(key);
    setSelectedLocalKey((prev) => (prev === key ? null : prev));
    setLocalBots(readLocalBots());
  }, []);

  const filterPill = (value: BotModeFilter, label: string, count: number) => {
    const active = modeFilter === value;
    return (
      <button
        key={value}
        type="button"
        data-testid={`live-bots-filter-${value}`}
        aria-pressed={active}
        onClick={() => setModeFilter(value)}
        className="rounded px-2 py-0.5 text-2xs font-medium"
        style={{
          backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
          color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
          borderWidth: '1px',
          borderStyle: 'solid',
          borderColor: active ? 'var(--border-secondary)' : 'var(--border-primary)',
        }}
      >
        {label} ({count})
      </button>
    );
  };

  const panelStyle: CSSProperties = {
    backgroundColor: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    fontFamily: 'var(--font-sans)',
  };

  return (
    <div
      className="rtx-live-bots-panel flex h-full min-h-0 w-full flex-col overflow-hidden select-none"
      data-testid="live-bots-panel"
      style={panelStyle}
    >
      {/* Top Toolbar */}
      <div
        className="rtx-trade-view-bar flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderBottomWidth: '1px',
          borderBottomStyle: 'solid',
          borderBottomColor: 'var(--border-primary)',
          minHeight: '34px',
        }}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            <Bot size={15} style={{ color: 'var(--color-info)' }} aria-hidden="true" />
            <span>{tr('Live Bots')}</span>
          </div>

          <div className="flex items-center gap-1" role="group" aria-label={tr('Bot mode filter')}>
            {filterPill('all', tr('All'), localBots.length + bots.length)}
            {filterPill('local', tr('Local · MT5'), localBots.length)}
            {filterPill('server', tr('Server · 24/7'), bots.length)}
          </div>

          {killedHistoryCount > 0 && (
            <button
              type="button"
              data-testid="algo-toggle-killed-btn"
              aria-pressed={showKilledHistory}
              onClick={() => setShowKilledHistory((prev) => !prev)}
              title={tr('Killed bots from earlier sessions')}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs"
              style={{ backgroundColor: 'transparent', color: 'var(--text-tertiary)' }}
            >
              {showKilledHistory
                ? <EyeOff size={11} aria-hidden="true" />
                : <Eye size={11} aria-hidden="true" />}
              <span>
                {showKilledHistory
                  ? `${tr('Hide history')} (${killedHistoryCount})`
                  : `${tr('Show history')} (${killedHistoryCount})`}
              </span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Compact muted account / compliance info line */}
          <div
            className="flex items-center gap-1.5 font-mono text-2xs"
            data-testid="live-bots-info-line"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <span
              data-testid="algo-account-mode-badge"
              title={tr('Active trading account')}
              style={{ color: resolvedAccountMode === 'real' ? 'var(--color-loss)' : 'var(--text-secondary)' }}
            >
              {resolvedAccountMode.toUpperCase()}
              {activeLogin ? ` · ${activeLogin}` : ''}
            </span>

            {isInvestorSession && (
              <span
                className="inline-flex items-center gap-0.5"
                data-testid="algo-investor-badge"
                style={{ color: 'var(--color-loss)' }}
              >
                <span aria-hidden="true">·</span>
                <Lock size={10} aria-hidden="true" />
                {tr('Investor Read-Only')}
              </span>
            )}

            {liveAccountsDisabled && (
              <span
                className="inline-flex items-center gap-0.5"
                data-testid="algo-demo-only-badge"
                title={tr('Demo Only — Live Accounts Disabled')}
              >
                <span aria-hidden="true">·</span>
                <Lock size={10} aria-hidden="true" />
                {tr('Demo Only')}
              </span>
            )}

            <span aria-hidden="true">·</span>
            <button
              type="button"
              data-testid="algo-consent-status-button"
              onClick={() => {
                setPendingStartBot(null);
                setConsentModalOpen(true);
              }}
              title={tr('Automated Trading Risk Waiver')}
              className="inline-flex items-center gap-0.5 rounded px-0.5"
              style={{
                backgroundColor: 'transparent',
                color: consentStatus.consented ? 'var(--text-tertiary)' : 'var(--color-warning)',
              }}
            >
              {consentStatus.consented
                ? <ShieldCheck size={10} aria-hidden="true" />
                : <ShieldAlert size={10} aria-hidden="true" />}
              <span>
                {consentStatus.consented
                  ? tr('e-Consent {{version}}', { version: consentStatus.waiver_version })
                  : tr('e-Consent Required')}
              </span>
            </button>

            <span aria-hidden="true">·</span>
            <span
              className="inline-flex items-center gap-0.5"
              data-testid="algo-sync-rev"
              title={tr('Synced via EventKind = 8 & /api/v2/workspace/algos')}
            >
              <Activity size={10} style={{ color: 'var(--status-connected)' }} aria-hidden="true" />
              <span>Rev {lastRev}</span>
            </span>
          </div>

          <button
            type="button"
            data-testid="algo-refresh-button"
            onClick={() => void hydrateFromSnapshot()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs"
            style={{
              backgroundColor: 'var(--bg-quaternary)',
              color: 'var(--text-primary)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--border-secondary)',
            }}
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
            <span>{tr('Refresh')}</span>
          </button>
        </div>
      </div>

      {/* Banners (Algo Trading OFF, Real account guard, 409 CAS Conflict, Error) */}
      {localBots.length > 0 && !algoTradingEnabled && (
        <div
          role="status"
          data-testid="local-algo-paused-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--color-warning-dim)',
            borderBottomWidth: '1px',
            borderBottomStyle: 'solid',
            borderBottomColor: 'var(--color-warning)',
            color: 'var(--color-warning)',
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
            <span>
              {`Algo Trading is OFF — ${localBots.length} local MT5 bot(s) are paused and cannot take trades.`}
            </span>
          </div>
          <button
            type="button"
            data-testid="live-bots-enable-algo-btn"
            onClick={handleEnableAlgoTrading}
            className="inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-2xs font-semibold"
            style={{
              backgroundColor: 'var(--color-profit-dimmer)',
              color: 'var(--color-profit)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--color-profit)',
            }}
          >
            <Zap size={11} aria-hidden="true" />
            {tr('Enable Algo Trading')}
          </button>
        </div>
      )}

      {blockedRealAccount && (
        <div
          role="status"
          data-testid="algo-real-account-blocked-banner"
          className="flex shrink-0 items-center gap-2 px-3 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--color-warning-dim)',
            borderBottomWidth: '1px',
            borderBottomStyle: 'solid',
            borderBottomColor: 'var(--color-warning)',
            color: 'var(--color-warning)',
          }}
        >
          <AlertTriangle size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
          <span>
            {tr('Server-side bot activation is blocked on Real accounts while ALGO_LIVE_ACCOUNTS_ENABLED is disabled. Switch to a Demo account to start bots.')}
          </span>
        </div>
      )}

      {conflictState && (
        <div
          role="alert"
          data-testid="algo-conflict-banner"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--color-loss-dimmer)',
            borderBottomWidth: '1px',
            borderBottomStyle: 'solid',
            borderBottomColor: 'var(--color-loss)',
            color: 'var(--color-loss)',
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
            <span>
              {tr('Optimistic revision conflict on bot {{botId}}: {{message}}', {
                botId: conflictState.botId,
                message: conflictState.message,
              })}
              {conflictState.currentEntityRev !== undefined
                ? ` (${tr('Server rev')}: ${conflictState.currentEntityRev})`
                : ''}
            </span>
          </div>
          <button
            type="button"
            data-testid="algo-reload-btn"
            onClick={() => void hydrateFromSnapshot()}
            className="inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-2xs font-semibold"
            style={{
              backgroundColor: 'var(--color-loss)',
              color: 'var(--text-inverse)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--color-loss)',
            }}
          >
            <RefreshCw size={11} aria-hidden="true" />
            {tr('Reload Latest State')}
          </button>
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          data-testid="algo-error-banner"
          className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--color-loss-dimmer)',
            borderBottomWidth: '1px',
            borderBottomStyle: 'solid',
            borderBottomColor: 'var(--color-loss)',
            color: 'var(--color-loss)',
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label={tr('Dismiss error')}
            className="p-0.5"
            style={{ color: 'var(--color-loss)', backgroundColor: 'transparent' }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Main Split: Bots Control Table + Provenance / Live Logs Viewer */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Bots Table */}
        <div
          className="rtx-trade-scroll min-h-0 flex-[3] overflow-auto"
          style={{ backgroundColor: 'var(--bg-secondary)' }}
        >
          <table
            className="rtx-trade-table w-full border-collapse text-left text-xs"
            data-testid="live-bots-table"
            style={{ fontFamily: 'var(--font-sans)' }}
          >
            <thead
              className="rtx-trade-table__head sticky top-0 z-10 uppercase"
              style={{
                backgroundColor: 'var(--bg-tertiary)',
                color: 'var(--text-secondary)',
                borderBottomWidth: '1px',
                borderBottomStyle: 'solid',
                borderBottomColor: 'var(--border-primary)',
              }}
            >
              <tr className="h-[30px]">
                <th className="px-2.5 py-1 font-medium">{tr('Bot ID')}</th>
                <th className="px-2.5 py-1 font-medium">{tr('Mode')}</th>
                <th className="px-2.5 py-1 font-medium">{tr('Script')}</th>
                <th className="px-2.5 py-1 font-medium">{tr('Symbol / TF')}</th>
                <th className="px-2.5 py-1 font-medium">{tr('Magic')}</th>
                <th className="px-2.5 py-1 font-medium">{tr('RX5 SHA-256')}</th>
                <th className="px-2.5 py-1 font-medium">{tr('Status')}</th>
                <th className="px-2.5 py-1 text-right font-medium">{tr('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {noVisibleRows && (
                <tr>
                  <td
                    colSpan={8}
                    className="py-6 text-center text-xs"
                    data-testid="live-bots-empty-state"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    {loading && localBots.length === 0 ? (
                      tr('Loading bots...')
                    ) : (
                      <div className="flex flex-col items-center gap-1.5">
                        <span style={{ color: 'var(--text-secondary)' }}>{tr('No bots running.')}</span>
                        <span className="inline-flex items-center gap-1 text-2xs">
                          <Monitor size={11} aria-hidden="true" />
                          {tr('Run locally: double-click a bot in Navigator → Automated Strategies')}
                        </span>
                        <span className="inline-flex items-center gap-1 text-2xs">
                          <Server size={11} aria-hidden="true" />
                          {tr('24/7: right-click a bot → Deploy to Server')}
                        </span>
                      </div>
                    )}
                  </td>
                </tr>
              )}
              {visibleLocalBots.map((bot) => {
                const key = localBotKeyOf(bot);
                const isSelected = selectedLocalBot !== null && localBotKeyOf(selectedLocalBot) === key;
                const localStatus = !algoTradingEnabled && bot.status === 'running'
                  ? 'paused_algo_off'
                  : bot.status;
                const localMeta = LOCAL_STATUS_META[localStatus] ?? LOCAL_STATUS_META.error;
                return (
                  <tr
                    key={`local-${key}`}
                    aria-selected={isSelected}
                    data-testid={`local-bot-row-${key}`}
                    onClick={() => setSelectedLocalKey(key)}
                    className={`rtx-trade-row h-[30px] cursor-pointer transition-colors ${isSelected ? 'rtx-trade-row--selected' : ''}`}
                    style={{
                      backgroundColor: isSelected ? 'var(--bg-quaternary)' : 'var(--bg-secondary)',
                      borderBottomWidth: '1px',
                      borderBottomStyle: 'solid',
                      borderBottomColor: 'var(--border-primary)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <td className="px-2.5 py-1 text-2xs whitespace-nowrap" title={bot.contextId}>
                      {tr('Local chart EA')}
                    </td>
                    <td className="px-2.5 py-1 whitespace-nowrap">
                      <span
                        className="badge inline-flex items-center gap-1 font-mono"
                        data-testid={`local-mode-badge-${key}`}
                        style={{
                          backgroundColor: 'var(--bg-quaternary)',
                          color: 'var(--color-info)',
                          borderWidth: '1px',
                          borderStyle: 'solid',
                          borderColor: 'var(--color-info)',
                        }}
                      >
                        <Monitor size={10} aria-hidden="true" />
                        LOCAL · MT5
                      </span>
                    </td>
                    <td className="px-2.5 py-1 whitespace-nowrap font-medium" title={bot.scriptId}>
                      {bot.name}
                    </td>
                    <td className="px-2.5 py-1 font-mono text-2xs whitespace-nowrap">
                      {`${bot.symbol} / ${bot.timeframe}`}
                    </td>
                    <td className="px-2.5 py-1 font-mono text-2xs whitespace-nowrap">
                      {`Orders: ${bot.ordersSubmitted} · Bars: ${bot.barsProcessed}`}
                    </td>
                    <td
                      className="px-2.5 py-1 font-mono text-2xs whitespace-nowrap"
                      title={bot.rx5Sha256}
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {formatShortSha256(bot.rx5Sha256, 6)}
                    </td>
                    <td className="px-2.5 py-1 whitespace-nowrap">
                      <span
                        className="badge font-mono"
                        data-testid={`local-status-badge-${key}`}
                        data-status={localStatus}
                        title={bot.lastError ?? undefined}
                        style={{
                          backgroundColor: localMeta.bgVar,
                          color: localMeta.textVar,
                          borderWidth: '1px',
                          borderStyle: 'solid',
                          borderColor: localMeta.borderVar,
                        }}
                      >
                        {localMeta.label}
                      </span>
                    </td>
                    <td
                      className="px-2.5 py-1 text-right whitespace-nowrap"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <div className="inline-flex items-center justify-end gap-1">
                        {!algoTradingEnabled && (
                          <button
                            type="button"
                            data-testid={`local-enable-algo-btn-${key}`}
                            onClick={handleEnableAlgoTrading}
                            title={tr('Enable Algo Trading')}
                            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium"
                            style={{
                              backgroundColor: 'var(--color-profit-dimmer)',
                              color: 'var(--color-profit)',
                              borderWidth: '1px',
                              borderStyle: 'solid',
                              borderColor: 'var(--color-profit)',
                            }}
                          >
                            <Zap size={11} aria-hidden="true" />
                            <span>{tr('Enable Algo')}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={tr('Stop local bot {{name}}', { name: bot.name })}
                          data-testid={`local-stop-btn-${key}`}
                          onClick={() => handleLocalStop(key)}
                          title={tr('Stop and detach this local chart bot')}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium"
                          style={{
                            backgroundColor: 'var(--color-loss-dimmer)',
                            color: 'var(--color-loss)',
                            borderWidth: '1px',
                            borderStyle: 'solid',
                            borderColor: 'var(--color-loss)',
                          }}
                        >
                          <Square size={11} aria-hidden="true" />
                          <span>{tr('Stop')}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {visibleServerBots.map((bot, idx) => {
                const isSelected = selectedLocalBot === null && selectedBot?.bot_id === bot.bot_id;
                const isBusy = mutatingBotId === bot.bot_id;
                const statusMeta = STATUS_META[bot.status];
                const isKilled = bot.status === 'killed';
                const isStopped = bot.status === 'stopped';
                // Only state-appropriate actions render; permission guards may still disable them.
                const showStart = isStopped;
                const showStopKill = !isStopped && !isKilled;
                const showRemove = isStopped || isKilled;
                const canStart = !isBusy && !isInvestorSession && !blockedRealAccount;
                const canMutate = !isBusy && !isInvestorSession;

                return (
                  <tr
                    key={bot.bot_id}
                    aria-selected={isSelected}
                    data-row-parity={idx % 2 === 0 ? 'odd' : 'even'}
                    data-testid={`algo-bot-row-${bot.bot_id}`}
                    onClick={() => {
                      setSelectedLocalKey(null);
                      setSelectedBotId(bot.bot_id);
                    }}
                    className={`rtx-trade-row h-[30px] cursor-pointer transition-colors ${isSelected ? 'rtx-trade-row--selected' : ''}`}
                    style={{
                      backgroundColor: isSelected ? 'var(--bg-quaternary)' : 'var(--bg-secondary)',
                      borderBottomWidth: '1px',
                      borderBottomStyle: 'solid',
                      borderBottomColor: 'var(--border-primary)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <td
                      className="px-2.5 py-1 font-mono text-2xs whitespace-nowrap"
                      title={bot.bot_id}
                      data-testid={`algo-bot-id-${bot.bot_id}`}
                    >
                      {bot.bot_id.slice(0, 8)}
                    </td>
                    <td className="px-2.5 py-1 whitespace-nowrap">
                      <span
                        className="badge inline-flex items-center gap-1 font-mono"
                        data-testid={`algo-mode-badge-${bot.bot_id}`}
                        style={{
                          backgroundColor: 'var(--bg-quaternary)',
                          color: 'var(--color-profit)',
                          borderWidth: '1px',
                          borderStyle: 'solid',
                          borderColor: 'var(--color-profit)',
                        }}
                      >
                        <Server size={10} aria-hidden="true" />
                        SERVER · 24/7
                      </span>
                    </td>
                    <td className="px-2.5 py-1 whitespace-nowrap font-medium" title={bot.script_id}>
                      {bot.script_name}
                    </td>
                    <td className="px-2.5 py-1 font-mono text-2xs whitespace-nowrap">
                      {bot.symbol} / {bot.timeframe}
                    </td>
                    <td className="px-2.5 py-1 font-mono text-2xs whitespace-nowrap">
                      {bot.magic_number}
                    </td>
                    <td
                      className="px-2.5 py-1 font-mono text-2xs whitespace-nowrap"
                      title={bot.rx5_sha256}
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {formatShortSha256(bot.rx5_sha256, 6)}
                    </td>
                    <td className="px-2.5 py-1 whitespace-nowrap">
                      <span
                        className="badge font-mono"
                        data-testid={`algo-status-badge-${bot.bot_id}`}
                        data-status={bot.status}
                        title={isKilled ? tr(KILLED_START_TOOLTIP) : undefined}
                        style={{
                          backgroundColor: statusMeta.bgVar,
                          color: statusMeta.textVar,
                          borderWidth: '1px',
                          borderStyle: 'solid',
                          borderColor: statusMeta.borderVar,
                        }}
                      >
                        {isKilled ? tr('Killed (cannot restart)') : statusMeta.label}
                      </span>
                    </td>
                    <td
                      className="px-2.5 py-1 text-right whitespace-nowrap"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <div className="inline-flex items-center justify-end gap-1">
                        {showStart && (
                          <button
                            type="button"
                            aria-label={tr('Start bot {{botId}}', { botId: bot.bot_id })}
                            data-testid={`algo-start-btn-${bot.bot_id}`}
                            disabled={!canStart}
                            onClick={() => handleStartClick(bot)}
                            title={
                              blockedRealAccount
                                ? tr('Blocked on Real accounts while live algo trading is disabled')
                                : !consentStatus.consented
                                  ? tr('Requires Automated Trading Risk Waiver e-Consent')
                                  : tr('Start bot')
                            }
                            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium"
                            style={{
                              backgroundColor: canStart ? 'var(--color-profit-dimmer)' : 'var(--bg-tertiary)',
                              color: canStart ? 'var(--color-profit)' : 'var(--text-quaternary)',
                              borderWidth: '1px',
                              borderStyle: 'solid',
                              borderColor: canStart ? 'var(--color-profit)' : 'var(--border-primary)',
                              cursor: canStart ? 'pointer' : 'not-allowed',
                            }}
                          >
                            <Play size={11} aria-hidden="true" />
                            <span>{tr('Start')}</span>
                          </button>
                        )}

                        {showStopKill && (
                          <button
                            type="button"
                            aria-label={tr('Stop bot {{botId}}', { botId: bot.bot_id })}
                            data-testid={`algo-stop-btn-${bot.bot_id}`}
                            disabled={!canMutate}
                            onClick={() => handleStopClick(bot)}
                            title={tr('Stop bot (can be started again)')}
                            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium"
                            style={{
                              backgroundColor: canMutate ? 'var(--bg-quaternary)' : 'var(--bg-tertiary)',
                              color: canMutate ? 'var(--text-primary)' : 'var(--text-quaternary)',
                              borderWidth: '1px',
                              borderStyle: 'solid',
                              borderColor: canMutate ? 'var(--border-secondary)' : 'var(--border-primary)',
                              cursor: canMutate ? 'pointer' : 'not-allowed',
                            }}
                          >
                            <Square size={11} aria-hidden="true" />
                            <span>{tr('Stop')}</span>
                          </button>
                        )}

                        {showStopKill && (
                          <button
                            type="button"
                            aria-label={tr('Kill bot {{botId}}', { botId: bot.bot_id })}
                            data-testid={`algo-kill-btn-${bot.bot_id}`}
                            disabled={!canMutate}
                            onClick={() => handleKillClick(bot)}
                            title={tr('Emergency kill (permanent, cannot restart)')}
                            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium"
                            style={{
                              backgroundColor: canMutate ? 'var(--color-loss-dimmer)' : 'var(--bg-tertiary)',
                              color: canMutate ? 'var(--color-loss)' : 'var(--text-quaternary)',
                              borderWidth: '1px',
                              borderStyle: 'solid',
                              borderColor: canMutate ? 'var(--color-loss)' : 'var(--border-primary)',
                              cursor: canMutate ? 'pointer' : 'not-allowed',
                            }}
                          >
                            <OctagonX size={11} aria-hidden="true" />
                            <span>{tr('Kill')}</span>
                          </button>
                        )}

                        {showRemove && (
                          <button
                            type="button"
                            aria-label={tr('Remove bot {{botId}}', { botId: bot.bot_id })}
                            data-testid={`algo-remove-btn-${bot.bot_id}`}
                            disabled={!canMutate}
                            onClick={() => void handleRemoveClick(bot)}
                            title={tr('Remove this bot from the server list permanently')}
                            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs font-medium"
                            style={{
                              backgroundColor: 'var(--bg-quaternary)',
                              color: canMutate ? 'var(--text-primary)' : 'var(--text-quaternary)',
                              borderWidth: '1px',
                              borderStyle: 'solid',
                              borderColor: 'var(--border-secondary)',
                              cursor: canMutate ? 'pointer' : 'not-allowed',
                            }}
                          >
                            <Trash2 size={11} aria-hidden="true" />
                            <span>{tr('Remove')}</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Live Logs & Provenance Viewer */}
        <div
          className="flex min-h-0 flex-[2] flex-col overflow-hidden"
          data-testid="algo-provenance-viewer"
          style={{
            backgroundColor: 'var(--bg-primary)',
            borderTopWidth: '1px',
            borderTopStyle: 'solid',
            borderTopColor: 'var(--border-secondary)',
          }}
        >
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-1"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              borderBottomWidth: '1px',
              borderBottomStyle: 'solid',
              borderBottomColor: 'var(--border-primary)',
            }}
          >
            <div className="flex items-center gap-2 text-2xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
              <Terminal size={13} aria-hidden="true" />
              <span>{tr('Provenance & Live Logs')}</span>
              {scripts.length > 0 && (
                <span className="font-mono" style={{ color: 'var(--text-tertiary)' }}>
                  ({scripts.length} {tr('synced scripts')})
                </span>
              )}
            </div>

            <div className="flex items-center gap-1" role="tablist" aria-label={tr('Log scope')}>
              <button
                type="button"
                role="tab"
                aria-selected={logScope === 'selected'}
                onClick={() => setLogScope('selected')}
                className="rounded px-2 py-0.5 text-2xs"
                style={{
                  backgroundColor: logScope === 'selected' ? 'var(--bg-elevated)' : 'transparent',
                  color: logScope === 'selected' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  borderWidth: '1px',
                  borderStyle: 'solid',
                  borderColor: logScope === 'selected' ? 'var(--border-secondary)' : 'transparent',
                }}
              >
                {tr('Selected Bot')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={logScope === 'all'}
                onClick={() => setLogScope('all')}
                className="rounded px-2 py-0.5 text-2xs"
                style={{
                  backgroundColor: logScope === 'all' ? 'var(--bg-elevated)' : 'transparent',
                  color: logScope === 'all' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  borderWidth: '1px',
                  borderStyle: 'solid',
                  borderColor: logScope === 'all' ? 'var(--border-secondary)' : 'transparent',
                }}
              >
                {tr('All Bots')}
              </button>
            </div>
          </div>

          {selectedLocalBot && (
            <div
              className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5 font-mono text-2xs"
              data-testid="local-selected-provenance"
              style={{
                backgroundColor: 'var(--bg-secondary)',
                borderBottomWidth: '1px',
                borderBottomStyle: 'solid',
                borderBottomColor: 'var(--border-primary)',
                color: 'var(--text-secondary)',
              }}
            >
              <span className="inline-flex items-center gap-1" style={{ color: 'var(--color-info)' }}>
                <Monitor size={11} aria-hidden="true" />
                <span>mode=LOCAL_MT5</span>
              </span>
              <span>chart={selectedLocalBot.symbol}/{selectedLocalBot.timeframe}</span>
              <span>orders={selectedLocalBot.ordersSubmitted}</span>
              <span>blocked={selectedLocalBot.ordersBlocked}</span>
              <span>bars={selectedLocalBot.barsProcessed}</span>
              <span>last={selectedLocalBot.lastError ?? selectedLocalBot.lastOrderNote ?? 'n/a'}</span>
              <span className="inline-flex items-center gap-1">
                <Hash size={11} aria-hidden="true" />
                <span>rx5_sha256={selectedLocalBot.rx5Sha256 || 'n/a'}</span>
              </span>
            </div>
          )}

          {!selectedLocalBot && selectedBot && (
            <div
              className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5 font-mono text-2xs"
              data-testid="algo-selected-provenance"
              style={{
                backgroundColor: 'var(--bg-secondary)',
                borderBottomWidth: '1px',
                borderBottomStyle: 'solid',
                borderBottomColor: 'var(--border-primary)',
                color: 'var(--text-secondary)',
              }}
            >
              <span className="inline-flex items-center gap-1">
                <FileText size={11} aria-hidden="true" />
                <span>bot_id={selectedBot.bot_id}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Hash size={11} aria-hidden="true" />
                <span>rx5_sha256={selectedBot.rx5_sha256 || 'n/a'}</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Cpu size={11} aria-hidden="true" />
                <span>runner_epoch={selectedBot.runner_epoch}</span>
              </span>
              <span>entity_rev={selectedBot.entity_rev}</span>
              <span>magic={selectedBot.magic_number}</span>
              {selectedBot.grant_id && <span>grant_id={selectedBot.grant_id}</span>}
              <span>risk_limits={JSON.stringify(selectedBot.risk_limits_json)}</span>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-auto px-3 py-1 font-mono text-2xs">
            {selectedLocalBot ? (
              (selectedLocalBot.logs ?? []).length === 0 ? (
                <div className="py-4 text-center" style={{ color: 'var(--text-tertiary)' }}>
                  {tr('No local bot events recorded yet.')}
                </div>
              ) : (
                (selectedLocalBot.logs ?? []).map((entry) => {
                  const levelColor =
                    entry.level === 'error'
                      ? 'var(--color-loss)'
                      : entry.level === 'warn'
                        ? 'var(--color-warning)'
                        : 'var(--color-info)';
                  return (
                    <div
                      key={entry.id}
                      data-testid="local-bot-log-entry"
                      className="flex items-start gap-2 border-b py-1"
                      style={{
                        borderBottomColor: 'var(--border-primary)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <span className="inline-flex shrink-0 items-center gap-1" style={{ color: 'var(--text-tertiary)' }}>
                        <Clock size={10} aria-hidden="true" />
                        {formatLogTimestamp(entry.timestamp)}
                      </span>
                      <span
                        className="shrink-0 uppercase font-semibold"
                        style={{ color: levelColor, minWidth: '38px' }}
                      >
                        {entry.level}
                      </span>
                      <span className="shrink-0" style={{ color: 'var(--text-secondary)' }}>
                        [{selectedLocalBot.symbol}/{selectedLocalBot.timeframe}]
                      </span>
                      <span className="min-w-0 flex-1 break-words">{entry.message}</span>
                    </div>
                  );
                })
              )
            ) : visibleLogs.length === 0 ? (
              <div className="py-4 text-center" style={{ color: 'var(--text-tertiary)' }}>
                {tr('No live provenance or execution events recorded yet.')}
              </div>
            ) : (
              visibleLogs.map((entry) => {
                const levelColor =
                  entry.level === 'error'
                    ? 'var(--color-loss)'
                    : entry.level === 'warn'
                      ? 'var(--color-warning)'
                      : 'var(--color-info)';
                return (
                  <div
                    key={entry.id}
                    className="flex items-start gap-2 border-b py-1"
                    style={{
                      borderBottomColor: 'var(--border-primary)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span className="inline-flex shrink-0 items-center gap-1" style={{ color: 'var(--text-tertiary)' }}>
                      <Clock size={10} aria-hidden="true" />
                      {formatLogTimestamp(entry.timestamp)}
                    </span>
                    <span
                      className="shrink-0 uppercase font-semibold"
                      style={{ color: levelColor, minWidth: '38px' }}
                    >
                      {entry.level}
                    </span>
                    <span className="shrink-0" style={{ color: 'var(--text-secondary)' }}>
                      [{entry.bot_id}]
                    </span>
                    <span className="min-w-0 flex-1 break-words">
                      {entry.message}
                      {entry.grant_id ? ` · grant=${entry.grant_id.slice(0, 8)}` : ''}
                      {entry.runner_epoch !== undefined ? ` · epoch=${entry.runner_epoch}` : ''}
                      {entry.order_id ? ` · order_id=${entry.order_id}` : ''}
                      {entry.client_order_id ? ` · coid=${entry.client_order_id}` : ''}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Mandatory Risk Waiver / e-Consent Modal */}
      <AlgoConsentModal
        isOpen={consentModalOpen}
        waiverVersion={consentStatus.waiver_version}
        botName={pendingStartBot?.script_name ?? selectedBot?.script_name}
        accountMode={resolvedAccountMode}
        accountLogin={activeLogin}
        brokerId={resolvedBrokerId || undefined}
        algoLiveAccountsEnabled={consentStatus.algo_live_accounts_enabled}
        onSubmitConsent={(payload) => service.submitConsent(payload)}
        onSuccess={handleConsentSuccess}
        onCancel={() => {
          setConsentModalOpen(false);
          setPendingStartBot(null);
        }}
      />

      {/* Emergency Kill Confirmation Dialog */}
      <KillConfirmDialog
        bot={killConfirmBot}
        busy={killConfirmBot !== null && mutatingBotId === killConfirmBot.bot_id}
        onConfirm={(bot) => void handleConfirmKill(bot)}
        onCancel={() => setKillConfirmBot(null)}
      />
    </div>
  );
};
