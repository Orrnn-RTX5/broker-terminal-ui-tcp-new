import { describe, expect, it } from 'vitest';
import {
  getDefaultPeriodSeparatorInterval,
  getPeriodSeparators,
  getPeriodSeparatorTimeframeSeconds,
  isPeriodSeparatorIntervalValidForTimeframe,
  resolveEffectivePeriodSeparatorInterval,
  type PeriodSeparatorCandle,
} from './periodSeparators';

const utcSeconds = (year: number, month: number, day: number, hour = 0, minute = 0) =>
  Date.UTC(year, month - 1, day, hour, minute) / 1000;

const candle = (time: number): PeriodSeparatorCandle => ({ time });

describe('periodSeparators', () => {
  it('parses supported separator timeframes', () => {
    expect(getPeriodSeparatorTimeframeSeconds('M1')).toBe(60);
    expect(getPeriodSeparatorTimeframeSeconds('H4')).toBe(4 * 60 * 60);
    expect(getPeriodSeparatorTimeframeSeconds('D1')).toBe(24 * 60 * 60);
    expect(getPeriodSeparatorTimeframeSeconds('unknown')).toBeNull();
  });

  it('adds day separators for intraday timeframes when broker date changes', () => {
    const candles = [
      candle(utcSeconds(2026, 6, 27, 23, 45)),
      candle(utcSeconds(2026, 6, 28, 0, 0)),
    ];

    expect(getPeriodSeparators(candles, 'M15')).toEqual([
      { time: candles[1].time, index: 1, type: 'day' },
    ]);
  });

  it('adds daily separators on H1 and weekly separators on H4', () => {
    const h1Candles = [
      candle(utcSeconds(2026, 6, 27, 23, 0)),
      candle(utcSeconds(2026, 6, 28, 0, 0)),
    ];
    const h4Candles = [
      candle(utcSeconds(2026, 6, 27, 20, 0)),
      candle(utcSeconds(2026, 6, 28, 0, 0)),
    ];

    expect(getPeriodSeparators(h1Candles, 'H1')).toEqual([
      { time: h1Candles[1].time, index: 1, type: 'day' },
    ]);
    expect(getPeriodSeparators(h4Candles, 'H4')).toEqual([]);
    const monday = candle(utcSeconds(2026, 6, 29));
    expect(getPeriodSeparators([...h4Candles, monday], 'H4')).toEqual([
      { time: monday.time, index: 2, type: 'week' },
    ]);
  });

  it('keeps H4 weeks continuous across a year change and uses broker Monday', () => {
    const sameWeek = [candle(utcSeconds(2026, 12, 31, 20)), candle(utcSeconds(2027, 1, 1))];
    expect(getPeriodSeparators(sameWeek, 'H4')).toEqual([]);
    const candles = [candle(utcSeconds(2027, 1, 3, 18)), candle(utcSeconds(2027, 1, 3, 22))];
    expect(getPeriodSeparators(candles, 'H4')).toEqual([]);
    expect(getPeriodSeparators(candles, 'H4', 2 * 60 * 60)).toEqual([
      { time: candles[1].time, index: 1, type: 'week' },
    ]);
  });

  it('adds month separators for D1 only when broker month changes', () => {
    const candles = [
      candle(utcSeconds(2026, 6, 30)),
      candle(utcSeconds(2026, 7, 1)),
    ];

    expect(getPeriodSeparators(candles, 'D1')).toEqual([
      { time: candles[1].time, index: 1, type: 'month' },
    ]);
  });

  it('adds year separators for W1 and MN only when broker year changes', () => {
    const w1Candles = [
      candle(utcSeconds(2026, 12, 28)),
      candle(utcSeconds(2027, 1, 4)),
    ];
    const mnCandles = [
      candle(utcSeconds(2026, 12, 1)),
      candle(utcSeconds(2027, 1, 1)),
    ];

    expect(getPeriodSeparators(w1Candles, 'W1')).toEqual([
      { time: w1Candles[1].time, index: 1, type: 'year' },
    ]);
    expect(getPeriodSeparators(mnCandles, 'MN')).toEqual([
      { time: mnCandles[1].time, index: 1, type: 'year' },
    ]);
  });

  it('uses session_gap priority over normal period changes', () => {
    const candles = [
      candle(utcSeconds(2026, 6, 26, 21, 0)),
      candle(utcSeconds(2026, 6, 28, 21, 0)),
    ];

    expect(getPeriodSeparators(candles, 'M1')).toEqual([
      { time: candles[1].time, index: 1, type: 'session_gap' },
    ]);
  });

  it('adds a session gap at weekend reopen and a normal day separator at the next midnight', () => {
    const candles = [
      candle(utcSeconds(2026, 6, 26, 22, 0)),
      candle(utcSeconds(2026, 6, 28, 23, 0)),
      candle(utcSeconds(2026, 6, 29, 0, 0)),
    ];

    expect(getPeriodSeparators(candles, 'H1')).toEqual([
      { time: candles[1].time, index: 1, type: 'session_gap' },
      { time: candles[2].time, index: 2, type: 'day' },
    ]);
  });

  it('requires at least twelve hours before emitting intraday session gaps', () => {
    const sparseM5Candles = [
      candle(utcSeconds(2026, 6, 27, 10, 0)),
      candle(utcSeconds(2026, 6, 27, 11, 0)),
      candle(utcSeconds(2026, 6, 27, 12, 0)),
    ];
    const twelveHourGapCandles = [
      candle(utcSeconds(2026, 6, 27, 0, 0)),
      candle(utcSeconds(2026, 6, 27, 12, 0)),
    ];

    expect(getPeriodSeparators(sparseM5Candles, 'M5')).toEqual([]);
    expect(getPeriodSeparators(twelveHourGapCandles, 'M5')).toEqual([
      { time: twelveHourGapCandles[1].time, index: 1, type: 'session_gap' },
    ]);
  });

  it('does not emit session gaps for D1 even across multi-day gaps', () => {
    const candles = [
      candle(utcSeconds(2026, 6, 26)),
      candle(utcSeconds(2026, 6, 30)),
    ];

    expect(getPeriodSeparators(candles, 'D1')).toEqual([]);
  });

  it('does not add H4 separators for gaps within the same broker week', () => {
    const exactThreeBarGap = [
      candle(utcSeconds(2026, 6, 27, 0, 0)),
      candle(utcSeconds(2026, 6, 27, 12, 0)),
    ];
    const overThreeBarGap = [
      candle(utcSeconds(2026, 6, 27, 0, 0)),
      candle(utcSeconds(2026, 6, 27, 16, 0)),
    ];

    expect(getPeriodSeparators(exactThreeBarGap, 'H4')).toEqual([]);
    expect(getPeriodSeparators(overThreeBarGap, 'H4')).toEqual([]);
  });

  it('does not add separators for normal consecutive candles inside the same period', () => {
    const candles = [
      candle(utcSeconds(2026, 6, 27, 14, 0)),
      candle(utcSeconds(2026, 6, 27, 14, 5)),
      candle(utcSeconds(2026, 6, 27, 14, 10)),
    ];

    expect(getPeriodSeparators(candles, 'M5')).toEqual([]);
  });

  it('uses broker offset with UTC getters instead of local timezone', () => {
    const candles = [
      candle(utcSeconds(2026, 6, 27, 21, 59)),
      candle(utcSeconds(2026, 6, 27, 22, 0)),
    ];

    expect(getPeriodSeparators(candles, 'M1')).toEqual([]);
    expect(getPeriodSeparators(candles, 'M1', 2 * 60 * 60)).toEqual([
      { time: candles[1].time, index: 1, type: 'day' },
    ]);
  });

  it('supports per-candle offset resolvers for displayed timezone alignment and avoids IST weekend double-lines', () => {
    const istOffset = () => 5.5 * 60 * 60;
    const m15Candles = [
      candle(utcSeconds(2026, 11, 30, 18, 15)), // 30 Nov 23:45 IST
      candle(utcSeconds(2026, 11, 30, 18, 30)), // 1 Dec 00:00 IST
      candle(utcSeconds(2026, 12, 1, 0, 0)),    // 1 Dec 05:30 IST
    ];
    expect(getPeriodSeparators(m15Candles, 'M15', istOffset)).toEqual([
      { time: m15Candles[1].time, index: 1, type: 'day' },
    ]);

    const h1WeekendCandles = [
      candle(utcSeconds(2026, 11, 27, 21, 0)),  // Fri close (28 Nov 02:30 IST)
      candle(utcSeconds(2026, 11, 29, 22, 0)),  // Sun reopen (30 Nov 03:30 IST)
      candle(utcSeconds(2026, 11, 29, 23, 0)),  // 30 Nov 04:30 IST
      candle(utcSeconds(2026, 11, 30, 0, 0)),   // 30 Nov 05:30 IST — same IST date, no duplicate line
      candle(utcSeconds(2026, 11, 30, 6, 0)),   // 30 Nov 11:30 IST
      candle(utcSeconds(2026, 11, 30, 12, 0)),  // 30 Nov 17:30 IST
      candle(utcSeconds(2026, 11, 30, 18, 0)),  // 30 Nov 23:30 IST
      candle(utcSeconds(2026, 11, 30, 19, 0)),  // 1 Dec 00:30 IST — next day
    ];
    expect(getPeriodSeparators(h1WeekendCandles, 'H1', istOffset)).toEqual([
      { time: h1WeekendCandles[1].time, index: 1, type: 'session_gap' },
      { time: h1WeekendCandles[7].time, index: 7, type: 'day' },
    ]);

    const h4WeekCandles = [
      candle(utcSeconds(2026, 11, 27, 20, 0)),  // Fri close (Sat 01:30 IST)
      candle(utcSeconds(2026, 11, 29, 20, 0)),  // Sun open (Mon 01:30 IST)
      candle(utcSeconds(2026, 11, 30, 0, 0)),   // Mon 05:30 IST
    ];
    expect(getPeriodSeparators(h4WeekCandles, 'H4', istOffset)).toEqual([
      { time: h4WeekCandles[1].time, index: 1, type: 'week' },
    ]);
  });

  it('validates interval options per timeframe and steps up invalid selections cleanly', () => {
    expect(getDefaultPeriodSeparatorInterval('M1')).toBe('day');
    expect(getDefaultPeriodSeparatorInterval('H4')).toBe('week');
    expect(getDefaultPeriodSeparatorInterval('D1')).toBe('month');
    expect(getDefaultPeriodSeparatorInterval('W1')).toBe('year');
    expect(getDefaultPeriodSeparatorInterval('MN')).toBe('year');

    expect(isPeriodSeparatorIntervalValidForTimeframe('hour', 'M1')).toBe(true);
    expect(isPeriodSeparatorIntervalValidForTimeframe('hour', 'M30')).toBe(true);
    expect(isPeriodSeparatorIntervalValidForTimeframe('hour', 'H1')).toBe(false);
    expect(isPeriodSeparatorIntervalValidForTimeframe('day', 'H4')).toBe(true);
    expect(isPeriodSeparatorIntervalValidForTimeframe('day', 'D1')).toBe(false);
    expect(isPeriodSeparatorIntervalValidForTimeframe('week', 'D1')).toBe(true);
    expect(isPeriodSeparatorIntervalValidForTimeframe('week', 'W1')).toBe(false);
    expect(isPeriodSeparatorIntervalValidForTimeframe('month', 'W1')).toBe(true);
    expect(isPeriodSeparatorIntervalValidForTimeframe('month', 'MN')).toBe(false);
    expect(isPeriodSeparatorIntervalValidForTimeframe('year', 'MN')).toBe(true);

    expect(resolveEffectivePeriodSeparatorInterval('auto', 'H4')).toBe('week');
    expect(resolveEffectivePeriodSeparatorInterval('hour', 'H1')).toBe('day');
    expect(resolveEffectivePeriodSeparatorInterval('day', 'D1')).toBe('week');
    expect(resolveEffectivePeriodSeparatorInterval('week', 'W1')).toBe('month');
    expect(resolveEffectivePeriodSeparatorInterval('month', 'MN')).toBe('year');
  });

  it('supports explicit Every Hour, Every Day on H4, Every Week on H1/D1, and Every Month on W1', () => {
    const m15Candles = [
      candle(utcSeconds(2026, 6, 27, 10, 45)),
      candle(utcSeconds(2026, 6, 27, 11, 0)),
      candle(utcSeconds(2026, 6, 27, 11, 15)),
    ];
    expect(getPeriodSeparators(m15Candles, 'M15', 0, 'hour')).toEqual([
      { time: m15Candles[1].time, index: 1, type: 'hour' },
    ]);

    const h4Candles = [
      candle(utcSeconds(2026, 6, 27, 20, 0)),
      candle(utcSeconds(2026, 6, 28, 0, 0)),
    ];
    expect(getPeriodSeparators(h4Candles, 'H4', 0, 'day')).toEqual([
      { time: h4Candles[1].time, index: 1, type: 'day' },
    ]);

    const h1Candles = [
      candle(utcSeconds(2026, 6, 26, 21, 0)),
      candle(utcSeconds(2026, 6, 28, 22, 0)),
      candle(utcSeconds(2026, 6, 29, 0, 0)),
    ];
    // Explicit 'week' on H1 omits weekend session_gap and emits only the Monday week boundary
    expect(getPeriodSeparators(h1Candles, 'H1', 0, 'week')).toEqual([
      { time: h1Candles[2].time, index: 2, type: 'week' },
    ]);

    // Selecting 'day' on D1 steps up cleanly to 'week'
    const d1Candles = [
      candle(utcSeconds(2026, 6, 28)), // Sunday
      candle(utcSeconds(2026, 6, 29)), // Monday
      candle(utcSeconds(2026, 6, 30)), // Tuesday
    ];
    expect(getPeriodSeparators(d1Candles, 'D1', 0, 'day')).toEqual([
      { time: d1Candles[1].time, index: 1, type: 'week' },
    ]);

    const w1Candles = [
      candle(utcSeconds(2026, 6, 29)),
      candle(utcSeconds(2026, 7, 6)),
    ];
    expect(getPeriodSeparators(w1Candles, 'W1', 0, 'month')).toEqual([
      { time: w1Candles[1].time, index: 1, type: 'month' },
    ]);
  });
});
