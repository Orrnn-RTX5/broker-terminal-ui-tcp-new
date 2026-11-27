import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigatorPanel } from './NavigatorPanel';
import { DEFAULT_ORRNN_TEMPLATES } from '../../features/orrnn-editor/OrrnnEditorPanel';
import { OrrnnWorkspaceSyncService } from '../../features/orrnn-editor/orrnnCompilerService';
import { localAlgoRunner } from '../../features/orrnn-editor/localAlgoRunner';
import * as orrnnLocalStorage from '../../features/orrnn-editor/orrnnLocalStorage';
import { liveBotsService } from '../../features/live-bots/liveBotsService';
import { commitBrokerAccountSessionScope } from '../../services/brokerSession';
import { registerChartIndicatorBridge } from '../../services/indicatorManager';

const brokerApiMocks = vi.hoisted(() => ({
  getServers: vi.fn(),
  getBrokers: vi.fn(),
}));

const appStoreState = vi.hoisted(() => ({
  accountId: '',
  authToken: '',
  savedAccounts: [] as Array<Record<string, unknown>>,
  positions: [] as Array<Record<string, unknown>>,
  pendingOrders: [] as Array<Record<string, unknown>>,
  orders: [] as Array<Record<string, unknown>>,
  ticks: {} as Record<string, unknown>,
  tickLookup: {} as Record<string, unknown>,
  account: { balance: 10000, equity: 10000, freeMargin: 10000, margin: 0 },
  removeSavedAccount: vi.fn(),
  addSavedAccount: vi.fn(),
  isAuthenticated: false,
}));

vi.mock('../../store/useAppStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/useAppStore')>();
  const useAppStore = (selector: (store: typeof appStoreState) => unknown) => selector(appStoreState);
  useAppStore.getState = () => appStoreState;
  useAppStore.subscribe = () => () => undefined;
  return { ...actual, useAppStore };
});

vi.mock('../../api/trade', () => ({
  brokerV2Api: brokerApiMocks,
}));

vi.mock('../../services/api', () => ({
  api: { auth: { logout: vi.fn() } },
}));

vi.mock('../../services/brokerServers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/brokerServers')>(),
  getStoredBrokerServer: () => 'https://test-broker.example',
}));

vi.mock('../ui/ContextMenu', () => ({
  ContextMenu: ({
    children,
    items,
    position,
    onClose,
  }: {
    children?: React.ReactNode;
    items?: Array<{ label?: string; divider?: boolean; disabled?: boolean; action?: () => void }>;
    position?: { x: number; y: number };
    onClose?: () => void;
  }) => {
    if (children !== undefined) return children;
    if (!position || !items) return null;
    return (
      <div role="menu">
        {items.map((item, idx) =>
          item.divider ? null : (
            <button
              key={`${item.label ?? 'item'}-${idx}`}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                item.action?.();
                onClose?.();
              }}
            >
              {item.label}
            </button>
          ),
        )}
      </div>
    );
  },
}));

vi.mock('../LoginDialog', () => ({ LoginDialog: () => null }));
vi.mock('../ChangePasswordDialog', () => ({ ChangePasswordDialog: () => null }));

const lockedSections = [
  { label: 'Scripts', child: 'CloseAllPositions' },
  { label: 'Services', child: 'Market' },
] as const;

const getTreeRow = (label: string): HTMLElement => {
  const row = screen
    .getByText(label, { selector: '.navigator-tree-item__label' })
    .closest('.navigator-tree-item__row');

  expect(row).not.toBeNull();
  return row as HTMLElement;
};

describe('Navigator locked placeholder sections and .rx5 section split', () => {
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    appStoreState.accountId = '';
    appStoreState.authToken = '';
    appStoreState.savedAccounts = [];
    appStoreState.isAuthenticated = false;
    commitBrokerAccountSessionScope({ authenticated: false, accountId: '', brokerId: '', serverUrl: '' });
    brokerApiMocks.getServers.mockReset().mockResolvedValue([]);
    brokerApiMocks.getBrokers.mockReset().mockResolvedValue({ brokers: [], count: 0 });
  });

  afterEach(() => {
    for (const bot of localAlgoRunner.listAttachedBots()) {
      localAlgoRunner.detachBot((bot as typeof bot & { botKey?: string }).botKey || bot.contextId);
    }
    cleanup();
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.restoreAllMocks();
  });

  it('shows the full directory broker name even when no logo exists', async () => {
    brokerApiMocks.getServers.mockResolvedValue([{ server_url: 'https://test-broker.example', broker_name: 'Example Financial Services' }]);
    render(<NavigatorPanel />);
    expect(await screen.findByText('Example Financial Services')).toBeInTheDocument();
    expect(screen.queryByText('https://test-broker.example')).not.toBeInTheDocument();
  });

  it('keeps Scripts and Services locked while Indicators, Automated Strategies, and Live Algo Bots are interactive', async () => {
    render(<NavigatorPanel />);

    await waitFor(() => {
      expect(brokerApiMocks.getServers).toHaveBeenCalledTimes(1);
      expect(brokerApiMocks.getBrokers).toHaveBeenCalledTimes(1);
    });

    const accountsRow = getTreeRow('Accounts');
    const accountsLabel = within(accountsRow).getByText('Accounts');
    expect(accountsRow).not.toHaveAttribute('aria-disabled');
    expect(accountsRow).toHaveClass('cursor-pointer');
    expect(accountsLabel).toHaveClass('text-[14px]', 'font-normal');
    expect(accountsRow.querySelector('.navigator-tree-item__lock')).toBeNull();
    expect(screen.getByText('Broker')).toBeInTheDocument();

    fireEvent.click(accountsRow);
    expect(screen.queryByText('Broker')).not.toBeInTheDocument();
    fireEvent.click(accountsRow);
    expect(screen.getByText('Broker')).toBeInTheDocument();

    lockedSections.forEach(({ label, child }) => {
      const row = getTreeRow(label);

      expect(row).toHaveAttribute('aria-disabled', 'true');
      expect(row).toHaveAttribute('aria-label', `${label}, currently unavailable`);
      expect(row).toHaveAttribute('title', `${label} is currently unavailable`);
      expect(row).toHaveClass('navigator-tree-item__row--disabled', 'cursor-not-allowed');
      expect(row).not.toHaveClass('opacity-[0.55]');
      expect(row.querySelector('.navigator-tree-item__chevron')).toBeNull();
      expect(within(row).getByText(label)).toHaveClass('text-[14px]', 'font-normal');
      expect(row.querySelector('.navigator-tree-item__lock')).not.toBeNull();

      fireEvent.click(row);
      fireEvent.doubleClick(row);
      fireEvent.keyDown(row, { key: 'Enter' });
      fireEvent.keyDown(row, { key: ' ' });
      expect(screen.queryByText(child)).not.toBeInTheDocument();
    });

    const indicatorsRoot = getTreeRow('Indicators');
    expect(indicatorsRoot).not.toHaveAttribute('aria-disabled');
    expect(getTreeRow('Custom (.rx5)')).toBeInTheDocument();
    expect(screen.getByText('Orrnn EMA Cross.orrnn')).toBeInTheDocument();

    const strategiesRoot = getTreeRow('Automated Strategies');
    expect(strategiesRoot).not.toHaveAttribute('aria-disabled');
    expect(screen.getByText('Create New Bot...')).toBeInTheDocument();

    const botsRoot = getTreeRow('Live Algo Bots');
    expect(botsRoot).not.toHaveAttribute('aria-disabled');
    expect(screen.getByText('Open Live Bots Monitor')).toBeInTheDocument();

    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    fireEvent.doubleClick(getTreeRow('Orrnn EMA Cross.orrnn'));
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'rtx:open-bottom-dock-tab',
      detail: { tab: 'Script Editor' },
    }));
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'rtx:open-orrnn-script',
      detail: expect.objectContaining({ scriptId: DEFAULT_ORRNN_TEMPLATES[0].id, name: 'Orrnn EMA Cross' }),
    }));
  });

  it('splits compiled .rx5 indicators and bots into their sections with .rx5 icons and runs stored binaries without Script Editor', async () => {
    const indSha = 'a'.repeat(64);
    const botSha = 'b'.repeat(64);
    const indId = '30000000-0000-4000-8000-000000000001';
    const botId = '30000000-0000-4000-8000-000000000002';

    appStoreState.accountId = '200007';
    appStoreState.authToken = 'jwt-token';
    appStoreState.isAuthenticated = true;
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '200007',
      brokerId: 'gamma',
      serverUrl: 'https://test-broker.example',
    });

    const fetchRx5Spy = vi
      .spyOn(OrrnnWorkspaceSyncService.prototype, 'fetchScriptRx5')
      .mockResolvedValue(new Uint8Array([0x52, 0x58, 0x35, 0x00]));
    vi.spyOn(OrrnnWorkspaceSyncService.prototype, 'getSnapshot').mockResolvedValue({
      rev: 5,
      scripts: [
        {
          script_id: indId,
          broker_id: 'gamma',
          account_login: 200007,
          name: 'SMC Zones',
          mode: 'indicator',
          source_orrnn: '//@orrnn=1\nindicator("SMC Zones", overlay=true)\nplot(close)',
          rx5_sha256: indSha,
          version: 2,
          updated_at: '2026-11-25T19:00:00Z',
        },
        {
          script_id: botId,
          broker_id: 'gamma',
          account_login: 200007,
          name: 'Trend Hunter',
          mode: 'algo',
          source_orrnn: '//@orrnn=1\nalgo("Trend Hunter", overlay=true)\ntrade.buy(lots=0.01)',
          rx5_sha256: botSha,
          version: 1,
          updated_at: '2026-11-25T19:00:00Z',
        },
      ],
      indicators: [],
    });
    vi.spyOn(OrrnnWorkspaceSyncService.prototype, 'subscribe').mockReturnValue(() => undefined);
    vi.spyOn(liveBotsService, 'getSnapshot').mockResolvedValue({
      rev: 5,
      broker_id: 'gamma',
      account_login: 200007,
      bots: [],
      scripts: [],
    });
    const upsertBotSpy = vi.spyOn(liveBotsService, 'upsertBot').mockResolvedValue({
      bot_id: '40000000-0000-4000-8000-000000000001',
      broker_id: 'gamma',
      account_login: 200007,
      script_id: botId,
      script_name: 'Trend Hunter',
      rx5_sha256: botSha,
      symbol: 'XAUUSD',
      timeframe: 'M1',
      inputs_json: {},
      risk_limits_json: {},
      status: 'stopped',
      magic_number: 123456,
      runner_epoch: 8,
      entity_rev: 1,
      updated_at: '2026-11-25T19:00:00Z',
    });

    const addOrReplaceIndicator = vi.fn(async () => ({
      instanceId: 'inst',
      scriptId: indId,
      title: 'SMC Zones',
      paneIndex: 0,
      inputs: {},
      style: {},
      visible: true,
      lastElapsedMs: 1,
    }));
    const unregisterBridge = registerChartIndicatorBridge({
      contextId: 'chart-xau',
      getSymbol: () => 'XAUUSD',
      getTimeframe: () => 'M1',
      getIndicatorManager: () => ({ getIndicators: () => [], removeIndicator: vi.fn() } as never),
      getOrrnnHost: () => ({
        addOrReplaceIndicator,
        removeIndicator: vi.fn(async () => undefined),
        getIndicators: () => [],
      } as never),
    });
    cleanups.push(unregisterBridge);

    render(<NavigatorPanel />);

    const indRow = (await screen.findByText('SMC Zones.rx5')).closest('.navigator-tree-item__row') as HTMLElement;
    const botRow = (await screen.findByText('Trend Hunter.rx5')).closest('.navigator-tree-item__row') as HTMLElement;
    expect(indRow.querySelector('[data-rx5-icon="compiled"][data-rx5-kind="indicator"]')).not.toBeNull();
    expect(botRow.querySelector('[data-rx5-icon="compiled"][data-rx5-kind="algo"]')).not.toBeNull();
    // MT5-style vector icons: no text glyph boxes and no boxy [rx5] badge
    for (const row of [indRow, botRow]) {
      const icon = row.querySelector('[data-rx5-icon="compiled"]') as Element;
      expect(icon.tagName.toLowerCase()).toBe('svg');
      expect(icon.querySelector('text')).toBeNull();
      expect(row.querySelector('[data-testid^="rx5-badge-"]')).toBeNull();
    }

    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    const attachSpy = vi.spyOn(localAlgoRunner, 'attachBot');
    const openFolderSpy = vi
      .spyOn(orrnnLocalStorage, 'openLocalDataFolder')
      .mockResolvedValue({ opened: true, path: 'C:\\RTX5-Terminal\\Orrnn\\Experts' });

    fireEvent.doubleClick(indRow);
    await waitFor(() => {
      expect(fetchRx5Spy).toHaveBeenCalledWith(indId);
      expect(addOrReplaceIndicator).toHaveBeenCalledWith(expect.objectContaining({
        scriptId: indId,
        symbol: 'XAUUSD',
        timeframe: 'M1',
      }));
    });
    expect(dispatchSpy.mock.calls.some(([ev]) => (ev as Event).type === 'rtx:open-orrnn-script')).toBe(false);

    // Right-click exposes local run, Properties..., optional 24/7 server deploy, and data folder before attaching
    fireEvent.contextMenu(botRow);
    expect(screen.getByRole('menuitem', { name: 'Run Locally on Chart' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Properties...' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Deploy to Server (24/7)' })).toBeInTheDocument();
    const openFolderItem = screen.getByRole('menuitem', { name: 'Open Data Folder' });
    fireEvent.click(openFolderItem);
    expect(openFolderSpy).toHaveBeenCalledWith('Experts');

    // Double-clicking an Algo in Automated Strategies opens Algo Properties first;
    // clicking OK attaches locally via localAlgoRunner (zero server deploy!)
    fireEvent.doubleClick(botRow);
    const propsDialog = await screen.findByTestId('strategy-properties-dialog');
    expect(propsDialog).toBeInTheDocument();
    expect(attachSpy).not.toHaveBeenCalled();

    fireEvent.click(within(propsDialog).getByTestId('strategy-props-ok'));
    await waitFor(() => {
      expect(attachSpy).toHaveBeenCalledWith(expect.objectContaining({
        contextId: 'chart-xau',
        scriptId: botId,
        name: 'Trend Hunter',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        allowLiveTrading: true,
        visible: true,
      }));
    });
    expect(upsertBotSpy).not.toHaveBeenCalled();
    expect(await screen.findByText('Trend Hunter (XAUUSD M1 · Local · Chart)')).toBeInTheDocument();
    expect(screen.getByTestId('rx5-mode-tag-local')).toHaveTextContent('LOCAL');
    expect(dispatchSpy.mock.calls.some(([ev]) => (ev as Event).type === 'rtx:open-orrnn-script')).toBe(false);
    expect(dispatchSpy.mock.calls.some(([ev]) => (
      (ev as CustomEvent<{ tab?: string }>).type === 'rtx:open-bottom-dock-tab'
      && (ev as CustomEvent<{ tab?: string }>).detail?.tab === 'Live Bots'
    ))).toBe(false);

    // Context menu now offers Properties..., Stop Local Bot on Chart, and optional Deploy to Server (24/7)
    fireEvent.contextMenu(botRow);
    expect(screen.getByRole('menuitem', { name: 'Properties...' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Stop Local Bot on Chart' })).toBeInTheDocument();
    const deployServerItem = screen.getByRole('menuitem', { name: 'Deploy to Server (24/7)' });
    fireEvent.click(deployServerItem);

    await waitFor(() => {
      expect(upsertBotSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          script_id: botId,
          rx5_sha256: botSha,
          symbol: 'XAUUSD',
          timeframe: 'M1',
        }),
      );
    });
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'rtx:open-bottom-dock-tab',
      detail: { tab: 'Live Bots' },
    }));
  });
});
