/* Copyright (c) 2026 Orrnn */

import { base64ToUint8, createScriptUuid, uint8ToBase64 } from './orrnnCompilerService';
import { decodeAndVerifyRx5Async, sha256Hex } from './orrnnRx5Codec';
import type { OrrnnScriptMode } from './orrnnTypes';

export type LocalOrrnnFolder = 'Indicators' | 'Experts' | 'Strategies';

export interface LocalOrrnnScriptEntry {
  id: string;
  scriptId: string;
  name: string;
  folder: LocalOrrnnFolder;
  mode: OrrnnScriptMode;
  hasSource: boolean;
  hasRx5: boolean;
  sourceOrrnn?: string;
  rx5Sha256?: string;
  rx5Size?: number;
  updatedAt: string;
  orrnnPath?: string;
  rx5Path?: string;
  storageKind: 'disk' | 'browser';
}

export interface LocalOrrnnDataInfo {
  desktop: boolean;
  dataDir: string;
  indicatorsDir?: string;
  expertsDir?: string;
  strategiesDir?: string;
}

export const LOCAL_ORRNN_CHANGED_EVENT = 'rtx:local-orrnn-changed';

const BROWSER_STORAGE_KEY = 'rtx5.local.orrnn.scripts.v1';
const BOT_SETTINGS_STORAGE_KEY = 'rtx5.local.orrnn.botSettings.v1';
const LOCAL_ORRNN_ENDPOINT_BASE = '/__rtx5_local_orrnn';
const WEB_DATA_DIR_LABEL = 'browser://localStorage';
const OPEN_FOLDER_WEB_MESSAGE =
  'Local disk folder opening is available in RTX5 Desktop Terminal (files are stored in browser local storage here).';

export interface PersistedLocalBotSettings {
  scriptId: string;
  symbol: string;
  timeframe: string;
  inputs: Record<string, number | boolean | string>;
  allowLiveTrading: boolean;
  visible: boolean;
  allowedTimeframes?: string[]; // undefined or empty = all timeframes
  updatedAt: string;
}

interface StoredBrowserOrrnnRecord {
  id: string;
  scriptId: string;
  name: string;
  folder: LocalOrrnnFolder;
  mode: OrrnnScriptMode;
  hasSource: boolean;
  hasRx5: boolean;
  sourceOrrnn?: string;
  rx5Base64?: string;
  rx5Sha256?: string;
  rx5Size?: number;
  updatedAt: string;
}

let cachedInfo: LocalOrrnnDataInfo | null = null;
let memoryFallbackRecords: StoredBrowserOrrnnRecord[] = [];
const rx5MemoryCache = new Map<string, Uint8Array>();

export function folderForScriptMode(mode: OrrnnScriptMode): LocalOrrnnFolder {
  switch (mode) {
    case 'algo':
      return 'Experts';
    case 'strategy':
      return 'Strategies';
    case 'indicator':
    default:
      return 'Indicators';
  }
}

/**
 * User-facing label for a local storage folder. The on-disk/persisted folder
 * identifiers are kept unchanged for compatibility; only the label differs.
 */
export function localFolderDisplayName(folder: LocalOrrnnFolder): string {
  return folder === 'Experts' ? 'Algos' : folder;
}

function modeForFolder(folder: LocalOrrnnFolder): OrrnnScriptMode {
  switch (folder) {
    case 'Experts':
      return 'algo';
    case 'Strategies':
      return 'strategy';
    case 'Indicators':
    default:
      return 'indicator';
  }
}

function sanitizeScriptName(rawName: string): string {
  const cleaned = String(rawName || '')
    .trim()
    .replace(/\.(orrnn|rx5)$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim();
  return cleaned || 'Untitled';
}

function cacheKey(folder: LocalOrrnnFolder, name: string): string {
  return `${folder}:${sanitizeScriptName(name).toLowerCase()}`;
}

function normalizeFolder(value: unknown, fallbackMode?: OrrnnScriptMode): LocalOrrnnFolder {
  if (value === 'Algos') {
    return 'Experts';
  }
  if (value === 'Indicators' || value === 'Experts' || value === 'Strategies') {
    return value;
  }
  return folderForScriptMode(fallbackMode ?? 'indicator');
}

function normalizeMode(value: unknown, folder: LocalOrrnnFolder): OrrnnScriptMode {
  if (value === 'indicator' || value === 'algo' || value === 'strategy') {
    return value;
  }
  return modeForFolder(folder);
}

function normalizeDiskEntry(raw: Record<string, unknown>): LocalOrrnnScriptEntry {
  const rawMode = raw.mode === 'indicator' || raw.mode === 'algo' || raw.mode === 'strategy'
    ? raw.mode
    : undefined;
  const folder = normalizeFolder(raw.folder, rawMode);
  const mode = normalizeMode(raw.mode, folder);
  const name = sanitizeScriptName(String(raw.name ?? raw.scriptName ?? 'Untitled'));
  const scriptId = String(raw.scriptId ?? raw.script_id ?? raw.id ?? '').trim() || createScriptUuid();
  const sourceOrrnn = typeof (raw.sourceOrrnn ?? raw.source_orrnn) === 'string'
    ? String(raw.sourceOrrnn ?? raw.source_orrnn)
    : undefined;
  const rx5Sha256 = typeof (raw.rx5Sha256 ?? raw.rx5_sha256) === 'string'
    ? String(raw.rx5Sha256 ?? raw.rx5_sha256)
    : undefined;
  const rawSize = raw.rx5Size ?? raw.rx5_size;
  const rx5Size = typeof rawSize === 'number' && Number.isFinite(rawSize) ? rawSize : undefined;
  const orrnnPath = typeof (raw.orrnnPath ?? raw.orrnn_path) === 'string'
    ? String(raw.orrnnPath ?? raw.orrnn_path)
    : undefined;
  const rx5Path = typeof (raw.rx5Path ?? raw.rx5_path) === 'string'
    ? String(raw.rx5Path ?? raw.rx5_path)
    : undefined;
  const hasSource = Boolean(raw.hasSource ?? raw.has_source ?? (sourceOrrnn !== undefined || Boolean(orrnnPath)));
  const hasRx5 = Boolean(raw.hasRx5 ?? raw.has_rx5 ?? (Boolean(rx5Sha256) || Boolean(rx5Path) || (rx5Size ?? 0) > 0));
  const updatedAt = typeof (raw.updatedAt ?? raw.updated_at) === 'string'
    ? String(raw.updatedAt ?? raw.updated_at)
    : new Date().toISOString();

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : `${folder}/${name}`,
    scriptId,
    name,
    folder,
    mode,
    hasSource,
    hasRx5,
    ...(sourceOrrnn !== undefined ? { sourceOrrnn } : {}),
    ...(rx5Sha256 !== undefined ? { rx5Sha256 } : {}),
    ...(rx5Size !== undefined ? { rx5Size } : {}),
    updatedAt,
    ...(orrnnPath !== undefined ? { orrnnPath } : {}),
    ...(rx5Path !== undefined ? { rx5Path } : {}),
    storageKind: 'disk',
  };
}

function toBrowserEntry(record: StoredBrowserOrrnnRecord): LocalOrrnnScriptEntry {
  return {
    id: record.id,
    scriptId: record.scriptId,
    name: record.name,
    folder: record.folder,
    mode: record.mode,
    hasSource: record.hasSource,
    hasRx5: record.hasRx5,
    ...(record.sourceOrrnn !== undefined ? { sourceOrrnn: record.sourceOrrnn } : {}),
    ...(record.rx5Sha256 !== undefined ? { rx5Sha256: record.rx5Sha256 } : {}),
    ...(record.rx5Size !== undefined ? { rx5Size: record.rx5Size } : {}),
    updatedAt: record.updatedAt,
    storageKind: 'browser',
  };
}

function readBrowserRecords(): StoredBrowserOrrnnRecord[] {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(BROWSER_STORAGE_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is StoredBrowserOrrnnRecord => (
        Boolean(item)
        && typeof item === 'object'
        && typeof (item as StoredBrowserOrrnnRecord).name === 'string'
        && typeof (item as StoredBrowserOrrnnRecord).folder === 'string'
      ));
    }
  } catch {
    // Fall back to in-memory records when localStorage is blocked or corrupted.
  }
  return memoryFallbackRecords.slice();
}

function writeBrowserRecords(records: StoredBrowserOrrnnRecord[]): void {
  memoryFallbackRecords = records.slice();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BROWSER_STORAGE_KEY, JSON.stringify(records));
    }
  } catch {
    // Ignore quota or storage restriction errors; memoryFallbackRecords remains intact.
  }
}

export function notifyLocalOrrnnChanged(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(LOCAL_ORRNN_CHANGED_EVENT));
  }
}

export async function getLocalOrrnnInfo(forceRefresh = false): Promise<LocalOrrnnDataInfo> {
  if (!forceRefresh && cachedInfo) {
    return cachedInfo;
  }

  if (typeof fetch === 'function') {
    try {
      const res = await fetch(`${LOCAL_ORRNN_ENDPOINT_BASE}/info`, { cache: 'no-store' });
      if (res.ok) {
        const contentType = res.headers?.get?.('content-type') ?? '';
        const json: unknown = contentType === '' || contentType.includes('json')
          ? await res.json()
          : await res.json().catch(() => null);
        if (
          json
          && typeof json === 'object'
          && (json as Record<string, unknown>).desktop === true
          && typeof (json as Record<string, unknown>).dataDir === 'string'
        ) {
          const rec = json as Record<string, unknown>;
          cachedInfo = {
            desktop: true,
            dataDir: String(rec.dataDir),
            ...(typeof rec.indicatorsDir === 'string' ? { indicatorsDir: rec.indicatorsDir } : {}),
            ...(typeof rec.expertsDir === 'string' ? { expertsDir: rec.expertsDir } : {}),
            ...(typeof rec.strategiesDir === 'string' ? { strategiesDir: rec.strategiesDir } : {}),
          };
          return cachedInfo;
        }
      }
    } catch {
      // Non-desktop or offline/test environment falls back cleanly to browser localStorage.
    }
  }

  cachedInfo = {
    desktop: false,
    dataDir: WEB_DATA_DIR_LABEL,
  };
  return cachedInfo;
}

export async function listLocalOrrnnScripts(): Promise<LocalOrrnnScriptEntry[]> {
  const info = await getLocalOrrnnInfo();
  if (info.desktop && typeof fetch === 'function') {
    try {
      const res = await fetch(`${LOCAL_ORRNN_ENDPOINT_BASE}/list`, { cache: 'no-store' });
      if (res.ok) {
        const json: unknown = await res.json();
        const rawList = Array.isArray(json)
          ? json
          : json && typeof json === 'object' && Array.isArray((json as Record<string, unknown>).scripts)
            ? ((json as Record<string, unknown>).scripts as unknown[])
            : json && typeof json === 'object' && Array.isArray((json as Record<string, unknown>).entries)
              ? ((json as Record<string, unknown>).entries as unknown[])
              : [];
        return rawList
          .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
          .map(normalizeDiskEntry)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }
    } catch {
      // Fall through to browser records if desktop list call fails unexpectedly.
    }
  }

  return readBrowserRecords()
    .map(toBrowserEntry)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function saveLocalOrrnnScript(input: {
  scriptId?: string;
  name: string;
  mode: OrrnnScriptMode;
  sourceOrrnn?: string;
  rx5Bytes?: Uint8Array;
  rx5Sha256?: string;
}): Promise<LocalOrrnnScriptEntry> {
  const folder = folderForScriptMode(input.mode);
  const cleanName = sanitizeScriptName(input.name);
  const computedSha = input.rx5Bytes ? (input.rx5Sha256 || sha256Hex(input.rx5Bytes)) : input.rx5Sha256;

  if (input.rx5Bytes) {
    rx5MemoryCache.set(cacheKey(folder, cleanName), new Uint8Array(input.rx5Bytes));
  }

  const info = await getLocalOrrnnInfo();
  if (info.desktop && typeof fetch === 'function') {
    const res = await fetch(`${LOCAL_ORRNN_ENDPOINT_BASE}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scriptId: input.scriptId?.trim() || undefined,
        name: cleanName,
        folder,
        mode: input.mode,
        ...(input.sourceOrrnn !== undefined ? { sourceOrrnn: input.sourceOrrnn } : {}),
        ...(input.rx5Bytes ? { rx5Base64: uint8ToBase64(input.rx5Bytes) } : {}),
        ...(computedSha ? { rx5Sha256: computedSha } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`Failed to save local script "${cleanName}" (${res.status})`);
    }
    const json = (await res.json()) as Record<string, unknown>;
    const rawEntry = (json.entry && typeof json.entry === 'object'
      ? json.entry
      : json.script && typeof json.script === 'object'
        ? json.script
        : json) as Record<string, unknown>;
    const entry = normalizeDiskEntry({
      ...rawEntry,
      name: rawEntry.name ?? cleanName,
      folder: rawEntry.folder ?? folder,
      mode: rawEntry.mode ?? input.mode,
      scriptId: rawEntry.scriptId ?? rawEntry.script_id ?? input.scriptId,
      sourceOrrnn: rawEntry.sourceOrrnn ?? input.sourceOrrnn,
      rx5Sha256: rawEntry.rx5Sha256 ?? computedSha,
      rx5Size: rawEntry.rx5Size ?? input.rx5Bytes?.byteLength,
    });
    notifyLocalOrrnnChanged();
    return entry;
  }

  const records = readBrowserRecords();
  const targetKey = cacheKey(folder, cleanName);
  const existingIdx = records.findIndex((r) => cacheKey(r.folder, r.name) === targetKey);
  const existing = existingIdx >= 0 ? records[existingIdx] : undefined;

  const finalSource = input.sourceOrrnn !== undefined ? input.sourceOrrnn : existing?.sourceOrrnn;
  const finalRx5Base64 = input.rx5Bytes !== undefined ? uint8ToBase64(input.rx5Bytes) : existing?.rx5Base64;
  const finalSha = input.rx5Bytes !== undefined ? computedSha : existing?.rx5Sha256;
  const finalSize = input.rx5Bytes !== undefined ? input.rx5Bytes.byteLength : existing?.rx5Size;
  const scriptId = input.scriptId?.trim() || existing?.scriptId || createScriptUuid();

  const nextRecord: StoredBrowserOrrnnRecord = {
    id: `${folder}/${cleanName}`,
    scriptId,
    name: cleanName,
    folder,
    mode: input.mode,
    hasSource: finalSource !== undefined,
    hasRx5: Boolean(finalRx5Base64 && finalRx5Base64.length > 0),
    ...(finalSource !== undefined ? { sourceOrrnn: finalSource } : {}),
    ...(finalRx5Base64 !== undefined ? { rx5Base64: finalRx5Base64 } : {}),
    ...(finalSha !== undefined ? { rx5Sha256: finalSha } : {}),
    ...(finalSize !== undefined ? { rx5Size: finalSize } : {}),
    updatedAt: new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    records[existingIdx] = nextRecord;
  } else {
    records.unshift(nextRecord);
  }
  writeBrowserRecords(records);
  notifyLocalOrrnnChanged();
  return toBrowserEntry(nextRecord);
}

export async function readLocalRx5Bytes(folder: LocalOrrnnFolder, name: string): Promise<Uint8Array | null> {
  const cleanName = sanitizeScriptName(name);
  const key = cacheKey(folder, cleanName);
  const cached = rx5MemoryCache.get(key);
  if (cached) {
    return new Uint8Array(cached);
  }

  const info = await getLocalOrrnnInfo();
  if (info.desktop && typeof fetch === 'function') {
    try {
      const url = `${LOCAL_ORRNN_ENDPOINT_BASE}/rx5?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(cleanName)}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return null;
      const contentType = res.headers?.get?.('content-type') ?? '';
      let bytes: Uint8Array | null = null;
      if (contentType.includes('application/json')) {
        const json = (await res.json()) as Record<string, unknown>;
        const b64 = json.rx5Base64 ?? json.rx5_base64;
        if (typeof b64 === 'string' && b64.length > 0) {
          bytes = base64ToUint8(b64);
        }
      } else {
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 0) {
          bytes = new Uint8Array(buf);
        }
      }
      if (bytes && bytes.byteLength > 0) {
        rx5MemoryCache.set(key, new Uint8Array(bytes));
        return bytes;
      }
      return null;
    } catch {
      return null;
    }
  }

  const records = readBrowserRecords();
  const match = records.find((r) => cacheKey(r.folder, r.name) === key);
  if (!match?.rx5Base64) return null;
  const decoded = base64ToUint8(match.rx5Base64);
  rx5MemoryCache.set(key, new Uint8Array(decoded));
  return decoded;
}

export async function deleteLocalOrrnnScript(folder: LocalOrrnnFolder, name: string): Promise<boolean> {
  const cleanName = sanitizeScriptName(name);
  const key = cacheKey(folder, cleanName);
  rx5MemoryCache.delete(key);

  const info = await getLocalOrrnnInfo();
  if (info.desktop && typeof fetch === 'function') {
    try {
      let res = await fetch(`${LOCAL_ORRNN_ENDPOINT_BASE}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder, name: cleanName }),
      });
      if (res.status === 405) {
        const qs = `folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(cleanName)}`;
        res = await fetch(`${LOCAL_ORRNN_ENDPOINT_BASE}/delete?${qs}`, { method: 'DELETE' });
      }
      if (!res.ok) return false;
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const deleted = json.deleted !== undefined ? Boolean(json.deleted) : json.ok !== undefined ? Boolean(json.ok) : true;
      if (deleted) {
        notifyLocalOrrnnChanged();
      }
      return deleted;
    } catch {
      return false;
    }
  }

  const records = readBrowserRecords();
  const filtered = records.filter((r) => cacheKey(r.folder, r.name) !== key);
  if (filtered.length === records.length) {
    return false;
  }
  writeBrowserRecords(filtered);
  notifyLocalOrrnnChanged();
  return true;
}

export async function openLocalDataFolder(
  folder?: LocalOrrnnFolder,
): Promise<{ opened: boolean; path?: string; message?: string }> {
  const info = await getLocalOrrnnInfo();
  if (!info.desktop) {
    return {
      opened: false,
      message: OPEN_FOLDER_WEB_MESSAGE,
    };
  }

  try {
    const res = await fetch(`${LOCAL_ORRNN_ENDPOINT_BASE}/open-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(folder ? { folder } : {}),
    });
    if (!res.ok) {
      return {
        opened: false,
        message: `Failed to open local data folder (${res.status})`,
      };
    }
    const json = (await res.json()) as Record<string, unknown>;
    return {
      opened: Boolean(json.opened ?? true),
      ...(typeof json.path === 'string' ? { path: json.path } : {}),
      ...(typeof json.message === 'string' ? { message: json.message } : {}),
    };
  } catch (err) {
    return {
      opened: false,
      message: err instanceof Error ? err.message : 'Failed to open local data folder',
    };
  }
}

let botSettingsMemoryFallback: Record<string, PersistedLocalBotSettings> = {};

function normalizeBotSettingsSymbol(symbol?: string): string {
  return String(symbol || '').trim().toUpperCase();
}

function normalizeBotSettingsTimeframes(allowedTimeframes?: string[]): string[] | undefined {
  if (!Array.isArray(allowedTimeframes) || allowedTimeframes.length === 0) return undefined;
  const cleaned = allowedTimeframes
    .map((tf) => String(tf || '').trim().toUpperCase())
    .filter((tf) => tf.length > 0);
  if (cleaned.length === 0) return undefined;
  return Array.from(new Set(cleaned));
}

function clonePersistedBotSettings(entry: PersistedLocalBotSettings): PersistedLocalBotSettings {
  const inputs: Record<string, number | boolean | string> = {};
  if (entry.inputs && typeof entry.inputs === 'object') {
    for (const [k, v] of Object.entries(entry.inputs)) {
      if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') {
        inputs[k] = v;
      }
    }
  }
  const allowedTimeframes = normalizeBotSettingsTimeframes(entry.allowedTimeframes);
  return {
    scriptId: String(entry.scriptId || '').trim(),
    symbol: normalizeBotSettingsSymbol(entry.symbol),
    timeframe: String(entry.timeframe || 'M1').trim().toUpperCase() || 'M1',
    inputs,
    allowLiveTrading: entry.allowLiveTrading !== false,
    visible: entry.visible !== false,
    ...(allowedTimeframes ? { allowedTimeframes } : {}),
    updatedAt: typeof entry.updatedAt === 'string' && entry.updatedAt ? entry.updatedAt : new Date().toISOString(),
  };
}

function isValidPersistedBotSettings(value: unknown): value is PersistedLocalBotSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.scriptId === 'string'
    && rec.scriptId.trim().length > 0
    && typeof rec.inputs === 'object'
    && rec.inputs !== null
    && !Array.isArray(rec.inputs)
  );
}

function readBotSettingsMap(): Record<string, PersistedLocalBotSettings> {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(BOT_SETTINGS_STORAGE_KEY);
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out: Record<string, PersistedLocalBotSettings> = {};
      for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (isValidPersistedBotSettings(val)) {
          out[key] = clonePersistedBotSettings(val);
        }
      }
      return out;
    }
  } catch {
    // Fall back to in-memory map when localStorage is blocked or corrupted.
  }
  const copy: Record<string, PersistedLocalBotSettings> = {};
  for (const [key, val] of Object.entries(botSettingsMemoryFallback)) {
    copy[key] = clonePersistedBotSettings(val);
  }
  return copy;
}

function writeBotSettingsMap(map: Record<string, PersistedLocalBotSettings>): void {
  const copy: Record<string, PersistedLocalBotSettings> = {};
  for (const [key, val] of Object.entries(map)) {
    copy[key] = clonePersistedBotSettings(val);
  }
  botSettingsMemoryFallback = copy;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BOT_SETTINGS_STORAGE_KEY, JSON.stringify(copy));
    }
  } catch {
    // Ignore quota or storage restriction errors; in-memory fallback remains intact.
  }
}

export function loadPersistedBotSettings(
  scriptId: string,
  symbol?: string,
): PersistedLocalBotSettings | null {
  const sid = String(scriptId || '').trim();
  if (!sid) return null;
  const map = readBotSettingsMap();
  const sym = normalizeBotSettingsSymbol(symbol);
  if (sym) {
    const exact = map[`${sid}::${sym}`];
    if (exact) return clonePersistedBotSettings(exact);
  }
  const fallback = map[sid];
  return fallback ? clonePersistedBotSettings(fallback) : null;
}

export function savePersistedBotSettings(settings: PersistedLocalBotSettings): void {
  const sid = String(settings.scriptId || '').trim();
  if (!sid) return;
  const sym = normalizeBotSettingsSymbol(settings.symbol);
  const key = sym ? `${sid}::${sym}` : sid;
  const normalized = clonePersistedBotSettings({
    ...settings,
    scriptId: sid,
    symbol: sym,
    updatedAt: settings.updatedAt || new Date().toISOString(),
  });
  const map = readBotSettingsMap();
  map[key] = normalized;
  writeBotSettingsMap(map);
}

export function listPersistedBotSettings(): PersistedLocalBotSettings[] {
  const map = readBotSettingsMap();
  return Object.values(map)
    .map(clonePersistedBotSettings)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deletePersistedBotSettings(scriptId: string, symbol?: string): void {
  const sid = String(scriptId || '').trim();
  if (!sid) return;
  const map = readBotSettingsMap();
  const sym = normalizeBotSettingsSymbol(symbol);
  let changed = false;
  if (sym) {
    const key = `${sid}::${sym}`;
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      delete map[key];
      changed = true;
    }
  } else {
    if (Object.prototype.hasOwnProperty.call(map, sid)) {
      delete map[sid];
      changed = true;
    }
    const prefix = `${sid}::`;
    for (const key of Object.keys(map)) {
      if (key.startsWith(prefix)) {
        delete map[key];
        changed = true;
      }
    }
  }
  if (changed) {
    writeBotSettingsMap(map);
  }
}

export async function decodeLocalRx5ManifestTitle(rx5Bytes: Uint8Array): Promise<string | null> {
  if (!rx5Bytes || rx5Bytes.byteLength === 0) return null;
  try {
    const decoded = await decodeAndVerifyRx5Async(rx5Bytes, { rejectServerOnly: false });
    const title = typeof decoded.manifest?.title === 'string' ? decoded.manifest.title.trim() : '';
    return title || null;
  } catch {
    return null;
  }
}
