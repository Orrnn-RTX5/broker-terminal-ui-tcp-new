import { fireEvent, render } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_MARKET_WATCH_COLUMNS, DEFAULT_MARKET_WATCH_OPTIONS } from '../../utils/marketWatchView';
import {
  MARKET_WATCH_FALLBACK_VIEWPORT_HEIGHT,
  MARKET_WATCH_ROW_HEIGHT,
  MARKET_WATCH_ROW_OVERSCAN,
  MarketWatchGrid,
} from './MarketWatchGrid';

const SMALL_SYMBOLS = Array.from({ length: 20 }, (_, index) => `SM${String(index).padStart(2, '0')}`);
const LARGE_SYMBOLS = Array.from({ length: 171 }, (_, index) => `SYM${String(index).padStart(3, '0')}`);

const renderGrid = (symbols: readonly string[], selected = '') => {
  const rowRefs = new Map<string, HTMLTableRowElement | null>();
  const refCallbacks = new Map(symbols.map((symbol) => [
    symbol,
    (node: HTMLTableRowElement | null) => {
      if (node) rowRefs.set(symbol, node);
      else rowRefs.delete(symbol);
    },
  ] as const));
  const view = render(
    <MarketWatchGrid
      actionableSymbolSet={new Set(symbols)}
      chartOpenableSymbolSet={new Set(symbols)}
      closedDailyChanges={new Map()}
      columns={DEFAULT_MARKET_WATCH_COLUMNS}
      getContextMenuItems={() => []}
      isSymbolListLoading={false}
      lastPrices={new Map()}
      liveQuoteSymbolSet={new Set()}
      marketWatchOptions={DEFAULT_MARKET_WATCH_OPTIONS}
      marketWatchRowRefCallbacks={refCallbacks}
      marketWatchSelectionSymbol={selected}
      onContextSelect={() => {}}
      onShowAll={() => {}}
      onSymbolSelect={() => {}}
      quoteEligibleSymbols={symbols}
      rows={symbols}
      setMarketWatchViewportRef={() => {}}
      setSortMode={() => {}}
      sortMode={null}
      translate={(source) => source}
    />,
  );
  return { ...view, rowRefs };
};

describe('MarketWatchGrid deterministic scroll windowing', () => {
  beforeAll(() => {
    // jsdom has no ResizeObserver; the grid only uses it for responsive column widths.
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
  });

  it('draws every row without spacers when the list fits within the initial window', () => {
    const { container } = renderGrid(SMALL_SYMBOLS);
    expect(container.querySelectorAll('tbody tr[data-rtx-spacer]')).toHaveLength(0);
    const dataRows = Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr.rtx-market-watch__row'));
    expect(dataRows).toHaveLength(SMALL_SYMBOLS.length);
    dataRows.forEach((row, index) => {
      expect(row.getAttribute('data-row-parity')).toBe(index % 2 === 0 ? 'odd' : 'even');
    });
  });

  it('caps frame-1 mount to <= 38 rows using 360px fallback height and renders a bottom spacer', () => {
    const { container, rowRefs } = renderGrid(LARGE_SYMBOLS, 'SYM150');
    const dataRows = Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr.rtx-market-watch__row'));
    const expectedFrameOneCount =
      Math.ceil(MARKET_WATCH_FALLBACK_VIEWPORT_HEIGHT / MARKET_WATCH_ROW_HEIGHT) + MARKET_WATCH_ROW_OVERSCAN;
    expect(dataRows).toHaveLength(expectedFrameOneCount);
    expect(dataRows.length).toBeLessThanOrEqual(38);
    expect(container.querySelectorAll('tbody tr[data-rtx-spacer="top"]')).toHaveLength(0);
    const bottomSpacer = container.querySelector<HTMLTableRowElement>('tbody tr[data-rtx-spacer="bottom"]');
    expect(bottomSpacer).not.toBeNull();
    expect(bottomSpacer?.getAttribute('aria-hidden')).toBe('true');
    expect(bottomSpacer?.style.height).toBe(`${(LARGE_SYMBOLS.length - expectedFrameOneCount) * MARKET_WATCH_ROW_HEIGHT}px`);
    expect(rowRefs.get('SYM000')).toBeInstanceOf(HTMLTableRowElement);
    expect(rowRefs.get('SYM150')).toBeUndefined();
  });

  it('renders top and bottom spacers on scroll while preserving absolute data-row-parity', () => {
    const { container } = renderGrid(LARGE_SYMBOLS);
    const viewport = container.querySelector<HTMLDivElement>('.rtx-market-watch__table-scroll')!;
    viewport.scrollTop = 400;
    fireEvent.scroll(viewport);

    const dataRows = Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr.rtx-market-watch__row'));
    expect(dataRows.length).toBeLessThanOrEqual(38);
    // scrollTop 400 / 20 = row 20; startIndex = 20 - 10 = 10, endIndex = 38 + 10 = 48.
    expect(dataRows).toHaveLength(38);
    expect(dataRows[0].querySelector('.rtx-market-watch__symbol')?.textContent).toBe('SYM010');
    expect(dataRows[0].getAttribute('data-row-parity')).toBe('odd');
    expect(dataRows[1].getAttribute('data-row-parity')).toBe('even');

    const topSpacer = container.querySelector<HTMLTableRowElement>('tbody tr[data-rtx-spacer="top"]');
    const bottomSpacer = container.querySelector<HTMLTableRowElement>('tbody tr[data-rtx-spacer="bottom"]');
    expect(topSpacer?.style.height).toBe(`${10 * MARKET_WATCH_ROW_HEIGHT}px`);
    expect(bottomSpacer?.style.height).toBe(`${(LARGE_SYMBOLS.length - 48) * MARKET_WATCH_ROW_HEIGHT}px`);
    expect(topSpacer?.hasAttribute('data-row-parity')).toBe(false);
    expect(bottomSpacer?.hasAttribute('data-row-parity')).toBe(false);
  });
});
