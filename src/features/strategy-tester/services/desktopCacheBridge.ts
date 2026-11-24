/**
 * Desktop `clientcore` Local Disk Cache Bridge (STEP-15).
 *
 * Talks strictly to loopback `127.0.0.1` / `localhost` routes registered by
 * `desktop-clients/clientcore/tester_cache.go` (`/api/v2/tester-cache/*`).
 */

import { isDesktopBackendTarget } from '../../../config/backendTarget.js';
import type { DesktopCacheStats } from '../types';

export const DEFAULT_DESKTOP_CACHE_URL = 'http://127.0.0.1:18080';

export function isLoopbackCacheOrigin(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost';
  } catch {
    return false;
  }
}

export function normalizeDesktopCacheBaseUrl(rawUrl?: string): string {
  const trimmed = String(rawUrl || DEFAULT_DESKTOP_CACHE_URL).trim().replace(/\/+$/, '');
  if (!isLoopbackCacheOrigin(trimmed)) {
    throw new Error(`Refusing non-loopback tester cache URL: "${trimmed}"`);
  }
  return trimmed;
}

export function isDesktopCacheBridgeAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { electron?: unknown };
  return Boolean(w.electron) || isDesktopBackendTarget();
}

export async function fetchDesktopCacheStats(
  baseUrl: string = DEFAULT_DESKTOP_CACHE_URL,
  includeEntries = false,
  signal?: AbortSignal,
): Promise<DesktopCacheStats> {
  const origin = normalizeDesktopCacheBaseUrl(baseUrl);
  const res = await fetch(
    `${origin}/api/v2/tester-cache/stats${includeEntries ? '?include_entries=1' : ''}`,
    { method: 'GET', signal },
  );
  if (!res.ok) {
    throw new Error(`Tester cache stats HTTP ${res.status}`);
  }
  return (await res.json()) as DesktopCacheStats;
}

export async function updateDesktopCacheLimitGb(
  baseUrl: string,
  limitGb: number,
  signal?: AbortSignal,
): Promise<{ ok: boolean; stats: DesktopCacheStats }> {
  const origin = normalizeDesktopCacheBaseUrl(baseUrl);
  const clamped = Math.max(20, Math.min(50, Math.trunc(limitGb)));
  const res = await fetch(`${origin}/api/v2/tester-cache/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ limit_gb: clamped }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Tester cache config HTTP ${res.status}`);
  }
  return (await res.json()) as { ok: boolean; stats: DesktopCacheStats };
}

export async function checkDesktopCacheHas(
  baseUrl: string,
  keys: readonly { key: string; sha256?: string }[],
  signal?: AbortSignal,
): Promise<{ ok: boolean; present: string[]; missing: string[] }> {
  const origin = normalizeDesktopCacheBaseUrl(baseUrl);
  const res = await fetch(`${origin}/api/v2/tester-cache/has`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keys }),
    signal,
  });
  if (!res.ok) {
    throw new Error(`Tester cache has HTTP ${res.status}`);
  }
  return (await res.json()) as { ok: boolean; present: string[]; missing: string[] };
}

export async function readDesktopCacheChunk(
  baseUrl: string,
  key: string,
  options?: { offset?: number; length?: number; sha256?: string; verify?: boolean; signal?: AbortSignal },
): Promise<Uint8Array> {
  const origin = normalizeDesktopCacheBaseUrl(baseUrl);
  const encodedPath = key
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const params = new URLSearchParams();
  if (options?.offset !== undefined) params.set('offset', String(Math.max(0, Math.trunc(options.offset))));
  if (options?.length !== undefined) params.set('length', String(Math.max(0, Math.trunc(options.length))));
  if (options?.verify) params.set('verify', '1');
  if (options?.sha256) params.set('sha256', options.sha256);
  const qs = params.toString();
  const res = await fetch(
    `${origin}/api/v2/tester-cache/chunks/${encodedPath}${qs ? `?${qs}` : ''}`,
    { method: 'GET', signal: options?.signal },
  );
  if (!res.ok) {
    throw new Error(`Tester cache read HTTP ${res.status}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function putDesktopCacheChunk(
  baseUrl: string,
  key: string,
  bytes: Uint8Array,
  sha256?: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; used_bytes: number; max_bytes: number }> {
  const origin = normalizeDesktopCacheBaseUrl(baseUrl);
  const encodedPath = key
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
  };
  if (sha256) {
    headers['X-RTX5-SHA256'] = sha256;
  }
  const body = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer]);
  const res = await fetch(`${origin}/api/v2/tester-cache/chunks/${encodedPath}`, {
    method: 'PUT',
    headers,
    body,
    signal,
  });
  if (!res.ok) {
    throw new Error(`Tester cache put HTTP ${res.status}`);
  }
  return (await res.json()) as { ok: boolean; used_bytes: number; max_bytes: number };
}
