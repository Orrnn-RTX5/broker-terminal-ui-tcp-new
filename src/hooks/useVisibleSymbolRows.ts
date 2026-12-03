import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

const normalizeSymbol = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toUpperCase() : '';

const sameSymbols = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((symbol, index) => symbol === right[index]);

export interface VisibleSymbolRowsBinding {
  visibleSymbols: string[];
  setViewportRef: (node: HTMLElement | null) => void;
  setRowRef: (symbol: string, node: HTMLElement | null) => void;
}

/**
 * Tracks the Market Watch rows that intersect their scroll viewport.
 *
 * The returned symbols are stable in catalog/watchlist order. Consumers can
 * pass them directly to quote demand so rows subscribe when they enter view and
 * unsubscribe when they leave it. IntersectionObserver is used when available;
 * the geometry fallback keeps the same behavior in older embedded runtimes.
 */
export function useVisibleSymbolRows(
  symbols: readonly string[],
  paused = false,
): VisibleSymbolRowsBinding {
  const orderedSymbolsKey = useMemo(() => {
    const seen = new Set<string>();
    for (let i = 0; i < symbols.length; i += 1) {
      const normalized = normalizeSymbol(symbols[i]);
      if (normalized) seen.add(normalized);
    }
    return seen.size > 0 ? Array.from(seen).join('\u0000') : '';
  }, [symbols]);
  const orderedSymbols = useMemo(
    () => (orderedSymbolsKey ? orderedSymbolsKey.split('\u0000') : []),
    [orderedSymbolsKey],
  );

  const [viewportElement, setViewportElement] = useState<HTMLElement | null>(null);
  const [visibleSymbols, setVisibleSymbols] = useState<string[]>([]);
  const pausedRef = useRef(paused);
  const visibleSetRef = useRef(new Set<string>());
  const rowElementsRef = useRef(new Map<string, HTMLElement>());
  const elementSymbolsRef = useRef(new WeakMap<Element, string>());
  const observerRef = useRef<IntersectionObserver | null>(null);
  // Visible symbols whose row element was detached. When the same symbol's row re-attaches
  // (Market Watch swaps an off-screen placeholder for the full row, which remounts the <tr>),
  // it is restored at once, so the visible list never flashes empty between the detach and the
  // observer's next report. The observer's first report for the new element corrects it.
  const detachedVisibleRef = useRef(new Set<string>());

  useLayoutEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  const publishVisibleSymbols = useCallback(() => {
    if (paused) return;
    const next = orderedSymbols.filter((symbol) => visibleSetRef.current.has(symbol));
    setVisibleSymbols((current) => sameSymbols(current, next) ? current : next);
  }, [orderedSymbols, paused]);

  const setViewportRef = useCallback((node: HTMLElement | null) => {
    setViewportElement((current) => current === node ? current : node);
  }, []);

  const setRowRef = useCallback((rawSymbol: string, node: HTMLElement | null) => {
    const symbol = normalizeSymbol(rawSymbol);
    if (!symbol) return;

    const previous = rowElementsRef.current.get(symbol);
    if (previous && previous !== node) observerRef.current?.unobserve(previous);

    if (node) {
      rowElementsRef.current.set(symbol, node);
      elementSymbolsRef.current.set(node, symbol);
      observerRef.current?.observe(node);
      if (detachedVisibleRef.current.delete(symbol) && !visibleSetRef.current.has(symbol)) {
        visibleSetRef.current.add(symbol);
        publishVisibleSymbols();
      }
      return;
    }

    rowElementsRef.current.delete(symbol);
    if (!paused && visibleSetRef.current.delete(symbol)) {
      detachedVisibleRef.current.add(symbol);
      publishVisibleSymbols();
    }
  }, [paused, publishVisibleSymbols]);

  useLayoutEffect(() => {
    if (paused) {
      observerRef.current?.disconnect();
      observerRef.current = null;
      return undefined;
    }
    observerRef.current?.disconnect();
    observerRef.current = null;
    visibleSetRef.current.clear();
    detachedVisibleRef.current.clear();
    publishVisibleSymbols();
    if (!viewportElement || orderedSymbols.length === 0) return undefined;

    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver((entries) => {
        if (pausedRef.current) return;
        let changed = false;
        for (const entry of entries) {
          const symbol = elementSymbolsRef.current.get(entry.target);
          if (!symbol) continue;
          if (entry.isIntersecting) {
            if (!visibleSetRef.current.has(symbol)) {
              visibleSetRef.current.add(symbol);
              changed = true;
            }
          } else if (visibleSetRef.current.delete(symbol)) {
            changed = true;
          }
        }
        if (changed) publishVisibleSymbols();
      }, { root: viewportElement, threshold: 0 });

      observerRef.current = observer;
      rowElementsRef.current.forEach((element) => observer.observe(element));
      return () => {
        observer.disconnect();
        if (observerRef.current === observer) observerRef.current = null;
      };
    }

    let frameId: number | null = null;
    const refreshFromGeometry = () => {
      frameId = null;
      if (pausedRef.current) return;
      const rootRect = viewportElement.getBoundingClientRect();
      const layoutUnavailable = rootRect.width === 0 && rootRect.height === 0;
      const nextVisible = new Set<string>();
      rowElementsRef.current.forEach((element, symbol) => {
        const rowRect = element.getBoundingClientRect();
        if (
          layoutUnavailable
          || (rowRect.bottom > rootRect.top && rowRect.top < rootRect.bottom)
        ) {
          nextVisible.add(symbol);
        }
      });
      visibleSetRef.current = nextVisible;
      publishVisibleSymbols();
    };
    const scheduleRefresh = () => {
      if (frameId !== null) return;
      frameId = window.requestAnimationFrame(refreshFromGeometry);
    };

    viewportElement.addEventListener('scroll', scheduleRefresh, { passive: true });
    window.addEventListener('resize', scheduleRefresh);
    refreshFromGeometry();

    return () => {
      viewportElement.removeEventListener('scroll', scheduleRefresh);
      window.removeEventListener('resize', scheduleRefresh);
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, [orderedSymbols, paused, publishVisibleSymbols, viewportElement]);

  return { visibleSymbols, setViewportRef, setRowRef };
}
