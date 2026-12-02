import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDrawingContextKey,
  buildDrawingStorageKey,
  type DrawingContextIdentity,
} from '../contextKey';
import type { Drawing } from '../model/drawing';
import { DrawingDocumentStore } from './DrawingDocumentStore';

const apiMocks = vi.hoisted(() => ({
  saveDrawing: vi.fn(),
  loadDrawingState: vi.fn(),
  loadDrawings: vi.fn(),
  deleteDrawing: vi.fn(),
  clearDrawings: vi.fn(),
  setNextDrawingTimeframe: vi.fn(),
}));

vi.mock('../../services/drawingApi', () => ({
  drawingApi: apiMocks,
}));

import {
  commitBrokerAccountSessionScope,
  emitSessionChange,
} from '../../services/brokerSession';
import { DrawingPersistenceCoordinator } from './DrawingPersistenceCoordinator';

const makeDrawing = (id: string, serverId?: string): Drawing => ({
  id,
  type: 'trendline',
  points: [
    { time: 1700000000, price: 100 },
    { time: 1700000060, price: 105 },
  ],
  color: '#3b82f6',
  lineWidth: 2,
  selected: false,
  locked: false,
  ...(serverId ? { serverId } : {}),
});

const createCoordinator = (initialIdentity: DrawingContextIdentity | null) => {
  const documents = new DrawingDocumentStore();
  let currentIdentity = initialIdentity;
  const renderAll = vi.fn();
  const dispatchChanged = vi.fn();
  const onVisibilityLoaded = vi.fn();
  const coordinator = new DrawingPersistenceCoordinator({
    documents,
    getCurrentIdentity: () => currentIdentity,
    getCurrentTimeframe: () => currentIdentity?.timeframe || 'M1',
    getDrawings: (identity) => documents.get(buildDrawingContextKey(identity)),
    resolveContextIdentity: (contextId) => (
      currentIdentity && currentIdentity.contextId === contextId ? currentIdentity : null
    ),
    renderAll,
    dispatchChanged,
    onVisibilityLoaded,
  });
  return {
    coordinator,
    documents,
    renderAll,
    dispatchChanged,
    onVisibilityLoaded,
    setCurrentIdentity: (next: DrawingContextIdentity | null) => {
      currentIdentity = next;
    },
  };
};

describe('DrawingPersistenceCoordinator cross-account & logout isolation', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: '',
      serverUrl: '',
    });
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
  });

  it('never falls back to or migrates unscoped global drawings into an account-scoped context', async () => {
    const unscopedKey = buildDrawingStorageKey({ symbol: 'XAUUSD', timeframe: 'M1' });
    expect(unscopedKey).toBe('drawings-XAUUSD-M1');
    localStorage.setItem(unscopedKey, JSON.stringify([makeDrawing('guest-line')]));

    const identityB: DrawingContextIdentity = {
      contextId: 'chart-1',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      accountScope: 'account-b',
    };
    apiMocks.loadDrawingState.mockResolvedValueOnce({ drawings: [], authoritative: false });

    const { coordinator, documents } = createCoordinator(identityB);
    await coordinator.load(identityB);

    expect(documents.peek(buildDrawingContextKey(identityB))).toBeUndefined();
    expect(localStorage.getItem(buildDrawingStorageKey(identityB))).toBeNull();
  });

  it('uses active committed account scope when identity omits accountScope', () => {
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });

    const unscopedIdentity: DrawingContextIdentity = {
      contextId: 'chart-1',
      symbol: 'EURUSD',
      timeframe: 'M5',
    };
    const { coordinator } = createCoordinator(unscopedIdentity);
    const drawing = makeDrawing('acct-1001-line');

    coordinator.persistFor(unscopedIdentity, [drawing]);

    expect(localStorage.getItem('drawings-EURUSD-M5')).toBeNull();
    const scopedKey = buildDrawingStorageKey({
      symbol: 'EURUSD',
      timeframe: 'M5',
      accountScope: 'authenticated|1001|broker-a|https://broker-a.example',
    });
    expect(JSON.parse(localStorage.getItem(scopedKey) || '[]')).toEqual([
      expect.objectContaining({ id: 'acct-1001-line' }),
    ]);
  });

  it('ignores pending backend save responses after account switch or logout', async () => {
    let resolveSave!: (value: string) => void;
    apiMocks.saveDrawing.mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveSave = resolve; }),
    );

    const identityA: DrawingContextIdentity = {
      contextId: 'chart-1',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      accountScope: 'authenticated|1001|broker-a|https://broker-a.example',
    };
    const drawingA = makeDrawing('drawing-a');
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });

    const { coordinator, documents, setCurrentIdentity } = createCoordinator(identityA);
    const contextKeyA = buildDrawingContextKey(identityA);
    documents.replace(contextKeyA, [drawingA]);

    const savePromise = coordinator.save(drawingA, identityA);

    // Switch to Account B before save resolves.
    const identityB: DrawingContextIdentity = {
      ...identityA,
      accountScope: 'authenticated|1002|broker-a|https://broker-a.example',
    };
    setCurrentIdentity(identityB);
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1002',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    emitSessionChange('account_change');

    resolveSave('server-from-a');
    await savePromise;

    expect(documents.peek(contextKeyA)?.[0]?.serverId).toBeUndefined();
    expect(localStorage.getItem(buildDrawingStorageKey(identityA))).toBeNull();
    expect(localStorage.getItem(buildDrawingStorageKey(identityB))).toBeNull();
  });

  it('ignores pending backend load responses and visibility updates after logout or account switch', async () => {
    let resolveLoad!: (value: unknown) => void;
    apiMocks.loadDrawingState.mockImplementationOnce(
      () => new Promise((resolve) => { resolveLoad = resolve; }),
    );

    const identityA: DrawingContextIdentity = {
      contextId: 'trading-chart:chart-default-container',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      accountScope: 'authenticated|1001|broker-a|https://broker-a.example',
    };
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });

    const { coordinator, documents, onVisibilityLoaded, renderAll, dispatchChanged } = createCoordinator(identityA);
    const loadPromise = coordinator.load(identityA);

    // Logout before Account A's load completes.
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    emitSessionChange('logout');

    resolveLoad({
      authoritative: true,
      drawingsHidden: true,
      drawings: [{
        id: 'srv-a-1',
        type: 'trendline',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        userId: '1001',
        properties: { id: 'client-a-1', points: [{ time: 1, price: 2 }, { time: 3, price: 4 }] },
        createdAt: '',
        updatedAt: '',
      }],
    });
    await loadPromise;

    expect(onVisibilityLoaded).not.toHaveBeenCalled();
    expect(documents.peek(buildDrawingContextKey(identityA))).toBeUndefined();
    expect(localStorage.getItem(buildDrawingStorageKey(identityA))).toBeNull();
    expect(renderAll).not.toHaveBeenCalled();
    expect(dispatchChanged).not.toHaveBeenCalled();
  });

  it('ignores pending delete storage writes after account switch', async () => {
    let resolveDelete!: () => void;
    apiMocks.deleteDrawing.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveDelete = resolve; }),
    );

    const identityA: DrawingContextIdentity = {
      contextId: 'chart-1',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      accountScope: 'account-a',
    };
    const { coordinator, setCurrentIdentity } = createCoordinator(identityA);
    const deletePromise = coordinator.delete('srv-1', identityA, 'client-1');

    setCurrentIdentity({ ...identityA, accountScope: 'account-b' });
    resolveDelete();
    await deletePromise;

    expect(localStorage.getItem(buildDrawingStorageKey(identityA))).toBeNull();
  });
});
