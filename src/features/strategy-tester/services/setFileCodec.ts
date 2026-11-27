/**
 * MT5 `.set` parameter file codec + `.rx5` Section 0x01 CBOR Manifest decoder.
 *
 * - Supports standard MT5 `.set` syntax:
 *     `ParamName=value`
 *     `ParamName=value||start||step||stop||Y|N`
 *   with `;` / `#` comment headers and optional UTF-8 BOM.
 * - Decodes `.rx5` binary packages (`RX5\0` 64-byte LE header + 16-byte section
 *   directory + RFC 8949 Section 0x01 CBOR Manifest) cleanly offline.
 */

import type {
  TesterInputDef,
  TesterInputEntry,
  TesterInputFieldType,
  TesterInputValue,
  TesterScriptManifest,
} from '../types';

export interface ParsedSetEntry {
  readonly key: string;
  readonly rawValue: string;
  readonly value: TesterInputValue;
  readonly start?: number;
  readonly step?: number;
  readonly stop?: number;
  readonly optimize?: boolean;
}

export interface ParsedSetFile {
  readonly entries: readonly ParsedSetEntry[];
  readonly comments: readonly string[];
  readonly warnings: readonly string[];
}

export interface ApplySetResult {
  readonly nextInputs: Record<string, TesterInputEntry>;
  readonly appliedCount: number;
  readonly unknownKeys: readonly string[];
  readonly warnings: readonly string[];
}

export interface SerializeSetFileMeta {
  scriptTitle?: string;
  symbol?: string;
  timeframe?: string;
  headerComment?: string;
  includeOptimizationRanges?: boolean;
}

export type ManifestInputLike = Omit<TesterInputDef, 'optimizable'> & {
  readonly optimizable?: boolean;
};

export interface ManifestSetSerializeMeta {
  title?: string;
  symbol?: string;
  timeframe?: string;
  headerComment?: string;
}

export interface ParsedManifestSetResult {
  readonly values: Record<string, number | boolean | string>;
  readonly appliedCount: number;
  readonly unknownKeys: string[];
  readonly warnings: string[];
}

const RX5_MAGIC_0 = 0x52; // 'R'
const RX5_MAGIC_1 = 0x58; // 'X'
const RX5_MAGIC_2 = 0x35; // '5'
const RX5_MAGIC_3 = 0x00; // '\0'
const RX5_HEADER_SIZE = 64;
const RX5_DIR_ENTRY_SIZE = 16;
const RX5_MAX_PACKAGE_BYTES = 4 * 1024 * 1024;
const RX5_MAX_SECTIONS = 64;
const RX5_SECTION_MANIFEST = 0x01;
const RX5_FLAG_GPU_COMPATIBLE = 1 << 1;
const MAX_CBOR_DEPTH = 32;

const textDecoder = new TextDecoder('utf-8', { fatal: false });

export function createDefaultInputEntry(def: TesterInputDef): TesterInputEntry {
  const isNumeric = def.type === 'int' || def.type === 'float';
  const numericDefault = typeof def.defval === 'number' ? def.defval : Number(def.defval);
  const start = isNumeric && Number.isFinite(def.min) ? def.min : isNumeric && Number.isFinite(numericDefault) ? numericDefault : undefined;
  const step = isNumeric && Number.isFinite(def.step) ? def.step : isNumeric ? (def.type === 'int' ? 1 : 0.01) : undefined;
  const stop = isNumeric && Number.isFinite(def.max) ? def.max : isNumeric && Number.isFinite(numericDefault) ? numericDefault : undefined;

  return {
    def,
    value: def.defval,
    ...(start !== undefined ? { start } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(stop !== undefined ? { stop } : {}),
    optimize: false,
    ...(def.group !== undefined ? { group: def.group } : {}),
    ...(def.tooltip !== undefined ? { tooltip: def.tooltip } : {}),
    ...(def.unit !== undefined ? { unit: def.unit } : {}),
  };
}

function parseSetScalar(raw: string): TesterInputValue {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed !== '' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseOptionalNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : undefined;
}

function parseOptimizeFlag(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const norm = raw.trim().toUpperCase();
  if (norm === 'Y' || norm === '1' || norm === 'TRUE') return true;
  if (norm === 'N' || norm === '0' || norm === 'FALSE') return false;
  return undefined;
}

export function parseSetFile(rawText: string): ParsedSetFile {
  const clean = String(rawText ?? '').replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  const entries: ParsedSetEntry[] = [];
  const comments: string[] = [];
  const warnings: string[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith(';') || line.startsWith('#')) {
      comments.push(line.slice(1).trim());
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      warnings.push(`Line ${i + 1}: ignored malformed line "${line}"`);
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    const rhs = line.slice(eqIdx + 1);
    if (!key) {
      warnings.push(`Line ${i + 1}: empty parameter key`);
      continue;
    }

    const parts = rhs.split('||');
    const rawValue = parts[0] ?? '';
    const value = parseSetScalar(rawValue);
    const start = parts.length > 1 ? parseOptionalNumber(parts[1]) : undefined;
    const step = parts.length > 2 ? parseOptionalNumber(parts[2]) : undefined;
    const stop = parts.length > 3 ? parseOptionalNumber(parts[3]) : undefined;
    const optimize = parts.length > 4 ? parseOptimizeFlag(parts[4]) : undefined;

    if (seenKeys.has(key)) {
      warnings.push(`Line ${i + 1}: duplicate parameter "${key}" overwritten`);
      const existingIdx = entries.findIndex((e) => e.key === key);
      if (existingIdx >= 0) entries.splice(existingIdx, 1);
    }
    seenKeys.add(key);

    entries.push({
      key,
      rawValue: rawValue.trim(),
      value,
      ...(start !== undefined ? { start } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(stop !== undefined ? { stop } : {}),
      ...(optimize !== undefined ? { optimize } : {}),
    });
  }

  return { entries, comments, warnings };
}

export function coerceInputValue(def: TesterInputDef, raw: TesterInputValue): TesterInputValue {
  switch (def.type) {
    case 'bool': {
      if (typeof raw === 'boolean') return raw;
      if (typeof raw === 'number') return raw !== 0;
      const lower = String(raw).trim().toLowerCase();
      return lower === 'true' || lower === '1' || lower === 'y' || lower === 'yes';
    }
    case 'int': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) return def.defval;
      let intVal = Math.trunc(n);
      if (def.min !== undefined && Number.isFinite(def.min)) intVal = Math.max(Math.trunc(def.min), intVal);
      if (def.max !== undefined && Number.isFinite(def.max)) intVal = Math.min(Math.trunc(def.max), intVal);
      return intVal;
    }
    case 'float': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) return def.defval;
      let floatVal = n;
      if (def.min !== undefined && Number.isFinite(def.min)) floatVal = Math.max(def.min, floatVal);
      if (def.max !== undefined && Number.isFinite(def.max)) floatVal = Math.min(def.max, floatVal);
      return floatVal;
    }
    case 'enum': {
      const str = String(raw);
      if (def.options && def.options.length > 0) {
        if (def.options.includes(str)) return str;
        if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < def.options.length) {
          return def.options[raw];
        }
        return def.defval;
      }
      return str;
    }
    case 'string':
    case 'symbol':
    case 'timeframe':
    case 'source':
    case 'color':
    default:
      return String(raw);
  }
}

export function applySetToInputs(
  currentInputs: Record<string, TesterInputEntry>,
  parsed: ParsedSetFile,
): ApplySetResult {
  const nextInputs: Record<string, TesterInputEntry> = { ...currentInputs };
  const unknownKeys: string[] = [];
  const warnings = [...parsed.warnings];
  let appliedCount = 0;

  for (const entry of parsed.entries) {
    const existing = nextInputs[entry.key];
    if (!existing) {
      unknownKeys.push(entry.key);
      continue;
    }
    const coerced = coerceInputValue(existing.def, entry.value);
    const canOptimize = existing.def.optimizable && (existing.def.type === 'int' || existing.def.type === 'float');
    nextInputs[entry.key] = {
      ...existing,
      value: coerced,
      ...(entry.start !== undefined ? { start: entry.start } : {}),
      ...(entry.step !== undefined ? { step: entry.step } : {}),
      ...(entry.stop !== undefined ? { stop: entry.stop } : {}),
      optimize: canOptimize ? Boolean(entry.optimize ?? existing.optimize) : false,
    };
    appliedCount += 1;
  }

  if (unknownKeys.length > 0) {
    warnings.push(`Ignored ${unknownKeys.length} parameter(s) not present in script manifest: ${unknownKeys.join(', ')}`);
  }

  return { nextInputs, appliedCount, unknownKeys, warnings };
}

function formatSetNumericValue(value: number): string {
  if (!Number.isFinite(value) || Object.is(value, -0)) return '0';
  const asStr = String(value);
  if (!asStr.includes('e') && !asStr.includes('E')) {
    return asStr;
  }
  const abs = Math.abs(value);
  if (abs > 0 && abs < 1e-6 && abs >= 1e-12) {
    return value.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
  }
  return asStr;
}

export function serializeSetFile(
  inputs: Record<string, TesterInputEntry>,
  meta?: SerializeSetFileMeta,
): string {
  const rawHeader = meta?.headerComment?.trim() || 'RTX5 Orrnn Strategy Tester Parameter Set';
  const headerLine = rawHeader.startsWith(';') || rawHeader.startsWith('#') ? rawHeader : `; ${rawHeader}`;
  const lines: string[] = [headerLine];
  if (meta?.scriptTitle) lines.push(`; Script: ${meta.scriptTitle}`);
  if (meta?.symbol || meta?.timeframe) {
    lines.push(`; Market: ${[meta.symbol, meta.timeframe].filter(Boolean).join(' ')}`);
  }

  const includeOptimizationRanges = meta?.includeOptimizationRanges ?? true;
  const keys = Object.keys(inputs);
  for (const key of keys) {
    const entry = inputs[key];
    if (!entry) continue;
    const isNumeric = entry.def.type === 'int' || entry.def.type === 'float';
    const formattedValue =
      typeof entry.value === 'number' ? formatSetNumericValue(entry.value) : String(entry.value);
    if (
      includeOptimizationRanges &&
      isNumeric &&
      (entry.def.optimizable ||
        entry.start !== undefined ||
        entry.step !== undefined ||
        entry.stop !== undefined ||
        entry.optimize)
    ) {
      const start = entry.start ?? (typeof entry.value === 'number' ? entry.value : Number(entry.value));
      const step = entry.step ?? (entry.def.type === 'int' ? 1 : 0.01);
      const stop = entry.stop ?? (typeof entry.value === 'number' ? entry.value : Number(entry.value));
      const optFlag = entry.optimize ? 'Y' : 'N';
      lines.push(
        `${key}=${formattedValue}||${formatSetNumericValue(start)}||${formatSetNumericValue(step)}||${formatSetNumericValue(stop)}||${optFlag}`,
      );
    } else {
      lines.push(`${key}=${formattedValue}`);
    }
  }

  return lines.join('\n') + '\n';
}

export function serializeManifestInputsToSetFile(
  manifestInputs: readonly ManifestInputLike[],
  values: Readonly<Record<string, number | boolean | string>>,
  meta?: ManifestSetSerializeMeta,
): string {
  const entries: Record<string, TesterInputEntry> = {};
  for (const input of manifestInputs) {
    const def: TesterInputDef = {
      ...input,
      optimizable: Boolean(input.optimizable),
    };
    const rawVal = Object.prototype.hasOwnProperty.call(values, def.id) ? values[def.id] : def.defval;
    const coerced = coerceInputValue(def, rawVal);
    entries[def.id] = {
      ...createDefaultInputEntry(def),
      value: coerced,
    };
  }
  return serializeSetFile(entries, {
    scriptTitle: meta?.title,
    symbol: meta?.symbol,
    timeframe: meta?.timeframe,
    headerComment: meta?.headerComment ?? 'RTX5 Orrnn Script Parameter Set',
    includeOptimizationRanges: false,
  });
}

export function parseSetFileForManifestInputs(
  manifestInputs: readonly ManifestInputLike[],
  rawText: string,
): ParsedManifestSetResult {
  const baseEntries: Record<string, TesterInputEntry> = {};
  for (const input of manifestInputs) {
    const def: TesterInputDef = {
      ...input,
      optimizable: Boolean(input.optimizable),
    };
    baseEntries[def.id] = createDefaultInputEntry(def);
  }
  const parsed = parseSetFile(rawText);
  const applied = applySetToInputs(baseEntries, parsed);
  const values: Record<string, number | boolean | string> = {};
  for (const input of manifestInputs) {
    const entry = applied.nextInputs[input.id];
    values[input.id] = entry ? entry.value : input.defval;
  }
  return {
    values,
    appliedCount: applied.appliedCount,
    unknownKeys: [...applied.unknownKeys],
    warnings: [...applied.warnings],
  };
}

function readFloat16(bits: number): number {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1;
  const exp = (bits >>> 10) & 0x1f;
  const frac = bits & 0x03ff;
  if (exp === 0) {
    return sign * Math.pow(2, -14) * (frac / 1024);
  }
  if (exp === 0x1f) {
    return frac === 0 ? sign * Infinity : NaN;
  }
  return sign * Math.pow(2, exp - 15) * (1 + frac / 1024);
}

function readCborLength(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  addInfo: number,
): { len: number; nextOffset: number } {
  if (addInfo < 24) {
    return { len: addInfo, nextOffset: offset };
  }
  if (addInfo === 24) {
    if (offset + 1 > bytes.byteLength) throw new Error('CBOR truncated uint8 length');
    return { len: bytes[offset], nextOffset: offset + 1 };
  }
  if (addInfo === 25) {
    if (offset + 2 > bytes.byteLength) throw new Error('CBOR truncated uint16 length');
    return { len: view.getUint16(offset, false), nextOffset: offset + 2 };
  }
  if (addInfo === 26) {
    if (offset + 4 > bytes.byteLength) throw new Error('CBOR truncated uint32 length');
    return { len: view.getUint32(offset, false), nextOffset: offset + 4 };
  }
  if (addInfo === 27) {
    if (offset + 8 > bytes.byteLength) throw new Error('CBOR truncated uint64 length');
    const hi = view.getUint32(offset, false);
    const lo = view.getUint32(offset + 4, false);
    const value = hi * 4294967296 + lo;
    if (!Number.isSafeInteger(value)) throw new Error('CBOR integer exceeds safe range');
    return { len: value, nextOffset: offset + 8 };
  }
  throw new Error(`CBOR unsupported additional info ${addInfo}`);
}

/**
 * Decodes deterministic RFC 8949 CBOR values used in `.rx5` Section 0x01 manifests.
 */
export function decodeCborValue(
  bytes: Uint8Array,
  initialOffset = 0,
  depth = 0,
): { value: unknown; nextOffset: number } {
  if (depth > MAX_CBOR_DEPTH) {
    throw new Error('CBOR nesting depth limit exceeded');
  }
  if (initialOffset >= bytes.byteLength) {
    throw new Error('CBOR unexpected end of buffer');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head = bytes[initialOffset];
  const major = head >>> 5;
  const addInfo = head & 0x1f;
  let cursor = initialOffset + 1;

  switch (major) {
    case 0: {
      const { len, nextOffset } = readCborLength(bytes, view, cursor, addInfo);
      return { value: len, nextOffset };
    }
    case 1: {
      const { len, nextOffset } = readCborLength(bytes, view, cursor, addInfo);
      return { value: -1 - len, nextOffset };
    }
    case 2: {
      const { len, nextOffset } = readCborLength(bytes, view, cursor, addInfo);
      if (nextOffset + len > bytes.byteLength) throw new Error('CBOR byte string out of bounds');
      return { value: bytes.slice(nextOffset, nextOffset + len), nextOffset: nextOffset + len };
    }
    case 3: {
      const { len, nextOffset } = readCborLength(bytes, view, cursor, addInfo);
      if (nextOffset + len > bytes.byteLength) throw new Error('CBOR text string out of bounds');
      const text = textDecoder.decode(bytes.subarray(nextOffset, nextOffset + len));
      return { value: text, nextOffset: nextOffset + len };
    }
    case 4: {
      const { len, nextOffset } = readCborLength(bytes, view, cursor, addInfo);
      cursor = nextOffset;
      const items: unknown[] = [];
      for (let i = 0; i < len; i++) {
        const item = decodeCborValue(bytes, cursor, depth + 1);
        items.push(item.value);
        cursor = item.nextOffset;
      }
      return { value: items, nextOffset: cursor };
    }
    case 5: {
      const { len, nextOffset } = readCborLength(bytes, view, cursor, addInfo);
      cursor = nextOffset;
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < len; i++) {
        const k = decodeCborValue(bytes, cursor, depth + 1);
        const v = decodeCborValue(bytes, k.nextOffset, depth + 1);
        obj[String(k.value)] = v.value;
        cursor = v.nextOffset;
      }
      return { value: obj, nextOffset: cursor };
    }
    case 6: {
      const { nextOffset } = readCborLength(bytes, view, cursor, addInfo);
      return decodeCborValue(bytes, nextOffset, depth + 1);
    }
    case 7: {
      if (addInfo === 20) return { value: false, nextOffset: cursor };
      if (addInfo === 21) return { value: true, nextOffset: cursor };
      if (addInfo === 22) return { value: null, nextOffset: cursor };
      if (addInfo === 23) return { value: undefined, nextOffset: cursor };
      if (addInfo === 25) {
        if (cursor + 2 > bytes.byteLength) throw new Error('CBOR float16 truncated');
        return { value: readFloat16(view.getUint16(cursor, false)), nextOffset: cursor + 2 };
      }
      if (addInfo === 26) {
        if (cursor + 4 > bytes.byteLength) throw new Error('CBOR float32 truncated');
        return { value: view.getFloat32(cursor, false), nextOffset: cursor + 4 };
      }
      if (addInfo === 27) {
        if (cursor + 8 > bytes.byteLength) throw new Error('CBOR float64 truncated');
        return { value: view.getFloat64(cursor, false), nextOffset: cursor + 8 };
      }
      throw new Error(`CBOR unsupported simple/float value ${addInfo}`);
    }
    default:
      throw new Error(`CBOR unsupported major type ${major}`);
  }
}

const VALID_INPUT_TYPES = new Set<TesterInputFieldType>([
  'int',
  'float',
  'bool',
  'string',
  'enum',
  'symbol',
  'timeframe',
  'source',
  'color',
]);

function normalizeManifestInput(raw: unknown): TesterInputDef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  if (!id) return null;
  const rawType = typeof r.type === 'string' ? r.type.trim().toLowerCase() : 'string';
  const type: TesterInputFieldType = VALID_INPUT_TYPES.has(rawType as TesterInputFieldType)
    ? (rawType as TesterInputFieldType)
    : 'string';
  const defval = (r.defval !== undefined && r.defval !== null ? r.defval : '') as TesterInputValue;
  const min = typeof r.min === 'number' && Number.isFinite(r.min) ? r.min : undefined;
  const max = typeof r.max === 'number' && Number.isFinite(r.max) ? r.max : undefined;
  const step = typeof r.step === 'number' && Number.isFinite(r.step) ? r.step : undefined;
  const options = Array.isArray(r.options) ? r.options.map((opt) => String(opt)) : undefined;
  const group = typeof r.group === 'string' && r.group.trim() ? r.group.trim() : undefined;
  const tooltip = typeof r.tooltip === 'string' && r.tooltip.trim() ? r.tooltip.trim() : undefined;
  const unit = typeof r.unit === 'string' && r.unit.trim() ? r.unit.trim() : undefined;

  return {
    id,
    ...(typeof r.title === 'string' && r.title.trim() ? { title: r.title.trim() } : {}),
    type,
    defval,
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(options && options.length > 0 ? { options } : {}),
    optimizable: Boolean(r.optimizable),
    ...(group !== undefined ? { group } : {}),
    ...(tooltip !== undefined ? { tooltip } : {}),
    ...(unit !== undefined ? { unit } : {}),
  };
}

/**
 * Parses `.rx5` binary header + Section 0x01 CBOR Manifest into `TesterScriptManifest`.
 * Matches `broker-backend-v2-tcp-new/pkg/rx5` wire layout.
 */
export function parseRx5Manifest(bytes: Uint8Array): TesterScriptManifest {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < RX5_HEADER_SIZE) {
    throw new Error('rx5: truncated package buffer');
  }
  if (bytes.byteLength > RX5_MAX_PACKAGE_BYTES) {
    throw new Error('rx5: package exceeds 4 MiB limit');
  }
  if (
    bytes[0] !== RX5_MAGIC_0 ||
    bytes[1] !== RX5_MAGIC_1 ||
    bytes[2] !== RX5_MAGIC_2 ||
    bytes[3] !== RX5_MAGIC_3
  ) {
    throw new Error('rx5: invalid magic bytes (expected RX5\\0)');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = view.getUint32(8, true);
  const headerSize = view.getUint32(12, true);
  const sectionCount = view.getUint32(16, true);
  const totalBytes = view.getUint32(20, true);

  if (headerSize < RX5_HEADER_SIZE || headerSize > bytes.byteLength) {
    throw new Error('rx5: invalid header size');
  }
  if (sectionCount === 0 || sectionCount > RX5_MAX_SECTIONS) {
    throw new Error('rx5: invalid section count');
  }
  if (totalBytes > bytes.byteLength || totalBytes > RX5_MAX_PACKAGE_BYTES) {
    throw new Error('rx5: invalid total_bytes');
  }

  const dirEnd = headerSize + sectionCount * RX5_DIR_ENTRY_SIZE;
  if (dirEnd > bytes.byteLength) {
    throw new Error('rx5: section directory truncated');
  }

  let manifestSlice: Uint8Array | null = null;
  for (let i = 0; i < sectionCount; i++) {
    const entryOffset = headerSize + i * RX5_DIR_ENTRY_SIZE;
    const secType = view.getUint16(entryOffset, true);
    const secOffset = view.getUint32(entryOffset + 4, true);
    const secLen = view.getUint32(entryOffset + 8, true);

    if (secOffset + secLen > bytes.byteLength || secOffset < dirEnd) {
      throw new Error('rx5: section offset/length out of bounds');
    }
    if (secType === RX5_SECTION_MANIFEST) {
      manifestSlice = bytes.subarray(secOffset, secOffset + secLen);
      break;
    }
  }

  if (!manifestSlice || manifestSlice.byteLength === 0) {
    throw new Error('rx5: missing Section 0x01 Manifest');
  }

  const decoded = decodeCborValue(manifestSlice, 0);
  if (!decoded.value || typeof decoded.value !== 'object' || Array.isArray(decoded.value)) {
    throw new Error('rx5: manifest CBOR root must be a map');
  }

  const m = decoded.value as Record<string, unknown>;
  const rawInputs = Array.isArray(m.inputs) ? m.inputs : [];
  const inputs: TesterInputDef[] = [];
  for (const item of rawInputs) {
    const norm = normalizeManifestInput(item);
    if (norm) inputs.push(norm);
  }

  const rawMode = typeof m.mode === 'string' ? m.mode.trim().toLowerCase() : 'strategy';
  const mode: TesterScriptManifest['mode'] =
    rawMode === 'indicator' || rawMode === 'algo' ? rawMode : 'strategy';

  const perms = (m.permissions && typeof m.permissions === 'object' ? m.permissions : {}) as Record<string, unknown>;

  return {
    id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : 'unnamed-script',
    title: typeof m.title === 'string' && m.title.trim() ? m.title.trim() : 'Untitled Script',
    version: typeof m.version === 'string' && m.version.trim() ? m.version.trim() : '1.0.0',
    ...(typeof m.author_id === 'string' && m.author_id.trim() ? { authorId: m.author_id.trim() } : {}),
    engineKind: m.engine_kind === 'js-ir' ? 'js-ir' : 'orrnn-vm-v1',
    mode,
    overlay: Boolean(m.overlay),
    gpuCompatible: Boolean((flags & RX5_FLAG_GPU_COMPATIBLE) !== 0 || perms.gpu_compute),
    inputs,
    requiredSymbols: Array.isArray(m.required_symbols) ? m.required_symbols.map((s) => String(s)) : [],
    requiredTimeframes: Array.isArray(m.required_tfs) ? m.required_tfs.map((s) => String(s)) : [],
    ...(typeof m.max_bars_back === 'number' ? { maxBarsBack: m.max_bars_back } : {}),
  };
}
