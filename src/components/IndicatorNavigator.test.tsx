// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IndicatorNavigator } from './IndicatorNavigator';
import { isIndicatorSupported } from '../utils/indicatorSupport';
import {
  BUILTIN_CATALOG_CATEGORIES,
  BUILTIN_INDICATOR_CATALOG,
  getBuiltinCatalogStats,
  loadBuiltinIndicatorSource,
  loadBuiltinRx5Bytes,
} from '../features/orrnn-editor/orrnnBuiltinCatalog';
import { saveLocalOrrnnScript } from '../features/orrnn-editor/orrnnLocalStorage';
import { registerChartIndicatorBridge } from '../services/indicatorManager';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('IndicatorNavigator availability contract', () => {
  it('adds supported indicators and keeps unsupported entries non-interactive', () => {
    const onAddIndicator = vi.fn();
    render(
      <IndicatorNavigator
        isOpen
        onClose={vi.fn()}
        onAddIndicator={onAddIndicator}
      />,
    );

    const movingAverage = screen.getByText('Moving Average').closest('div[aria-disabled]');
    expect(movingAverage).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add' })[0]);
    expect(onAddIndicator).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Moving Average',
      category: 'Trend',
    }));

    const ichimoku = screen.getByText('Ichimoku Cloud').closest('div[aria-disabled]');
    expect(ichimoku).toHaveAttribute('aria-disabled', 'true');
    fireEvent.doubleClick(ichimoku!);
    expect(onAddIndicator).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button', { name: 'Unavailable' })[0]).toBeDisabled();
  });

  it('recognizes persisted unique IDs by their indicator prefix', () => {
    expect(isIndicatorSupported('macd-1700000000000')).toBe(true);
    expect(isIndicatorSupported('volume')).toBe(true);
    expect(isIndicatorSupported('ichimoku-1700000000000')).toBe(false);
  });

  it('preserves the Volume Enable action and its chart command payload', () => {
    const onAddIndicator = vi.fn();
    render(
      <IndicatorNavigator
        isOpen
        initialCategory="Volume"
        onClose={vi.fn()}
        onAddIndicator={onAddIndicator}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Enable' }));

    expect(onAddIndicator).toHaveBeenCalledExactlyOnceWith({
      id: expect.stringMatching(/^volume-\d+$/),
      name: 'Volume',
      category: 'Volume',
      description: 'Trading volume bars',
      parameters: {},
    });
  });
});

describe('IndicatorNavigator browsing and keyboard interactions', () => {
  it('shows an empty state for a category and search intersection, then finds the indicator in All', () => {
    render(
      <IndicatorNavigator
        isOpen
        initialCategory="Trend"
        onClose={vi.fn()}
        onAddIndicator={vi.fn()}
      />,
    );

    const search = screen.getByRole('textbox', { name: 'Search indicators...' });
    fireEvent.change(search, { target: { value: 'RSI' } });

    expect(screen.getByRole('button', { name: 'Trend' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('No indicators found matching "RSI"');
    expect(screen.queryByRole('heading', { name: 'RSI' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));

    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Trend' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'RSI' })).toBeInTheDocument();
  });

  it('names the modal and close control, and handles Escape without sending it to the terminal', () => {
    const onClose = vi.fn();
    const onTerminalKeyDown = vi.fn();
    render(
      <div onKeyDown={onTerminalKeyDown}>
        <IndicatorNavigator isOpen onClose={onClose} onAddIndicator={vi.fn()} />
      </div>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Indicators' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onTerminalKeyDown).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps forward and reverse Tab navigation inside the modal, skipping unavailable actions', async () => {
    const user = userEvent.setup();
    render(<IndicatorNavigator isOpen onClose={vi.fn()} onAddIndicator={vi.fn()} />);

    const close = screen.getByRole('button', { name: 'Close' });
    const lastAvailableAction = screen.getByRole('button', { name: 'Enable' });
    close.focus();
    expect(close).toHaveFocus();

    await user.tab({ shift: true });
    expect(lastAvailableAction).toHaveFocus();

    await user.tab();
    expect(close).toHaveFocus();

    await user.tab();
    expect(screen.getByRole('textbox', { name: 'Search indicators...' })).toHaveFocus();
  });

  it('focuses search on opening and restores focus to the opener when isOpen becomes false', () => {
    const onClose = vi.fn();
    const onAddIndicator = vi.fn();
    const contents = (isOpen: boolean) => (
      <>
        <button type="button">Open indicators</button>
        <IndicatorNavigator isOpen={isOpen} onClose={onClose} onAddIndicator={onAddIndicator} />
      </>
    );
    const { rerender } = render(contents(false));
    const opener = screen.getByRole('button', { name: 'Open indicators' });
    opener.focus();

    rerender(contents(true));
    expect(screen.getByRole('textbox', { name: 'Search indicators...' })).toHaveFocus();

    rerender(contents(false));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();

    rerender(contents(true));
    expect(screen.getByRole('textbox', { name: 'Search indicators...' })).toHaveFocus();
  });
});

describe('IndicatorNavigator Section 8 Categorized 500+ Indicator Library & Personal Sections', () => {
  it('exposes the deduplicated 528-entry clean-room catalog (515 native + 13 blocked) across all 12 categories A-X', async () => {
    const stats = getBuiltinCatalogStats();
    expect(stats.total).toBe(528);
    expect(stats.nativeReady).toBe(515);
    expect(stats.blockedExchange).toBe(13);
    expect(stats.planned).toBe(0);
    expect(BUILTIN_CATALOG_CATEGORIES).toHaveLength(12);
    expect(BUILTIN_INDICATOR_CATALOG).toHaveLength(528);

    const supertrendSrc = await loadBuiltinIndicatorSource('supertrend');
    expect(supertrendSrc).toContain('//@orrnn=1');
    expect(supertrendSrc).toContain('ta.supertrend');
    expect(await loadBuiltinIndicatorSource('non_existent_id')).toBeNull();

    // Verify lazy .rx5 loader validates RX5\0 magic and skips blocked entries cleanly
    expect(await loadBuiltinRx5Bytes('exchange_true_tick_delta')).toBeNull();
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url) => {
      expect(String(url)).toContain('orrnn-indicators/dash_mtf_trend_matrix.rx5');
      const fakeRx5 = new Uint8Array(64);
      fakeRx5[0] = 0x52;
      fakeRx5[1] = 0x58;
      fakeRx5[2] = 0x35;
      fakeRx5[3] = 0x00;
      return {
        ok: true,
        arrayBuffer: async () => fakeRx5.buffer,
      } as Response;
    }) as unknown as typeof fetch;
    try {
      const loaded = await loadBuiltinRx5Bytes('dash_mtf_trend_matrix');
      expect(loaded).not.toBeNull();
      expect(loaded?.byteLength).toBe(64);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('renders Personal, Built-in (All Indicators + A-K), disabled Community placeholder, A-Z sort, and Blocked (Feed Unavailable) badges', () => {
    render(<IndicatorNavigator isOpen onClose={vi.fn()} onAddIndicator={vi.fn()} />);

    expect(screen.getByText('PERSONAL')).toBeInTheDocument();
    expect(screen.getByText('BUILT-IN')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Favorites' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'My Scripts' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recently Used' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All Indicators' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Community (Coming Soon)' })).toBeDisabled();

    for (const cat of BUILTIN_CATALOG_CATEGORIES) {
      expect(screen.getByRole('button', { name: cat.name })).toBeInTheDocument();
    }

    // Browse Volume & Order Flow (Category D) -> shows blocked_exchange badge & native ready items
    fireEvent.click(screen.getByRole('button', { name: 'Volume & Order Flow' }));
    const blockedRow = screen.getByTestId('catalog-indicator-row-exchange_true_tick_delta');
    expect(blockedRow).toHaveAttribute('aria-disabled', 'true');
    expect(blockedRow).toHaveTextContent('Blocked (Feed Unavailable)');
    expect(blockedRow).toHaveTextContent('PROPRIETARY-ORRNN-CLEAN-ROOM');

    // Alphabetical A-Z sort toggle reorders catalog items
    const sortBtn = screen.getByTestId('indicator-sort-toggle');
    fireEvent.click(sortBtn);
    expect(sortBtn).toHaveAttribute('aria-pressed', 'true');
    const headings = Array.from(document.querySelectorAll('.rtx-indicator-list h4')).map((el) => el.textContent);
    expect(headings[0]).toBe('Accumulation / Distribution Line (ADL)');

    // Zero third-party branding in visible catalog text
    const dialogText = screen.getByRole('dialog').textContent ?? '';
    expect(dialogText).not.toMatch(/\b(MT5|MetaTrader|EA|EAs|Expert|Pine)\b/);
  });

  it('persists Favorites and Recently Used in localStorage and loads My Scripts from orrnnLocalStorage', async () => {
    await saveLocalOrrnnScript({
      scriptId: 'local-ind-uuid-1',
      name: 'My Custom Alpha',
      mode: 'indicator',
      sourceOrrnn: `//@orrnn=1\nindicator("My Custom Alpha", overlay = true)\nplot(ta.sma(close, 5), title = "A5")\n`,
    });

    const addOrReplaceIndicator = vi.fn(async () => ({
      instanceId: 'inst-1',
      scriptId: 's1',
      title: 'Supertrend',
      manifest: {} as never,
      overlay: true,
      paneIndex: 0,
      visible: true,
      inputs: {},
      outputs: null,
      lastElapsedMs: 1,
    }));
    const unregister = registerChartIndicatorBridge({
      contextId: 'chart-test-1',
      getSymbol: () => 'EURUSD',
      getTimeframe: () => 'M15',
      getIndicatorManager: () => ({ getIndicators: () => [], removeIndicator: vi.fn() } as never),
      getOrrnnHost: () => ({
        getIndicators: () => [],
        addOrReplaceIndicator,
        subscribe: () => () => {},
      } as never),
    });

    const onClose = vi.fn();
    const { unmount } = render(
      <IndicatorNavigator
        isOpen
        targetContextId="chart-test-1"
        onClose={onClose}
        onAddIndicator={vi.fn()}
      />,
    );

    // Ensure async My Scripts load settles cleanly within waitFor/act before interacting
    fireEvent.click(screen.getByRole('button', { name: 'My Scripts' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'My Custom Alpha' })).toBeInTheDocument();
    });

    // Star Supertrend in Category A
    fireEvent.click(screen.getByRole('button', { name: 'Trend & Moving Averages' }));
    const supertrendFavBtn = screen.getByRole('button', { name: 'Favorite Supertrend' });
    fireEvent.click(supertrendFavBtn);
    expect(supertrendFavBtn).toHaveAttribute('aria-pressed', 'true');

    // Add Supertrend -> lazy-loads .orrnn, compiles to .rx5, attaches via OrrnnIndicatorHost, records Recently Used
    const supertrendRow = screen.getByTestId('catalog-indicator-row-supertrend');
    const addBtn = supertrendRow.querySelector('button.rtx-indicator-add') as HTMLButtonElement;
    fireEvent.click(addBtn);
    await waitFor(() => {
      expect(addOrReplaceIndicator).toHaveBeenCalledWith(expect.objectContaining({
        symbol: 'EURUSD',
        timeframe: 'M15',
      }));
      expect(onClose).toHaveBeenCalled();
      expect(addBtn).not.toBeDisabled();
    });

    // Re-open in fresh mount -> Favorites, Recently Used, and My Scripts are persisted and populated
    unmount();
    render(
      <IndicatorNavigator
        isOpen
        targetContextId="chart-test-1"
        onClose={vi.fn()}
        onAddIndicator={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'My Scripts' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'My Custom Alpha' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getByRole('heading', { name: 'Supertrend' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Recently Used' }));
    expect(screen.getByRole('heading', { name: 'Supertrend' })).toBeInTheDocument();

    unregister();
  });
});
