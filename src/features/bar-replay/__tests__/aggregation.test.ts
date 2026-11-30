import { describe, expect, it } from 'vitest';
import type { Candle, Timeframe } from '../../../types/chart';
import {
  aggregateBaseBarsUpToCursor,
  applyIncrementalBaseBars,
  clampCandlesToCursor,
  formatUpdateIntervalLabel,
  getReplayBaseTimeframe,
  getReplayUnsupportedReason,
  getSupportedUpdateIntervals,
  isChartTypeSupportedForReplay,
  isSymbolSupportedForReplay,
  isTimeframeSupportedForReplay,
  resolveUpdateIntervalSeconds,
} from '../aggregation';

const utcSec = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

const makeBar = (
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 10,
  extra?: Partial<Candle>,
): Candle => ({
  time,
  open,
  high,
  low,
  close,
  volume,
  ...extra,
});

const generateM1Series = (startIso: string, count: number, startPrice = 1.1): Candle[] => {
  const start = utcSec(startIso);
  const bars: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const open = Number((startPrice + i * 0.0001).toFixed(5));
    const close = Number((open + (i % 2 === 0 ? 0.0002 : -0.0001)).toFixed(5));
    const high = Number((Math.max(open, close) + 0.0003).toFixed(5));
    const low = Number((Math.min(open, close) - 0.0002).toFixed(5));
    bars.push(makeBar(start + i * 60, open, high, low, close, 10 + (i % 5), {
      tickVolume: 5 + i,
      realVolume: 100 + i,
    }));
  }
  return bars;
};

const generateD1Series = (startIso: string, days: number, startPrice = 100): Candle[] => {
  const start = utcSec(startIso);
  const bars: Candle[] = [];
  for (let i = 0; i < days; i += 1) {
    const open = startPrice + i;
    const high = open + 5;
    const low = open - 3;
    const close = open + 2;
    bars.push(makeBar(start + i * 86_400, open, high, low, close, 1000 + i * 10));
  }
  return bars;
};

describe('bar-replay aggregation', () => {
  describe('M1 -> M5/M15/M30/H1/H4/D1 aggregation', () => {
    it.each<[Timeframe, number, number]>([
      ['M5', 300, 12],
      ['M15', 900, 4],
      ['M30', 1800, 2],
      ['H1', 3600, 1],
    ])('aggregates 60 M1 bars accurately into %s', (tf, periodSec, expectedCount) => {
      const m1Bars = generateM1Series('2025-01-15T10:00:00Z', 60);
      const cursorSec = m1Bars[m1Bars.length - 1].time;
      const aggregated = aggregateBaseBarsUpToCursor(m1Bars, tf, cursorSec);

      expect(aggregated).toHaveLength(expectedCount);
      const barsPerBucket = periodSec / 60;

      for (let b = 0; b < expectedCount; b += 1) {
        const slice = m1Bars.slice(b * barsPerBucket, (b + 1) * barsPerBucket);
        const bucket = aggregated[b];
        expect(bucket.time).toBe(slice[0].time);
        expect(bucket.open).toBe(slice[0].open);
        expect(bucket.close).toBe(slice[slice.length - 1].close);
        expect(bucket.high).toBe(Math.max(...slice.map((c) => c.high)));
        expect(bucket.low).toBe(Math.min(...slice.map((c) => c.low)));
        expect(bucket.volume).toBe(slice.reduce((sum, c) => sum + c.volume, 0));
        expect(bucket.tickVolume).toBe(slice.reduce((sum, c) => sum + (c.tickVolume ?? 0), 0));
        expect(bucket.realVolume).toBe(slice.reduce((sum, c) => sum + (c.realVolume ?? 0), 0));
      }
    });

    it('aggregates M1 into H4 and D1 accurately across a full 24h day', () => {
      const m1Bars = generateM1Series('2025-01-15T00:00:00Z', 1440);
      const cursorSec = m1Bars[m1Bars.length - 1].time;

      const h4 = aggregateBaseBarsUpToCursor(m1Bars, 'H4', cursorSec);
      expect(h4).toHaveLength(6);
      expect(h4[0].time).toBe(utcSec('2025-01-15T00:00:00Z'));
      expect(h4[5].time).toBe(utcSec('2025-01-15T20:00:00Z'));
      expect(h4[0].open).toBe(m1Bars[0].open);
      expect(h4[5].close).toBe(m1Bars[1439].close);

      const d1 = aggregateBaseBarsUpToCursor(m1Bars, 'D1', cursorSec);
      expect(d1).toHaveLength(1);
      expect(d1[0].time).toBe(utcSec('2025-01-15T00:00:00Z'));
      expect(d1[0].open).toBe(m1Bars[0].open);
      expect(d1[0].close).toBe(m1Bars[1439].close);
      expect(d1[0].high).toBe(Math.max(...m1Bars.map((c) => c.high)));
      expect(d1[0].low).toBe(Math.min(...m1Bars.map((c) => c.low)));
      expect(d1[0].volume).toBe(m1Bars.reduce((acc, c) => acc + c.volume, 0));
    });

    it('marks forming vs closed buckets accurately relative to cursorSec', () => {
      // 10 M1 bars: 10:00..10:09 -> two M5 buckets: 10:00 (closes 10:05) and 10:05 (closes 10:10)
      const m1Bars = generateM1Series('2025-01-15T10:00:00Z', 10);
      const cursorAt1007 = utcSec('2025-01-15T10:07:00Z');
      const m5 = aggregateBaseBarsUpToCursor(m1Bars, 'M5', cursorAt1007);

      expect(m5).toHaveLength(2);
      expect(m5[0].time).toBe(utcSec('2025-01-15T10:00:00Z'));
      expect(m5[0].closed).toBe(true);
      expect(m5[1].time).toBe(utcSec('2025-01-15T10:05:00Z'));
      expect(m5[1].closed).toBe(false);
      // Zero future leak: close of bucket 2 must equal M1 bar at 10:07 (index 7), not 10:09
      expect(m5[1].close).toBe(m1Bars[7].close);
    });
  });

  describe('D1 -> W1 (UTC Monday) and MN (calendar 28/29/30/31 days)', () => {
    it('aligns W1 buckets strictly to UTC Monday 00:00', () => {
      // 2025-01-05 is Sunday (belongs to previous week 2024-12-30 Monday)
      // 2025-01-06 is Monday -> 2025-01-12 Sunday (7 days)
      // 2025-01-13 is Monday -> 2025-01-15 Wednesday (3 days)
      const d1Bars = generateD1Series('2025-01-05T00:00:00Z', 11);
      const cursorSec = d1Bars[d1Bars.length - 1].time;

      const w1 = aggregateBaseBarsUpToCursor(d1Bars, 'W1', cursorSec);
      expect(w1).toHaveLength(3);
      expect(w1[0].time).toBe(utcSec('2024-12-30T00:00:00Z'));
      expect(w1[1].time).toBe(utcSec('2025-01-06T00:00:00Z'));
      expect(w1[2].time).toBe(utcSec('2025-01-13T00:00:00Z'));

      // Week 2 (Jan 6..Jan 12 = indices 1..7)
      expect(w1[1].open).toBe(d1Bars[1].open);
      expect(w1[1].close).toBe(d1Bars[7].close);
      expect(w1[1].high).toBe(Math.max(...d1Bars.slice(1, 8).map((b) => b.high)));
      expect(w1[1].low).toBe(Math.min(...d1Bars.slice(1, 8).map((b) => b.low)));
      expect(w1[1].closed).toBe(true);
      // Week 3 (Jan 13..Jan 15) is still forming at Jan 15
      expect(w1[2].closed).toBe(false);
    });

    it('aggregates calendar months across 31-day, 28-day, 29-day (leap), and 30-day months', () => {
      // Non-leap 2025: Jan (31), Feb (28), Mar (31), Apr (30) = 120 days
      const d1NonLeap = generateD1Series('2025-01-01T00:00:00Z', 120);
      const mn2025 = aggregateBaseBarsUpToCursor(
        d1NonLeap,
        'MN',
        d1NonLeap[d1NonLeap.length - 1].time,
      );

      expect(mn2025).toHaveLength(4);
      expect(mn2025.map((c) => c.time)).toEqual([
        utcSec('2025-01-01T00:00:00Z'),
        utcSec('2025-02-01T00:00:00Z'),
        utcSec('2025-03-01T00:00:00Z'),
        utcSec('2025-04-01T00:00:00Z'),
      ]);
      // Feb 2025 has 28 days: indices 31..58
      expect(mn2025[1].open).toBe(d1NonLeap[31].open);
      expect(mn2025[1].close).toBe(d1NonLeap[58].close);
      // Apr 2025 has 30 days: indices 90..119
      expect(mn2025[3].open).toBe(d1NonLeap[90].open);
      expect(mn2025[3].close).toBe(d1NonLeap[119].close);

      // Leap year 2024: Feb has 29 days (Feb 1..Feb 29), Mar 1 starts next bucket
      const d1Leap = generateD1Series('2024-02-01T00:00:00Z', 30);
      const mn2024 = aggregateBaseBarsUpToCursor(
        d1Leap,
        'MN',
        d1Leap[d1Leap.length - 1].time,
      );
      expect(mn2024).toHaveLength(2);
      expect(mn2024[0].time).toBe(utcSec('2024-02-01T00:00:00Z'));
      expect(mn2024[0].close).toBe(d1Leap[28].close); // Feb 29
      expect(mn2024[0].closed).toBe(true); // Mar 1 <= cursor
      expect(mn2024[1].time).toBe(utcSec('2024-03-01T00:00:00Z'));
      expect(mn2024[1].open).toBe(d1Leap[29].open); // Mar 1
      expect(mn2024[1].closed).toBe(false);
    });
  });

  describe('DST boundary preservation and weekend gaps', () => {
    it('preserves exact UTC alignment across US & EU DST transitions without gaps or duplicate buckets', () => {
      // US Spring Forward 2025-03-09 07:00 UTC -> 6 hours of continuous M1 bars across 04:00..09:59 UTC
      const springBars = generateM1Series('2025-03-09T04:00:00Z', 360);
      const springH1 = aggregateBaseBarsUpToCursor(
        springBars,
        'H1',
        springBars[springBars.length - 1].time,
      );
      expect(springH1).toHaveLength(6);
      for (let i = 1; i < springH1.length; i += 1) {
        expect(springH1[i].time - springH1[i - 1].time).toBe(3600);
      }

      // US Fall Back 2025-11-02 06:00 UTC -> 6 hours of continuous M1 bars across 03:00..08:59 UTC
      const fallBars = generateM1Series('2025-11-02T03:00:00Z', 360);
      const fallH1 = aggregateBaseBarsUpToCursor(
        fallBars,
        'H1',
        fallBars[fallBars.length - 1].time,
      );
      expect(fallH1).toHaveLength(6);
      for (let i = 1; i < fallH1.length; i += 1) {
        expect(fallH1[i].time - fallH1[i - 1].time).toBe(3600);
      }
    });

    it('handles weekend market gaps cleanly without synthesizing phantom bars', () => {
      const fridayBars = generateM1Series('2025-01-10T21:55:00Z', 5, 1.05);
      const sundayBars = generateM1Series('2025-01-12T22:00:00Z', 5, 1.06);
      const combined = [...fridayBars, ...sundayBars];
      const cursorSec = sundayBars[sundayBars.length - 1].time;

      const m5 = aggregateBaseBarsUpToCursor(combined, 'M5', cursorSec);
      expect(m5).toHaveLength(2);
      expect(m5[0].time).toBe(utcSec('2025-01-10T21:55:00Z'));
      expect(m5[0].open).toBe(fridayBars[0].open);
      expect(m5[0].close).toBe(fridayBars[4].close);
      expect(m5[1].time).toBe(utcSec('2025-01-12T22:00:00Z'));
      expect(m5[1].open).toBe(sundayBars[0].open);
      expect(m5[1].close).toBe(sundayBars[4].close);
    });
  });

  describe('clampCandlesToCursor (zero future leak)', () => {
    it('drops every bar strictly after cursorSec, deduplicates, sorts, and honors countBack', () => {
      const bars: Candle[] = [
        makeBar(300, 3, 4, 2, 3.5),
        makeBar(100, 1, 2, 0.5, 1.5),
        makeBar(500, 5, 6, 4, 5.5), // future -> must never leak
        makeBar(200, 2, 3, 1, 2.5),
        makeBar(200, 2.1, 3.1, 1.1, 2.6), // duplicate -> latest wins
        makeBar(400, 4, 5, 3, 4.5), // future -> must never leak
        makeBar(150, Number.NaN, 2, 1, 1.5), // corrupt -> dropped
      ];

      const clampedAll = clampCandlesToCursor(bars, 300);
      expect(clampedAll.map((b) => b.time)).toEqual([100, 200, 300]);
      expect(clampedAll[1].close).toBe(2.6);
      expect(clampedAll.every((b) => b.time <= 300)).toBe(true);

      const clampedBack2 = clampCandlesToCursor(bars, 300, 2);
      expect(clampedBack2.map((b) => b.time)).toEqual([200, 300]);
    });

    it('returns empty array for non-finite cursor or empty input', () => {
      expect(clampCandlesToCursor([], 1000)).toEqual([]);
      expect(clampCandlesToCursor([makeBar(100, 1, 2, 0.5, 1.5)], Number.NaN)).toEqual([]);
    });
  });

  describe('applyIncrementalBaseBars', () => {
    it('matches full aggregateBaseBarsUpToCursor step-by-step across forming and rolled-over candles', () => {
      const m1Bars = generateM1Series('2025-01-15T10:00:00Z', 15);
      // Seed with first 3 M1 bars (10:00..10:02)
      let cursor = m1Bars[2].time;
      let chartBars = aggregateBaseBarsUpToCursor(m1Bars, 'M5', cursor);
      expect(chartBars).toHaveLength(1);
      expect(chartBars[0].closed).toBe(false);

      // Step 1: add 10:03, 10:04 -> still updating 10:00 M5 candle
      cursor = m1Bars[4].time;
      const step1 = applyIncrementalBaseBars(chartBars, m1Bars.slice(3, 5), 'M5', cursor);
      expect(step1.appended).toBe(false);
      expect(step1.changedBars).toHaveLength(1);
      expect(step1.candles).toEqual(aggregateBaseBarsUpToCursor(m1Bars, 'M5', cursor));
      chartBars = step1.candles;

      // Step 2: add 10:05, 10:06 (plus a future bar 10:12 that must be clamped out!)
      cursor = m1Bars[6].time;
      const step2 = applyIncrementalBaseBars(
        chartBars,
        [...m1Bars.slice(5, 7), m1Bars[12]],
        'M5',
        cursor,
      );
      expect(step2.appended).toBe(true);
      expect(step2.candles).toHaveLength(2);
      expect(step2.candles[0].closed).toBe(true);
      expect(step2.candles[1].closed).toBe(false);
      expect(step2.candles).toEqual(aggregateBaseBarsUpToCursor(m1Bars, 'M5', cursor));
    });
  });

  describe('update intervals & timeframe support', () => {
    it('computes valid single-chart and multi-chart common-divisor intervals and forces D1 on W1/MN', () => {
      expect(getSupportedUpdateIntervals(['M1'])).toEqual(['auto', 'M1']);
      expect(getSupportedUpdateIntervals(['M5'])).toEqual(['auto', 'M1', 'M5']);
      expect(getSupportedUpdateIntervals(['M15'])).toEqual(['auto', 'M1', 'M3', 'M5', 'M15']);
      expect(getSupportedUpdateIntervals(['H1'])).toEqual(['auto', 'M1', 'M3', 'M5', 'M15', 'M30', 'H1']);
      expect(getSupportedUpdateIntervals(['D1'])).toEqual(['auto', 'M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1']);

      // Multi-chart common divisors: M5 & M15 share M1 and M5 (M3 does NOT divide M5)
      expect(getSupportedUpdateIntervals(['M5', 'M15'])).toEqual(['auto', 'M1', 'M5']);
      expect(getSupportedUpdateIntervals(['M15', 'H1'])).toEqual(['auto', 'M1', 'M3', 'M5', 'M15']);

      // W1 and MN play strictly in D1 steps
      expect(getSupportedUpdateIntervals(['W1'])).toEqual(['D1']);
      expect(getSupportedUpdateIntervals(['MN'])).toEqual(['D1']);
      expect(getSupportedUpdateIntervals(['H1', 'W1'])).toEqual(['D1']);
      expect(getSupportedUpdateIntervals(['M15', 'MN'])).toEqual(['D1']);

      expect(getReplayBaseTimeframe('M15')).toBe('M1');
      expect(getReplayBaseTimeframe('D1')).toBe('M1');
      expect(getReplayBaseTimeframe('W1')).toBe('D1');
      expect(getReplayBaseTimeframe('MN')).toBe('D1');

      expect(resolveUpdateIntervalSeconds('auto', 'H1')).toBe(3600);
      expect(resolveUpdateIntervalSeconds('M5', 'H1')).toBe(300);
      expect(resolveUpdateIntervalSeconds('H4', 'H1')).toBe(3600); // invalid > chart falls back to chartSec
      expect(resolveUpdateIntervalSeconds('M1', 'W1')).toBe(86_400);
      expect(formatUpdateIntervalLabel('auto', 'H1')).toBe('1h');
      expect(formatUpdateIntervalLabel('M5', 'H1')).toBe('5m');
      expect(formatUpdateIntervalLabel('auto', 'W1')).toBe('1D');
    });
  });

  describe('unsupported chart types, resolutions, and spread/formula symbols', () => {
    it('accepts standard time-based chart types and rejects non-time chart types', () => {
      for (const ct of ['candlestick', 'bar', 'line', 'area', 'hollow_candlestick', 'heikin_ashi']) {
        expect(isChartTypeSupportedForReplay(ct)).toBe(true);
      }
      for (const ct of ['renko', 'kagi', 'point_and_figure', 'pnf', 'line_break', 'range', '', null, undefined]) {
        expect(isChartTypeSupportedForReplay(ct)).toBe(false);
      }
    });

    it('rejects spread and formula symbols and accepts normal broker symbols', () => {
      for (const sym of ['EURUSD', 'XAUUSD', 'US30.cash', 'BTC_USD', 'DE40#']) {
        expect(isSymbolSupportedForReplay(sym)).toBe(true);
      }
      for (const sym of ['AAPL/MSFT', 'XAUUSD-XAGUSD', '100*EURUSD', 'EURUSD+GBPUSD', 'EUR USD', '', null, undefined]) {
        expect(isSymbolSupportedForReplay(sym)).toBe(false);
      }
    });

    it('validates timeframes and returns human-readable unsupported reasons', () => {
      expect(isTimeframeSupportedForReplay('H1')).toBe(true);
      expect(isTimeframeSupportedForReplay('S10')).toBe(false);
      expect(isTimeframeSupportedForReplay(null)).toBe(false);

      expect(getReplayUnsupportedReason({ symbol: 'EURUSD', chartType: 'candlestick', timeframe: 'H1' })).toBeNull();
      expect(getReplayUnsupportedReason({ symbol: 'AAPL/MSFT', chartType: 'candlestick', timeframe: 'H1' }))
        .toContain('spread or formula');
      expect(getReplayUnsupportedReason({ symbol: 'EURUSD', chartType: 'renko', timeframe: 'H1' }))
        .toContain('chart type');
      expect(getReplayUnsupportedReason({ symbol: 'EURUSD', chartType: 'candlestick', timeframe: '1S' }))
        .toContain('resolution');
    });
  });
});
