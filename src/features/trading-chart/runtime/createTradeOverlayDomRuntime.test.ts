import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTradeOverlayDomRuntime } from './createTradeOverlayDomRuntime';
import { ApiError } from '../../../api/client';
import type { ActiveTradeSnapshot, TradeLevelOverride } from './tradeRuntimeContracts';
import { CHART_POSITION_MODIFY_EVENT } from '../../../utils/chartTradeControls';

const modifyPosition = vi.hoisted(() => vi.fn());
const storeState = vi.hoisted(() => ({ positions: [] as Array<{ id: number; symbol: string }> }));
const knownClosed = vi.hoisted(() => new Set<number>());
vi.mock('../../../services/api', () => ({ default: { positions: { modifyPosition } } }));
vi.mock('../../../store/useAppStore', () => ({
  markPositionsClosed: vi.fn(),
  isConfirmedClosedPosition: (ticket: number) => knownClosed.has(ticket),
  isConfirmedClosedBySnapshot: () => false,
  isPositionMarkedClosed: () => false,
  resolveTickFromLookup: (ticks: Record<string, unknown>, _lookup: unknown, symbol: string) => ticks[symbol],
  useAppStore: {
    getState: () => ({
      accountId: '200003', account: { currency: 'USD' }, positions: storeState.positions, setPositions: vi.fn(), ticks: {}, tickLookup: {},
    }),
  },
}));
vi.mock('../../../utils/tradeHistoryLevelCache', () => ({ rememberTradeHistoryPositionLevels: vi.fn() }));

type RuntimeOptions = Parameters<typeof createTradeOverlayDomRuntime>[0];

const trade: ActiveTradeSnapshot = {
  key: 'trade:9302300', symbol: 'BTCUSD', side: 'SELL', volume: 0.01,
  entryPrice: 85939.87, entryTime: 1, entryExecutionTime: 1,
  currentPrice: 85832.16, currentTime: 2,
};

function createRuntime(lightSurface = false) {
  const host = document.createElement('div');
  host.style.position = 'relative';
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:absolute;z-index:10;pointer-events:none';
  host.appendChild(overlay);
  document.body.appendChild(host);

  const options: RuntimeOptions = {
    activeOverlayNodeDataRef: { current: [] }, activeOverlayNodesRef: { current: [] },
    activeTradeSnapshotsRef: { current: new Map([[trade.key, trade]]) },
    brokerAccountSessionScope: 'Orrnn:200003',
    chartThemeRef: { current: { background: lightSurface ? '#fafbfc' : '#000000' } } as RuntimeOptions['chartThemeRef'],
    digits: 2, historyOverlayNodeDataRef: { current: [] }, historyOverlayNodesRef: { current: [] },
    isChartSurfaceLight: () => lightSurface, overlayRef: { current: overlay },
    pendingTradeLevelModifyRequestsRef: { current: new Map() }, persistTradeLevelOverrides: vi.fn(),
    prevTimeframeRef: { current: 'M1' }, seriesRef: { current: null }, timeframe: 'M1',
    tr: (source, values) => typeof source === 'string'
      ? source.replace(/\{\{(\w+)\}\}/g, (match, key: string) => String(values?.[key] ?? match)) as typeof source
      : source,
    tradeControlLiveUpdatersRef: { current: [] },
    tradeLevelLastKnownLevelsRef: { current: new Map() }, tradeLevelModifyRequestSeqRef: { current: 0 },
    tradeLevelOptimisticGraceUntilRef: { current: new Map() }, tradeLevelOverridesRef: { current: new Map() },
    deleteTradeLevelState: (state, owner) => { state.delete(owner.key); },
    formatTradeLevelBadgePrice: price => price.toFixed(2),
    getTradeLevelStateKeys: owner => [owner.key], getTradeTicketLabel: key => key.replace('trade:', ''),
    resolveSymbolTick: () => null,
    setTradeLevelState: (state, owner, levels) => { state.set(owner.key, levels); },
  };
  return { host, overlay, options, runtime: createTradeOverlayDomRuntime(options) };
}

describe('SL/TP chart controls', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    modifyPosition.mockReset().mockResolvedValue(undefined);
    storeState.positions = [{ id: 9302300, symbol: 'BTCUSD' }, { id: 9302301, symbol: 'BTCUSD' }];
  });
  afterEach(() => {
    document.body.replaceChildren();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([false, true])('shares one neutral entry line and axis label across BUY/SELL tickets, light=%s', lightSurface => {
    const { host, options, runtime } = createRuntime(lightSurface);
    options.seriesRef.current = {
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    } as NonNullable<RuntimeOptions['seriesRef']['current']>;
    const owners: ActiveTradeSnapshot[] = [
      { ...trade, side: 'BUY' },
      { ...trade, key: 'trade:9302301', side: 'SELL' },
    ];
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    runtime.createEntryPriceLevels(owners, new Set(owners.map(owner => owner.key)));
    for (const owner of owners) {
      runtime.createEntryControlsForTrade(owner, { sl: 87000, tp: 85118.19 }, { showAxisPriceLine: false });
    }

    const lines = host.querySelectorAll<HTMLElement>('.rtx-trade-level-line--entry');
    const badges = host.querySelectorAll<HTMLElement>('.rtx-trade-axis-price-badge');
    expect(lines).toHaveLength(1);
    expect(badges).toHaveLength(1);
    const neutral = lightSurface ? '#475569' : '#b9bcc6';
    expect(lines[0]).toHaveStyle({ borderTopColor: neutral });
    expect(badges[0]).toHaveStyle({ color: neutral });
    expect(lines[0].dataset.tradeKey).toBeUndefined();
    expect(host.querySelectorAll('.rtx-trade-level-hit-area')).toHaveLength(0);
    const controls = host.querySelectorAll<HTMLElement>('.rtx-trade-controls--entry');
    expect(controls).toHaveLength(2);
    for (const [index, control] of Array.from(controls).entries()) {
      expect(control.dataset.entryPrice).toBe(String(trade.entryPrice));
      expect(control.dataset.tradeKey).toBe(owners[index].key);
      expect(control.querySelector('.rtx-trade-dock-chip--sl')).toBeNull();
      expect(control.querySelector('.rtx-trade-dock-chip--tp')).toBeNull();
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(modifyPosition).not.toHaveBeenCalled();
    expect(options.tradeLevelOverridesRef.current.size).toBe(0);
  });

  it('retains side color for equal-price same-side positions without merging their SL lines', () => {
    const { host, options, runtime } = createRuntime();
    options.seriesRef.current = {
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    } as NonNullable<RuntimeOptions['seriesRef']['current']>;
    const owners = [trade, { ...trade, key: 'trade:9302301' }];
    runtime.createEntryPriceLevels(owners, new Set(owners.map(owner => owner.key)));
    for (const owner of owners) {
      runtime.createPriceLevel('SL', 87000, '#ef4444', { tradeKey: owner.key, role: 'SL', labelVariant: 'none' });
    }
    expect(host.querySelectorAll('.rtx-trade-level-line--entry')).toHaveLength(1);
    expect(host.querySelector('.rtx-trade-level-line--entry')).toHaveStyle({ borderTopColor: '#ef4444' });
    expect(host.querySelectorAll('.rtx-trade-level-line--sl')).toHaveLength(2);
    expect(Array.from(host.querySelectorAll<HTMLElement>('.rtx-trade-level-hit-area')).map(node => [node.dataset.tradeKey, node.dataset.role]))
      .toEqual(owners.map(owner => [owner.key, 'SL']));
  });

  it('keeps different exact prices separate even when both labels and chart coordinates match', () => {
    const { host, options, runtime } = createRuntime();
    options.seriesRef.current = {
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
      priceToCoordinate: () => 100,
    } as unknown as NonNullable<RuntimeOptions['seriesRef']['current']>;
    const owners = [trade, { ...trade, key: 'trade:9302301', entryPrice: trade.entryPrice + 0.001 }];
    runtime.createEntryPriceLevels(owners, new Set(owners.map(owner => owner.key)));
    const badges = host.querySelectorAll<HTMLElement>('.rtx-trade-axis-price-badge');
    expect(badges).toHaveLength(2);
    expect(badges[0].textContent).toBe(badges[1].textContent);
    expect(options.activeOverlayNodeDataRef.current.filter(node => node.kind === 'horizontal-line').map(node => node.price))
      .toEqual(owners.map(owner => owner.entryPrice));
    expect(Array.from(host.querySelectorAll<HTMLElement>('.rtx-trade-level-hit-area')).map(node => node.dataset.tradeKey))
      .toEqual(owners.map(owner => owner.key));
  });

  it('uses custom chart ink for mixed-side groups and leaves a retained singleton non-interactive', () => {
    const { host, options, runtime } = createRuntime();
    options.chartThemeRef.current.axisText = '#8090a0';
    runtime.createEntryPriceLevels([trade, { ...trade, key: 'trade:9302301', side: 'BUY' }], new Set());
    expect(host.querySelector('.rtx-trade-level-line--entry')).toHaveStyle({ borderTopColor: '#8090a0' });
    runtime.createEntryPriceLevels([{ ...trade, entryPrice: 86000 }], new Set());
    expect(host.querySelectorAll('.rtx-trade-level-line--entry')).toHaveLength(2);
    expect(host.querySelectorAll('.rtx-trade-level-hit-area')).toHaveLength(0);
  });

  it('registers entry and SL/TP controls at their actual prices without connector nodes', () => {
    const { host, options, runtime } = createRuntime();
    const levels = { sl: 87000, tp: 85118.19 };
    runtime.createEntryControlsForTrade(trade, levels, { showAxisPriceLine: false });
    runtime.createLevelControlsForTrade(trade, 'SL', levels);
    runtime.createLevelControlsForTrade(trade, 'TP', levels);
    expect(options.activeOverlayNodeDataRef.current.filter(node => node.kind === 'price-badge').map(node => node.price))
      .toEqual([trade.entryPrice, levels.sl, levels.tp]);
    expect(host.querySelector('.rtx-trade-control-leader')).toBeNull();
    expect(Array.from(host.querySelectorAll<HTMLElement>('.rtx-trade-controls--entry, .rtx-trade-controls--level'))
      .map(node => [node.dataset.tradeKey, node.dataset.role]))
      .toEqual([[trade.key, 'ENTRY'], [trade.key, 'SL'], [trade.key, 'TP']]);
    expect(modifyPosition).not.toHaveBeenCalled();
  });

  it.each([
    { sl: 0, tp: 0 },
    { sl: 87000, tp: 0 },
    { sl: 0, tp: 85118.19 },
    { sl: 87000, tp: 85118.19 },
  ])('shows docked SL/TP words on the entry line only when those levels are not set: %j', levels => {
    const { host, runtime } = createRuntime();
    runtime.createEntryControlsForTrade(trade, levels);
    const entry = host.querySelector('.rtx-trade-controls--entry')!;
    let expectedDockedCount = 0;
    for (const role of ['SL', 'TP'] as const) {
      const chip = entry.querySelector<HTMLElement>(`.rtx-trade-dock-chip--${role.toLowerCase()}`);
      if (levels[role === 'SL' ? 'sl' : 'tp'] > 0) {
        expect(chip).toBeNull();
      } else {
        expectedDockedCount += 1;
        expect(chip).not.toBeNull();
        expect(chip!.dataset.tradeKey).toBe(trade.key);
        expect(chip!.dataset.role).toBe(role);
        expect(chip!.style.display).toBe('inline-flex');
        expect(chip!.matches('div.rtx-trade-level-badge')).toBe(true);
        expect(chip!.classList.contains('rtx-trade-control-btn')).toBe(false);
      }
    }
    const brackets = entry.querySelector<HTMLElement>('.rtx-trade-brackets')!;
    expect(brackets.querySelectorAll(':scope > *')).toHaveLength(expectedDockedCount);
    if (expectedDockedCount === 0) {
      expect(brackets.style.display).toBe('none');
    }
  });

  it.each(['SL', 'TP'] as const)('moves the %s word from the entry line to the level line once set', role => {
    const { host, runtime } = createRuntime();
    const levels = role === 'SL' ? { sl: 87000, tp: 0 } : { sl: 0, tp: 85118.19 };
    runtime.createEntryControlsForTrade(trade, levels);
    runtime.createLevelControlsForTrade(trade, role, levels);
    const entry = host.querySelector('.rtx-trade-controls--entry')!;
    expect(entry.querySelector(`.rtx-trade-dock-chip--${role.toLowerCase()}`)).toBeNull();
    const levelBar = host.querySelector<HTMLElement>(`.rtx-trade-controls--${role.toLowerCase()}`)!;
    expect(levelBar).not.toBeNull();
    expect(levelBar.querySelector('.rtx-trade-chip--role')).toHaveTextContent(role);
  });

  it('refuses a level change for a ticket known closed: no request, one refresh, plain message', () => {
    knownClosed.add(9302300);
    storeState.positions = [];
    const { host, options, runtime } = createRuntime();
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    runtime.createLevelControlsForTrade(trade, 'SL', { sl: 87000, tp: 85118.19 });
    host.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--remove')!.click();

    expect(modifyPosition).not.toHaveBeenCalled();
    const feedback = dispatch.mock.calls.map(([event]) => event)
      .filter((event) => event.type === 'rtx:order-feedback')
      .map((event) => (event as CustomEvent<{ message: string; type: string }>).detail);
    expect(feedback).toEqual([{ message: 'Position 9302300 already closed', type: 'error' }]);
    expect(dispatch.mock.calls.filter(([event]) => event.type === 'rtx:force-refresh-positions')).toHaveLength(1);
    expect(options.tradeLevelOverridesRef.current.size).toBe(0);
    knownClosed.clear();
  });

  it('sends a level change for a ticket missing from the store that is not known closed', () => {
    storeState.positions = [];
    const { host, runtime } = createRuntime();
    runtime.createLevelControlsForTrade(trade, 'SL', { sl: 87000, tp: 85118.19 });
    host.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--remove')!.click();

    expect(modifyPosition).toHaveBeenCalledWith(9302300, expect.anything());
  });

  it('answers a refused level modify for a closed position with the plain message instead of a raw refusal', async () => {
    modifyPosition.mockRejectedValueOnce(new ApiError(404, 'Position not found', { error: 'NOT_FOUND', message: 'Position not found' }));
    const { host, runtime } = createRuntime();
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    runtime.createLevelControlsForTrade(trade, 'SL', { sl: 87000, tp: 85118.19 });
    host.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--remove')!.click();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();

    const messages = dispatch.mock.calls.map(([event]) => event)
      .filter((event) => event.type === 'rtx:order-feedback')
      .map((event) => (event as CustomEvent<{ message: string }>).detail.message);
    expect(messages).toEqual(['Position 9302300 is no longer open']);
  });

  it.each(['trade:9302300invalid', 'trade:9302300.5', 'trade:9007199254740992'])('does not turn an invalid ticket into a Modify request: %s', key => {
    const { host, runtime } = createRuntime();
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    runtime.createEntryControlsForTrade({ ...trade, key }, { sl: 87000, tp: 85118.19 });
    expect(host.querySelector('.rtx-trade-controls--entry')).toBeNull();
    runtime.createLevelControlsForTrade({ ...trade, key }, 'SL', { sl: 87000, tp: 85118.19 });
    host.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--remove')!.click();
    expect(dispatch.mock.calls.some(([event]) => event.type === CHART_POSITION_MODIFY_EVENT)).toBe(false);
    expect(modifyPosition).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps role chips and axis badges on the trade palette while dark dock chips use #ff9800 and #089981, light=%s', lightSurface => {
    const { host, options, runtime } = createRuntime(lightSurface);
    options.seriesRef.current = {
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    } as NonNullable<RuntimeOptions['seriesRef']['current']>;
    runtime.createEntryControlsForTrade(trade, { sl: 0, tp: 0 });
    for (const role of ['SL', 'TP'] as const) {
      const color = role === 'SL'
        ? (lightSurface ? '#664300' : '#fbbf24')
        : (lightSurface ? '#05564f' : '#4ade80');
      // 0ec4a611: dark dock chips use #ff9800/#089981; role chips and axis badges keep the trade palette.
      const dockColor = lightSurface ? color : (role === 'TP' ? '#089981' : '#ff9800');
      runtime.createLevelControlsForTrade(trade, role, { sl: 87000, tp: 85118.19 });
      expect(host.querySelector(`.rtx-trade-dock-chip--${role.toLowerCase()}`)).toHaveStyle({ color: dockColor });
      expect(host.querySelector(`.rtx-trade-controls--${role.toLowerCase()} .rtx-trade-chip--role`)).toHaveStyle({ color });
      const axisBadge = host.querySelector<HTMLElement>(`[data-trade-axis-key='${trade.key}:${role.toLowerCase()}']`)!;
      expect(axisBadge).toHaveStyle({ color });
    }
  });

  it.each(['BUY', 'SELL'] as const)('keeps the light %s entry price-axis label readable on the dim chart', side => {
    const { host, options, runtime } = createRuntime(true);
    options.seriesRef.current = {
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    } as NonNullable<RuntimeOptions['seriesRef']['current']>;
    runtime.createEntryControlsForTrade({ ...trade, side }, { sl: 0, tp: 0 });
    const axisBadge = host.querySelector<HTMLElement>(`[data-trade-axis-key='${trade.key}:entry']`)!;
    const expectedColor = side === 'BUY' ? '#153eaa' : '#981b24';
    expect(axisBadge).toHaveStyle({
      backgroundColor: '#fafbfc',
      backgroundImage: 'none',
      borderColor: expectedColor,
      color: expectedColor,
    });
  });

  it.each([
    { side: 'BUY' as const, lineColor: '#2962ff', volumeColor: '#72b0ff', orderType: 'buy_limit' },
    { side: 'SELL' as const, lineColor: '#ef4444', volumeColor: '#ff8589', orderType: 'sell_limit' },
  ])('renders a blue line for pending BUY and a red line for pending SELL (%s)', ({ side, lineColor, volumeColor, orderType }) => {
    const { host, options, runtime } = createRuntime(false);
    options.seriesRef.current = {
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    } as NonNullable<RuntimeOptions['seriesRef']['current']>;
    const pendingOrder = {
      ...trade,
      key: 'order:4501',
      kind: 'pending' as const,
      side,
      orderType,
    };
    runtime.createEntryPriceLevels([pendingOrder], new Set([pendingOrder.key]));
    runtime.createEntryControlsForTrade(pendingOrder, { sl: 0, tp: 0 });
    // 66b3a864: pending lines and axis badges use #2962ff/#ef4444; the volume chip keeps the dark pending palette.
    expect(host.querySelector('.rtx-trade-level-line--entry')).toHaveStyle({ borderTopColor: lineColor });
    expect(host.querySelector<HTMLElement>(`[data-trade-axis-key='${pendingOrder.key}:entry']`)).toHaveStyle({ color: lineColor });
    expect(host.querySelector<HTMLElement>('.rtx-trade-controls--entry .rtx-trade-chip--volume')).toHaveStyle({ color: volumeColor });
  });

  it.each(['BUY', 'SELL'] as const)('renders the dark %s entry price-axis box with a subtle light border and without a colored shadow or gradient background', side => {
    const { host, options, runtime } = createRuntime(false);
    options.seriesRef.current = {
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    } as NonNullable<RuntimeOptions['seriesRef']['current']>;
    runtime.createEntryControlsForTrade({ ...trade, side }, { sl: 0, tp: 0 });
    const axisBadge = host.querySelector<HTMLElement>(`[data-trade-axis-key='${trade.key}:entry']`)!;
    const expectedColor = side === 'BUY' ? '#2962ff' : '#ef4444';
    const expectedBorderColor = side === 'BUY' ? 'rgba(41, 98, 255, 0.48)' : 'rgba(239, 68, 68, 0.48)';
    expect(axisBadge).toHaveStyle({
      backgroundColor: '#000000',
      backgroundImage: 'none',
      borderColor: expectedBorderColor,
      color: expectedColor,
    });
  });

  it.each(['SL', 'TP'] as const)('keeps the %s cross above the line drag target and clears only that level', async role => {
    const { host, overlay, options, runtime } = createRuntime();
    const levels: TradeLevelOverride = { sl: 87000, tp: 85118.19 };
    const price = role === 'SL' ? levels.sl : levels.tp;
    runtime.createPriceLevel(role, price, '#999999', { tradeKey: trade.key, role, labelVariant: 'none' });
    runtime.createLevelControlsForTrade(trade, role, levels);

    const hitArea = host.querySelector<HTMLElement>('.rtx-trade-level-hit-area')!;
    const bar = host.querySelector<HTMLElement>('.rtx-trade-controls--level')!;
    const button = bar.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--remove')!;
    expect(hitArea.style.cursor).toBe('default');
    expect(bar.style.cursor).toBe('default');
    expect(bar.querySelector('.rtx-trade-level-drag-label')).toHaveStyle({ cursor: 'grab' });
    // Compare sibling stacking levels, since a child's z-index cannot escape
    // the lower drawing-overlay stacking context that caused the blocked click.
    expect(bar.parentElement).toBe(hitArea.parentElement);
    expect(bar.parentElement).toBe(host);
    expect(overlay.contains(bar)).toBe(false);
    expect(Number(bar.style.zIndex)).toBeGreaterThan(Number(hitArea.style.zIndex));

    button.click();
    expect(modifyPosition).toHaveBeenCalledExactlyOnceWith(9302300, role === 'SL' ? { price_sl: 0 } : { price_tp: 0 });
    expect(options.tradeLevelOverridesRef.current.get(trade.key)).toEqual(
      role === 'SL' ? { sl: 0, tp: levels.tp } : { sl: levels.sl, tp: 0 },
    );
    await Promise.resolve();
  });

  it.each(['SL', 'TP'] as const)('limits the grab cursor to the %s word in a plain level label', role => {
    const { host, runtime } = createRuntime();
    const label = `${role} #9302300 87000.00`;
    runtime.createPriceLevel(label, 87000, '#999999', {
      tradeKey: trade.key, role, labelVariant: 'lineText',
    });
    const badge = host.querySelector<HTMLElement>('.rtx-trade-level-badge')!;
    expect(badge.textContent).toBe(label);
    expect(badge.style.cursor).toBe('default');
    expect(host.querySelector<HTMLElement>('.rtx-trade-level-hit-area')!.style.cursor).toBe('default');
    const dragLabels = badge.querySelectorAll<HTMLElement>('[style*="cursor: grab"]');
    expect(dragLabels).toHaveLength(1);
    expect(dragLabels[0].textContent).toBe(role);
  });

  it.each(['SL', 'TP'] as const)('restores chart and table levels after the broker rejects removing %s', async role => {
    const { host, options, runtime } = createRuntime();
    const levels = { sl: 87000, tp: 85118.19 };
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    modifyPosition.mockRejectedValueOnce(new Error('Broker rejected the update'));
    runtime.createLevelControlsForTrade(trade, role, levels);
    host.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--remove')!.click();
    await Promise.resolve();
    await Promise.resolve();

    const modifications = dispatch.mock.calls.map(([event]) => event)
      .filter(event => event.type === 'rtx:trade-modified') as CustomEvent[];
    expect(modifications.map(event => event.detail)).toEqual([
      {
        id: 9302300, symbol: trade.symbol,
        sl: role === 'SL' ? 0 : levels.sl, tp: role === 'TP' ? 0 : levels.tp,
        sessionScope: options.brokerAccountSessionScope,
      },
      { id: 9302300, symbol: trade.symbol, ...levels, sessionScope: options.brokerAccountSessionScope },
    ]);
    expect(options.tradeLevelOverridesRef.current.get(trade.key)).toEqual(levels);
    expect(options.tradeLevelLastKnownLevelsRef.current.get(trade.key)).toEqual(levels);
    expect(options.pendingTradeLevelModifyRequestsRef.current.has(trade.key)).toBe(false);
    expect(options.tradeLevelOptimisticGraceUntilRef.current.has(trade.key)).toBe(false);
    const feedback = dispatch.mock.calls.map(([event]) => event)
      .filter(event => event.type === 'rtx:order-feedback') as CustomEvent[];
    // Non-geometry errors route through formatOrderError (never a bare
    // generic): the feedback purpose is unchanged, the text is informative.
    expect(feedback.map(event => event.detail)).toEqual([
      { message: 'Order failed: Broker rejected the update', type: 'error' },
    ]);
  });

  it.each(['SL', 'TP'] as const)('preserves a rejected %s change when the other role is attempted while pending', async firstRole => {
    const { host, options, runtime } = createRuntime();
    const levels = { sl: 87000, tp: 85118.19 };
    const otherRole = firstRole === 'SL' ? 'TP' : 'SL';
    const otherTrade = { ...trade, key: 'trade:9302301' };
    let rejectFirst!: (reason: Error) => void;
    modifyPosition.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectFirst = reject; }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const remove = (owner: ActiveTradeSnapshot, role: 'SL' | 'TP', current: TradeLevelOverride) => {
      runtime.createLevelControlsForTrade(owner, role, current);
      host.querySelector<HTMLButtonElement>(
        `.rtx-trade-controls--${role.toLowerCase()}[data-trade-key="${owner.key}"] .rtx-trade-control-btn--remove`,
      )!.click();
    };

    remove(trade, firstRole, levels);
    // The next render includes the first request's optimistic level removal.
    remove(trade, otherRole, options.tradeLevelOverridesRef.current.get(trade.key)!);
    remove(otherTrade, 'TP', levels);
    await Promise.resolve();
    rejectFirst(new Error('The first protection change was rejected'));
    await Promise.resolve();
    await Promise.resolve();

    expect(options.tradeLevelOverridesRef.current.get(trade.key)).toEqual(levels);
    expect(options.tradeLevelLastKnownLevelsRef.current.get(trade.key)).toEqual(levels);
    expect(modifyPosition.mock.calls).toEqual([
      [9302300, firstRole === 'SL' ? { price_sl: 0 } : { price_tp: 0 }],
      [9302301, { price_tp: 0 }],
    ]);
    expect(options.tradeLevelOverridesRef.current.get(otherTrade.key)).toEqual({ sl: levels.sl, tp: 0 });
    expect(options.pendingTradeLevelModifyRequestsRef.current.size).toBe(0);
    expect(dispatch.mock.calls.some(([event]) => event instanceof CustomEvent
      && event.type === 'rtx:order-feedback'
      && event.detail.message === 'Modify Position: Processing...')).toBe(true);
  });

  it.each(['SL', 'TP'] as const)('does not roll back a newer request or show a stale %s failure', async role => {
    const { host, options, runtime } = createRuntime();
    let rejectRequest!: (reason: Error) => void;
    modifyPosition.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectRequest = reject; }));
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    runtime.createLevelControlsForTrade(trade, role, { sl: 87000, tp: 85118.19 });
    host.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--remove')!.click();
    const newerLevels = { sl: 88000, tp: 85000 };
    options.pendingTradeLevelModifyRequestsRef.current.set(trade.key, 2);
    options.tradeLevelOverridesRef.current.set(trade.key, newerLevels);
    options.tradeLevelLastKnownLevelsRef.current.set(trade.key, newerLevels);
    dispatch.mockClear();
    rejectRequest(new Error('The old request was rejected'));
    await Promise.resolve();
    await Promise.resolve();

    expect(options.tradeLevelOverridesRef.current.get(trade.key)).toEqual(newerLevels);
    expect(options.tradeLevelLastKnownLevelsRef.current.get(trade.key)).toEqual(newerLevels);
    expect(options.pendingTradeLevelModifyRequestsRef.current.get(trade.key)).toBe(2);
    expect(dispatch).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });

  it('renders closed trade entry-to-close history connectors as an ultra-thin dashed line', () => {
    const { overlay, options, runtime } = createRuntime();
    runtime.createTradeHistoryLine(
      78650.25,
      1_730_263_080,
      78355.10,
      1_730_265_120,
      '#2962ff',
      0.7,
      { start: 'BUY', end: 'SELL' },
    );

    const historyLine = overlay.querySelector<HTMLElement>('.rtx-trade-history-line');
    expect(historyLine).not.toBeNull();
    expect(historyLine!.style.height).toBe('0.75px');
    // 0e044a40: jsdom 31 serializes the dash gradient with explicit color stops.
    expect(historyLine!.style.backgroundImage).toBe(
      'repeating-linear-gradient(to right, rgb(41, 98, 255) 0px, rgb(41, 98, 255) 3px, transparent 3px, transparent 5px)',
    );
    expect(historyLine!.style.backgroundRepeat).toBe('repeat-x');
    expect(historyLine!.style.backgroundColor).toBe('');
    expect(historyLine!.style.opacity).toBe('0.7');
    expect(options.historyOverlayNodeDataRef.current).toEqual([
      {
        kind: 'segment',
        price: 78650.25,
        time: 1_730_263_080,
        endPrice: 78355.10,
        endTime: 1_730_265_120,
        startMarkerSide: 'BUY',
        endMarkerSide: 'SELL',
        layoutCache: { placed: false, live: false, styles: {} },
      },
    ]);
  });

  it.each([
    { side: 'BUY' as const, fill: '#2962ff', pathD: 'M6 1L10.5 6H7.75V10.5H4.25V6H1.5Z', pixelOffsetY: -1 },
    { side: 'SELL' as const, fill: '#f23645', pathD: 'M6 11L1.5 6H4.25V1.5H7.75V6H10.5Z', pixelOffsetY: 1 },
  ])('renders a compact 12x12 MT5-style filled execution arrow with a white outline for $side fills', ({ side, fill, pathD, pixelOffsetY }) => {
    const { overlay, options, runtime } = createRuntime();
    runtime.createTradeMarker(side, 78389.08, 1_730_263_080, '78389.08', 'active');

    const marker = overlay.querySelector<HTMLElement>('.rtx-trade-marker--active');
    expect(marker).not.toBeNull();
    expect(marker!.style.width).toBe('12px');
    expect(marker!.style.height).toBe('12px');
    const path = marker!.querySelector('svg path');
    expect(path).not.toBeNull();
    expect(path!.getAttribute('d')).toBe(pathD);
    expect(path!.getAttribute('fill')).toBe(fill);
    expect(path!.getAttribute('stroke')).toBe('#ffffff');
    expect(options.activeOverlayNodeDataRef.current).toEqual([
      expect.objectContaining({
        kind: 'marker',
        price: 78389.08,
        time: 1_730_263_080,
        markerSide: side,
        markerAnchor: 'candle',
        pixelOffsetY,
      }),
    ]);
  });

  it('shows a styled English tooltip card when hovering the entry trade line without mojibake or native title attributes', () => {
    const { host, runtime } = createRuntime();
    runtime.createEntryPriceLevels([trade], new Set([trade.key]));
    runtime.createEntryControlsForTrade(trade, { sl: 0, tp: 0 }, { showAxisPriceLine: false });

    expect(runtime.getLocalizedTradeTitle(trade)).toBe(
      'SELL · 0.01 lots · Ticket: 9302300 · Open price: 85939.87 · Add stop loss and take profit',
    );
    expect(runtime.getLocalizedTradeTitle(trade, 'SL')).toBe(
      'SELL · 0.01 lots · Ticket: 9302300 · Stop Loss: — · Modify Position',
    );

    const hitArea = host.querySelector<HTMLElement>('.rtx-trade-level-hit-area[data-role="ENTRY"]')!;
    const entryBar = host.querySelector<HTMLElement>('.rtx-trade-controls--entry')!;
    const tooltip = entryBar.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(hitArea.hasAttribute('title')).toBe(false);
    expect(entryBar.hasAttribute('title')).toBe(false);
    expect(tooltip.style.display).toBe('none');

    hitArea.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tooltip.style.display).toBe('block');
    // 0ec4a611: entry hover is compact, so the summary is hidden and the hint shows the volume line.
    expect((tooltip.children[0] as HTMLElement).style.display).toBe('none');
    expect(tooltip.children[1].textContent).toBe('SELL 0.01 lots #9302300');

    hitArea.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tooltip.style.display).toBe('none');

    const tpChip = entryBar.querySelector<HTMLElement>('.rtx-trade-dock-chip--tp')!;
    const slChip = entryBar.querySelector<HTMLElement>('.rtx-trade-dock-chip--sl')!;

    tpChip.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(tooltip.style.display).toBe('block');
    expect((tooltip.children[0] as HTMLElement).style.display).toBe('none');
    // 0ec4a611: dock-chip hover uses the compact hint "Drag to add profit" / "Drag to add stop loss".
    expect(tooltip.children[1].textContent).toBe('Drag to add profit');

    tpChip.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: entryBar }));
    expect(tooltip.style.display).toBe('none');

    slChip.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(tooltip.style.display).toBe('block');
    expect((tooltip.children[0] as HTMLElement).style.display).toBe('none');
    expect(tooltip.children[1].textContent).toBe('Drag to add stop loss');

    slChip.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: entryBar }));
    expect(tooltip.style.display).toBe('none');
  });
});
