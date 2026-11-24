// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import { useCrosshair } from './useCrosshair';

function Harness({
  chartRef,
  seriesRef,
  enabled = true,
  digits = 5,
}: {
  chartRef: { current: IChartApi | null };
  seriesRef: { current: ISeriesApi<any> | null };
  enabled?: boolean;
  digits?: number;
}) {
  const containerRef = { current: null as HTMLDivElement | null };
  const refs = useCrosshair({
    chartRef,
    seriesRef,
    containerRef,
    enabled,
    digits,
    timeframe: 'M1',
  });

  return (
    <div
      data-testid="container"
      ref={(el) => {
        containerRef.current = el;
      }}
    >
      <div data-testid="vert" ref={refs.vertLineRef} />
      <div data-testid="horiz" ref={refs.horizLineRef} />
      <div data-testid="center" ref={refs.centerRef} />
      <div data-testid="time" ref={refs.timeLabelRef} />
      <div data-testid="price" ref={refs.priceLabelRef} />
    </div>
  );
}

describe('useCrosshair pane-aware coordinate resolution', () => {
  let frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 1;
  let sizeChangeListeners = new Set<() => void>();

  beforeEach(() => {
    frames = new Map();
    nextFrameId = 1;
    sizeChangeListeners = new Set();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const flushFrames = () => {
    const callbacks = Array.from(frames.values());
    frames.clear();
    callbacks.forEach((cb) => cb(16));
  };

  const setupContainerGeometry = (
    container: HTMLElement,
    width: number,
    height: number,
    offsetTop = 20,
    offsetLeft = 10,
  ) => {
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: width });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: height });
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      x: offsetLeft,
      y: offsetTop,
      left: offsetLeft,
      top: offsetTop,
      right: offsetLeft + width,
      bottom: offsetTop + height,
      width,
      height,
      toJSON: () => ({}),
    } as DOMRect);
  };

  it('defaults cleanly to Pane 0 primary series when single-pane', () => {
    const mainCoordinateToPrice = vi.fn((y: number) => 1.1 + y * 0.001);
    const mainSeries = {
      coordinateToPrice: mainCoordinateToPrice,
      options: () => ({ visible: true, priceScaleId: 'right' }),
    } as unknown as ISeriesApi<any>;
    const chart = {
      applyOptions: vi.fn(),
      priceScale: () => ({ width: () => 60 }),
      timeScale: () => ({
        height: () => 26,
        coordinateToTime: () => 1700000000,
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        subscribeSizeChange: (cb: () => void) => sizeChangeListeners.add(cb),
        unsubscribeSizeChange: (cb: () => void) => sizeChangeListeners.delete(cb),
      }),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
    } as unknown as IChartApi;

    const view = render(
      <Harness chartRef={{ current: chart }} seriesRef={{ current: mainSeries }} />,
    );
    const container = view.getByTestId('container');
    setupContainerGeometry(container, 500, 300);
    fireEvent(window, new Event('resize'));
    flushFrames();

    fireEvent.pointerMove(container, { clientX: 110, clientY: 120 });
    flushFrames();

    expect(mainCoordinateToPrice).toHaveBeenCalledWith(100);
    expect(view.getByTestId('price').textContent).toBe('1.20000');
    expect(view.getByTestId('horiz').style.opacity).toBe('1');
    expect(view.getByTestId('vert').style.height).toBe('274px');
  });

  it('routes pointer y to addPane() sub-pane offset/height and queries Pane 1 primary series', () => {
    let pane0Height = 260;
    let pane1Height = 160;
    const gridHostSeries = {
      coordinateToPrice: vi.fn(() => 999),
      options: () => ({ visible: true, priceScaleId: 'volume' }),
    } as unknown as ISeriesApi<any>;
    const mainSeries = {
      coordinateToPrice: vi.fn((localY: number) => 1.08 + localY * 0.0001),
      options: () => ({ visible: true, priceScaleId: 'right' }),
      getPane: () => ({ paneIndex: () => 0 }),
    } as unknown as ISeriesApi<any>;
    const rsiSeries = {
      coordinateToPrice: vi.fn((localY: number) => 80 - localY * 0.5),
      options: () => ({ visible: true, priceScaleId: 'right', priceFormat: { precision: 2 } }),
      getPane: () => ({ paneIndex: () => 1 }),
    } as unknown as ISeriesApi<any>;

    const chart = {
      applyOptions: vi.fn(),
      priceScale: () => ({ width: () => 60 }),
      timeScale: () => ({
        height: () => 28,
        coordinateToTime: () => 1700000060,
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        subscribeSizeChange: (cb: () => void) => sizeChangeListeners.add(cb),
        unsubscribeSizeChange: (cb: () => void) => sizeChangeListeners.delete(cb),
      }),
      paneSize: (idx = 0) => ({
        width: 540,
        height: idx === 0 ? pane0Height : pane1Height,
      }),
      panes: () => [
        {
          paneIndex: () => 0,
          getHeight: () => pane0Height,
          getSeries: () => [gridHostSeries, mainSeries],
          priceScale: () => ({ width: () => 60 }),
        },
        {
          paneIndex: () => 1,
          getHeight: () => pane1Height,
          getSeries: () => [rsiSeries],
          priceScale: () => ({ width: () => 60 }),
        },
      ],
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
    } as unknown as IChartApi;

    // 260 (Pane 0) + 1 (LWC separator) + 160 (Pane 1) + 28 (timeScale) = 449
    const view = render(
      <Harness chartRef={{ current: chart }} seriesRef={{ current: mainSeries }} digits={5} />,
    );
    const container = view.getByTestId('container');
    setupContainerGeometry(container, 600, 449, 20, 10);
    fireEvent(window, new Event('resize'));
    flushFrames();

    // Pointer inside Pane 1: container y = 311 => Pane 1 starts at 261 => localY = 50
    fireEvent.pointerMove(container, { clientX: 210, clientY: 20 + 311 });
    flushFrames();

    expect(gridHostSeries.coordinateToPrice).not.toHaveBeenCalled();
    expect(mainSeries.coordinateToPrice).not.toHaveBeenCalled();
    expect(rsiSeries.coordinateToPrice).toHaveBeenCalledWith(50);
    expect(view.getByTestId('price').textContent).toBe('55.00');
    expect(view.getByTestId('horiz').style.opacity).toBe('1');
    expect(view.getByTestId('vert').style.height).toBe('421px');

    // Pointer inside Pane 0: container y = 100 => localY = 100
    (rsiSeries.coordinateToPrice as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.pointerMove(container, { clientX: 210, clientY: 20 + 100 });
    flushFrames();

    expect(mainSeries.coordinateToPrice).toHaveBeenCalledWith(100);
    expect(rsiSeries.coordinateToPrice).not.toHaveBeenCalled();
    expect(view.getByTestId('price').textContent).toBe('1.09000');

    // Pointer on 1px separator gap (container y = 260) hides price label instead of misprojecting
    fireEvent.pointerMove(container, { clientX: 210, clientY: 20 + 260 });
    flushFrames();
    expect(view.getByTestId('price').style.opacity).toBe('0');
    expect(view.getByTestId('horiz').style.opacity).toBe('0');

    // Resize panes: Pane 0 shrinks to 200, Pane 1 grows to 220 (starts at 201)
    pane0Height = 200;
    pane1Height = 220;
    sizeChangeListeners.forEach((cb) => cb());
    flushFrames();

    (mainSeries.coordinateToPrice as ReturnType<typeof vi.fn>).mockClear();
    (rsiSeries.coordinateToPrice as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.pointerMove(container, { clientX: 210, clientY: 20 + 220 });
    flushFrames();

    expect(mainSeries.coordinateToPrice).not.toHaveBeenCalled();
    expect(rsiSeries.coordinateToPrice).toHaveBeenCalledWith(19);
    expect(view.getByTestId('price').textContent).toBe('70.50');
  });
});
