import { act, fireEvent, render } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { defaultChartProperties, useChartSettingsStore } from '../../store/useChartSettingsStore';
import { DEFAULT_MARKET_WATCH_COLUMNS, DEFAULT_MARKET_WATCH_OPTIONS } from '../../utils/marketWatchView';

// Row renders call useUiTranslation exactly once per render, so this counts row renders.
const rowRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../../hooks/useUiTranslation', () => ({
  useUiTranslation: () => {
    rowRenders.count += 1;
    return (source: string) => source;
  },
}));

import { MarketWatchGrid } from './MarketWatchGrid';

const SYMBOLS = ['AAA', 'BBB', 'CCC'];
const ACTIONABLE = new Set(['AAA', 'CCC']);
const CHART_OPENABLE = new Set(SYMBOLS);
const CLOSED_DAILY = new Map<string, number>();
const LAST_PRICES = new Map();
const LIVE = new Set<string>();
const CATALOG_DIGITS = new Map<string, number>();
const REF_CALLBACKS = new Map(SYMBOLS.map((symbol) => [symbol, () => {}] as const));

describe('MarketWatchGrid row memoization', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
  });

  beforeEach(() => {
    rowRenders.count = 0;
  });

  // Fresh handler closures on every call, like a parent that does not memoize them.
  const buildGrid = (handlers: {
    getContextMenuItems: (symbol: string) => never[];
    onContextSelect: (symbol: string) => void;
    onSymbolSelect: (symbol: string) => void;
  }, selection = '') => (
    <MarketWatchGrid
      actionableSymbolSet={ACTIONABLE}
      chartOpenableSymbolSet={CHART_OPENABLE}
      catalogPriceDigits={CATALOG_DIGITS}
      closedDailyChanges={CLOSED_DAILY}
      columns={DEFAULT_MARKET_WATCH_COLUMNS}
      getContextMenuItems={(symbol) => handlers.getContextMenuItems(symbol)}
      isSymbolListLoading={false}
      lastPrices={LAST_PRICES}
      liveQuoteSymbolSet={LIVE}
      marketWatchOptions={DEFAULT_MARKET_WATCH_OPTIONS}
      marketWatchRowRefCallbacks={REF_CALLBACKS}
      marketWatchSelectionSymbol={selection}
      onContextSelect={(symbol) => handlers.onContextSelect(symbol)}
      onShowAll={() => {}}
      onSymbolSelect={(symbol) => handlers.onSymbolSelect(symbol)}
      quoteEligibleSymbols={SYMBOLS}
      rows={SYMBOLS}
      setMarketWatchViewportRef={() => {}}
      setSortMode={() => {}}
      sortMode={null}
      translate={(source) => source}
    />
  );

  const makeHandlers = () => ({
    getContextMenuItems: vi.fn((): never[] => []),
    onContextSelect: vi.fn(),
    onSymbolSelect: vi.fn(),
  });

  it('does not re-render unchanged rows when the grid re-renders with new closures', () => {
    const handlers = makeHandlers();
    const { rerender } = render(buildGrid(handlers));
    expect(rowRenders.count).toBeGreaterThanOrEqual(SYMBOLS.length);
    const afterMount = rowRenders.count;

    rerender(buildGrid(handlers));
    rerender(buildGrid(handlers));
    expect(rowRenders.count).toBe(afterMount);
  });

  it('re-renders only the rows whose own props change (selection moves between two rows)', () => {
    const handlers = makeHandlers();
    const { rerender } = render(buildGrid(handlers, 'AAA'));
    const afterMount = rowRenders.count;

    rerender(buildGrid(handlers, 'BBB'));
    // AAA loses selection, BBB gains it; CCC is untouched.
    expect(rowRenders.count - afterMount).toBe(2);
  });

  it('builds context menu items only when a row context menu opens', () => {
    const handlers = makeHandlers();
    const { container } = render(buildGrid(handlers));
    expect(handlers.getContextMenuItems).not.toHaveBeenCalled();

    const rows = container.querySelectorAll<HTMLTableRowElement>('tbody > tr');
    fireEvent.contextMenu(rows[1]);
    expect(handlers.getContextMenuItems).toHaveBeenCalledTimes(1);
    expect(handlers.getContextMenuItems).toHaveBeenCalledWith('BBB');
    expect(handlers.onContextSelect).toHaveBeenCalledTimes(1);
    expect(handlers.onContextSelect).toHaveBeenCalledWith('BBB');
  });

  it('click, context and double-click call the handlers with the row symbol', () => {
    const handlers = makeHandlers();
    const opened: string[] = [];
    const listener = (event: Event) => opened.push((event as CustomEvent<{ symbol: string }>).detail.symbol);
    window.addEventListener('openOrderDialog', listener);
    try {
      const { container, rerender } = render(buildGrid(handlers));
      // Handlers must read the latest props, not the ones from the first render.
      const next = makeHandlers();
      rerender(buildGrid(next));
      const rows = container.querySelectorAll<HTMLTableRowElement>('tbody > tr');

      fireEvent.click(rows[2]);
      expect(next.onSymbolSelect).toHaveBeenCalledWith('CCC');
      expect(handlers.onSymbolSelect).not.toHaveBeenCalled();

      fireEvent.contextMenu(rows[0]);
      expect(next.onContextSelect).toHaveBeenCalledWith('AAA');

      // Actionable symbol opens the order dialog; non-actionable (BBB) does not.
      fireEvent.doubleClick(rows[0]);
      fireEvent.doubleClick(rows[1]);
      expect(opened).toEqual(['AAA']);
    } finally {
      window.removeEventListener('openOrderDialog', listener);
    }
  });

  it('skips row re-renders when hidden on ticks across 171 symbols and toggles visibility under 500ms', () => {
    const symbols171 = Array.from({ length: 171 }, (_, i) => `SYM${String(i).padStart(3, '0')}`);
    const refMap = new Map(symbols171.map((symbol) => [symbol, () => {}] as const));
    const actionable171 = new Set(symbols171);
    const closed171 = new Map<string, number>();
    const last171 = new Map();
    const live171 = new Set(symbols171);
    const onContextSelect = vi.fn();
    const onShowAll = vi.fn();
    const onSymbolSelect = vi.fn();
    const setViewport = vi.fn();
    const setSort = vi.fn();
    const getMenu = vi.fn((): never[] => []);
    const translate = (source: string) => source;

    const render171 = (panelHidden: boolean) => (
      <MarketWatchGrid
        hidden={panelHidden}
        panelHidden={panelHidden}
        actionableSymbolSet={actionable171}
        chartOpenableSymbolSet={actionable171}
        catalogPriceDigits={CATALOG_DIGITS}
        closedDailyChanges={closed171}
        columns={DEFAULT_MARKET_WATCH_COLUMNS}
        getContextMenuItems={getMenu}
        isSymbolListLoading={false}
        lastPrices={last171}
        liveQuoteSymbolSet={live171}
        marketWatchOptions={DEFAULT_MARKET_WATCH_OPTIONS}
        marketWatchRowRefCallbacks={refMap}
        marketWatchSelectionSymbol="SYM000"
        onContextSelect={onContextSelect}
        onShowAll={onShowAll}
        onSymbolSelect={onSymbolSelect}
        quoteEligibleSymbols={symbols171}
        rows={symbols171}
        setMarketWatchViewportRef={setViewport}
        setSortMode={setSort}
        sortMode={null}
        translate={translate}
      />
    );

    const { rerender } = render(render171(false));
    const afterMount = rowRenders.count;
    expect(afterMount).toBeGreaterThan(0);

    const t0 = performance.now();
    rerender(render171(true));
    const hideMs = performance.now() - t0;
    const afterHide = rowRenders.count;

    // Live ticks arriving while hidden (Details view open) must not re-render hidden rows.
    act(() => {
      const nextTicks: Record<string, { symbol: string; bid: number; ask: number; spread: number; timestamp: number }> = {};
      for (let i = 0; i < 40; i++) {
        const sym = symbols171[i];
        nextTicks[sym] = { symbol: sym, bid: 100 + i, ask: 100.5 + i, spread: 50, timestamp: Date.now() };
      }
      useAppStore.getState().setTicksBatch(Object.entries(nextTicks));
    });
    expect(rowRenders.count).toBe(afterHide);

    const t1 = performance.now();
    rerender(render171(false));
    const showMs = performance.now() - t1;

    expect(hideMs).toBeLessThan(500);
    expect(showMs).toBeLessThan(500);
  });

  it('re-renders only the single matching MarketWatchRow when a live tick arrives for one symbol', () => {
    const handlers = makeHandlers();
    act(() => {
      useAppStore.getState().setTicksBatch([
        ['AAA', { symbol: 'AAA', bid: 1.1, ask: 1.1002, spread: 2, timestamp: 1 }],
        ['BBB', { symbol: 'BBB', bid: 1.2, ask: 1.2002, spread: 2, timestamp: 1 }],
        ['CCC', { symbol: 'CCC', bid: 1.3, ask: 1.3002, spread: 2, timestamp: 1 }],
      ]);
    });

    render(buildGrid(handlers));
    const afterMount = rowRenders.count;

    act(() => {
      useAppStore.getState().setTicksBatch([
        ['AAA', { symbol: 'AAA', bid: 1.1005, ask: 1.1007, spread: 2, timestamp: 2 }],
      ]);
    });

    expect(rowRenders.count - afterMount).toBe(1);
  });

  it('does not re-render MarketWatchRow when unrelated chart settings change', () => {
    const handlers = makeHandlers();
    const prevState = useChartSettingsStore.getState();
    act(() => {
      useChartSettingsStore.setState({
        syncQuoteColorsWithChart: true,
        globalProperties: { ...defaultChartProperties, showGrid: true },
      });
    });

    try {
      render(buildGrid(handlers));
      const afterMount = rowRenders.count;

      act(() => {
        useChartSettingsStore.setState((state) => ({
          globalProperties: {
            ...state.globalProperties,
            showGrid: false,
            chartAutoScroll: false,
          },
        }));
      });

      expect(rowRenders.count).toBe(afterMount);
    } finally {
      act(() => {
        useChartSettingsStore.setState({
          syncQuoteColorsWithChart: prevState.syncQuoteColorsWithChart,
          globalProperties: prevState.globalProperties,
          symbolProperties: prevState.symbolProperties,
          activeColorSymbol: prevState.activeColorSymbol,
        });
      });
    }
  });
});
