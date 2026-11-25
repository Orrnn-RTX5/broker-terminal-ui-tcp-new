import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_SYNC_EVENT_KIND, type DecodedWorkspaceSyncEvent, type WorkspaceSyncEventListener } from '../../services/binaryTcpMarketStream';
import { useAppStore } from '../../store/useAppStore';
import { AlgoConsentModal } from './AlgoConsentModal';
import { LiveBotsPanel } from './LiveBotsPanel';
import {
  DEFAULT_ALGO_WAIVER_VERSION,
  createLiveBotsService,
  type AlgoBotInstance,
  type AlgoConsentStatus,
} from './liveBotsService';

const DEMO_SHA256 = 'a'.repeat(64);
const BOT_UUID = '11111111-1111-4111-8111-111111111111';
const SCRIPT_UUID = '22222222-2222-4222-8222-222222222222';

function makeJsonResponse(status: number, body: unknown): Response {
  const serialized = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => serialized,
    json: async () => body,
  } as unknown as Response;
}

function makeBot(overrides: Partial<AlgoBotInstance> = {}): AlgoBotInstance {
  return {
    rev: 10,
    bot_id: BOT_UUID,
    broker_id: 'orrnn-demo',
    account_login: 200001,
    script_id: SCRIPT_UUID,
    script_name: 'MeanReversionM5',
    rx5_sha256: DEMO_SHA256,
    symbol: 'EURUSD',
    timeframe: 'M5',
    inputs_json: { period: 14, lots: 0.1 },
    risk_limits_json: { max_lots: 1.0, max_daily_loss_pct: 5.0 },
    status: 'stopped',
    magic_number: 770011,
    runner_epoch: 4,
    grant_id: 'grant-991',
    entity_rev: 3,
    updated_at: '2026-11-24T12:00:00Z',
    ...overrides,
  };
}

describe('LiveBots UI & e-Consent (STEP-22 & STEP-24)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('enforces zero hardcoded hex colors, rgb/rgba literals, or @font-face declarations across live-bots files', () => {
    const ownedFiles = [
      'src/features/live-bots/AlgoConsentModal.tsx',
      'src/features/live-bots/LiveBotsPanel.tsx',
      'src/features/live-bots/liveBotsService.ts',
      'src/features/live-bots/index.ts',
    ];

    for (const relPath of ownedFiles) {
      const source = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(source, `${relPath} must not contain hardcoded hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(source, `${relPath} must not contain rgb()/rgba()`).not.toMatch(/\brgba?\(/i);
      expect(source, `${relPath} must not define @font-face`).not.toMatch(/@font-face/i);
    }

    const panelSource = readFileSync(resolve(process.cwd(), 'src/features/live-bots/LiveBotsPanel.tsx'), 'utf8');
    const modalSource = readFileSync(resolve(process.cwd(), 'src/features/live-bots/AlgoConsentModal.tsx'), 'utf8');
    expect(panelSource).toContain('var(--bg-secondary)');
    expect(panelSource).toContain('var(--color-profit)');
    expect(panelSource).toContain('var(--color-loss)');
    expect(panelSource).toContain("from 'lucide-react'");
    expect(modalSource).toContain('var(--bg-secondary)');
    expect(modalSource).toContain("from 'lucide-react'");
  });

  it('gates AlgoConsentModal Confirm button behind the acknowledgement checkbox and submits POST /api/v2/algo/consent', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v2/algo/consent') && init?.method === 'POST') {
        return makeJsonResponse(200, {
          consent_id: 'consent-1',
          consented: true,
          waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
          accepted_at: '2026-11-24T12:05:00Z',
        });
      }
      return makeJsonResponse(404, { message: 'unexpected route' });
    });

    const service = createLiveBotsService({ fetchFn: fetchMock as unknown as typeof fetch });
    const onSuccess = vi.fn();

    render(
      React.createElement(AlgoConsentModal, {
        isOpen: true,
        waiverVersion: DEFAULT_ALGO_WAIVER_VERSION,
        botName: 'MeanReversionM5',
        accountMode: 'demo',
        accountLogin: 200001,
        brokerId: 'orrnn-demo',
        algoLiveAccountsEnabled: false,
        onSubmitConsent: (payload) => service.submitConsent(payload),
        onSuccess,
        onCancel: vi.fn(),
      }),
    );

    const confirmBtn = screen.getByTestId('algo-consent-confirm');
    const checkbox = screen.getByTestId('algo-consent-checkbox') as HTMLInputElement;

    expect(checkbox.checked).toBe(false);
    expect(confirmBtn).toBeDisabled();

    await user.click(confirmBtn);
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(checkbox);
    expect(checkbox.checked).toBe(true);
    expect(confirmBtn).toBeEnabled();

    await user.click(confirmBtn);

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v2/algo/consent'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
          acknowledged: true,
          accepted: true,
          broker_id: 'orrnn-demo',
          account_login: 200001,
          account_mode: 'demo',
        }),
      }),
    );
  });

  it('requires e-Consent before starting a stopped bot, then issues Start -> Stop -> Kill CAS requests with base_entity_rev', async () => {
    const user = userEvent.setup();
    let currentBot = makeBot({ status: 'stopped', entity_rev: 3, rev: 10 });
    let currentConsent: AlgoConsentStatus = {
      consented: false,
      waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
      algo_live_accounts_enabled: false,
      account_mode: 'demo',
    };
    const recordedCalls: Array<{ method: string; url: string; body: unknown }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      recordedCalls.push({ method, url, body: parsedBody });

      if (url.includes('/api/v2/workspace/snapshot') && method === 'GET') {
        return makeJsonResponse(200, {
          broker_id: 'orrnn-demo',
          account_login: 200001,
          rev: currentBot.rev,
          scripts: [
            {
              script_id: SCRIPT_UUID,
              name: 'MeanReversionM5',
              mode: 'algo',
              rx5_sha256: DEMO_SHA256,
              version: 1,
            },
          ],
          algos: [currentBot],
        });
      }
      if (url.endsWith('/api/v2/algo/consent') && method === 'GET') {
        return makeJsonResponse(200, currentConsent);
      }
      if (url.endsWith('/api/v2/algo/consent') && method === 'POST') {
        currentConsent = { ...currentConsent, consented: true };
        return makeJsonResponse(200, {
          consented: true,
          waiver_version: parsedBody.waiver_version,
          accepted_at: '2026-11-24T12:10:00Z',
        });
      }
      if (url.endsWith(`/api/v2/workspace/algos/${BOT_UUID}/start`) && method === 'POST') {
        currentBot = { ...currentBot, status: 'running', entity_rev: 4, rev: 11 };
        return makeJsonResponse(200, currentBot);
      }
      if (url.endsWith(`/api/v2/workspace/algos/${BOT_UUID}/stop`) && method === 'POST') {
        currentBot = { ...currentBot, status: 'stopped', entity_rev: 5, rev: 12 };
        return makeJsonResponse(200, currentBot);
      }
      if (url.endsWith(`/api/v2/workspace/algos/${BOT_UUID}/kill`) && method === 'POST') {
        currentBot = { ...currentBot, status: 'killed', entity_rev: 6, rev: 13 };
        return makeJsonResponse(200, currentBot);
      }
      return makeJsonResponse(404, { message: 'not found' });
    });

    const service = createLiveBotsService({
      fetchFn: fetchMock as unknown as typeof fetch,
      originClientId: 'term-test-tab-1',
    });

    render(
      React.createElement(LiveBotsPanel, {
        service,
        brokerId: 'orrnn-demo',
        accountLogin: 200001,
        accountMode: 'demo',
        subscribeSyncEvents: () => () => {},
      }),
    );

    const row = await screen.findByTestId(`algo-bot-row-${BOT_UUID}`);
    expect(within(row).getByText('MeanReversionM5')).toBeInTheDocument();
    expect(within(row).getByText('EURUSD / M5')).toBeInTheDocument();
    expect(within(row).getByText('770011')).toBeInTheDocument();
    expect(within(row).getByTestId(`algo-status-badge-${BOT_UUID}`)).toHaveTextContent('stopped');
    expect(screen.getByTestId('algo-demo-only-badge')).toHaveTextContent('Demo Only');

    // Start opens consent modal without issuing /start yet
    await user.click(screen.getByTestId(`algo-start-btn-${BOT_UUID}`));
    expect(screen.getByTestId('algo-consent-modal')).toBeInTheDocument();
    expect(recordedCalls.some((c) => c.url.endsWith('/start'))).toBe(false);

    // Accepting e-Consent automatically proceeds with /start carrying base_entity_rev=3
    await user.click(screen.getByTestId('algo-consent-checkbox'));
    await user.click(screen.getByTestId('algo-consent-confirm'));

    await waitFor(() => {
      expect(screen.getByTestId(`algo-status-badge-${BOT_UUID}`)).toHaveTextContent('running');
    });
    const startCall = recordedCalls.find((c) => c.url.endsWith('/start'));
    expect(startCall?.body).toEqual({
      base_entity_rev: 3,
      origin_client_id: 'term-test-tab-1',
    });

    // Stop carries base_entity_rev=4
    await user.click(screen.getByTestId(`algo-stop-btn-${BOT_UUID}`));
    await waitFor(() => {
      expect(screen.getByTestId(`algo-status-badge-${BOT_UUID}`)).toHaveTextContent('stopped');
    });
    const stopCall = recordedCalls.find((c) => c.url.endsWith('/stop'));
    expect(stopCall?.body).toEqual({
      base_entity_rev: 4,
      origin_client_id: 'term-test-tab-1',
    });

    // Kill opens confirmation modal then sends base_entity_rev=5
    await user.click(screen.getByTestId(`algo-kill-btn-${BOT_UUID}`));
    expect(screen.getByTestId('algo-kill-confirm-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('algo-kill-confirm-button'));

    await waitFor(() => {
      expect(screen.getByTestId(`algo-status-badge-${BOT_UUID}`)).toHaveTextContent('killed');
    });
    const killCall = recordedCalls.find((c) => c.url.endsWith('/kill'));
    expect(killCall?.body).toEqual({
      base_entity_rev: 5,
      origin_client_id: 'term-test-tab-1',
    });

    expect(screen.getByTestId(`algo-start-btn-${BOT_UUID}`)).toBeDisabled();
    expect(screen.getByTestId(`algo-stop-btn-${BOT_UUID}`)).toBeDisabled();
    expect(screen.getByTestId(`algo-kill-btn-${BOT_UUID}`)).toBeDisabled();
  });

  it('surfaces HTTP 409 optimistic CAS conflict and reloads latest server state cleanly', async () => {
    const user = userEvent.setup();
    let snapshotLoads = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v2/workspace/snapshot') && method === 'GET') {
        snapshotLoads += 1;
        return makeJsonResponse(200, {
          broker_id: 'orrnn-demo',
          account_login: 200001,
          rev: snapshotLoads === 1 ? 10 : 14,
          scripts: [{ script_id: SCRIPT_UUID, name: 'MeanReversionM5', mode: 'algo', rx5_sha256: DEMO_SHA256, version: 1 }],
          algos: [
            makeBot({
              status: snapshotLoads === 1 ? 'running' : 'paused_divergence',
              entity_rev: snapshotLoads === 1 ? 4 : 7,
              rev: snapshotLoads === 1 ? 10 : 14,
            }),
          ],
        });
      }
      if (url.endsWith('/api/v2/algo/consent')) {
        return makeJsonResponse(200, {
          consented: true,
          waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
          algo_live_accounts_enabled: false,
          account_mode: 'demo',
        });
      }
      if (url.endsWith(`/api/v2/workspace/algos/${BOT_UUID}/stop`) && method === 'POST') {
        return makeJsonResponse(409, {
          error: 'REVISION_CONFLICT',
          message: 'stale base_entity_rev 4; current entity_rev is 7',
          current_entity_rev: 7,
        });
      }
      return makeJsonResponse(404, { message: 'not found' });
    });

    const service = createLiveBotsService({ fetchFn: fetchMock as unknown as typeof fetch });

    render(
      React.createElement(LiveBotsPanel, {
        service,
        brokerId: 'orrnn-demo',
        accountLogin: 200001,
        accountMode: 'demo',
        subscribeSyncEvents: () => () => {},
      }),
    );

    await screen.findByTestId(`algo-bot-row-${BOT_UUID}`);
    await user.click(screen.getByTestId(`algo-stop-btn-${BOT_UUID}`));

    const conflictBanner = await screen.findByTestId('algo-conflict-banner');
    expect(conflictBanner).toHaveTextContent('stale base_entity_rev 4; current entity_rev is 7');
    expect(conflictBanner).toHaveTextContent('7');

    await user.click(screen.getByTestId('algo-reload-btn'));

    await waitFor(() => {
      expect(screen.queryByTestId('algo-conflict-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId(`algo-status-badge-${BOT_UUID}`)).toHaveTextContent('paused_divergence');
      expect(screen.getByTestId('algo-sync-rev')).toHaveTextContent('Rev 14');
    });
  });

  it('syncs real-time EventKind = 8 deltas, ignores other accounts, and enforces Real/Investor safety guards', async () => {
    let syncListener: WorkspaceSyncEventListener | null = null;
    const subscribeSyncEvents = (listener: WorkspaceSyncEventListener) => {
      syncListener = listener;
      return () => {
        syncListener = null;
      };
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/workspace/snapshot')) {
        return makeJsonResponse(200, {
          broker_id: 'orrnn-demo',
          account_login: 200001,
          rev: 10,
          scripts: [{ script_id: SCRIPT_UUID, name: 'MeanReversionM5', mode: 'algo', rx5_sha256: DEMO_SHA256, version: 1 }],
          algos: [makeBot({ status: 'running', entity_rev: 4, rev: 10, runner_epoch: 4 })],
        });
      }
      if (url.includes('/api/v2/workspace/changes?since_rev=11')) {
        return makeJsonResponse(200, {
          broker_id: 'orrnn-demo',
          account_login: 200001,
          since_rev: 11,
          current_rev: 13,
          rev: 13,
          next_since_rev: 13,
          has_more: false,
          changes: [
            {
              kind: 'workspace_delta',
              broker_id: 'orrnn-demo',
              account_login: 200001,
              rev: 13,
              entity_type: 'algo',
              entity_id: BOT_UUID,
              op: 'status',
              entity_rev: 6,
              payload: makeBot({ status: 'stopped', entity_rev: 6, rev: 13, runner_epoch: 5 }),
            },
          ],
        });
      }
      if (url.endsWith('/api/v2/algo/consent')) {
        return makeJsonResponse(200, {
          consented: true,
          waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
          algo_live_accounts_enabled: false,
          account_mode: 'demo',
        });
      }
      return makeJsonResponse(404, { message: 'not found' });
    });

    const service = createLiveBotsService({ fetchFn: fetchMock as unknown as typeof fetch });

    const { rerender } = render(
      React.createElement(LiveBotsPanel, {
        service,
        brokerId: 'orrnn-demo',
        accountLogin: 200001,
        accountMode: 'demo',
        subscribeSyncEvents,
      }),
    );

    await screen.findByTestId(`algo-bot-row-${BOT_UUID}`);
    expect(syncListener).not.toBeNull();

    // Cross-account EventKind = 8 frame must be ignored
    const crossAccountEvent: DecodedWorkspaceSyncEvent = {
      eventKind: WORKSPACE_SYNC_EVENT_KIND,
      accountLogin: 999999,
      timestampMs: Date.now(),
      channel: 'workspace.other.999999',
      rawText: '{}',
      payload: {
        kind: 'workspace_delta',
        broker_id: 'other-broker',
        account_login: 999999,
        rev: 11,
        entity_type: 'algo',
        entity_id: BOT_UUID,
        op: 'status',
        payload: { status: 'killed', entity_rev: 99 },
      },
    };
    act(() => {
      syncListener!(crossAccountEvent);
    });
    expect(screen.getByTestId(`algo-status-badge-${BOT_UUID}`)).toHaveTextContent('running');

    // Same-account EventKind = 8 frame updates status & provenance logs
    act(() => {
      syncListener!({
        eventKind: WORKSPACE_SYNC_EVENT_KIND,
        accountLogin: 200001,
        timestampMs: Date.now(),
        channel: 'workspace.orrnn-demo.200001',
        rawText: '{}',
        payload: {
          kind: 'workspace_delta',
          broker_id: 'orrnn-demo',
          account_login: 200001,
          rev: 11,
          entity_type: 'algo',
          entity_id: BOT_UUID,
          op: 'status',
          entity_rev: 5,
          payload: makeBot({ status: 'circuit_open', entity_rev: 5, rev: 11, runner_epoch: 5 }),
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId(`algo-status-badge-${BOT_UUID}`)).toHaveTextContent('circuit_open');
      expect(screen.getByTestId('algo-sync-rev')).toHaveTextContent('Rev 11');
      expect(screen.getByTestId('algo-provenance-viewer')).toHaveTextContent('EventKind=8 rev=11');
    });

    // workspace_invalidation stub triggers incremental /changes catch-up
    await act(async () => {
      syncListener!({
        eventKind: WORKSPACE_SYNC_EVENT_KIND,
        accountLogin: 200001,
        timestampMs: Date.now(),
        channel: 'workspace.orrnn-demo.200001',
        rawText: '{}',
        payload: {
          kind: 'workspace_invalidation',
          rev: 13,
          entity_type: 'algo',
          entity_id: BOT_UUID,
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId(`algo-status-badge-${BOT_UUID}`)).toHaveTextContent('stopped');
      expect(screen.getByTestId('algo-sync-rev')).toHaveTextContent('Rev 13');
    });

    // Real account with ALGO_LIVE_ACCOUNTS_ENABLED=false blocks Start
    rerender(
      React.createElement(LiveBotsPanel, {
        service,
        brokerId: 'orrnn-demo',
        accountLogin: 200001,
        accountMode: 'real',
        subscribeSyncEvents,
      }),
    );

    expect(await screen.findByTestId('algo-real-account-blocked-banner')).toBeInTheDocument();
    expect(screen.getByTestId(`algo-start-btn-${BOT_UUID}`)).toBeDisabled();

    // Investor read-only session disables all mutating controls
    rerender(
      React.createElement(LiveBotsPanel, {
        service,
        brokerId: 'orrnn-demo',
        accountLogin: 200001,
        accountMode: 'demo',
        isInvestor: true,
        subscribeSyncEvents,
      }),
    );

    expect(screen.getByTestId('algo-investor-badge')).toBeInTheDocument();
    expect(screen.getByTestId(`algo-start-btn-${BOT_UUID}`)).toBeDisabled();
    expect(screen.getByTestId(`algo-stop-btn-${BOT_UUID}`)).toBeDisabled();
    expect(screen.getByTestId(`algo-kill-btn-${BOT_UUID}`)).toBeDisabled();
  });

  it('parses algo_consent.go GET schema (required_waiver_version, latest_consent, live_accounts_enabled) and terminal journal provenance logs', async () => {
    const GRANT_UUID = '33333333-3333-4333-8333-333333333333';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/v2/workspace/snapshot') && method === 'GET') {
        return makeJsonResponse(200, {
          broker_id: 'orrnn-live',
          account_login: 900001,
          rev: 21,
          scripts: [{ script_id: SCRIPT_UUID, name: 'TrendFollowH1', mode: 'algo', rx5_sha256: DEMO_SHA256, version: 2 }],
          algos: [
            makeBot({
              broker_id: 'orrnn-live',
              account_login: 900001,
              script_name: 'TrendFollowH1',
              symbol: 'XAUUSD',
              timeframe: 'H1',
              status: 'running',
              grant_id: GRANT_UUID,
              runner_epoch: 9,
              entity_rev: 6,
              rev: 21,
            }),
          ],
        });
      }
      if (url.endsWith('/api/v2/algo/consent') && method === 'GET') {
        return makeJsonResponse(200, {
          broker_id: 'orrnn-live',
          account_login: 900001,
          consented: true,
          required_waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
          live_accounts_enabled: true,
          latest_consent: {
            consent_id: 'consent-live-1',
            waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
            accepted_at: '2026-11-24T14:00:00Z',
            accepted_ip: '203.0.113.10',
          },
        });
      }
      if (url.includes('/api/v2/journal?mode=2&type=6') && method === 'GET') {
        return makeJsonResponse(200, {
          data: {
            logs: [
              {
                id: 'j-prov-1',
                datetime_ms: Date.UTC(2026, 10, 24, 14, 15, 0),
                source: 'rtx5-algo',
                message: `Algo order submitted bot_id=${BOT_UUID} rx5_sha256=${DEMO_SHA256} grant_id=${GRANT_UUID} runner_epoch=9 order_id=ORD-8821 client_order_id=algo-9-1`,
              },
            ],
          },
        });
      }
      return makeJsonResponse(404, { message: 'not found' });
    });

    const service = createLiveBotsService({
      fetchFn: fetchMock as unknown as typeof fetch,
      originClientId: 'term-live-tab',
    });

    render(
      React.createElement(LiveBotsPanel, {
        service,
        brokerId: 'orrnn-live',
        accountLogin: 900001,
        accountMode: 'real',
        subscribeSyncEvents: () => () => {},
      }),
    );

    const row = await screen.findByTestId(`algo-bot-row-${BOT_UUID}`);
    expect(within(row).getByText('TrendFollowH1')).toBeInTheDocument();
    expect(screen.queryByTestId('algo-demo-only-badge')).not.toBeInTheDocument();
    expect(screen.queryByTestId('algo-real-account-blocked-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId(`algo-stop-btn-${BOT_UUID}`)).toBeEnabled();

    const provViewer = await screen.findByTestId('algo-provenance-viewer');
    expect(provViewer).toHaveTextContent('ORD-8821');
    expect(provViewer).toHaveTextContent(`grant=${GRANT_UUID.slice(0, 8)}`);
    expect(provViewer).toHaveTextContent('epoch=9');
  });

  it('resolves Demo accounts accurately without accountMode prop via server account_mode and savedAccounts fallback', async () => {
    const prevAccountId = useAppStore.getState().accountId;
    const prevSavedAccounts = useAppStore.getState().savedAccounts;

    try {
      // Case 1: Store savedAccounts identifies 200007 as Demo before server consent returns account_mode
      useAppStore.setState({
        accountId: 200007,
        savedAccounts: [
          {
            login: 200007,
            name: 'sudfyg astdfg',
            server: 'Gamma Ltd',
            brokerId: 'gamma',
            accountType: 'demo',
            isLive: false,
          },
        ],
      });

      const fetchFallbackOnly = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v2/workspace/snapshot')) {
          return makeJsonResponse(200, {
            broker_id: 'gamma',
            account_login: 200007,
            rev: 1,
            scripts: [],
            algos: [],
          });
        }
        if (url.endsWith('/api/v2/algo/consent')) {
          return makeJsonResponse(200, {
            consented: false,
            required_waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
            live_accounts_enabled: false,
          });
        }
        return makeJsonResponse(404, { message: 'not found' });
      });

      const svc1 = createLiveBotsService({ fetchFn: fetchFallbackOnly as unknown as typeof fetch });
      const { unmount } = render(
        React.createElement(LiveBotsPanel, {
          service: svc1,
          brokerId: 'gamma',
          accountLogin: 200007,
          subscribeSyncEvents: () => () => {},
        }),
      );

      await waitFor(() => {
        expect(screen.getByTestId('algo-account-mode-badge')).toHaveTextContent('DEMO · 200007');
      });
      expect(screen.queryByTestId('algo-real-account-blocked-banner')).not.toBeInTheDocument();
      unmount();

      // Case 2: No savedAccounts match in store, but GET /api/v2/algo/consent returns authoritative account_mode='demo'
      useAppStore.setState({ accountId: 200007, savedAccounts: [] });

      const fetchServerMode = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v2/workspace/snapshot')) {
          return makeJsonResponse(200, {
            broker_id: 'gamma',
            account_login: 200007,
            rev: 2,
            scripts: [{ script_id: SCRIPT_UUID, name: 'DemoBot', mode: 'algo', rx5_sha256: DEMO_SHA256, version: 1 }],
            algos: [makeBot({ broker_id: 'gamma', account_login: 200007, script_name: 'DemoBot', status: 'stopped' })],
          });
        }
        if (url.endsWith('/api/v2/algo/consent')) {
          return makeJsonResponse(200, {
            consented: false,
            required_waiver_version: DEFAULT_ALGO_WAIVER_VERSION,
            live_accounts_enabled: false,
            account_mode: 'demo',
          });
        }
        return makeJsonResponse(404, { message: 'not found' });
      });

      const svc2 = createLiveBotsService({ fetchFn: fetchServerMode as unknown as typeof fetch });
      render(
        React.createElement(LiveBotsPanel, {
          service: svc2,
          brokerId: 'gamma',
          accountLogin: 200007,
          subscribeSyncEvents: () => () => {},
        }),
      );

      await waitFor(() => {
        expect(screen.getByTestId('algo-account-mode-badge')).toHaveTextContent('DEMO · 200007');
      });
      expect(screen.queryByTestId('algo-real-account-blocked-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId(`algo-start-btn-${BOT_UUID}`)).toBeEnabled();
    } finally {
      useAppStore.setState({
        accountId: prevAccountId,
        savedAccounts: prevSavedAccounts,
      });
    }
  });
});
