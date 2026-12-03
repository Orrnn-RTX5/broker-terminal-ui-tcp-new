import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SessionReason = 'token_rotation' | 'login' | 'logout' | 'broker_url_change' | 'account_change';

const harness = vi.hoisted(() => ({
  token: '',
  accountLogin: 0,
  sessionListener: null as null | ((reason: SessionReason) => void),
  syncTokenCalls: [] as Array<string | null | undefined>,
  accountSubPosts: [] as Array<{ login: number; token: string }>,
}));

vi.mock('../config/backendTarget.js', () => ({ isDesktopBackendTarget: () => true }));
vi.mock('./binaryTcpOrderClient', () => ({
  getActiveBinaryTcpOrderCount: () => 0,
  getBinaryTcpOrderActiveDurationMs: () => 0,
  onBinaryTcpOrdersIdle: () => () => {},
  prewarmBinaryOrderSocket: () => {},
  syncBinaryOrderAuthToken: (token?: string | null) => {
    harness.syncTokenCalls.push(token);
  },
}));
vi.mock('./brokerSession', () => ({
  getAccessToken: () => harness.token,
  getAccountLogin: () => harness.accountLogin,
  onSessionChange: (cb: (reason: SessionReason) => void) => {
    harness.sessionListener = cb;
    return () => {
      if (harness.sessionListener === cb) harness.sessionListener = null;
    };
  },
}));
vi.mock('./desktopBrokerRouting', () => ({
  getDesktopTcpRoute: () => ({ generation: 'gen-1', tcpAddr: '127.0.0.1:4443' }),
}));

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const fakeJwt = (payload: Record<string, unknown>) =>
  `${b64url({ alg: 'none' })}.${b64url(payload)}.sig`;

function decodeAccountSubBody(body: BodyInit | null | undefined): { login: number; token: string } {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body as ArrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const login = Number(view.getBigInt64(0, true));
  const tokenLen = view.getUint16(8, true);
  const token = new TextDecoder().decode(bytes.subarray(10, 10 + tokenLen));
  return { login, token };
}

type StreamModule = typeof import('./binaryTcpMarketStream');

describe('BinaryTcpMarketStream session isolation & reconnect state recovery', () => {
  let mod: StreamModule;
  let streamResolvers: Array<{
    resolveBody: () => void;
    rejectRead: (err: unknown) => void;
  }>;
  let capturedHeaders: Array<{ url: string; headers: Record<string, string> }>;

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    harness.token = '';
    harness.accountLogin = 0;
    harness.sessionListener = null;
    harness.syncTokenCalls = [];
    harness.accountSubPosts = [];
    streamResolvers = [];
    capturedHeaders = [];

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      capturedHeaders.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      if (url === '/__rtx5_binary_account_sub') {
        harness.accountSubPosts.push(decodeAccountSubBody(init?.body));
        return { ok: true, status: 200 };
      }
      if (url === '/__rtx5_binary_stream') {
        const signal = init?.signal as AbortSignal;
        let resolveBody!: () => void;
        const bodyReady = new Promise<void>((resolve) => { resolveBody = resolve; });
        let rejectRead!: (err: unknown) => void;
        const entry = { resolveBody, rejectRead: (err: unknown) => { rejectRead?.(err); } };
        streamResolvers.push(entry);
        await bodyReady;
        return {
          ok: true,
          status: 200,
          body: {
            getReader: () => ({
              read: () => new Promise((_, reject) => {
                rejectRead = reject;
                const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
                if (signal?.aborted) {
                  onAbort();
                  return;
                }
                signal?.addEventListener('abort', onAbort, { once: true });
              }),
            }),
          },
        };
      }
      return { ok: true, status: 200 };
    }));

    mod = await import('./binaryTcpMarketStream');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('never falls back to localStorage account_login, rtx_last_login, or rtx_saved_username', () => {
    localStorage.setItem('account_login', '999001');
    localStorage.setItem('rtx_last_login', '999002');
    localStorage.setItem('rtx_saved_username', '999003');

    // Unauthenticated
    harness.token = '';
    harness.accountLogin = 0;
    mod.binaryTcpMarketStream.syncAccountSubscription(undefined, true);
    expect(harness.accountSubPosts.at(-1)).toEqual({ login: 0, token: '' });

    // Token without account_login claim and getAccountLogin() unset (0)
    harness.token = fakeJwt({ sub: 'user-without-login' });
    harness.accountLogin = 0;
    mod.binaryTcpMarketStream.syncAccountSubscription(undefined, true);
    expect(harness.accountSubPosts.at(-1)).toEqual({ login: 0, token: '' });

    // Valid session login resolves normally
    harness.accountLogin = 200555;
    mod.binaryTcpMarketStream.syncAccountSubscription(undefined, true);
    expect(harness.accountSubPosts.at(-1)).toEqual({ login: 200555, token: harness.token });
  });

  it('clears cached market/deferred state and unbinds on logout and account_change', async () => {
    const internals = mod.binaryTcpMarketStream as unknown as {
      latestTicks: Map<string, unknown>;
      latestM1Candles: Map<string, unknown>;
      latestDepths: Map<string, unknown>;
      deferredTradeEvents: unknown[];
      boundAccountKey: string | null;
    };

    harness.token = fakeJwt({ account_login: 200001 });
    mod.binaryTcpMarketStream.syncAccountSubscription(undefined, true);
    await Promise.resolve();
    expect(internals.boundAccountKey).toContain('200001:');

    internals.latestTicks.set('EURUSD', { symbol: 'EURUSD', bid: 1.1, ask: 1.1002 });
    internals.latestM1Candles.set('EURUSD', { symbol: 'EURUSD', time: 1000, close: 1.1 });
    internals.latestDepths.set('EURUSD', { symbol: 'EURUSD', bids: [], asks: [] });
    internals.deferredTradeEvents.push({ eventKind: 1, accountLogin: 200001 });

    // Logout must clear all caches and force unbind login=0 even if token hasn't cleared yet
    harness.sessionListener?.('logout');
    await Promise.resolve();
    expect(internals.latestTicks.size).toBe(0);
    expect(internals.latestM1Candles.size).toBe(0);
    expect(internals.latestDepths.size).toBe(0);
    expect(internals.deferredTradeEvents).toHaveLength(0);
    expect(harness.accountSubPosts.at(-1)).toEqual({ login: 0, token: '' });
    expect(harness.syncTokenCalls.at(-1)).toBe('');

    // Re-seed account A state then switch to account B
    harness.token = fakeJwt({ account_login: 200001 });
    mod.binaryTcpMarketStream.syncAccountSubscription(undefined, true);
    await Promise.resolve();
    internals.latestTicks.set('GBPUSD', { symbol: 'GBPUSD', bid: 1.3, ask: 1.3002 });
    internals.latestM1Candles.set('GBPUSD', { symbol: 'GBPUSD', time: 2000, close: 1.3 });
    internals.latestDepths.set('GBPUSD', { symbol: 'GBPUSD', bids: [], asks: [] });

    harness.token = fakeJwt({ account_login: 200002 });
    harness.sessionListener?.('account_change');
    await Promise.resolve();
    expect(internals.latestTicks.size).toBe(0);
    expect(internals.latestM1Candles.size).toBe(0);
    expect(internals.latestDepths.size).toBe(0);
    expect(harness.accountSubPosts.at(-1)).toEqual({ login: 200002, token: harness.token });
  });

  it('transitions false -> true cleanly on forceReconnect without superseded stream clobbering connected state', async () => {
    const states: boolean[] = [];
    const off = mod.binaryTcpMarketStream.onStateChange((connected) => {
      states.push(connected);
    });
    try {
      expect(states).toEqual([false]);
      expect(streamResolvers).toHaveLength(1);

      // Stream 1 opens -> false -> true
      streamResolvers[0].resolveBody();
      await Promise.resolve();
      await Promise.resolve();
      expect(mod.binaryTcpMarketStream.isConnected()).toBe(true);
      expect(states).toEqual([false, true]);

      // Force reconnect while connected -> synchronously drops to false, starts Stream 2
      mod.binaryTcpMarketStream.forceReconnect();
      expect(mod.binaryTcpMarketStream.isConnected()).toBe(false);
      expect(streamResolvers).toHaveLength(2);

      // Stream 2 opens -> true, even if Stream 1's finally finishes afterwards
      streamResolvers[1].resolveBody();
      await Promise.resolve();
      await Promise.resolve();
      expect(mod.binaryTcpMarketStream.isConnected()).toBe(true);
      expect(states).toEqual([false, true, false, true]);
    } finally {
      off();
    }
  });

  it('sends a shared per-tab X-RTX5-Tab-Id header on /__rtx5_binary_stream and /__rtx5_binary_account_sub', async () => {
    harness.token = fakeJwt({ account_login: 200001 });
    const off = mod.binaryTcpMarketStream.onStateChange(() => undefined);
    try {
      expect(streamResolvers).toHaveLength(1);
      streamResolvers[0].resolveBody();
      await Promise.resolve();
      await Promise.resolve();

      const streamReq = capturedHeaders.find((entry) => entry.url === '/__rtx5_binary_stream');
      const subReq = capturedHeaders.find((entry) => entry.url === '/__rtx5_binary_account_sub');
      expect(streamReq?.headers['X-RTX5-Tab-Id']).toBeTruthy();
      expect(subReq?.headers['X-RTX5-Tab-Id']).toBe(streamReq?.headers['X-RTX5-Tab-Id']);
    } finally {
      off();
    }
  });
});
