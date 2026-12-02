import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  commitBrokerAccountSessionScope,
  emitSessionChange,
} from '../services/brokerSession';
import { SESSION_VIEW_KEYS } from '../services/sessionViewState';
import {
  defaultChartObjectState,
  getChartObjectState,
  useChartObjectStateStore,
} from './useChartObjectStateStore';

describe('useChartObjectStateStore session & account isolation', () => {
  beforeEach(() => {
    sessionStorage.clear();
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    useChartObjectStateStore.getState().resetAll();
  });

  afterEach(() => {
    sessionStorage.clear();
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: '',
      serverUrl: '',
    });
    useChartObjectStateStore.getState().resetAll();
  });

  it('clears chart object hide/lock state on logout and prevents guest-to-account bleed', () => {
    useChartObjectStateStore.getState().setAllHidden('trading-chart:chart-1', true);
    useChartObjectStateStore.getState().setAllLocked('trading-chart:chart-1', true);
    expect(getChartObjectState(useChartObjectStateStore.getState().byContext, 'trading-chart:chart-1')).toMatchObject({
      drawingsHidden: true,
      indicatorsHidden: true,
      tradesHidden: true,
      drawingsLocked: true,
      indicatorsLocked: true,
    });

    // Logging into Account A must not inherit guest hide/lock state.
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    expect(useChartObjectStateStore.getState().byContext).toEqual({});

    useChartObjectStateStore.getState().setDrawingsHidden('trading-chart:chart-1', true);
    useChartObjectStateStore.getState().setIndicatorsLocked('trading-chart:chart-1', true);

    // Logout resets both in-memory state and persisted sessionStorage state.
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    emitSessionChange('logout');

    expect(useChartObjectStateStore.getState().byContext).toEqual({});
    expect(getChartObjectState(useChartObjectStateStore.getState().byContext, 'trading-chart:chart-1'))
      .toEqual(defaultChartObjectState);
    const persisted = JSON.parse(sessionStorage.getItem(SESSION_VIEW_KEYS.chartObjectState) || '{}');
    expect(persisted.state?.byContext).toEqual({});
  });

  it('clears chart object state when switching between accounts', () => {
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    useChartObjectStateStore.getState().setAllHidden('trading-chart:chart-1', true);

    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1002',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    emitSessionChange('account_change');

    expect(useChartObjectStateStore.getState().byContext).toEqual({});
  });

  it('preserves chart object state across token rotation and same-account refresh restore', async () => {
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    useChartObjectStateStore.getState().setDrawingsHidden('trading-chart:chart-1', true);

    emitSessionChange('token_rotation');
    expect(useChartObjectStateStore.getState().byContext['trading-chart:chart-1']?.drawingsHidden).toBe(true);

    // Simulate fresh runtime memory before useAppSessionLifecycle restores the same account scope.
    const savedSession = sessionStorage.getItem(SESSION_VIEW_KEYS.chartObjectState);
    expect(savedSession).toBeTruthy();
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: '',
      serverUrl: '',
    });
    sessionStorage.setItem(SESSION_VIEW_KEYS.chartObjectState, savedSession!);
    await useChartObjectStateStore.persist.rehydrate();

    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    expect(useChartObjectStateStore.getState().byContext['trading-chart:chart-1']?.drawingsHidden).toBe(true);
  });
});
