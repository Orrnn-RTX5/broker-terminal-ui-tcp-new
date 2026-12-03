// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import { commitBrokerAccountSessionScope } from '../../../services/brokerSession';
import { useBrokerAccountSessionScope } from '../../../hooks/useBrokerAccountSessionScope';
import { DEFAULT_ALERT_MT5_METADATA } from '../../../services/alertsService';
import {
  createLocalTimeAlert,
  evaluateServerPriceAlerts,
  getAlertMt5Metadata,
  getAlertsForSymbol,
  recordCreatedServerAlert,
  resetServerPriceAlertMonitorForTests,
  syncServerAlertsList,
  toggleServerAlertEnabled,
} from '../../../services/serverPriceAlertMonitor';
import { useAppStore } from '../../../store/useAppStore';
import { TRADING_VIEW_HANDLE_SCALE, TRADING_VIEW_HANDLE_SCROLL } from './chartInteractionOptions';

const { fetchMock, replaceMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  replaceMock: vi.fn(),
}));

vi.mock('../../../services/alertsService', async () => {
  const actual = await vi.importActual<typeof import('../../../services/alertsService')>('../../../services/alertsService');
  return {
    ...actual,
    fetchPriceAlerts: fetchMock,
    replacePriceAlert: replaceMock,
  };
});

import { AlertsTab } from '../../bottom-dock/alerts/AlertsTab';
import {
  createChartAlertLinesRuntime,
  useTradingChartAlertLines,
} from './chartAlertLinesRuntime';

const tr = <T,>(source: T): T => source;

function createMockChartHarness(initialPrice = 1.125, digits = 5) {
  const host = document.createElement('div');
  host.style.position = 'relative';
  const container = document.createElement('div');
  const overlay = document.createElement('div');
  host.appendChild(container);
  host.appendChild(overlay);
  document.body.appendChild(host);

  let priceOrigin = initialPrice;
  let pxPerUnit = 10000;
  const baseY = 120;

  const priceToCoordinate = vi.fn((price: number) => baseY - (price - priceOrigin) * pxPerUnit);
  const coordinateToPrice = vi.fn((y: number) => priceOrigin + (baseY - y) / pxPerUnit);
  const applyOptions = vi.fn();
  const rangeListeners = new Set<() => void>();

  const chart = {
    applyOptions,
    options: () => ({
      handleScroll: TRADING_VIEW_HANDLE_SCROLL,
      handleScale: TRADING_VIEW_HANDLE_SCALE,
    }),
    priceScale: () => ({ width: () => 56 }),
    timeScale: () => ({
      height: () => 26,
      subscribeVisibleLogicalRangeChange: (fn: () => void) => { rangeListeners.add(fn); },
      unsubscribeVisibleLogicalRangeChange: (fn: () => void) => { rangeListeners.delete(fn); },
    }),
  } as unknown as IChartApi;

  const series = {
    priceToCoordinate,
    coordinateToPrice,
    priceScale: () => ({ width: () => 56 }),
  } as unknown as ISeriesApi<SeriesType>;

  vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 600,
    bottom: 400,
    width: 600,
    height: 400,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  Object.defineProperty(container, 'clientHeight', { value: 400, configurable: true });
  Object.defineProperty(container, 'offsetHeight', { value: 400, configurable: true });

  return {
    host,
    container,
    overlay,
    chart,
    series,
    chartRef: { current: chart },
    seriesRef: { current: series },
    containerRef: { current: container },
    overlayRef: { current: overlay },
    applyOptions,
    digits,
    shiftScale(nextOrigin: number, nextPxPerUnit = pxPerUnit) {
      priceOrigin = nextOrigin;
      pxPerUnit = nextPxPerUnit;
      rangeListeners.forEach((fn) => fn());
    },
  };
}

describe('chartAlertLinesRuntime', () => {
  const scopeKey = 'auth:broker-a:9001';

  beforeEach(() => {
    localStorage.clear();
    resetServerPriceAlertMonitorForTests();
    fetchMock.mockReset();
    replaceMock.mockReset();
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '9001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.test',
    });
    useAppStore.setState({
      isAuthenticated: true,
      isInvestorSession: false,
      selectedSymbol: 'EURUSD',
      ticks: {},
    });
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('renders dashed lines and right-aligned pill labels only for active price alerts matching symbol without recreating DOM on relayout', () => {
    const harness = createMockChartHarness(1.125, 5);
    const now = Date.now();

    syncServerAlertsList(scopeKey, [
      {
        id: 11,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.125,
        message: 'Breakout',
        triggered: false,
        triggeredAt: null,
        createdAt: now - 4000,
      },
      {
        id: 12,
        symbol: 'EURUSD',
        condition: 'below',
        price: 1.12,
        message: 'Triggered alert',
        triggered: true,
        triggeredAt: now - 1000,
        createdAt: now - 3000,
      },
      {
        id: 13,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.13,
        message: 'Disabled alert',
        triggered: false,
        triggeredAt: null,
        createdAt: now - 2000,
      },
      {
        id: 14,
        symbol: 'EURUSD',
        condition: 'below',
        price: 1.11,
        message: 'Expired alert',
        triggered: false,
        triggeredAt: null,
        createdAt: now - 1500,
      },
      {
        id: 15,
        symbol: 'XAUUSD',
        condition: 'above',
        price: 2650,
        message: 'Other symbol',
        triggered: false,
        triggeredAt: null,
        createdAt: now - 1000,
      },
    ]);
    toggleServerAlertEnabled(scopeKey, 13);
    recordCreatedServerAlert(
      scopeKey,
      {
        id: 14,
        symbol: 'EURUSD',
        condition: 'below',
        price: 1.11,
        message: 'Expired alert',
        triggered: false,
        triggeredAt: null,
        createdAt: now - 1500,
      },
      { ...DEFAULT_ALERT_MT5_METADATA, expiresAt: now - 1000 },
    );
    evaluateServerPriceAlerts(scopeKey, {});
    createLocalTimeAlert(scopeKey, {
      symbol: 'EURUSD',
      message: 'Time alert',
      targetTimeMs: now + 60_000,
      mt5Meta: { ...DEFAULT_ALERT_MT5_METADATA, source: 'time', targetTimeMs: now + 60_000 },
    });

    const controller = createChartAlertLinesRuntime({
      chartRef: harness.chartRef,
      seriesRef: harness.seriesRef,
      containerRef: harness.containerRef,
      overlayRef: harness.overlayRef,
      symbol: 'EURUSD',
      scopeKey,
      digits: 5,
      tr,
    });
    controller.reconcile();

    const lines = harness.host.querySelectorAll<HTMLElement>('.rtx-chart-alert-line');
    const pills = harness.host.querySelectorAll<HTMLElement>('.rtx-chart-alert-pill');
    expect(lines).toHaveLength(1);
    expect(pills).toHaveLength(1);
    expect(lines[0].style.borderTopStyle).toBe('dashed');
    expect(lines[0].style.top).toBe('120px');
    expect(lines[0].style.right).toBe('56px');
    expect(pills[0].textContent).toBe('Alert: Above 1.12500');
    expect(pills[0].style.right).toBe('68px');
    expect(pills[0].style.top).toBe('120px');
    expect(pills[0].style.cursor).toBe('ns-resize');
    expect(pills[0].querySelector('svg')).not.toBeNull();

    // Relayout on zoom/pan updates top without recreating DOM nodes.
    const initialLine = lines[0];
    const initialPill = pills[0];
    harness.shiftScale(1.124, 10000);
    controller.relayout();

    expect(harness.host.querySelector('.rtx-chart-alert-line')).toBe(initialLine);
    expect(harness.host.querySelector('.rtx-chart-alert-pill')).toBe(initialPill);
    expect(initialLine.style.top).toBe('110px');
    expect(initialPill.style.top).toBe('110px');

    controller.dispose();
  });

  it('drags an alert pill vertically, locks scroll/scale, commits via replacePriceAlert + recordReplacedServerAlert, and preserves MT5 metadata', async () => {
    const harness = createMockChartHarness(1.125, 5);
    const createdAt = Date.now() - 10_000;
    const customMeta = {
      source: 'ask' as const,
      action: 'notification' as const,
      sound: 'chime' as const,
      expiresAt: Date.now() + 86_400_000,
      timeoutSec: 30,
      maxIterations: 4,
      targetTimeMs: null,
    };

    syncServerAlertsList(scopeKey, []);
    recordCreatedServerAlert(
      scopeKey,
      {
        id: 21,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.125,
        message: 'Breakout watch',
        triggered: false,
        triggeredAt: null,
        createdAt,
      },
      customMeta,
    );

    replaceMock.mockResolvedValueOnce({
      created: {
        id: 22,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.127,
        message: 'Breakout watch',
        triggered: false,
        triggeredAt: null,
        createdAt: createdAt + 1000,
      },
      deletedId: 21,
    });

    const controller = createChartAlertLinesRuntime({
      chartRef: harness.chartRef,
      seriesRef: harness.seriesRef,
      containerRef: harness.containerRef,
      overlayRef: harness.overlayRef,
      symbol: 'EURUSD',
      scopeKey,
      digits: 5,
      tr,
    });
    controller.reconcile();

    const pill = harness.host.querySelector<HTMLElement>('.rtx-chart-alert-pill')!;
    fireEvent.mouseDown(pill, { button: 0, clientY: 120 });

    expect(harness.applyOptions).toHaveBeenCalledWith({ handleScroll: false, handleScale: false });

    // Move up 20px -> price 1.125 + 20/10000 = 1.12700
    fireEvent.mouseMove(window, { clientY: 100 });
    expect(pill.textContent).toBe('Alert: Above 1.12700');
    expect(pill.style.top).toBe('100px');

    fireEvent.mouseUp(window, { clientY: 100 });

    expect(harness.applyOptions).toHaveBeenLastCalledWith({
      handleScroll: TRADING_VIEW_HANDLE_SCROLL,
      handleScale: TRADING_VIEW_HANDLE_SCALE,
    });
    expect(replaceMock).toHaveBeenCalledExactlyOnceWith(21, {
      symbol: 'EURUSD',
      condition: 'above',
      price: 1.127,
      message: 'Breakout watch',
    });

    await waitFor(() => {
      const symbolAlerts = getAlertsForSymbol(scopeKey, 'EURUSD');
      expect(symbolAlerts).toHaveLength(1);
      expect(symbolAlerts[0]).toMatchObject({
        id: 22,
        price: 1.127,
        source: 'ask',
        action: 'notification',
        sound: 'chime',
        timeoutSec: 30,
        maxIterations: 4,
      });
    });
    expect(getAlertMt5Metadata(scopeKey, 22)).toEqual(customMeta);

    controller.dispose();
  });

  it('reverts cleanly to the original price when replacePriceAlert fails', async () => {
    const harness = createMockChartHarness(1.125, 5);
    syncServerAlertsList(scopeKey, [
      {
        id: 31,
        symbol: 'EURUSD',
        condition: 'above',
        price: 1.125,
        message: 'Revert test',
        triggered: false,
        triggeredAt: null,
        createdAt: 1_763_860_000_000,
      },
    ]);

    replaceMock.mockRejectedValueOnce(new Error('Alert replace failed'));
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

    const controller = createChartAlertLinesRuntime({
      chartRef: harness.chartRef,
      seriesRef: harness.seriesRef,
      containerRef: harness.containerRef,
      overlayRef: harness.overlayRef,
      symbol: 'EURUSD',
      scopeKey,
      digits: 5,
      tr,
    });
    controller.reconcile();

    const pill = harness.host.querySelector<HTMLElement>('.rtx-chart-alert-pill')!;
    fireEvent.mouseDown(pill, { button: 0, clientY: 120 });
    fireEvent.mouseMove(window, { clientY: 95 });
    expect(pill.textContent).toBe('Alert: Above 1.12750');

    fireEvent.mouseUp(window, { clientY: 95 });

    await waitFor(() => {
      expect(pill.textContent).toBe('Alert: Above 1.12500');
    });
    expect(pill.style.top).toBe('120px');
    expect(getAlertsForSymbol(scopeKey, 'EURUSD')[0]).toMatchObject({ id: 31, price: 1.125 });
    expect(dispatchSpy.mock.calls.some(([ev]) => ev.type === 'rtx:order-feedback')).toBe(true);

    controller.dispose();
  });

  it('enforces Investor read-only drag guard with cursor: default and blocks mutations', () => {
    useAppStore.setState({ isAuthenticated: true, isInvestorSession: true });
    const harness = createMockChartHarness(1.125, 5);
    syncServerAlertsList(scopeKey, [
      {
        id: 41,
        symbol: 'EURUSD',
        condition: 'below',
        price: 1.125,
        message: 'Read-only line',
        triggered: false,
        triggeredAt: null,
        createdAt: 1_763_860_000_000,
      },
    ]);

    const controller = createChartAlertLinesRuntime({
      chartRef: harness.chartRef,
      seriesRef: harness.seriesRef,
      containerRef: harness.containerRef,
      overlayRef: harness.overlayRef,
      symbol: 'EURUSD',
      scopeKey,
      digits: 5,
      isReadOnly: true,
      tr,
    });
    controller.reconcile();

    const pill = harness.host.querySelector<HTMLElement>('.rtx-chart-alert-pill')!;
    const hitArea = harness.host.querySelector<HTMLElement>('.rtx-chart-alert-hit-area')!;
    expect(pill.style.cursor).toBe('default');
    expect(hitArea.style.cursor).toBe('default');
    expect(pill).toHaveAttribute('aria-disabled', 'true');

    fireEvent.mouseDown(pill, { button: 0, clientY: 120 });
    fireEvent.mouseMove(window, { clientY: 90 });
    fireEvent.mouseUp(window, { clientY: 90 });

    expect(harness.applyOptions).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
    expect(pill.textContent).toBe('Alert: Below 1.12500');
    expect(pill.style.top).toBe('120px');

    controller.dispose();
  });

  it('syncs chart alert drag replacement directly to AlertsTab without manual refresh', async () => {
    const initialAlert = {
      id: 51,
      symbol: 'EURUSD',
      condition: 'above' as const,
      price: 1.125,
      message: 'Synced alert',
      triggered: false,
      triggeredAt: null,
      createdAt: 1_763_860_000_000,
    };
    fetchMock.mockResolvedValueOnce([initialAlert]);
    replaceMock.mockResolvedValueOnce({
      created: {
        id: 52,
        symbol: 'EURUSD',
        condition: 'above' as const,
        price: 1.1265,
        message: 'Synced alert',
        triggered: false,
        triggeredAt: null,
        createdAt: 1_763_860_100_000,
      },
      deletedId: 51,
    });

    const harness = createMockChartHarness(1.125, 5);
    const repaintRef = { current: () => undefined };

    function ChartAlertAndTabHarness() {
      const sessionScope = useBrokerAccountSessionScope();
      useTradingChartAlertLines({
        chartRef: harness.chartRef,
        seriesRef: harness.seriesRef,
        containerRef: harness.containerRef,
        overlayRef: harness.overlayRef,
        symbol: 'EURUSD',
        brokerAccountSessionScope: sessionScope,
        digits: 5,
        isActive: true,
        isChartSurfaceLight: () => false,
        tr,
        repaintAlertLinesGeometryRef: repaintRef,
      });
      return <AlertsTab active />;
    }

    render(<ChartAlertAndTabHarness />);

    expect(await screen.findByText('Synced alert')).toBeInTheDocument();
    expect(screen.getByText('1.12500')).toBeInTheDocument();

    const pill = harness.host.querySelector<HTMLElement>('.rtx-chart-alert-pill');
    expect(pill).not.toBeNull();
    expect(pill!.textContent).toBe('Alert: Above 1.12500');

    act(() => {
      fireEvent.mouseDown(pill!, { button: 0, clientY: 120 });
      fireEvent.mouseMove(window, { clientY: 105 });
      fireEvent.mouseUp(window, { clientY: 105 });
    });

    await waitFor(() => {
      expect(screen.getByText('1.12650')).toBeInTheDocument();
    });
    expect(screen.queryByText('1.12500')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(harness.host.querySelector<HTMLElement>('.rtx-chart-alert-pill')?.textContent).toBe(
      'Alert: Above 1.12650',
    );
  });

  it('supports pointerdown/pointermove/pointerup dragging on the hit area and reverts on pointercancel', () => {
    const harness = createMockChartHarness(1.125, 5);
    syncServerAlertsList(scopeKey, [
      {
        id: 61,
        symbol: 'EURUSD',
        condition: 'cross',
        price: 1.125,
        message: 'Pointer drag',
        triggered: false,
        triggeredAt: null,
        createdAt: Date.now() - 1000,
      },
    ]);

    const controller = createChartAlertLinesRuntime({
      chartRef: harness.chartRef,
      seriesRef: harness.seriesRef,
      containerRef: harness.containerRef,
      overlayRef: harness.overlayRef,
      symbol: 'EURUSD',
      scopeKey,
      digits: 5,
      tr,
    });
    controller.reconcile();

    const hitArea = harness.host.querySelector<HTMLElement>('.rtx-chart-alert-hit-area')!;
    const pill = harness.host.querySelector<HTMLElement>('.rtx-chart-alert-pill')!;
    expect(pill.textContent).toBe('Alert: Cross 1.12500');

    fireEvent.pointerDown(hitArea, { button: 0, clientY: 120, pointerId: 7 });
    expect(harness.applyOptions).toHaveBeenCalledWith({ handleScroll: false, handleScale: false });

    fireEvent.pointerMove(window, { clientY: 140, pointerId: 7 });
    expect(pill.textContent).toBe('Alert: Cross 1.12300');
    expect(pill.style.top).toBe('140px');

    fireEvent.pointerCancel(window, { pointerId: 7 });
    expect(harness.applyOptions).toHaveBeenLastCalledWith({
      handleScroll: TRADING_VIEW_HANDLE_SCROLL,
      handleScale: TRADING_VIEW_HANDLE_SCALE,
    });
    expect(replaceMock).not.toHaveBeenCalled();
    expect(pill.textContent).toBe('Alert: Cross 1.12500');
    expect(pill.style.top).toBe('120px');

    controller.dispose();
  });
});
