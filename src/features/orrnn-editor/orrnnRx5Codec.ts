/* Copyright (c) 2026 Orrnn */

import {
  PermissionDeniedError,
  SignatureVerificationError,
  type Rx5Manifest,
  type Rx5VisualSchema,
} from './orrnnTypes';

export const RX5_MAGIC = 'RX5\0';
export const RX5_FORMAT_VER_1 = 1;
export const RX5_MIN_VM_ABI_1 = 1;
export const RX5_HEADER_SIZE = 64;
export const RX5_DIR_ENTRY_SIZE = 16;
export const RX5_MIN_TRAILER_SIZE = 32 + 8 + 32 + 64 + 4; // 140
export const RX5_MAX_PACKAGE_BYTES = 4 * 1024 * 1024;
export const RX5_MAX_SECTION_COUNT = 64;
export const RX5_SECTION_ALIGN = 8;
export const RX5_SIGNING_DOMAIN = 'RX5-PKG-V1|';

export const RX5_FLAG_PROTECTED = 1 << 0;
export const RX5_FLAG_GPU_COMPATIBLE = 1 << 1;
export const RX5_FLAG_HAS_SOURCE_MAP = 1 << 2;
export const RX5_FLAG_HAS_LICENSE_LOCK = 1 << 3;
export const RX5_FLAG_HAS_MARKETPLACE_CERT = 1 << 4;
export const RX5_FLAG_SERVER_ONLY = 1 << 5;
export const RX5_KNOWN_HEADER_FLAGS_MASK =
  RX5_FLAG_PROTECTED |
  RX5_FLAG_GPU_COMPATIBLE |
  RX5_FLAG_HAS_SOURCE_MAP |
  RX5_FLAG_HAS_LICENSE_LOCK |
  RX5_FLAG_HAS_MARKETPLACE_CERT |
  RX5_FLAG_SERVER_ONLY;

export const MAX_CBOR_DEPTH = 32;
export const MAX_CBOR_CONTAINER_LEN = 200_000;

export const RX5_SECTION_MANIFEST = 0x01;
export const RX5_SECTION_CONST_POOL = 0x02;
export const RX5_SECTION_COMPILED_PAYLOAD = 0x03;
export const RX5_SECTION_VISUAL_SCHEMA = 0x04;
export const RX5_SECTION_SOURCE_MAP = 0x05;
export const RX5_SECTION_LICENSE_LOCK = 0x06;
export const RX5_SECTION_GPU_KERNEL = 0x07;

export interface Rx5SectionEntry {
  type: number;
  flags: number;
  offset: number;
  len: number;
  crc32: number;
}

export interface DecodedRx5Package {
  header: {
    formatVer: number;
    minVmAbi: number;
    flags: number;
    sectionCount: number;
    totalBytes: number;
    compiledUtc: number;
    srcSha256: Uint8Array;
  };
  directory: Rx5SectionEntry[];
  manifest: Rx5Manifest;
  constPool: Uint8Array;
  compiledPayload: Uint8Array;
  visualSchema: Rx5VisualSchema;
  sourceMap?: Uint8Array;
  contentSha256: Uint8Array;
  keyId: Uint8Array;
  authorPubKey: Uint8Array;
  authorSig: Uint8Array;
}

export interface EncodeRx5Input {
  manifest: Rx5Manifest;
  constPool: Uint8Array;
  compiledPayload: Uint8Array;
  visualSchema: Rx5VisualSchema;
  sourceMap?: Uint8Array;
  srcSha256: Uint8Array;
  compiledUtc?: number;
  flags?: number;
  authorPubKey?: Uint8Array;
  authorPrivKey?: Uint8Array;
  authorSig?: Uint8Array;
  signFn?: (msg: Uint8Array) => Uint8Array;
}

export interface DecodeVerifyRx5Options {
  rejectServerOnly?: boolean;
  verifyKey?: Uint8Array;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

// Castagnoli CRC32C lookup table (polynomial 0x82F63B78 reflected).
const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) !== 0 ? (0x82f63b78 ^ (crc >>> 1)) : (crc >>> 1);
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

export function castagnoliCrc32c(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32C_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA_W = new Uint32Array(64);
const SHA_PAD_SCRATCH = new Uint8Array(8192);
const HEX_TABLE: string[] = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

function writeUint32BE(dst: Uint8Array, off: number, val: number): void {
  dst[off] = (val >>> 24) & 0xff;
  dst[off + 1] = (val >>> 16) & 0xff;
  dst[off + 2] = (val >>> 8) & 0xff;
  dst[off + 3] = val & 0xff;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += HEX_TABLE[bytes[i]];
  }
  return hex;
}

export function sha256Bytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const paddedLen = ((input.length + 9 + 63) >> 6) << 6;
  const padded = paddedLen <= SHA_PAD_SCRATCH.length ? SHA_PAD_SCRATCH : new Uint8Array(paddedLen);
  padded.set(input, 0);
  if (paddedLen > input.length + 8) {
    padded.fill(0, input.length + 1, paddedLen - 8);
  }
  padded[input.length] = 0x80;
  writeUint32BE(padded, paddedLen - 8, Math.floor(bitLen / 0x100000000));
  writeUint32BE(padded, paddedLen - 4, bitLen >>> 0);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = SHA_W;

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = ((padded[p] << 24) | (padded[p + 1] << 16) | (padded[p + 2] << 8) | padded[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  writeUint32BE(out, 0, h0);
  writeUint32BE(out, 4, h1);
  writeUint32BE(out, 8, h2);
  writeUint32BE(out, 12, h3);
  writeUint32BE(out, 16, h4);
  writeUint32BE(out, 20, h5);
  writeUint32BE(out, 24, h6);
  writeUint32BE(out, 28, h7);
  return out;
}

export function sha256Hex(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  return bytesToHex(sha256Bytes(bytes));
}

const ZERO_KEY32_ID8 = new Uint8Array([0x66, 0x68, 0x7a, 0xad, 0xf8, 0x62, 0xbd, 0x77]);

const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65,
  0x70, 0x03, 0x21, 0x00,
]);

interface NodeCryptoKeyObj {
  export(options: { format: 'der'; type: 'spki' | 'pkcs8' }): Uint8Array;
}

interface NodeCryptoSyncMod {
  createPrivateKey(input: { key: Uint8Array; format: 'der'; type: 'pkcs8' }): NodeCryptoKeyObj;
  createPublicKey(
    input: NodeCryptoKeyObj | { key: Uint8Array; format: 'der'; type: 'spki' },
  ): NodeCryptoKeyObj;
  sign(algorithm: null, data: Uint8Array, key: NodeCryptoKeyObj): Uint8Array;
  verify(algorithm: null, data: Uint8Array, key: NodeCryptoKeyObj, signature: Uint8Array): boolean;
}

function getNodeCryptoSync(): NodeCryptoSyncMod | null {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  if (typeof proc?.getBuiltinModule === 'function') {
    const mod = proc.getBuiltinModule('node:crypto');
    if (mod) return mod as NodeCryptoSyncMod;
  }
  return null;
}

function toOwnedBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

function buildEd25519Pkcs8Der(privKey: Uint8Array): Uint8Array<ArrayBuffer> {
  if (privKey.byteLength !== 32 && privKey.byteLength !== 64) {
    throw new SignatureVerificationError(
      `Ed25519 private key must be 32-byte seed or 64-byte key, got ${privKey.byteLength}`,
    );
  }
  const out = new Uint8Array(new ArrayBuffer(ED25519_PKCS8_PREFIX.byteLength + 32));
  out.set(ED25519_PKCS8_PREFIX, 0);
  out.set(privKey.subarray(0, 32), ED25519_PKCS8_PREFIX.byteLength);
  return out;
}

function buildEd25519SpkiDer(pubKey: Uint8Array): Uint8Array<ArrayBuffer> {
  if (pubKey.byteLength !== 32) {
    throw new SignatureVerificationError(`Ed25519 public key must be 32 bytes, got ${pubKey.byteLength}`);
  }
  const out = new Uint8Array(new ArrayBuffer(ED25519_SPKI_PREFIX.byteLength + 32));
  out.set(ED25519_SPKI_PREFIX, 0);
  out.set(pubKey, ED25519_SPKI_PREFIX.byteLength);
  return out;
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function deriveEd25519PublicKeySync(privKey: Uint8Array): Uint8Array {
  const nc = getNodeCryptoSync();
  if (!nc) {
    throw new SignatureVerificationError('node:crypto unavailable for synchronous Ed25519 key derivation');
  }
  const pkcs8 = buildEd25519Pkcs8Der(privKey);
  const privObj = nc.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  const pubObj = nc.createPublicKey(privObj);
  const spki = new Uint8Array(pubObj.export({ format: 'der', type: 'spki' }));
  return spki.slice(spki.byteLength - 32);
}

export function ed25519SignSync(privKey: Uint8Array, message: Uint8Array): Uint8Array {
  const nc = getNodeCryptoSync();
  if (!nc) {
    throw new SignatureVerificationError('node:crypto unavailable for synchronous Ed25519 signing');
  }
  const pkcs8 = buildEd25519Pkcs8Der(privKey);
  const privObj = nc.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
  return new Uint8Array(nc.sign(null, message, privObj));
}

export function ed25519VerifySync(pubKey32: Uint8Array, message: Uint8Array, sig64: Uint8Array): boolean {
  if (pubKey32.byteLength !== 32 || sig64.byteLength !== 64) return false;
  const nc = getNodeCryptoSync();
  if (!nc) return false;
  try {
    const spki = buildEd25519SpkiDer(pubKey32);
    const pubObj = nc.createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return nc.verify(null, message, pubObj, sig64);
  } catch {
    return false;
  }
}

export async function ed25519VerifyAsync(
  pubKey32: Uint8Array,
  message: Uint8Array,
  sig64: Uint8Array,
): Promise<boolean> {
  if (pubKey32.byteLength !== 32 || sig64.byteLength !== 64) return false;
  const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (subtle) {
    try {
      const key = await subtle.importKey(
        'raw',
        toOwnedBufferBytes(pubKey32),
        { name: 'Ed25519' },
        false,
        ['verify'],
      );
      return await subtle.verify(
        { name: 'Ed25519' },
        key,
        toOwnedBufferBytes(sig64),
        toOwnedBufferBytes(message),
      );
    } catch {
      // Fallback to node:crypto when SubtleCrypto lacks Ed25519.
    }
  }
  const nc = getNodeCryptoSync();
  if (nc) {
    return ed25519VerifySync(pubKey32, message, sig64);
  }
  throw new SignatureVerificationError('No WebCrypto or node:crypto Ed25519 verifier available');
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return constantTimeEqual(a, b);
}

function compareBytesLex(a: Uint8Array, b: Uint8Array): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

// Shortest lossless IEEE-754 float16 conversion matching RFC 8949 §4.2 & Go pkg/rx5.
const F32_BUF = new ArrayBuffer(8);
const F32_VIEW = new DataView(F32_BUF);
const F32_BYTES = new Uint8Array(F32_BUF);

function float32BitsToFloat16(f32Bits: number): number {
  const sign = (f32Bits >>> 16) & 0x8000;
  const exp = (f32Bits >>> 23) & 0xff;
  const mant = f32Bits & 0x7fffff;

  if (exp === 0xff) {
    return mant === 0 ? (sign | 0x7c00) : 0x7e00;
  }
  if (exp === 0) {
    return mant === 0 ? sign : -1;
  }
  const uexp = exp - 127;
  if (uexp > 15) return -1;
  if (uexp >= -14) {
    if ((mant & 0x1fff) !== 0) return -1;
    return sign | ((uexp + 15) << 10) | (mant >>> 13);
  }
  if (uexp >= -24) {
    const fullMant = 0x800000 | mant;
    const shift = -1 - uexp;
    const mask = (1 << shift) - 1;
    if ((fullMant & mask) !== 0) return -1;
    return sign | (fullMant >>> shift);
  }
  return -1;
}

function encodeCanonicalFloat(value: number, dst: number[]): void {
  if (Number.isNaN(value)) {
    dst.push(0xf9, 0x7e, 0x00);
    return;
  }
  const f32 = Math.fround(value);
  if (Object.is(f32, value)) {
    F32_VIEW.setFloat32(0, f32, false);
    const f32Bits = F32_VIEW.getUint32(0, false);
    const f16 = float32BitsToFloat16(f32Bits);
    if (f16 >= 0) {
      dst.push(0xf9, (f16 >>> 8) & 0xff, f16 & 0xff);
      return;
    }
    dst.push(0xfa, F32_BYTES[0], F32_BYTES[1], F32_BYTES[2], F32_BYTES[3]);
    return;
  }
  F32_VIEW.setFloat64(0, value, false);
  dst.push(
    0xfb,
    F32_BYTES[0], F32_BYTES[1], F32_BYTES[2], F32_BYTES[3],
    F32_BYTES[4], F32_BYTES[5], F32_BYTES[6], F32_BYTES[7],
  );
}

// RFC 8949 §4.2 deterministic CBOR encoder.
function encodeCborUint(major: number, value: number, dst: number[]): void {
  const prefix = major << 5;
  if (value <= 23) {
    dst.push(prefix | value);
  } else if (value <= 0xff) {
    dst.push(prefix | 24, value);
  } else if (value <= 0xffff) {
    dst.push(prefix | 25, (value >>> 8) & 0xff, value & 0xff);
  } else if (value <= 0xffffffff) {
    dst.push(
      prefix | 26,
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    );
  } else {
    const hi = Math.floor(value / 0x100000000);
    const lo = value >>> 0;
    dst.push(
      prefix | 27,
      (hi >>> 24) & 0xff,
      (hi >>> 16) & 0xff,
      (hi >>> 8) & 0xff,
      hi & 0xff,
      (lo >>> 24) & 0xff,
      (lo >>> 16) & 0xff,
      (lo >>> 8) & 0xff,
      lo & 0xff,
    );
  }
}

function encodeCborValue(value: unknown, dst: number[], depth = 0): void {
  if (depth > 32) throw new SignatureVerificationError('CBOR nesting depth exceeded');
  if (value === null || value === undefined) {
    dst.push(0xf6);
    return;
  }
  if (typeof value === 'boolean') {
    dst.push(value ? 0xf5 : 0xf4);
    return;
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && Number.isSafeInteger(value) && !Object.is(value, -0)) {
      if (value >= 0) {
        encodeCborUint(0, value, dst);
      } else {
        encodeCborUint(1, -1 - value, dst);
      }
      return;
    }
    encodeCanonicalFloat(value, dst);
    return;
  }
  if (typeof value === 'string') {
    const utf8 = textEncoder.encode(value);
    encodeCborUint(3, utf8.length, dst);
    for (let i = 0; i < utf8.length; i++) dst.push(utf8[i]);
    return;
  }
  if (value instanceof Uint8Array) {
    encodeCborUint(2, value.length, dst);
    for (let i = 0; i < value.length; i++) dst.push(value[i]);
    return;
  }
  if (Array.isArray(value)) {
    encodeCborUint(4, value.length, dst);
    for (let i = 0; i < value.length; i++) {
      encodeCborValue(value[i], dst, depth + 1);
    }
    return;
  }
  if (value instanceof Map) {
    const encodedPairs: Array<{ keyBytes: Uint8Array; valBytes: number[] }> = [];
    for (const [k, v] of value.entries()) {
      if (v === undefined) continue;
      if (typeof k !== 'string') {
        throw new SignatureVerificationError('CBOR map keys must be strings');
      }
      const kb: number[] = [];
      encodeCborValue(k, kb, depth + 1);
      const vb: number[] = [];
      encodeCborValue(v, vb, depth + 1);
      encodedPairs.push({ keyBytes: new Uint8Array(kb), valBytes: vb });
    }
    encodedPairs.sort((a, b) => compareBytesLex(a.keyBytes, b.keyBytes));
    encodeCborUint(5, encodedPairs.length, dst);
    for (const pair of encodedPairs) {
      for (let i = 0; i < pair.keyBytes.length; i++) dst.push(pair.keyBytes[i]);
      for (let i = 0; i < pair.valBytes.length; i++) dst.push(pair.valBytes[i]);
    }
    return;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    const encodedPairs = entries.map(([k, v]) => {
      const kb: number[] = [];
      encodeCborValue(k, kb, depth + 1);
      const vb: number[] = [];
      encodeCborValue(v, vb, depth + 1);
      return { keyBytes: new Uint8Array(kb), valBytes: vb };
    });
    encodedPairs.sort((a, b) => compareBytesLex(a.keyBytes, b.keyBytes));
    encodeCborUint(5, encodedPairs.length, dst);
    for (const pair of encodedPairs) {
      for (let i = 0; i < pair.keyBytes.length; i++) dst.push(pair.keyBytes[i]);
      for (let i = 0; i < pair.valBytes.length; i++) dst.push(pair.valBytes[i]);
    }
    return;
  }
  throw new SignatureVerificationError(`Unsupported CBOR type: ${typeof value}`);
}

export function encodeCanonicalCbor(value: unknown): Uint8Array {
  const dst: number[] = [];
  encodeCborValue(value, dst);
  return new Uint8Array(dst);
}

interface CborCursor {
  bytes: Uint8Array;
  view: DataView;
  pos: number;
}

function compareCursorRanges(
  bytes: Uint8Array,
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): number {
  const aLen = aEnd - aStart;
  const bLen = bEnd - bStart;
  const minLen = Math.min(aLen, bLen);
  for (let i = 0; i < minLen; i++) {
    const diff = bytes[aStart + i] - bytes[bStart + i];
    if (diff !== 0) return diff;
  }
  return aLen - bLen;
}

function readCborArg(cursor: CborCursor, addl: number): number {
  if (addl <= 23) return addl;
  if (addl === 24) {
    if (cursor.pos + 1 > cursor.bytes.length) throw new SignatureVerificationError('Truncated CBOR uint8');
    const v = cursor.bytes[cursor.pos++];
    if (v < 24) {
      throw new SignatureVerificationError(`Non-canonical CBOR uint8 argument: ${v}`);
    }
    return v;
  }
  if (addl === 25) {
    if (cursor.pos + 2 > cursor.bytes.length) throw new SignatureVerificationError('Truncated CBOR uint16');
    const v = cursor.view.getUint16(cursor.pos, false);
    cursor.pos += 2;
    if (v <= 0xff) {
      throw new SignatureVerificationError(`Non-canonical CBOR uint16 argument: ${v}`);
    }
    return v;
  }
  if (addl === 26) {
    if (cursor.pos + 4 > cursor.bytes.length) throw new SignatureVerificationError('Truncated CBOR uint32');
    const v = cursor.view.getUint32(cursor.pos, false);
    cursor.pos += 4;
    if (v <= 0xffff) {
      throw new SignatureVerificationError(`Non-canonical CBOR uint32 argument: ${v}`);
    }
    return v;
  }
  if (addl === 27) {
    if (cursor.pos + 8 > cursor.bytes.length) throw new SignatureVerificationError('Truncated CBOR uint64');
    const hi = cursor.view.getUint32(cursor.pos, false);
    const lo = cursor.view.getUint32(cursor.pos + 4, false);
    cursor.pos += 8;
    if (hi === 0) {
      throw new SignatureVerificationError(`Non-canonical CBOR uint64 argument: ${lo}`);
    }
    return hi * 0x100000000 + lo;
  }
  throw new SignatureVerificationError('Invalid or indefinite CBOR encoding');
}

function decodeFloat16(bits: number): number {
  const sign = (bits & 0x8000) !== 0 ? -1 : 1;
  const exp = (bits >>> 10) & 0x1f;
  const mant = bits & 0x03ff;
  if (exp === 0) return sign * Math.pow(2, -14) * (mant / 1024);
  if (exp === 0x1f) return mant === 0 ? sign * Infinity : NaN;
  return sign * Math.pow(2, exp - 15) * (1 + mant / 1024);
}

function decodeCborItem(cursor: CborCursor, depth = 0): unknown {
  if (depth > MAX_CBOR_DEPTH) throw new SignatureVerificationError('CBOR nesting depth exceeded');
  if (cursor.pos >= cursor.bytes.length) throw new SignatureVerificationError('Unexpected end of CBOR');
  const initial = cursor.bytes[cursor.pos++];
  const major = initial >>> 5;
  const addl = initial & 0x1f;
  const remaining = cursor.bytes.length - cursor.pos;

  switch (major) {
    case 0:
      return readCborArg(cursor, addl);
    case 1:
      return -1 - readCborArg(cursor, addl);
    case 2: {
      const len = readCborArg(cursor, addl);
      if (len > RX5_MAX_PACKAGE_BYTES || len > cursor.bytes.length - cursor.pos) {
        throw new SignatureVerificationError('Truncated or oversized CBOR bytes');
      }
      const slice = cursor.bytes.slice(cursor.pos, cursor.pos + len);
      cursor.pos += len;
      return slice;
    }
    case 3: {
      const len = readCborArg(cursor, addl);
      if (len > RX5_MAX_PACKAGE_BYTES || len > cursor.bytes.length - cursor.pos) {
        throw new SignatureVerificationError('Truncated or oversized CBOR text');
      }
      const start = cursor.pos;
      cursor.pos = start + len;
      if (len === 0) return '';
      if (len <= 48) {
        const b = cursor.bytes;
        let ascii = true;
        for (let i = 0; i < len; i++) {
          if (b[start + i] >= 0x80) {
            ascii = false;
            break;
          }
        }
        if (ascii) {
          let s = '';
          for (let i = 0; i < len; i++) s += String.fromCharCode(b[start + i]);
          return s;
        }
      }
      return textDecoder.decode(cursor.bytes.subarray(start, start + len));
    }
    case 4: {
      const len = readCborArg(cursor, addl);
      if (len > MAX_CBOR_CONTAINER_LEN || len > remaining) {
        throw new SignatureVerificationError(`CBOR array length ${len} exceeds security cap`);
      }
      const arr: unknown[] = new Array(len);
      const b = cursor.bytes;
      const bLen = b.length;
      for (let i = 0; i < len; i++) {
        const p = cursor.pos;
        if (p < bLen) {
          const b0 = b[p];
          if (b0 < 24) {
            cursor.pos = p + 1;
            arr[i] = b0;
            continue;
          }
          if (b0 === 24 && p + 1 < bLen) {
            const v = b[p + 1];
            if (v < 24) {
              throw new SignatureVerificationError(`Non-canonical CBOR uint8 argument: ${v}`);
            }
            cursor.pos = p + 2;
            arr[i] = v;
            continue;
          }
        }
        arr[i] = decodeCborItem(cursor, depth + 1);
      }
      return arr;
    }
    case 5: {
      const len = readCborArg(cursor, addl);
      if (len > MAX_CBOR_CONTAINER_LEN || len > Math.floor(remaining / 2)) {
        throw new SignatureVerificationError(`CBOR map length ${len} exceeds security cap`);
      }
      const obj: Record<string, unknown> = {};
      let prevKeyStart = -1;
      let prevKeyEnd = -1;
      for (let i = 0; i < len; i++) {
        const keyStart = cursor.pos;
        const key = decodeCborItem(cursor, depth + 1);
        const keyEnd = cursor.pos;
        if (typeof key !== 'string') throw new SignatureVerificationError('CBOR map key must be string');
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          throw new SignatureVerificationError(`Forbidden CBOR object key '${key}'`);
        }
        if (i > 0) {
          const cmp = compareCursorRanges(cursor.bytes, prevKeyStart, prevKeyEnd, keyStart, keyEnd);
          if (cmp >= 0) {
            throw new SignatureVerificationError(
              cmp === 0
                ? `Duplicate CBOR map key '${key}'`
                : 'CBOR map keys are not strictly sorted by canonical CBOR byte order',
            );
          }
        }
        prevKeyStart = keyStart;
        prevKeyEnd = keyEnd;
        const val = decodeCborItem(cursor, depth + 1);
        Object.defineProperty(obj, key, {
          value: val,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      return obj;
    }
    case 7: {
      if (addl === 20) return false;
      if (addl === 21) return true;
      if (addl === 22) return null;
      if (addl === 25) {
        if (cursor.pos + 2 > cursor.bytes.length) throw new SignatureVerificationError('Truncated CBOR float16');
        const bits = cursor.view.getUint16(cursor.pos, false);
        cursor.pos += 2;
        const f16 = decodeFloat16(bits);
        if (Number.isNaN(f16) && bits !== 0x7e00) {
          throw new SignatureVerificationError(`Non-canonical CBOR float16 NaN: 0x${bits.toString(16)}`);
        }
        return f16;
      }
      if (addl === 26) {
        if (cursor.pos + 4 > cursor.bytes.length) throw new SignatureVerificationError('Truncated CBOR float32');
        const f32Bits = cursor.view.getUint32(cursor.pos, false);
        const val = cursor.view.getFloat32(cursor.pos, false);
        cursor.pos += 4;
        if (Number.isNaN(val)) {
          throw new SignatureVerificationError('Non-canonical CBOR float32 NaN');
        }
        if (float32BitsToFloat16(f32Bits) >= 0) {
          throw new SignatureVerificationError('Non-canonical CBOR float32 representable as float16');
        }
        return val;
      }
      if (addl === 27) {
        if (cursor.pos + 8 > cursor.bytes.length) throw new SignatureVerificationError('Truncated CBOR float64');
        const val = cursor.view.getFloat64(cursor.pos, false);
        cursor.pos += 8;
        if (Number.isNaN(val)) {
          throw new SignatureVerificationError('Non-canonical CBOR float64 NaN');
        }
        if (Object.is(Math.fround(val), val)) {
          throw new SignatureVerificationError('Non-canonical CBOR float64 representable as narrower float');
        }
        return val;
      }
      throw new SignatureVerificationError(`Unsupported CBOR simple/float value: ${addl}`);
    }
    default:
      throw new SignatureVerificationError(`Unsupported CBOR major type: ${major}`);
  }
}

export function decodeCanonicalCbor<T = unknown>(bytes: Uint8Array): T {
  const cursor: CborCursor = {
    bytes,
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    pos: 0,
  };
  const value = decodeCborItem(cursor);
  if (cursor.pos !== bytes.length) {
    throw new SignatureVerificationError('Trailing bytes after CBOR root item');
  }
  return value as T;
}

export function validateManifest(manifest: Rx5Manifest, headerFlags = 0): void {
  if (!manifest || !manifest.id || !manifest.title || !manifest.version) {
    throw new SignatureVerificationError('Invalid manifest metadata');
  }
  if (manifest.overlay && manifest.separate_pane) {
    throw new SignatureVerificationError('Manifest cannot set both overlay and separate_pane');
  }
  if (manifest.gas_limit_per_bar <= 0 || manifest.max_heap_bytes <= 0) {
    throw new SignatureVerificationError('Manifest gas_limit_per_bar and max_heap_bytes must be positive');
  }
  if (manifest.mode === 'indicator') {
    const p = manifest.permissions;
    if (p.place_orders || p.modify_orders || p.simulated_orders || p.read_account) {
      throw new PermissionDeniedError('indicator mode cannot claim trading or account permissions');
    }
  } else if (manifest.mode === 'strategy') {
    const p = manifest.permissions;
    if (p.place_orders || p.modify_orders) {
      throw new PermissionDeniedError('strategy mode cannot claim live order permissions');
    }
  }
  const wantGpu = (headerFlags & RX5_FLAG_GPU_COMPATIBLE) !== 0;
  if (manifest.permissions.gpu_compute !== wantGpu) {
    throw new PermissionDeniedError('Manifest gpu_compute flag mismatch');
  }
  if (Array.isArray(manifest.inputs)) {
    const seen = new Set<string>();
    for (const inp of manifest.inputs) {
      if (!inp || typeof inp.id !== 'string' || inp.id.length === 0) {
        throw new SignatureVerificationError('Manifest input missing valid id');
      }
      if (seen.has(inp.id)) {
        throw new SignatureVerificationError(`Duplicate manifest input id '${inp.id}'`);
      }
      seen.add(inp.id);
    }
  }
}

function align8(n: number): number {
  return (n + (RX5_SECTION_ALIGN - 1)) & ~(RX5_SECTION_ALIGN - 1);
}

export function encodeRx5Package(input: EncodeRx5Input): Uint8Array {
  const flags = ((input.flags ?? 0) | (input.sourceMap && input.sourceMap.length > 0 ? RX5_FLAG_HAS_SOURCE_MAP : 0)) >>> 0;
  if ((flags & ~RX5_KNOWN_HEADER_FLAGS_MASK) !== 0) {
    throw new SignatureVerificationError(`Unknown RX5 header flags 0x${flags.toString(16)}`);
  }
  if ((flags & RX5_FLAG_SERVER_ONLY) !== 0 && (flags & RX5_FLAG_PROTECTED) === 0) {
    throw new SignatureVerificationError('FlagServerOnly requires FlagProtected');
  }
  if ((flags & RX5_FLAG_PROTECTED) !== 0 && input.sourceMap && input.sourceMap.length > 0) {
    throw new SignatureVerificationError('SourceMap is forbidden when FLAG_PROTECTED is set');
  }
  validateManifest(input.manifest, flags);
  if (input.compiledPayload.length === 0) {
    throw new SignatureVerificationError('CompiledPayload must be non-empty');
  }
  if (input.srcSha256.length !== 32) {
    throw new SignatureVerificationError('srcSha256 must be 32 bytes');
  }

  const manifestBytes = encodeCanonicalCbor(input.manifest);
  const visualBytes = encodeCanonicalCbor(input.visualSchema);

  const sections: Array<{ type: number; flags: number; data: Uint8Array }> = [
    { type: RX5_SECTION_MANIFEST, flags: 0, data: manifestBytes },
  ];
  if (input.constPool.length > 0) {
    sections.push({ type: RX5_SECTION_CONST_POOL, flags: 0, data: input.constPool });
  }
  sections.push({ type: RX5_SECTION_COMPILED_PAYLOAD, flags: 0, data: input.compiledPayload });
  sections.push({ type: RX5_SECTION_VISUAL_SCHEMA, flags: 0, data: visualBytes });
  if (input.sourceMap && input.sourceMap.length > 0) {
    sections.push({ type: RX5_SECTION_SOURCE_MAP, flags: 0, data: input.sourceMap });
  }

  const dirEnd = RX5_HEADER_SIZE + sections.length * RX5_DIR_ENTRY_SIZE;
  let cursor = dirEnd;
  const dir: Rx5SectionEntry[] = [];
  for (const sec of sections) {
    const offset = align8(cursor);
    dir.push({
      type: sec.type,
      flags: sec.flags,
      offset,
      len: sec.data.length,
      crc32: castagnoliCrc32c(sec.data),
    });
    cursor = offset + sec.data.length;
  }

  const trailerStart = align8(cursor);
  const totalBytes = trailerStart + RX5_MIN_TRAILER_SIZE;
  if (totalBytes > RX5_MAX_PACKAGE_BYTES) {
    throw new SignatureVerificationError('RX5 package exceeds 4 MiB limit');
  }

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  out[0] = 0x52;
  out[1] = 0x58;
  out[2] = 0x35;
  out[3] = 0x00;
  view.setUint16(4, RX5_FORMAT_VER_1, true);
  view.setUint16(6, RX5_MIN_VM_ABI_1, true);
  view.setUint32(8, flags >>> 0, true);
  view.setUint32(12, RX5_HEADER_SIZE, true);
  view.setUint32(16, sections.length, true);
  view.setUint32(20, totalBytes, true);
  const compiledUtc = input.compiledUtc ?? Math.floor(Date.now() / 1000);
  view.setUint32(24, compiledUtc >>> 0, true);
  view.setUint32(28, Math.floor(compiledUtc / 0x100000000) >>> 0, true);
  out.set(input.srcSha256, 32);

  for (let i = 0; i < dir.length; i++) {
    const entry = dir[i];
    const base = RX5_HEADER_SIZE + i * RX5_DIR_ENTRY_SIZE;
    view.setUint16(base + 0, entry.type, true);
    view.setUint16(base + 2, entry.flags, true);
    view.setUint32(base + 4, entry.offset, true);
    view.setUint32(base + 8, entry.len, true);
    view.setUint32(base + 12, entry.crc32, true);
    out.set(sections[i].data, entry.offset);
  }

  const contentSha256 = sha256Bytes(out.subarray(0, trailerStart));
  const authorPub = input.authorPubKey && input.authorPubKey.length === 32
    ? input.authorPubKey
    : input.authorPrivKey
      ? deriveEd25519PublicKeySync(input.authorPrivKey)
      : sha256Bytes(textEncoder.encode(`orrnn-local-author:${input.manifest.author_id}`));
  const keyId = sha256Bytes(authorPub).subarray(0, 8);
  const sigInput = new Uint8Array(RX5_SIGNING_DOMAIN.length + 32);
  sigInput.set(textEncoder.encode(RX5_SIGNING_DOMAIN), 0);
  sigInput.set(contentSha256, RX5_SIGNING_DOMAIN.length);

  let authorSig: Uint8Array;
  if (input.signFn) {
    authorSig = input.signFn(sigInput);
    if (authorSig.length !== 64) {
      throw new SignatureVerificationError('Custom signFn must return 64-byte signature');
    }
  } else if (input.authorSig && input.authorSig.length === 64) {
    authorSig = input.authorSig;
  } else if (input.authorPrivKey) {
    authorSig = ed25519SignSync(input.authorPrivKey, sigInput);
  } else {
    authorSig = new Uint8Array(64);
    authorSig.set(sha256Bytes(sigInput), 0);
    authorSig.set(sha256Bytes(authorPub), 32);
  }

  out.set(contentSha256, trailerStart + 0);
  out.set(keyId, trailerStart + 32);
  out.set(authorPub, trailerStart + 40);
  out.set(authorSig, trailerStart + 72);
  view.setUint32(trailerStart + 136, 0, true);
  return out;
}

export function decodeAndVerifyRx5(
  bytes: Uint8Array,
  opts: DecodeVerifyRx5Options = {},
): DecodedRx5Package {
  if (!bytes || bytes.length < RX5_HEADER_SIZE + RX5_MIN_TRAILER_SIZE) {
    throw new SignatureVerificationError('Truncated RX5 package');
  }
  if (bytes.length > RX5_MAX_PACKAGE_BYTES) {
    throw new SignatureVerificationError('RX5 package exceeds 4 MiB limit');
  }
  if (bytes[0] !== 0x52 || bytes[1] !== 0x58 || bytes[2] !== 0x35 || bytes[3] !== 0x00) {
    throw new SignatureVerificationError('Invalid RX5 magic header');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const formatVer = view.getUint16(4, true);
  const minVmAbi = view.getUint16(6, true);
  const flags = view.getUint32(8, true);
  const headerSize = view.getUint32(12, true);
  const sectionCount = view.getUint32(16, true);
  const totalBytes = view.getUint32(20, true);
  const compiledUtc = view.getUint32(24, true) + view.getUint32(28, true) * 0x100000000;
  const srcSha256 = bytes.slice(32, 64);

  if (formatVer !== RX5_FORMAT_VER_1 || minVmAbi === 0 || minVmAbi > RX5_MIN_VM_ABI_1) {
    throw new SignatureVerificationError('Unsupported RX5 format version or VM ABI');
  }
  if ((flags & ~RX5_KNOWN_HEADER_FLAGS_MASK) !== 0) {
    throw new SignatureVerificationError(`Unknown RX5 header flags 0x${flags.toString(16)}`);
  }
  if ((flags & RX5_FLAG_SERVER_ONLY) !== 0 && (flags & RX5_FLAG_PROTECTED) === 0) {
    throw new SignatureVerificationError('FlagServerOnly requires FlagProtected');
  }
  if (opts.rejectServerOnly && (flags & RX5_FLAG_SERVER_ONLY) !== 0) {
    throw new PermissionDeniedError('FlagServerOnly package cannot execute in client runtime');
  }
  if (headerSize !== RX5_HEADER_SIZE) {
    throw new SignatureVerificationError('Invalid RX5 header size');
  }
  if (sectionCount === 0 || sectionCount > RX5_MAX_SECTION_COUNT) {
    throw new SignatureVerificationError('Invalid RX5 section count');
  }
  if (totalBytes !== bytes.length) {
    throw new SignatureVerificationError('RX5 total_bytes mismatch');
  }

  const dirEnd = RX5_HEADER_SIZE + sectionCount * RX5_DIR_ENTRY_SIZE;
  if (dirEnd + RX5_MIN_TRAILER_SIZE > totalBytes) {
    throw new SignatureVerificationError('Truncated RX5 directory');
  }

  const directory: Rx5SectionEntry[] = [];
  let maxSectionEnd = dirEnd;
  let seenMask = 0;

  for (let i = 0; i < sectionCount; i++) {
    const base = RX5_HEADER_SIZE + i * RX5_DIR_ENTRY_SIZE;
    const type = view.getUint16(base + 0, true);
    const secFlags = view.getUint16(base + 2, true);
    const offset = view.getUint32(base + 4, true);
    const len = view.getUint32(base + 8, true);
    const crc32 = view.getUint32(base + 12, true);

    const bit = type < 31 ? (1 << type) : 0;
    if ((bit !== 0 && (seenMask & bit) !== 0) || (bit === 0 && directory.some((d) => d.type === type))) {
      throw new SignatureVerificationError(`Duplicate section type 0x${type.toString(16)}`);
    }
    seenMask |= bit;
    if (offset % RX5_SECTION_ALIGN !== 0) {
      throw new SignatureVerificationError('Section offset is not 8-byte aligned');
    }
    if (offset < maxSectionEnd || offset + len > totalBytes - RX5_MIN_TRAILER_SIZE) {
      throw new SignatureVerificationError('Section offset or length out of bounds');
    }

    const slice = bytes.subarray(offset, offset + len);
    if (castagnoliCrc32c(slice) !== crc32) {
      throw new SignatureVerificationError(`CRC32C mismatch for section 0x${type.toString(16)}`);
    }

    directory.push({ type, flags: secFlags, offset, len, crc32 });
    maxSectionEnd = offset + len;
  }

  const trailerStart = align8(maxSectionEnd);
  if (trailerStart + RX5_MIN_TRAILER_SIZE > totalBytes) {
    throw new SignatureVerificationError('Truncated RX5 trailer');
  }

  const expectedContentSha = bytes.subarray(trailerStart, trailerStart + 32);
  const actualContentSha = sha256Bytes(bytes.subarray(0, trailerStart));
  if (!bytesEqual(expectedContentSha, actualContentSha)) {
    throw new SignatureVerificationError('ContentSHA256 mismatch');
  }

  const keyId = bytes.slice(trailerStart + 32, trailerStart + 40);
  const authorPubKey = bytes.slice(trailerStart + 40, trailerStart + 72);
  const authorSig = bytes.slice(trailerStart + 72, trailerStart + 136);
  let allZeroPubKey = true;
  for (let k = 0; k < 32; k++) {
    if (authorPubKey[k] !== 0) {
      allZeroPubKey = false;
      break;
    }
  }
  const expectedKeyId = allZeroPubKey ? ZERO_KEY32_ID8 : sha256Bytes(authorPubKey).subarray(0, 8);
  if (!bytesEqual(keyId, expectedKeyId)) {
    throw new SignatureVerificationError('KeyID mismatch');
  }

  const certLen = view.getUint32(trailerStart + 136, true);
  if (trailerStart + RX5_MIN_TRAILER_SIZE + certLen !== totalBytes) {
    throw new SignatureVerificationError('Invalid trailer certificate length');
  }

  let manifest: Rx5Manifest | null = null;
  let constPool = new Uint8Array(0);
  let compiledPayload = new Uint8Array(0);
  let visualSchema: Rx5VisualSchema = { plots: [], hlines: [], drawings: [], alerts: [] };
  let sourceMap: Uint8Array | undefined;

  for (const entry of directory) {
    const slice = bytes.subarray(entry.offset, entry.offset + entry.len);
    if (entry.type === RX5_SECTION_MANIFEST) {
      manifest = decodeCanonicalCbor<Rx5Manifest>(slice);
    } else if (entry.type === RX5_SECTION_CONST_POOL) {
      constPool = slice.slice();
    } else if (entry.type === RX5_SECTION_COMPILED_PAYLOAD) {
      compiledPayload = slice.slice();
    } else if (entry.type === RX5_SECTION_VISUAL_SCHEMA) {
      visualSchema = decodeCanonicalCbor<Rx5VisualSchema>(slice);
    } else if (entry.type === RX5_SECTION_SOURCE_MAP) {
      sourceMap = slice.slice();
    }
  }

  if (!manifest || compiledPayload.length === 0) {
    throw new SignatureVerificationError('Missing mandatory manifest or compiled payload');
  }
  validateManifest(manifest, flags);

  if (opts.verifyKey !== undefined) {
    if (opts.verifyKey.byteLength !== 32) {
      throw new SignatureVerificationError('verifyKey must be a 32-byte Ed25519 public key');
    }
    if (!constantTimeEqual(authorPubKey, opts.verifyKey)) {
      throw new SignatureVerificationError('RX5 author public key does not match verifyKey');
    }
    const sigInput = new Uint8Array(RX5_SIGNING_DOMAIN.length + 32);
    sigInput.set(textEncoder.encode(RX5_SIGNING_DOMAIN), 0);
    sigInput.set(expectedContentSha, RX5_SIGNING_DOMAIN.length);
    if (!ed25519VerifySync(opts.verifyKey, sigInput, authorSig)) {
      throw new SignatureVerificationError('Ed25519 signature verification failed');
    }
  }

  return {
    header: {
      formatVer,
      minVmAbi,
      flags,
      sectionCount,
      totalBytes,
      compiledUtc,
      srcSha256,
    },
    directory,
    manifest,
    constPool,
    compiledPayload,
    visualSchema,
    sourceMap,
    contentSha256: expectedContentSha.slice(),
    keyId,
    authorPubKey,
    authorSig,
  };
}

export async function decodeAndVerifyRx5Async(
  bytes: Uint8Array,
  opts: DecodeVerifyRx5Options = {},
): Promise<DecodedRx5Package> {
  const verifyKey = opts.verifyKey;
  const decoded = decodeAndVerifyRx5(bytes, { rejectServerOnly: opts.rejectServerOnly });
  if (verifyKey !== undefined) {
    if (verifyKey.byteLength !== 32) {
      throw new SignatureVerificationError('verifyKey must be a 32-byte Ed25519 public key');
    }
    if (!constantTimeEqual(decoded.authorPubKey, verifyKey)) {
      throw new SignatureVerificationError('RX5 author public key does not match verifyKey');
    }
    const sigInput = new Uint8Array(RX5_SIGNING_DOMAIN.length + 32);
    sigInput.set(textEncoder.encode(RX5_SIGNING_DOMAIN), 0);
    sigInput.set(decoded.contentSha256, RX5_SIGNING_DOMAIN.length);
    const ok = await ed25519VerifyAsync(verifyKey, sigInput, decoded.authorSig);
    if (!ok) {
      throw new SignatureVerificationError('Ed25519 signature verification failed');
    }
  }
  return decoded;
}
