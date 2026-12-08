import { hashString32 } from '../runtime/tradeHistoryOverlayReconcile';

/**
 * Minimum vertical screen gap (px) required before a merged cluster breaks apart
 * when zooming in on the price scale. Matches the 18–20px entry/level pill and
 * 18px price-axis badge heights with 4–6px breathing room so adjacent bars and
 * axis pills never overlap.
 */
export const TRADE_OVERLAY_CLUSTER_SPLIT_GAP_PX = 24;

/**
 * Maximum vertical screen gap (px) below which already-separated trades/clusters
 * merge back together when zooming out. Keeping a 4px deadband below the split
 * gap prevents flickering from tiny auto-scale shifts on live ticks while still
 * preventing visual overlap.
 */
export const TRADE_OVERLAY_CLUSTER_MERGE_GAP_PX = 20;

/**
 * Normalizes a trade lot/volume size into a canonical group-key segment so
 * identical lot sizes (e.g. `0.01`, `0.010`, `30`, `30.00`) share one bucket
 * while different lot sizes (e.g. `0.01` vs `30`) stay on separate chart lines.
 */
export const formatTradeLotGroupKey = (volume: number | null | undefined): string => {
  const numeric = Number(volume);
  if (!Number.isFinite(numeric) || numeric <= 0) return '0';
  const fixed = numeric.toFixed(8);
  return fixed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
};

export interface TradeClusterInputItem<T> {
  key: string;
  /** Optional partition bucket (e.g. `position:BUY:0.01` vs `position:BUY:30` vs `position:SELL:0.01`). Items in different groups never merge. */
  groupKey?: string;
  price: number;
  y: number | null;
  item: T;
}

export interface TradePriceCluster<T> {
  /** Stable key for keyed overlay reconciliation. */
  clusterKey: string;
  /** Partition bucket this cluster belongs to (empty string when ungrouped). */
  groupKey?: string;
  /** Representative price of the cluster (anchor trade's exact price). */
  anchorPrice: number;
  /** Minimum exact price across members. */
  minPrice: number;
  /** Maximum exact price across members. */
  maxPrice: number;
  /** Projected Y coordinate of the anchor when available. */
  anchorY: number | null;
  /** Cluster members in deterministic visual order. */
  items: T[];
  /** Member keys in deterministic visual order. */
  memberKeys: string[];
}

export interface ClusterTradeItemsOptions {
  /** Minimum pixel distance for previously merged items to split (default 24px). */
  splitGapPx?: number;
  /** Maximum pixel distance for previously separate items to merge (default 20px). */
  mergeGapPx?: number;
  /** Previous frame's member-key -> cluster-id map for hysteresis. */
  previousClusterByKey?: ReadonlyMap<string, string>;
}

export interface ClusterTradeItemsResult<T> {
  clusters: TradePriceCluster<T>[];
  clusterByKey: Map<string, string>;
  /** Fast fingerprint of cluster membership for zero-DOM-work no-op checks. */
  partitionSignature: string;
}

const isFiniteCoordinate = (value: number | null | undefined): value is number => (
  typeof value === 'number' && Number.isFinite(value)
);

/**
 * Groups trade levels (entries, SL, or TP) dynamically by their projected vertical
 * pixel coordinates on the current price scale.
 *
 * Uses top-down anchor clustering (`O(N log N)`):
 * - Every member of a cluster sits strictly within the pixel gap of the cluster's anchor.
 * - Adjacent clusters are guaranteed to be at least `mergeGapPx` (and `splitGapPx` on split)
 *   apart vertically, eliminating overlapping lines, control bars, and price-axis pills.
 * - When coordinates are unavailable (`y === null`), falls back to exact-price grouping.
 */
export const clusterTradeItemsByScreenY = <T>(
  rawItems: readonly TradeClusterInputItem<T>[],
  options: ClusterTradeItemsOptions = {},
): ClusterTradeItemsResult<T> => {
  const splitGapPx = Math.max(1, options.splitGapPx ?? TRADE_OVERLAY_CLUSTER_SPLIT_GAP_PX);
  const mergeGapPx = Math.max(1, Math.min(splitGapPx, options.mergeGapPx ?? TRADE_OVERLAY_CLUSTER_MERGE_GAP_PX));
  const previousClusterByKey = options.previousClusterByKey;

  const grouped = new Map<string, TradeClusterInputItem<T>[]>();
  for (let i = 0; i < rawItems.length; i++) {
    const entry = rawItems[i];
    if (!Number.isFinite(entry.price) || !(entry.price > 0)) continue;
    const bucketKey = entry.groupKey ?? '';
    const bucket = grouped.get(bucketKey);
    if (bucket) bucket.push(entry);
    else grouped.set(bucketKey, [entry]);
  }

  if (grouped.size === 0) {
    return { clusters: [], clusterByKey: new Map(), partitionSignature: '' };
  }

  const sortedGroupKeys = Array.from(grouped.keys()).sort();
  const clusters: TradePriceCluster<T>[] = [];
  const clusterByKey = new Map<string, string>();
  const clusterIdByKey = new Map<string, string>();

  const finalizeCluster = (
    groupKey: string,
    anchor: TradeClusterInputItem<T>,
    members: TradeClusterInputItem<T>[],
    minPrice: number,
    maxPrice: number,
  ) => {
    const items = new Array<T>(members.length);
    const memberKeys = new Array<string>(members.length);
    for (let i = 0; i < members.length; i++) {
      items[i] = members[i].item;
      memberKeys[i] = members[i].key;
    }
    const groupPrefix = groupKey ? `${groupKey}:` : '';
    const clusterKey = members.length === 1
      ? `single:${groupPrefix}${anchor.key}`
      : `cluster:${groupPrefix}${anchor.key}`;
    const clusterId = members.length === 1
      ? `s:${groupPrefix}${anchor.key}`
      : `c:${groupPrefix}${anchor.key}:${members.length}:${hashString32(memberKeys.join('\0'))}`;

    for (let i = 0; i < memberKeys.length; i++) {
      clusterByKey.set(memberKeys[i], clusterId);
    }
    clusterIdByKey.set(clusterKey, clusterId);

    clusters.push({
      clusterKey,
      groupKey: groupKey || undefined,
      anchorPrice: anchor.price,
      minPrice,
      maxPrice,
      anchorY: isFiniteCoordinate(anchor.y) ? anchor.y : null,
      items,
      memberKeys,
    });
  };

  for (const groupKey of sortedGroupKeys) {
    const validItems = grouped.get(groupKey)!;
    // Sort visually top-to-bottom when coordinates exist (handles both standard
    // and inverted price scales); fall back to descending price when unprojected.
    validItems.sort((a, b) => {
      const aHasY = isFiniteCoordinate(a.y);
      const bHasY = isFiniteCoordinate(b.y);
      if (aHasY && bHasY && a.y !== b.y) return a.y - b.y;
      if (aHasY !== bHasY) return aHasY ? -1 : 1;
      if (b.price !== a.price) return b.price - a.price;
      return a.key.localeCompare(b.key);
    });

    let anchor = validItems[0];
    let members: TradeClusterInputItem<T>[] = [anchor];
    let minPrice = anchor.price;
    let maxPrice = anchor.price;

    for (let i = 1; i < validItems.length; i++) {
      const candidate = validItems[i];
      const anchorHasY = isFiniteCoordinate(anchor.y);
      const candidateHasY = isFiniteCoordinate(candidate.y);

      let shouldMerge = false;
      if (anchorHasY && candidateHasY) {
        const distancePx = Math.abs(candidate.y - anchor.y);
        if (distancePx === 0 || candidate.price === anchor.price) {
          shouldMerge = true;
        } else {
          let thresholdPx = splitGapPx;
          if (previousClusterByKey && previousClusterByKey.size > 0) {
            const prevAnchorCluster = previousClusterByKey.get(anchor.key);
            const prevCandidateCluster = previousClusterByKey.get(candidate.key);
            if (
              prevAnchorCluster !== undefined
              && prevCandidateCluster !== undefined
              && prevAnchorCluster !== prevCandidateCluster
            ) {
              thresholdPx = mergeGapPx;
            }
          }
          shouldMerge = distancePx < thresholdPx;
        }
      } else if (!anchorHasY && !candidateHasY) {
        shouldMerge = candidate.price === anchor.price;
      }

      if (shouldMerge) {
        members.push(candidate);
        if (candidate.price < minPrice) minPrice = candidate.price;
        if (candidate.price > maxPrice) maxPrice = candidate.price;
      } else {
        finalizeCluster(groupKey, anchor, members, minPrice, maxPrice);
        anchor = candidate;
        members = [candidate];
        minPrice = candidate.price;
        maxPrice = candidate.price;
      }
    }

    finalizeCluster(groupKey, anchor, members, minPrice, maxPrice);
  }

  // Keep output clusters ordered visually top-to-bottom across groups.
  clusters.sort((a, b) => {
    const aHasY = isFiniteCoordinate(a.anchorY);
    const bHasY = isFiniteCoordinate(b.anchorY);
    if (aHasY && bHasY && a.anchorY !== b.anchorY) return a.anchorY - b.anchorY;
    if (aHasY !== bHasY) return aHasY ? -1 : 1;
    if (b.anchorPrice !== a.anchorPrice) return b.anchorPrice - a.anchorPrice;
    return a.clusterKey.localeCompare(b.clusterKey);
  });

  const signatureParts = clusters.map(cluster => clusterIdByKey.get(cluster.clusterKey) ?? cluster.clusterKey);

  return {
    clusters,
    clusterByKey,
    partitionSignature: signatureParts.join('|'),
  };
};

export interface CollidingTradeControlPlacement {
  key: string;
  anchorY: number;
  left: number;
  top: number;
  width: number;
  height: number;
  offsetY: number;
}

/**
 * Gently separates horizontally-overlapping trade control bars (for example a BUY
 * line and a SELL line sitting within a few pixels of each other) flush above and
 * below their price lines so neither bar covers the other. Smoothly returns to
 * zero offset as soon as price-scale zoom separates them by >= height + gapPx.
 */
export const separateCollidingTradeControlPlacements = <T extends CollidingTradeControlPlacement>(
  placements: readonly T[],
  plotHeight: number,
  gapPx = 2,
): T[] => {
  if (placements.length <= 1) return placements.slice();

  const result = placements.map(p => ({ ...p }));
  // Process in deterministic visual top-to-bottom order.
  const orderedIndices = result
    .map((_, index) => index)
    .sort((a, b) => {
      const pa = result[a];
      const pb = result[b];
      const ca = pa.top + pa.height / 2;
      const cb = pb.top + pb.height / 2;
      if (ca !== cb) return ca - cb;
      return pa.key.localeCompare(pb.key);
    });

  // Partition into horizontal-overlap buckets (left-aligned entry bars vs right-aligned SL/TP bars).
  const visited = new Set<number>();
  const horizontalBuckets: number[][] = [];
  const overlapsHorizontally = (a: CollidingTradeControlPlacement, b: CollidingTradeControlPlacement) => (
    a.left < b.left + b.width && a.left + a.width > b.left
  );

  for (const seed of orderedIndices) {
    if (visited.has(seed)) continue;
    const bucket: number[] = [];
    const queue: number[] = [seed];
    visited.add(seed);
    while (queue.length > 0) {
      const idx = queue.shift()!;
      bucket.push(idx);
      for (const candidate of orderedIndices) {
        if (visited.has(candidate)) continue;
        if (overlapsHorizontally(result[idx], result[candidate])) {
          visited.add(candidate);
          queue.push(candidate);
        }
      }
    }
    bucket.sort((a, b) => {
      const ca = result[a].top + result[a].height / 2;
      const cb = result[b].top + result[b].height / 2;
      if (ca !== cb) return ca - cb;
      return result[a].key.localeCompare(result[b].key);
    });
    horizontalBuckets.push(bucket);
  }

  for (const bucket of horizontalBuckets) {
    if (bucket.length <= 1) continue;
    // Group into contiguous vertical collision chains via pool-adjacent-violators (minimum displacement).
    interface Block {
      indices: number[];
      desiredTops: number[];
      totalHeight: number;
      meanTargetCenter: number;
    }
    const blocks: Block[] = [];
    const blockTop = (block: Block) => block.meanTargetCenter - block.totalHeight / 2;
    const blockBottom = (block: Block) => block.meanTargetCenter + block.totalHeight / 2;

    for (const idx of bucket) {
      const item = result[idx];
      const height = Math.max(1, item.height);
      const center = item.top + height / 2;
      blocks.push({
        indices: [idx],
        desiredTops: [center],
        totalHeight: height,
        meanTargetCenter: center,
      });

      while (blocks.length >= 2) {
        const prev = blocks[blocks.length - 2];
        const curr = blocks[blocks.length - 1];
        if (blockBottom(prev) + gapPx <= blockTop(curr)) break;
        const mergedIndices = [...prev.indices, ...curr.indices];
        const mergedDesired = [...prev.desiredTops, ...curr.desiredTops];
        const mergedHeight = prev.totalHeight + gapPx + curr.totalHeight;
        // Compute centroid so upper bar moves up equally and lower bar moves down equally.
        let sumCenterOffsets = 0;
        let cursor = 0;
        for (let m = 0; m < mergedIndices.length; m++) {
          const h = Math.max(1, result[mergedIndices[m]].height);
          const localCenter = cursor + h / 2 - mergedHeight / 2;
          sumCenterOffsets += mergedDesired[m] - localCenter;
          cursor += h + gapPx;
        }
        const mergedMeanCenter = sumCenterOffsets / mergedIndices.length;
        blocks.splice(blocks.length - 2, 2, {
          indices: mergedIndices,
          desiredTops: mergedDesired,
          totalHeight: mergedHeight,
          meanTargetCenter: mergedMeanCenter,
        });
      }
    }

    for (const block of blocks) {
      if (block.indices.length <= 1) continue;
      let startTop = blockTop(block);
      if (plotHeight > 0 && block.totalHeight + 4 <= plotHeight) {
        startTop = Math.max(2, Math.min(plotHeight - block.totalHeight - 2, startTop));
      }
      let cursor = startTop;
      for (const idx of block.indices) {
        const item = result[idx];
        const height = Math.max(1, item.height);
        item.top = cursor;
        item.offsetY = cursor + height / 2 - item.anchorY;
        cursor += height + gapPx;
      }
    }
  }

  return result;
};

// ---------------------------------------------------------------------------
// 2D Screen-Space Clustering for Execution Arrows & Open->Close History Lines
// ---------------------------------------------------------------------------

/**
 * Minimum 2D pixel distance (Chebyshev max(|dx|, |dy|)) before merged execution
 * arrows (12x12px) or open->close connector endpoints split apart on price-scale
 * or time-scale zoom. Gives a crisp 4px margin around 12px arrows.
 */
export const HISTORY_OVERLAY_CLUSTER_SPLIT_GAP_PX = 16;

/**
 * Maximum 2D pixel distance below which separated execution arrows or history
 * endpoints merge back together on zoom-out (4px hysteresis deadband).
 */
export const HISTORY_OVERLAY_CLUSTER_MERGE_GAP_PX = 12;

export interface TradePoint2DInputItem<T> {
  key: string;
  /** Partition bucket (e.g. `open:BUY:BUY` or `close:BUY:SELL`). Items in different groups never merge. */
  groupKey: string;
  time: number;
  price: number;
  x: number | null;
  y: number | null;
  item: T;
}

export interface TradePoint2DCluster<T> {
  clusterKey: string;
  clusterId: string;
  groupKey: string;
  anchorTime: number;
  anchorPrice: number;
  minPrice: number;
  maxPrice: number;
  minTime: number;
  maxTime: number;
  anchorX: number | null;
  anchorY: number | null;
  items: T[];
  memberKeys: string[];
}

export interface ClusterTradePoints2DResult<T> {
  clusters: TradePoint2DCluster<T>[];
  clusterByKey: Map<string, TradePoint2DCluster<T>>;
  clusterIdByKey: Map<string, string>;
  partitionSignature: string;
}

/**
 * Clusters execution arrows (active entry arrows, closed-trade open arrows,
 * closed-trade close arrows) in 2D screen space `(x, y)` per `groupKey`.
 *
 * - Both horizontal (time-scale) AND vertical (price-scale) proximity are checked:
 *   zooming in on EITHER axis splits clustered arrows apart smoothly.
 * - Falls back to exact `(time, price)` equality when screen coordinates are unavailable.
 */
export const clusterTradePointsByScreen2D = <T>(
  rawItems: readonly TradePoint2DInputItem<T>[],
  options: ClusterTradeItemsOptions = {},
): ClusterTradePoints2DResult<T> => {
  const splitGapPx = Math.max(1, options.splitGapPx ?? HISTORY_OVERLAY_CLUSTER_SPLIT_GAP_PX);
  const mergeGapPx = Math.max(1, Math.min(splitGapPx, options.mergeGapPx ?? HISTORY_OVERLAY_CLUSTER_MERGE_GAP_PX));
  const previousClusterByKey = options.previousClusterByKey;

  const grouped = new Map<string, TradePoint2DInputItem<T>[]>();
  for (let i = 0; i < rawItems.length; i++) {
    const entry = rawItems[i];
    if (!Number.isFinite(entry.price) || !(entry.price > 0) || !Number.isFinite(entry.time) || !(entry.time > 0)) {
      continue;
    }
    const bucket = grouped.get(entry.groupKey);
    if (bucket) bucket.push(entry);
    else grouped.set(entry.groupKey, [entry]);
  }

  if (grouped.size === 0) {
    return {
      clusters: [],
      clusterByKey: new Map(),
      clusterIdByKey: new Map(),
      partitionSignature: '',
    };
  }

  const sortedGroupKeys = Array.from(grouped.keys()).sort();
  const clusters: TradePoint2DCluster<T>[] = [];
  const clusterByKey = new Map<string, TradePoint2DCluster<T>>();
  const clusterIdByKey = new Map<string, string>();
  const signatureParts: string[] = [];

  for (const groupKey of sortedGroupKeys) {
    const items = grouped.get(groupKey)!;
    // Sort deterministically left-to-right, top-to-bottom (or time asc, price desc when unprojected).
    items.sort((a, b) => {
      const aHasXY = isFiniteCoordinate(a.x) && isFiniteCoordinate(a.y);
      const bHasXY = isFiniteCoordinate(b.x) && isFiniteCoordinate(b.y);
      if (aHasXY && bHasXY) {
        if (a.x !== b.x) return a.x - b.x;
        if (a.y !== b.y) return a.y - b.y;
      } else if (aHasXY !== bHasXY) {
        return aHasXY ? -1 : 1;
      }
      if (a.time !== b.time) return a.time - b.time;
      if (b.price !== a.price) return b.price - a.price;
      return a.key.localeCompare(b.key);
    });

    const openClusters: Array<{
      anchor: TradePoint2DInputItem<T>;
      members: TradePoint2DInputItem<T>[];
      minPrice: number;
      maxPrice: number;
      minTime: number;
      maxTime: number;
    }> = [];

    for (let i = 0; i < items.length; i++) {
      const candidate = items[i];
      const candHasXY = isFiniteCoordinate(candidate.x) && isFiniteCoordinate(candidate.y);
      let matched: (typeof openClusters)[number] | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;

      for (let j = openClusters.length - 1; j >= 0; j--) {
        const existing = openClusters[j];
        const anchor = existing.anchor;
        const anchorHasXY = isFiniteCoordinate(anchor.x) && isFiniteCoordinate(anchor.y);

        if (candHasXY && anchorHasXY) {
          const dx = Math.abs(candidate.x - anchor.x);
          // Items are sorted by x ascending: once dx >= splitGapPx, earlier anchors are even further left.
          if (dx >= splitGapPx) break;
          const dy = Math.abs(candidate.y - anchor.y);
          const dist = Math.max(dx, dy);
          let thresholdPx = splitGapPx;
          if (previousClusterByKey && previousClusterByKey.size > 0 && dist > 0) {
            const prevAnchor = previousClusterByKey.get(anchor.key);
            const prevCand = previousClusterByKey.get(candidate.key);
            if (prevAnchor !== undefined && prevCand !== undefined && prevAnchor !== prevCand) {
              thresholdPx = mergeGapPx;
            }
          }
          if (dist < thresholdPx && dist < bestDistance) {
            bestDistance = dist;
            matched = existing;
          }
        } else if (!candHasXY && !anchorHasXY) {
          if (candidate.time === anchor.time && candidate.price === anchor.price) {
            matched = existing;
            break;
          }
        }
      }

      if (matched) {
        matched.members.push(candidate);
        if (candidate.price < matched.minPrice) matched.minPrice = candidate.price;
        if (candidate.price > matched.maxPrice) matched.maxPrice = candidate.price;
        if (candidate.time < matched.minTime) matched.minTime = candidate.time;
        if (candidate.time > matched.maxTime) matched.maxTime = candidate.time;
      } else {
        openClusters.push({
          anchor: candidate,
          members: [candidate],
          minPrice: candidate.price,
          maxPrice: candidate.price,
          minTime: candidate.time,
          maxTime: candidate.time,
        });
      }
    }

    for (let i = 0; i < openClusters.length; i++) {
      const raw = openClusters[i];
      const memberKeys = raw.members.map(m => m.key);
      const memberItems = raw.members.map(m => m.item);
      const clusterKey = raw.members.length === 1
        ? `single:${groupKey}:${raw.anchor.key}`
        : `cluster:${groupKey}:${raw.anchor.key}`;
      const clusterId = raw.members.length === 1
        ? `s:${groupKey}:${raw.anchor.key}`
        : `c:${groupKey}:${raw.anchor.key}:${raw.members.length}:${hashString32(memberKeys.join('\0'))}`;
      const finalized: TradePoint2DCluster<T> = {
        clusterKey,
        clusterId,
        groupKey,
        anchorTime: raw.anchor.time,
        anchorPrice: raw.anchor.price,
        minPrice: raw.minPrice,
        maxPrice: raw.maxPrice,
        minTime: raw.minTime,
        maxTime: raw.maxTime,
        anchorX: isFiniteCoordinate(raw.anchor.x) ? raw.anchor.x : null,
        anchorY: isFiniteCoordinate(raw.anchor.y) ? raw.anchor.y : null,
        items: memberItems,
        memberKeys,
      };
      clusters.push(finalized);
      signatureParts.push(clusterId);
      for (let m = 0; m < memberKeys.length; m++) {
        clusterByKey.set(memberKeys[m], finalized);
        clusterIdByKey.set(memberKeys[m], clusterId);
      }
    }
  }

  return {
    clusters,
    clusterByKey,
    clusterIdByKey,
    partitionSignature: signatureParts.join('|'),
  };
};

export interface ClosedTradeSegmentInputItem<T> {
  key: string;
  /** Color + side grouping so distinct-side or profit/loss segments keep accurate visuals. */
  groupKey: string;
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  openX: number | null;
  openY: number | null;
  closeX: number | null;
  closeY: number | null;
  item: T;
}

export interface ClosedTradeSegmentCluster<T> {
  clusterKey: string;
  clusterId: string;
  groupKey: string;
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  items: T[];
  memberKeys: string[];
}

export interface ClusterClosedTradeSegmentsResult<T> {
  clusters: ClosedTradeSegmentCluster<T>[];
  clusterIdByKey: Map<string, string>;
  partitionSignature: string;
}

/**
 * Clusters closed-trade open->close connector lines in 4D screen space
 * `(openX, openY, closeX, closeY)` when arrows are hidden (line-only mode).
 * Two lines merge only when BOTH their open endpoints and close endpoints sit
 * within the pixel gap; zooming in on either price or time breaks them apart.
 */
export const clusterClosedTradeSegmentsByScreen2D = <T>(
  rawItems: readonly ClosedTradeSegmentInputItem<T>[],
  options: ClusterTradeItemsOptions = {},
): ClusterClosedTradeSegmentsResult<T> => {
  const splitGapPx = Math.max(1, options.splitGapPx ?? HISTORY_OVERLAY_CLUSTER_SPLIT_GAP_PX);
  const mergeGapPx = Math.max(1, Math.min(splitGapPx, options.mergeGapPx ?? HISTORY_OVERLAY_CLUSTER_MERGE_GAP_PX));
  const previousClusterByKey = options.previousClusterByKey;

  const grouped = new Map<string, ClosedTradeSegmentInputItem<T>[]>();
  for (let i = 0; i < rawItems.length; i++) {
    const entry = rawItems[i];
    if (
      !Number.isFinite(entry.entryPrice) || !(entry.entryPrice > 0)
      || !Number.isFinite(entry.exitPrice) || !(entry.exitPrice > 0)
      || !Number.isFinite(entry.entryTime) || !(entry.entryTime > 0)
      || !Number.isFinite(entry.exitTime) || !(entry.exitTime > 0)
    ) {
      continue;
    }
    const bucket = grouped.get(entry.groupKey);
    if (bucket) bucket.push(entry);
    else grouped.set(entry.groupKey, [entry]);
  }

  if (grouped.size === 0) {
    return { clusters: [], clusterIdByKey: new Map(), partitionSignature: '' };
  }

  const sortedGroupKeys = Array.from(grouped.keys()).sort();
  const clusters: ClosedTradeSegmentCluster<T>[] = [];
  const clusterIdByKey = new Map<string, string>();
  const signatureParts: string[] = [];

  for (const groupKey of sortedGroupKeys) {
    const items = grouped.get(groupKey)!;
    items.sort((a, b) => {
      const aHasCoords = isFiniteCoordinate(a.openX) && isFiniteCoordinate(a.openY)
        && isFiniteCoordinate(a.closeX) && isFiniteCoordinate(a.closeY);
      const bHasCoords = isFiniteCoordinate(b.openX) && isFiniteCoordinate(b.openY)
        && isFiniteCoordinate(b.closeX) && isFiniteCoordinate(b.closeY);
      if (aHasCoords && bHasCoords) {
        if (a.openX !== b.openX) return a.openX - b.openX;
        if (a.openY !== b.openY) return a.openY - b.openY;
        if (a.closeX !== b.closeX) return a.closeX - b.closeX;
        if (a.closeY !== b.closeY) return a.closeY - b.closeY;
      } else if (aHasCoords !== bHasCoords) {
        return aHasCoords ? -1 : 1;
      }
      if (a.entryTime !== b.entryTime) return a.entryTime - b.entryTime;
      if (a.exitTime !== b.exitTime) return a.exitTime - b.exitTime;
      if (b.entryPrice !== a.entryPrice) return b.entryPrice - a.entryPrice;
      if (b.exitPrice !== a.exitPrice) return b.exitPrice - a.exitPrice;
      return a.key.localeCompare(b.key);
    });

    const openClusters: Array<{
      anchor: ClosedTradeSegmentInputItem<T>;
      members: ClosedTradeSegmentInputItem<T>[];
    }> = [];

    for (let i = 0; i < items.length; i++) {
      const candidate = items[i];
      const candHasCoords = isFiniteCoordinate(candidate.openX) && isFiniteCoordinate(candidate.openY)
        && isFiniteCoordinate(candidate.closeX) && isFiniteCoordinate(candidate.closeY);
      let matched: (typeof openClusters)[number] | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;

      for (let j = openClusters.length - 1; j >= 0; j--) {
        const existing = openClusters[j];
        const anchor = existing.anchor;
        const anchorHasCoords = isFiniteCoordinate(anchor.openX) && isFiniteCoordinate(anchor.openY)
          && isFiniteCoordinate(anchor.closeX) && isFiniteCoordinate(anchor.closeY);

        if (candHasCoords && anchorHasCoords) {
          const dOpenX = Math.abs(candidate.openX - anchor.openX);
          if (dOpenX >= splitGapPx) break;
          const dist = Math.max(
            dOpenX,
            Math.abs(candidate.openY - anchor.openY),
            Math.abs(candidate.closeX - anchor.closeX),
            Math.abs(candidate.closeY - anchor.closeY),
          );
          let thresholdPx = splitGapPx;
          if (previousClusterByKey && previousClusterByKey.size > 0 && dist > 0) {
            const prevAnchor = previousClusterByKey.get(anchor.key);
            const prevCand = previousClusterByKey.get(candidate.key);
            if (prevAnchor !== undefined && prevCand !== undefined && prevAnchor !== prevCand) {
              thresholdPx = mergeGapPx;
            }
          }
          if (dist < thresholdPx && dist < bestDistance) {
            bestDistance = dist;
            matched = existing;
          }
        } else if (!candHasCoords && !anchorHasCoords) {
          if (
            candidate.entryTime === anchor.entryTime
            && candidate.entryPrice === anchor.entryPrice
            && candidate.exitTime === anchor.exitTime
            && candidate.exitPrice === anchor.exitPrice
          ) {
            matched = existing;
            break;
          }
        }
      }

      if (matched) {
        matched.members.push(candidate);
      } else {
        openClusters.push({ anchor: candidate, members: [candidate] });
      }
    }

    for (let i = 0; i < openClusters.length; i++) {
      const raw = openClusters[i];
      const memberKeys = raw.members.map(m => m.key);
      const memberItems = raw.members.map(m => m.item);
      const clusterKey = raw.members.length === 1
        ? `seg-s:${groupKey}:${raw.anchor.key}`
        : `seg-c:${groupKey}:${raw.anchor.key}`;
      const clusterId = raw.members.length === 1
        ? `ss:${groupKey}:${raw.anchor.key}`
        : `sc:${groupKey}:${raw.anchor.key}:${raw.members.length}:${hashString32(memberKeys.join('\0'))}`;
      clusters.push({
        clusterKey,
        clusterId,
        groupKey,
        entryTime: raw.anchor.entryTime,
        entryPrice: raw.anchor.entryPrice,
        exitTime: raw.anchor.exitTime,
        exitPrice: raw.anchor.exitPrice,
        items: memberItems,
        memberKeys,
      });
      signatureParts.push(clusterId);
      for (let m = 0; m < memberKeys.length; m++) {
        clusterIdByKey.set(memberKeys[m], clusterId);
      }
    }
  }

  return {
    clusters,
    clusterIdByKey,
    partitionSignature: signatureParts.join('|'),
  };
};
