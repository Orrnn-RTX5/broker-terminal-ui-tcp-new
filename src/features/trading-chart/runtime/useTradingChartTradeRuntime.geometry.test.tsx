// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTradingChartTradeRuntime } from './useTradingChartTradeRuntime';
import { useTradingChartTradeOverlayRenderer } from './useTradingChartTradeOverlayRenderer';

vi.mock('./useTradingChartTradeOverlayRenderer', () => ({ useTradingChartTradeOverlayRenderer: vi.fn() }));
vi.mock('./useTradingChartTradeLevelDrag', () => ({ useTradingChartTradeLevelDrag: vi.fn() }));
vi.mock('../../../services/drawingManager', () => ({ drawingManager: {} }));

const ref = <T,>(current: T) => ({ current });
const frames = new Map<number, FrameRequestCallback>();
let resizeCallback: ResizeObserverCallback;
let frameId = 0;
beforeEach(() => {
  vi.clearAllMocks();
  frames.clear();
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++frameId, callback); return frameId; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id); });
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resizeCallback = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const fixture = () => {
  const wrapper = document.createElement('div');
  const container = document.createElement('div');
  const overlay = document.createElement('div');
  wrapper.append(container, overlay);
  document.body.append(wrapper);
  vi.spyOn(container, 'offsetWidth', 'get').mockReturnValue(800);
  vi.spyOn(container, 'offsetHeight', 'get').mockReturnValue(400);
  const priceToCoordinate = vi.fn(() => 100);
  const repaint = ref(() => undefined);
  const options = {
    activeChartSourceId: 'chart-a', brokerAccountSessionScope: 'account-a', symbol: 'BTCUSD', timeframe: 'M1',
    activeTradeSnapshotsRef: ref(new Map()), containerRef: ref(container), overlayRef: ref(overlay),
    candlesRef: ref([]), currentCandleRef: ref(null), candlesLoadedRev: 0,
    chartRef: ref({ timeScale: () => ({ height: () => 20 }) }),
    seriesRef: ref({ priceScale: () => ({ width: () => 60 }), priceToCoordinate }),
    chartSettingsRef: ref({ showBidPriceLine: false }), postInteractionCallbacksRef: ref({}),
    hideLivePriceOverlay: vi.fn(),
    repaintTradeOverlayGeometryRef: repaint, tr: <T,>(source: T) => source,
  } as unknown as Parameters<typeof useTradingChartTradeRuntime>[0];
  renderHook(() => useTradingChartTradeRuntime(options));
  const runtime = vi.mocked(useTradingChartTradeOverlayRenderer).mock.lastCall![0];
  const bar = document.createElement('div');
  bar.className = 'rtx-trade-controls rtx-trade-level-badge';
  Object.assign(bar.dataset, { tradeKey: 'trade:1', role: 'ENTRY', align: 'right', display: 'inline-flex' });
  const width = vi.spyOn(bar, 'offsetWidth', 'get').mockReturnValue(180);
  const height = vi.spyOn(bar, 'offsetHeight', 'get').mockReturnValue(24);
  wrapper.append(bar);
  runtime.activeOverlayNodesRef.current = [bar];
  runtime.activeOverlayNodeDataRef.current = [{ kind: 'price-badge', price: 100 }];
  const flushFrames = () => act(() => {
    const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(0));
  });
  const resize = (inlineSize: number, blockSize: number) => act(() => resizeCallback([
    { target: bar, borderBoxSize: [{ inlineSize, blockSize }] } as unknown as ResizeObserverEntry,
  ], {} as ResizeObserver));
  return { bar, runtime, width, height, repaint, flushFrames, resize, priceToCoordinate };
};

describe('trade control geometry', () => {
  it('places a right-aligned entry once and reuses observed sizes during quote-driven relayout', () => {
    const { bar, width, height, repaint, flushFrames, resize } = fixture();
    const left = vi.spyOn(bar.style, 'left', 'set');
    const right = vi.spyOn(bar.style, 'right', 'set');
    const top = vi.spyOn(bar.style, 'top', 'set');
    flushFrames();
    expect(left).toHaveBeenCalledExactlyOnceWith('544px');
    expect(right).toHaveBeenCalledExactlyOnceWith('auto');
    expect(top).toHaveBeenCalledExactlyOnceWith('100px');
    expect(bar.dataset.priceAnchorY).toBe('100');
    expect(bar.dataset.priceAnchorOffsetY).toBe('0');
    act(() => repaint.current());
    expect(width).toHaveBeenCalledTimes(1);
    expect(height).toHaveBeenCalledTimes(1);

    // Wider live metrics reposition the bar from the observed border box.
    resize(240, 24);
    flushFrames();
    expect(bar.style.left).toBe('484px');
    expect(bar.style.top).toBe('100px');
    expect(width).toHaveBeenCalledTimes(1);
    expect(height).toHaveBeenCalledTimes(1);
  });

  it('restores the control display mode and fresh size after leaving the price pane', () => {
    const { bar, width, repaint, flushFrames, resize, priceToCoordinate } = fixture();
    flushFrames();
    priceToCoordinate.mockReturnValue(500);
    act(() => repaint.current());
    expect(bar.style.display).toBe('none');
    resize(0, 0);
    priceToCoordinate.mockReturnValue(100);
    width.mockReturnValue(200);
    act(() => repaint.current());
    expect(bar.style.display).toBe('inline-flex');
    expect(bar.style.left).toBe('524px');
    expect(bar.style.top).toBe('100px');
    expect(width).toHaveBeenCalledTimes(2);
  });

  it('reprojects trade lines when the internal price-scale table cell resizes without cursor movement', () => {
    const { runtime, flushFrames } = fixture();
    const line = document.createElement('div');
    line.className = 'rtx-trade-level-line';
    runtime.activeOverlayNodesRef.current.push(line);
    runtime.activeOverlayNodeDataRef.current.push({ kind: 'horizontal-line', price: 100 });
    flushFrames();
    expect(line.style.right).toBe('60px');
  });

  it('positions multiple cluster control bars independently by clusterKey without overwriting each other', () => {
    const { bar: firstBar, runtime, repaint, flushFrames, priceToCoordinate } = fixture();
    const wrapper = firstBar.parentElement!;
    firstBar.remove();

    const clusterA = document.createElement('div');
    clusterA.className = 'rtx-trade-controls rtx-trade-level-badge rtx-trade-controls--cluster';
    Object.assign(clusterA.dataset, { clusterKey: 'cluster:a', role: 'ENTRY', align: 'left', leftInset: '16', display: 'inline-flex' });
    vi.spyOn(clusterA, 'offsetWidth', 'get').mockReturnValue(140);
    vi.spyOn(clusterA, 'offsetHeight', 'get').mockReturnValue(18);

    const clusterB = document.createElement('div');
    clusterB.className = 'rtx-trade-controls rtx-trade-level-badge rtx-trade-controls--cluster';
    Object.assign(clusterB.dataset, { clusterKey: 'cluster:b', role: 'ENTRY', align: 'left', leftInset: '16', display: 'inline-flex' });
    vi.spyOn(clusterB, 'offsetWidth', 'get').mockReturnValue(140);
    vi.spyOn(clusterB, 'offsetHeight', 'get').mockReturnValue(18);

    wrapper.append(clusterA, clusterB);
    priceToCoordinate.mockImplementation((price?: number) => (price === 45194.95 ? 120 : 160));
    runtime.activeOverlayNodesRef.current = [clusterA, clusterB];
    runtime.activeOverlayNodeDataRef.current = [
      { kind: 'price-badge', price: 45194.95 },
      { kind: 'price-badge', price: 45191.66 },
    ];

    flushFrames();
    act(() => repaint.current());

    expect(clusterA.style.display).toBe('inline-flex');
    expect(clusterA.style.top).toBe('120px');
    expect(clusterA.style.left).toBe('16px');
    expect(clusterB.style.display).toBe('inline-flex');
    expect(clusterB.style.top).toBe('160px');
    expect(clusterB.style.left).toBe('16px');
  });

  it('separates colliding opposite-side entry bars vertically without overlapping and re-centers them when zoomed apart', () => {
    const { bar: firstBar, runtime, repaint, flushFrames, priceToCoordinate } = fixture();
    const wrapper = firstBar.parentElement!;
    firstBar.remove();

    const sellBar = document.createElement('div');
    sellBar.className = 'rtx-trade-controls rtx-trade-level-badge';
    Object.assign(sellBar.dataset, { tradeKey: 'trade:sell', role: 'ENTRY', align: 'left', leftInset: '16', display: 'inline-flex' });
    vi.spyOn(sellBar, 'offsetWidth', 'get').mockReturnValue(220);
    vi.spyOn(sellBar, 'offsetHeight', 'get').mockReturnValue(22);

    const buyBar = document.createElement('div');
    buyBar.className = 'rtx-trade-controls rtx-trade-level-badge';
    Object.assign(buyBar.dataset, { tradeKey: 'trade:buy', role: 'ENTRY', align: 'left', leftInset: '16', display: 'inline-flex' });
    vi.spyOn(buyBar, 'offsetWidth', 'get').mockReturnValue(220);
    vi.spyOn(buyBar, 'offsetHeight', 'get').mockReturnValue(22);

    wrapper.append(sellBar, buyBar);
    priceToCoordinate.mockImplementation((price?: number) => (price === 44405.21 ? 200 : 201));
    runtime.activeOverlayNodesRef.current = [sellBar, buyBar];
    runtime.activeOverlayNodeDataRef.current = [
      { kind: 'price-badge', price: 44405.21 },
      { kind: 'price-badge', price: 44404.30 },
    ];

    flushFrames();
    act(() => repaint.current());

    const sellTop = Number.parseFloat(sellBar.style.top);
    const buyTop = Number.parseFloat(buyBar.style.top);
    expect(buyTop - sellTop).toBeGreaterThanOrEqual(24);
    expect(Number(sellBar.dataset.priceAnchorOffsetY)).toBeLessThan(0);
    expect(Number(buyBar.dataset.priceAnchorOffsetY)).toBeGreaterThan(0);

    // Zoomed apart (>= 24px): both snap back to exact centered alignment (offsetY = 0).
    priceToCoordinate.mockImplementation((price?: number) => (price === 44405.21 ? 160 : 220));
    act(() => repaint.current());
    expect(sellBar.style.top).toBe('160px');
    expect(buyBar.style.top).toBe('220px');
    expect(sellBar.dataset.priceAnchorOffsetY).toBe('0');
    expect(buyBar.dataset.priceAnchorOffsetY).toBe('0');
  });
});
