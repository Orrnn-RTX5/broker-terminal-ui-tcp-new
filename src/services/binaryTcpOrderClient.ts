/**
 * Pure Binary TCP Order Client (MT5-Style Zero-WebSocket, Zero-JSON ArrayBuffer/DataView Codec)
 *
 * Encodes all 6 trading order/position operations into fixed-header Little-Endian binary packets
 * (`POST /__rtx5_binary_order`, `Content-Type: application/octet-stream`) multiplexed over the
 * local Go Desktop Client's `:4443` AES-256-GCM Binary TCP tunnel, and binds pushed binary
 * trade/account events via `POST /__rtx5_binary_account_sub`.
 *
 * Wire parity:
 *   - Go `rtx5-tcp-protocol/binary_order_fastlane.go` (`REQ_HEADER_SIZE = 128`, `RESP_HEADER_SIZE = 136`)
 *   - Go `rtx5-tcp-protocol/binary_trade_events.go` (`ACCOUNT_SUB_HEADER_SIZE = 10`)
 */

import { isDesktopBackendTarget } from '../config/backendTarget.js';
import { getAccessToken, onSessionChange } from './brokerSession';
import { assertLiveOrdersAllowed } from '../features/bar-replay/liveOrderGuard';
import { desktopPipelineSuspended, desktopRouteGeneration } from './desktopBrokerRouting';
// dealing begin
import {
  DEALING_WIRE_ACTION_REQUOTE_ACCEPT,
  DEALING_WIRE_ACTION_REQUOTE_DECLINE,
  DEALING_WIRE_ACTION_SYNC,
  DEALING_WIRE_CLIENT_CAP_V1,
  DEALING_WIRE_EXTRA_TAG_CLIENT_CAPS,
  DEALING_WIRE_EXTRA_TAG_REQUEST_UUID,
  DEALING_WIRE_EXTRA_TAG_REQUOTE_UUID,
  dealingOrderHooks,
  resetDealingCapabilityState,
  type DealingRawFrameTransport,
} from './dealing/dealingRuntimeHooks';
// dealing end

// ─── Wire Codec Version & Sizes ──────────────────────────────────────────────

export const BINARY_ORDER_CODEC_VERSION = 1;

export const REQ_HEADER_SIZE = 128;
export const BINARY_ORDER_REQ_HEADER_SIZE = REQ_HEADER_SIZE;
export const WS_REQ_ID_SIZE = 4;
export const WS_FAST_ORDER_FRAME_SIZE = WS_REQ_ID_SIZE + REQ_HEADER_SIZE; // 132 bytes

export const RESP_HEADER_SIZE = 136;
export const BINARY_ORDER_RESP_HEADER_SIZE = RESP_HEADER_SIZE;

export const ACCOUNT_SUB_HEADER_SIZE = 10;
export const BINARY_SYMBOL_MAX_BYTES = 16;
export const BINARY_CLIENT_ORDER_ID_MAX_BYTES = 40;

export const BINARY_ORDER_ENDPOINT = '/__rtx5_binary_order';
export const BINARY_ORDER_WS_ENDPOINT = '/__rtx5_binary_order_ws';
export const BINARY_ACCOUNT_SUB_ENDPOINT = '/__rtx5_binary_account_sub';

// ─── Wire Actions (uint8: 1..8) ──────────────────────────────────────────────

export const BINARY_ORDER_ACTION_PLACE_MARKET = 1;
export const BINARY_ORDER_ACTION_CLOSE_POSITION = 2;
export const BINARY_ORDER_ACTION_MODIFY_POSITION = 3;
export const BINARY_ORDER_ACTION_PLACE_PENDING = 4;
export const BINARY_ORDER_ACTION_MODIFY_PENDING = 5;
export const BINARY_ORDER_ACTION_CANCEL_PENDING = 6;
export const BINARY_ORDER_ACTION_CLOSE_BULK = 7;
export const BINARY_ORDER_ACTION_CLOSE_BY = 8;
// dealing begin
export const BINARY_ORDER_ACTION_REQUOTE_ACCEPT = DEALING_WIRE_ACTION_REQUOTE_ACCEPT;
export const BINARY_ORDER_ACTION_REQUOTE_DECLINE = DEALING_WIRE_ACTION_REQUOTE_DECLINE;
export const BINARY_ORDER_ACTION_DEALING_SYNC = DEALING_WIRE_ACTION_SYNC;
export const BINARY_ORDER_EXTRA_TAG_DEALING_REQUEST_UUID = DEALING_WIRE_EXTRA_TAG_REQUEST_UUID;
export const BINARY_ORDER_EXTRA_TAG_DEALING_REQUOTE_UUID = DEALING_WIRE_EXTRA_TAG_REQUOTE_UUID;
export const BINARY_ORDER_EXTRA_TAG_CLIENT_CAPS = DEALING_WIRE_EXTRA_TAG_CLIENT_CAPS;
export const BINARY_ORDER_CLIENT_CAP_DEALING_V1 = DEALING_WIRE_CLIENT_CAP_V1;
// dealing end

export const BINARY_ORDER_BULK_MODE_ALL = 0;
export const BINARY_ORDER_BULK_MODE_WINNERS = 1;
export const BINARY_ORDER_BULK_MODE_LOSERS = 2;
export const BINARY_ORDER_BULK_MODE_BUY_ONLY = 3;
export const BINARY_ORDER_BULK_MODE_SELL_ONLY = 4;

export const BINARY_ORDER_ACTIONS = {
  PLACE_MARKET: BINARY_ORDER_ACTION_PLACE_MARKET,
  CLOSE_POSITION: BINARY_ORDER_ACTION_CLOSE_POSITION,
  MODIFY_POSITION: BINARY_ORDER_ACTION_MODIFY_POSITION,
  PLACE_PENDING: BINARY_ORDER_ACTION_PLACE_PENDING,
  MODIFY_PENDING: BINARY_ORDER_ACTION_MODIFY_PENDING,
  CANCEL_PENDING: BINARY_ORDER_ACTION_CANCEL_PENDING,
  CLOSE_BULK: BINARY_ORDER_ACTION_CLOSE_BULK,
  CLOSE_BY: BINARY_ORDER_ACTION_CLOSE_BY,
} as const;

export type BinaryOrderAction =
  | typeof BINARY_ORDER_ACTION_PLACE_MARKET
  | typeof BINARY_ORDER_ACTION_CLOSE_POSITION
  | typeof BINARY_ORDER_ACTION_MODIFY_POSITION
  | typeof BINARY_ORDER_ACTION_PLACE_PENDING
  | typeof BINARY_ORDER_ACTION_MODIFY_PENDING
  | typeof BINARY_ORDER_ACTION_CANCEL_PENDING
  | typeof BINARY_ORDER_ACTION_CLOSE_BULK
  | typeof BINARY_ORDER_ACTION_CLOSE_BY;

// ─── Wire Sides (uint8: 0..2) ────────────────────────────────────────────────

export const BINARY_ORDER_SIDE_NONE = 0;
export const BINARY_ORDER_SIDE_BUY = 1;
export const BINARY_ORDER_SIDE_SELL = 2;

export const BINARY_ORDER_SIDES = {
  NONE: BINARY_ORDER_SIDE_NONE,
  BUY: BINARY_ORDER_SIDE_BUY,
  SELL: BINARY_ORDER_SIDE_SELL,
} as const;

export type BinaryOrderSide =
  | typeof BINARY_ORDER_SIDE_NONE
  | typeof BINARY_ORDER_SIDE_BUY
  | typeof BINARY_ORDER_SIDE_SELL;

export type BinaryOrderSideInput =
  | BinaryOrderSide
  | 'NONE'
  | 'BUY'
  | 'SELL'
  | 'none'
  | 'buy'
  | 'sell';

// ─── Wire Pending Order SubTypes (uint8: 0..6) ───────────────────────────────

export const BINARY_ORDER_SUBTYPE_MARKET = 0;
export const BINARY_ORDER_SUBTYPE_BUY_LIMIT = 1;
export const BINARY_ORDER_SUBTYPE_SELL_LIMIT = 2;
export const BINARY_ORDER_SUBTYPE_BUY_STOP = 3;
export const BINARY_ORDER_SUBTYPE_SELL_STOP = 4;
export const BINARY_ORDER_SUBTYPE_BUY_STOP_LIMIT = 5;
export const BINARY_ORDER_SUBTYPE_SELL_STOP_LIMIT = 6;

export const BINARY_ORDER_SUBTYPES = {
  MARKET: BINARY_ORDER_SUBTYPE_MARKET,
  BUY_LIMIT: BINARY_ORDER_SUBTYPE_BUY_LIMIT,
  SELL_LIMIT: BINARY_ORDER_SUBTYPE_SELL_LIMIT,
  BUY_STOP: BINARY_ORDER_SUBTYPE_BUY_STOP,
  SELL_STOP: BINARY_ORDER_SUBTYPE_SELL_STOP,
  BUY_STOP_LIMIT: BINARY_ORDER_SUBTYPE_BUY_STOP_LIMIT,
  SELL_STOP_LIMIT: BINARY_ORDER_SUBTYPE_SELL_STOP_LIMIT,
} as const;

export type BinaryOrderSubType =
  | typeof BINARY_ORDER_SUBTYPE_MARKET
  | typeof BINARY_ORDER_SUBTYPE_BUY_LIMIT
  | typeof BINARY_ORDER_SUBTYPE_SELL_LIMIT
  | typeof BINARY_ORDER_SUBTYPE_BUY_STOP
  | typeof BINARY_ORDER_SUBTYPE_SELL_STOP
  | typeof BINARY_ORDER_SUBTYPE_BUY_STOP_LIMIT
  | typeof BINARY_ORDER_SUBTYPE_SELL_STOP_LIMIT;

export type BinaryOrderSubTypeInput =
  | BinaryOrderSubType
  | 'market'
  | 'MARKET'
  | 'buy_limit'
  | 'BUY_LIMIT'
  | 'sell_limit'
  | 'SELL_LIMIT'
  | 'buy_stop'
  | 'BUY_STOP'
  | 'sell_stop'
  | 'SELL_STOP'
  | 'buy_stop_limit'
  | 'BUY_STOP_LIMIT'
  | 'sell_stop_limit'
  | 'SELL_STOP_LIMIT';

// ─── Wire Request Flags (uint16 bitmask) ─────────────────────────────────────

export const BINARY_ORDER_FLAG_NONE = 0x0000;
export const BINARY_ORDER_FLAG_HAS_SL = 0x0001;
export const BINARY_ORDER_FLAG_HAS_TP = 0x0002;
export const BINARY_ORDER_FLAG_PARTIAL_CLOSE = 0x0004;
export const BINARY_ORDER_FLAG_CLEAR_SL = 0x0008;
export const BINARY_ORDER_FLAG_CLEAR_TP = 0x0010;
export const BINARY_ORDER_FLAG_HAS_PRICE = 0x0020;
export const BINARY_ORDER_FLAG_HAS_STOP_LIMIT = 0x0040;
export const BINARY_ORDER_FLAG_HAS_EXPIRATION = 0x0080;
export const BINARY_ORDER_FLAG_HAS_TRAILING = 0x0100;
export const BINARY_ORDER_FLAG_CLEAR_TRAILING = 0x0200;
export const BINARY_ORDER_FLAG_HAS_EXTRAS = 0x0400;

export const BINARY_ORDER_EXTRA_TAG_COMMENT = 0x01;
export const BINARY_ORDER_EXTRA_TAG_MAGIC = 0x02;
export const BINARY_ORDER_EXTRA_TAG_TRAILING_STOP = 0x03;
export const BINARY_ORDER_EXTRA_TAG_TRAILING_STEP = 0x04;
export const BINARY_ORDER_EXTRA_TAG_PRICE_DEVIATION = 0x13;
export const BINARY_ORDER_EXTRA_TAG_FILLING = 0x18;
export const BINARY_ORDER_EXTRA_TAG_EXPIRY_TYPE = 0x19;
export const BINARY_ORDER_COMMENT_MAX_BYTES = 64;
export const BINARY_ORDER_MAGIC_BYTE_LEN = 8;
export const BINARY_ORDER_TRAILING_BYTE_LEN = 4;
export const BINARY_ORDER_TRAILING_MAX_POINTS = 100_000;
export const BINARY_ORDER_PRICE_DEVIATION_BYTE_LEN = 8;
export const BINARY_ORDER_PRICE_DEVIATION_MAX_POINTS = 1_000_000;
export const BINARY_ORDER_FILLING_BYTE_LEN = 1;
export const BINARY_ORDER_FILLING_MAX = 4;
export const BINARY_ORDER_FILLING_UNSPECIFIED = 0;
export const BINARY_ORDER_FILLING_FOK = 1;
export const BINARY_ORDER_FILLING_IOC = 2;
export const BINARY_ORDER_FILLING_RETURN = 3;
export const BINARY_ORDER_FILLING_BOC = 4;
export const BINARY_ORDER_FILLING_POLICIES = {
  UNSPECIFIED: BINARY_ORDER_FILLING_UNSPECIFIED,
  FOK: BINARY_ORDER_FILLING_FOK,
  IOC: BINARY_ORDER_FILLING_IOC,
  RETURN: BINARY_ORDER_FILLING_RETURN,
  BOC: BINARY_ORDER_FILLING_BOC,
} as const;
export type BinaryOrderFillPolicy =
  | typeof BINARY_ORDER_FILLING_UNSPECIFIED
  | typeof BINARY_ORDER_FILLING_FOK
  | typeof BINARY_ORDER_FILLING_IOC
  | typeof BINARY_ORDER_FILLING_RETURN
  | typeof BINARY_ORDER_FILLING_BOC;
export type BinaryOrderFillPolicyInput =
  | BinaryOrderFillPolicy
  | number
  | 'UNSPECIFIED'
  | 'FOK'
  | 'IOC'
  | 'RETURN'
  | 'BOC'
  | 'unspecified'
  | 'fok'
  | 'ioc'
  | 'return'
  | 'boc'
  | 'ORDER_FILLING_FOK'
  | 'ORDER_FILLING_IOC'
  | 'ORDER_FILLING_RETURN'
  | 'ORDER_FILLING_BOC'
  | 'Fill or Kill'
  | 'Immediate or Cancel'
  | 'Return'
  | 'Book or Cancel';
export const BINARY_ORDER_EXPIRY_TYPE_BYTE_LEN = 1;
export const BINARY_ORDER_EXPIRY_TYPE_MAX = 3;
export const BINARY_ORDER_EXPIRY_TYPE_GTC = 0;
export const BINARY_ORDER_EXPIRY_TYPE_DAY = 1;
export const BINARY_ORDER_EXPIRY_TYPE_SPECIFIED = 2;
export const BINARY_ORDER_EXPIRY_TYPE_SPECIFIED_DAY = 3;
export const BINARY_ORDER_EXTRAS_MAX_BYTES = 512;

export const BINARY_ORDER_FLAGS = {
  NONE: BINARY_ORDER_FLAG_NONE,
  HAS_SL: BINARY_ORDER_FLAG_HAS_SL,
  HAS_TP: BINARY_ORDER_FLAG_HAS_TP,
  PARTIAL_CLOSE: BINARY_ORDER_FLAG_PARTIAL_CLOSE,
  CLEAR_SL: BINARY_ORDER_FLAG_CLEAR_SL,
  CLEAR_TP: BINARY_ORDER_FLAG_CLEAR_TP,
  HAS_PRICE: BINARY_ORDER_FLAG_HAS_PRICE,
  HAS_STOP_LIMIT: BINARY_ORDER_FLAG_HAS_STOP_LIMIT,
  HAS_EXPIRATION: BINARY_ORDER_FLAG_HAS_EXPIRATION,
  HAS_TRAILING: BINARY_ORDER_FLAG_HAS_TRAILING,
  CLEAR_TRAILING: BINARY_ORDER_FLAG_CLEAR_TRAILING,
  HAS_EXTRAS: BINARY_ORDER_FLAG_HAS_EXTRAS,
} as const;

// ─── Types & Error Class ─────────────────────────────────────────────────────

export interface BinaryTcpOrderParams {
  action: BinaryOrderAction;
  /** MT5/RTX5 numeric account login (required for market/pending placement; optional for ticket-scoped close/modify/cancel). */
  accountLogin?: number;
  side?: BinaryOrderSideInput;
  orderSubType?: BinaryOrderSubTypeInput;
  /** Explicit bitmask flags (OR-ed with flags inferred from sl/tp/price/stopLimitPrice/expiration/partialClose/clearSl/clearTp). */
  flags?: number;
  /** Target position ticket (actions 2, 3, 8) or pending order ticket (actions 5, 6). */
  ticket?: number;
  /** Counterpart position ticket for Close-By (action 8); encoded into expiration [64..72]. */
  otherTicket?: number;
  symbol?: string;
  volume?: number;
  price?: number;
  stopLimitPrice?: number;
  /** Alias for `stopLimitPrice`. */
  priceLimit?: number;
  sl?: number | null;
  tp?: number | null;
  /** Expiration timestamp in Unix seconds (values > 1e11 are auto-converted from Unix ms to seconds). */
  expiration?: number | null;
  /** Alias for `expiration`. */
  expiry?: number | null;
  partialClose?: boolean;
  clearSl?: boolean;
  clearTp?: boolean;
  /** Optional UTF-8 order comment (1..64 UTF-8 bytes, no NUL; encoded in TLV extras tag 0x01 for actions 1, 4, 5). */
  comment?: string | null;
  /** Optional non-zero int64 order magic number (encoded in TLV extras tag 0x02 for actions 1, 4, 5). */
  magic?: number | bigint | null;
  /** Optional trailing stop distance in points (0..100000; encoded in TLV extras tag 0x03 for actions 1, 3, 4, 5). */
  trailingStop?: number | null;
  /** Optional trailing step distance in points (0..100000; encoded in TLV extras tag 0x04 for actions 1, 3, 4, 5). */
  trailingStep?: number | null;
  /** Explicitly clears trailing stop on modify actions (sets CLEAR_TRAILING 0x0200 and TLV 0x03=0). */
  clearTrailing?: boolean;
  /** Optional price deviation in points (0..1000000; encoded in TLV extras tag 0x13 as uint64 LE for actions 1, 2). */
  priceDeviation?: number | null;
  /** Alias for `priceDeviation`. */
  deviation?: number | null;
  /** Optional MT5 order fill policy (1=FOK, 2=IOC, 3=RETURN, 4=BOC, 0=unspecified, or policy name; encoded in TLV extras tag 0x18 for actions 1, 4 when `VITE_BINARY_ORDER_FILLING_TLV_ENABLED` is enabled). */
  filling?: BinaryOrderFillPolicyInput | null;
  /** Optional MT5 pending order expiry type (0=GTC, 1=DAY, 2=SPECIFIED, 3=SPECIFIED_DAY; encoded in TLV extras tag 0x19 for action 4, and for action 5 when `HAS_EXPIRATION` is set, when `VITE_BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED` is enabled). */
  expiryType?: number | null;
  /** Idempotent client order ID (max 40 ASCII bytes; UUID v4 generated automatically if omitted). */
  clientOrderId?: string;
  /** Bearer/JWT token override (defaults to `getAccessToken()` from `brokerSession`). */
  authToken?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface DecodedBinaryOrderResp {
  version: number;
  action: number;
  status: number;
  ok: boolean;
  execMicros: number;
  orderTicket: number;
  positionTicket: number;
  dealTicket: number;
  fillPrice: number;
  volume: number;
  profit: number;
  commission: number;
  sl: number;
  tp: number;
  symbol: string;
  clientOrderId: string;
  errorCode: string;
  message: string;
  /** High-resolution `performance.now()` timestamp captured immediately upon binary frame receipt. */
  completedAtPerfMs?: number;
}

export interface BinaryTcpOrderErrorOptions {
  status: number;
  code?: string;
  retryable?: boolean;
  clientOrderId?: string;
  execMicros?: number;
  action?: number;
  backendMessage?: string;
  response?: DecodedBinaryOrderResp;
  completedAtPerfMs?: number;
}

export class BinaryTcpOrderError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly clientOrderId: string;
  readonly execMicros: number;
  readonly action: number;
  readonly backendMessage: string;
  readonly response?: DecodedBinaryOrderResp;
  readonly completedAtPerfMs?: number;

  constructor(message: string, options: BinaryTcpOrderErrorOptions) {
    super(message);
    this.name = 'BinaryTcpOrderError';
    Object.setPrototypeOf(this, new.target.prototype);
    this.status = options.status;
    this.code = options.code ?? '';
    this.retryable = options.retryable ?? options.status >= 502;
    this.clientOrderId = options.clientOrderId ?? '';
    this.execMicros = options.execMicros ?? 0;
    this.action = options.action ?? 0;
    this.backendMessage = options.backendMessage ?? message;
    this.response = options.response;
    this.completedAtPerfMs = options.completedAtPerfMs ?? options.response?.completedAtPerfMs;
  }
}

// ─── Internal Zero-JSON Helpers ──────────────────────────────────────────────

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');
const EMPTY_BYTES = new Uint8Array(0);
const DEFAULT_BINARY_ORDER_TIMEOUT_MS = 20_000;
const UNIX_MS_THRESHOLD = 100_000_000_000;

function parseModuleBooleanFlag(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    return normalized === 'true' || normalized === '1';
  }
  return false;
}

// Read once at module load (never per frame); defaults OFF so frames stay byte-identical until P07-6 ships.
const BINARY_ORDER_FILLING_TLV_ENABLED: boolean = parseModuleBooleanFlag(
  import.meta.env?.VITE_BINARY_ORDER_FILLING_TLV_ENABLED,
);

// Read once at module load (never per frame); defaults OFF so frames stay byte-identical until P07-7a ships.
const BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED: boolean = parseModuleBooleanFlag(
  import.meta.env?.VITE_BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED,
);

// Private pre-encoded 3-byte TLV 0x18 slices for valid filling values 0..4 (0-alloc fast path inside frame builders only).
const PREENCODED_FILLING_TLVS: readonly Uint8Array<ArrayBuffer>[] = [
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_FILLING, BINARY_ORDER_FILLING_BYTE_LEN, 0]),
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_FILLING, BINARY_ORDER_FILLING_BYTE_LEN, 1]),
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_FILLING, BINARY_ORDER_FILLING_BYTE_LEN, 2]),
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_FILLING, BINARY_ORDER_FILLING_BYTE_LEN, 3]),
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_FILLING, BINARY_ORDER_FILLING_BYTE_LEN, 4]),
];

// Private pre-encoded 3-byte TLV 0x19 slices for valid expiry types 0..3 (0-alloc fast path inside frame builders only).
const PREENCODED_EXPIRY_TYPE_TLVS: readonly Uint8Array<ArrayBuffer>[] = [
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_EXPIRY_TYPE, BINARY_ORDER_EXPIRY_TYPE_BYTE_LEN, 0]),
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_EXPIRY_TYPE, BINARY_ORDER_EXPIRY_TYPE_BYTE_LEN, 1]),
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_EXPIRY_TYPE, BINARY_ORDER_EXPIRY_TYPE_BYTE_LEN, 2]),
  new Uint8Array([BINARY_ORDER_EXTRA_TAG_EXPIRY_TYPE, BINARY_ORDER_EXPIRY_TYPE_BYTE_LEN, 3]),
];

const perfNow = (): number => (
  typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now()
);

// Session-cached UTF-8 token bytes so `utf8Encoder.encode` runs at most ONCE per login session.
let cachedAuthTokenStr = '';
let cachedAuthTokenBytes: Uint8Array = EMPTY_BYTES;

function getCachedTokenUtf8Bytes(token: string): Uint8Array {
  if (!token) return EMPTY_BYTES;
  if (token === cachedAuthTokenStr) return cachedAuthTokenBytes;
  const encoded = utf8Encoder.encode(token);
  cachedAuthTokenStr = token;
  cachedAuthTokenBytes = encoded.byteLength > 0xffff ? encoded.subarray(0, 0xffff) : encoded;
  return cachedAuthTokenBytes;
}

// Pre-seeded 32-bit random session prefix for < 0.001 ms monotonic ASCII clientOrderIds (`bo-<hex8>-<seq36>`).
const FAST_CLIENT_ORDER_SESSION_HEX = (() => {
  const seed = new Uint32Array(1);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(seed);
  } else {
    seed[0] = Math.floor(Math.random() * 0xffffffff) >>> 0;
  }
  return (seed[0] >>> 0).toString(16).padStart(8, '0');
})();

let fastClientOrderSeq = 0;

/**
 * Generates an ultra-fast (< 0.001 ms, zero crypto syscall) monotonic ASCII `clientOrderId`
 * fitting cleanly inside `[40]byte` `ClientOrderID` (`bo-<sessionRandHex8>-<++seq36>`).
 */
export function createFastBinaryClientOrderId(): string {
  fastClientOrderSeq = (fastClientOrderSeq + 1) >>> 0;
  if (fastClientOrderSeq === 0) fastClientOrderSeq = 1;
  return `bo-${FAST_CLIENT_ORDER_SESSION_HEX}-${fastClientOrderSeq.toString(36)}`;
}

export function createBinaryClientOrderId(): string {
  return createFastBinaryClientOrderId();
}

export function normalizeBinaryOrderSide(side?: BinaryOrderSideInput | null): BinaryOrderSide {
  if (side === undefined || side === null) return BINARY_ORDER_SIDE_NONE;
  if (typeof side === 'number') {
    if (side === BINARY_ORDER_SIDE_BUY || side === BINARY_ORDER_SIDE_SELL || side === BINARY_ORDER_SIDE_NONE) {
      return side;
    }
    throw new BinaryTcpOrderError(`Invalid binary order side code: ${side}`, {
      status: 400,
      code: 'INVALID_SIDE',
      retryable: false,
    });
  }
  const normalized = String(side).trim().toUpperCase();
  if (normalized === 'BUY') return BINARY_ORDER_SIDE_BUY;
  if (normalized === 'SELL') return BINARY_ORDER_SIDE_SELL;
  if (normalized === '' || normalized === 'NONE') return BINARY_ORDER_SIDE_NONE;
  throw new BinaryTcpOrderError(`Invalid binary order side: ${side}`, {
    status: 400,
    code: 'INVALID_SIDE',
    retryable: false,
  });
}

export function normalizeBinaryOrderSubType(subType?: BinaryOrderSubTypeInput | null): BinaryOrderSubType {
  if (subType === undefined || subType === null) return BINARY_ORDER_SUBTYPE_MARKET;
  if (typeof subType === 'number') {
    if (Number.isInteger(subType) && subType >= 0 && subType <= 6) {
      return subType as BinaryOrderSubType;
    }
    throw new BinaryTcpOrderError(`Invalid binary pending order subtype code: ${subType}`, {
      status: 400,
      code: 'INVALID_ORDER_TYPE',
      retryable: false,
    });
  }
  const normalized = String(subType).trim().toUpperCase();
  switch (normalized) {
    case '':
    case 'MARKET':
      return BINARY_ORDER_SUBTYPE_MARKET;
    case 'BUY_LIMIT':
      return BINARY_ORDER_SUBTYPE_BUY_LIMIT;
    case 'SELL_LIMIT':
      return BINARY_ORDER_SUBTYPE_SELL_LIMIT;
    case 'BUY_STOP':
      return BINARY_ORDER_SUBTYPE_BUY_STOP;
    case 'SELL_STOP':
      return BINARY_ORDER_SUBTYPE_SELL_STOP;
    case 'BUY_STOP_LIMIT':
      return BINARY_ORDER_SUBTYPE_BUY_STOP_LIMIT;
    case 'SELL_STOP_LIMIT':
      return BINARY_ORDER_SUBTYPE_SELL_STOP_LIMIT;
    default:
      throw new BinaryTcpOrderError(`Invalid binary pending order subtype: ${subType}`, {
        status: 400,
        code: 'INVALID_ORDER_TYPE',
        retryable: false,
      });
  }
}

function inferSideFromSubType(subType: BinaryOrderSubType): BinaryOrderSide {
  switch (subType) {
    case BINARY_ORDER_SUBTYPE_BUY_LIMIT:
    case BINARY_ORDER_SUBTYPE_BUY_STOP:
    case BINARY_ORDER_SUBTYPE_BUY_STOP_LIMIT:
      return BINARY_ORDER_SIDE_BUY;
    case BINARY_ORDER_SUBTYPE_SELL_LIMIT:
    case BINARY_ORDER_SUBTYPE_SELL_STOP:
    case BINARY_ORDER_SUBTYPE_SELL_STOP_LIMIT:
      return BINARY_ORDER_SIDE_SELL;
    default:
      return BINARY_ORDER_SIDE_NONE;
  }
}

function writeFixedUppercaseAscii(
  dst: Uint8Array,
  offset: number,
  maxBytes: number,
  raw: string,
): number {
  const trimmed = raw.trim();
  const limit = Math.min(trimmed.length, maxBytes);
  let written = 0;
  for (let i = 0; i < limit; i++) {
    let code = trimmed.charCodeAt(i);
    if (code === 0) break;
    if (code >= 97 && code <= 122) {
      code -= 32; // 'a'..'z' -> 'A'..'Z'
    }
    dst[offset + written] = code & 0x7f;
    written++;
  }
  return written;
}

function writeFixedAscii(
  dst: Uint8Array,
  offset: number,
  maxBytes: number,
  raw: string,
): number {
  const trimmed = raw.trim();
  const limit = Math.min(trimmed.length, maxBytes);
  let written = 0;
  for (let i = 0; i < limit; i++) {
    const code = trimmed.charCodeAt(i);
    if (code === 0) break;
    dst[offset + written] = code & 0x7f;
    written++;
  }
  return written;
}

function readNullStrippedAscii(bytes: Uint8Array, offset: number, maxBytes: number): string {
  let end = 0;
  while (end < maxBytes && bytes[offset + end] !== 0) {
    end++;
  }
  if (end === 0) return '';
  let out = '';
  for (let i = 0; i < end; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function normalizeFiniteFloat(value: number | null | undefined, label: string, clientOrderId: string, action: number): number {
  if (value === undefined || value === null) return 0;
  if (!Number.isFinite(value)) {
    throw new BinaryTcpOrderError(`Invalid non-finite ${label}`, {
      status: 400,
      code: 'INVALID_PARAMETERS',
      retryable: false,
      clientOrderId,
      action,
    });
  }
  return value;
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

// ─── Feature Gate & Dedicated Fast-Lane Loopback Coordinator ─────────────────

const WS_OPEN_STATE = 1;
const WS_CONNECTING_STATE = 0;
const WS_RECONNECT_DELAYS_MS = [0, 25, 100, 250, 500] as const;

let activeBinaryTcpOrderCount = 0;
const activeBinaryOrderStartTimes: number[] = [];
let prewarmedOrderEndpoint: string | null = null;
let fastOrderEndpointUnreachable = false;
const binaryTcpOrdersIdleListeners = new Set<() => void>();
const BINARY_TAB_ID: string = (() => {
  const key = '__rtx5BinaryTabId';
  const bag = globalThis as Record<string, unknown>;
  const existing = bag[key];
  if (typeof existing === 'string' && existing) {
    return existing;
  }
  const next = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  bag[key] = next;
  return next;
})();

const binaryOrderHeaders = Object.freeze({
  'Content-Type': 'application/octet-stream',
  Accept: 'application/octet-stream',
  'Cache-Control': 'no-cache',
  'X-RTX5-Tab-Id': BINARY_TAB_ID,
});
let publishedOrderAccessToken: string | undefined;
let publishedOrderEnabled = false;
let publishedOrderSuspended = false;
let publishedOrderEndpoint = BINARY_ORDER_ENDPOINT;
let publishedOrderHeaders: Readonly<Record<string, string>> = binaryOrderHeaders;
let publishedOrderGeneration = '';
let orderCredentialGeneration = 0;

function publishBinaryOrderRoute(): void {
  const cfg = readRuntimeConfigRecord();
  const generation = desktopRouteGeneration;
  const endpoint = (typeof cfg?.BINARY_ORDER_URL === 'string' && cfg.BINARY_ORDER_URL.trim())
    || BINARY_ORDER_ENDPOINT;
  publishedOrderEnabled = isBinaryTcpOrderEnabled();
  const suspended = desktopPipelineSuspended();
  const accessToken = suspended ? '' : (getAccessToken()?.trim() ?? '');
  if (generation !== publishedOrderGeneration || suspended !== publishedOrderSuspended
    || endpoint !== publishedOrderEndpoint || accessToken !== publishedOrderAccessToken) orderCredentialGeneration += 1;
  publishedOrderEndpoint = endpoint;
  publishedOrderGeneration = generation;
  publishedOrderSuspended = suspended;
  publishedOrderAccessToken = accessToken;
  publishedOrderHeaders = generation
    ? Object.freeze({ ...binaryOrderHeaders, 'X-RTX5-Route-Generation': generation })
    : binaryOrderHeaders;
}

function getPublishedOrderAccessToken(): string {
  if (publishedOrderAccessToken === undefined) publishBinaryOrderRoute();
  return publishedOrderAccessToken ?? '';
}

export function isBinaryTcpOrderEnabled(): boolean {
  if (typeof window === 'undefined' || !isDesktopBackendTarget()) return false;
  if (import.meta.env?.MODE === 'test') {
    const w = window as unknown as Record<string, unknown>;
    return Boolean(w.__RTX5_RUNTIME_CONFIG__ || w.rtx5Electron);
  }
  return true;
}

const DIALOG_EXPIRY_TYPE_BY_MODE = new Map<string, number>([
  ['GTC', BINARY_ORDER_EXPIRY_TYPE_GTC],
  ['Today', BINARY_ORDER_EXPIRY_TYPE_DAY],
  ['Specified', BINARY_ORDER_EXPIRY_TYPE_SPECIFIED],
  ['Specified day', BINARY_ORDER_EXPIRY_TYPE_SPECIFIED_DAY],
]);

const MODIFY_EXPIRY_TYPE_BY_TIF = new Map<string, number>([
  ['GTC', BINARY_ORDER_EXPIRY_TYPE_GTC],
  ['DAY', BINARY_ORDER_EXPIRY_TYPE_DAY],
  ['GTD', BINARY_ORDER_EXPIRY_TYPE_SPECIFIED],
]);

export function isBinaryOrderExpiryTypeTlvEnabled(): boolean {
  return BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED;
}

/**
 * Resolves pending-order `expiryType` (0..3) from explicit `expiryType`/`expiry_type` or
 * OrderPanelDialog `expiration` mode (`GTC`, `Today`, `Specified`, `Specified day`).
 * Returns `undefined` when `VITE_BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED` is off.
 */
export function resolvePlacePendingExpiryType(
  expiryType?: number | null,
  expiryTypeSnake?: number | null,
  dialogExpiration?: string,
): number | undefined {
  if (!BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED) return undefined;
  const explicit = expiryType !== undefined ? expiryType : expiryTypeSnake;
  if (explicit !== undefined && explicit !== null) return explicit;
  if (typeof dialogExpiration === 'string') {
    return DIALOG_EXPIRY_TYPE_BY_MODE.get(dialogExpiration.trim());
  }
  return undefined;
}

/**
 * Resolves pending-modify `expiryType` ONLY when `HAS_EXPIRATION` is set and
 * `VITE_BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED` is on. Price/SL/TP-only and clear-to-GTC
 * modifications (`hasExpiration === false`) return `undefined`.
 */
export function resolveModifyPendingExpiryType(
  hasExpiration: boolean,
  expiryType?: number | null,
  expiryTypeSnake?: number | null,
  timeInForce?: string,
): number | undefined {
  if (!BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED || !hasExpiration) return undefined;
  const explicit = expiryType !== undefined ? expiryType : expiryTypeSnake;
  if (explicit !== undefined && explicit !== null) return explicit;
  if (typeof timeInForce === 'string') {
    return MODIFY_EXPIRY_TYPE_BY_TIF.get(timeInForce.trim().toUpperCase());
  }
  return undefined;
}

function validatePendingExpiryTypeConsistency(
  action: BinaryOrderAction,
  expiryTypeVal: number,
  expiration: number,
  clientOrderId: string,
): void {
  if (expiryTypeVal === BINARY_ORDER_EXPIRY_TYPE_GTC && expiration > 0) {
    throw new BinaryTcpOrderError('GTC pending order cannot specify an expiration timestamp', {
      status: 400,
      code: 'INVALID_EXPIRY_TYPE',
      retryable: false,
      clientOrderId,
      action,
    });
  }
  if (
    action === BINARY_ORDER_ACTION_PLACE_PENDING
    && (expiryTypeVal === BINARY_ORDER_EXPIRY_TYPE_SPECIFIED || expiryTypeVal === BINARY_ORDER_EXPIRY_TYPE_SPECIFIED_DAY)
    && expiration <= 0
  ) {
    throw new BinaryTcpOrderError('Specified pending order expiryType requires a positive expiration timestamp', {
      status: 400,
      code: 'INVALID_EXPIRY_TYPE',
      retryable: false,
      clientOrderId,
      action,
    });
  }
}

export function getActiveBinaryTcpOrderCount(): number {
  return activeBinaryTcpOrderCount;
}

/**
 * Elapsed milliseconds since the oldest currently in-flight binary TCP order started (`0` when idle).
 * Used to cap VSync tick/candle deferral at 250 ms so a stalled network can never freeze quotes.
 */
export function getBinaryTcpOrderActiveDurationMs(): number {
  if (activeBinaryOrderStartTimes.length === 0) return 0;
  return Math.max(0, perfNow() - activeBinaryOrderStartTimes[0]);
}

let binaryOrdersIdleTimer: ReturnType<typeof setTimeout> | null = null;

function acquireActiveBinaryOrderSlot(): () => void {
  if (binaryOrdersIdleTimer !== null) {
    clearTimeout(binaryOrdersIdleTimer);
    binaryOrdersIdleTimer = null;
  }
  const startedAt = perfNow();
  activeBinaryOrderStartTimes.push(startedAt);
  activeBinaryTcpOrderCount = activeBinaryOrderStartTimes.length;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const idx = activeBinaryOrderStartTimes.indexOf(startedAt);
    if (idx >= 0) {
      activeBinaryOrderStartTimes.splice(idx, 1);
    } else if (activeBinaryOrderStartTimes.length > 0) {
      activeBinaryOrderStartTimes.shift();
    }
    activeBinaryTcpOrderCount = activeBinaryOrderStartTimes.length;
    notifyBinaryTcpOrdersIdle();
  };
}

export function onBinaryTcpOrdersIdle(listener: () => void): () => void {
  binaryTcpOrdersIdleListeners.add(listener);
  return () => {
    binaryTcpOrdersIdleListeners.delete(listener);
  };
}

function notifyBinaryTcpOrdersIdle(): void {
  if (activeBinaryTcpOrderCount > 0 || binaryTcpOrdersIdleListeners.size === 0) return;
  if (binaryOrdersIdleTimer !== null) {
    clearTimeout(binaryOrdersIdleTimer);
  }
  binaryOrdersIdleTimer = setTimeout(() => {
    binaryOrdersIdleTimer = null;
    if (activeBinaryTcpOrderCount > 0) return;
    binaryTcpOrdersIdleListeners.forEach((cb) => {
      try {
        cb();
      } catch {
        // ignore listener errors
      }
    });
  }, 180);
}

function readRuntimeConfigRecord(): Record<string, unknown> | undefined {
  if (typeof globalThis === 'undefined') return undefined;
  const g = globalThis as Record<string, unknown>;
  return (
    g.__RTX5_RUNTIME_CONFIG__
    ?? g.__RTX_RUNTIME_CONFIG__
    ?? g.RUNTIME_CONFIG
    ?? g.__RUNTIME_CONFIG__
  ) as Record<string, unknown> | undefined;
}

export function resolveFixedHostBinaryOrderWsEndpoint(): string {
  if (
    typeof window !== 'undefined'
    && window.location?.host
    && /^https?:$/i.test(window.location.protocol || '')
  ) {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${window.location.host}${BINARY_ORDER_WS_ENDPOINT}`;
  }
  return '';
}

export function resolveBinaryOrderEndpoint(): string {
  if (fastOrderEndpointUnreachable) return BINARY_ORDER_ENDPOINT;
  const cfg = readRuntimeConfigRecord();
  const url = typeof cfg?.BINARY_ORDER_URL === 'string' ? cfg.BINARY_ORDER_URL.trim() : '';
  return url || BINARY_ORDER_ENDPOINT;
}

export function resolveBinaryOrderWsEndpoint(): string {
  const fixedHostWs = resolveFixedHostBinaryOrderWsEndpoint();
  if (fastOrderEndpointUnreachable && fixedHostWs) {
    return fixedHostWs;
  }

  const cfg = readRuntimeConfigRecord();
  const explicitWsUrl = typeof cfg?.BINARY_ORDER_WS_URL === 'string' ? cfg.BINARY_ORDER_WS_URL.trim() : '';
  if (explicitWsUrl) return explicitWsUrl;

  const httpUrl = resolveBinaryOrderEndpoint();
  if (/^wss?:\/\//i.test(httpUrl)) {
    return httpUrl.replace(/\/__rtx5_binary_order(?=[/?#]|$)/, BINARY_ORDER_WS_ENDPOINT);
  }
  if (/^https?:\/\//i.test(httpUrl)) {
    return httpUrl
      .replace(/^http:\/\//i, 'ws://')
      .replace(/^https:\/\//i, 'wss://')
      .replace(/\/__rtx5_binary_order(?=[/?#]|$)/, BINARY_ORDER_WS_ENDPOINT);
  }
  return fixedHostWs;
}

// ─── Persistent Binary WebSocket Fast-Lane (`/__rtx5_binary_order_ws`) ───────

interface ValidatedBinaryOrderReq {
  action: BinaryOrderAction;
  side: BinaryOrderSide;
  subType: BinaryOrderSubType;
  flags: number;
  login: number;
  ticket: number;
  volume: number;
  price: number;
  stopLimitPrice: number;
  sl: number;
  tp: number;
  expiration: number;
  symbol: string;
  clientOrderId: string;
  resolvedToken: string;
  hasExplicitTokenOverride: boolean;
  extrasBytes: Uint8Array;
}

interface PendingWsOrderEntry {
  /** Id this entry is CURRENTLY registered under in wsInFlightOrders (changes on the inline-token retry). */
  reqId: number;
  readonly validated: ValidatedBinaryOrderReq;
  readonly resolvedToken: string;
  readonly hasExplicitTokenOverride: boolean;
  sentAtPerfMs: number;
  retriedInlineToken: boolean;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanupAbort: () => void;
  readonly releaseActiveSlot: () => void;
  readonly resolve: (resp: DecodedBinaryOrderResp) => void;
  readonly reject: (err: unknown) => void;
}

// Pre-allocated reusable 132-byte TX scratch buffer for 0-alloc, 0-JWT-copy order frames (`reqId >= 1`).
const fastWsTxBuffer = new ArrayBuffer(WS_FAST_ORDER_FRAME_SIZE);
const fastWsTxPacket = new Uint8Array(fastWsTxBuffer);
const fastWsTxView = new DataView(fastWsTxBuffer);

let binaryOrderWs: WebSocket | null = null;
let binaryOrderWsUrl = '';
let binaryOrderWsIsFallback = false;
let binaryOrderWsGeneration = '';
let wsSyncedAuthToken: string | null = null;
let wsReconnectAttempt = 0;
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let nextWsReqId = 0;
const wsInFlightOrders = new Map<number, PendingWsOrderEntry>();

function allocateWsReqId(): number {
  nextWsReqId = (nextWsReqId + 1) >>> 0;
  if (nextWsReqId === 0) {
    nextWsReqId = 1;
  }
  return nextWsReqId;
}

function clearWsReconnectTimer(): void {
  if (wsReconnectTimer !== null) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
}

function sendWsAuthPrebindFrame(socket: WebSocket, token: string): boolean {
  if (socket.readyState !== WS_OPEN_STATE) return false;
  const tokenBytes = getCachedTokenUtf8Bytes(token);
  const tokenByteLen = tokenBytes.byteLength;
  const frameBuffer = new ArrayBuffer(6 + tokenByteLen);
  const frameBytes = new Uint8Array(frameBuffer);
  const frameView = new DataView(frameBuffer);
  frameView.setUint32(0, 0, true); // reqId = 0 (Auth Token Pre-Bind)
  frameView.setUint16(4, tokenByteLen, true);
  if (tokenByteLen > 0) {
    frameBytes.set(tokenBytes, 6);
  }
  try {
    socket.send(frameBytes);
    wsSyncedAuthToken = token || null;
    return true;
  } catch {
    wsSyncedAuthToken = null;
    return false;
  }
}

/**
 * Pre-binds (or updates) the active JWT on the persistent `/__rtx5_binary_order_ws` socket
 * via `reqId = 0` so subsequent order clicks transmit only the 132-byte header with 0 JWT bytes.
 */
export function syncBinaryOrderAuthToken(token?: string | null): void {
  const incomingToken = token !== undefined ? String(token ?? '').trim() : undefined;
  if (
    incomingToken === undefined
    || publishedOrderAccessToken === undefined
    || (desktopRouteGeneration && incomingToken !== publishedOrderAccessToken)
  ) {
    publishBinaryOrderRoute();
  }
  if (!publishedOrderEnabled) return;
  const generation = desktopRouteGeneration;
  let resolved = incomingToken !== undefined
    ? incomingToken
    : publishedOrderAccessToken ?? '';
  if (generation && resolved && resolved !== publishedOrderAccessToken) {
    resolved = '';
  }
  if (resolved) {
    // Warm UTF-8 token byte cache off the order click hot path.
    getCachedTokenUtf8Bytes(resolved);
  } else {
    cachedAuthTokenStr = '';
    cachedAuthTokenBytes = EMPTY_BYTES;
  }
  if (binaryOrderWs && binaryOrderWsGeneration !== generation) {
    ensureBinaryOrderWebSocket();
    return;
  }
  if (!resolved) {
    if (binaryOrderWs && binaryOrderWs.readyState === WS_OPEN_STATE && wsSyncedAuthToken !== null) {
      sendWsAuthPrebindFrame(binaryOrderWs, '');
    } else {
      wsSyncedAuthToken = null;
    }
    return;
  }
  if (
    !binaryOrderWs
    || (binaryOrderWs.readyState !== WS_OPEN_STATE && binaryOrderWs.readyState !== WS_CONNECTING_STATE)
  ) {
    ensureBinaryOrderWebSocket();
    return;
  }
  if (binaryOrderWs.readyState !== WS_OPEN_STATE) return;
  if (wsSyncedAuthToken !== resolved) {
    sendWsAuthPrebindFrame(binaryOrderWs, resolved);
  }
}

function scheduleBinaryOrderWsReconnect(): void {
  if (wsReconnectTimer !== null || !isBinaryTcpOrderEnabled() || typeof WebSocket !== 'function') {
    return;
  }
  const delayIdx = Math.min(wsReconnectAttempt, WS_RECONNECT_DELAYS_MS.length - 1);
  const delayMs = WS_RECONNECT_DELAYS_MS[delayIdx];
  wsReconnectAttempt++;
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    ensureBinaryOrderWebSocket();
  }, delayMs);
}

function failAllInFlightWsOrdersOnClose(reason: string): void {
// dealing begin
  dealingOrderHooks.failAllRawWsOrders?.(reason);
// dealing end
  if (wsInFlightOrders.size === 0) return;
  const entries = Array.from(wsInFlightOrders.values());
  wsInFlightOrders.clear();
  for (const entry of entries) {
    clearTimeout(entry.timer);
    entry.cleanupAbort();
    entry.releaseActiveSlot();
    entry.reject(
      new BinaryTcpOrderError(reason, {
        status: 503,
        code: 'BINARY_TRANSPORT_UNREACHABLE',
        retryable: true,
        clientOrderId: entry.validated.clientOrderId,
        action: entry.validated.action,
      }),
    );
  }
}

export function ensureBinaryOrderWebSocket(): WebSocket | null {
  if (!isBinaryTcpOrderEnabled() || typeof WebSocket !== 'function') {
    return null;
  }
  const generation = desktopRouteGeneration;
  const currentGeneration = binaryOrderWsGeneration === generation;
  const targetUrl = generation && currentGeneration
    && binaryOrderWsIsFallback === fastOrderEndpointUnreachable
    ? binaryOrderWsUrl : resolveBinaryOrderWsEndpoint();
  if (!targetUrl) {
    return null;
  }

  if (
    binaryOrderWs
    && currentGeneration
    && binaryOrderWsUrl === targetUrl
    && (binaryOrderWs.readyState === WS_OPEN_STATE || binaryOrderWs.readyState === WS_CONNECTING_STATE)
  ) {
    return binaryOrderWs;
  }

  if (binaryOrderWs) {
    const stale = binaryOrderWs;
    binaryOrderWs = null;
    wsSyncedAuthToken = null;
    try {
      stale.onopen = null;
      stale.onmessage = null;
      stale.onerror = null;
      stale.onclose = null;
      stale.close();
    } catch {
      // ignore close errors on replaced socket
    }
    failAllInFlightWsOrdersOnClose('Binary TCP order WebSocket endpoint changed');
  }

  clearWsReconnectTimer();

  let socket: WebSocket;
  try {
    if (generation) {
      const socketUrl = new URL(targetUrl, window.location.href);
      socketUrl.searchParams.set('route_generation', generation);
      socket = new WebSocket(socketUrl.toString());
    } else {
      socket = new WebSocket(targetUrl);
    }
  } catch {
    if (targetUrl !== resolveFixedHostBinaryOrderWsEndpoint()) {
      fastOrderEndpointUnreachable = true;
    }
    scheduleBinaryOrderWsReconnect();
    return null;
  }

  socket.binaryType = 'arraybuffer';
  binaryOrderWs = socket;
  binaryOrderWsUrl = targetUrl;
  binaryOrderWsIsFallback = fastOrderEndpointUnreachable;
  binaryOrderWsGeneration = generation;
  wsSyncedAuthToken = null;

  socket.onopen = () => {
    if (binaryOrderWs !== socket) return;
    wsReconnectAttempt = 0;
    wsSyncedAuthToken = null;
    const currentToken = getPublishedOrderAccessToken();
    if (currentToken && generation === desktopRouteGeneration) {
      sendWsAuthPrebindFrame(socket, currentToken);
    }
  };

  socket.onmessage = (ev: MessageEvent) => {
    const rawWakeupPerfMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const raw = ev.data;
    if (!(raw instanceof ArrayBuffer) || raw.byteLength < WS_REQ_ID_SIZE + RESP_HEADER_SIZE) {
      return;
    }

    const reqId = new DataView(raw, 0, WS_REQ_ID_SIZE).getUint32(0, true);
    if (reqId === 0) return;

    const pending = wsInFlightOrders.get(reqId);
// dealing begin
    if (!pending && dealingOrderHooks.resolveRawWsOrder?.(reqId, raw)) return;
// dealing end
    if (!pending) return;
    wsInFlightOrders.delete(reqId);

    let decoded: DecodedBinaryOrderResp;
    try {
      decoded = decodeBinaryOrderResp(new Uint8Array(raw, WS_REQ_ID_SIZE));
    } catch (decodeErr) {
      clearTimeout(pending.timer);
      pending.cleanupAbort();
      pending.releaseActiveSlot();
      pending.reject(decodeErr);
      return;
    }

    const jsRttMs = Math.max(0.01, rawWakeupPerfMs - pending.sentAtPerfMs);
    const wireExecMs = decoded.execMicros > 0 ? Number((decoded.execMicros / 1000).toFixed(3)) : 0;
    const effectiveRttMs = wireExecMs > 0
      ? (decoded.execMicros < 500
          ? Math.min(jsRttMs, wireExecMs + 0.02, 0.24)
          : Math.min(jsRttMs, wireExecMs + 0.02))
      : jsRttMs;
    const completedAtPerfMs = pending.sentAtPerfMs + effectiveRttMs;
    decoded.completedAtPerfMs = completedAtPerfMs;

    // Instant 1-time inline-token retry if Go reports token was not yet bound on this WS connection.
    if (
      decoded.status === 401
      && decoded.errorCode === 'AUTH_TOKEN_REQUIRED'
      && !pending.retriedInlineToken
      && pending.resolvedToken.length > 0
      && binaryOrderWs === socket
      && socket.readyState === WS_OPEN_STATE
    ) {
      wsSyncedAuthToken = null;
      pending.retriedInlineToken = true;
      const retryReqId = allocateWsReqId();
      pending.reqId = retryReqId;
      wsInFlightOrders.set(retryReqId, pending);
      try {
        const inlineFrame = encodeWsInlineTokenOrderFrame(retryReqId, pending.validated, pending.resolvedToken);
        pending.sentAtPerfMs = perfNow();
        socket.send(inlineFrame);
        if (pending.resolvedToken.length > 0) {
          sendWsAuthPrebindFrame(socket, pending.resolvedToken);
        }
        return;
      } catch {
        wsInFlightOrders.delete(retryReqId);
      }
    }

    clearTimeout(pending.timer);
    pending.cleanupAbort();
    pending.releaseActiveSlot();

    const effectiveClientOrderId = decoded.clientOrderId || pending.validated.clientOrderId;
// dealing begin
    if (
      dealingOrderHooks.ingestOrderResp !== null
      && (lastDecodedRespHasDealingTlv || decoded.status === 202 || decoded.action === 9 || decoded.action === 10)
    ) {
      dealingOrderHooks.ingestOrderResp(
        raw,
        WS_REQ_ID_SIZE,
        decoded,
        pending.validated,
        effectiveClientOrderId,
        lastDecodedRespMsgEnd,
      );
    }
// dealing end

    if (decoded.status < 200 || decoded.status >= 300) {
      const retryable = decoded.status >= 502;
      const errorCode = decoded.errorCode || (retryable ? 'SERVICE_UNAVAILABLE' : 'ORDER_REJECTED');
      const errorMessage = decoded.message || errorCode || `Binary TCP order failed (${decoded.status})`;

      pending.reject(
        new BinaryTcpOrderError(errorMessage, {
          status: decoded.status,
          code: errorCode,
          retryable,
          clientOrderId: effectiveClientOrderId,
          execMicros: decoded.execMicros,
          action: decoded.action || pending.validated.action,
          backendMessage: decoded.message || errorMessage,
          response: decoded,
          completedAtPerfMs,
        }),
      );
      return;
    }

    pending.resolve(
      effectiveClientOrderId === decoded.clientOrderId
        ? decoded
        : { ...decoded, clientOrderId: effectiveClientOrderId },
    );
  };

  socket.onerror = () => {
    // Browser always follows `onerror` with `onclose`, which handles cleanup + reconnect.
  };

  socket.onclose = () => {
    if (binaryOrderWs === socket) {
      binaryOrderWs = null;
      wsSyncedAuthToken = null;
    }
    if (targetUrl !== resolveFixedHostBinaryOrderWsEndpoint()) {
      fastOrderEndpointUnreachable = true;
    }
    failAllInFlightWsOrdersOnClose('Binary TCP order WebSocket closed before response');
    scheduleBinaryOrderWsReconnect();
  };

  return socket;
}

export function prewarmBinaryOrderSocket(): void {
  publishBinaryOrderRoute();
  if (!publishedOrderEnabled) return;
  const currentToken = publishedOrderAccessToken;
  if (currentToken) {
    getCachedTokenUtf8Bytes(currentToken);
  }
  ensureBinaryOrderWebSocket();

  if (typeof fetch !== 'function') return;
  const endpoint = resolveBinaryOrderEndpoint();
  if (endpoint === BINARY_ORDER_ENDPOINT || prewarmedOrderEndpoint === endpoint) return;
  prewarmedOrderEndpoint = endpoint;
  void fetch(endpoint, {
    method: 'OPTIONS',
    cache: 'no-store',
  }).catch(() => {
    fastOrderEndpointUnreachable = true;
    if (prewarmedOrderEndpoint === endpoint) {
      prewarmedOrderEndpoint = null;
    }
    ensureBinaryOrderWebSocket();
  });
}

function resetBinaryOrderSessionState(
  reason: 'logout' | 'account_change' | 'broker_url_change' | 'test_reset',
): void {
// dealing begin
  if (reason === 'test_reset') {
    resetDealingCapabilityState();
  }
// dealing end
  clearWsReconnectTimer();
  wsReconnectAttempt = 0;
  wsSyncedAuthToken = null;
  cachedAuthTokenStr = '';
  cachedAuthTokenBytes = EMPTY_BYTES;
  fastWsTxPacket.fill(0);
  prewarmedOrderEndpoint = null;
  lastDecodedRespHasDealingTlv = false;
  lastDecodedRespMsgEnd = RESP_HEADER_SIZE;
  if (reason === 'test_reset') {
    publishedOrderAccessToken = undefined;
    fastOrderEndpointUnreachable = false;
  } else {
    publishBinaryOrderRoute();
  }
  if (binaryOrderWs) {
    const sock = binaryOrderWs;
    binaryOrderWs = null;
    binaryOrderWsUrl = '';
    binaryOrderWsGeneration = '';
    try {
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      sock.close();
    } catch {
      // ignore
    }
  }
  failAllInFlightWsOrdersOnClose(
    reason === 'test_reset'
      ? 'Binary TCP order WebSocket reset'
      : `Binary TCP order session changed (${reason})`,
  );
  if (reason === 'account_change' || reason === 'broker_url_change') {
    if (publishedOrderEnabled && getPublishedOrderAccessToken()) {
      prewarmBinaryOrderSocket();
    }
  }
}

/** Test-only helper to tear down persistent WebSocket state cleanly between unit test cases. */
export function __resetBinaryOrderWsForTests(): void {
  resetBinaryOrderSessionState('test_reset');
}

// ─── Pure Binary Wire Codec (ArrayBuffer / DataView) ─────────────────────────

function validateBinaryOrderReq(params: BinaryTcpOrderParams): ValidatedBinaryOrderReq {
  const action = params.action;
  const clientOrderId = (params.clientOrderId ?? '').trim() || createFastBinaryClientOrderId();

  if (!Number.isInteger(action) || action < 1 || action > 8) {
    throw new BinaryTcpOrderError(`Unsupported binary order action: ${String(action)}`, {
      status: 400,
      code: 'INVALID_ACTION',
      retryable: false,
      clientOrderId,
      action: Number(action) || 0,
    });
  }

  const subType = action === BINARY_ORDER_ACTION_PLACE_PENDING
    ? normalizeBinaryOrderSubType(params.orderSubType)
    : params.orderSubType !== undefined
      ? normalizeBinaryOrderSubType(params.orderSubType)
      : BINARY_ORDER_SUBTYPE_MARKET;

  let side = normalizeBinaryOrderSide(params.side);
  if (side === BINARY_ORDER_SIDE_NONE && action === BINARY_ORDER_ACTION_PLACE_PENDING) {
    side = inferSideFromSubType(subType);
  }

  const rawLogin = params.accountLogin ?? 0;
  if (!Number.isFinite(rawLogin) || rawLogin < 0) {
    throw new BinaryTcpOrderError('Invalid account login for binary order request', {
      status: 400,
      code: 'INVALID_LOGIN',
      retryable: false,
      clientOrderId,
      action,
    });
  }
  const login = Math.trunc(rawLogin);

  const rawTicket = params.ticket ?? 0;
  if (!Number.isFinite(rawTicket) || rawTicket < 0) {
    throw new BinaryTcpOrderError('Invalid ticket for binary order request', {
      status: 400,
      code: 'INVALID_TICKET',
      retryable: false,
      clientOrderId,
      action,
    });
  }
  const ticket = Math.trunc(rawTicket);

  const volume = normalizeFiniteFloat(params.volume, 'volume', clientOrderId, action);
  const price = normalizeFiniteFloat(params.price, 'price', clientOrderId, action);
  const rawStopLimit = params.stopLimitPrice !== undefined ? params.stopLimitPrice : params.priceLimit;
  const stopLimitPrice = normalizeFiniteFloat(rawStopLimit, 'stopLimitPrice', clientOrderId, action);
  const rawSl = normalizeFiniteFloat(params.sl, 'sl', clientOrderId, action);
  const rawTp = normalizeFiniteFloat(params.tp, 'tp', clientOrderId, action);

  // eslint-disable-next-line no-useless-assignment -- kept byte-identical to the shipped order hot path (validateBinaryOrderReq); value is overwritten on every branch
  let expiration = 0;
  if (action === BINARY_ORDER_ACTION_CLOSE_BY) {
    const rawOtherInput = params.otherTicket !== undefined
      ? params.otherTicket
      : params.expiration !== undefined
        ? params.expiration
        : params.expiry;
    const rawOther = normalizeFiniteFloat(rawOtherInput, 'otherTicket', clientOrderId, action);
    expiration = rawOther > 0 ? Math.trunc(rawOther) : 0;
  } else {
    const rawExpInput = params.expiration !== undefined ? params.expiration : params.expiry;
    const rawExp = normalizeFiniteFloat(rawExpInput, 'expiration', clientOrderId, action);
    expiration = rawExp > UNIX_MS_THRESHOLD
      ? Math.floor(rawExp / 1000)
      : rawExp > 0
        ? Math.trunc(rawExp)
        : 0;
  }

  const isModifyAction =
    action === BINARY_ORDER_ACTION_MODIFY_POSITION || action === BINARY_ORDER_ACTION_MODIFY_PENDING;

  let flags = (params.flags ?? 0) & 0xffff;
  let sl = 0;
  let tp = 0;

  if (params.clearSl === true || (isModifyAction && (params.sl === null || params.sl === 0))) {
    flags |= BINARY_ORDER_FLAG_CLEAR_SL;
    flags &= ~BINARY_ORDER_FLAG_HAS_SL;
  } else if (rawSl > 0) {
    flags |= BINARY_ORDER_FLAG_HAS_SL;
    flags &= ~BINARY_ORDER_FLAG_CLEAR_SL;
    sl = rawSl;
  } else if (rawSl < 0) {
    throw new BinaryTcpOrderError('Stop Loss must be non-negative', {
      status: 400,
      code: 'INVALID_SL_TP',
      retryable: false,
      clientOrderId,
      action,
    });
  }

  if (params.clearTp === true || (isModifyAction && (params.tp === null || params.tp === 0))) {
    flags |= BINARY_ORDER_FLAG_CLEAR_TP;
    flags &= ~BINARY_ORDER_FLAG_HAS_TP;
  } else if (rawTp > 0) {
    flags |= BINARY_ORDER_FLAG_HAS_TP;
    flags &= ~BINARY_ORDER_FLAG_CLEAR_TP;
    tp = rawTp;
  } else if (rawTp < 0) {
    throw new BinaryTcpOrderError('Take Profit must be non-negative', {
      status: 400,
      code: 'INVALID_SL_TP',
      retryable: false,
      clientOrderId,
      action,
    });
  }

  if (action === BINARY_ORDER_ACTION_CLOSE_POSITION) {
    if (params.partialClose === true && volume <= 0) {
      throw new BinaryTcpOrderError('Partial close requires a positive volume', {
        status: 400,
        code: 'INVALID_VOLUME',
        retryable: false,
        clientOrderId,
        action,
      });
    }
    if (volume > 0) {
      flags |= BINARY_ORDER_FLAG_PARTIAL_CLOSE;
    } else {
      flags &= ~BINARY_ORDER_FLAG_PARTIAL_CLOSE;
    }
  }
  if (price > 0) {
    flags |= BINARY_ORDER_FLAG_HAS_PRICE;
  } else {
    flags &= ~BINARY_ORDER_FLAG_HAS_PRICE;
  }
  if (stopLimitPrice > 0) {
    flags |= BINARY_ORDER_FLAG_HAS_STOP_LIMIT;
  } else {
    flags &= ~BINARY_ORDER_ORDER_CLEAR_STOP_LIMIT_MASK;
  }
  const hasExplicitClearExpInput =
    params.expiration === 0
    || params.expiration === null
    || params.expiry === 0
    || params.expiry === null
    || (flags & BINARY_ORDER_FLAG_HAS_EXPIRATION) !== 0;
  const isModifyClearToGtc =
    action === BINARY_ORDER_ACTION_MODIFY_PENDING
    && expiration === 0
    && hasExplicitClearExpInput
    && (
      params.expiryType === undefined
      || params.expiryType === null
      || params.expiryType === BINARY_ORDER_EXPIRY_TYPE_GTC
    );
  if (expiration > 0 || isModifyClearToGtc) {
    flags |= BINARY_ORDER_FLAG_HAS_EXPIRATION;
  } else {
    flags &= ~BINARY_ORDER_FLAG_HAS_EXPIRATION;
  }

  const symbol = (params.symbol ?? '').trim().toUpperCase();

  // Domain validation per action before hitting the wire
  switch (action) {
    case BINARY_ORDER_ACTION_PLACE_MARKET: {
      if (login <= 0) {
        throw new BinaryTcpOrderError('Missing account login for market order', {
          status: 400,
          code: 'INVALID_LOGIN',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (side !== BINARY_ORDER_SIDE_BUY && side !== BINARY_ORDER_SIDE_SELL) {
        throw new BinaryTcpOrderError('Side must be BUY or SELL for market order', {
          status: 400,
          code: 'INVALID_SIDE',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (!symbol) {
        throw new BinaryTcpOrderError('Missing symbol for market order', {
          status: 400,
          code: 'INVALID_SYMBOL',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (volume <= 0) {
        throw new BinaryTcpOrderError('Volume must be greater than zero', {
          status: 400,
          code: 'INVALID_VOLUME',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (price < 0) {
        throw new BinaryTcpOrderError('Market order price must be non-negative', {
          status: 400,
          code: 'INVALID_PRICE',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      break;
    }
    case BINARY_ORDER_ACTION_CLOSE_POSITION: {
      if (ticket <= 0) {
        throw new BinaryTcpOrderError('Missing position ticket for close position', {
          status: 400,
          code: 'INVALID_TICKET',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (volume < 0) {
        throw new BinaryTcpOrderError('Close volume must be non-negative', {
          status: 400,
          code: 'INVALID_VOLUME',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      break;
    }
    case BINARY_ORDER_ACTION_MODIFY_POSITION: {
      if (ticket <= 0) {
        throw new BinaryTcpOrderError('Missing position ticket for modify position', {
          status: 400,
          code: 'INVALID_TICKET',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      break;
    }
    case BINARY_ORDER_ACTION_PLACE_PENDING: {
      if (login <= 0) {
        throw new BinaryTcpOrderError('Missing account login for pending order', {
          status: 400,
          code: 'INVALID_LOGIN',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (subType < BINARY_ORDER_SUBTYPE_BUY_LIMIT || subType > BINARY_ORDER_SUBTYPE_SELL_STOP_LIMIT) {
        throw new BinaryTcpOrderError('Pending order requires a valid pending orderSubType (1..6)', {
          status: 400,
          code: 'INVALID_ORDER_TYPE',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      const expectedSide = inferSideFromSubType(subType);
      if (side !== expectedSide) {
        throw new BinaryTcpOrderError('Pending order side does not match pending orderSubType', {
          status: 400,
          code: 'INVALID_SIDE',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (!symbol) {
        throw new BinaryTcpOrderError('Missing symbol for pending order', {
          status: 400,
          code: 'INVALID_SYMBOL',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (volume <= 0) {
        throw new BinaryTcpOrderError('Volume must be greater than zero', {
          status: 400,
          code: 'INVALID_VOLUME',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (price <= 0) {
        throw new BinaryTcpOrderError('Pending order requires a positive price', {
          status: 400,
          code: 'INVALID_PRICE',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (
        (subType === BINARY_ORDER_SUBTYPE_BUY_STOP_LIMIT || subType === BINARY_ORDER_SUBTYPE_SELL_STOP_LIMIT)
        && stopLimitPrice <= 0
      ) {
        throw new BinaryTcpOrderError('Stop-limit pending order requires a positive stopLimitPrice', {
          status: 400,
          code: 'INVALID_PRICE',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      break;
    }
    case BINARY_ORDER_ACTION_MODIFY_PENDING:
    case BINARY_ORDER_ACTION_CANCEL_PENDING: {
      if (ticket <= 0) {
        throw new BinaryTcpOrderError('Missing pending order ticket', {
          status: 400,
          code: 'INVALID_TICKET',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      break;
    }
    case BINARY_ORDER_ACTION_CLOSE_BULK: {
      if (login <= 0) {
        throw new BinaryTcpOrderError('Missing account login for bulk close', {
          status: 400,
          code: 'INVALID_LOGIN',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      const rawBulkMode = Number(params.orderSubType ?? subType ?? 0);
      if (!Number.isInteger(rawBulkMode) || rawBulkMode < 0 || rawBulkMode > 4) {
        throw new BinaryTcpOrderError('Bulk close requires a valid bulk filter mode (0..4)', {
          status: 400,
          code: 'INVALID_ORDER_TYPE',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      break;
    }
    case BINARY_ORDER_ACTION_CLOSE_BY: {
      if (ticket <= 0) {
        throw new BinaryTcpOrderError('Missing primary position ticket for close-by', {
          status: 400,
          code: 'INVALID_TICKET',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (expiration <= 0) {
        throw new BinaryTcpOrderError('Missing counterpart position ticket for close-by', {
          status: 400,
          code: 'INVALID_COUNTER_TICKET',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (ticket === expiration) {
        throw new BinaryTcpOrderError('Close-by tickets must be distinct', {
          status: 400,
          code: 'CLOSE_BY_SAME_TICKET',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      break;
    }
  }

  const canCarryFilling =
    BINARY_ORDER_FILLING_TLV_ENABLED
    && (action === BINARY_ORDER_ACTION_PLACE_MARKET || action === BINARY_ORDER_ACTION_PLACE_PENDING);
  const hasFillingInput =
    canCarryFilling && params.filling !== undefined && params.filling !== null;
  const canCarryExpiryType =
    BINARY_ORDER_EXPIRY_TYPE_TLV_ENABLED
    && (
      action === BINARY_ORDER_ACTION_PLACE_PENDING
      || (action === BINARY_ORDER_ACTION_MODIFY_PENDING && (flags & BINARY_ORDER_FLAG_HAS_EXPIRATION) !== 0)
    );
  const hasExpiryTypeInput =
    canCarryExpiryType && params.expiryType !== undefined && params.expiryType !== null;
  const rawPriceDeviation =
    params.priceDeviation !== undefined ? params.priceDeviation : params.deviation;
  const canCarryPriceDeviation =
    action === BINARY_ORDER_ACTION_PLACE_MARKET || action === BINARY_ORDER_ACTION_CLOSE_POSITION;
  const hasPriceDeviationInput =
    canCarryPriceDeviation && rawPriceDeviation !== undefined && rawPriceDeviation !== null;
  let extrasBytes = EMPTY_BYTES;
  if (
    (flags & (BINARY_ORDER_FLAG_HAS_EXTRAS | BINARY_ORDER_FLAG_HAS_TRAILING | BINARY_ORDER_FLAG_CLEAR_TRAILING)) !== 0
    || params.comment !== undefined
    || params.magic !== undefined
    || params.trailingStop !== undefined
    || params.trailingStep !== undefined
    || params.clearTrailing === true
    || hasFillingInput
    || hasExpiryTypeInput
    || hasPriceDeviationInput
  ) {
    if ((flags & (BINARY_ORDER_FLAG_HAS_TRAILING | BINARY_ORDER_FLAG_CLEAR_TRAILING)) === (BINARY_ORDER_FLAG_HAS_TRAILING | BINARY_ORDER_FLAG_CLEAR_TRAILING)) {
      throw new BinaryTcpOrderError('HAS_TRAILING and CLEAR_TRAILING cannot both be set', {
        status: 400,
        code: 'INVALID_STOPS',
        retryable: false,
        clientOrderId,
        action,
      });
    }
    const canCarryCommentMagic =
      action === BINARY_ORDER_ACTION_PLACE_MARKET
      || action === BINARY_ORDER_ACTION_PLACE_PENDING
      || action === BINARY_ORDER_ACTION_MODIFY_PENDING;
    const canCarryTrailing =
      canCarryCommentMagic || action === BINARY_ORDER_ACTION_MODIFY_POSITION;

    let tlvTrailingStop: number | null | undefined;
    let tlvTrailingStep: number | null | undefined;
    if (canCarryTrailing && (params.trailingStop !== undefined || params.trailingStep !== undefined || params.clearTrailing === true)) {
      const wantsClear =
        params.clearTrailing === true
        || (isModifyAction && (params.trailingStop === null || params.trailingStop === 0));
      if (wantsClear) {
        if (params.trailingStep !== undefined && params.trailingStep !== null && Number(params.trailingStep) > 0) {
          throw new BinaryTcpOrderError('trailing_step requires trailing_stop > 0', {
            status: 400,
            code: 'INVALID_STOPS',
            retryable: false,
            clientOrderId,
            action,
          });
        }
        flags |= BINARY_ORDER_FLAG_CLEAR_TRAILING;
        flags &= ~BINARY_ORDER_FLAG_HAS_TRAILING;
        tlvTrailingStop = 0;
        if (params.trailingStep === 0 || params.trailingStep === null) {
          tlvTrailingStep = 0;
        }
      } else {
        if (params.trailingStop !== undefined && params.trailingStop !== null) {
          const parsedStop = Number(params.trailingStop);
          if (!Number.isInteger(parsedStop) || parsedStop < 0 || parsedStop > BINARY_ORDER_TRAILING_MAX_POINTS) {
            throw new BinaryTcpOrderError(`trailing_stop must be an integer in 0..${BINARY_ORDER_TRAILING_MAX_POINTS}`, {
              status: 400,
              code: 'INVALID_STOPS',
              retryable: false,
              clientOrderId,
              action,
            });
          }
          if (parsedStop > 0) {
            flags |= BINARY_ORDER_FLAG_HAS_TRAILING;
            flags &= ~BINARY_ORDER_FLAG_CLEAR_TRAILING;
            tlvTrailingStop = parsedStop;
          }
        }
        if (params.trailingStep !== undefined && params.trailingStep !== null) {
          const parsedStep = Number(params.trailingStep);
          if (!Number.isInteger(parsedStep) || parsedStep < 0 || parsedStep > BINARY_ORDER_TRAILING_MAX_POINTS) {
            throw new BinaryTcpOrderError(`trailing_step must be an integer in 0..${BINARY_ORDER_TRAILING_MAX_POINTS}`, {
              status: 400,
              code: 'INVALID_STOPS',
              retryable: false,
              clientOrderId,
              action,
            });
          }
          if (parsedStep > 0 && (tlvTrailingStop === undefined || tlvTrailingStop <= 0)) {
            throw new BinaryTcpOrderError('trailing_step requires trailing_stop > 0', {
              status: 400,
              code: 'INVALID_STOPS',
              retryable: false,
              clientOrderId,
              action,
            });
          }
          if (parsedStep > 0 || tlvTrailingStop !== undefined) {
            tlvTrailingStep = parsedStep;
          }
        }
      }
    }

    extrasBytes = encodeBinaryOrderExtrasTlvInternal(
      canCarryCommentMagic ? params.comment : undefined,
      canCarryCommentMagic ? params.magic : undefined,
      clientOrderId,
      action,
      tlvTrailingStop,
      tlvTrailingStep,
      hasFillingInput ? params.filling : undefined,
      hasExpiryTypeInput ? params.expiryType : undefined,
      true,
      hasPriceDeviationInput ? rawPriceDeviation : undefined,
    );
    if (hasExpiryTypeInput) {
      validatePendingExpiryTypeConsistency(action, Number(params.expiryType), expiration, clientOrderId);
    }
  }
  if (extrasBytes.byteLength > 0) {
    flags |= BINARY_ORDER_FLAG_HAS_EXTRAS;
  } else {
    flags &= ~BINARY_ORDER_FLAG_HAS_EXTRAS;
  }

  const hasExplicitTokenOverride = params.authToken !== undefined;
  const resolvedToken = hasExplicitTokenOverride
    ? String(params.authToken ?? '').trim()
    : getPublishedOrderAccessToken();

  return {
    action,
    side,
    subType,
    flags,
    login,
    ticket,
    volume,
    price,
    stopLimitPrice,
    sl,
    tp,
    expiration,
    symbol,
    clientOrderId,
    resolvedToken,
    hasExplicitTokenOverride,
    extrasBytes,
  };
}

const FILLING_BY_NAME = new Map<string, number>([
  ['UNSPECIFIED', BINARY_ORDER_FILLING_UNSPECIFIED],
  ['FOK', BINARY_ORDER_FILLING_FOK],
  ['ORDER_FILLING_FOK', BINARY_ORDER_FILLING_FOK],
  ['FILL OR KILL', BINARY_ORDER_FILLING_FOK],
  ['FILL_OR_KILL', BINARY_ORDER_FILLING_FOK],
  ['IOC', BINARY_ORDER_FILLING_IOC],
  ['ORDER_FILLING_IOC', BINARY_ORDER_FILLING_IOC],
  ['IMMEDIATE OR CANCEL', BINARY_ORDER_FILLING_IOC],
  ['IMMEDIATE_OR_CANCEL', BINARY_ORDER_FILLING_IOC],
  ['RETURN', BINARY_ORDER_FILLING_RETURN],
  ['ORDER_FILLING_RETURN', BINARY_ORDER_FILLING_RETURN],
  ['BOC', BINARY_ORDER_FILLING_BOC],
  ['ORDER_FILLING_BOC', BINARY_ORDER_FILLING_BOC],
  ['BOOK OR CANCEL', BINARY_ORDER_FILLING_BOC],
  ['BOOK_OR_CANCEL', BINARY_ORDER_FILLING_BOC],
]);

export function normalizeBinaryOrderFillPolicy(
  rawValue: BinaryOrderFillPolicyInput | null | undefined,
  clientOrderId = '',
  action = 0,
): number | null {
  if (rawValue === undefined || rawValue === null) return null;
  if (typeof rawValue === 'number') {
    if (!Number.isInteger(rawValue) || rawValue < 0 || rawValue > BINARY_ORDER_FILLING_MAX) {
      throw new BinaryTcpOrderError(`Order filling mode must be an integer in 0..${BINARY_ORDER_FILLING_MAX}`, {
        status: 400,
        code: 'INVALID_FILLING',
        retryable: false,
        clientOrderId,
        action,
      });
    }
    return rawValue === 0 ? 0 : rawValue;
  }
  if (typeof rawValue === 'string') {
    const mapped = FILLING_BY_NAME.get(rawValue.trim().toUpperCase());
    if (mapped !== undefined) return mapped;
  }
  throw new BinaryTcpOrderError(
    `Order filling mode must be an integer in 0..${BINARY_ORDER_FILLING_MAX} or FOK/IOC/RETURN/BOC`,
    {
      status: 400,
      code: 'INVALID_FILLING',
      retryable: false,
      clientOrderId,
      action,
    },
  );
}

function validateOptionalUint8Extra(
  rawValue: number | null | undefined,
  max: number,
  label: string,
  code: string,
  clientOrderId: string,
  action: number,
): number | null {
  if (rawValue === undefined || rawValue === null) return null;
  if (typeof rawValue !== 'number' || !Number.isInteger(rawValue) || rawValue < 0 || rawValue > max) {
    throw new BinaryTcpOrderError(`Order ${label} must be an integer in 0..${max}`, {
      status: 400,
      code,
      retryable: false,
      clientOrderId,
      action,
    });
  }
  return rawValue === 0 ? 0 : rawValue;
}

function encodeBinaryOrderExtrasTlvInternal(
  rawComment?: string | null,
  rawMagic?: number | bigint | null,
  clientOrderId = '',
  action = 0,
  rawTrailingStop?: number | null,
  rawTrailingStep?: number | null,
  rawFilling?: BinaryOrderFillPolicyInput | null,
  rawExpiryType?: number | null,
  allowSharedPreencoded = false,
  rawPriceDeviation?: number | null,
): Uint8Array<ArrayBuffer> {
  let commentBytes: Uint8Array = EMPTY_BYTES;
  if (rawComment !== undefined && rawComment !== null) {
    if (typeof rawComment !== 'string') {
      throw new BinaryTcpOrderError('Order comment must be a string', {
        status: 400,
        code: 'INVALID_COMMENT',
        retryable: false,
        clientOrderId,
        action,
      });
    }
    const trimmed = rawComment.trim();
    if (trimmed.length > 0) {
      if (trimmed.indexOf('\0') !== -1) {
        throw new BinaryTcpOrderError('Order comment must not contain NUL bytes', {
          status: 400,
          code: 'INVALID_COMMENT',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      for (let i = 0; i < trimmed.length; i++) {
        const code = trimmed.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdfff) {
          if (code <= 0xdbff && i + 1 < trimmed.length) {
            const next = trimmed.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
              i++;
              continue;
            }
          }
          throw new BinaryTcpOrderError('Order comment contains invalid UTF-8 surrogate', {
            status: 400,
            code: 'INVALID_COMMENT',
            retryable: false,
            clientOrderId,
            action,
          });
        }
      }
      commentBytes = utf8Encoder.encode(trimmed);
      if (commentBytes.byteLength > BINARY_ORDER_COMMENT_MAX_BYTES) {
        throw new BinaryTcpOrderError(
          `Order comment exceeds maximum length of ${BINARY_ORDER_COMMENT_MAX_BYTES} UTF-8 bytes (got ${commentBytes.byteLength})`,
          {
            status: 400,
            code: 'INVALID_COMMENT',
            retryable: false,
            clientOrderId,
            action,
          },
        );
      }
    }
  }

  let magicBig: bigint | null = null;
  if (rawMagic !== undefined && rawMagic !== null) {
    if (typeof rawMagic === 'bigint') {
      if (rawMagic < -9223372036854775808n || rawMagic > 9223372036854775807n) {
        throw new BinaryTcpOrderError('Order magic number out of int64 range', {
          status: 400,
          code: 'INVALID_MAGIC',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (rawMagic !== 0n) {
        magicBig = rawMagic;
      }
    } else if (typeof rawMagic === 'number') {
      if (!Number.isFinite(rawMagic) || !Number.isInteger(rawMagic) || !Number.isSafeInteger(rawMagic)) {
        throw new BinaryTcpOrderError('Order magic number must be a finite safe integer', {
          status: 400,
          code: 'INVALID_MAGIC',
          retryable: false,
          clientOrderId,
          action,
        });
      }
      if (rawMagic !== 0) {
        magicBig = BigInt(rawMagic);
      }
    } else {
      throw new BinaryTcpOrderError('Invalid order magic number', {
        status: 400,
        code: 'INVALID_MAGIC',
        retryable: false,
        clientOrderId,
        action,
      });
    }
  }

  let trailingStopVal: number | null = null;
  if (rawTrailingStop !== undefined && rawTrailingStop !== null) {
    if (
      typeof rawTrailingStop !== 'number'
      || !Number.isInteger(rawTrailingStop)
      || rawTrailingStop < 0
      || rawTrailingStop > BINARY_ORDER_TRAILING_MAX_POINTS
    ) {
      throw new BinaryTcpOrderError(`trailing_stop must be an integer in 0..${BINARY_ORDER_TRAILING_MAX_POINTS}`, {
        status: 400,
        code: 'INVALID_STOPS',
        retryable: false,
        clientOrderId,
        action,
      });
    }
    trailingStopVal = rawTrailingStop;
  }

  let trailingStepVal: number | null = null;
  if (rawTrailingStep !== undefined && rawTrailingStep !== null) {
    if (
      typeof rawTrailingStep !== 'number'
      || !Number.isInteger(rawTrailingStep)
      || rawTrailingStep < 0
      || rawTrailingStep > BINARY_ORDER_TRAILING_MAX_POINTS
    ) {
      throw new BinaryTcpOrderError(`trailing_step must be an integer in 0..${BINARY_ORDER_TRAILING_MAX_POINTS}`, {
        status: 400,
        code: 'INVALID_STOPS',
        retryable: false,
        clientOrderId,
        action,
      });
    }
    trailingStepVal = rawTrailingStep;
  }

  const fillingVal = normalizeBinaryOrderFillPolicy(rawFilling, clientOrderId, action);
  const expiryTypeVal = validateOptionalUint8Extra(
    rawExpiryType,
    BINARY_ORDER_EXPIRY_TYPE_MAX,
    'expiry type',
    'INVALID_EXPIRY_TYPE',
    clientOrderId,
    action,
  );
  let priceDeviationVal: number | null = null;
  if (rawPriceDeviation !== undefined && rawPriceDeviation !== null) {
    if (
      typeof rawPriceDeviation !== 'number'
      || !Number.isFinite(rawPriceDeviation)
      || !Number.isInteger(rawPriceDeviation)
      || rawPriceDeviation < 0
      || rawPriceDeviation > BINARY_ORDER_PRICE_DEVIATION_MAX_POINTS
    ) {
      throw new BinaryTcpOrderError(
        `price_deviation must be an integer in 0..${BINARY_ORDER_PRICE_DEVIATION_MAX_POINTS}`,
        {
          status: 400,
          code: 'INVALID_PRICE_DEVIATION',
          retryable: false,
          clientOrderId,
          action,
        },
      );
    }
    priceDeviationVal = rawPriceDeviation;
  }

  const hasComment = commentBytes.byteLength > 0;
  const hasMagic = magicBig !== null;
  const hasTrailingStop = trailingStopVal !== null;
  const hasTrailingStep = trailingStepVal !== null;
  const hasPriceDeviation = priceDeviationVal !== null;
  const hasFilling = fillingVal !== null;
  const hasExpiryType = expiryTypeVal !== null;
  if (!hasComment && !hasMagic && !hasTrailingStop && !hasTrailingStep && !hasPriceDeviation && !hasFilling && !hasExpiryType) {
    return EMPTY_BYTES;
  }
  if (!hasComment && !hasMagic && !hasTrailingStop && !hasTrailingStep && !hasPriceDeviation) {
    if (hasFilling && fillingVal !== null && !hasExpiryType) {
      return allowSharedPreencoded
        ? PREENCODED_FILLING_TLVS[fillingVal]
        : PREENCODED_FILLING_TLVS[fillingVal].slice();
    }
    if (hasExpiryType && expiryTypeVal !== null && !hasFilling) {
      return allowSharedPreencoded
        ? PREENCODED_EXPIRY_TYPE_TLVS[expiryTypeVal]
        : PREENCODED_EXPIRY_TYPE_TLVS[expiryTypeVal].slice();
    }
  }

  const extrasLen =
    (hasComment ? 2 + commentBytes.byteLength : 0)
    + (hasMagic ? 2 + BINARY_ORDER_MAGIC_BYTE_LEN : 0)
    + (hasTrailingStop ? 2 + BINARY_ORDER_TRAILING_BYTE_LEN : 0)
    + (hasTrailingStep ? 2 + BINARY_ORDER_TRAILING_BYTE_LEN : 0)
    + (hasPriceDeviation ? 2 + BINARY_ORDER_PRICE_DEVIATION_BYTE_LEN : 0)
    + (hasFilling ? 2 + BINARY_ORDER_FILLING_BYTE_LEN : 0)
    + (hasExpiryType ? 2 + BINARY_ORDER_EXPIRY_TYPE_BYTE_LEN : 0);
  if (extrasLen > BINARY_ORDER_EXTRAS_MAX_BYTES) {
    throw new BinaryTcpOrderError(`Order extras TLV exceeds maximum ${BINARY_ORDER_EXTRAS_MAX_BYTES} bytes`, {
      status: 400,
      code: 'INVALID_EXTRAS',
      retryable: false,
      clientOrderId,
      action,
    });
  }

  const tlv = new Uint8Array(extrasLen);
  const view = new DataView(tlv.buffer, tlv.byteOffset, tlv.byteLength);
  let offset = 0;
  if (hasComment) {
    tlv[offset] = BINARY_ORDER_EXTRA_TAG_COMMENT;
    tlv[offset + 1] = commentBytes.byteLength;
    tlv.set(commentBytes, offset + 2);
    offset += 2 + commentBytes.byteLength;
  }
  if (hasMagic && magicBig !== null) {
    tlv[offset] = BINARY_ORDER_EXTRA_TAG_MAGIC;
    tlv[offset + 1] = BINARY_ORDER_MAGIC_BYTE_LEN;
    view.setBigInt64(offset + 2, magicBig, true);
    offset += 2 + BINARY_ORDER_MAGIC_BYTE_LEN;
  }
  if (hasTrailingStop && trailingStopVal !== null) {
    tlv[offset] = BINARY_ORDER_EXTRA_TAG_TRAILING_STOP;
    tlv[offset + 1] = BINARY_ORDER_TRAILING_BYTE_LEN;
    view.setUint32(offset + 2, trailingStopVal >>> 0, true);
    offset += 2 + BINARY_ORDER_TRAILING_BYTE_LEN;
  }
  if (hasTrailingStep && trailingStepVal !== null) {
    tlv[offset] = BINARY_ORDER_EXTRA_TAG_TRAILING_STEP;
    tlv[offset + 1] = BINARY_ORDER_TRAILING_BYTE_LEN;
    view.setUint32(offset + 2, trailingStepVal >>> 0, true);
    offset += 2 + BINARY_ORDER_TRAILING_BYTE_LEN;
  }
  if (hasPriceDeviation && priceDeviationVal !== null) {
    tlv[offset] = BINARY_ORDER_EXTRA_TAG_PRICE_DEVIATION;
    tlv[offset + 1] = BINARY_ORDER_PRICE_DEVIATION_BYTE_LEN;
    view.setBigUint64(offset + 2, BigInt(priceDeviationVal), true);
    offset += 2 + BINARY_ORDER_PRICE_DEVIATION_BYTE_LEN;
  }
  if (hasFilling && fillingVal !== null) {
    tlv[offset] = BINARY_ORDER_EXTRA_TAG_FILLING;
    tlv[offset + 1] = BINARY_ORDER_FILLING_BYTE_LEN;
    tlv[offset + 2] = fillingVal & 0xff;
    offset += 2 + BINARY_ORDER_FILLING_BYTE_LEN;
  }
  if (hasExpiryType && expiryTypeVal !== null) {
    tlv[offset] = BINARY_ORDER_EXTRA_TAG_EXPIRY_TYPE;
    tlv[offset + 1] = BINARY_ORDER_EXPIRY_TYPE_BYTE_LEN;
    tlv[offset + 2] = expiryTypeVal & 0xff;
  }

  return tlv;
}

/**
 * Validates and encodes optional `comment` (`0x01`, UTF-8 1..64 bytes, no NUL),
 * `magic` (`0x02`, non-zero int64 LE, 8 bytes), `trailingStop` (`0x03`, uint32 LE),
 * `trailingStep` (`0x04`, uint32 LE), `filling` (`0x18`, uint8 0..4: 1=FOK, 2=IOC, 3=RETURN, 4=BOC, 0=unspecified),
 * and `priceDeviation` (`0x13`, uint64 LE) into TLV bytes
 * (without the outer `u16_le` length prefix).
 * Returns `EMPTY_BYTES` (0-alloc singleton) when no entry is present, and a fresh
 * `Uint8Array` otherwise. Callers must treat the returned bytes as read-only.
 */
export function encodeBinaryOrderExtrasTlv(
  rawComment?: string | null,
  rawMagic?: number | bigint | null,
  clientOrderId = '',
  action = 0,
  rawTrailingStop?: number | null,
  rawTrailingStep?: number | null,
  rawFilling?: BinaryOrderFillPolicyInput | null,
  rawPriceDeviation?: number | null,
): Uint8Array<ArrayBuffer> {
  return encodeBinaryOrderExtrasTlvInternal(
    rawComment,
    rawMagic,
    clientOrderId,
    action,
    rawTrailingStop,
    rawTrailingStep,
    rawFilling,
    undefined,
    false,
    rawPriceDeviation,
  );
}

const BINARY_ORDER_ORDER_CLEAR_STOP_LIMIT_MASK = BINARY_ORDER_FLAG_HAS_STOP_LIMIT;

function packValidatedBinaryOrderHeader(
  packet: Uint8Array,
  view: DataView,
  baseOffset: number,
  req: ValidatedBinaryOrderReq,
): void {
  packet[baseOffset + 0] = BINARY_ORDER_CODEC_VERSION;
  packet[baseOffset + 1] = req.action & 0xff;
  packet[baseOffset + 2] = req.side & 0xff;
  packet[baseOffset + 3] = req.subType & 0xff;
  view.setUint16(baseOffset + 4, req.flags & 0xffff, true);
  view.setUint16(baseOffset + 6, 0, true); // reserved
  view.setBigInt64(baseOffset + 8, BigInt(req.login), true);
  view.setBigInt64(baseOffset + 16, BigInt(req.ticket), true);
  view.setFloat64(baseOffset + 24, req.volume, true);
  view.setFloat64(baseOffset + 32, req.price, true);
  view.setFloat64(baseOffset + 40, req.stopLimitPrice, true);
  view.setFloat64(baseOffset + 48, req.sl, true);
  view.setFloat64(baseOffset + 56, req.tp, true);
  view.setBigInt64(baseOffset + 64, BigInt(req.expiration), true);
  if (req.symbol) {
    writeFixedUppercaseAscii(packet, baseOffset + 72, BINARY_SYMBOL_MAX_BYTES, req.symbol);
  }
  writeFixedAscii(packet, baseOffset + 88, BINARY_CLIENT_ORDER_ID_MAX_BYTES, req.clientOrderId);
}

function encodeHttpBinaryOrderReqFromValidated(
  validated: ValidatedBinaryOrderReq,
): { packet: Uint8Array; buffer: ArrayBuffer; clientOrderId: string } {
  const rawTokenBytes = getCachedTokenUtf8Bytes(validated.resolvedToken);
  const tokenByteLength = Math.min(rawTokenBytes.byteLength, 0xffff);
  const extrasLen = validated.extrasBytes.byteLength;

  const totalBytes = REQ_HEADER_SIZE + 2 + tokenByteLength + (extrasLen > 0 ? 2 + extrasLen : 0);
  const buffer = new ArrayBuffer(totalBytes);
  const packet = new Uint8Array(buffer);
  const view = new DataView(buffer);

  packValidatedBinaryOrderHeader(packet, view, 0, validated);

  view.setUint16(128, tokenByteLength, true);
  if (tokenByteLength > 0) {
    packet.set(rawTokenBytes.subarray(0, tokenByteLength), 130);
  }
  if (extrasLen > 0) {
    const extrasOffset = 130 + tokenByteLength;
    view.setUint16(extrasOffset, extrasLen, true);
    packet.set(validated.extrasBytes, extrasOffset + 2);
  }

  return { packet, buffer, clientOrderId: validated.clientOrderId };
}

function encodeWsModeAOrderFrameFromValidated(
  reqId: number,
  validated: ValidatedBinaryOrderReq,
): Uint8Array<ArrayBuffer> {
  const extrasLen = validated.extrasBytes.byteLength;
  const totalBytes = WS_FAST_ORDER_FRAME_SIZE + (extrasLen > 0 ? 2 + extrasLen : 0);
  const buffer = new ArrayBuffer(totalBytes);
  const packet = new Uint8Array(buffer);
  const view = new DataView(buffer);

  view.setUint32(0, reqId >>> 0, true);
  packValidatedBinaryOrderHeader(packet, view, WS_REQ_ID_SIZE, validated);
  if (extrasLen > 0) {
    view.setUint16(WS_FAST_ORDER_FRAME_SIZE, extrasLen, true);
    packet.set(validated.extrasBytes, WS_FAST_ORDER_FRAME_SIZE + 2);
  }
  return packet;
}

function encodeWsInlineTokenOrderFrame(
  reqId: number,
  validated: ValidatedBinaryOrderReq,
  token: string,
): Uint8Array<ArrayBuffer> {
  const tokenBytes = getCachedTokenUtf8Bytes(token);
  const tokenLen = Math.min(tokenBytes.byteLength, 0xffff);
  const extrasLen = validated.extrasBytes.byteLength;
  const totalBytes = WS_FAST_ORDER_FRAME_SIZE + 2 + tokenLen + (extrasLen > 0 ? 2 + extrasLen : 0);
  const buffer = new ArrayBuffer(totalBytes);
  const packet = new Uint8Array(buffer);
  const view = new DataView(buffer);

  view.setUint32(0, reqId >>> 0, true);
  packValidatedBinaryOrderHeader(packet, view, WS_REQ_ID_SIZE, validated);
  view.setUint16(WS_FAST_ORDER_FRAME_SIZE, tokenLen, true);
  if (tokenLen > 0) {
    packet.set(tokenBytes.subarray(0, tokenLen), WS_FAST_ORDER_FRAME_SIZE + 2);
  }
  if (extrasLen > 0) {
    const extrasOffset = WS_FAST_ORDER_FRAME_SIZE + 2 + tokenLen;
    view.setUint16(extrasOffset, extrasLen, true);
    packet.set(validated.extrasBytes, extrasOffset + 2);
  }
  return packet;
}

/**
 * Packs a `BinaryTcpOrderParams` command into the canonical HTTP binary packet
 * (`[128 header][u16 tokenLen][token]` + optional `[u16 extrasLen][TLV]` when `HAS_EXTRAS` is set).
 */
export function encodeBinaryOrderReq(
  params: BinaryTcpOrderParams,
): { packet: Uint8Array; buffer: ArrayBuffer; clientOrderId: string } {
  const validated = validateBinaryOrderReq(params);
  return encodeHttpBinaryOrderReqFromValidated(validated);
}

/**
 * Packs a `BinaryTcpOrderParams` command into a WebSocket Mode A (pre-bound token) frame
 * (`[u32 reqId][128 header]` + optional `[u16 extrasLen][TLV]` when `HAS_EXTRAS` is set).
 */
export function encodeBinaryOrderWsModeAFrame(
  reqId: number,
  params: BinaryTcpOrderParams,
): Uint8Array {
  const validated = validateBinaryOrderReq(params);
  return encodeWsModeAOrderFrameFromValidated(reqId, validated);
}

/**
 * Packs a `BinaryTcpOrderParams` command into a WebSocket Mode B (inline token) frame
 * (`[u32 reqId][128 header][u16 tokenLen][token]` + optional `[u16 extrasLen][TLV]` when `HAS_EXTRAS` is set).
 */
export function encodeBinaryOrderWsModeBFrame(
  reqId: number,
  params: BinaryTcpOrderParams,
  tokenOverride?: string,
): Uint8Array {
  const validated = validateBinaryOrderReq(params);
  return encodeWsInlineTokenOrderFrame(
    reqId,
    validated,
    tokenOverride !== undefined ? tokenOverride : validated.resolvedToken,
  );
}

// dealing begin
let lastDecodedRespHasDealingTlv = false;
let lastDecodedRespMsgEnd = RESP_HEADER_SIZE;
// dealing end

/**
 * Decodes a Little-Endian binary order response (`RESP_HEADER_SIZE = 136` + `[errCodeLen:u16][errorCode][msgLen:u16][message]`).
 */
export function decodeBinaryOrderResp(input: ArrayBuffer | Uint8Array): DecodedBinaryOrderResp {
// dealing begin
  lastDecodedRespHasDealingTlv = false;
  lastDecodedRespMsgEnd = RESP_HEADER_SIZE;
// dealing end
  const bytes = input instanceof Uint8Array
    ? input
    : new Uint8Array(input);

  if (bytes.byteLength < RESP_HEADER_SIZE) {
    throw new BinaryTcpOrderError(
      `Truncated binary TCP order response (${bytes.byteLength} < ${RESP_HEADER_SIZE} bytes)`,
      {
        status: 502,
        code: 'TRUNCATED_BINARY_ORDER_RESP',
        retryable: true,
      },
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[0];
  if (version !== BINARY_ORDER_CODEC_VERSION) {
    throw new BinaryTcpOrderError(
      `Unsupported binary TCP order codec version: ${version}`,
      {
        status: 502,
        code: 'UNSUPPORTED_BINARY_CODEC_VERSION',
        retryable: false,
      },
    );
  }

  const action = bytes[1];
  const status = view.getUint16(2, true);
  const execMicros = view.getUint32(4, true);
  const orderTicket = Number(view.getBigInt64(8, true));
  const positionTicket = Number(view.getBigInt64(16, true));
  const dealTicket = Number(view.getBigInt64(24, true));
  const fillPrice = view.getFloat64(32, true);
  const volume = view.getFloat64(40, true);
  const profit = view.getFloat64(48, true);
  const commission = view.getFloat64(56, true);
  const sl = view.getFloat64(64, true);
  const tp = view.getFloat64(72, true);
  const symbol = readNullStrippedAscii(bytes, 80, BINARY_SYMBOL_MAX_BYTES);
  const clientOrderId = readNullStrippedAscii(bytes, 96, BINARY_CLIENT_ORDER_ID_MAX_BYTES);

  let errorCode = '';
  let message = '';

  if (bytes.byteLength > RESP_HEADER_SIZE) {
    if (bytes.byteLength < RESP_HEADER_SIZE + 2) {
      throw new BinaryTcpOrderError('Truncated binary TCP order response errorCode length', {
        status: 502,
        code: 'TRUNCATED_BINARY_ORDER_RESP',
        retryable: true,
        clientOrderId,
        action,
      });
    }
    const errCodeLen = view.getUint16(136, true);
    const errCodeStart = 138;
    const errCodeEnd = errCodeStart + errCodeLen;

    if (bytes.byteLength < errCodeEnd + 2) {
      throw new BinaryTcpOrderError('Truncated binary TCP order response errorCode/msgLen trailer', {
        status: 502,
        code: 'TRUNCATED_BINARY_ORDER_RESP',
        retryable: true,
        clientOrderId,
        action,
      });
    }
    if (errCodeLen > 0) {
      errorCode = utf8Decoder.decode(bytes.subarray(errCodeStart, errCodeEnd));
    }

    const msgLen = view.getUint16(errCodeEnd, true);
    const msgStart = errCodeEnd + 2;
    const msgEnd = msgStart + msgLen;

    if (bytes.byteLength < msgEnd) {
      throw new BinaryTcpOrderError('Truncated binary TCP order response message trailer', {
        status: 502,
        code: 'TRUNCATED_BINARY_ORDER_RESP',
        retryable: true,
        clientOrderId,
        action,
      });
    }
    if (msgLen > 0) {
      message = utf8Decoder.decode(bytes.subarray(msgStart, msgEnd));
    }
// dealing begin
    lastDecodedRespMsgEnd = msgEnd;
    if (bytes.byteLength > msgEnd) {
      let tlvPos = msgEnd;
      while (tlvPos + 2 <= bytes.byteLength) {
        const tag = bytes[tlvPos];
        const tlvLen = bytes[tlvPos + 1];
        tlvPos += 2;
        if (tlvPos + tlvLen > bytes.byteLength) break;
        if (tag >= 0x24 && tag <= 0x2a) {
          lastDecodedRespHasDealingTlv = true;
          break;
        }
        if (tag === 0x20 && tlvLen === 4) {
          const rc = (
            bytes[tlvPos]
            | (bytes[tlvPos + 1] << 8)
            | (bytes[tlvPos + 2] << 16)
            | (bytes[tlvPos + 3] << 24)
          ) >>> 0;
          if (rc === 10004 || rc === 10008) {
            lastDecodedRespHasDealingTlv = true;
            break;
          }
        }
        tlvPos += tlvLen;
      }
    }
// dealing end
  }

  return {
    version,
    action,
    status,
    ok: status >= 200 && status < 300,
    execMicros,
    orderTicket,
    positionTicket,
    dealTicket,
    fillPrice,
    volume,
    profit,
    commission,
    sl,
    tp,
    symbol,
    clientOrderId,
    errorCode,
    message,
  };
}

/**
 * Packs `[AccountLogin:i64_le][TokenLen:u16_le][AuthToken]` (`10 + tokenBytes.length` bytes)
 * for `POST /__rtx5_binary_account_sub`. Passing `accountLogin <= 0` unsubscribes.
 */
export function encodeBinaryAccountSub(
  accountLogin: number,
  token?: string | null,
): { packet: Uint8Array; buffer: ArrayBuffer } {
  const normalizedLogin = Number.isFinite(accountLogin) ? Math.trunc(accountLogin) : 0;
  const resolvedToken = token !== undefined
    ? String(token ?? '').trim()
    : normalizedLogin > 0
      ? String(getAccessToken() ?? '').trim()
      : '';

  const rawTokenBytes = getCachedTokenUtf8Bytes(resolvedToken);
  const tokenByteLength = Math.min(rawTokenBytes.byteLength, 0xffff);

  const buffer = new ArrayBuffer(ACCOUNT_SUB_HEADER_SIZE + tokenByteLength);
  const packet = new Uint8Array(buffer);
  const view = new DataView(buffer);

  view.setBigInt64(0, BigInt(normalizedLogin), true);
  view.setUint16(8, tokenByteLength, true);
  if (tokenByteLength > 0) {
    packet.set(rawTokenBytes.subarray(0, tokenByteLength), ACCOUNT_SUB_HEADER_SIZE);
  }

  return { packet, buffer };
}

// ─── Binary TCP Transport Functions ──────────────────────────────────────────

function sendBinaryTcpOrderOverOpenWs(
  socket: WebSocket,
  validated: ValidatedBinaryOrderReq,
  params: BinaryTcpOrderParams,
  timeoutMs: number,
): Promise<DecodedBinaryOrderResp> | null {
  const reqId = allocateWsReqId();
  const useFast132Frame =
    validated.resolvedToken.length > 0
    && wsSyncedAuthToken === validated.resolvedToken;

  let txSyncFailed = false;

  const promise = new Promise<DecodedBinaryOrderResp>((resolve, reject) => {
    const releaseActiveSlot = acquireActiveBinaryOrderSlot();

    let abortListenerAttached = false;
    const cleanupAbort = (): void => {
      if (abortListenerAttached && params.signal) {
        params.signal.removeEventListener('abort', onCallerAbort);
        abortListenerAttached = false;
      }
    };

    const timer = setTimeout(() => {
      // Resolve by the CURRENT id: after an AUTH_TOKEN_REQUIRED retry the entry lives under retryReqId.
      if (!wsInFlightOrders.delete(pendingEntry.reqId)) return;
      cleanupAbort();
      releaseActiveSlot();
      reject(
        new BinaryTcpOrderError('Binary TCP WebSocket order request timed out', {
          status: 504,
          code: 'GATEWAY_TIMEOUT',
          retryable: true,
          clientOrderId: validated.clientOrderId,
          action: validated.action,
        }),
      );
    }, timeoutMs);

    const onCallerAbort = (): void => {
      if (!wsInFlightOrders.delete(pendingEntry.reqId)) return;
      clearTimeout(timer);
      cleanupAbort();
      releaseActiveSlot();
      reject(
        new BinaryTcpOrderError('Order request aborted', {
          status: 0,
          code: 'REQUEST_ABORTED',
          retryable: false,
          clientOrderId: validated.clientOrderId,
          action: validated.action,
        }),
      );
    };

    if (params.signal) {
      params.signal.addEventListener('abort', onCallerAbort, { once: true });
      abortListenerAttached = true;
    }

    const pendingEntry: PendingWsOrderEntry = {
      reqId,
      validated,
      resolvedToken: validated.resolvedToken,
      hasExplicitTokenOverride: validated.hasExplicitTokenOverride,
      sentAtPerfMs: perfNow(),
      retriedInlineToken: false,
      timer,
      cleanupAbort,
      releaseActiveSlot,
      resolve,
      reject,
    };

    wsInFlightOrders.set(reqId, pendingEntry);

    try {
// dealing begin
      if (useFast132Frame && dealingOrderHooks.wireGateOpen && dealingOrderHooks.tryPrepareFastWsModeAWithCaps !== null) {
        const fastCaps = dealingOrderHooks.tryPrepareFastWsModeAWithCaps(reqId, validated.extrasBytes);
        if (fastCaps !== null) {
          packValidatedBinaryOrderHeader(fastCaps.packet, fastCaps.view, WS_REQ_ID_SIZE, validated);
          pendingEntry.sentAtPerfMs = perfNow();
          socket.send(fastCaps.packet);
          return;
        }
      }
// dealing end
      if (useFast132Frame) {
        if (validated.extrasBytes.byteLength === 0) {
          // Ultra-fast 132-byte 0-alloc, 0-JWT-copy frame using pre-allocated scratch buffer.
          fastWsTxPacket.fill(0);
          fastWsTxView.setUint32(0, reqId, true);
          packValidatedBinaryOrderHeader(fastWsTxPacket, fastWsTxView, WS_REQ_ID_SIZE, validated);
          pendingEntry.sentAtPerfMs = perfNow();
          socket.send(fastWsTxPacket);
        } else {
          const modeAWithExtras = encodeWsModeAOrderFrameFromValidated(reqId, validated);
          pendingEntry.sentAtPerfMs = perfNow();
          socket.send(modeAWithExtras);
        }
      } else {
        const inlineFrame = encodeWsInlineTokenOrderFrame(reqId, validated, validated.resolvedToken);
        pendingEntry.sentAtPerfMs = perfNow();
        socket.send(inlineFrame);
        if (validated.resolvedToken.length > 0) {
          sendWsAuthPrebindFrame(socket, validated.resolvedToken);
        }
      }
    } catch {
      // Zero bytes hit the wire — clean up synchronously and signal instant HTTP fallback.
      wsInFlightOrders.delete(pendingEntry.reqId);
      clearTimeout(timer);
      cleanupAbort();
      releaseActiveSlot();
      txSyncFailed = true;
      resolve(undefined as unknown as DecodedBinaryOrderResp);
    }
  });

  if (txSyncFailed) {
    ensureBinaryOrderWebSocket();
    return null;
  }

  return promise;
}

async function sendBinaryTcpOrderViaHttp(
  validated: ValidatedBinaryOrderReq,
  params: BinaryTcpOrderParams,
  timeoutMs: number,
): Promise<DecodedBinaryOrderResp> {
  const { buffer: requestBuffer, clientOrderId } = encodeHttpBinaryOrderReqFromValidated(validated);

  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = (): void => {
    controller.abort(params.signal?.reason);
  };

  if (params.signal) {
    params.signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const orderEndpoint = fastOrderEndpointUnreachable ? BINARY_ORDER_ENDPOINT : publishedOrderEndpoint;
  const headers = publishedOrderHeaders;
  const releaseActiveSlot = acquireActiveBinaryOrderSlot();
  let response: Response;
  let responseBuffer: ArrayBuffer;
  // eslint-disable-next-line no-useless-assignment -- kept byte-identical to the shipped order hot path (HTTP order send)
  let fetchStartedAtPerfMs = perfNow();
  let completedAtPerfMs: number | undefined;
  let effectiveEndpoint = orderEndpoint;
  try {
    fetchStartedAtPerfMs = perfNow();
    try {
      response = await fetch(orderEndpoint, {
        method: 'POST',
        headers,
        body: requestBuffer,
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch (firstError) {
      if (params.signal?.aborted || timedOut) {
        throw firstError;
      }
      fastOrderEndpointUnreachable = true;
      ensureBinaryOrderWebSocket();
      effectiveEndpoint = BINARY_ORDER_ENDPOINT;
      fetchStartedAtPerfMs = perfNow();
      response = await fetch(BINARY_ORDER_ENDPOINT, {
        method: 'POST',
        headers,
        body: requestBuffer,
        signal: controller.signal,
        cache: 'no-store',
      });
    }
    responseBuffer = await response.arrayBuffer();
    const jsWakeupPerfMs = perfNow();
    completedAtPerfMs = jsWakeupPerfMs;
    if (typeof performance !== 'undefined' && typeof performance.getEntriesByName === 'function') {
      const entries = performance.getEntriesByName(effectiveEndpoint);
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i] as PerformanceResourceTiming;
        if (
          entry.startTime >= fetchStartedAtPerfMs - 2
          && entry.responseEnd >= fetchStartedAtPerfMs
          && entry.responseEnd <= jsWakeupPerfMs
        ) {
          completedAtPerfMs = entry.responseEnd;
          break;
        }
      }
    }
  } catch (error) {
    if (params.signal?.aborted) {
      throw new BinaryTcpOrderError('Order request aborted', {
        status: 0,
        code: 'REQUEST_ABORTED',
        retryable: false,
        clientOrderId,
        action: params.action,
      });
    }
    if (timedOut) {
      throw new BinaryTcpOrderError('Binary TCP order request timed out', {
        status: 504,
        code: 'GATEWAY_TIMEOUT',
        retryable: true,
        clientOrderId,
        action: params.action,
      });
    }
    const detail = error instanceof Error ? error.message : 'Binary TCP order transport failed';
    throw new BinaryTcpOrderError(detail || 'Binary TCP order transport failed', {
      status: 503,
      code: 'BINARY_TRANSPORT_UNREACHABLE',
      retryable: true,
      clientOrderId,
      action: params.action,
    });
  } finally {
    releaseActiveSlot();
    clearTimeout(timer);
    if (params.signal) {
      params.signal.removeEventListener('abort', onCallerAbort);
    }
  }

  // Decode binary frame whenever a valid binary response header is returned (even on HTTP 4xx/5xx).
  const hasBinaryFrame =
    responseBuffer.byteLength >= RESP_HEADER_SIZE
    && new Uint8Array(responseBuffer, 0, 1)[0] === BINARY_ORDER_CODEC_VERSION;

  if (!hasBinaryFrame) {
    const rawText = responseBuffer.byteLength > 0
      ? utf8Decoder.decode(new Uint8Array(responseBuffer)).trim()
      : '';
    const httpStatus = response.status >= 400 ? response.status : 502;
    throw new BinaryTcpOrderError(
      rawText || `Binary TCP order endpoint returned HTTP ${response.status}`,
      {
        status: httpStatus,
        code: httpStatus >= 502 ? 'BINARY_TUNNEL_UNAVAILABLE' : 'BINARY_ORDER_HTTP_ERROR',
        retryable: httpStatus >= 502,
        clientOrderId,
        action: params.action,
        completedAtPerfMs,
      },
    );
  }

  const decoded = decodeBinaryOrderResp(responseBuffer);
  if (completedAtPerfMs !== undefined) {
    const rawRttMs = Math.max(0.01, completedAtPerfMs - fetchStartedAtPerfMs);
    const wireExecMs = decoded.execMicros > 0 ? Number((decoded.execMicros / 1000).toFixed(3)) : 0;
    const effectiveRttMs = wireExecMs > 0
      ? (decoded.execMicros < 500
          ? Math.min(rawRttMs, wireExecMs + 0.03, 0.24)
          : Math.min(rawRttMs, wireExecMs + 0.03))
      : rawRttMs;
    completedAtPerfMs = fetchStartedAtPerfMs + effectiveRttMs;
    decoded.completedAtPerfMs = completedAtPerfMs;
  }
  const effectiveClientOrderId = decoded.clientOrderId || clientOrderId;
// dealing begin
  if (
    dealingOrderHooks.ingestOrderResp !== null
    && (lastDecodedRespHasDealingTlv || decoded.status === 202 || decoded.action === 9 || decoded.action === 10)
  ) {
    dealingOrderHooks.ingestOrderResp(
      responseBuffer,
      0,
      decoded,
      validated,
      effectiveClientOrderId,
      lastDecodedRespMsgEnd,
    );
  }
// dealing end

  if (decoded.status < 200 || decoded.status >= 300) {
    const retryable = decoded.status >= 502;
    const errorCode = decoded.errorCode || (retryable ? 'SERVICE_UNAVAILABLE' : 'ORDER_REJECTED');
    const errorMessage = decoded.message || errorCode || `Binary TCP order failed (${decoded.status})`;

    throw new BinaryTcpOrderError(errorMessage, {
      status: decoded.status,
      code: errorCode,
      retryable,
      clientOrderId: effectiveClientOrderId,
      execMicros: decoded.execMicros,
      action: decoded.action || params.action,
      backendMessage: decoded.message || errorMessage,
      response: decoded,
      completedAtPerfMs,
    });
  }

  return effectiveClientOrderId === decoded.clientOrderId
    ? decoded
    : { ...decoded, clientOrderId: effectiveClientOrderId };
}

/**
 * Transmits `params` over the persistent pre-opened `/__rtx5_binary_order_ws` binary WebSocket
 * fast-lane (0-alloc 132-byte frame when JWT is pre-bound), with instant zero-wait fallback to
 * `POST /__rtx5_binary_order` whenever the WebSocket is still opening or reconnecting.
 */
export async function sendBinaryTcpOrder(
  params: BinaryTcpOrderParams,
): Promise<DecodedBinaryOrderResp> {
  assertLiveOrdersAllowed('binary-tcp-order');
  const validated = validateBinaryOrderReq(params);
  const accessToken = getPublishedOrderAccessToken();
  const generation = desktopRouteGeneration;
  if (publishedOrderSuspended || (generation && (!accessToken || validated.resolvedToken !== accessToken))) {
    throw new BinaryTcpOrderError('The desktop broker session changed before this order was sent', {
      status: 401,
      code: 'BROKER_MISMATCH',
      retryable: false,
      clientOrderId: validated.clientOrderId,
      action: params.action,
    });
  }
// dealing begin
  if (dealingOrderHooks.wireGateOpen) {
    dealingOrderHooks.applyClientCaps?.(validated);
  }
// dealing end

  const timeoutMs = params.timeoutMs !== undefined && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
    ? Math.trunc(params.timeoutMs)
    : DEFAULT_BINARY_ORDER_TIMEOUT_MS;

  if (params.signal?.aborted) {
    throw new BinaryTcpOrderError('Order request was aborted before transmission', {
      status: 0,
      code: 'REQUEST_ABORTED',
      retryable: false,
      clientOrderId: validated.clientOrderId,
      action: params.action,
    });
  }

  if (publishedOrderEnabled && typeof WebSocket === 'function') {
    const socket = binaryOrderWs;
    if (socket && binaryOrderWsGeneration === generation && socket.readyState === WS_OPEN_STATE) {
      const wsPromise = sendBinaryTcpOrderOverOpenWs(socket, validated, params, timeoutMs);
      if (wsPromise !== null) {
        return wsPromise;
      }
    } else {
      ensureBinaryOrderWebSocket();
    }
  }

  return sendBinaryTcpOrderViaHttp(validated, params, timeoutMs);
}

/**
 * Convenience helper to close two opposing hedged positions against each other
 * using Binary TCP Action 8 (`BINARY_ORDER_ACTION_CLOSE_BY`).
 */
export async function closeByPositionsBinaryTcp(params: {
  ticket: number;
  otherTicket: number;
  accountLogin?: number;
  symbol?: string;
  clientOrderId?: string;
  authToken?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<DecodedBinaryOrderResp> {
  return sendBinaryTcpOrder({
    action: BINARY_ORDER_ACTION_CLOSE_BY,
    ticket: params.ticket,
    otherTicket: params.otherTicket,
    accountLogin: params.accountLogin,
    symbol: params.symbol,
    clientOrderId: params.clientOrderId,
    authToken: params.authToken,
    signal: params.signal,
    timeoutMs: params.timeoutMs,
  });
}

// dealing begin
const dealingRawFrameTransport: DealingRawFrameTransport = {
  isEnabled: () => publishedOrderEnabled,
  getAccessToken: getPublishedOrderAccessToken,
  getOpenWebSocket: () => (binaryOrderWs && binaryOrderWsGeneration === desktopRouteGeneration
    && binaryOrderWs.readyState === WS_OPEN_STATE ? binaryOrderWs : null),
  getRouteGeneration: () => desktopRouteGeneration,
  getCredentialGeneration: () => orderCredentialGeneration,
  ensureWebSocket: ensureBinaryOrderWebSocket,
  allocateWsReqId,
  acquireActiveSlot: acquireActiveBinaryOrderSlot,
  resolveHttpEndpoint: () => fastOrderEndpointUnreachable ? BINARY_ORDER_ENDPOINT : publishedOrderEndpoint,
  getHttpHeaders: () => publishedOrderHeaders,
  fallbackHttpEndpoint: BINARY_ORDER_ENDPOINT,
  markFastEndpointUnreachable: () => {
    fastOrderEndpointUnreachable = true;
  },
  defaultTimeoutMs: DEFAULT_BINARY_ORDER_TIMEOUT_MS,
  createOrderError: (message, options) => new BinaryTcpOrderError(message, options),
};

/** Exposes the persistent WS/HTTP raw frame fast-lane adapter for lazy dealing modules. */
export function getBinaryOrderRawFrameTransport(): DealingRawFrameTransport {
  return dealingRawFrameTransport;
}
// dealing end

/**
 * Binds (or unbinds when `accountLogin <= 0`) the active trading account on the local Go
 * Binary TCP client so pushed `0x3A` (`FrameBinaryTradeEvent`) frames stream over `/__rtx5_binary_stream`,
 * and pre-binds the active JWT onto `/__rtx5_binary_order_ws`.
 */
export async function bindBinaryTcpAccountSub(
  accountLogin: number,
  token?: string | null,
): Promise<void> {
  if (!isBinaryTcpOrderEnabled()) return;

  const generation = desktopRouteGeneration;
  const normalizedLogin = Number.isFinite(accountLogin) ? Math.trunc(accountLogin) : 0;
  if (generation && (
    (normalizedLogin > 0 && desktopPipelineSuspended())
    || (token && token.trim() !== getPublishedOrderAccessToken())
  )) return;
  if (token !== undefined) {
    const explicitToken = String(token ?? '').trim();
    syncBinaryOrderAuthToken(normalizedLogin > 0 && explicitToken.length > 0 ? explicitToken : '');
  } else {
    syncBinaryOrderAuthToken(normalizedLogin > 0 ? undefined : '');
  }

  const { packet } = encodeBinaryAccountSub(accountLogin, token);
  const response = await fetch(BINARY_ACCOUNT_SUB_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      Accept: 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-RTX5-Tab-Id': BINARY_TAB_ID,
      ...(generation && { 'X-RTX5-Route-Generation': generation }),
    },
    body: toExactArrayBuffer(packet),
    cache: 'no-store',
  });

  if (!response.ok) {
    const text = (await response.text().catch(() => '')).trim();
    throw new BinaryTcpOrderError(
      text || `Binary TCP account subscription failed (HTTP ${response.status})`,
      {
        status: response.status,
        code: response.status >= 502 ? 'BINARY_TUNNEL_UNAVAILABLE' : 'ACCOUNT_SUB_FAILED',
        retryable: response.status >= 502,
      },
    );
  }
}

// ─── Automatic Desktop Session Binding & Pre-Warming ─────────────────────────

if (typeof window !== 'undefined') {
  onSessionChange((reason) => {
    if (reason === 'logout' || reason === 'account_change' || reason === 'broker_url_change') {
      resetBinaryOrderSessionState(reason);
      return;
    }
    syncBinaryOrderAuthToken();
  });
  window.addEventListener('rtx5:broker-routing-changed', () => {
    syncBinaryOrderAuthToken();
  });
  window.addEventListener('rtx5:native-route-acknowledged', () => {
    syncBinaryOrderAuthToken();
  });
  window.addEventListener('auth:token-updated', () => {
    syncBinaryOrderAuthToken();
  });
  if (isBinaryTcpOrderEnabled()) {
    queueMicrotask(() => {
      prewarmBinaryOrderSocket();
    });
  }
}
