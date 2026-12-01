import { afterEach, describe, expect, it, vi } from 'vitest';
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import type { IncomingMessage, ServerResponse } from 'node:http';
import viteConfig, {
  createBrokerProxyAccess,
  createLocalDesktopDevBridgeState,
  getBrokerProxyTargets,
  learnBrokerOrigins,
  localBinaryTcpDevRoutingPlugin,
  parseDynamicProxyTarget,
  resolveLocalDevBridgeProxyPlan,
  resolveRtx5WsOrigin,
  validateProxyTarget,
} from '../../vite.config';
import { resolveProxyAddresses } from '../../viteBrokerProxyAddress';

vi.mock('../../viteBrokerProxyAddress', async importOriginal => ({
  ...await importOriginal<typeof import('../../viteBrokerProxyAddress')>(),
  resolveProxyAddresses: vi.fn(async () => [{ address: '8.8.8.8', family: 4 }]),
}));
const base = {
  API_HOST: 'https://service.achiever.orrnn.com', API_HOST_EXT: 'https://service.achiever.orrnn.com',
  WS_HOST: 'wss://service.achiever.orrnn.com', BROKER_ID: 'Achiever', DEFAULT_MT5_SERVER: 'Achiever Trading',
  DISCOVERY_BASE_URL: 'https://catalog.independent.example',
};
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe('canonical broker development proxy policy', () => {
  it.each(['https://service.achiever.orrnn.com', 'https://api.unrelated-financial.network', 'https://unknown-new-broker.example'])('accepts any configured broker %s without trusting compiled aliases', origin => {
    const env = { ...base, API_HOST: origin, API_HOST_EXT: origin, WS_HOST: origin.replace('https:', 'wss:'),
      VITE_RTX5_API_URL: 'https://service.orrnn.com', VITE_API_HOST: 'https://service.orrnn.com', VITE_WS_HOST: 'wss://service.orrnn.com' };
    expect(getBrokerProxyTargets(env).brokerApiTarget).toBe(origin);
    const access = createBrokerProxyAccess(env);
    expect(access.valid).toBe(true);
    expect(access.brokerOrigins.has(origin)).toBe(true);
    expect(access.trustedOrigins.has('https://service.orrnn.com')).toBe(false);
    expect(access.trustedOrigins.has(origin.replace('https:', 'http:'))).toBe(false);
  });
  it('accepts configured separate API and WS origins and every supported unprefixed family', () => {
    const env = { API_V2_URL: 'https://api.example', API_URL_EXT: 'https://accounts.example', RTX5_WS_URL: 'wss://quotes.example',
      BROKER_ID: 'new-broker', DEFAULT_MT5_SERVER: 'New Trading', BROKER_DISCOVERY_URL: 'https://catalog.example',
      BROKER_ALLOWED_ORIGINS: 'https://accounts.example,https://quotes.example' };
    expect(getBrokerProxyTargets(env)).toMatchObject({ valid: true, backendTarget: 'https://api.example', brokerApiTarget: 'https://accounts.example', wsTarget: 'wss://quotes.example', discoveryTarget: 'https://catalog.example' });
    expect([...createBrokerProxyAccess(env).brokerOrigins]).toEqual(['https://api.example', 'https://accounts.example', 'https://quotes.example']);
  });
  it.each([
    { API_HOST: '' }, { BROKER_ID: '' }, { DEFAULT_MT5_SERVER: '' },
    { API_HOST: 'https://user:password@service.achiever.orrnn.com' },
    { WS_HOST: 'ws://service.achiever.orrnn.com' }, { WS_HOST: 'wss://service.orrnn.com' },
  ])('blocks invalid pinned settings %j, including explicit dev exceptions', async invalid => {
    const env = { ...base, ...invalid, VITE_DEV_PROXY_ALLOWED_ORIGINS: 'https://service.orrnn.com' };
    const access = createBrokerProxyAccess(env);
    expect(access.valid).toBe(false);
    expect(access.trustedOrigins.size).toBe(0);
    expect(access.envAllowedOrigins.size).toBe(0);
    expect(getBrokerProxyTargets(env).brokerApiTarget).toBe('');
    expect(await validateProxyTarget(new URL('https://service.orrnn.com/api/v2/accounts'), access)).toMatchObject({ allowed: false });
    expect(resolveProxyAddresses).not.toHaveBeenCalled();
  });
  it('keeps catalog authority separate from broker credentials and preserves DNS validation', async () => {
    const access = createBrokerProxyAccess(base);
    expect(await validateProxyTarget(new URL(`${base.DISCOVERY_BASE_URL}/api/v2/broker/servers`), access)).toMatchObject({ allowed: false });
    expect(resolveProxyAddresses).not.toHaveBeenCalled();
    expect(await validateProxyTarget(new URL(`${base.DISCOVERY_BASE_URL}/api/v2/broker/servers`), access, 'discovery')).toMatchObject({ allowed: true });
    expect(resolveProxyAddresses).toHaveBeenCalledWith('catalog.independent.example', true);
  });
  it('requires an explicit dev allowlist before permitting private origins', async () => {
    const access = createBrokerProxyAccess({ ...base, DEV_PROXY_ALLOWED_ORIGINS: 'http://127.0.0.1:8100' });
    expect(await validateProxyTarget(new URL('http://127.0.0.1:8100/api/v2/instruments'), access)).toMatchObject({ allowed: true });
    expect(resolveProxyAddresses).toHaveBeenCalledWith('127.0.0.1', false);
    vi.clearAllMocks();
    expect(await validateProxyTarget(new URL('http://127.0.0.1:8200'), access)).toMatchObject({ allowed: false });
    expect(resolveProxyAddresses).not.toHaveBeenCalled();
  });
  it.each(['https://user:password@api.example', 'https://api.example/api', 'https://api.example?token=x', 'https://api.example#hash'])('rejects unsafe encoded proxy origin %s before forwarding credentials', origin => {
    expect(parseDynamicProxyTarget(`/__broker_api/${encodeURIComponent(origin)}/api/v2/accounts`, '/__broker_api')).toBeNull();
  });
  it('keeps query parameters in the request path while validating an origin-only destination', () => {
    const target = parseDynamicProxyTarget(`/__broker_api/${encodeURIComponent(base.API_HOST)}/api/v2/quotes?symbol=XAUUSD`, '/__broker_api');
    expect(target?.href).toBe(`${base.API_HOST}/api/v2/quotes?symbol=XAUUSD`);
  });
  it('learns only exact configured broker rows and never learns HTTP downgrades or suspended rows', () => {
    const access = createBrokerProxyAccess(base);
    learnBrokerOrigins(Buffer.from(JSON.stringify({ data: [
      { id: 'Orrnn', server_url: 'https://service.orrnn.com' },
      { broker_id: 'achiever', server_url: 'https://wrong-case.example' },
      { id: 'Achiever', server_url: 'https://matched-broker.example', ws_url: 'wss://matched-feed.example/ws/feed', backend_url: 'http://insecure.example' },
      { id: 'Achiever', server_url: 'https://suspended.example', active: false },
      { id: 'Achiever', server_url: 'https://private:secret@unsafe.example' },
    ] })), access);
    expect([...access.discoveredBrokerOrigins]).toEqual(['https://matched-broker.example', 'https://matched-feed.example']);
    learnBrokerOrigins(Buffer.from('not valid metadata'), access);
    expect(access.discoveredBrokerOrigins.size).toBe(0);
  });
  it('preserves the explicit desktop picker with validated public directory selections', () => {
    const access = createBrokerProxyAccess({ BACKEND_TARGET: 'desktop', DISCOVERY_BASE_URL: 'https://directory.example' });
    expect(access.valid).toBe(true);
    learnBrokerOrigins(Buffer.from(JSON.stringify([
      { id: 'broker-a', server_url: 'https://desktop-broker.example' },
      { id: 'broker-b', server_url: 'http://desktop-http.example' },
      { id: 'disabled', server_url: 'https://disabled.example', enabled: false },
      { id: 'invalid', server_url: 'https://credential:secret@unsafe.example' },
    ])), access);
    expect([...access.discoveredBrokerOrigins]).toEqual(['https://desktop-broker.example', 'http://desktop-http.example']);
  });
  it('keeps every static proxy on canonical targets with TLS verification enabled', async () => {
    for (const [name, value] of Object.entries({ ...base, VITE_RTX5_API_URL: 'https://service.orrnn.com' })) vi.stubEnv(name, value);
    if (typeof viteConfig !== 'function') throw new Error('Expected a Vite config factory');
    const config = await viteConfig({ mode: 'test', command: 'serve' });
    const proxies = config.server!.proxy!;
    expect((proxies['/__broker_api'] as { target: string }).target).toBe(base.API_HOST);
    expect((proxies['/__rtx5_binary_stream'] as { target: string }).target).toBe(base.API_HOST);
    expect((proxies['/__rtx5_binary_account_sub'] as { target: string }).target).toBe(base.API_HOST);
    expect((proxies['/__rtx5_binary_order_ws'] as { target: string; ws: boolean })).toMatchObject({ target: base.WS_HOST, ws: true });
    expect((proxies['/__rtx5_binary_order'] as { target: string }).target).toBe(base.API_HOST);
    expect((proxies['/rtx5-tcp-toolbar.js'] as { target: string }).target).toBe(base.API_HOST);
    expect(config.preview?.proxy).toBeTruthy();
    expect((config.preview!.proxy!['/__broker_api'] as { target: string }).target).toBe(base.API_HOST);
    expect((config.preview!.proxy!['/api'] as { target: string }).target).toBe(base.API_HOST);
    const proxyKeys = Object.keys(proxies);
    expect(proxyKeys.indexOf('/__rtx5_binary_order_ws')).toBeLessThan(proxyKeys.indexOf('/__rtx5_binary_order'));
    for (const proxy of Object.values(proxies)) expect((proxy as { secure: boolean }).secure).toBe(true);
    const source = readFileSync(resolve('vite.config.ts'), 'utf8');
    expect(source).not.toMatch(/rejectUnauthorized:\s*false|secure:\s*false/);
  });
});

describe('rtx5 binary order WS origin policy', () => {
  const backendOrigin = 'http://127.0.0.1:8443';
  it('rewrites a same-host tunnel origin to the backend origin', () => {
    expect(resolveRtx5WsOrigin({ origin: 'https://abc-5183.euw.devtunnels.ms', host: 'abc-5183.euw.devtunnels.ms', backendOrigin })).toBe(backendOrigin);
  });
  it('rewrites a same-host localhost origin with port', () => {
    expect(resolveRtx5WsOrigin({ origin: 'http://127.0.0.1:5199', host: '127.0.0.1:5199', backendOrigin })).toBe(backendOrigin);
    expect(resolveRtx5WsOrigin({ origin: 'http://localhost:5173', host: 'LOCALHOST:5173', backendOrigin })).toBe(backendOrigin);
  });
  it('keeps an absent origin absent', () => {
    expect(resolveRtx5WsOrigin({ origin: undefined, host: 'abc.devtunnels.ms', backendOrigin })).toBeUndefined();
    expect(resolveRtx5WsOrigin({ origin: '  ', host: 'abc.devtunnels.ms', backendOrigin })).toBeUndefined();
  });
  it('rejects foreign, malformed, credentialed or non-http origins', () => {
    expect(resolveRtx5WsOrigin({ origin: 'https://evil.example.com', host: 'abc.devtunnels.ms', backendOrigin })).toBeNull();
    expect(resolveRtx5WsOrigin({ origin: 'http://localhost:9999', host: '127.0.0.1:5199', backendOrigin })).toBeNull();
    expect(resolveRtx5WsOrigin({ origin: 'null', host: 'abc.devtunnels.ms', backendOrigin })).toBeNull();
    expect(resolveRtx5WsOrigin({ origin: 'https://u:p@abc.devtunnels.ms', host: 'abc.devtunnels.ms', backendOrigin })).toBeNull();
    expect(resolveRtx5WsOrigin({ origin: 'file://abc.devtunnels.ms', host: 'abc.devtunnels.ms', backendOrigin })).toBeNull();
    expect(resolveRtx5WsOrigin({ origin: 'https://abc.devtunnels.ms', host: undefined, backendOrigin })).toBeNull();
  });
});

describe('local Binary TCP dev bridge routing parity', () => {
  it('enables local bridge state only for loopback HTTP bridge targets', () => {
    expect(createLocalDesktopDevBridgeState('http://127.0.0.1:18403')).toEqual({
      backendOrigin: 'http://127.0.0.1:18403',
      generation: 1,
    });
    expect(createLocalDesktopDevBridgeState('http://localhost:18403/api')).toEqual({
      backendOrigin: 'http://localhost:18403',
      generation: 1,
    });
    expect(createLocalDesktopDevBridgeState('https://127.0.0.1:18403')).toBeNull();
    expect(createLocalDesktopDevBridgeState('https://service.orrnn.com')).toBeNull();
    expect(createLocalDesktopDevBridgeState('')).toBeNull();
  });

  it('routes unauthenticated multi-broker login cookielessly to the selected broker without touching session cookies', () => {
    const state = createLocalDesktopDevBridgeState('http://127.0.0.1:18403')!;
    expect(resolveLocalDevBridgeProxyPlan({
      method: 'POST',
      pathname: '/api/v2/auth/login',
      targetOrigin: 'http://127.0.0.1:18403',
      headers: {
        cookie: 'rtx5_wt_sid=orrnn-session',
        'x-rtx5-expected-broker': 'yo4x',
        'x-rtx5-expected-tcp': '185.126.217.108:4443',
        'x-rtx5-route-generation': '1',
      },
    }, state)).toEqual({
      kind: 'forward',
      stripRequestHeaders: ['cookie', 'x-rtx5-session', 'x-rtx5-route-generation'],
      setRequestHeaders: { 'x-broker-id': 'yo4x' },
      stripResponseHeaders: ['set-cookie'],
    });
  });

  it('keeps authenticated requests bound to the session cookie even if expected broker headers are present', () => {
    const state = createLocalDesktopDevBridgeState('http://127.0.0.1:18403')!;
    expect(resolveLocalDevBridgeProxyPlan({
      method: 'POST',
      pathname: '/api/v2/auth/login',
      targetOrigin: 'http://127.0.0.1:18403',
      headers: {
        authorization: 'Bearer existing-token',
        cookie: 'rtx5_wt_sid=orrnn-session',
        'x-rtx5-expected-broker': 'yo4x',
        'x-rtx5-expected-tcp': '185.126.217.108:4443',
        'x-rtx5-route-generation': '1',
      },
    }, state)).toEqual({
      kind: 'forward',
      stripRequestHeaders: ['x-rtx5-route-generation'],
      setRequestHeaders: {},
      stripResponseHeaders: [],
    });
  });

  it('rejects requests carrying a stale or ambiguous route generation', () => {
    const state = createLocalDesktopDevBridgeState('http://127.0.0.1:18403')!;
    state.generation = 2;
    expect(resolveLocalDevBridgeProxyPlan({
      method: 'POST',
      pathname: '/api/v2/auth/login',
      targetOrigin: 'http://127.0.0.1:18403',
      headers: { 'x-rtx5-route-generation': '1' },
    }, state)).toEqual({ kind: 'reject', status: 403, code: 'BROKER_MISMATCH' });

    expect(resolveLocalDevBridgeProxyPlan({
      method: 'GET',
      pathname: '/api/v2/account/100001',
      targetOrigin: 'http://127.0.0.1:18403',
      headers: { 'x-rtx5-route-generation': ['2', '2'] },
    }, state)).toEqual({ kind: 'reject', status: 403, code: 'BROKER_MISMATCH' });
  });

  it('strips unpaired X-RTX5-Expected-TCP on same-session relogin and leaves non-bridge origins untouched', () => {
    const state = createLocalDesktopDevBridgeState('http://127.0.0.1:18403')!;
    expect(resolveLocalDevBridgeProxyPlan({
      method: 'POST',
      pathname: '/api/v2/auth/login',
      targetOrigin: 'http://127.0.0.1:18403',
      headers: {
        'x-rtx5-expected-tcp': '51.195.188.172:4443',
        'x-rtx5-route-generation': '1',
      },
    }, state)).toEqual({
      kind: 'forward',
      stripRequestHeaders: ['x-rtx5-route-generation', 'x-rtx5-expected-tcp'],
      setRequestHeaders: {},
      stripResponseHeaders: [],
    });

    expect(resolveLocalDevBridgeProxyPlan({
      method: 'POST',
      pathname: '/api/v2/auth/login',
      targetOrigin: 'https://service.achiever.orrnn.com',
      headers: { 'x-rtx5-route-generation': '999' },
    }, state)).toEqual({ kind: 'pass' });
  });

  it('matches localhost/127.0.0.1 loopback aliases and isolates broker health probes', () => {
    const state = createLocalDesktopDevBridgeState('http://127.0.0.1:18403')!;
    expect(resolveLocalDevBridgeProxyPlan({
      method: 'POST',
      pathname: '/api/v2/auth/login',
      targetOrigin: 'http://localhost:18403',
      headers: {
        cookie: 'rtx5_wt_sid=orrnn-session',
        'x-rtx5-expected-broker': 'orrnn',
        'x-rtx5-expected-tcp': '51.195.188.172:4443',
        'x-rtx5-route-generation': '1',
      },
    }, state)).toEqual({
      kind: 'forward',
      stripRequestHeaders: ['cookie', 'x-rtx5-session', 'x-rtx5-route-generation'],
      setRequestHeaders: { 'x-broker-id': 'orrnn' },
      stripResponseHeaders: ['set-cookie'],
    });

    expect(resolveLocalDevBridgeProxyPlan({
      method: 'GET',
      pathname: '/health',
      targetOrigin: 'http://127.0.0.1:18403',
      headers: {
        cookie: 'rtx5_wt_sid=orrnn-session',
        'x-rtx5-expected-broker': 'yo4x',
        'x-rtx5-expected-tcp': '185.126.217.108:4443',
        'x-rtx5-route-generation': '1',
      },
    }, state)).toEqual({
      kind: 'forward',
      stripRequestHeaders: ['cookie', 'x-rtx5-session', 'x-rtx5-route-generation'],
      setRequestHeaders: { 'x-broker-id': 'yo4x' },
      stripResponseHeaders: ['set-cookie'],
    });
  });

  it('serves /runtime-config.js with bridge API_HOST, TCP_SERVER_ADDR, and TCP_ROUTE_GENERATION even when VITE_LOCAL_NGINX_PREVIEW is unset', async () => {
    const state = createLocalDesktopDevBridgeState('http://127.0.0.1:18403')!;
    const plugin = localBinaryTcpDevRoutingPlugin({
      VITE_BACKEND_TARGET: 'desktop',
      VITE_API_HOST: 'http://127.0.0.1:18403',
      VITE_API_HOST_EXT: 'http://127.0.0.1:18403',
      VITE_WS_HOST: 'ws://127.0.0.1:18403',
      VITE_DISCOVERY_BASE_URL: 'http://127.0.0.1:18403',
      VITE_BROKER_TCP_ADDR: '51.195.188.172:4443',
      VITE_BROKER_ID: 'orrnn',
      VITE_BROKER_NAME: 'Orrnn',
    }, 'http://127.0.0.1:18403', state, true);

    type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
    let middleware: Middleware | undefined;
    const configureServer = plugin.configureServer as ((server: { middlewares: { use: (fn: Middleware) => void } }) => void) | undefined;
    configureServer?.({
      middlewares: {
        use: (fn) => { middleware = fn; },
      },
    });
    expect(middleware).toBeTypeOf('function');

    const response = await new Promise<{ statusCode: number; body: string }>((resolvePromise) => {
      const res = {
        statusCode: 0,
        headers: {} as Record<string, unknown>,
        setHeader(name: string, value: unknown) { this.headers[name.toLowerCase()] = value; },
        end(chunk?: unknown) { resolvePromise({ statusCode: this.statusCode, body: String(chunk ?? '') }); },
      };
      middleware!(
        { url: '/runtime-config.js', method: 'GET', headers: {} } as IncomingMessage,
        res as unknown as ServerResponse,
        () => resolvePromise({ statusCode: 404, body: '' }),
      );
    });

    expect(response.statusCode).toBe(200);
    const sandboxWindow: Record<string, unknown> = {
      location: { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:5173' },
      navigator: { userAgent: 'Mozilla/5.0' },
    };
    vm.runInNewContext(response.body, { window: sandboxWindow, navigator: sandboxWindow.navigator });
    expect(sandboxWindow.__RTX_RUNTIME_CONFIG__).toMatchObject({
      BACKEND_TARGET: 'desktop',
      API_HOST: 'http://127.0.0.1:18403',
      BROKER_ID: 'orrnn',
      TCP_SERVER_ADDR: '51.195.188.172:4443',
      TCP_ROUTE_GENERATION: '1',
    });
    expect(sandboxWindow.__RTX5_RUNTIME_CONFIG__).toBe(sandboxWindow.__RTX_RUNTIME_CONFIG__);
  });
});
