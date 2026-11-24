/** Create or repair the SVG host used by one mounted chart context. */
export function ensureDrawingSvgOverlay(
  container: HTMLElement,
  current: SVGSVGElement | null,
): SVGSVGElement {
  let overlay = current;
  if (overlay && overlay.parentElement !== container) {
    overlay.remove();
    overlay = null;
  }

  if (!overlay) {
    overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    overlay.setAttribute('class', 'chart-svg-overlay');
    // The SVG attribute lets interactive children override the root setting.
    overlay.setAttribute('pointer-events', 'none');
    overlay.style.cssText = [
      'position:absolute',
      'top:0',
      'left:0',
      'width:100%',
      'height:100%',
      'overflow:visible',
      'z-index:10',
    ].join(';');
    container.appendChild(overlay);
    console.log('[DrawingManager] SVG overlay created in', container.className || container.tagName);
  }

  return overlay;
}

export interface PaneSvgLayerOptions {
  svg: SVGSVGElement;
  contextId: string;
  paneIndex: number;
  paneTop: number;
  plotWidth: number;
  plotHeight: number;
}

export interface PaneSvgLayer {
  host: SVGGElement;
  clipId: string;
  clipUrl: string;
}

export function buildPanePlotClipId(contextId: string, paneIndex: number): string {
  const sanitized = contextId.replace(/[^\w-]/g, '_');
  return paneIndex === 0
    ? `rtx-drawing-plot-clip-${sanitized}`
    : `rtx-drawing-plot-clip-${sanitized}-pane-${paneIndex}`;
}

export function ensurePanePlotClipPath(
  svg: SVGSVGElement,
  clipId: string,
  width: number,
  height: number,
  x = 0,
  y = 0,
): string {
  const defs = svg.querySelector('defs') ?? svg.insertBefore(
    document.createElementNS('http://www.w3.org/2000/svg', 'defs'),
    svg.firstChild,
  );
  const existing = Array.from(defs.children).find(
    (child) => child.tagName.toLowerCase() === 'clippath' && child.getAttribute('id') === clipId,
  );
  if (existing) existing.remove();

  const clip = document.createElementNS('http://www.w3.org/2000/svg', 'clipPath');
  clip.setAttribute('id', clipId);
  const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rect.setAttribute('x', String(x));
  rect.setAttribute('y', String(y));
  rect.setAttribute('width', String(Math.max(0, width)));
  rect.setAttribute('height', String(Math.max(0, height)));
  clip.appendChild(rect);
  defs.appendChild(clip);
  return `url(#${clipId})`;
}

/**
 * Create a per-pane `<g>` host translated to the pane's vertical offset within
 * the chart container and return its matching pane-local `<clipPath>` URL.
 */
export function createPaneDrawingLayer(options: PaneSvgLayerOptions): PaneSvgLayer {
  const { svg, contextId, paneIndex, paneTop, plotWidth, plotHeight } = options;
  const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  layer.setAttribute('class', 'rtx-drawing-pane-layer');
  layer.setAttribute('data-pane-index', String(paneIndex));
  layer.setAttribute('data-pane-top', String(paneTop));
  layer.setAttribute('data-pane-width', String(Math.max(0, plotWidth)));
  layer.setAttribute('data-pane-height', String(Math.max(0, plotHeight)));
  if (paneTop !== 0) {
    layer.setAttribute('transform', `translate(0,${paneTop})`);
  }
  const clipId = buildPanePlotClipId(contextId, paneIndex);
  const clipUrl = ensurePanePlotClipPath(svg, clipId, plotWidth, plotHeight, 0, 0);
  svg.appendChild(layer);
  return { host: layer, clipId, clipUrl };
}
