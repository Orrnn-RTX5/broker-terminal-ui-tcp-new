// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { DEFAULT_MARKET_WATCH_OPTIONS } from '../../utils/marketWatchView';
import { MarketWatchServerClock } from '../layout/MarketWatchServerClock';
import { MarketWatchGrid } from './MarketWatchGrid';
import { MarketWatchSymbolExplorer } from './MarketWatchSymbolExplorer';
import { MarketWatchViewTabs } from './MarketWatchViewTabs';

describe('Left sidebar Market Watch & Navigator responsive behavior', () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  let resizeCallback: ResizeObserverCallback | null = null;

  beforeEach(() => {
    resizeCallback = null;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    useAppStore.getState().reset();
    useAppStore.setState({
      ticks: {
        BTCUSD: { symbol: 'BTCUSD', bid: 61164.05, ask: 61180.2, spread: 1615, timestamp: Date.now(), digits: 2 },
      },
    });
  });

  afterEach(() => {
    cleanup();
    useAppStore.getState().reset();
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('prevents column crushing and activates sticky horizontal scroll when MarketWatchGrid is narrowed', () => {
    const { container } = render(
      <MarketWatchGrid
        actionableSymbolSet={new Set(['BTCUSD'])}
        chartOpenableSymbolSet={new Set(['BTCUSD'])}
        catalogPriceDigits={new Map([['BTCUSD', 2]])}
        closedDailyChanges={new Map([['BTCUSD', -1.01]])}
        columns={['symbol', 'bid', 'ask', 'dailyChange']}
        getContextMenuItems={() => []}
        isSymbolListLoading={false}
        lastPrices={new Map()}
        liveQuoteSymbolSet={new Set(['BTCUSD'])}
        marketWatchOptions={{ ...DEFAULT_MARKET_WATCH_OPTIONS, autoArrange: true }}
        marketWatchRowRefCallbacks={new Map()}
        marketWatchSelectionSymbol="BTCUSD"
        onContextSelect={vi.fn()}
        onShowAll={vi.fn()}
        onSymbolSelect={vi.fn()}
        quoteEligibleSymbols={['BTCUSD']}
        rows={['BTCUSD']}
        setMarketWatchViewportRef={vi.fn()}
        setSortMode={vi.fn()}
        sortMode={null}
        translate={(value) => value}
      />,
    );

    const wrapper = container.querySelector<HTMLElement>('.rtx-market-watch__table')!;
    const scroller = container.querySelector<HTMLElement>('.rtx-market-watch__table-scroll')!;
    const table = container.querySelector<HTMLTableElement>('table.rtx-market-watch__grid')!;

    // Horizontal scrolling is enabled and readable minWidth prevents column collapse even with autoArrange on.
    expect(scroller.style.overflowX).toBe('auto');
    expect(Number.parseInt(table.style.minWidth, 10)).toBeGreaterThanOrEqual(240);

    // Simulate dragging the left sidebar narrow to 160px.
    Object.defineProperty(wrapper, 'offsetWidth', { configurable: true, value: 160 });
    act(() => {
      resizeCallback?.(
        [{ borderBoxSize: [{ inlineSize: 160, blockSize: 300 }], contentRect: { width: 160 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });

    expect(table.getAttribute('data-compact')).toBe('true');
    expect(table.getAttribute('data-horizontal-scroll')).toBe('true');

    // Simulate widening back out to 320px.
    Object.defineProperty(wrapper, 'offsetWidth', { configurable: true, value: 320 });
    act(() => {
      resizeCallback?.(
        [{ borderBoxSize: [{ inlineSize: 320, blockSize: 300 }], contentRect: { width: 320 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });

    expect(table.getAttribute('data-wide')).toBe('true');
    expect(table.getAttribute('data-horizontal-scroll')).toBeNull();
  });

  it('keeps the Market Watch header clock on a single non-wrapping line with truncated label', () => {
    const { container } = render(<MarketWatchServerClock variant="header" />);
    const clock = container.querySelector<HTMLElement>('.rtx-market-watch__title-clock')!;
    const label = container.querySelector<HTMLElement>('.rtx-market-watch__title-label')!;
    const time = container.querySelector<HTMLElement>('.rtx-market-watch__title-time')!;

    expect(clock.style.whiteSpace).toBe('nowrap');
    expect(clock.style.overflow).toBe('hidden');
    expect(label.style.textOverflow).toBe('ellipsis');
    expect(time.style.flexShrink).toBe('0');
  });

  it('renders MarketWatchViewTabs in a non-crushing horizontal scroller with overflow arrows when narrowed', () => {
    const onSelectView = vi.fn();
    const { container } = render(
      <MarketWatchViewTabs activeView="symbols" onSelectView={onSelectView} translate={(v) => v} />,
    );

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    tabs.forEach((tab) => {
      expect(tab.style.flexShrink).toBe('0');
      expect(tab.style.whiteSpace).toBe('nowrap');
    });

    const scroller = container.querySelector<HTMLElement>('.rtx-market-watch__view-tabs-scroller')!;
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 160 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 230 });
    Object.defineProperty(scroller, 'scrollLeft', { configurable: true, writable: true, value: 0 });

    act(() => {
      fireEvent.scroll(scroller);
    });

    expect(screen.getByRole('button', { name: 'Scroll views right' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scroll views left' })).toBeNull();

    scroller.scrollLeft = 40;
    act(() => {
      fireEvent.scroll(scroller);
    });

    expect(screen.getByRole('button', { name: 'Scroll views left' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scroll views right' })).toBeTruthy();
  });

  it('lays out the inline symbol search bar and count with flexbox instead of absolute overlap', () => {
    const { container } = render(
      <MarketWatchSymbolExplorer
        filteredSymbols={['EURUSD']}
        highlightIndex={-1}
        inputRef={{ current: null }}
        isSymbolListLoading={false}
        marketWatchSymbolSet={new Set(['EURUSD'])}
        symbolCount={7}
        onClose={vi.fn()}
        onSearchChange={vi.fn()}
        onSearchKeyDown={vi.fn()}
        onSelectSymbol={vi.fn()}
        search=""
        searchListboxId="mw-search-list"
        searchUniverse={['EURUSD', 'GBPUSD']}
        selectedSymbolGroup={null}
        setHighlightIndex={vi.fn()}
        setSelectedSymbolGroupKey={vi.fn()}
        setShowSymbolsPanel={vi.fn()}
        showSymbolsPanel={false}
        showingSymbolGroups={false}
        symbolDescriptionByName={new Map()}
        symbolGroups={[]}
        translate={(v) => v}
      />,
    );

    const searchBar = container.querySelector<HTMLElement>('.rtx-market-watch__search-bar')!;
    const input = container.querySelector<HTMLInputElement>('.mw-input')!;
    const count = container.querySelector<HTMLElement>('.rtx-market-watch__symbol-count')!;

    expect(searchBar.style.display).toBe('flex');
    expect(input.style.minWidth).toBe('0px');
    expect(count.style.flexShrink).toBe('0');
    expect(count.style.position).not.toBe('absolute');
  });

  it('declares container-query responsive breakpoints and cell overflow guards in CSS', () => {
    const marketWatchCss = readFileSync(resolve(process.cwd(), 'src/components/market-watch/market-watch-desktop.css'), 'utf8');
    const navigatorCss = readFileSync(resolve(process.cwd(), 'src/components/layout/NavigatorPanel.css'), 'utf8');

    expect(marketWatchCss).toContain('container-type: inline-size;');
    expect(marketWatchCss).toContain('container-name: market-watch;');
    expect(marketWatchCss).toContain('@container market-watch (max-width: 265px)');
    expect(marketWatchCss).toContain('@container market-watch (max-width: 210px)');
    expect(marketWatchCss).toContain("data-horizontal-scroll='true'");

    expect(navigatorCss).toContain('container-type: inline-size;');
    expect(navigatorCss).toContain('container-name: navigator-panel;');
    expect(navigatorCss).toContain('@container navigator-panel (max-width: 225px)');
    expect(navigatorCss).toContain('@container navigator-panel (max-width: 185px)');
  });
});
