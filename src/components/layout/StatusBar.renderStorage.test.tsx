// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { brokerV2Api } from '../../api/trade';
import { configApi } from '../../services/api';

vi.mock('../../hooks/useUiTranslation', () => ({ useUiTranslation: () => (value: string) => value }));
vi.mock('../../hooks/useDesktopUpdater', () => ({ useDesktopUpdater: () => ({ updatePhase: 'idle', updateLabel: '' }) }));
vi.mock('../ui/Icon', () => ({ Icon: () => null }));
vi.mock('../LoginDialog', () => ({ LoginDialog: () => null }));

const FIXTURE_BROKER_ID = 'fixture-routing';
const FIXTURE_BROKER_NAME = 'Fixture Markets';

let reads: string[] = [];

/** Count every synchronous storage read while the callback runs. */
const countReads = async (run: () => void | Promise<void>): Promise<string[]> => {
  reads = [];
  await run();
  return reads;
};

describe('StatusBar render cost', () => {
  beforeEach(() => {
    // Production mode: the test-only legacy scope probe of the session module is off.
    vi.stubEnv('MODE', 'production');
    vi.resetModules();
    localStorage.clear();
    localStorage.setItem('broker_id', FIXTURE_BROKER_ID);
    localStorage.setItem('broker_name', FIXTURE_BROKER_NAME);
    // A relative logo: getLogoUrl resolves it against the stored server, which is a storage read unless memoised.
    localStorage.setItem('logo_url', 'logo/fixture-broker.png');
    localStorage.setItem('server_url', 'https://fixture.example.test');
    vi.spyOn(configApi, 'getConfig').mockResolvedValue({ brokerName: FIXTURE_BROKER_NAME } as never);
    vi.spyOn(brokerV2Api, 'getServers').mockResolvedValue([]);
    vi.spyOn(brokerV2Api, 'getBrokers').mockResolvedValue({ brokers: [], count: 0 } as never);
    const original = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      reads.push(key);
      return original.call(this, key);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  it('does no storage reads on a re-render, and shows the same title', async () => {
    const { StatusBar } = await import('./StatusBar');
    const marketStatus = { isTradeBlocked: false, status: 'open', label: 'Open', loading: false } as never;
    let view!: ReturnType<typeof render>;
    const first = await countReads(() => { view = render(<StatusBar symbol="EURUSD" timeframe="1h" marketStatus={marketStatus} />); });
    expect(first.length).toBeGreaterThan(0);
    const title = screen.getByTitle(/EURUSD,H1|EURUSD,1H/i).textContent;
    expect(title).not.toMatch(new RegExp(FIXTURE_BROKER_ID, 'i'));

    const same = await countReads(() => { view.rerender(<StatusBar symbol="EURUSD" timeframe="1h" marketStatus={marketStatus} />); });
    expect(same).toEqual([]);

    // A new status object with the same values, as a parent re-render produces.
    const equal = await countReads(() => {
      view.rerender(<StatusBar symbol="EURUSD" timeframe="1h" marketStatus={{ ...(marketStatus as object) } as never} />);
    });
    expect(equal).toEqual([]);
    expect(screen.getByTitle(/EURUSD,H1|EURUSD,1H/i).textContent).toBe(title);
  });

  it('reads storage again only after a storage change event', async () => {
    const { StatusBar } = await import('./StatusBar');
    const view = render(<StatusBar />);
    const idle = await countReads(() => { view.rerender(<StatusBar />); });
    expect(idle).toEqual([]);

    localStorage.setItem('broker_name', 'Renamed Markets');
    const changed = await countReads(async () => {
      await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'broker_name' })); });
    });
    expect(changed).toContain('broker_name');
    expect(view.container.querySelector('.rtx-status-bar__title')?.textContent).toBeTruthy();

    const settled = await countReads(() => { view.rerender(<StatusBar />); });
    expect(settled).toEqual([]);
  });

  // Mount-time reads are a one-time cold path (accepted by the owner): the steady-state re-render reads are 0.
  // Measured on r22 with this probe: 148 reads from mount through async settle for this component alone
  // (HEAD 16e04dd: 93 for this component; combined StatusBar + both hooks: HEAD 254, r22 314). Bound = 148 + 6, never above 320.
  const MOUNT_TO_SETTLE_READS_MAX = 154;
  it('bounds storage reads from mount through async settle (cold path)', async () => {
    const { StatusBar } = await import('./StatusBar');
    const marketStatus = { isTradeBlocked: false, status: 'open', label: 'Open', loading: false } as never;
    const mountToSettle = await countReads(async () => {
      render(<StatusBar symbol="EURUSD" timeframe="1h" marketStatus={marketStatus} />);
      // Wait for the async settle (the title is painted) instead of a fixed sleep.
      await waitFor(() => {
        expect(screen.getByTitle(/EURUSD,H1|EURUSD,1H/i).textContent).toBeTruthy();
      });
    });
    expect(mountToSettle.length).toBeLessThanOrEqual(MOUNT_TO_SETTLE_READS_MAX);
  });
});
