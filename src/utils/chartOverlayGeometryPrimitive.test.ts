import { describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import {
  ChartOverlayGeometryPrimitive,
  DrawingPanePrimitive,
  resolveChartPaneLayoutAtY,
  resolveChartPaneLayouts,
  withPaneCanvasClip,
} from './chartOverlayGeometryPrimitive';

describe('chart committed overlay geometry', () => {
  it('waits for chart paint after a transform change and repaints once using the committed scale', () => {
    let coordinate = 100;
    const arrow = { top: 100 };
    const repaint = vi.fn(() => { arrow.top = coordinate; });
    const primitive = new ChartOverlayGeometryPrimitive(repaint);
    const renderer = primitive.paneViews()[0].renderer()!;
    primitive.attached();
    renderer.draw({} as never);
    expect(repaint).toHaveBeenCalledTimes(1);
    primitive.updateAllViews();
    primitive.updateAllViews();
    // The model invalidates before the library commits its new coordinates.
    coordinate = 250;
    expect(arrow.top).toBe(100);
    renderer.draw({} as never);
    renderer.draw({} as never);
    expect(arrow.top).toBe(250);
    expect(repaint).toHaveBeenCalledTimes(2);
    primitive.updateAllViews();
    coordinate = 60;
    renderer.draw({} as never);
    expect(arrow.top).toBe(60);
  });

  it('cannot move an old chart overlay after detachment', () => {
    const repaint = vi.fn();
    const primitive = new ChartOverlayGeometryPrimitive(repaint);
    const renderer = primitive.paneViews()[0].renderer()!;
    renderer.draw({} as never);
    expect(repaint).not.toHaveBeenCalled();
    primitive.attached();
    primitive.detached();
    primitive.updateAllViews();
    renderer.draw({} as never);
    expect(repaint).not.toHaveBeenCalled();
    primitive.attached();
    renderer.draw({} as never);
    expect(repaint).toHaveBeenCalledTimes(1);
  });

  it('clips live-price and pane canvas primitives strictly to the pane bitmap rect', () => {
    const ops: string[] = [];
    const context = {
      beginPath: () => ops.push('beginPath'),
      rect: (x: number, y: number, w: number, h: number) => ops.push(`rect:${x},${y},${w},${h}`),
      clip: () => ops.push('clip'),
    };
    const target = {
      useBitmapCoordinateSpace: (fn: (scope: { context: typeof context; bitmapSize: { width: number; height: number } }) => void) => (
        fn({ context, bitmapSize: { width: 800, height: 320 } })
      ),
    };

    const drawLive = vi.fn(() => ops.push('drawLive'));
    const clippedPrimitive = new ChartOverlayGeometryPrimitive(() => undefined, drawLive, { clipToPane: true });
    clippedPrimitive.attached({ series: { id: 'main' } } as never);
    clippedPrimitive.paneViews()[0].renderer()!.draw(target as never);
    expect(ops).toEqual(['beginPath', 'rect:0,0,800,320', 'clip', 'drawLive']);

    const innerOps: string[] = [];
    withPaneCanvasClip({} as never, () => innerOps.push('safeNoTarget'));
    expect(innerOps).toEqual(['safeNoTarget']);
  });

  it('notifies on pane viewport resize via DrawingPanePrimitive', () => {
    const onViewportChange = vi.fn();
    const renderCanvas = vi.fn();
    const primitive = new DrawingPanePrimitive({
      paneIndex: 1,
      onViewportChange,
      renderCanvas,
    });
    const renderer = primitive.paneViews()[0].renderer()!;
    primitive.attached({ series: { id: 'rsi' } } as never);

    let size = { width: 640, height: 180 };
    const ctx = {
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
    };
    const makeTarget = () => ({
      useMediaCoordinateSpace: (fn: (scope: { context: typeof ctx; mediaSize: typeof size }) => void) => (
        fn({ context: ctx, mediaSize: size })
      ),
      useBitmapCoordinateSpace: (fn: (scope: { context: typeof ctx; mediaSize: typeof size; bitmapSize: typeof size; horizontalPixelRatio: number; verticalPixelRatio: number }) => void) => (
        fn({ context: ctx, mediaSize: size, bitmapSize: size, horizontalPixelRatio: 1, verticalPixelRatio: 1 })
      ),
    });

    renderer.draw(makeTarget() as never);
    expect(onViewportChange).not.toHaveBeenCalled();
    expect(renderCanvas).toHaveBeenCalledTimes(1);

    renderer.draw(makeTarget() as never);
    expect(onViewportChange).not.toHaveBeenCalled();

    size = { width: 640, height: 140 };
    primitive.updateAllViews();
    renderer.draw(makeTarget() as never);
    expect(onViewportChange).toHaveBeenCalledTimes(1);
    expect(onViewportChange).toHaveBeenCalledWith(1, { width: 640, height: 140 });
    expect(ctx.rect).toHaveBeenLastCalledWith(0, 0, 640, 140);
    expect(ctx.clip).toHaveBeenCalled();

    primitive.detached();
    renderer.draw(makeTarget() as never);
    expect(onViewportChange).toHaveBeenCalledTimes(1);
  });

  it('resolves multi-pane LWC layouts skipping invisible grid/volume helpers and matches pointer y', () => {
    const gridHostSeries = { options: () => ({ visible: true, priceScaleId: 'volume' }) } as unknown as ISeriesApi<SeriesType>;
    const mainSeries = {
      options: () => ({ visible: true, priceScaleId: 'right' }),
      getPane: () => ({ paneIndex: () => 0 }),
    } as unknown as ISeriesApi<SeriesType>;
    const rsiSeries = {
      options: () => ({ visible: true, priceScaleId: 'right', priceFormat: { precision: 2 } }),
      getPane: () => ({ paneIndex: () => 1 }),
    } as unknown as ISeriesApi<SeriesType>;

    const chart = {
      priceScale: () => ({ width: () => 60 }),
      timeScale: () => ({ height: () => 28 }),
      paneSize: (idx = 0) => (idx === 0 ? { width: 740, height: 300 } : { width: 740, height: 171 }),
      panes: () => [
        {
          paneIndex: () => 0,
          getHeight: () => 300,
          getSeries: () => [gridHostSeries, mainSeries],
          priceScale: () => ({ width: () => 60 }),
        },
        {
          paneIndex: () => 1,
          getHeight: () => 171,
          getSeries: () => [rsiSeries],
          priceScale: () => ({ width: () => 60 }),
        },
      ],
    } as unknown as IChartApi;

    const layouts = resolveChartPaneLayouts(chart, mainSeries, 800, 500);
    expect(layouts).toHaveLength(2);
    expect(layouts[0]).toEqual({
      paneIndex: 0,
      top: 0,
      height: 300,
      width: 740,
      priceScaleWidth: 60,
      primarySeries: mainSeries,
    });
    expect(layouts[1]).toEqual({
      paneIndex: 1,
      top: 301,
      height: 171,
      width: 740,
      priceScaleWidth: 60,
      primarySeries: rsiSeries,
    });

    expect(resolveChartPaneLayoutAtY(layouts, 0)?.paneIndex).toBe(0);
    expect(resolveChartPaneLayoutAtY(layouts, 299)?.paneIndex).toBe(0);
    expect(resolveChartPaneLayoutAtY(layouts, 300)).toBeNull();
    expect(resolveChartPaneLayoutAtY(layouts, 301)?.paneIndex).toBe(1);
    expect(resolveChartPaneLayoutAtY(layouts, 471)?.paneIndex).toBe(1);
    expect(resolveChartPaneLayoutAtY(layouts, 472)).toBeNull();
  });
});
