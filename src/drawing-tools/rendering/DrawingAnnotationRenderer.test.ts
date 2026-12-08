// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Drawing } from '../model/drawing';
import { DrawingAnnotationRenderer } from './DrawingAnnotationRenderer';

const SVG_NS = 'http://www.w3.org/2000/svg';

const makeRenderer = (formatPrice: (price: number) => string = p => p.toFixed(5)) => {
  const beginDrag = vi.fn();
  const openContextMenu = vi.fn();
  const createText = (x: number, y: number, value: string, fill: string, size: number) => {
    const el = document.createElementNS(SVG_NS, 'text');
    el.setAttribute('x', String(x));
    el.setAttribute('y', String(y));
    el.setAttribute('fill', fill);
    el.setAttribute('font-size', String(size));
    el.textContent = value;
    return el;
  };
  const createLine = (x1: number, y1: number, x2: number, y2: number, stroke: string, lineWidth: number, dash: string) => {
    const el = document.createElementNS(SVG_NS, 'line');
    el.setAttribute('x1', String(x1));
    el.setAttribute('y1', String(y1));
    el.setAttribute('x2', String(x2));
    el.setAttribute('y2', String(y2));
    el.setAttribute('stroke', stroke);
    el.setAttribute('stroke-width', String(lineWidth));
    if (dash !== 'none') el.setAttribute('stroke-dasharray', dash);
    return el;
  };
  const renderer = new DrawingAnnotationRenderer({
    projectPoint: () => ({ x: 100, y: 100 }),
    formatPrice,
    getThemeToken: (_name, fallback) => fallback,
    createLine,
    createText,
    beginDrag,
    openContextMenu,
    editAnnotation: vi.fn(),
  });
  return { renderer, beginDrag, openContextMenu };
};

const makeLabelDrawing = (overrides: Partial<Drawing> = {}): Drawing => ({
  id: 'dl-1',
  type: 'stamp',
  subtype: 'leftPriceLabel',
  points: [{ time: 100, price: 1.23456 }],
  selected: false,
  ...overrides,
});

const render = (group: SVGGElement, drawing: Drawing, isPreview = false) => {
  const { renderer } = makeRenderer();
  // Access the private renderStamp via the public render method dispatch.
  renderer.render(group, drawing, 800, 600, isPreview, '#3b82f6', 2, 'none', '1');
};

describe('DrawingAnnotationRenderer – stamp price label', () => {
  let group: SVGGElement;

  beforeEach(() => {
    group = document.createElementNS(SVG_NS, 'g');
    document.body.appendChild(group);
  });

  describe('Left Price Label', () => {
    it('anchors the tag to the left of (point.x, point.y) with a pointed beak at (point.x, point.y)', () => {
      const drawing = makeLabelDrawing({ subtype: 'leftPriceLabel' });
      render(group, drawing);

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      expect(tag).toBeTruthy();
      expect(tag.getAttribute('data-label-side')).toBe('left');

      // The path must contain a coordinate equal to (100, 100) — the beak tip.
      const d = tag.getAttribute('d')!;
      expect(d).toContain('L 100 100');
    });

    it('formats price using options.formatPrice, not raw toFixed(5)', () => {
      const fmt = vi.fn((p: number) => `$${p.toFixed(2)}`);
      const { renderer } = makeRenderer(fmt);
      renderer.render(group, makeLabelDrawing(), 800, 600, false, '#3b82f6', 2, 'none', '1');

      expect(fmt).toHaveBeenCalledWith(1.23456);
      const text = group.querySelector('[data-geometry-role="stamp-price-label-text"]');
      expect(text?.textContent).toBe('$1.23');
    });

    it('honors custom drawing.color over icon.bg fallback', () => {
      const drawing = makeLabelDrawing({ color: '#ff0000' });
      render(group, drawing);

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      expect(tag.getAttribute('fill')).toBe('#ff0000');
    });

    it('falls back to icon.bg when drawing.color is not set', () => {
      render(group, makeLabelDrawing());

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      // STAMP_GLYPHS.leftPriceLabel.bg is '#2563eb'
      expect(tag.getAttribute('fill')).toBe('#2563eb');
    });

    it('fires beginDrag on pointerdown when not previewing', () => {
      const { renderer, beginDrag } = makeRenderer();
      renderer.render(group, makeLabelDrawing(), 800, 600, false, '#3b82f6', 2, 'none', '1');

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      tag.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(beginDrag).toHaveBeenCalledOnce();
      expect(beginDrag.mock.calls[0][1]).toBe('dl-1');
      expect(beginDrag.mock.calls[0][2]).toBe(0);
    });

    it('fires openContextMenu on contextmenu when not previewing', () => {
      const { renderer, openContextMenu } = makeRenderer();
      renderer.render(group, makeLabelDrawing(), 800, 600, false, '#3b82f6', 2, 'none', '1');

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      tag.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      expect(openContextMenu).toHaveBeenCalledOnce();
      expect(openContextMenu.mock.calls[0][1]).toBe('dl-1');
    });

    it('does not attach pointer listeners during preview', () => {
      const { renderer, beginDrag } = makeRenderer();
      renderer.render(group, makeLabelDrawing(), 800, 600, true, '#3b82f6', 2, 'none', '1');

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      tag.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(beginDrag).not.toHaveBeenCalled();
    });
  });

  describe('Right Price Label', () => {
    it('anchors the tag to the right of (point.x, point.y) with a pointed beak at (point.x, point.y)', () => {
      const drawing = makeLabelDrawing({ subtype: 'rightPriceLabel' });
      render(group, drawing);

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      expect(tag).toBeTruthy();
      expect(tag.getAttribute('data-label-side')).toBe('right');

      const d = tag.getAttribute('d')!;
      // Beak tip at (100, 100)
      expect(d).toContain('L 100 100');
      // Body extends to the right: right edge = 100 + 8 + boxWidth
      // boxWidth = max(58, ceil(7*6.8+14)) = max(58, ceil(61.6)) = 62
      // right = 100 + 8 + 62 = 170; outer-right corners rounded at radius=3
      // so the path has H 167 (right - radius) before the Q curve.
      expect(d).toContain('H 167');
    });

    it('formats price using options.formatPrice', () => {
      const fmt = vi.fn((p: number) => `$${p.toFixed(4)}`);
      const { renderer } = makeRenderer(fmt);
      renderer.render(group, makeLabelDrawing({ subtype: 'rightPriceLabel' }), 800, 600, false, '#3b82f6', 2, 'none', '1');

      expect(fmt).toHaveBeenCalledWith(1.23456);
      const text = group.querySelector('[data-geometry-role="stamp-price-label-text"]');
      expect(text?.textContent).toBe('$1.2346');
    });

    it('honors custom drawing.color', () => {
      const drawing = makeLabelDrawing({ subtype: 'rightPriceLabel', color: '#00ff00' });
      render(group, drawing);

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      expect(tag.getAttribute('fill')).toBe('#00ff00');
    });
  });

  describe('Selection outline', () => {
    it('renders a selection outline path when selected and not previewing', () => {
      const drawing = makeLabelDrawing({ selected: true });
      render(group, drawing);

      const sel = group.querySelector('[data-geometry-role="stamp-price-label-selection"]') as SVGPathElement;
      expect(sel).toBeTruthy();
      expect(sel.getAttribute('stroke')).toBe('#fff');
      expect(sel.getAttribute('stroke-width')).toBe('2');
      expect(sel.getAttribute('stroke-linejoin')).toBe('round');
      expect(sel.getAttribute('fill')).toBe('none');
      expect(sel.getAttribute('pointer-events')).toBe('none');
    });

    it('does not render a selection outline during preview', () => {
      const drawing = makeLabelDrawing({ selected: true });
      render(group, drawing, true);

      const sel = group.querySelector('[data-geometry-role="stamp-price-label-selection"]');
      expect(sel).toBeNull();
    });

    it('does not render a selection outline when not selected', () => {
      render(group, makeLabelDrawing({ selected: false }));

      const sel = group.querySelector('[data-geometry-role="stamp-price-label-selection"]');
      expect(sel).toBeNull();
    });
  });

  describe('Dynamic tag width for long formatted prices', () => {
    it('expands boxWidth for a long formatted price string', () => {
      const longPrice = '12345678901234567890.12345';
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const fmt = (_price: number) => longPrice;
      const { renderer } = makeRenderer(fmt);
      renderer.render(group, makeLabelDrawing(), 800, 600, false, '#3b82f6', 2, 'none', '1');

      const text = group.querySelector('[data-geometry-role="stamp-price-label-text"]');
      expect(text?.textContent).toBe(longPrice);

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      const d = tag.getAttribute('d')!;
      // boxWidth = max(58, ceil(25*6.8+14)) = max(58, 184) = 184
      // For left side: left = 100 - 8 - 184 = -92, right = 100 - 8 = 92
      // Path should contain H 92 (right edge of body before beak)
      expect(d).toContain('H 92');
    });

    it('uses minimum boxWidth of 58 for short prices', () => {
      const { renderer } = makeRenderer(() => '1.0');
      renderer.render(group, makeLabelDrawing(), 800, 600, false, '#3b82f6', 2, 'none', '1');

      const tag = group.querySelector('[data-geometry-role="stamp-price-label"]') as SVGPathElement;
      const d = tag.getAttribute('d')!;
      // boxWidth = max(58, ceil(3*6.8+14)) = max(58, ceil(34.4)) = 58
      // left side: left = 100 - 8 - 58 = 34, right = 100 - 8 = 92
      expect(d).toContain('H 92');
      expect(d).toContain('H 37'); // left + radius = 34 + 3
    });
  });
});