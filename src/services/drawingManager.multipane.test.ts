// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import type { DrawingPanePrimitive } from '../utils/chartOverlayGeometryPrimitive';
import { DrawingManager } from './drawingManager';

interface MockSeriesFixture {
  series: ISeriesApi<SeriesType>;
  priceToCoordinate: ReturnType<typeof vi.fn>;
  coordinateToPrice: ReturnType<typeof vi.fn>;
  attachPrimitive: ReturnType<typeof vi.fn>;
  detachPrimitive: ReturnType<typeof vi.fn>;
  attachedPrimitives: DrawingPanePrimitive[];
}

function createMockSeries(
  paneIndex: number,
  getHeight: () => number,
  minPrice: number,
  maxPrice: number,
  precision = 5,
): MockSeriesFixture {
  const attachedPrimitives: DrawingPanePrimitive[] = [];
  const priceToCoordinate = vi.fn((price: number) => {
    const h = getHeight();
    const ratio = (maxPrice - price) / (maxPrice - minPrice);
    return ratio * h;
  });
  const coordinateToPrice = vi.fn((y: number) => {
    const h = getHeight();
    const ratio = y / (h || 1);
    return maxPrice - ratio * (maxPrice - minPrice);
  });
  const attachPrimitive = vi.fn((p: DrawingPanePrimitive) => {
    attachedPrimitives.push(p);
    p.attached({
      series: series as never,
      chart: {} as never,
      requestUpdate: vi.fn(),
    });
  });
  const detachPrimitive = vi.fn((p: DrawingPanePrimitive) => {
    p.detached();
    const idx = attachedPrimitives.indexOf(p);
    if (idx !== -1) attachedPrimitives.splice(idx, 1);
  });

  const series = {
    priceToCoordinate,
    coordinateToPrice,
    attachPrimitive,
    detachPrimitive,
    options: () => ({ visible: true, priceScaleId: 'right', priceFormat: { precision } }),
    getPane: () => ({ paneIndex: () => paneIndex }),
  } as unknown as ISeriesApi<SeriesType>;

  return {
    series,
    priceToCoordinate,
    coordinateToPrice,
    attachPrimitive,
    detachPrimitive,
    attachedPrimitives,
  };
}

function dispatchPointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  clientX: number,
  clientY: number,
) {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  target.dispatchEvent(new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
    clientY,
  }));
}

describe('DrawingManager multi-pane clipped rendering and interaction', () => {
  let manager: DrawingManager;
  let mountedContainer: HTMLElement | null = null;

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => [],
    })));
    manager = new DrawingManager();
  });

  afterEach(() => {
    if (mountedContainer) {
      manager.setChart(null, null, null, 1, mountedContainer);
      mountedContainer.remove();
      mountedContainer = null;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function setupMultiPaneHarness(initialPane0Height = 300, initialPane1Height = 171) {
    let pane0Height = initialPane0Height;
    let pane1Height = initialPane1Height;
    const width = 800;
    const timeScaleHeight = 28;
    const priceScaleWidth = 60;
    const plotWidth = width - priceScaleWidth;

    const mainFixture = createMockSeries(0, () => pane0Height, 1.0, 1.2, 5);
    const rsiFixture = createMockSeries(1, () => pane1Height, 0, 100, 2);

    const container = document.createElement('div');
    document.body.appendChild(container);
    mountedContainer = container;
    const containerHeight = initialPane0Height + 1 + initialPane1Height + timeScaleHeight;
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: width });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: containerHeight });
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      x: 10,
      y: 20,
      left: 10,
      top: 20,
      right: 10 + width,
      bottom: 20 + containerHeight,
      width,
      height: containerHeight,
      toJSON: () => ({}),
    } as DOMRect);

    const chart = {
      priceScale: () => ({ width: () => priceScaleWidth }),
      timeScale: () => ({
        height: () => timeScaleHeight,
        timeToCoordinate: (time: number) => (time - 1000) * 2,
        coordinateToTime: (x: number) => 1000 + x / 2,
        timeToIndex: (time: number) => (time - 1000) / 5,
        logicalToCoordinate: (logical: number) => logical * 10,
        coordinateToLogical: (x: number) => x / 10,
      }),
      paneSize: (idx = 0) => ({
        width: plotWidth,
        height: idx === 0 ? pane0Height : pane1Height,
      }),
      panes: () => [
        {
          paneIndex: () => 0,
          getHeight: () => pane0Height,
          getSeries: () => [mainFixture.series],
          priceScale: () => ({ width: () => priceScaleWidth }),
        },
        {
          paneIndex: () => 1,
          getHeight: () => pane1Height,
          getSeries: () => [rsiFixture.series],
          priceScale: () => ({ width: () => priceScaleWidth }),
        },
      ],
    } as unknown as IChartApi;

    const contextId = 'chart-multipane-1';
    manager.setChart(chart, mainFixture.series, 'TESTSYM', 1, container, 'M1', contextId);

    return {
      container,
      chart,
      contextId,
      mainFixture,
      rsiFixture,
      setHeights: (h0: number, h1: number) => {
        pane0Height = h0;
        pane1Height = h1;
      },
    };
  }

  it('defaults omitted paneIndex to 0 and clips Pane 0 drawings strictly inside Pane 0 bounds', () => {
    const { container, contextId, mainFixture, rsiFixture } = setupMultiPaneHarness(300, 171);

    manager.startDrawing('trendline', 'currentColor');
    manager.addPoint(1050, 1.1, null, contextId);
    // Out-of-bounds price below Pane 0 min (1.0 -> y=300; 0.9 -> y=450 overlaps Pane 1!)
    const done = manager.addPoint(1150, 0.9, null, contextId);
    expect(done).toBe(true);

    const drawings = manager.getDrawings(contextId);
    expect(drawings).toHaveLength(1);
    expect(drawings[0].paneIndex).toBeUndefined();

    const svg = container.querySelector('.chart-svg-overlay') as SVGSVGElement;
    expect(svg).not.toBeNull();

    const pane0Layer = svg.querySelector('g.rtx-drawing-pane-layer[data-pane-index="0"]') as SVGGElement;
    expect(pane0Layer).not.toBeNull();
    expect(pane0Layer.getAttribute('transform')).toBeNull();
    expect(pane0Layer.getAttribute('data-pane-height')).toBe('300');

    // Clip path strictly bounds Pane 0 geometry to {0, 0, 740, 300} so it never bleeds into Pane 1
    const pane0ClipRect = svg.querySelector('defs clipPath[id^="rtx-drawing-plot-clip-"] rect');
    expect(pane0ClipRect?.getAttribute('x')).toBe('0');
    expect(pane0ClipRect?.getAttribute('y')).toBe('0');
    expect(pane0ClipRect?.getAttribute('width')).toBe('740');
    expect(pane0ClipRect?.getAttribute('height')).toBe('300');

    const group = pane0Layer.querySelector(`g[data-id="${drawings[0].id}"]`)!;
    const clipTargets = Array.from(group.querySelectorAll('[clip-path]'));
    expect(clipTargets.length).toBeGreaterThan(0);
    // Axis labels stay outside geometry clipping so right price tags remain legible
    const axisBadges = Array.from(group.querySelectorAll('[data-axis-overlay]'));
    axisBadges.forEach((badge) => {
      expect(badge.getAttribute('clip-path')).toBeNull();
    });

    // Only Pane 0 series projected Pane 0 points
    expect(mainFixture.priceToCoordinate).toHaveBeenCalled();
    expect(rsiFixture.priceToCoordinate).not.toHaveBeenCalled();

    container.remove();
  });

  it('renders paneIndex=1 drawings on Pane 1 primary series translated by paneTop and clipped to Pane 1', () => {
    const { container, contextId, mainFixture, rsiFixture } = setupMultiPaneHarness(300, 171);

    const selectedEvents: Array<CustomEvent> = [];
    const onSelected = (e: Event) => selectedEvents.push(e as CustomEvent);
    window.addEventListener('drawing:selected', onSelected);

    try {
      manager.startDrawing('hline', 'currentColor', { paneIndex: 1 });
      const completed = manager.addPoint(1100, 50, null, contextId);
      expect(completed).toBe(true);

      const drawing = manager.getDrawings(contextId)[0];
      expect(drawing.paneIndex).toBe(1);

      const svg = container.querySelector('.chart-svg-overlay') as SVGSVGElement;
      const pane1Layer = svg.querySelector('g.rtx-drawing-pane-layer[data-pane-index="1"]') as SVGGElement;
      expect(pane1Layer).not.toBeNull();
      expect(pane1Layer.getAttribute('transform')).toBe('translate(0,301)');
      expect(pane1Layer.getAttribute('data-pane-top')).toBe('301');
      expect(pane1Layer.getAttribute('data-pane-height')).toBe('171');

      const pane1ClipRect = svg.querySelector('clipPath[id$="-pane-1"] rect');
      expect(pane1ClipRect?.getAttribute('width')).toBe('740');
      expect(pane1ClipRect?.getAttribute('height')).toBe('171');

      // 50 on RSI [0..100] -> pane-local y = 85.5 inside translate(0,301)
      const hline = pane1Layer.querySelector(`g[data-id="${drawing.id}"] line[y1]`);
      expect(Number(hline?.getAttribute('y1'))).toBeCloseTo(85.5, 4);

      expect(rsiFixture.priceToCoordinate).toHaveBeenCalledWith(50);
      expect(mainFixture.priceToCoordinate).not.toHaveBeenCalled();

      // Selection event translates anchorClientY by container.top (20) + paneTop (301) + localY (85.5)
      expect(selectedEvents).toHaveLength(1);
      expect(selectedEvents[0].detail.anchorClientY).toBeCloseTo(20 + 301 + 85.5, 3);
    } finally {
      window.removeEventListener('drawing:selected', onSelected);
      container.remove();
    }
  });

  it('re-projects pane drawings cleanly when DrawingPanePrimitive observes a pane resize and detaches on clear', () => {
    const { container, chart, contextId, mainFixture, rsiFixture, setHeights } = setupMultiPaneHarness(300, 171);

    manager.startDrawing('hline', 'currentColor', { paneIndex: 0 });
    manager.addPoint(1100, 1.1, null, contextId);

    manager.startDrawing('hline', 'currentColor', { paneIndex: 1 });
    manager.addPoint(1100, 50, null, contextId);

    expect(mainFixture.attachPrimitive).toHaveBeenCalledTimes(1);
    expect(rsiFixture.attachPrimitive).toHaveBeenCalledTimes(1);

    const pane0Primitive = mainFixture.attachedPrimitives[0];
    const pane1Primitive = rsiFixture.attachedPrimitives[0];

    const drawFrame = (primitive: DrawingPanePrimitive, w: number, h: number) => {
      const target = {
        useMediaCoordinateSpace: (fn: (scope: { context: unknown; mediaSize: { width: number; height: number } }) => void) => (
          fn({ context: {}, mediaSize: { width: w, height: h } })
        ),
      };
      primitive.paneViews()[0].renderer()!.draw(target as never);
    };

    // Initial baseline frame at (740, 300)
    drawFrame(pane0Primitive, 740, 300);
    drawFrame(pane1Primitive, 740, 171);

    // Resize Pane 0 to 200 and Pane 1 to 271 (Pane 1 top shifts 301 -> 201)
    setHeights(200, 271);
    drawFrame(pane0Primitive, 740, 200);

    const svg = container.querySelector('.chart-svg-overlay') as SVGSVGElement;
    const pane0ClipRect = svg.querySelector('clipPath[id^="rtx-drawing-plot-clip-"]:not([id$="-pane-1"]) rect');
    const pane1ClipRect = svg.querySelector('clipPath[id$="-pane-1"] rect');
    const pane1Layer = svg.querySelector('g.rtx-drawing-pane-layer[data-pane-index="1"]');

    expect(pane0ClipRect?.getAttribute('height')).toBe('200');
    expect(pane1ClipRect?.getAttribute('height')).toBe('271');
    expect(pane1Layer?.getAttribute('transform')).toBe('translate(0,201)');

    const pane1Line = pane1Layer?.querySelector('line[y1]');
    expect(Number(pane1Line?.getAttribute('y1'))).toBeCloseTo(135.5, 4);

    // Dispose removes primitives cleanly from both panes
    manager.setChart(null, null, null, 1, container);
    expect(mainFixture.detachPrimitive).toHaveBeenCalledTimes(1);
    expect(rsiFixture.detachPrimitive).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.chart-svg-overlay')).toBeNull();
    void chart;
    container.remove();
  });

  it('converts container y to pane-local y for freehand and drag interactions in Pane 1', () => {
    const { container, contextId, rsiFixture } = setupMultiPaneHarness(300, 171);

    // 1) Freehand stroke in Pane 1 at container y = 301 + 85.5 => localY = 85.5 => RSI 50
    manager.startDrawing('freehand', 'currentColor', { paneIndex: 1 });
    const recorded = manager.addFreehandPoint(120, 301 + 85.5, contextId, true);
    expect(recorded).toBe(true);
    expect(rsiFixture.coordinateToPrice).toHaveBeenCalledWith(85.5);
    const active = manager.getActiveDrawing(contextId);
    expect(active?.points[0].price).toBeCloseTo(50, 4);
    manager.cancelDrawing(contextId);

    // 2) Dragging an existing Pane 1 hline shifts delta in Pane 1 scale space cleanly
    manager.startDrawing('hline', 'currentColor', { paneIndex: 1 });
    manager.addPoint(1100, 50, null, contextId);
    const hlineDrawing = manager.getDrawings(contextId)[0];
    const svg = container.querySelector('.chart-svg-overlay') as SVGSVGElement;
    const hitTarget = svg.querySelector(`g[data-pane-index="1"] g[data-id="${hlineDrawing.id}"] line[stroke="transparent"]`) as SVGElement;
    expect(hitTarget).not.toBeNull();

    // Drag up by 17.1px (10 RSI units): 50 -> 60
    const startClientY = 20 + 301 + 85.5;
    dispatchPointer(hitTarget, 'pointerdown', 10 + 150, startClientY);
    dispatchPointer(window, 'pointermove', 10 + 150, startClientY - 17.1);
    dispatchPointer(window, 'pointerup', 10 + 150, startClientY - 17.1);

    expect(manager.getDrawings(contextId)[0].points[0].price).toBeCloseTo(60, 2);
    container.remove();
  });
});
