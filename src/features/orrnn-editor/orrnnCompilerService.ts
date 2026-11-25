/* Copyright (c) 2026 Orrnn */

import { getDynamicUrl, getToken } from '../../api/client';
import {
  onWorkspaceSyncEvent,
  type DecodedWorkspaceSyncEvent,
} from '../../services/binaryTcpMarketStream';
import { getCommittedBrokerAccountSessionScope } from '../../services/brokerSession';
import {
  attachCompilerWorkerPort,
  type CompilerWorkerPortLike,
  type CompilerWorkerRequest,
  type CompilerWorkerResponse,
} from '../../workers/orrnn-compiler.worker';
import { compileOrrnnSource } from './orrnnCompilerCore';
import type {
  ChartIndicatorInstance,
  CompileOptions,
  CompileResult,
  IOrrnnCompiler,
  IWorkspaceSyncAdapter,
  UserScriptRecord,
  WorkspaceSnapshot,
  WorkspaceSyncDelta,
} from './orrnnTypes';

export interface CompilerWorkerClientPort {
  postMessage(message: CompilerWorkerRequest, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<CompilerWorkerResponse>) => void) | null;
  onerror?: ((event: ErrorEvent) => void) | null;
  terminate?: () => void;
}

export class OrrnnCompilerService implements IOrrnnCompiler {
  private worker: CompilerWorkerClientPort | null = null;
  private cleanupPort: (() => void) | null = null;
  private reqCounter = 0;
  private readonly pending = new Map<
    string,
    { resolve: (res: CompileResult) => void; reject: (err: Error) => void }
  >();

  constructor(private readonly workerFactory?: () => CompilerWorkerClientPort) {}

  private ensureWorker(): CompilerWorkerClientPort | null {
    if (this.worker) return this.worker;

    if (this.workerFactory) {
      this.worker = this.workerFactory();
    } else if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(
          new URL('../../workers/orrnn-compiler.worker.ts', import.meta.url),
          { type: 'module' },
        ) as unknown as CompilerWorkerClientPort;
      } catch {
        this.worker = null;
      }
    } else if (typeof MessageChannel !== 'undefined') {
      // Async off-callstack MessageChannel fallback when Web Worker global is absent (e.g. jsdom/Node)
      const channel = new MessageChannel();
      this.cleanupPort = attachCompilerWorkerPort(channel.port2 as unknown as CompilerWorkerPortLike);
      channel.port1.start?.();
      channel.port2.start?.();
      this.worker = {
        postMessage: (msg, transfer) => channel.port1.postMessage(msg, transfer ?? []),
        set onmessage(fn) {
          channel.port1.onmessage = fn as unknown as ((ev: MessageEvent) => void) | null;
        },
        get onmessage() {
          return channel.port1.onmessage as ((ev: MessageEvent<CompilerWorkerResponse>) => void) | null;
        },
        terminate: () => {
          channel.port1.close();
          channel.port2.close();
        },
      };
    }

    if (this.worker) {
      this.worker.onmessage = (event: MessageEvent<CompilerWorkerResponse>) => {
        const { requestId, result } = event.data ?? {};
        const waiter = this.pending.get(requestId);
        if (!waiter) return;
        this.pending.delete(requestId);
        waiter.resolve(result);
      };
      this.worker.onerror = (event: ErrorEvent) => {
        const err = new Error(event.message || 'Orrnn compiler worker error');
        this.pending.forEach((waiter) => waiter.reject(err));
        this.pending.clear();
      };
    }
    return this.worker;
  }

  async compile(source: string, opts: CompileOptions = {}): Promise<CompileResult> {
    const worker = this.ensureWorker();
    if (!worker) {
      return compileOrrnnSource(source, opts);
    }

    const requestId = `compile_${++this.reqCounter}`;
    return new Promise<CompileResult>((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      try {
        worker.postMessage({
          type: 'compile',
          requestId,
          source,
          options: opts,
        });
      } catch (err) {
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async compileToRx5(source: string, opts: CompileOptions = {}): Promise<Uint8Array> {
    const res = await this.compile(source, opts);
    if (!res.ok || !res.rx5Bytes) {
      const first = res.diagnostics[0];
      throw new Error(first ? `${first.code} (${first.line}:${first.column}): ${first.message}` : 'Compilation failed');
    }
    return res.rx5Bytes;
  }

  dispose(): void {
    this.pending.forEach((w) => w.reject(new Error('Compiler service disposed')));
    this.pending.clear();
    this.cleanupPort?.();
    this.cleanupPort = null;
    this.worker?.terminate?.();
    this.worker = null;
  }
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const tri = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHABET[(tri >>> 18) & 63];
    out += B64_ALPHABET[(tri >>> 12) & 63];
    out += i + 1 < bytes.length ? B64_ALPHABET[(tri >>> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[tri & 63] : '=';
  }
  return out;
}

export function base64ToUint8(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length * 3) / 4 - pad);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_ALPHABET.indexOf(clean[i]);
    const c1 = B64_ALPHABET.indexOf(clean[i + 1]);
    const c2 = B64_ALPHABET.indexOf(clean[i + 2]);
    const c3 = B64_ALPHABET.indexOf(clean[i + 3]);
    const tri = (c0 << 18) | (c1 << 12) | (Math.max(0, c2) << 6) | Math.max(0, c3);
    out[p++] = (tri >>> 16) & 0xff;
    if (c2 >= 0 && p < out.length) out[p++] = (tri >>> 8) & 0xff;
    if (c3 >= 0 && p < out.length) out[p++] = tri & 0xff;
  }
  return out;
}

export function createClientOriginId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `orrnn-ui-${crypto.randomUUID()}`;
    }
  } catch {
    // Fallback below
  }
  return `orrnn-ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

/** Generate an RFC 4122 lowercase UUID for user scripts. */
export function createScriptUuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().toLowerCase();
    }
  } catch {
    // Fallback below
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuidBytes(bytes);
}

/**
 * Deterministically hash `(scriptId, symbol)` into a canonical lowercase RFC 4122 UUID
 * so `/api/v2/workspace/indicators/{instance_id}` stays identical across devices.
 */
export function deriveIndicatorInstanceUuid(scriptId: string, symbol: string): string {
  const input = `${scriptId.trim().toLowerCase()}:${symbol.trim().toUpperCase() || 'EURUSD'}`;
  let h0 = 0x811c9dc5;
  let h1 = 0x9e3779b1;
  let h2 = 0x85ebca6b;
  let h3 = 0xc2b2ae35;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h0 = Math.imul(h0 ^ ch, 0x01000193) >>> 0;
    h1 = Math.imul(h1 ^ (ch + i), 0x85ebca6b) >>> 0;
    h2 = Math.imul(h2 ^ ((ch << 3) | i), 0xc2b2ae35) >>> 0;
    h3 = Math.imul(h3 ^ (ch * 31 + i), 0x27d4eb2f) >>> 0;
  }
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, h0, false);
  view.setUint32(4, h1, false);
  view.setUint32(8, h2, false);
  view.setUint32(12, h3, false);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuidBytes(bytes);
}

function formatUuidBytes(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
    if (i === 3 || i === 5 || i === 7 || i === 9) hex += '-';
  }
  return hex;
}

export interface WorkspaceSyncServiceOptions {
  brokerId?: string;
  accountLogin?: number;
  clientOriginId?: string;
  fetchImpl?: typeof fetch;
  getAuthToken?: () => string | null;
  resolveUrl?: (path: string) => string;
  subscribeEventKind8?: (listener: (ev: DecodedWorkspaceSyncEvent) => void) => () => void;
  externalClient?: IWorkspaceSyncAdapter;
}

interface BroadcastPacket {
  type: 'workspace_delta';
  brokerId: string;
  accountLogin: number;
  delta: WorkspaceSyncDelta;
}

export class OrrnnWorkspaceSyncService implements IWorkspaceSyncAdapter {
  private readonly brokerId: string;
  private readonly accountLogin: number;
  readonly clientOriginId: string;
  private readonly fetchFn: typeof fetch;
  private readonly authTokenFn: () => string | null;
  private readonly resolveUrlFn: (path: string) => string;
  private readonly listeners = new Set<(delta: WorkspaceSyncDelta) => void>();
  private readonly tombstones = new Set<string>();
  private readonly rx5Cache = new Map<string, Uint8Array>();
  private lastRev = 0;
  private resyncInFlight = false;
  private channel: BroadcastChannel | null = null;
  private unsubWire: (() => void) | null = null;
  private unsubStorage: (() => void) | null = null;
  private unsubExternal: (() => void) | null = null;
  private externalClient: IWorkspaceSyncAdapter | null = null;

  constructor(options: WorkspaceSyncServiceOptions = {}) {
    const scope = getCommittedBrokerAccountSessionScope();
    this.brokerId = (options.brokerId ?? scope?.brokerId ?? 'local').trim().toLowerCase();
    const parsedLogin = Number(options.accountLogin ?? scope?.accountId ?? 0);
    this.accountLogin = Number.isFinite(parsedLogin) ? parsedLogin : 0;
    this.clientOriginId = options.clientOriginId ?? createClientOriginId();
    this.fetchFn = options.fetchImpl ?? ((...args) => fetch(...args));
    this.authTokenFn = options.getAuthToken ?? getToken;
    this.resolveUrlFn = options.resolveUrl ?? getDynamicUrl;

    if (options.externalClient) {
      this.attachExternalSyncClient(options.externalClient);
    }

    const channelName = `rtx5-wsync:${this.brokerId}:${this.accountLogin}`;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.channel = new BroadcastChannel(channelName);
        this.channel.onmessage = (event: MessageEvent<BroadcastPacket>) => {
          const pkt = event.data;
          if (!pkt || pkt.type !== 'workspace_delta') return;
          if (pkt.brokerId !== this.brokerId || pkt.accountLogin !== this.accountLogin) return;
          this.handleIncomingDelta(pkt.delta);
        };
      } catch {
        this.channel = null;
      }
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onStorage = (ev: StorageEvent) => {
        if (ev.key !== `rtx5-wsync-evt:${this.brokerId}:${this.accountLogin}` || !ev.newValue) return;
        try {
          const pkt = JSON.parse(ev.newValue) as BroadcastPacket;
          if (pkt?.delta) this.handleIncomingDelta(pkt.delta);
        } catch {
          // Ignore malformed storage payload
        }
      };
      window.addEventListener('storage', onStorage);
      this.unsubStorage = () => window.removeEventListener('storage', onStorage);
    }

    const subWire = options.subscribeEventKind8 ?? onWorkspaceSyncEvent;
    this.unsubWire = subWire((ev) => {
      if (ev.accountLogin !== this.accountLogin && this.accountLogin !== 0) return;
      this.handleWireEvent(ev);
    });
  }

  attachExternalSyncClient(client: IWorkspaceSyncAdapter): void {
    this.unsubExternal?.();
    this.externalClient = client;
    this.unsubExternal = client.subscribe((delta) => this.handleIncomingDelta(delta));
  }

  getCachedRx5(sha256: string): Uint8Array | undefined {
    return this.rx5Cache.get(sha256);
  }

  cacheRx5(sha256: string, bytes: Uint8Array): void {
    if (sha256) this.rx5Cache.set(sha256, bytes);
  }

  isDeletedTombstone(entityType: 'indicator' | 'script', id: string): boolean {
    return this.tombstones.has(`${this.brokerId}:${this.accountLogin}:${entityType}:${id}`);
  }

  private markTombstone(entityType: 'indicator' | 'script', id: string): void {
    this.tombstones.add(`${this.brokerId}:${this.accountLogin}:${entityType}:${id}`);
  }

  private headers(): Record<string, string> {
    const token = this.authTokenFn();
    const out: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) out.Authorization = `Bearer ${token}`;
    return out;
  }

  private broadcastDelta(delta: WorkspaceSyncDelta): void {
    const pkt: BroadcastPacket = {
      type: 'workspace_delta',
      brokerId: this.brokerId,
      accountLogin: this.accountLogin,
      delta,
    };
    if (this.channel) {
      try {
        this.channel.postMessage(pkt);
      } catch {
        // Ignore closed channel
      }
    } else if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(
          `rtx5-wsync-evt:${this.brokerId}:${this.accountLogin}`,
          JSON.stringify(pkt),
        );
      } catch {
        // Ignore restricted storage
      }
    }
  }

  private normalizeDelta(raw: WorkspaceSyncDelta): WorkspaceSyncDelta {
    const payload = raw.payload_json ?? raw.payload;
    if (payload && raw.payload_json !== payload) {
      return { ...raw, payload_json: payload };
    }
    return raw;
  }

  private async readConflictCurrentRev(res: Response): Promise<number | null> {
    try {
      const body = (await res.json()) as { current_entity_rev?: unknown };
      if (typeof body?.current_entity_rev === 'number' && Number.isFinite(body.current_entity_rev)) {
        return body.current_entity_rev;
      }
    } catch {
      // Ignore non-JSON conflict bodies
    }
    return null;
  }

  private handleWireEvent(ev: DecodedWorkspaceSyncEvent): void {
    const payload = ev.payload as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object') return;
    if (payload.kind === 'workspace_invalidation') {
      const targetRev = Number(payload.rev ?? 0);
      if (payload.rev === undefined || payload.rev === null || targetRev > this.lastRev) {
        void this.resyncFromServer();
      }
      return;
    }
    const delta = payload as unknown as WorkspaceSyncDelta;
    if (typeof delta.entity_type === 'string' && typeof delta.entity_id === 'string') {
      this.handleIncomingDelta(this.normalizeDelta(delta));
    }
  }

  private handleIncomingDelta(rawDelta: WorkspaceSyncDelta): void {
    if (!rawDelta) return;
    const delta = this.normalizeDelta(rawDelta);
    if (delta.origin_client_id && delta.origin_client_id === this.clientOriginId) {
      if (delta.rev > this.lastRev) this.lastRev = delta.rev;
      return;
    }
    if (delta.rev > 0 && delta.rev <= this.lastRev) {
      return;
    }
    if (this.lastRev > 0 && delta.rev > this.lastRev + 1) {
      void this.resyncFromServer();
      return;
    }
    if (delta.rev > this.lastRev) {
      this.lastRev = delta.rev;
    }
    if (delta.op === 'delete' && (delta.entity_type === 'indicator' || delta.entity_type === 'script')) {
      this.markTombstone(delta.entity_type, delta.entity_id);
    }
    this.listeners.forEach((cb) => cb(delta));
  }

  async resyncFromServer(): Promise<void> {
    if (this.resyncInFlight) return;
    this.resyncInFlight = true;
    try {
      const url = this.resolveUrlFn(`/api/v2/workspace/changes?since_rev=${this.lastRev}`);
      const res = await this.fetchFn(url, { method: 'GET', headers: this.headers() });
      if (res.status === 410) {
        const snap = await this.getSnapshot();
        this.lastRev = snap.rev;
        for (const scr of snap.scripts) {
          this.listeners.forEach((cb) =>
            cb({
              rev: snap.rev,
              entity_type: 'script',
              entity_id: scr.script_id,
              op: scr.deleted_at ? 'delete' : 'upsert',
              payload_json: scr as unknown as Record<string, unknown>,
              origin_client_id: 'server-resync',
              deleted_at: scr.deleted_at,
            }),
          );
        }
        for (const ind of snap.indicators) {
          this.listeners.forEach((cb) =>
            cb({
              rev: snap.rev,
              entity_type: 'indicator',
              entity_id: ind.instance_id,
              op: ind.deleted_at ? 'delete' : 'upsert',
              payload_json: ind as unknown as Record<string, unknown>,
              origin_client_id: 'server-resync',
              deleted_at: ind.deleted_at,
            }),
          );
        }
        return;
      }
      if (!res.ok) return;
      const body = (await res.json()) as {
        changes?: WorkspaceSyncDelta[];
        deltas?: WorkspaceSyncDelta[];
        current_rev?: number;
        rev?: number;
      };
      const deltas = body.changes ?? body.deltas ?? [];
      for (const raw of deltas) {
        const delta = this.normalizeDelta(raw);
        if (delta.rev > this.lastRev) this.lastRev = delta.rev;
        if (delta.op === 'delete' && (delta.entity_type === 'indicator' || delta.entity_type === 'script')) {
          this.markTombstone(delta.entity_type, delta.entity_id);
        }
        this.listeners.forEach((cb) => cb(delta));
      }
      const nextRev = body.current_rev ?? body.rev;
      if (typeof nextRev === 'number' && nextRev > this.lastRev) {
        this.lastRev = nextRev;
      }
    } finally {
      this.resyncInFlight = false;
    }
  }

  async fetchScriptRx5(scriptId: string): Promise<Uint8Array | null> {
    if (this.externalClient?.fetchScriptRx5) {
      return this.externalClient.fetchScriptRx5(scriptId);
    }
    const cached = this.rx5Cache.get(scriptId);
    if (cached) return cached;
    const token = this.authTokenFn();
    const headers: Record<string, string> = { Accept: 'application/octet-stream' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const url = this.resolveUrlFn(`/api/v2/workspace/scripts/${encodeURIComponent(scriptId)}/rx5`);
    const res = await this.fetchFn(url, { method: 'GET', headers });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0) return null;
    this.cacheRx5(scriptId, bytes);
    const shaHeader = res.headers?.get?.('X-Rx5-Sha256');
    if (shaHeader) this.cacheRx5(shaHeader, bytes);
    return bytes;
  }

  async getSnapshot(symbol?: string, timeframe?: string): Promise<WorkspaceSnapshot> {
    if (this.externalClient) return this.externalClient.getSnapshot(symbol, timeframe);
    const params = new URLSearchParams();
    if (symbol) params.set('symbol', symbol);
    if (timeframe) params.set('timeframe', timeframe);
    const qs = params.toString();
    const url = this.resolveUrlFn(`/api/v2/workspace/snapshot${qs ? `?${qs}` : ''}`);
    const res = await this.fetchFn(url, { method: 'GET', headers: this.headers() });
    if (!res.ok) {
      throw new Error(`Workspace snapshot failed (${res.status})`);
    }
    const snap = (await res.json()) as WorkspaceSnapshot;
    if (typeof snap.rev === 'number') this.lastRev = Math.max(this.lastRev, snap.rev);
    return {
      rev: snap.rev ?? 0,
      scripts: (snap.scripts ?? []).filter((s) => !s.deleted_at && !this.isDeletedTombstone('script', s.script_id)),
      indicators: (snap.indicators ?? []).filter(
        (i) => !i.deleted_at && !this.isDeletedTombstone('indicator', i.instance_id),
      ),
    };
  }

  async upsertScript(
    script: Omit<UserScriptRecord, 'updated_at'> & { base_version?: number },
  ): Promise<UserScriptRecord> {
    if (this.externalClient) return this.externalClient.upsertScript(script);
    if (this.isDeletedTombstone('script', script.script_id)) {
      throw new Error(`Refusing to resurrect deleted script ${script.script_id}`);
    }
    const b64 = script.rx5_base64 ?? script.rx5_bytes_b64;
    const payload: Record<string, unknown> = {
      ...script,
      broker_id: script.broker_id || (this.brokerId && this.brokerId !== 'local' ? this.brokerId : undefined),
      account_login:
        script.account_login && script.account_login > 0
          ? script.account_login
          : this.accountLogin > 0
            ? this.accountLogin
            : undefined,
      rx5_base64: b64,
      rx5_bytes_b64: b64,
      origin_client_id: this.clientOriginId,
    };
    const url = this.resolveUrlFn(`/api/v2/workspace/scripts/${encodeURIComponent(script.script_id)}`);
    let res = await this.fetchFn(url, {
      method: 'PUT',
      headers: this.headers(),
      body: JSON.stringify(payload),
    });
    if (res.status === 409) {
      const currentRev = await this.readConflictCurrentRev(res);
      if (currentRev !== null) {
        res = await this.fetchFn(url, {
          method: 'PUT',
          headers: this.headers(),
          body: JSON.stringify({ ...payload, base_version: currentRev, base_entity_rev: currentRev }),
        });
      }
      if (res.status === 409) {
        throw new Error('Conflict (409): script version changed on another device');
      }
    }
    if (!res.ok) {
      throw new Error(`Script sync failed (${res.status})`);
    }
    const saved = (await res.json()) as UserScriptRecord;
    if (b64) {
      try {
        const rawBytes = base64ToUint8(b64);
        this.cacheRx5(saved.script_id, rawBytes);
        if (saved.rx5_sha256) this.cacheRx5(saved.rx5_sha256, rawBytes);
      } catch {
        // Ignore malformed local base64 cache populate
      }
    }
    const nextRev = typeof saved.rev === 'number' && saved.rev > 0 ? saved.rev : this.lastRev + 1;
    this.lastRev = Math.max(this.lastRev, nextRev);
    this.broadcastDelta({
      rev: this.lastRev,
      entity_type: 'script',
      entity_id: saved.script_id,
      op: 'upsert',
      payload_json: saved as unknown as Record<string, unknown>,
      origin_client_id: this.clientOriginId,
    });
    return saved;
  }

  async deleteScript(scriptId: string): Promise<void> {
    if (this.externalClient) return this.externalClient.deleteScript(scriptId);
    this.markTombstone('script', scriptId);
    const url = this.resolveUrlFn(`/api/v2/workspace/scripts/${encodeURIComponent(scriptId)}`);
    const res = await this.fetchFn(url, { method: 'DELETE', headers: this.headers() });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Delete script failed (${res.status})`);
    }
    const rev = ++this.lastRev;
    this.broadcastDelta({
      rev,
      entity_type: 'script',
      entity_id: scriptId,
      op: 'delete',
      origin_client_id: this.clientOriginId,
      deleted_at: new Date().toISOString(),
    });
  }

  async upsertIndicator(
    instance: Omit<ChartIndicatorInstance, 'updated_at'> & { base_entity_rev?: number },
  ): Promise<ChartIndicatorInstance> {
    if (this.externalClient) return this.externalClient.upsertIndicator(instance);
    if (this.isDeletedTombstone('indicator', instance.instance_id)) {
      throw new Error(`Refusing to resurrect deleted indicator ${instance.instance_id}`);
    }
    const payload: Record<string, unknown> = {
      ...instance,
      broker_id: instance.broker_id || (this.brokerId && this.brokerId !== 'local' ? this.brokerId : undefined),
      account_login:
        instance.account_login && instance.account_login > 0
          ? instance.account_login
          : this.accountLogin > 0
            ? this.accountLogin
            : undefined,
      origin_client_id: this.clientOriginId,
      updated_by_client: this.clientOriginId,
    };
    const url = this.resolveUrlFn(`/api/v2/workspace/indicators/${encodeURIComponent(instance.instance_id)}`);
    let res = await this.fetchFn(url, {
      method: 'PUT',
      headers: this.headers(),
      body: JSON.stringify(payload),
    });
    if (res.status === 409) {
      const currentRev = await this.readConflictCurrentRev(res);
      if (currentRev !== null) {
        res = await this.fetchFn(url, {
          method: 'PUT',
          headers: this.headers(),
          body: JSON.stringify({ ...payload, base_entity_rev: currentRev }),
        });
      }
      if (res.status === 409) {
        throw new Error('Conflict (409): indicator revision changed on another device');
      }
    }
    if (!res.ok) {
      throw new Error(`Indicator sync failed (${res.status})`);
    }
    const saved = (await res.json()) as ChartIndicatorInstance;
    const nextRev = typeof saved.rev === 'number' && saved.rev > 0 ? saved.rev : this.lastRev + 1;
    this.lastRev = Math.max(this.lastRev, nextRev);
    this.broadcastDelta({
      rev: this.lastRev,
      entity_type: 'indicator',
      entity_id: saved.instance_id,
      op: 'upsert',
      payload_json: saved as unknown as Record<string, unknown>,
      origin_client_id: this.clientOriginId,
    });
    return saved;
  }

  async deleteIndicator(instanceId: string): Promise<void> {
    if (this.externalClient) return this.externalClient.deleteIndicator(instanceId);
    this.markTombstone('indicator', instanceId);
    const url = this.resolveUrlFn(`/api/v2/workspace/indicators/${encodeURIComponent(instanceId)}`);
    const res = await this.fetchFn(url, { method: 'DELETE', headers: this.headers() });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Delete indicator failed (${res.status})`);
    }
    const rev = ++this.lastRev;
    this.broadcastDelta({
      rev,
      entity_type: 'indicator',
      entity_id: instanceId,
      op: 'delete',
      origin_client_id: this.clientOriginId,
      deleted_at: new Date().toISOString(),
    });
  }

  subscribe(listener: (delta: WorkspaceSyncDelta) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.channel?.close();
    this.channel = null;
    this.unsubWire?.();
    this.unsubWire = null;
    this.unsubStorage?.();
    this.unsubStorage = null;
    this.unsubExternal?.();
    this.unsubExternal = null;
    this.listeners.clear();
  }
}
