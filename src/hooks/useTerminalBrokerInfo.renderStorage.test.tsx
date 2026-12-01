// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { brokerV2Api } from '../api/trade';
import { configApi } from '../services/api';

const FIXTURE_BROKER_ID = 'fixture-routing';

let reads: string[] = [];

describe('useTerminalBrokerInfo render cost (the hook App renders with on every pass)', () => {
  beforeEach(() => {
    vi.stubEnv('MODE', 'production');
    vi.resetModules();
    localStorage.clear();
    localStorage.setItem('broker_id', FIXTURE_BROKER_ID);
    localStorage.setItem('broker_name', 'Fixture Markets');
    vi.spyOn(configApi, 'getConfig').mockResolvedValue({ brokerName: 'Fixture Markets' } as never);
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

  it('does no storage reads on a re-render and keeps the same result object', async () => {
    const { useTerminalBrokerInfo } = await import('./useTerminalTitle');
    const seen: unknown[] = [];
    let bump!: () => void;
    const Harness = () => {
      const [, setTick] = useState(0);
      bump = () => setTick(value => value + 1);
      seen.push(useTerminalBrokerInfo('EURUSD'));
      return null;
    };
    reads = [];
    render(<Harness />);
    expect(reads.length).toBeGreaterThan(0);

    reads = [];
    for (let i = 0; i < 3; i += 1) act(() => bump());
    expect(reads).toEqual([]);
    expect(seen.length).toBeGreaterThanOrEqual(4);
    expect(seen[seen.length - 1]).toBe(seen[seen.length - 2]);
  });
});
