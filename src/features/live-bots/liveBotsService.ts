import { ApiError, apiClient, getAuthToken, getDynamicUrl } from '../../api/client';
import { API_V2_BASE_URL } from '../../config/api';
import { getBrokerConfigurationError, isDesktopBackendTarget } from '../../config/backendTarget.js';
import {
  WORKSPACE_SYNC_EVENT_KIND,
  type DecodedWorkspaceSyncEvent,
} from '../../services/binaryTcpMarketStream';
import type { TradingAccountType } from '../../services/tradingAccountType';

export type AlgoBotStatus =
  | 'stopped'
  | 'running'
  | 'paused_divergence'
  | 'circuit_open'
  | 'killed';

export type AlgoBotAction = 'start' | 'stop' | 'kill';

export interface AlgoBotRiskLimits {
  max_lots?: number;
  max_daily_loss_pct?: number;
  max_orders_per_min?: number;
  allowed_symbols?: string[];
  runner_epoch?: number;
  grant_id?: string;
  [key: string]: unknown;
}

export interface AlgoBotLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  bot_id: string;
  rx5_sha256?: string;
  grant_id?: string;
  runner_epoch?: number;
  order_id?: string;
  client_order_id?: string;
  magic_number?: number;
  message: string;
  source?: string;
}

export interface AlgoBotInstance {
  rev?: number;
  bot_id: string;
  broker_id: string;
  account_login: number;
  script_id: string;
  script_name: string;
  rx5_sha256: string;
  symbol: string;
  timeframe: string;
  inputs_json: Record<string, unknown>;
  risk_limits_json: AlgoBotRiskLimits;
  status: AlgoBotStatus;
  magic_number: number;
  runner_epoch: number;
  grant_id?: string;
  entity_rev: number;
  deleted_at?: string | null;
  updated_at: string;
  last_error?: string;
  logs?: AlgoBotLogEntry[];
}

export interface WorkspaceScriptSummary {
  script_id: string;
  name: string;
  mode: string;
  rx5_sha256: string;
  version: number;
  updated_at?: string;
}

export interface AlgoSnapshotResult {
  rev: number;
  broker_id: string;
  account_login: number;
  bots: AlgoBotInstance[];
  scripts: WorkspaceScriptSummary[];
}

export interface AlgoWorkspaceDelta {
  kind?: string;
  broker_id?: string;
  account_login?: number;
  rev: number;
  entity_type: string;
  entity_id: string;
  op: 'upsert' | 'delete' | 'status' | string;
  entity_rev?: number;
  payload?: unknown;
  origin_client_id?: string;
  deleted_at?: string | null;
  created_at?: string;
}

export interface AlgoWorkspaceInvalidationStub {
  kind: 'workspace_invalidation';
  rev: number;
  entity_type?: string;
  entity_id?: string;
  reason?: string;
}

export type AlgoWorkspaceSyncFrame = AlgoWorkspaceDelta | AlgoWorkspaceInvalidationStub;

export interface AlgoChangesResult {
  broker_id: string;
  account_login: number;
  since_rev: number;
  current_rev: number;
  rev: number;
  next_since_rev: number;
  has_more: boolean;
  changes: AlgoWorkspaceDelta[];
}

export interface AlgoConsentStatus {
  consented: boolean;
  waiver_version: string;
  accepted_at?: string;
  accepted_ip?: string;
  algo_live_accounts_enabled: boolean;
  account_mode?: TradingAccountType;
  investor_read_only?: boolean;
}

export interface AlgoConsentSubmitPayload {
  waiver_version: string;
  acknowledged: boolean;
  broker_id?: string;
  account_login?: number;
  account_mode?: TradingAccountType;
}

export interface AlgoConsentResponse {
  consent_id?: string;
  consented: boolean;
  waiver_version: string;
  accepted_at: string;
  accepted_ip?: string;
  live_accounts_enabled?: boolean;
  account_mode?: TradingAccountType;
}

export interface UpsertAlgoBotInput {
  script_id: string;
  rx5_sha256?: string;
  symbol: string;
  timeframe: string;
  inputs_json?: Record<string, unknown>;
  risk_limits_json?: AlgoBotRiskLimits;
  magic_number: number;
  base_entity_rev: number;
  origin_client_id?: string;
}

export interface PatchAlgoBotInputsPayload {
  inputs_json: Record<string, unknown>;
  risk_limits_json?: Record<string, unknown>;
  base_entity_rev?: number;
  reason?: string;
}

export interface LiveBotsHttpClient {
  request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T>;
}

export interface LiveBotsServiceOptions {
  httpClient?: LiveBotsHttpClient;
  fetchFn?: typeof fetch;
  originClientId?: string;
  getToken?: () => string | null;
}

export const DEFAULT_ALGO_WAIVER_VERSION = '2026-11-24-v1';

export const ALGO_RISK_WAIVER_CLAUSES: readonly string[] = [
  'Server-side automated trading executes orders continuously on the isolated rtx5-algo service without per-order manual confirmation.',
  'Market gaps, slippage, liquidity drops, spread spikes, or broker execution halts can cause realized losses exceeding backtested or expected values.',
  'Supervisor circuit breakers (per-bar gas, heap bounds, order-rate limits, consecutive reject cutoffs, and stale-quote gates) halt bots on faults but do not guarantee zero loss.',
  'You are solely responsible for validating script logic, symbol/timeframe bindings, lot sizes, and risk limits before starting any automated bot.',
  'You may stop, kill, or revoke automated bot grants at any time from the terminal, mobile client, or broker emergency kill switch.',
];

const VALID_BOT_STATUSES = new Set<AlgoBotStatus>([
  'stopped',
  'running',
  'paused_divergence',
  'circuit_open',
  'killed',
]);

export class AlgoApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = 'AlgoApiError';
  }
}

export class AlgoConflictError extends AlgoApiError {
  constructor(
    message: string,
    public readonly currentEntityRev?: number,
    code = 'REVISION_CONFLICT',
    data?: unknown,
  ) {
    super(409, code, message, data);
    this.name = 'AlgoConflictError';
  }
}

export class AlgoConsentRequiredError extends AlgoApiError {
  constructor(
    public readonly waiverVersion: string,
    message = 'Automated trading risk waiver e-Consent is required before starting a bot.',
    status = 403,
    data?: unknown,
  ) {
    super(status, 'CONSENT_REQUIRED', message, data);
    this.name = 'AlgoConsentRequiredError';
  }
}

export class AlgoResyncRequiredError extends AlgoApiError {
  constructor(
    message = 'Workspace sync revision expired; full snapshot resync required.',
    public readonly currentRev?: number,
    data?: unknown,
  ) {
    super(410, 'FULL_RESYNC_REQUIRED', message, data);
    this.name = 'AlgoResyncRequiredError';
  }
}

const asRecord = (value: unknown): Record<string, unknown> | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
);

const toNonNegativeInt = (value: unknown, fallback = 0): number => {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : fallback;
};

const toPlainObject = (value: unknown): Record<string, unknown> => {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return asRecord(parsed) ?? {};
    } catch {
      return {};
    }
  }
  return asRecord(value) ?? {};
};

export const normalizeAlgoBotStatus = (value: unknown): AlgoBotStatus => {
  const normalized = String(value ?? '').trim().toLowerCase() as AlgoBotStatus;
  return VALID_BOT_STATUSES.has(normalized) ? normalized : 'stopped';
};

export const formatShortSha256 = (digest: string | undefined | null, edgeChars = 8): string => {
  const trimmed = String(digest ?? '').trim();
  if (!trimmed) return '-';
  if (trimmed.length <= edgeChars * 2 + 1) return trimmed;
  return `${trimmed.slice(0, edgeChars)}...${trimmed.slice(-edgeChars)}`;
};

export const createOriginClientId = (): string => {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `term-${globalThis.crypto.randomUUID()}`;
  }
  return `term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const normalizeLogEntry = (raw: unknown, fallbackBotId: string, index: number): AlgoBotLogEntry | null => {
  const record = asRecord(raw);
  if (!record) return null;
  const message = String(record.message ?? record.msg ?? '').trim();
  if (!message) return null;
  const rawLevel = String(record.level ?? record.severity ?? 'info').trim().toLowerCase();
  const level: 'info' | 'warn' | 'error' =
    rawLevel === 'error' || rawLevel === 'fatal'
      ? 'error'
      : rawLevel === 'warn' || rawLevel === 'warning'
        ? 'warn'
        : 'info';
  const runnerEpochVal = record.runner_epoch !== undefined ? toNonNegativeInt(record.runner_epoch) : undefined;
  const magicVal = record.magic_number !== undefined ? toNonNegativeInt(record.magic_number) : undefined;
  return {
    id: String(record.id ?? `${fallbackBotId}-log-${index}-${record.timestamp ?? ''}`),
    timestamp: String(record.timestamp ?? record.created_at ?? new Date().toISOString()),
    level,
    bot_id: String(record.bot_id ?? fallbackBotId),
    rx5_sha256: typeof record.rx5_sha256 === 'string' ? record.rx5_sha256 : undefined,
    grant_id: typeof record.grant_id === 'string' ? record.grant_id : undefined,
    runner_epoch: runnerEpochVal,
    order_id: typeof record.order_id === 'string' ? record.order_id : undefined,
    client_order_id: typeof record.client_order_id === 'string' ? record.client_order_id : undefined,
    magic_number: magicVal,
    message,
    source: typeof record.source === 'string' ? record.source : undefined,
  };
};

export const normalizeAlgoBotInstance = (
  raw: unknown,
  scriptNameMap?: ReadonlyMap<string, string>,
): AlgoBotInstance => {
  const record = asRecord(raw) ?? {};
  const botId = String(record.bot_id ?? record.id ?? '');
  const scriptId = String(record.script_id ?? '');
  const inputs = toPlainObject(record.inputs_json ?? record.inputs);
  const riskLimits = toPlainObject(record.risk_limits_json ?? record.risk_limits) as AlgoBotRiskLimits;
  const scriptName = String(
    record.script_name
    ?? scriptNameMap?.get(scriptId)
    ?? (scriptId ? `Script ${scriptId.slice(0, 8)}` : 'Unnamed Script'),
  );
  const runnerEpoch = toNonNegativeInt(
    record.runner_epoch ?? riskLimits.runner_epoch ?? inputs.runner_epoch ?? 0,
  );
  const grantIdRaw = record.grant_id ?? riskLimits.grant_id;
  const rawLogs = Array.isArray(record.logs) ? record.logs : [];
  const logs = rawLogs
    .map((entry, idx) => normalizeLogEntry(entry, botId, idx))
    .filter((entry): entry is AlgoBotLogEntry => entry !== null);

  return {
    rev: record.rev !== undefined ? toNonNegativeInt(record.rev) : undefined,
    bot_id: botId,
    broker_id: String(record.broker_id ?? ''),
    account_login: toNonNegativeInt(record.account_login),
    script_id: scriptId,
    script_name: scriptName,
    rx5_sha256: String(record.rx5_sha256 ?? '').trim(),
    symbol: String(record.symbol ?? '').trim(),
    timeframe: String(record.timeframe ?? '').trim(),
    inputs_json: inputs,
    risk_limits_json: riskLimits,
    status: normalizeAlgoBotStatus(record.status),
    magic_number: toNonNegativeInt(record.magic_number),
    runner_epoch: runnerEpoch,
    grant_id: typeof grantIdRaw === 'string' && grantIdRaw.trim() ? grantIdRaw.trim() : undefined,
    entity_rev: toNonNegativeInt(record.entity_rev ?? record.version ?? 1, 1),
    deleted_at: typeof record.deleted_at === 'string' ? record.deleted_at : null,
    updated_at: String(record.updated_at ?? new Date().toISOString()),
    last_error: typeof record.last_error === 'string' ? record.last_error : undefined,
    logs,
  };
};

const classifyHttpError = (status: number, payload: unknown, fallbackMessage: string): AlgoApiError => {
  const record = asRecord(payload) ?? {};
  const code = String(record.error ?? record.code ?? '').trim() || `HTTP_${status}`;
  const message = String(record.message ?? fallbackMessage).trim() || `HTTP Error ${status}`;
  const currentRevRaw = record.current_entity_rev ?? record.currentEntityRev ?? record.current_rev;
  const currentEntityRev = currentRevRaw !== undefined && Number.isFinite(Number(currentRevRaw))
    ? Number(currentRevRaw)
    : undefined;

  if (status === 409) {
    return new AlgoConflictError(message, currentEntityRev, code, payload);
  }
  if (
    (status === 403 || status === 412)
    && /^(CONSENT_REQUIRED|WAIVER_REQUIRED|ALGO_CONSENT_REQUIRED)$/i.test(code)
  ) {
    const waiverVersion = String(record.waiver_version ?? DEFAULT_ALGO_WAIVER_VERSION);
    return new AlgoConsentRequiredError(waiverVersion, message, status, payload);
  }
  if (status === 410 || code === 'FULL_RESYNC_REQUIRED') {
    return new AlgoResyncRequiredError(message, currentEntityRev, payload);
  }
  return new AlgoApiError(status, code, message, payload);
};

const resolveApiRootUrl = (): string => {
  if (API_V2_BASE_URL) {
    return API_V2_BASE_URL.replace(/\/api\/v2\/?$/, '');
  }
  return '';
};

const shouldUseApiClientByDefault = (): boolean => {
  if (import.meta.env?.MODE === 'test') {
    return false;
  }
  if (isDesktopBackendTarget()) {
    return true;
  }
  return !getBrokerConfigurationError();
};

export const createDefaultLiveBotsHttpClient = (
  options: Pick<LiveBotsServiceOptions, 'fetchFn' | 'getToken'> = {},
): LiveBotsHttpClient => {
  const explicitFetch = options.fetchFn;
  const readToken = options.getToken ?? getAuthToken;

  return {
    async request<T>(
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      path: string,
      body?: unknown,
      signal?: AbortSignal,
    ): Promise<T> {
      if (!explicitFetch && shouldUseApiClientByDefault()) {
        const apiRoot = resolveApiRootUrl();
        const requestOpts = {
          ...(apiRoot ? { baseUrl: apiRoot, skipDynamicUrl: true } : {}),
          signal,
        };
        try {
          switch (method) {
            case 'GET':
              return await apiClient.get<T>(path, requestOpts);
            case 'POST':
              return await apiClient.post<T>(path, body ?? {}, requestOpts);
            case 'PUT':
              return await apiClient.put<T>(path, body ?? {}, requestOpts);
            case 'PATCH':
              return await apiClient.patch<T>(path, body ?? {}, requestOpts);
            case 'DELETE':
              return await apiClient.delete<T>(path, requestOpts, body);
          }
        } catch (err) {
          if (err instanceof ApiError) {
            throw classifyHttpError(err.status, err.data, err.message);
          }
          throw err;
        }
      }

      const fetchImpl = explicitFetch ?? globalThis.fetch;
      if (typeof fetchImpl !== 'function') {
        throw new AlgoApiError(0, 'FETCH_UNAVAILABLE', 'No HTTP client or fetch implementation available.');
      }

      const apiRoot = resolveApiRootUrl();
      const rawUrl = apiRoot ? `${apiRoot}${path}` : path;
      const targetUrl = typeof window !== 'undefined' ? getDynamicUrl(rawUrl) : rawUrl;
      const token = readToken();
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const response = await fetchImpl(targetUrl, {
        method,
        headers,
        body: body !== undefined && method !== 'GET' ? JSON.stringify(body) : undefined,
        signal,
      });

      const rawText = typeof response.text === 'function' ? await response.text() : '';
      let parsed: unknown = undefined;
      if (rawText) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          parsed = { message: rawText };
        }
      } else if (typeof response.json === 'function') {
        try {
          parsed = await response.json();
        } catch {
          parsed = undefined;
        }
      }

      if (!response.ok) {
        throw classifyHttpError(response.status, parsed, `HTTP Error ${response.status}`);
      }

      return parsed as T;
    },
  };
};

export const parseWorkspaceSyncPayload = (
  ev: DecodedWorkspaceSyncEvent | Record<string, unknown>,
): AlgoWorkspaceSyncFrame | null => {
  const candidate = asRecord(ev);
  if (!candidate) return null;

  // Unwrap EventKind=8 envelopes (which carry `eventKind` + nested `payload`), while keeping
  // direct WorkspaceSyncDelta records (from /api/v2/workspace/changes or BroadcastChannel) intact
  // since deltas also carry a nested `payload` field holding the entity snapshot.
  const isEventEnvelope = 'eventKind' in candidate
    || (!('rev' in candidate) && !('entity_type' in candidate) && !('kind' in candidate) && 'payload' in candidate);
  const payload = isEventEnvelope ? asRecord(candidate.payload) : candidate;
  if (!payload) return null;

  const kind = typeof payload.kind === 'string' ? payload.kind : undefined;
  const rev = toNonNegativeInt(payload.rev, -1);
  if (rev < 0) return null;

  if (kind === 'workspace_invalidation') {
    return {
      kind: 'workspace_invalidation',
      rev,
      entity_type: typeof payload.entity_type === 'string' ? payload.entity_type : undefined,
      entity_id: typeof payload.entity_id === 'string' ? payload.entity_id : undefined,
      reason: typeof payload.reason === 'string' ? payload.reason : undefined,
    };
  }

  const entityType = String(payload.entity_type ?? '').trim();
  const entityId = String(payload.entity_id ?? '').trim();
  const op = String(payload.op ?? '').trim();
  if (!entityType || !entityId || !op) return null;

  return {
    kind,
    broker_id: typeof payload.broker_id === 'string' ? payload.broker_id : undefined,
    account_login: payload.account_login !== undefined ? toNonNegativeInt(payload.account_login) : undefined,
    rev,
    entity_type: entityType,
    entity_id: entityId,
    op,
    entity_rev: payload.entity_rev !== undefined ? toNonNegativeInt(payload.entity_rev) : undefined,
    payload: payload.payload ?? payload.payload_json,
    origin_client_id: typeof payload.origin_client_id === 'string' ? payload.origin_client_id : undefined,
    deleted_at: typeof payload.deleted_at === 'string' ? payload.deleted_at : null,
    created_at: typeof payload.created_at === 'string' ? payload.created_at : undefined,
  };
};

export const applyBotDeltaToList = (
  currentBots: readonly AlgoBotInstance[],
  delta: AlgoWorkspaceDelta,
  scriptNameMap?: ReadonlyMap<string, string>,
): AlgoBotInstance[] => {
  if (delta.entity_type !== 'algo') {
    return [...currentBots];
  }

  if (delta.op === 'delete' || delta.deleted_at) {
    return currentBots.filter((bot) => bot.bot_id !== delta.entity_id);
  }

  const rawPayload = typeof delta.payload === 'string'
    ? toPlainObject(delta.payload)
    : asRecord(delta.payload);
  const payloadRecord = rawPayload && Object.keys(rawPayload).length > 0 ? rawPayload : null;
  if (!payloadRecord) {
    return [...currentBots];
  }

  const existing = currentBots.find((bot) => bot.bot_id === delta.entity_id);
  const incoming = normalizeAlgoBotInstance(
    {
      ...existing,
      ...payloadRecord,
      bot_id: payloadRecord.bot_id ?? delta.entity_id,
      entity_rev: payloadRecord.entity_rev ?? delta.entity_rev ?? existing?.entity_rev ?? 1,
      rev: delta.rev,
      script_name: payloadRecord.script_name ?? existing?.script_name,
    },
    scriptNameMap,
  );

  if (existing && incoming.entity_rev < existing.entity_rev) {
    return [...currentBots];
  }

  if (!existing) {
    return [incoming, ...currentBots];
  }

  return currentBots.map((bot) => (bot.bot_id === incoming.bot_id ? { ...bot, ...incoming } : bot));
};

export function createLiveBotsService(options: LiveBotsServiceOptions = {}) {
  const client = options.httpClient ?? createDefaultLiveBotsHttpClient({
    fetchFn: options.fetchFn,
    getToken: options.getToken,
  });
  const originClientId = options.originClientId ?? createOriginClientId();

  return {
    originClientId,

    async getSnapshot(params?: { symbol?: string; timeframe?: string; signal?: AbortSignal }): Promise<AlgoSnapshotResult> {
      const search = new URLSearchParams();
      if (params?.symbol) search.set('symbol', params.symbol);
      if (params?.timeframe) search.set('timeframe', params.timeframe);
      const qs = search.toString();
      const raw = await client.request<Record<string, unknown>>(
        'GET',
        `/api/v2/workspace/snapshot${qs ? `?${qs}` : ''}`,
        undefined,
        params?.signal,
      );

      const rawScripts = Array.isArray(raw?.scripts) ? raw.scripts : [];
      const scripts: WorkspaceScriptSummary[] = rawScripts
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => item !== null)
        .map((item) => ({
          script_id: String(item.script_id ?? ''),
          name: String(item.name ?? ''),
          mode: String(item.mode ?? 'algo'),
          rx5_sha256: String(item.rx5_sha256 ?? ''),
          version: toNonNegativeInt(item.version ?? item.entity_rev ?? 1, 1),
          updated_at: typeof item.updated_at === 'string' ? item.updated_at : undefined,
        }));

      const scriptNameMap = new Map<string, string>();
      for (const sc of scripts) {
        if (sc.script_id && sc.name) {
          scriptNameMap.set(sc.script_id, sc.name);
        }
      }

      const rawAlgos = Array.isArray(raw?.algos) ? raw.algos : [];
      const bots = rawAlgos
        .map((item) => normalizeAlgoBotInstance(item, scriptNameMap))
        .filter((bot) => Boolean(bot.bot_id) && !bot.deleted_at);

      return {
        rev: toNonNegativeInt(raw?.rev),
        broker_id: String(raw?.broker_id ?? ''),
        account_login: toNonNegativeInt(raw?.account_login),
        bots,
        scripts,
      };
    },

    async getChanges(sinceRev: number, signal?: AbortSignal): Promise<AlgoChangesResult> {
      const safeSince = Math.max(0, Math.trunc(sinceRev));
      const raw = await client.request<Record<string, unknown>>(
        'GET',
        `/api/v2/workspace/changes?since_rev=${safeSince}`,
        undefined,
        signal,
      );

      const rawChanges = Array.isArray(raw?.changes) ? raw.changes : [];
      const changes: AlgoWorkspaceDelta[] = rawChanges
        .map((item) => parseWorkspaceSyncPayload(asRecord(item) ?? {}))
        .filter((frame): frame is AlgoWorkspaceDelta => Boolean(frame && frame.kind !== 'workspace_invalidation'));

      return {
        broker_id: String(raw?.broker_id ?? ''),
        account_login: toNonNegativeInt(raw?.account_login),
        since_rev: toNonNegativeInt(raw?.since_rev, safeSince),
        current_rev: toNonNegativeInt(raw?.current_rev ?? raw?.rev),
        rev: toNonNegativeInt(raw?.rev ?? raw?.current_rev),
        next_since_rev: toNonNegativeInt(raw?.next_since_rev, safeSince),
        has_more: Boolean(raw?.has_more),
        changes,
      };
    },

    async upsertBot(botId: string, payload: UpsertAlgoBotInput, signal?: AbortSignal): Promise<AlgoBotInstance> {
      const raw = await client.request<unknown>(
        'PUT',
        `/api/v2/workspace/algos/${encodeURIComponent(botId)}`,
        {
          ...payload,
          origin_client_id: payload.origin_client_id ?? originClientId,
        },
        signal,
      );
      return normalizeAlgoBotInstance(raw);
    },

    async patchBotInputs(
      botId: string,
      payload: PatchAlgoBotInputsPayload,
      options?: {
        signal?: AbortSignal;
        fallbackBot?: Pick<
          AlgoBotInstance,
          'script_id' | 'rx5_sha256' | 'symbol' | 'timeframe' | 'risk_limits_json' | 'magic_number' | 'entity_rev'
        >;
      },
    ): Promise<AlgoBotInstance> {
      const signal = options?.signal;
      const body: Record<string, unknown> = {
        inputs_json: payload.inputs_json,
        origin_client_id: originClientId,
      };
      if (payload.risk_limits_json !== undefined) {
        body.risk_limits_json = payload.risk_limits_json;
      }
      if (payload.base_entity_rev !== undefined) {
        body.base_entity_rev = payload.base_entity_rev;
      }
      if (payload.reason !== undefined) {
        body.reason = payload.reason;
      }

      try {
        const raw = await client.request<unknown>(
          'PATCH',
          `/api/v2/workspace/algos/${encodeURIComponent(botId)}/inputs`,
          body,
          signal,
        );
        const record = asRecord(raw);
        return normalizeAlgoBotInstance(record?.bot ?? record?.algo ?? raw);
      } catch (err) {
        if (err instanceof AlgoApiError && (err.status === 404 || err.status === 405)) {
          const fb = options?.fallbackBot;
          if (fb && fb.script_id && fb.symbol && fb.timeframe) {
            return this.upsertBot(
              botId,
              {
                script_id: fb.script_id,
                rx5_sha256: fb.rx5_sha256,
                symbol: fb.symbol,
                timeframe: fb.timeframe,
                inputs_json: payload.inputs_json,
                risk_limits_json: (payload.risk_limits_json as AlgoBotRiskLimits | undefined) ?? fb.risk_limits_json,
                magic_number: fb.magic_number,
                base_entity_rev: payload.base_entity_rev ?? fb.entity_rev,
                origin_client_id: originClientId,
              },
              signal,
            );
          }
          throw new AlgoApiError(
            err.status,
            'PATCH_INPUTS_UNSUPPORTED',
            'Server does not support PATCH /api/v2/workspace/algos/:botId/inputs and full bot fields were not available for fallback update.',
            err.data,
          );
        }
        throw err;
      }
    },

    async getBotRevisions(
      botId: string,
      signal?: AbortSignal,
    ): Promise<Array<Record<string, unknown>>> {
      const raw = await client.request<unknown>(
        'GET',
        `/api/v2/workspace/algos/${encodeURIComponent(botId)}/revisions`,
        undefined,
        signal,
      );
      const record = asRecord(raw);
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray(record?.revisions)
          ? (record.revisions as unknown[])
          : Array.isArray(record?.data)
            ? (record.data as unknown[])
            : [];
      return list
        .map((item) => asRecord(item))
        .filter((item): item is Record<string, unknown> => item !== null);
    },

    async transitionBot(
      botId: string,
      action: AlgoBotAction,
      baseEntityRev: number,
      signal?: AbortSignal,
    ): Promise<AlgoBotInstance> {
      const raw = await client.request<unknown>(
        'POST',
        `/api/v2/workspace/algos/${encodeURIComponent(botId)}/${action}`,
        {
          base_entity_rev: baseEntityRev,
          origin_client_id: originClientId,
        },
        signal,
      );
      return normalizeAlgoBotInstance(raw);
    },

    startBot(botId: string, baseEntityRev: number, signal?: AbortSignal): Promise<AlgoBotInstance> {
      return this.transitionBot(botId, 'start', baseEntityRev, signal);
    },

    stopBot(botId: string, baseEntityRev: number, signal?: AbortSignal): Promise<AlgoBotInstance> {
      return this.transitionBot(botId, 'stop', baseEntityRev, signal);
    },

    killBot(botId: string, baseEntityRev: number, signal?: AbortSignal): Promise<AlgoBotInstance> {
      return this.transitionBot(botId, 'kill', baseEntityRev, signal);
    },

    async deleteBot(botId: string, baseEntityRev: number, signal?: AbortSignal): Promise<void> {
      await client.request<unknown>(
        'DELETE',
        `/api/v2/workspace/algos/${encodeURIComponent(botId)}?base_entity_rev=${baseEntityRev}`,
        {
          base_entity_rev: baseEntityRev,
          origin_client_id: originClientId,
        },
        signal,
      );
    },

    async getConsentStatus(signal?: AbortSignal): Promise<AlgoConsentStatus> {
      try {
        const raw = await client.request<Record<string, unknown>>(
          'GET',
          '/api/v2/algo/consent',
          undefined,
          signal,
        );
        const rawMode = String(raw?.account_mode ?? '').trim().toLowerCase();
        const accountMode: TradingAccountType | undefined =
          rawMode === 'demo' || rawMode === 'real' || rawMode === 'contest'
            ? rawMode
            : undefined;
        const latest = asRecord(raw?.latest_consent);
        const liveEnabled = raw?.live_accounts_enabled === true || raw?.algo_live_accounts_enabled === true;
        return {
          consented: Boolean(raw?.consented),
          waiver_version: String(
            raw?.required_waiver_version
            ?? raw?.waiver_version
            ?? latest?.waiver_version
            ?? DEFAULT_ALGO_WAIVER_VERSION,
          ),
          accepted_at: typeof (raw?.accepted_at ?? latest?.accepted_at) === 'string'
            ? String(raw?.accepted_at ?? latest?.accepted_at)
            : undefined,
          accepted_ip: typeof (raw?.accepted_ip ?? latest?.accepted_ip) === 'string'
            ? String(raw?.accepted_ip ?? latest?.accepted_ip)
            : undefined,
          algo_live_accounts_enabled: liveEnabled,
          account_mode: accountMode,
          investor_read_only: raw?.investor_read_only === true,
        };
      } catch (err) {
        if (err instanceof AlgoApiError && err.status === 404) {
          return {
            consented: false,
            waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
            algo_live_accounts_enabled: false,
          };
        }
        if (err instanceof AlgoApiError && err.status === 403 && err.code === 'INVESTOR_READ_ONLY') {
          return {
            consented: false,
            waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
            algo_live_accounts_enabled: false,
            investor_read_only: true,
          };
        }
        throw err;
      }
    },

    async submitConsent(payload: AlgoConsentSubmitPayload, signal?: AbortSignal): Promise<AlgoConsentResponse> {
      if (!payload.acknowledged) {
        throw new AlgoApiError(
          400,
          'ACKNOWLEDGEMENT_REQUIRED',
          'Explicit acknowledgement is required before submitting automated trading consent.',
        );
      }
      const raw = await client.request<Record<string, unknown>>(
        'POST',
        '/api/v2/algo/consent',
        {
          waiver_version: payload.waiver_version,
          acknowledged: true,
          accepted: true,
          ...(payload.broker_id ? { broker_id: payload.broker_id } : {}),
          ...(payload.account_login ? { account_login: payload.account_login } : {}),
          ...(payload.account_mode ? { account_mode: payload.account_mode } : {}),
        },
        signal,
      );
      const consentObj = asRecord(raw?.consent);
      const liveEnabled = raw?.live_accounts_enabled === true
        ? true
        : raw?.algo_live_accounts_enabled === true
          ? true
          : undefined;
      const rawMode = String(raw?.account_mode ?? '').trim().toLowerCase();
      const accountMode: TradingAccountType | undefined =
        rawMode === 'demo' || rawMode === 'real' || rawMode === 'contest'
          ? rawMode
          : undefined;
      return {
        consent_id: typeof (raw?.consent_id ?? consentObj?.consent_id) === 'string'
          ? String(raw?.consent_id ?? consentObj?.consent_id)
          : undefined,
        consented: raw?.consented !== false,
        waiver_version: String(raw?.waiver_version ?? consentObj?.waiver_version ?? payload.waiver_version),
        accepted_at: String(raw?.accepted_at ?? consentObj?.accepted_at ?? new Date().toISOString()),
        accepted_ip: typeof (raw?.accepted_ip ?? consentObj?.accepted_ip) === 'string'
          ? String(raw?.accepted_ip ?? consentObj?.accepted_ip)
          : undefined,
        ...(liveEnabled !== undefined ? { live_accounts_enabled: liveEnabled } : {}),
        ...(accountMode ? { account_mode: accountMode } : {}),
      };
    },

    async getProvenanceLogs(signal?: AbortSignal): Promise<AlgoBotLogEntry[]> {
      try {
        const raw = await client.request<Record<string, unknown>>(
          'GET',
          '/api/v2/journal?mode=2&type=6',
          undefined,
          signal,
        );
        const envelope = asRecord(raw?.data) ?? raw;
        const rows = Array.isArray(envelope?.logs) ? envelope.logs : [];
        const entries: AlgoBotLogEntry[] = [];
        for (let i = 0; i < rows.length; i++) {
          const item = asRecord(rows[i]);
          if (!item) continue;
          const message = String(item.message ?? '').trim();
          const botMatch = message.match(/\bbot_id=([0-9a-f-]{36})\b/i);
          if (!botMatch) continue;
          const shaMatch = message.match(/\brx5_sha256=([0-9a-f]{64})\b/i);
          const grantMatch = message.match(/\bgrant_id=([0-9a-f-]{36})\b/i);
          const epochMatch = message.match(/\brunner_epoch=(\d+)\b/i);
          const orderMatch = message.match(/\border_id=([^\s:]+)/i);
          const coidMatch = message.match(/\bclient_order_id=([^\s:]+)/i);
          const dtMs = Number(item.datetime_ms);
          const dtSec = Number(item.datetime);
          const tsIso = Number.isFinite(dtMs) && dtMs > 0
            ? new Date(dtMs).toISOString()
            : Number.isFinite(dtSec) && dtSec > 0
              ? new Date(dtSec * 1000).toISOString()
              : new Date().toISOString();
          entries.push({
            id: String(item.id ?? `journal-prov-${i}-${tsIso}`),
            timestamp: tsIso,
            level: 'info',
            bot_id: botMatch[1],
            rx5_sha256: shaMatch?.[1],
            grant_id: grantMatch?.[1],
            runner_epoch: epochMatch ? toNonNegativeInt(epochMatch[1]) : undefined,
            order_id: orderMatch?.[1],
            client_order_id: coidMatch?.[1],
            message,
            source: typeof item.source === 'string' ? item.source : 'terminal_journal',
          });
        }
        return entries;
      } catch {
        return [];
      }
    },
  };
}

export type LiveBotsService = ReturnType<typeof createLiveBotsService>;

export const liveBotsService = createLiveBotsService();

export const WORKSPACE_SYNC_WIRE_KIND = WORKSPACE_SYNC_EVENT_KIND;
