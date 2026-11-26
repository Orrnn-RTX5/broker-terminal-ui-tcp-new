/* Copyright (c) 2026 Orrnn */

import {
  RX5_HEADER_SIZE,
  RX5_MAGIC,
  RX5_MIN_TRAILER_SIZE,
  RX5_SIGNING_DOMAIN,
  sha256Hex,
} from './orrnnRx5Codec';

interface CachedEd25519Identity {
  publicKeyRaw: Uint8Array;
  keyId: Uint8Array;
  privateKey: CryptoKey;
}

export interface SignedRx5Result {
  rx5Bytes: Uint8Array;
  rx5Sha256: string;
  signed: boolean;
}

const textEncoder = new TextEncoder();
const signingDomainBytes = textEncoder.encode(RX5_SIGNING_DOMAIN);

let cachedIdentityPromise: Promise<CachedEd25519Identity | null> | null = null;

async function getOrCreateSessionEd25519Identity(): Promise<CachedEd25519Identity | null> {
  if (cachedIdentityPromise) {
    return cachedIdentityPromise;
  }

  cachedIdentityPromise = (async () => {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || typeof subtle.generateKey !== 'function') {
      return null;
    }
    try {
      const keyPair = (await subtle.generateKey(
        { name: 'Ed25519' },
        true,
        ['sign', 'verify'],
      )) as CryptoKeyPair;
      const rawPubBuffer = await subtle.exportKey('raw', keyPair.publicKey);
      const publicKeyRaw = new Uint8Array(rawPubBuffer);
      if (publicKeyRaw.length !== 32) {
        return null;
      }
      const keyIdDigest = await subtle.digest('SHA-256', publicKeyRaw);
      const keyId = new Uint8Array(keyIdDigest).subarray(0, 8);
      return {
        publicKeyRaw,
        keyId,
        privateKey: keyPair.privateKey,
      };
    } catch {
      return null;
    }
  })();

  return cachedIdentityPromise;
}

async function digestSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    try {
      const digest = await subtle.digest('SHA-256', new Uint8Array(bytes));
      const arr = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch {
      // Fall back to synchronous SHA-256 below.
    }
  }
  return sha256Hex(bytes);
}

/**
 * Signs an encoded `.rx5` package trailer with an Ed25519 key pair via WebCrypto so
 * `rtx5-algo` (`pkg/rx5.DecodeAndVerify`) verifies `RX5-PKG-V1| || ContentSHA256`.
 */
export async function signRx5PackageBytes(rx5Bytes: Uint8Array): Promise<SignedRx5Result> {
  const minBytes = RX5_HEADER_SIZE + RX5_MIN_TRAILER_SIZE;
  if (
    !rx5Bytes
    || rx5Bytes.length < minBytes
    || rx5Bytes[0] !== RX5_MAGIC.charCodeAt(0)
    || rx5Bytes[1] !== RX5_MAGIC.charCodeAt(1)
    || rx5Bytes[2] !== RX5_MAGIC.charCodeAt(2)
    || rx5Bytes[3] !== RX5_MAGIC.charCodeAt(3)
  ) {
    return {
      rx5Bytes,
      rx5Sha256: await digestSha256Hex(rx5Bytes),
      signed: false,
    };
  }

  const tailView = new DataView(rx5Bytes.buffer, rx5Bytes.byteOffset, rx5Bytes.byteLength);
  const certLen = tailView.getUint32(rx5Bytes.length - 4, true);
  if (certLen !== 0) {
    return {
      rx5Bytes,
      rx5Sha256: await digestSha256Hex(rx5Bytes),
      signed: false,
    };
  }

  const identity = await getOrCreateSessionEd25519Identity();
  const subtle = globalThis.crypto?.subtle;
  if (!identity || !subtle || typeof subtle.sign !== 'function') {
    return {
      rx5Bytes,
      rx5Sha256: await digestSha256Hex(rx5Bytes),
      signed: false,
    };
  }

  const trailerStart = rx5Bytes.length - RX5_MIN_TRAILER_SIZE;
  const contentSha256 = rx5Bytes.subarray(trailerStart, trailerStart + 32);
  const sigInput = new Uint8Array(signingDomainBytes.length + 32);
  sigInput.set(signingDomainBytes, 0);
  sigInput.set(contentSha256, signingDomainBytes.length);

  try {
    const signatureBuf = await subtle.sign('Ed25519', identity.privateKey, sigInput);
    const authorSig = new Uint8Array(signatureBuf);
    if (authorSig.length !== 64) {
      return {
        rx5Bytes,
        rx5Sha256: await digestSha256Hex(rx5Bytes),
        signed: false,
      };
    }

    const signed = rx5Bytes.slice();
    signed.set(identity.keyId, trailerStart + 32);
    signed.set(identity.publicKeyRaw, trailerStart + 40);
    signed.set(authorSig, trailerStart + 72);

    return {
      rx5Bytes: signed,
      rx5Sha256: await digestSha256Hex(signed),
      signed: true,
    };
  } catch {
    return {
      rx5Bytes,
      rx5Sha256: await digestSha256Hex(rx5Bytes),
      signed: false,
    };
  }
}
