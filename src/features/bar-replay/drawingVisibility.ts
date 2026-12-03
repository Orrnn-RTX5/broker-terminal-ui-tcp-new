import type { Drawing } from '../../drawing-tools/model/drawing';

export type ReplayCreatedLookup =
  | ReadonlySet<string>
  | ReadonlyMap<string, number | null>;

const getEarliestAnchorTime = (points: Drawing['points'] | undefined): number | null => {
  if (!Array.isArray(points)) return null;
  let earliest: number | null = null;
  for (let i = 0; i < points.length; i += 1) {
    const time = points[i]?.time;
    if (typeof time === 'number' && Number.isFinite(time) && time > 0) {
      if (earliest === null || time < earliest) {
        earliest = time;
      }
    }
  }
  return earliest;
};

/**
 * Determines whether a drawing should be hidden during Bar Replay
 * to prevent spoiling future price action and to hide replay-created
 * drawings when stepping back / rewinding to earlier bars.
 *
 * Rules:
 * - When `cutoffSec` is null/non-finite, all drawings stay visible.
 * - Drawings created interactively *during* the active replay session
 *   (`replayCreated`) stay visible at and after the replay bar where they
 *   were placed (even if projected into future whitespace), and hide when
 *   replay steps back or re-cuts earlier than that creation bar.
 * - Pre-existing drawings with any finite positive anchor timestamp strictly
 *   after `cutoffSec` (or a pre-existing non-position drawing whose end time
 *   lies past `cutoffSec`) are hidden until replay advances to that bar.
 */
export const isDrawingHiddenByReplayCutoff = (
  drawing: Pick<Drawing, 'id' | 'points' | 'positionEndTime'> & Partial<Pick<Drawing, 'type' | 'subtype'>>,
  cutoffSec: number | null,
  replayCreated?: ReplayCreatedLookup | null,
): boolean => {
  if (cutoffSec === null || !Number.isFinite(cutoffSec)) {
    return false;
  }
  if (replayCreated) {
    if (replayCreated instanceof Map) {
      if (replayCreated.has(drawing.id)) {
        const createdAtSec = replayCreated.get(drawing.id);
        if (typeof createdAtSec === 'number' && Number.isFinite(createdAtSec)) {
          return cutoffSec < createdAtSec;
        }
        const earliestAnchor = getEarliestAnchorTime(drawing.points);
        return earliestAnchor !== null && cutoffSec < earliestAnchor;
      }
    } else if (replayCreated.has(drawing.id)) {
      const earliestAnchor = getEarliestAnchorTime(drawing.points);
      return earliestAnchor !== null && cutoffSec < earliestAnchor;
    }
  }

  const points = drawing.points;
  if (Array.isArray(points)) {
    for (let i = 0; i < points.length; i += 1) {
      const time = points[i]?.time;
      if (typeof time === 'number' && Number.isFinite(time) && time > 0 && time > cutoffSec) {
        return true;
      }
    }
  }

  // Long/Short Position drawings naturally project their target/stop box into future
  // whitespace (`positionEndTime > cutoffSec`) while anchored at an already-replayed entry bar.
  // Keep entered positions visible so traders can evaluate them live as replay progresses.
  const isPositionDrawing = drawing.type === 'measure'
    && (drawing.subtype === 'long_position' || drawing.subtype === 'short_position');

  const positionEndTime = drawing.positionEndTime;
  if (
    !isPositionDrawing
    && typeof positionEndTime === 'number'
    && Number.isFinite(positionEndTime)
    && positionEndTime > 0
    && positionEndTime > cutoffSec
  ) {
    return true;
  }

  return false;
};

export const filterDrawingsForReplayCutoff = <
  T extends Pick<Drawing, 'id' | 'points' | 'positionEndTime'> & Partial<Pick<Drawing, 'type' | 'subtype'>>,
>(
  drawings: readonly T[],
  cutoffSec: number | null,
  replayCreated?: ReplayCreatedLookup | null,
): T[] => {
  if (cutoffSec === null || !Number.isFinite(cutoffSec)) {
    return drawings.slice();
  }
  return drawings.filter(
    (drawing) => !isDrawingHiddenByReplayCutoff(drawing, cutoffSec, replayCreated),
  );
};
