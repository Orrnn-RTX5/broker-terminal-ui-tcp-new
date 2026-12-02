import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  commitBrokerAccountSessionScope,
  emitSessionChange,
} from '../services/brokerSession';
import { SESSION_VIEW_KEYS, writeSessionString } from '../services/sessionViewState';
import { useLastSymbolStore } from './useLastSymbolStore';

describe('useLastSymbolStore session & account isolation', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    useLastSymbolStore.getState().reset();
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: '',
      serverUrl: '',
    });
    useLastSymbolStore.getState().reset();
  });

  it('resets last symbol, trade settings, and quick-trade drawer visibility on logout', () => {
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    const store = useLastSymbolStore.getState();
    store.setLastSymbol('XAUUSD', 'BUY');
    store.setPanelVisible(true);
    store.setVolume(1.5);
    store.setUseRiskSizing(true);
    store.setRiskPercent(3.5);
    store.setAutoSLTP(true);
    store.setSLPips(45);
    store.setTPPips(90);
    writeSessionString(SESSION_VIEW_KEYS.lastSymbolPanelVisible, 'true');

    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    emitSessionChange('logout');

    const afterLogout = useLastSymbolStore.getState();
    expect(afterLogout).toMatchObject({
      lastSymbol: '',
      lastTradeSide: null,
      lastTradeTime: 0,
      panelVisible: false,
      volume: 0.01,
      useRiskSizing: false,
      riskPercent: 1.0,
      autoSLTP: false,
      slPips: 30,
      tpPips: 60,
    });
    expect(sessionStorage.getItem(SESSION_VIEW_KEYS.lastSymbolPanelVisible)).toBeNull();
  });

  it('resets last symbol and drawer state when switching accounts or logging in from guest mode', () => {
    // Guest sets symbol and drawer visible
    useLastSymbolStore.getState().setLastSymbol('EURUSD', 'SELL');
    useLastSymbolStore.getState().setPanelVisible(true);
    useLastSymbolStore.getState().setVolume(0.5);
    writeSessionString(SESSION_VIEW_KEYS.lastSymbolPanelVisible, 'true');

    // Guest -> Account A
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    emitSessionChange('login');

    expect(useLastSymbolStore.getState()).toMatchObject({
      lastSymbol: '',
      lastTradeSide: null,
      panelVisible: false,
      volume: 0.01,
    });
    expect(sessionStorage.getItem(SESSION_VIEW_KEYS.lastSymbolPanelVisible)).toBeNull();

    // Account A trades BTCUSD
    useLastSymbolStore.getState().setLastSymbol('BTCUSD', 'BUY');
    useLastSymbolStore.getState().setPanelVisible(true);
    useLastSymbolStore.getState().setVolume(2.0);

    // Account A -> Account B
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1002',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    emitSessionChange('account_change');

    expect(useLastSymbolStore.getState()).toMatchObject({
      lastSymbol: '',
      lastTradeSide: null,
      lastTradeTime: 0,
      panelVisible: false,
      volume: 0.01,
    });
  });

  it('preserves last symbol state across token rotation and same-account refresh restore', async () => {
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    useLastSymbolStore.getState().setLastSymbol('USDJPY', 'BUY');
    useLastSymbolStore.getState().setVolume(0.25);

    emitSessionChange('token_rotation');
    expect(useLastSymbolStore.getState()).toMatchObject({
      lastSymbol: 'USDJPY',
      lastTradeSide: 'BUY',
      volume: 0.25,
    });

    const persisted = localStorage.getItem('rtx5-last-symbol');
    expect(persisted).toBeTruthy();

    // Simulate fresh runtime memory before useAppSessionLifecycle restores Account 1001.
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: '',
      serverUrl: '',
    });
    localStorage.setItem('rtx5-last-symbol', persisted!);
    await useLastSymbolStore.persist.rehydrate();

    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    expect(useLastSymbolStore.getState()).toMatchObject({
      lastSymbol: 'USDJPY',
      lastTradeSide: 'BUY',
      volume: 0.25,
    });
  });
});
