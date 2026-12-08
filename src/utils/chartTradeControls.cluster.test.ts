// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createClusterEntryTradeControlBar,
  createClusterLevelControlBar,
  type ClusterEntryTradeItemSummary,
} from './chartTradeControls';

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const makeTradeSummary = (index: number, overrides: Partial<ClusterEntryTradeItemSummary> = {}): ClusterEntryTradeItemSummary => ({
  tradeKey: `trade:${1000 + index}`,
  ticket: 1000 + index,
  symbol: 'BTCUSD',
  side: 'BUY',
  kind: 'position',
  volume: 0.01,
  entryPrice: 45194.95 - index * 0.1,
  entryPriceLabel: (45194.95 - index * 0.1).toFixed(2),
  getLiveProfit: () => -0.74,
  ...overrides,
});

describe('cluster trade control bars', () => {
  it('renders a homogeneous BUY cluster with Share, Double, Reverse, Close, anchor lot, (xN) count, and live P/L updates', () => {
    const trades = Array.from({ length: 10 }, (_, i) => makeTradeSummary(i));
    const onHoverChange = vi.fn();
    const onShare = vi.fn();
    const onAction = vi.fn();
    const { root, setLiveProfit } = createClusterEntryTradeControlBar({
      clusterKey: 'cluster:trade:1000',
      anchorTradeKey: 'trade:1000',
      anchorTicket: 1000,
      symbol: 'BTCUSD',
      trades,
      minPriceLabel: '45194.05',
      maxPriceLabel: '45194.95',
      isLightSurface: false,
      leftInset: 16,
      currencyLabel: 'USD',
      onHoverChange,
      onShare,
      onAction,
    });
    document.body.appendChild(root);

    expect(root.classList.contains('rtx-trade-controls--cluster')).toBe(true);
    expect(root.dataset.clusterCount).toBe('10');
    expect(root.dataset.align).toBe('left');
    expect(root.querySelector('.rtx-trade-side-label')?.textContent).toBe('BUY');
    expect(root.querySelector('.rtx-trade-chip--volume')?.textContent).toContain('0.01');
    expect(root.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x10)');

    // All existing webterminal action buttons remain present and functional.
    const shareBtn = root.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--share');
    const doubleBtn = root.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--double');
    const reverseBtn = root.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--reverse');
    const closeBtn = root.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--close');
    expect(shareBtn).not.toBeNull();
    expect(doubleBtn).not.toBeNull();
    expect(reverseBtn).not.toBeNull();
    expect(closeBtn).not.toBeNull();
    expect(root.querySelector('.rtx-trade-brackets')).not.toBeNull();

    shareBtn!.click();
    expect(onShare).toHaveBeenCalledTimes(1);
    doubleBtn!.click();
    expect(onAction).toHaveBeenCalledWith('double');
    reverseBtn!.click();
    expect(onAction).toHaveBeenCalledWith('reverse');
    closeBtn!.click();
    expect(onAction).toHaveBeenCalledWith('close');

    setLiveProfit(-7.42);
    expect(root.querySelector('.rtx-trade-chip--money .rtx-trade-chip-value')?.textContent).toBe('-7.42');

    setLiveProfit(12.5);
    expect(root.querySelector('.rtx-trade-chip--money .rtx-trade-chip-value')?.textContent).toBe('+12.50');

    // Hovering root highlights the line without popping up a large 2-row card;
    // hovering volume/money/buttons shows the same compact single-line tooltip as single live trade bars.
    root.dispatchEvent(new MouseEvent('mouseenter'));
    expect(onHoverChange).toHaveBeenCalledWith(true);
    expect(root.querySelector<HTMLElement>('[role="tooltip"]')?.style.display).toBe('none');

    const volChip = root.querySelector<HTMLElement>('.rtx-trade-chip--volume')!;
    volChip.dispatchEvent(new MouseEvent('mouseenter'));
    const tooltip = root.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tooltip.style.display).toBe('block');
    expect(tooltip.textContent).toContain('BUY');
    expect(tooltip.textContent).toContain('(x10)');
    expect(tooltip.textContent).not.toContain('Zoom price scale to separate');

    const moneyChip = root.querySelector<HTMLElement>('.rtx-trade-chip--money')!;
    moneyChip.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tooltip.textContent).toContain('Profit / Loss: +12.50 USD');

    root.dispatchEvent(new MouseEvent('mouseleave'));
    expect(onHoverChange).toHaveBeenCalledWith(false);
    expect(tooltip.style.display).toBe('none');
  });

  it('renders mixed BUY/SELL clusters cleanly without hiding either side', () => {
    const trades = [
      makeTradeSummary(0, { side: 'BUY', volume: 0.05 }),
      makeTradeSummary(1, { side: 'SELL', volume: 0.03 }),
    ];
    const { root } = createClusterEntryTradeControlBar({
      clusterKey: 'cluster:mixed',
      anchorTradeKey: 'trade:1000',
      anchorTicket: 1000,
      symbol: 'BTCUSD',
      trades,
      minPriceLabel: '45194.00',
      maxPriceLabel: '45194.95',
      isLightSurface: true,
      leftInset: 16,
    });
    document.body.appendChild(root);

    const volumeText = root.querySelector('.rtx-trade-chip--volume')?.textContent ?? '';
    expect(volumeText).toContain('BUY');
    expect(volumeText).toContain('0.05');
    expect(volumeText).toContain('SELL');
    expect(volumeText).toContain('0.03');
    expect(root.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x2)');
  });

  it('omits P/L chip and hides double/reverse for pure pending-order clusters while keeping close', () => {
    const trades = [
      makeTradeSummary(0, { kind: 'pending', orderTypeLabel: 'BUY LIMIT', volume: 0.1 }),
      makeTradeSummary(1, { kind: 'pending', orderTypeLabel: 'BUY LIMIT', volume: 0.2 }),
    ];
    const { root } = createClusterEntryTradeControlBar({
      clusterKey: 'cluster:pending',
      anchorTradeKey: 'order:1000',
      anchorTicket: 1000,
      symbol: 'BTCUSD',
      trades,
      minPriceLabel: '44000.00',
      maxPriceLabel: '44001.00',
      isLightSurface: false,
      leftInset: 16,
    });
    document.body.appendChild(root);

    expect(root.querySelector('.rtx-trade-side-label')?.textContent).toBe('BUY LIMIT');
    expect(root.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x2)');
    expect(root.querySelector('.rtx-trade-chip--money')).toBeNull();
    expect(root.querySelector<HTMLElement>('.rtx-trade-control-btn--double')?.style.display).toBe('none');
    expect(root.querySelector<HTMLElement>('.rtx-trade-control-btn--reverse')?.style.display).toBe('none');
    expect(root.querySelector('.rtx-trade-control-btn--close')).not.toBeNull();
  });

  it('opens an inspect popover on primary summary click, caps rows at 50, routes row close actions, and closes on Escape', () => {
    const onCloseFirst = vi.fn();
    const trades = Array.from({ length: 65 }, (_, i) => makeTradeSummary(i, {
      onClose: i === 0 ? onCloseFirst : undefined,
    }));
    const { root } = createClusterEntryTradeControlBar({
      clusterKey: 'cluster:huge',
      anchorTradeKey: 'trade:1000',
      anchorTicket: 1000,
      symbol: 'BTCUSD',
      trades,
      minPriceLabel: '3600.00',
      maxPriceLabel: '3600.00',
      isLightSurface: false,
      leftInset: 16,
    });
    document.body.appendChild(root);

    const primary = root.querySelector<HTMLElement>('.rtx-trade-primary')!;
    expect(root.querySelector('.rtx-trade-cluster-popover')).toBeNull();
    primary.click();
    const popover = root.querySelector('.rtx-trade-cluster-popover');
    expect(popover).not.toBeNull();
    expect(popover!.querySelectorAll('.rtx-trade-cluster-popover-row')).toHaveLength(50);
    expect(popover!.textContent).toContain('+15');

    // Clicking the first row's close button invokes onClose and dismisses popover.
    popover!.querySelector<HTMLButtonElement>('.rtx-trade-cluster-popover-row .rtx-trade-control-btn--close')!.click();
    expect(onCloseFirst).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.rtx-trade-cluster-popover')).toBeNull();

    // Re-open and dismiss with Escape.
    primary.click();
    expect(root.querySelector('.rtx-trade-cluster-popover')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(root.querySelector('.rtx-trade-cluster-popover')).toBeNull();
  });

  it('renders right-aligned SL and TP cluster control bars with drag handle, (xN) count, summed money, and remove button', () => {
    const onHoverChange = vi.fn();
    const onRemove = vi.fn();
    const slBar = createClusterLevelControlBar({
      clusterKey: 'sl:cluster:1',
      anchorTradeKey: 'trade:1000',
      clusterTradeKeys: ['trade:1000', 'trade:1001'],
      role: 'SL',
      count: 10,
      totalMoney: -125.5,
      minPriceLabel: '3550.00',
      maxPriceLabel: '3550.20',
      isLightSurface: false,
      leftInset: 16,
      currencyLabel: 'USD',
      onRemove,
      onHoverChange,
    });
    document.body.appendChild(slBar);

    expect(slBar.classList.contains('rtx-trade-controls--cluster')).toBe(true);
    expect(slBar.classList.contains('rtx-trade-controls--sl')).toBe(true);
    expect(slBar.dataset.align).toBe('right');
    expect(slBar.dataset.tradeKey).toBe('trade:1000');
    expect(slBar.dataset.clusterTradeKeys).toBe('trade:1000,trade:1001');
    expect(slBar.querySelector('.rtx-trade-level-drag-label')?.textContent).toBe('SL');
    expect(slBar.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x10)');
    expect(slBar.querySelector('.rtx-trade-chip--money')?.textContent).toContain('-125.50');

    const removeBtn = slBar.querySelector<HTMLButtonElement>('.rtx-trade-control-btn--remove');
    expect(removeBtn).not.toBeNull();
    removeBtn!.click();
    expect(onRemove).toHaveBeenCalledTimes(1);

    slBar.dispatchEvent(new MouseEvent('mouseenter'));
    expect(onHoverChange).toHaveBeenCalledWith(true);
    slBar.dispatchEvent(new MouseEvent('mouseleave'));
    expect(onHoverChange).toHaveBeenCalledWith(false);
  });

  it('shows anchor volume (not summed total) for single-side identical-lot clusters', () => {
    const trades = [
      makeTradeSummary(0, { side: 'BUY', volume: 1.0 }),
      makeTradeSummary(1, { side: 'BUY', volume: 1.0 }),
    ];
    const { root } = createClusterEntryTradeControlBar({
      clusterKey: 'cluster:buy-2x',
      anchorTradeKey: 'trade:1000',
      anchorTicket: 1000,
      symbol: 'BTCUSD',
      trades,
      minPriceLabel: '45000.00',
      maxPriceLabel: '45000.50',
      isLightSurface: false,
      leftInset: 16,
    });
    document.body.appendChild(root);

    expect(root.querySelector('.rtx-trade-side-label')?.textContent).toBe('BUY');
    expect(root.querySelector('.rtx-trade-chip--volume')?.textContent).toContain('1');
    expect(root.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x2)');
  });

  it('shows anchor volume for SELL side clusters', () => {
    const trades = [
      makeTradeSummary(0, { side: 'SELL', volume: 0.05 }),
      makeTradeSummary(1, { side: 'SELL', volume: 0.05 }),
      makeTradeSummary(2, { side: 'SELL', volume: 0.05 }),
    ];
    const { root } = createClusterEntryTradeControlBar({
      clusterKey: 'cluster:sell-3x',
      anchorTradeKey: 'trade:1000',
      anchorTicket: 1000,
      symbol: 'BTCUSD',
      trades,
      minPriceLabel: '45000.00',
      maxPriceLabel: '45000.50',
      isLightSurface: false,
      leftInset: 16,
    });
    document.body.appendChild(root);

    expect(root.querySelector('.rtx-trade-side-label')?.textContent).toBe('SELL');
    expect(root.querySelector('.rtx-trade-chip--volume')?.textContent).toContain('0.05');
    expect(root.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x3)');
  });

  it('updateCluster reflects volume and count changes for single-side clusters', () => {
    const trades = [
      makeTradeSummary(0, { side: 'BUY', volume: 1.0 }),
    ];
    const { root, updateCluster } = createClusterEntryTradeControlBar({
      clusterKey: 'cluster:update-test',
      anchorTradeKey: 'trade:1000',
      anchorTicket: 1000,
      symbol: 'BTCUSD',
      trades,
      minPriceLabel: '45000.00',
      maxPriceLabel: '45000.50',
      isLightSurface: false,
      leftInset: 16,
    });
    document.body.appendChild(root);

    expect(root.querySelector('.rtx-trade-chip--volume')?.textContent).toContain('1');
    expect(root.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x1)');

    const updatedTrades = [
      makeTradeSummary(0, { side: 'BUY', volume: 1.0 }),
      makeTradeSummary(1, { side: 'BUY', volume: 1.0 }),
      makeTradeSummary(2, { side: 'BUY', volume: 1.0 }),
    ];
    updateCluster({
      anchorTradeKey: 'trade:1000',
      anchorTicket: 1000,
      trades: updatedTrades,
      minPriceLabel: '45000.00',
      maxPriceLabel: '45000.50',
      summaryStats: {
        count: 3,
        buyVolume: 3.0,
        sellVolume: 0,
        buyCount: 3,
        sellCount: 0,
        hasPositions: true,
        hasPending: false,
        singleOrderTypeLabel: undefined,
        anchorSide: 'BUY',
        anchorVolume: 1.0,
      },
    });

    expect(root.querySelector('.rtx-trade-chip--volume')?.textContent).toContain('1');
    expect(root.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x3)');
  });

  it('mixed BUY/SELL clusters keep per-side sum display and correct count', () => {
    const trades = [
      makeTradeSummary(0, { side: 'BUY', volume: 0.5 }),
      makeTradeSummary(1, { side: 'SELL', volume: 0.3 }),
      makeTradeSummary(2, { side: 'BUY', volume: 0.5 }),
    ];
    const { root } = createClusterEntryTradeControlBar({
      clusterKey: 'cluster:mixed-3x',
      anchorTradeKey: 'trade:1000',
      anchorTicket: 1000,
      symbol: 'BTCUSD',
      trades,
      minPriceLabel: '45000.00',
      maxPriceLabel: '45000.50',
      isLightSurface: false,
      leftInset: 16,
    });
    document.body.appendChild(root);

    const volumeText = root.querySelector('.rtx-trade-chip--volume')?.textContent ?? '';
    expect(volumeText).toContain('BUY');
    expect(volumeText).toContain('1');
    expect(volumeText).toContain('SELL');
    expect(volumeText).toContain('0.3');
    expect(root.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x3)');
  });
});
