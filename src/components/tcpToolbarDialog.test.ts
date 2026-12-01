import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const WEB_TOOLBAR_PATH = resolve(process.cwd(), 'web-terminal-server/tcp_toolbar.js');
const DESKTOP_TOOLBAR_PATH = resolve(process.cwd(), 'desktop-clients/clientcore/tcp_toolbar.js');

const mockStatusPayload = {
  connected: true,
  target_tcp: '51.195.188.172:4443',
  broker_id: 'named-broker-routing',
  broker_name: 'Orrnn',
  rtt_ms: 174.7,
  avg_rtt_ms: 178.29,
  dll_verified: true,
  cipher: 'X25519 + HKDF-SHA256 + AES-256-GCM',
  ota: {
    enabled: true,
    channel: 'production',
    up_to_date: true,
    release_id: 'rtx5-tcp-ota-20261118-135014',
    ui_source: 'ota-hot-cache',
  },
};

type ToolbarWindow = Window & {
  __RTX5_TCP_TOOLBAR__?: boolean;
  __RTX5_BROKER_DISPLAY__?: unknown;
  __RTX5_TCP_STATUS__?: unknown;
  rtx5OpenTcpEndpointDialog?: () => Promise<void>;
  rtx5CheckOTAUpdate?: () => Promise<unknown>;
  rtx5SetOTAChannel?: (channel: string) => Promise<unknown>;
};

function loadEmbeddedScript(scriptPath: string) {
  delete (window as ToolbarWindow).__RTX5_BROKER_DISPLAY__;
  localStorage.removeItem('rtx5_broker_routing_handles_v1');
  const displayScript = readFileSync(resolve(dirname(scriptPath), 'broker_display_name.js'), 'utf8');
  window.eval(displayScript + readFileSync(scriptPath, 'utf8'));
}

function loadToolbarScript(scriptPath: string) {
  const win = window as ToolbarWindow;
  delete win.__RTX5_TCP_TOOLBAR__;
  loadEmbeddedScript(scriptPath);
}

it('embeds byte-identical broker caption helpers in desktop and web', () => {
  const readHelper = (toolbar: string) => readFileSync(resolve(dirname(toolbar), 'broker_display_name.js'));
  expect(readHelper(DESKTOP_TOOLBAR_PATH).equals(readHelper(WEB_TOOLBAR_PATH))).toBe(true);
});

describe.each([
  ['web-terminal-server/tcp_toolbar.js', WEB_TOOLBAR_PATH, false],
  ['desktop-clients/clientcore/tcp_toolbar.js', DESKTOP_TOOLBAR_PATH, true],
])('%s', (_label, scriptPath, hasChannelSelector) => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    document.head.innerHTML = '';
    document.body.innerHTML = '';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/tcp-client/status')) {
        return new Response(JSON.stringify(mockStatusPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/tcp-client/brokers')) {
        return new Response(
          JSON.stringify([
            {
              broker_id: 'named-broker-routing',
              broker_name: 'Orrnn',
              tcp_addr: '51.195.188.172:4443',
              online: true,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/tcp-client/ota-check')) {
        return new Response(JSON.stringify({ ok: true, ota: mockStatusPayload.ota }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/tcp-client/ota-channel')) {
        return new Response(
          JSON.stringify({
            ok: true,
            channel: 'beta',
            ota: { ...mockStatusPayload.ota, channel: 'beta' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    delete (window as ToolbarWindow).__RTX5_TCP_TOOLBAR__;
  });

  it('hides internal IP, port, protocol, cipher, DLL, OTA hashes, and status pill while keeping backdrop clear and text white', async () => {
    loadToolbarScript(scriptPath);
    await (window as ToolbarWindow).rtx5OpenTcpEndpointDialog?.();

    const styleEl = document.getElementById('rtx5-tcp-dialog-styles');
    expect(styleEl).not.toBeNull();
    const css = styleEl?.textContent ?? '';
    expect(css).toContain('background: transparent !important;');
    expect(css).toContain('backdrop-filter: none !important;');
    expect(css).toContain('-webkit-backdrop-filter: none !important;');
    expect(css).not.toContain('backdrop-filter:blur');
    expect(css).not.toContain('backdrop-filter: blur');

    // App-native theme surfaces and pure white dark-mode text
    expect(css).toContain('var(--bg-secondary');
    expect(css).toContain('var(--bg-quaternary');
    expect(css).toContain('var(--border-primary');
    expect(css).toContain('--tcp-text: #ffffff;');
    expect(css).toContain('var(--rtx-dark-accent');
    expect(css).toContain('var(--rtx-light-elevated');
    expect(css).toContain('var(--rtx-light-accent');
    expect(css).not.toMatch(/#(34d399|7dd3fc|60a5fa|10b981|fbbf24|0f172a|020617)/i);

    const backdrop = document.getElementById('rtx5-tcp-endpoint-backdrop');
    expect(backdrop).not.toBeNull();
    const sheet = backdrop?.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(sheet).not.toBeNull();
    expect(sheet?.getAttribute('aria-modal')).toBe('true');

    // Must not expose any internal infrastructure info in the DOM
    const html = sheet?.innerHTML ?? '';
    const text = sheet?.textContent ?? '';
    expect(html).not.toContain('51.195.188.172');
    expect(html).not.toContain(':4443');
    expect(html).not.toContain('rtx5_guard.dll');
    expect(html).not.toContain('X25519');
    expect(html).not.toContain('AES-256-GCM');
    expect(html).not.toContain('RTX\\x05');
    expect(html).not.toContain('Ed25519');
    expect(html).not.toContain('ota-hot-cache');
    expect(html).not.toContain('rtx5-tcp-ota-20261118-135014');
    expect(text).not.toContain('CONNECTED · BINARY TCP');
    expect(document.getElementById('rtx5-tcp-status-pill')).toBeNull();
    expect(sheet?.querySelector('.rtx5-tcp-emblem')).toBeNull();
    expect(document.getElementById('rtx5-tcp-addr-input')).toBeNull();
    expect(document.getElementById('rtx5-tcp-id-input')).toBeNull();

    // Displays clean user-facing connection info
    expect(document.getElementById('rtx5-tcp-server-name')?.textContent).toBe('Orrnn');
    expect(document.getElementById('rtx5-tcp-conn-state')?.textContent).toBe('Connected');
    expect(document.getElementById('rtx5-tcp-rtt-main')?.textContent).toBe('174.7 ms (avg 178.3 ms)');
    expect(document.getElementById('rtx5-tcp-security-state')?.textContent).toBe('Encrypted & Verified');
    expect(document.getElementById('rtx5-ota-status-line')?.textContent).toBe('Up to date');

    const channelSelect = document.getElementById('rtx5-ota-channel-select');
    if (hasChannelSelector) {
      expect(channelSelect).not.toBeNull();
    } else {
      expect(channelSelect).toBeNull();
    }
  });

  it('shows Broker for unnamed links and keeps their routing identities distinct', async () => {
    const originalMock = globalThis.fetch;
    const active = { broker_id: 'active-routing', broker_name: '', tcp_addr: '192.0.2.1:4443' };
    const other = { broker_id: 'other-routing', broker_name: 'other-routing', tcp_addr: '192.0.2.2:4443' };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/tcp-client/status')) {
        return Response.json({ ...mockStatusPayload, ...active, target_tcp: active.tcp_addr });
      }
      if (url.includes('/api/tcp-client/brokers')) return Response.json([active, other]);
      return originalMock(input, init);
    });
    loadToolbarScript(scriptPath);
    await (window as ToolbarWindow).rtx5OpenTcpEndpointDialog?.();

    expect(document.getElementById('rtx5-tcp-server-name')?.textContent).toBe('Broker');
    const select = document.querySelector<HTMLSelectElement>('#rtx5-tcp-broker-select')!;
    expect(Array.from(select.options, option => option.textContent)).toEqual(['Broker', 'Broker']);
    expect(select.selectedIndex).toBe(0);
    select.selectedIndex = 1;
    select.dispatchEvent(new Event('change'));
    expect(document.getElementById('rtx5-tcp-save-label')?.textContent).toBe('Connect');
  });

  it('shows Broker when status fetch fails and the runtime name is a lookup alias', async () => {
    vi.stubGlobal('__RTX5_RUNTIME_CONFIG__', {
      BROKER_ID: 'unnamed-routing',
      BROKER_NAME: 'legacy-alias (TCP)',
      BROKER_LOOKUP_ALIAS: 'legacy-alias',
    });
    const originalMock = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/tcp-client/status')) return new Response(null, { status: 503 });
      if (url.includes('/api/tcp-client/brokers')) return Response.json([]);
      return originalMock(input, init);
    });

    try {
      loadToolbarScript(scriptPath);
      await (window as ToolbarWindow).rtx5OpenTcpEndpointDialog?.();

      expect(document.getElementById('rtx5-tcp-server-name')?.textContent).toBe('Broker');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('screens both feed field spellings and lookup alias prefixes in broker captions', async () => {
    const originalMock = globalThis.fetch;
    const active = { broker_id: 'current', broker_name: 'legacy-route (TCP)', lookup_alias: 'legacy-route', tcp_addr: '192.0.2.1:4443' };
    const snake = { broker_id: 'desk-a', broker_name: 'desk-feed-a', feed_broker_id: 'desk-feed-a', tcp_addr: '192.0.2.2:4443' };
    const camel = { broker_id: 'desk-b', broker_name: 'desk-feed-b (TCP)', feedBrokerId: 'desk-feed-b', tcp_addr: '192.0.2.3:4443' };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/tcp-client/status')) return Response.json({ ...mockStatusPayload, ...active });
      if (url.includes('/api/tcp-client/brokers')) return Response.json([active, snake, camel]);
      return originalMock(input, init);
    });
    loadToolbarScript(scriptPath);
    await (window as ToolbarWindow).rtx5OpenTcpEndpointDialog?.();

    expect(document.getElementById('rtx5-tcp-server-name')?.textContent).toBe('Broker');
    const select = document.querySelector<HTMLSelectElement>('#rtx5-tcp-broker-select')!;
    expect(Array.from(select.options, option => option.textContent)).toEqual(['Broker', 'Broker', 'Broker']);
  });

  it.each([false, true])('screens aliases by owner and endpoint with reversed rows %s', async reverse => {
    const publicName = 'Public Branding Markets';
    const alias = { broker_id: 'desk-a', broker_name: publicName, lookup_alias: publicName, tcp_addr: '192.0.2.1:4443' };
    const sameOwner = { broker_id: 'desk-a', broker_name: publicName, tcp_addr: '192.0.2.2:4443' };
    const otherOwner = { broker_id: 'desk-b', broker_name: publicName, tcp_addr: '192.0.2.3:4443' };
    const rows = [alias, sameOwner, otherOwner];
    if (reverse) rows.reverse();
    const originalMock = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/tcp-client/brokers')) return Response.json(rows);
      return originalMock(input, init);
    });
    loadToolbarScript(scriptPath);
    await (window as ToolbarWindow).rtx5OpenTcpEndpointDialog?.();

    const select = document.querySelector<HTMLSelectElement>('#rtx5-tcp-broker-select')!;
    expect(Array.from(select.options, option => option.textContent))
      .toEqual(rows.map(row => row === alias ? 'Broker' : publicName));
  });

  it('refreshes live latency and status and supports Escape dismissal', async () => {
    loadToolbarScript(scriptPath);
    await (window as ToolbarWindow).rtx5OpenTcpEndpointDialog?.();

    window.dispatchEvent(
      new CustomEvent('rtx5-tcp-status', {
        detail: { ...mockStatusPayload, connected: false, rtt_ms: 42.5, avg_rtt_ms: 45.1 },
      }),
    );
    expect(document.getElementById('rtx5-tcp-conn-state')?.textContent).toBe('Reconnecting');
    expect(document.getElementById('rtx5-tcp-rtt-main')?.textContent).toBe('42.5 ms (avg 45.1 ms)');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('rtx5-tcp-endpoint-backdrop')).toBeNull();
  });

  it('closes on clean backdrop click without closing when dragging from inside the sheet', async () => {
    loadToolbarScript(scriptPath);
    await (window as ToolbarWindow).rtx5OpenTcpEndpointDialog?.();

    const backdrop = document.getElementById('rtx5-tcp-endpoint-backdrop') as HTMLElement;
    const sheet = backdrop.querySelector('.rtx5-tcp-sheet') as HTMLElement;

    sheet.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.getElementById('rtx5-tcp-endpoint-backdrop')).not.toBeNull();

    backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.getElementById('rtx5-tcp-endpoint-backdrop')).toBeNull();
  });
});

describe.each(['web-terminal-server', 'desktop-clients/clientcore'])('%s security drawer', dir => {
  it.each([200, 503])('shows public overview names with pending status and HTTP %s', async status => {
    vi.useFakeTimers();
    vi.stubGlobal('__RTX5_RUNTIME_CONFIG__', {
      BROKER_ID: 'boot', BROKER_LOOKUP_ALIAS: 'boot-route', lookupOnlyHandles: ['AnimeshFX-Live', 'FXTrust-TCP-Live', 'fxtrust-tcp', 'active-route'],
    });
    let resolveStatus!: (response: Response) => void;
    const pendingStatus = new Promise<Response>(resolve => { resolveStatus = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/tcp-client/status')) {
        return pendingStatus;
      }
      return Response.json({
        brokers: [
          { broker_id: 'boot', broker_name: 'boot-route (TCP)' },
          { broker_id: 'active-id', broker_name: 'active-route' },
          { broker_id: 'another-id', broker_name: 'active-route' },
          { broker_id: 'unmarked-1', broker_name: 'ANIMESHFX-LIVE' },
          { broker_id: 'unmarked-2', broker_name: 'FXTrust-TCP-Live (TCP)' },
          { broker_id: 'public-id', broker_name: 'Public Markets' },
          { broker_id: 'alias-id', broker_name: 'Public Markets', lookup_alias: 'Public Markets' },
        ],
        alerts: [{ severity: 'HIGH', broker_id: 'active-id', code: 'TEST_ALERT', message: 'Route-bearing alert detail' }],
      });
    }));
    try {
      loadEmbeddedScript(resolve(process.cwd(), dir, 'security_drawer.js'));
      document.getElementById('rtx5-sec-fab')?.click();
      const names = () => Array.from(
        document.querySelector('#rtx5-sec-content button[onclick*="reset-hwid"]')
          ?.closest('.rtx5-scard')?.querySelectorAll('.rtx5-srow > strong') ?? [],
        name => name.textContent,
      );
      await vi.waitFor(() => expect(names()).toEqual([...Array(5).fill('Broker'), 'Public Markets', 'Broker']));
      const confirm = vi.fn(() => false);
      const prompt = vi.fn(() => null);
      vi.stubGlobal('confirm', confirm);
      vi.stubGlobal('prompt', prompt);
      const win = window as unknown as { __rtx5SecAction: (action: string, id: string) => Promise<void> };
      await win.__rtx5SecAction('reset-hwid', 'public-id');
      expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('for Public Markets so'));
      const issueInput = document.getElementById('rtx5-iss-id') as HTMLInputElement;
      issueInput.value = 'draft';
      resolveStatus(Response.json({ broker_id: 'ACTIVE-ID', lookup_alias: 'active-route', ota: { channel: 'beta' } }, { status }));
      await pendingStatus;
      await vi.waitFor(() => {
        const content = document.getElementById('rtx5-sec-content')?.textContent;
        expect(content).toContain('Broker: Broker');
        expect(content).not.toMatch(/active-id|another-id|boot-route|Route-bearing alert detail/);
        expect(names()).toEqual([...Array(5).fill('Broker'), 'Public Markets', 'Broker']);
        expect(document.getElementById('rtx5-sec-local-channel')?.textContent).toBe(status === 200 ? 'beta' : 'production');
      });
      expect(document.getElementById('rtx5-iss-id')).toBe(issueInput);
      expect(issueInput.value).toBe('draft');
      await win.__rtx5SecAction('reset-hwid', 'public-id');
      expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('for Public Markets so'));
      await win.__rtx5SecAction('reset-hwid', 'active-id');
      await win.__rtx5SecAction('update-ip', 'active-id');
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('for Broker so'));
      expect(prompt).toHaveBeenCalledWith(expect.stringContaining('for Broker:'), expect.any(String));
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      document.head.innerHTML = '';
      document.body.innerHTML = '';
      delete (window as Window & { __RTX5_TCP_SECURITY_DRAWER__?: boolean }).__RTX5_TCP_SECURITY_DRAWER__;
    }
  });
});

it('keeps the web license filename for saving and omits the path from the confirmation', async () => {
  vi.useFakeTimers();
  const alert = vi.fn();
  const saveFile = vi.fn();
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.stubGlobal('alert', alert);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    if (String(input).endsWith('/issue')) return Response.json({ certificate: {} });
    if (String(input).endsWith('/save-file')) {
      saveFile(JSON.parse(String(options?.body)));
      return Response.json({ saved_paths: ['/private/desk-route-broker.lic'] });
    }
    return Response.json({});
  }));
  try {
    loadEmbeddedScript(resolve(process.cwd(), 'web-terminal-server/security_drawer.js'));
    document.getElementById('rtx5-sec-fab')?.click();
    await vi.waitFor(() => expect(document.getElementById('rtx5-iss-id')).not.toBeNull());
    (document.getElementById('rtx5-iss-id') as HTMLInputElement).value = 'desk-route';
    (document.getElementById('rtx5-iss-ip') as HTMLInputElement).value = '192.0.2.10';
    const win = window as unknown as { __rtx5SecAction: (action: string) => Promise<void> };
    await win.__rtx5SecAction('issue');
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ filename: 'desk-route-broker.lic' }));
    expect(alert.mock.calls).toEqual([['Signed broker.lic saved.']]);
  } finally {
    download.mockRestore();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
    delete (window as Window & { __RTX5_TCP_SECURITY_DRAWER__?: boolean }).__RTX5_TCP_SECURITY_DRAWER__;
  }
});
