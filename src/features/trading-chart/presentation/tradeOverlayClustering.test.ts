import { describe, expect, it } from 'vitest';
import {
  clusterClosedTradeSegmentsByScreen2D,
  clusterTradeItemsByScreenY,
  clusterTradePointsByScreen2D,
  formatTradeLotGroupKey,
  HISTORY_OVERLAY_CLUSTER_MERGE_GAP_PX,
  HISTORY_OVERLAY_CLUSTER_SPLIT_GAP_PX,
  separateCollidingTradeControlPlacements,
  TRADE_OVERLAY_CLUSTER_MERGE_GAP_PX,
  TRADE_OVERLAY_CLUSTER_SPLIT_GAP_PX,
  type ClosedTradeSegmentInputItem,
  type TradeClusterInputItem,
  type TradePoint2DInputItem,
} from './tradeOverlayClustering';

const buildItems = (
  prices: readonly number[],
  project: (price: number) => number | null,
): TradeClusterInputItem<{ id: string; price: number }>[] => prices.map((price, index) => {
  const key = `trade:${100 + index}`;
  return { key, price, y: project(price), item: { id: key, price } };
});

describe('clusterTradeItemsByScreenY', () => {
  // Matches the 10-trade BTCUSD mobile reference progression across zoom levels.
  const mobileVideoPrices = [
    45194.95, 45194.95,
    45194.12,
    45192.98, 45192.58,
    45192.33, 45192.33, 45192.33,
    45191.66, 45191.66,
  ];

  it('reproduces progressive mobile-style splitting as price-scale zoom increases and re-merges on zoom out', () => {
    const atScale = (pxPerPrice: number, prev?: ReadonlyMap<string, string>) => clusterTradeItemsByScreenY(
      buildItems(mobileVideoPrices, price => (45200 - price) * pxPerPrice),
      { previousClusterByKey: prev },
    );

    // 1. Zoomed out (span 3.29 * 4px = 13.16px < 24px): all 10 collapse into one cluster at 45194.95.
    const stage1 = atScale(4);
    expect(stage1.clusters).toHaveLength(1);
    expect(stage1.clusters[0].anchorPrice).toBe(45194.95);
    expect(stage1.clusters[0].minPrice).toBe(45191.66);
    expect(stage1.clusters[0].maxPrice).toBe(45194.95);
    expect(stage1.clusters[0].items).toHaveLength(10);

    // 2. First zoom-in split (10px/unit): breaks into 2 clusters (x5 at 45194.95, x5 at 45192.33).
    const stage2 = atScale(10, stage1.clusterByKey);
    expect(stage2.clusters.map(c => [c.anchorPrice, c.items.length])).toEqual([
      [45194.95, 5],
      [45192.33, 5],
    ]);

    // 3. Further zoom-in (12px/unit): x4 at 45194.95, x6 at 45192.58.
    const stage3 = atScale(12, stage2.clusterByKey);
    expect(stage3.clusters.map(c => [c.anchorPrice, c.items.length])).toEqual([
      [45194.95, 4],
      [45192.58, 6],
    ]);

    // 4. Medium zoom-in (19px/unit): 3 clusters -> x3 at 45194.95, x5 at 45192.98, x2 at 45191.66.
    const stage4 = atScale(19, stage3.clusterByKey);
    expect(stage4.clusters.map(c => [c.anchorPrice, c.items.length])).toEqual([
      [45194.95, 3],
      [45192.98, 5],
      [45191.66, 2],
    ]);

    // 5. Deep zoom-in (38px/unit): 5 clusters -> x2, x1 (singleton!), x2, x3, x2.
    const stage5 = atScale(38, stage4.clusterByKey);
    expect(stage5.clusters.map(c => [c.anchorPrice, c.items.length])).toEqual([
      [45194.95, 2],
      [45194.12, 1],
      [45192.98, 2],
      [45192.33, 3],
      [45191.66, 2],
    ]);
    expect(stage5.clusters[1].clusterKey).toMatch(/^single:/);

    // 6. Very deep zoom-in (100px/unit): 45192.98, 45192.58, and 45192.33 (0.25 gap = 25px) all break apart!
    const stage6 = atScale(100, stage5.clusterByKey);
    expect(stage6.clusters.map(c => [c.anchorPrice, c.items.length])).toEqual([
      [45194.95, 2],
      [45194.12, 1],
      [45192.98, 1],
      [45192.58, 1],
      [45192.33, 3],
      [45191.66, 2],
    ]);

    // 7. Zoom back out (4px/unit): cleanly re-merges all 10 back into 1 cluster.
    const stage7 = atScale(4, stage6.clusterByKey);
    expect(stage7.clusters).toHaveLength(1);
    expect(stage7.clusters[0].items).toHaveLength(10);
    expect(stage7.clusters[0].anchorPrice).toBe(45194.95);
  });

  it('collapses 100 trades at exact same price 3600 into one cluster at every zoom level', () => {
    const prices = Array.from({ length: 100 }, () => 3600);
    const zoomedOut = clusterTradeItemsByScreenY(buildItems(prices, () => 250));
    const zoomedIn = clusterTradeItemsByScreenY(buildItems(prices, () => 250), {
      previousClusterByKey: zoomedOut.clusterByKey,
    });
    expect(zoomedOut.clusters).toHaveLength(1);
    expect(zoomedOut.clusters[0].items).toHaveLength(100);
    expect(zoomedOut.clusters[0].anchorPrice).toBe(3600);
    expect(zoomedIn.clusters).toHaveLength(1);
    expect(zoomedIn.partitionSignature).toBe(zoomedOut.partitionSignature);
  });

  it('prevents boundary flicker with hysteresis between mergeGapPx and splitGapPx', () => {
    const pair = [100, 99];
    // Start merged at 18px apart (< 24px).
    const merged = clusterTradeItemsByScreenY(buildItems(pair, p => (p === 100 ? 100 : 118)));
    expect(merged.clusters).toHaveLength(1);

    // Wiggle to 23px (< 24px splitGapPx): stays merged.
    const stillMerged = clusterTradeItemsByScreenY(
      buildItems(pair, p => (p === 100 ? 100 : 123)),
      { previousClusterByKey: merged.clusterByKey },
    );
    expect(stillMerged.clusters).toHaveLength(1);

    // Cross splitGapPx (24px): splits into 2 singletons.
    const split = clusterTradeItemsByScreenY(
      buildItems(pair, p => (p === 100 ? 100 : 100 + TRADE_OVERLAY_CLUSTER_SPLIT_GAP_PX)),
      { previousClusterByKey: stillMerged.clusterByKey },
    );
    expect(split.clusters).toHaveLength(2);

    // Wiggle back to 21px (inside [20px, 24px) deadband): stays split without flickering!
    const stillSplit = clusterTradeItemsByScreenY(
      buildItems(pair, p => (p === 100 ? 100 : 100 + TRADE_OVERLAY_CLUSTER_MERGE_GAP_PX + 1)),
      { previousClusterByKey: split.clusterByKey },
    );
    expect(stillSplit.clusters).toHaveLength(2);

    // Compress below mergeGapPx (19px < 20px): re-merges cleanly.
    const reMerged = clusterTradeItemsByScreenY(
      buildItems(pair, p => (p === 100 ? 100 : 100 + TRADE_OVERLAY_CLUSTER_MERGE_GAP_PX - 1)),
      { previousClusterByKey: stillSplit.clusterByKey },
    );
    expect(reMerged.clusters).toHaveLength(1);
  });

  it('guarantees adjacent clusters are never closer vertically than the spacing threshold', () => {
    const prices = Array.from({ length: 120 }, (_, i) => 3600 + i * 0.03);
    for (const pxPerPrice of [2, 8, 25, 100, 500]) {
      const result = clusterTradeItemsByScreenY(
        buildItems(prices, price => (3610 - price) * pxPerPrice),
      );
      const totalItems = result.clusters.reduce((sum, c) => sum + c.items.length, 0);
      expect(totalItems).toBe(120);
      for (let i = 1; i < result.clusters.length; i++) {
        const gap = Math.abs(result.clusters[i].anchorY! - result.clusters[i - 1].anchorY!);
        expect(gap).toBeGreaterThanOrEqual(TRADE_OVERLAY_CLUSTER_SPLIT_GAP_PX);
      }
    }
  });

  it('handles inverted price scales where higher prices have larger screen Y', () => {
    const prices = [100, 105, 110];
    const result = clusterTradeItemsByScreenY(
      buildItems(prices, price => (price - 95) * 10), // 100->50, 105->100, 110->150
    );
    expect(result.clusters.map(c => c.anchorPrice)).toEqual([100, 105, 110]);
  });

  it('falls back to exact-price grouping when screen coordinates are unavailable', () => {
    const result = clusterTradeItemsByScreenY(
      buildItems([3600, 3600, 3600.01], () => null),
    );
    expect(result.clusters.map(c => [c.anchorPrice, c.items.length])).toEqual([
      [3600.01, 1],
      [3600, 2],
    ]);
  });

  it('never merges BUY and SELL trades into the same cluster even at identical screen coordinates', () => {
    const items: TradeClusterInputItem<{ side: 'BUY' | 'SELL' }>[] = [
      ...Array.from({ length: 10 }, (_, i) => ({
        key: `trade:buy-${i}`,
        groupKey: 'position:BUY',
        price: 44404.3,
        y: 300,
        item: { side: 'BUY' as const },
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        key: `trade:sell-${i}`,
        groupKey: 'position:SELL',
        price: 44405.21,
        y: 300,
        item: { side: 'SELL' as const },
      })),
    ];
    const result = clusterTradeItemsByScreenY(items);
    expect(result.clusters).toHaveLength(2);
    expect(result.clusters.map(c => [c.groupKey, c.items.length])).toEqual([
      ['position:SELL', 10],
      ['position:BUY', 10],
    ]);
    expect(result.clusters.every(c => new Set(c.items.map(item => item.side)).size === 1)).toBe(true);
  });

  it('never merges same-side trades with different lot sizes while still grouping identical and float-equivalent lots', () => {
    const items: TradeClusterInputItem<{ side: 'BUY'; volume: number }>[] = [
      {
        key: 'trade:40769145',
        groupKey: `position:BUY:${formatTradeLotGroupKey(0.01)}`,
        price: 47224.52,
        y: 220,
        item: { side: 'BUY', volume: 0.01 },
      },
      {
        key: 'trade:40769147',
        groupKey: `position:BUY:${formatTradeLotGroupKey(0.010000000000000002)}`,
        price: 47222.0,
        y: 221,
        item: { side: 'BUY', volume: 0.010000000000000002 },
      },
      {
        key: 'trade:40769153',
        groupKey: `position:BUY:${formatTradeLotGroupKey(30)}`,
        price: 47200.39,
        y: 224,
        item: { side: 'BUY', volume: 30 },
      },
    ];
    const result = clusterTradeItemsByScreenY(items);
    expect(result.clusters).toHaveLength(2);
    expect(result.clusters.map(c => [c.groupKey, c.items.length])).toEqual([
      ['position:BUY:0.01', 2],
      ['position:BUY:30', 1],
    ]);
  });
});

describe('formatTradeLotGroupKey', () => {
  it('normalizes canonical lot sizes, preserves micro lots and integer zeros, and handles invalid values', () => {
    expect(formatTradeLotGroupKey(0.01)).toBe('0.01');
    expect(formatTradeLotGroupKey(0.010)).toBe('0.01');
    expect(formatTradeLotGroupKey(0.010000000000000002)).toBe('0.01');
    expect(formatTradeLotGroupKey(30)).toBe('30');
    expect(formatTradeLotGroupKey(30.00)).toBe('30');
    expect(formatTradeLotGroupKey(100)).toBe('100');
    expect(formatTradeLotGroupKey(0.001)).toBe('0.001');
    expect(formatTradeLotGroupKey(0.002)).toBe('0.002');
    expect(formatTradeLotGroupKey(0.1 + 0.2)).toBe('0.3');
    expect(formatTradeLotGroupKey(1e-5)).toBe('0.00001');
    expect(formatTradeLotGroupKey(0)).toBe('0');
    expect(formatTradeLotGroupKey(-5)).toBe('0');
    expect(formatTradeLotGroupKey(Number.NaN)).toBe('0');
    expect(formatTradeLotGroupKey(null)).toBe('0');
    expect(formatTradeLotGroupKey(undefined)).toBe('0');
  });
});

describe('separateCollidingTradeControlPlacements', () => {
  it('separates colliding opposite-side bars flush above and below their lines and converges smoothly to 0 offset on zoom', () => {
    const makePair = (ySell: number, yBuy: number) => separateCollidingTradeControlPlacements([
      { key: 'sell:ENTRY', anchorY: ySell, left: 16, top: ySell - 11, width: 220, height: 22, offsetY: 0 },
      { key: 'buy:ENTRY', anchorY: yBuy, left: 16, top: yBuy - 11, width: 220, height: 22, offsetY: 0 },
    ], 500, 2);

    // Same pixel (0px gap): upper bar shifts -12px, lower shifts +12px -> zero overlap with 2px breathing room.
    const samePixel = makePair(300, 300);
    const orderedSamePixel = [...samePixel].sort((a, b) => a.top - b.top);
    expect(orderedSamePixel[1].top - (orderedSamePixel[0].top + orderedSamePixel[0].height)).toBeCloseTo(2, 5);
    expect(orderedSamePixel[0].offsetY).toBeCloseTo(-12, 5);
    expect(orderedSamePixel[1].offsetY).toBeCloseTo(12, 5);

    // Slightly ordered pair (SELL higher price -> smaller Y): SELL sits flush above, BUY sits flush below.
    const orderedPair = makePair(299, 300);
    const sell0 = orderedPair.find(p => p.key === 'sell:ENTRY')!;
    const buy0 = orderedPair.find(p => p.key === 'buy:ENTRY')!;
    expect(buy0.top - (sell0.top + sell0.height)).toBeCloseTo(2, 5);
    expect(sell0.offsetY).toBeLessThan(0);
    expect(buy0.offsetY).toBeGreaterThan(0);

    // Partially separated (12px apart): smaller displacement (-6px / +6px).
    const halfSeparated = makePair(294, 306);
    expect(halfSeparated.find(p => p.key === 'sell:ENTRY')!.offsetY).toBeCloseTo(-6, 5);
    expect(halfSeparated.find(p => p.key === 'buy:ENTRY')!.offsetY).toBeCloseTo(6, 5);

    // Fully separated (>= 24px apart): exact 0px offset for both bars.
    const separated = makePair(280, 310);
    expect(separated.every(p => p.offsetY === 0)).toBe(true);
  });

  it('does not shift bars that do not overlap horizontally (e.g. left-aligned entry vs right-aligned SL/TP)', () => {
    const placed = separateCollidingTradeControlPlacements([
      { key: 'buy:ENTRY', anchorY: 200, left: 16, top: 189, width: 220, height: 22, offsetY: 0 },
      { key: 'buy:SL', anchorY: 200, left: 600, top: 189, width: 140, height: 22, offsetY: 0 },
    ], 500, 2);
    expect(placed.every(p => p.offsetY === 0)).toBe(true);
  });

  it('separates three colliding same-side different-lot bars cleanly with exact gapPx and zero overlap', () => {
    const placed = separateCollidingTradeControlPlacements([
      { key: 'buy:0.01:ENTRY', anchorY: 250, left: 16, top: 239, width: 220, height: 22, offsetY: 0 },
      { key: 'buy:1:ENTRY', anchorY: 251, left: 16, top: 240, width: 220, height: 22, offsetY: 0 },
      { key: 'buy:30:ENTRY', anchorY: 252, left: 16, top: 241, width: 220, height: 22, offsetY: 0 },
    ], 500, 2);
    const ordered = [...placed].sort((a, b) => a.top - b.top);
    expect(ordered[1].top - (ordered[0].top + ordered[0].height)).toBeCloseTo(2, 5);
    expect(ordered[2].top - (ordered[1].top + ordered[1].height)).toBeCloseTo(2, 5);
    expect(ordered[0].offsetY).toBeLessThan(0);
    expect(ordered[2].offsetY).toBeGreaterThan(0);
  });
});

describe('clusterTradePointsByScreen2D', () => {
  const buildPointInputs = (
    points: readonly { key: string; groupKey: string; time: number; price: number }[],
    projectX: (time: number) => number | null,
    projectY: (price: number) => number | null,
  ): TradePoint2DInputItem<{ key: string }>[] => points.map((pt) => ({
    ...pt,
    x: projectX(pt.time),
    y: projectY(pt.price),
    item: { key: pt.key },
  }));

  it('collapses 100 overlapping execution arrows and splits cleanly on price-scale OR time-scale zoom', () => {
    const points = Array.from({ length: 100 }, (_, i) => ({
      key: `trade:${i}`,
      groupKey: 'open:BUY:BUY',
      time: 1_700_000_000 + Math.floor(i / 20) * 60,
      price: 3600 + (i % 20) * 0.05,
    }));

    // Zoomed out: time span 240s * 0.02 = 4.8px, price span 0.95 * 5 = 4.75px -> 1 cluster of 100.
    const zoomedOut = clusterTradePointsByScreen2D(
      buildPointInputs(points, t => (t - 1_700_000_000) * 0.02, p => (3605 - p) * 5),
    );
    expect(zoomedOut.clusters).toHaveLength(1);
    expect(zoomedOut.clusters[0].items).toHaveLength(100);
    expect(zoomedOut.clusters[0].minPrice).toBeCloseTo(3600, 4);
    expect(zoomedOut.clusters[0].maxPrice).toBeCloseTo(3600.95, 4);

    // Zoom in ONLY on the right price scale (0.05 step * 400 = 20px >= 16px): splits into 20 vertical clusters.
    const priceZoomed = clusterTradePointsByScreen2D(
      buildPointInputs(points, t => (t - 1_700_000_000) * 0.02, p => (3605 - p) * 400),
      { previousClusterByKey: zoomedOut.clusterIdByKey },
    );
    expect(priceZoomed.clusters).toHaveLength(20);
    expect(priceZoomed.clusters.reduce((sum, c) => sum + c.items.length, 0)).toBe(100);

    // Zoom in ONLY on the time scale (60s step * 0.5 = 30px >= 16px), keeping price compressed: splits into 5 horizontal clusters.
    const timeZoomed = clusterTradePointsByScreen2D(
      buildPointInputs(points, t => (t - 1_700_000_000) * 0.5, p => (3605 - p) * 5),
      { previousClusterByKey: zoomedOut.clusterIdByKey },
    );
    expect(timeZoomed.clusters).toHaveLength(5);
    expect(timeZoomed.clusters.every(c => c.items.length === 20)).toBe(true);

    // Zoom in on BOTH axes: all 100 distinct (time, price) arrows split into singletons.
    const bothZoomed = clusterTradePointsByScreen2D(
      buildPointInputs(points, t => (t - 1_700_000_000) * 0.5, p => (3605 - p) * 400),
      { previousClusterByKey: priceZoomed.clusterIdByKey },
    );
    expect(bothZoomed.clusters).toHaveLength(100);
    expect(bothZoomed.clusters.every(c => c.clusterKey.startsWith('single:'))).toBe(true);

    // Zoom back out: collapses cleanly back to 1 cluster of 100.
    const reMerged = clusterTradePointsByScreen2D(
      buildPointInputs(points, t => (t - 1_700_000_000) * 0.02, p => (3605 - p) * 5),
      { previousClusterByKey: bothZoomed.clusterIdByKey },
    );
    expect(reMerged.clusters).toHaveLength(1);
    expect(reMerged.clusters[0].items).toHaveLength(100);
  });

  it('keeps distinct groupKeys separate and applies hysteresis deadband between 12px and 16px', () => {
    const pair = [
      { key: 'a', groupKey: 'open:BUY:BUY', time: 100, price: 3600 },
      { key: 'b', groupKey: 'open:BUY:BUY', time: 100, price: 3599 },
      { key: 'c', groupKey: 'open:SELL:SELL', time: 100, price: 3600 },
    ];
    // Merged at 10px apart; SELL stays separate from BUY.
    const merged = clusterTradePointsByScreen2D(
      buildPointInputs(pair, () => 200, p => (p === 3600 ? 100 : 110)),
    );
    expect(merged.clusters).toHaveLength(2);
    expect(merged.clusters.find(c => c.groupKey === 'open:BUY:BUY')?.items).toHaveLength(2);
    expect(merged.clusters.find(c => c.groupKey === 'open:SELL:SELL')?.items).toHaveLength(1);

    // Split at 16px (>= splitGapPx).
    const split = clusterTradePointsByScreen2D(
      buildPointInputs(pair, () => 200, p => (p === 3600 ? 100 : 100 + HISTORY_OVERLAY_CLUSTER_SPLIT_GAP_PX)),
      { previousClusterByKey: merged.clusterIdByKey },
    );
    expect(split.clusters).toHaveLength(3);

    // Inside deadband (14px -> between 12px and 16px): remains split without flicker.
    const deadband = clusterTradePointsByScreen2D(
      buildPointInputs(pair, () => 200, p => (p === 3600 ? 100 : 100 + HISTORY_OVERLAY_CLUSTER_MERGE_GAP_PX + 2)),
      { previousClusterByKey: split.clusterIdByKey },
    );
    expect(deadband.clusters).toHaveLength(3);

    // Below mergeGapPx (11px < 12px): re-merges cleanly.
    const reMerged = clusterTradePointsByScreen2D(
      buildPointInputs(pair, () => 200, p => (p === 3600 ? 100 : 100 + HISTORY_OVERLAY_CLUSTER_MERGE_GAP_PX - 1)),
      { previousClusterByKey: deadband.clusterIdByKey },
    );
    expect(reMerged.clusters).toHaveLength(2);
  });

  it('falls back to exact (time, price) grouping when screen coordinates are null', () => {
    const result = clusterTradePointsByScreen2D(
      buildPointInputs([
        { key: 't1', groupKey: 'open:BUY:BUY', time: 100, price: 3600 },
        { key: 't2', groupKey: 'open:BUY:BUY', time: 100, price: 3600 },
        { key: 't3', groupKey: 'open:BUY:BUY', time: 100, price: 3600.1 },
      ], () => null, () => null),
    );
    expect(result.clusters.map(c => [c.anchorPrice, c.items.length])).toEqual([
      [3600.1, 1],
      [3600, 2],
    ]);
  });
});

describe('clusterClosedTradeSegmentsByScreen2D', () => {
  const buildSegments = (
    segments: readonly { key: string; groupKey: string; entryTime: number; entryPrice: number; exitTime: number; exitPrice: number }[],
    projectX: (time: number) => number | null,
    projectY: (price: number) => number | null,
  ): ClosedTradeSegmentInputItem<{ key: string }>[] => segments.map((seg) => ({
    ...seg,
    openX: projectX(seg.entryTime),
    openY: projectY(seg.entryPrice),
    closeX: projectX(seg.exitTime),
    closeY: projectY(seg.exitPrice),
    item: { key: seg.key },
  }));

  it('collapses 50 overlapping open->close segments and splits when either endpoint separates', () => {
    const segments = Array.from({ length: 50 }, (_, i) => ({
      key: `trade:${i}`,
      groupKey: 'BUY',
      entryTime: 1_700_000_000,
      entryPrice: 3600 + (i < 25 ? 0 : 0.2),
      exitTime: 1_700_000_600,
      exitPrice: 3610 + (i % 2 === 0 ? 0 : 0.5),
    }));

    // Zoomed out (10px/price): open diff = 2px, close diff = 5px -> 1 single segment cluster.
    const zoomedOut = clusterClosedTradeSegmentsByScreen2D(
      buildSegments(segments, t => (t - 1_700_000_000) * 0.2, p => (3620 - p) * 10),
    );
    expect(zoomedOut.clusters).toHaveLength(1);
    expect(zoomedOut.clusters[0].items).toHaveLength(50);

    // Medium zoom (40px/price): open diff = 8px (< 16px), close diff = 20px (>= 16px) -> splits into 2 clusters!
    const mediumZoom = clusterClosedTradeSegmentsByScreen2D(
      buildSegments(segments, t => (t - 1_700_000_000) * 0.2, p => (3620 - p) * 40),
      { previousClusterByKey: zoomedOut.clusterIdByKey },
    );
    expect(mediumZoom.clusters).toHaveLength(2);
    expect(mediumZoom.clusters.every(c => c.items.length === 25)).toBe(true);

    // Deep zoom (100px/price): open diff = 20px, close diff = 50px -> splits into 4 distinct endpoint pairs.
    const deepZoom = clusterClosedTradeSegmentsByScreen2D(
      buildSegments(segments, t => (t - 1_700_000_000) * 0.2, p => (3620 - p) * 100),
      { previousClusterByKey: mediumZoom.clusterIdByKey },
    );
    expect(deepZoom.clusters).toHaveLength(4);
    expect(deepZoom.clusters.reduce((sum, c) => sum + c.items.length, 0)).toBe(50);

    // Zoom back out -> collapses back into 1 segment.
    const reMerged = clusterClosedTradeSegmentsByScreen2D(
      buildSegments(segments, t => (t - 1_700_000_000) * 0.2, p => (3620 - p) * 10),
      { previousClusterByKey: deepZoom.clusterIdByKey },
    );
    expect(reMerged.clusters).toHaveLength(1);
  });
});
