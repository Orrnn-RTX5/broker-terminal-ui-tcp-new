import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../../types/chart';
import {
  registerDailyChangePriceModes,
  resetDailyChangePriceModeRegistryForTests,
} from '../../../services/dailyChangePriceModeRegistry';
import {
  commitBrokerAccountSessionScope,
} from '../../../services/brokerSession';
import { useAppStore, type Account, type Tick } from '../../../store/useAppStore';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import {
  DEFAULT_REPLAY_INITIAL_BALANCE,
  DEFAULT_REPLAY_LEVERAGE,
  DEFAULT_REPLAY_SPREAD_POINTS,
  SimulatedReplayBroker,
} from '../simulatedBroker';
import {
  createDefaultReplayOverrides,
  resolveReplaySymbolSnapshot,
} from '../symbolSnapshotResolver';
import type { ReplaySymbolSnapshot } from '../types';

const makeSnapshot = (
  overrides: Partial<ReplaySymbolSnapshot> = {},
): ReplaySymbolSnapshot => ({
  symbol: 'EURUSD',
  digits: 5,
  tickSize: 0.00001,
  contractSize: 100_000,
  minVolume: 0.01,
  maxVolume: 100,
  volumeStep: 0.01,
  stopsLevel: 0,
  spreadPoints: 10, // 0.00010 on 5-digit EURUSD
  commissionPerLot: 0,
  leverage: 100,
  accountCurrency: 'USD',
  lotDivisor: 1,
  ...overrides,
});

const makeCandle = (
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 100,
): Candle => ({
  time,
  open,
  high,
  low,
  close,
  volume,
});

const makeTick = (
  symbol: string,
  bid: number,
  ask: number,
  digits = 5,
): Tick => ({
  symbol,
  bid,
  ask,
  spread: Number((ask - bid).toFixed(digits)),
  timestamp: 1_700_000_000_000,
  digits,
});

const makeAccount = (overrides: Partial<Account> = {}): Account => ({
  balance: 25_000,
  equity: 25_000,
  margin: 0,
  freeMargin: 25_000,
  unrealizedPL: 0,
  marginLevel: 0,
  currency: 'USD',
  leverage: 200,
  ...overrides,
});

describe('SimulatedReplayBroker', () => {
  describe('defaults, spec inheritance, and optional overrides', () => {
    it('initializes with default $10,000 balance and inherits snapshot leverage/spread/commission', () => {
      const snapshot = makeSnapshot({
        spreadPoints: 18,
        leverage: 200,
        commissionPerLot: 7,
      });
      const broker = new SimulatedReplayBroker(snapshot);

      expect(broker.getOverrides()).toEqual({
        initialBalance: DEFAULT_REPLAY_INITIAL_BALANCE,
        leverageOverride: null,
        spreadPointsOverride: null,
        commissionPerLotOverride: null,
      });
      expect(broker.getEffectiveSpreadPoints()).toBe(18);
      expect(broker.getEffectiveLeverage()).toBe(200);
      expect(broker.getEffectiveCommissionPerLot()).toBe(7);

      const metrics = broker.getMetrics();
      expect(metrics.initialBalance).toBe(10_000);
      expect(metrics.balance).toBe(10_000);
      expect(metrics.equity).toBe(10_000);
      expect(metrics.margin).toBe(0);
      expect(metrics.freeMargin).toBe(10_000);
      expect(metrics.marginLevel).toBeNull();
      expect(metrics.peakEquity).toBe(10_000);
      expect(metrics.maxDrawdown).toBe(0);
      expect(metrics.maxDrawdownPercent).toBe(0);
    });

    it('applies optional leverage, spread, commission, and initialBalance overrides', () => {
      const snapshot = makeSnapshot({
        spreadPoints: 20,
        leverage: 100,
        commissionPerLot: 6,
      });
      const broker = new SimulatedReplayBroker(snapshot, {
        initialBalance: 25_000,
        leverageOverride: 500,
        spreadPointsOverride: 5,
        commissionPerLotOverride: 3.5,
      });

      expect(broker.getEffectiveSpreadPoints()).toBe(5);
      expect(broker.getEffectiveLeverage()).toBe(500);
      expect(broker.getEffectiveCommissionPerLot()).toBe(3.5);
      expect(broker.getMetrics().balance).toBe(25_000);

      // Update overrides before any trade resets balance & refreshes quote ask
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));
      expect(broker.getQuote()?.ask).toBe(1.10005);

      broker.updateOverrides({
        initialBalance: 50_000,
        spreadPointsOverride: null, // revert to inherited 20 pts
        leverageOverride: null, // revert to inherited 100
        commissionPerLotOverride: 0,
      });

      expect(broker.getEffectiveSpreadPoints()).toBe(20);
      expect(broker.getEffectiveLeverage()).toBe(100);
      expect(broker.getEffectiveCommissionPerLot()).toBe(0);
      expect(broker.getQuote()?.ask).toBe(1.1002);
      expect(broker.getMetrics().balance).toBe(50_000);
      expect(broker.getMetrics().peakEquity).toBe(50_000);
    });

    it('recalculates open position margin immediately on leverage override and preserves active balance when initialBalance changes after trading', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ leverage: 100, spreadPoints: 0 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      broker.placeMarketOrder({ side: 'BUY', volume: 1, isPlaying: true });
      expect(broker.getPositions()[0].margin).toBe(1_100);

      broker.updateOverrides({ leverageOverride: 200, initialBalance: 20_000 });
      expect(broker.getPositions()[0].margin).toBe(550);
      // Balance stays 10,000 while activity exists (not silently wiped mid-session)
      expect(broker.getMetrics().balance).toBe(10_000);

      // Explicit resetAccount applies new balance and clears positions/history
      broker.resetAccount({ initialBalance: 15_000 });
      expect(broker.getPositions()).toHaveLength(0);
      expect(broker.getPendingOrders()).toHaveLength(0);
      expect(broker.getClosedTrades()).toHaveLength(0);
      expect(broker.getMetrics().balance).toBe(15_000);
    });
  });

  describe('paused trading support and optional only-while-playing rule', () => {
    it('allows manual order placement, modification, close, and cancellation while paused by default (TradingView parity)', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 10 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      const position = broker.placeMarketOrder({
        side: 'BUY',
        volume: 0.1,
        isPlaying: false,
      });
      expect(broker.getPositions()).toHaveLength(1);

      const modified = broker.modifyPosition(position.id, {
        sl: 1.09,
        tp: 1.12,
        isPlaying: false,
      });
      expect(modified.sl).toBe(1.09);
      expect(modified.tp).toBe(1.12);

      const pending = broker.placePendingOrder({
        type: 'BUY_LIMIT',
        volume: 0.1,
        price: 1.095,
        isPlaying: false,
      });
      expect(broker.getPendingOrders()).toHaveLength(1);

      broker.modifyPendingOrder(pending.id, { price: 1.094, isPlaying: false });
      expect(broker.getPendingOrders()[0].price).toBe(1.094);

      expect(broker.cancelPendingOrder(pending.id, { isPlaying: false })).toBe(true);
      expect(broker.getPendingOrders()).toHaveLength(0);

      broker.closePosition(position.id, { isPlaying: false });
      expect(broker.getPositions()).toHaveLength(0);
      expect(broker.getClosedTrades()).toHaveLength(1);
    });

    it('rejects manual order placement, modification, close, and cancellation when allowTradingWhilePaused is disabled', () => {
      __setBarReplayFlagOverridesForTests({ allowTradingWhilePaused: false });
      try {
        const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 10 }));
        broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

        const pausedMessage = 'Simulated trading is only available while replay is playing';

        expect(() => broker.placeMarketOrder({
          side: 'BUY',
          volume: 0.1,
          isPlaying: false,
        })).toThrow(pausedMessage);

        expect(() => broker.placePendingOrder({
          type: 'BUY_LIMIT',
          volume: 0.1,
          price: 1.095,
          isPlaying: false,
        })).toThrow(pausedMessage);

        // Open while playing, then attempt manual mutations while paused
        const position = broker.placeMarketOrder({
          side: 'BUY',
          volume: 0.1,
          isPlaying: true,
        });
        const pending = broker.placePendingOrder({
          type: 'BUY_LIMIT',
          volume: 0.1,
          price: 1.095,
          isPlaying: true,
        });

        expect(() => broker.modifyPosition(position.id, {
          sl: 1.09,
          isPlaying: false,
        })).toThrow(pausedMessage);

        expect(() => broker.closePosition(position.id, {
          isPlaying: false,
        })).toThrow(pausedMessage);

        expect(() => broker.closeAllPositions({
          isPlaying: false,
        })).toThrow(pausedMessage);

        expect(() => broker.modifyPendingOrder(pending.id, {
          price: 1.094,
          isPlaying: false,
        })).toThrow(pausedMessage);

        expect(() => broker.cancelPendingOrder(pending.id, {
          isPlaying: false,
        })).toThrow(pausedMessage);

        // Session-end cleanup IS allowed while paused
        const closedOnExit = broker.closeAllPositions({
          isPlaying: false,
          reason: 'session_end',
        });
        expect(closedOnExit).toHaveLength(1);
        expect(closedOnExit[0].closeReason).toBe('session_end');
      } finally {
        __setBarReplayFlagOverridesForTests(null);
      }
    });
  });

  describe('market orders, spread, commission, margin, and volume constraints', () => {
    it('fills BUY at ask and SELL at bid, debits opening commission from balance, and values floating spread cost', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({
        spreadPoints: 10, // 0.00010
        commissionPerLot: 7,
        leverage: 100,
      }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      const buyPos = broker.placeMarketOrder({
        side: 'BUY',
        volume: 1,
        isPlaying: true,
      });

      expect(buyPos.openPrice).toBe(1.1001);
      expect(buyPos.currentPrice).toBe(1.1);
      expect(buyPos.commission).toBe(7);
      expect(buyPos.unrealizedPnL).toBe(-10); // -0.00010 * 100,000
      expect(buyPos.margin).toBe(1_100.1); // (1 * 100,000 * 1.1001) / 100

      let metrics = broker.getMetrics();
      expect(metrics.balance).toBe(9_993); // 10,000 - $7 opening commission
      expect(metrics.floatingPnL).toBe(-10);
      expect(metrics.equity).toBe(9_983);
      expect(metrics.margin).toBe(1_100.1);
      expect(metrics.freeMargin).toBe(8_882.9);

      const sellPos = broker.placeMarketOrder({
        side: 'SELL',
        volume: 0.5,
        isPlaying: true,
      });
      expect(sellPos.openPrice).toBe(1.1);
      expect(sellPos.currentPrice).toBe(1.1001);
      expect(sellPos.commission).toBe(3.5);
      expect(sellPos.unrealizedPnL).toBe(-5); // -0.00010 * 50,000

      metrics = broker.getMetrics();
      expect(metrics.balance).toBe(9_989.5); // 9,993 - 3.5
      expect(metrics.floatingPnL).toBe(-15);
      expect(metrics.equity).toBe(9_974.5);
    });

    it('rejects orders when free margin is insufficient', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({
        leverage: 10,
        spreadPoints: 0,
      }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      // 1.00 lot at 1.1000 with 1:10 leverage requires $11,000 margin > $10,000 freeMargin
      expect(() => broker.placeMarketOrder({
        side: 'BUY',
        volume: 1,
        isPlaying: true,
      })).toThrow(/Insufficient free margin/i);
      expect(broker.getPositions()).toHaveLength(0);
    });

    it('enforces volume min, max, and step normalization', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({
        minVolume: 0.1,
        maxVolume: 5,
        volumeStep: 0.05,
        spreadPoints: 0,
      }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      expect(() => broker.placeMarketOrder({
        side: 'BUY',
        volume: 0,
        isPlaying: true,
      })).toThrow(/positive/i);

      expect(() => broker.placeMarketOrder({
        side: 'BUY',
        volume: 0.05,
        isPlaying: true,
      })).toThrow(/below minimum/i);

      expect(() => broker.placeMarketOrder({
        side: 'BUY',
        volume: 6,
        isPlaying: true,
      })).toThrow(/exceeds maximum/i);

      // 0.13 snaps to nearest 0.05 step -> 0.15
      const pos = broker.placeMarketOrder({
        side: 'BUY',
        volume: 0.13,
        isPlaying: true,
      });
      expect(pos.volume).toBe(0.15);
    });

    it('rejects market orders before price has been seeded', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot());
      expect(() => broker.placeMarketOrder({
        side: 'BUY',
        volume: 0.01,
        isPlaying: true,
      })).toThrow(/No replay price/i);
    });
  });

  describe('pending orders: touch fills, gap fills, modify, cancel', () => {
    it('fills BUY_LIMIT at limit price on ask touch and at askOpen on gap down', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({
        spreadPoints: 10, // 0.00010
        commissionPerLot: 5,
      }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.105, 1.106, 1.104, 1.105));

      broker.placePendingOrder({
        type: 'BUY_LIMIT',
        volume: 1,
        price: 1.1001,
        sl: 1.095,
        tp: 1.11,
        isPlaying: true,
      });

      // Bar low is 1.10005 -> askLow = 1.10015 > 1.1001 -> does NOT fill
      let result = broker.syncFromBar(makeCandle(1_700_000_060, 1.105, 1.1055, 1.10005, 1.102));
      expect(result.filledOrders).toHaveLength(0);
      expect(broker.getPendingOrders()).toHaveLength(1);

      // Bar low is 1.10000 -> askLow = 1.10010 <= 1.10010 -> fills exactly at 1.10010
      result = broker.syncFromBar(makeCandle(1_700_000_120, 1.102, 1.103, 1.1, 1.1025));
      expect(result.filledOrders).toHaveLength(1);
      expect(broker.getPendingOrders()).toHaveLength(0);
      expect(broker.getPositions()).toHaveLength(1);
      expect(broker.getPositions()[0].openPrice).toBe(1.1001);
      expect(broker.getPositions()[0].commission).toBe(5);
      expect(broker.getMetrics().balance).toBe(9_995);

      // Place second BUY_LIMIT and gap open below limit price
      broker.placePendingOrder({
        type: 'BUY_LIMIT',
        volume: 0.5,
        price: 1.099,
        isPlaying: true,
      });
      // Gap open bid = 1.09700 -> askOpen = 1.09710 <= 1.09900 -> fills at askOpen (1.09710)
      result = broker.syncFromBar(makeCandle(1_700_000_180, 1.097, 1.0995, 1.0965, 1.098));
      expect(result.filledOrders).toHaveLength(1);
      expect(broker.getPositions()[1].openPrice).toBe(1.0971);
    });

    it('fills SELL_LIMIT at limit price on bid high touch and at bar.open on gap up', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 10 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      broker.placePendingOrder({
        type: 'SELL_LIMIT',
        volume: 0.5,
        price: 1.105,
        isPlaying: true,
      });

      // Exact touch at bar.high === 1.105
      let result = broker.syncFromBar(makeCandle(1_700_000_060, 1.101, 1.105, 1.1, 1.103));
      expect(result.filledOrders).toHaveLength(1);
      expect(broker.getPositions()[0].side).toBe('SELL');
      expect(broker.getPositions()[0].openPrice).toBe(1.105);

      // Gap open above limit price -> fills at bar.open
      broker.placePendingOrder({
        type: 'SELL_LIMIT',
        volume: 0.5,
        price: 1.108,
        isPlaying: true,
      });
      result = broker.syncFromBar(makeCandle(1_700_000_120, 1.11, 1.111, 1.107, 1.109));
      expect(result.filledOrders).toHaveLength(1);
      expect(broker.getPositions()[1].openPrice).toBe(1.11);
    });

    it('fills BUY_STOP on askHigh touch and askOpen gap up', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 10 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      broker.placePendingOrder({
        type: 'BUY_STOP',
        volume: 0.2,
        price: 1.1051,
        isPlaying: true,
      });

      // bar.high = 1.10500 -> askHigh = 1.10510 >= 1.10510 -> fills at 1.10510
      let result = broker.syncFromBar(makeCandle(1_700_000_060, 1.101, 1.105, 1.1, 1.104));
      expect(result.filledOrders).toHaveLength(1);
      expect(broker.getPositions()[0].openPrice).toBe(1.1051);

      // Gap open askOpen = 1.11010 >= 1.10800 -> fills at askOpen
      broker.placePendingOrder({
        type: 'BUY_STOP',
        volume: 0.2,
        price: 1.108,
        isPlaying: true,
      });
      result = broker.syncFromBar(makeCandle(1_700_000_120, 1.11, 1.112, 1.109, 1.111));
      expect(result.filledOrders).toHaveLength(1);
      expect(broker.getPositions()[1].openPrice).toBe(1.1101);
    });

    it('fills SELL_STOP on bar.low touch and bar.open gap down', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 10 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      broker.placePendingOrder({
        type: 'SELL_STOP',
        volume: 0.2,
        price: 1.095,
        isPlaying: true,
      });

      let result = broker.syncFromBar(makeCandle(1_700_000_060, 1.099, 1.1, 1.094, 1.096));
      expect(result.filledOrders).toHaveLength(1);
      expect(broker.getPositions()[0].openPrice).toBe(1.095);

      broker.placePendingOrder({
        type: 'SELL_STOP',
        volume: 0.2,
        price: 1.092,
        isPlaying: true,
      });
      result = broker.syncFromBar(makeCandle(1_700_000_120, 1.089, 1.091, 1.088, 1.09));
      expect(result.filledOrders).toHaveLength(1);
      expect(broker.getPositions()[1].openPrice).toBe(1.089);
    });

    it('supports modifying and canceling pending orders and ignores seedPrice fills', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 0 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      const order = broker.placePendingOrder({
        type: 'BUY_LIMIT',
        volume: 0.5,
        price: 1.095,
        sl: 1.09,
        tp: 1.11,
        isPlaying: true,
      });

      // seedPrice must NOT trigger pending fills even if bar covers price
      broker.seedPrice(makeCandle(1_700_000_060, 1.1, 1.12, 1.08, 1.1));
      expect(broker.getPendingOrders()).toHaveLength(1);
      expect(broker.getPositions()).toHaveLength(0);

      // Modify price & clear tp while keeping sl intact
      const modified = broker.modifyPendingOrder(order.id, {
        price: 1.094,
        tp: null,
        isPlaying: true,
      });
      expect(modified.price).toBe(1.094);
      expect(modified.sl).toBe(1.09);
      expect(modified.tp).toBeNull();

      expect(broker.cancelPendingOrder(order.id, { isPlaying: true })).toBe(true);
      expect(broker.cancelPendingOrder(order.id, { isPlaying: true })).toBe(false);
      expect(broker.getPendingOrders()).toHaveLength(0);
    });

    it('skips pending fill when free margin is insufficient and does not trigger SL/TP on the fill bar', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({
        spreadPoints: 0,
        leverage: 10,
      }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      // 1.00 lot at 1.09 requires $10,900 margin > $10,000 balance -> stays unfilled safely
      broker.placePendingOrder({
        type: 'BUY_LIMIT',
        volume: 1,
        price: 1.09,
        isPlaying: true,
      });
      // 0.10 lot at 1.095 requires $1,095 margin -> fills cleanly, and SL/TP is not checked on the fill bar itself
      broker.placePendingOrder({
        type: 'BUY_STOP',
        volume: 0.1,
        price: 1.101,
        sl: 1.099,
        tp: 1.105,
        isPlaying: true,
      });

      const res = broker.syncFromBar(makeCandle(1_700_000_060, 1.0995, 1.102, 1.088, 1.1015));
      expect(res.filledOrders).toHaveLength(1);
      expect(res.filledOrders[0].type).toBe('BUY_STOP');
      expect(res.closedBySlTp).toHaveLength(0);
      expect(broker.getPendingOrders()).toHaveLength(1);
      expect(broker.getPositions()).toHaveLength(1);
    });
  });

  describe('SL/TP evaluation and conservative same-bar tie-break', () => {
    it('triggers BUY SL on bar.low <= sl and BUY TP on bar.high >= tp', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 10 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      broker.placeMarketOrder({
        side: 'BUY',
        volume: 1,
        sl: 1.0981,
        tp: 1.1041,
        isPlaying: true,
      });

      // TP hit (openPrice = 1.1001, tp = 1.1041 -> +40 pips = +$400)
      let res = broker.syncFromBar(makeCandle(1_700_000_060, 1.101, 1.1045, 1.099, 1.103));
      expect(res.closedBySlTp).toHaveLength(1);
      expect(res.closedBySlTp[0].closeReason).toBe('tp');
      expect(res.closedBySlTp[0].closePrice).toBe(1.1041);
      expect(res.closedBySlTp[0].realizedPnL).toBe(400);
      expect(broker.getMetrics().balance).toBe(10_400);

      // Second BUY hits SL (openPrice = 1.1031, sl = 1.1011 -> -20 pips = -$200)
      broker.placeMarketOrder({
        side: 'BUY',
        volume: 1,
        sl: 1.1011,
        tp: 1.1081,
        isPlaying: true,
      });
      res = broker.syncFromBar(makeCandle(1_700_000_120, 1.103, 1.104, 1.1005, 1.102));
      expect(res.closedBySlTp).toHaveLength(1);
      expect(res.closedBySlTp[0].closeReason).toBe('sl');
      expect(res.closedBySlTp[0].closePrice).toBe(1.1011);
      expect(res.closedBySlTp[0].realizedPnL).toBe(-200);
      expect(broker.getMetrics().balance).toBe(10_200);
    });

    it('triggers SELL SL on askHigh >= sl and SELL TP on askLow <= tp (spread-aware)', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 20 })); // 0.00020
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      broker.placeMarketOrder({
        side: 'SELL',
        volume: 1,
        sl: 1.102,
        tp: 1.098,
        isPlaying: true,
      });

      // Bid low = 1.0979 -> askLow = 1.0981 > 1.0980 -> TP NOT hit yet!
      // Bid high = 1.1017 -> askHigh = 1.1019 < 1.1020 -> SL NOT hit yet!
      let res = broker.syncFromBar(makeCandle(1_700_000_060, 1.1, 1.1017, 1.0979, 1.099));
      expect(res.closedBySlTp).toHaveLength(0);

      // Bid low = 1.0978 -> askLow = 1.0980 <= 1.0980 -> TP HIT! (+20 pips = +$200)
      res = broker.syncFromBar(makeCandle(1_700_000_120, 1.099, 1.1, 1.0978, 1.0985));
      expect(res.closedBySlTp).toHaveLength(1);
      expect(res.closedBySlTp[0].closeReason).toBe('tp');
      expect(res.closedBySlTp[0].closePrice).toBe(1.098);
      expect(res.closedBySlTp[0].realizedPnL).toBe(200);

      // Open another SELL at bid 1.0985 with SL 1.1005; bar.high = 1.1003 -> askHigh = 1.1005 -> SL HIT!
      broker.placeMarketOrder({
        side: 'SELL',
        volume: 1,
        sl: 1.1005,
        tp: 1.095,
        isPlaying: true,
      });
      res = broker.syncFromBar(makeCandle(1_700_000_180, 1.0985, 1.1003, 1.098, 1.099));
      expect(res.closedBySlTp).toHaveLength(1);
      expect(res.closedBySlTp[0].closeReason).toBe('sl');
      expect(res.closedBySlTp[0].closePrice).toBe(1.1005);
      expect(res.closedBySlTp[0].realizedPnL).toBe(-200);
    });

    it('applies conservative tie-break (SL wins) when BOTH SL and TP are touched within one bar for BUY and SELL', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 10 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      broker.placeMarketOrder({
        side: 'BUY',
        volume: 1,
        sl: 1.098,
        tp: 1.102,
        isPlaying: true,
      });
      broker.placeMarketOrder({
        side: 'SELL',
        volume: 1,
        sl: 1.102,
        tp: 1.098,
        isPlaying: true,
      });

      // Wide volatile candle hits BOTH SL and TP on both BUY and SELL positions
      const res = broker.syncFromBar(makeCandle(1_700_000_060, 1.1, 1.105, 1.095, 1.104));
      expect(res.closedBySlTp).toHaveLength(2);
      expect(res.closedBySlTp[0].side).toBe('BUY');
      expect(res.closedBySlTp[0].closeReason).toBe('sl');
      expect(res.closedBySlTp[0].closePrice).toBe(1.098);
      expect(res.closedBySlTp[1].side).toBe('SELL');
      expect(res.closedBySlTp[1].closeReason).toBe('sl');
      expect(res.closedBySlTp[1].closePrice).toBe(1.102);
      expect(broker.getPositions()).toHaveLength(0);
    });
  });

  describe('partial & full manual close, position modification, live metrics, and drawdown', () => {
    it('supports partial and full manual close with proportional commission and accurate balance reconciliation', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({
        spreadPoints: 0,
        commissionPerLot: 10,
      }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      const pos = broker.placeMarketOrder({
        side: 'BUY',
        volume: 1,
        isPlaying: true,
      });
      // Commission $10 debited immediately -> balance = 9,990
      expect(broker.getMetrics().balance).toBe(9_990);

      // Price moves up +100 points (+10 pips = +$100 per lot)
      broker.syncFromBar(makeCandle(1_700_000_060, 1.1, 1.101, 1.1, 1.101));
      expect(broker.getPositions()[0].unrealizedPnL).toBe(100);
      expect(broker.getMetrics().equity).toBe(10_090);

      // Modify SL to breakeven and add TP
      const modified = broker.modifyPosition(pos.id, {
        sl: 1.1,
        tp: 1.105,
        isPlaying: true,
      });
      expect(modified.sl).toBe(1.1);
      expect(modified.tp).toBe(1.105);

      // Partial close 0.40 lots at 1.1010 -> gross +$40, proportional commission $4 -> realizedPnL +$36
      const partial = broker.closePosition(pos.id, {
        volume: 0.4,
        isPlaying: true,
      });
      expect(partial.volume).toBe(0.4);
      expect(partial.commission).toBe(4);
      expect(partial.realizedPnL).toBe(36);
      expect(partial.closeReason).toBe('manual');

      expect(broker.getPositions()).toHaveLength(1);
      expect(broker.getPositions()[0].volume).toBe(0.6);
      expect(broker.getPositions()[0].commission).toBe(6);
      expect(broker.getPositions()[0].margin).toBe(660); // (0.6 * 100,000 * 1.1) / 100
      // Balance = 9,990 + 40 = 10,030; floating on 0.6 lot = +60 -> equity unchanged at 10,090!
      expect(broker.getMetrics().balance).toBe(10_030);
      expect(broker.getMetrics().equity).toBe(10_090);

      // Close remaining 0.60 lots at 1.1020 -> gross +$120, commission $6 -> realizedPnL +$114
      broker.syncFromBar(makeCandle(1_700_000_120, 1.101, 1.102, 1.101, 1.102));
      const finalClose = broker.closePosition(pos.id, { isPlaying: true });
      expect(finalClose.volume).toBe(0.6);
      expect(finalClose.commission).toBe(6);
      expect(finalClose.realizedPnL).toBe(114);

      const metrics = broker.getMetrics();
      // Total gross = $40 + $120 = $160, total commission = $10 -> net = +$150
      expect(metrics.balance).toBe(10_150);
      expect(metrics.equity).toBe(10_150);
      expect(metrics.realizedPnL).toBe(150);
      expect(metrics.margin).toBe(0);
      expect(metrics.marginLevel).toBeNull();
    });

    it('tracks live equity, freeMargin, marginLevel, peakEquity, maxDrawdown, and maxDrawdownPercent', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({
        spreadPoints: 0,
        leverage: 100,
      }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      broker.placeMarketOrder({ side: 'BUY', volume: 1, isPlaying: true });

      // Rally to 1.1050 (+500) -> equity 10,500, peakEquity 10,500
      broker.syncFromBar(makeCandle(1_700_000_060, 1.1, 1.105, 1.1, 1.105));
      let metrics = broker.getMetrics();
      expect(metrics.equity).toBe(10_500);
      expect(metrics.peakEquity).toBe(10_500);
      expect(metrics.maxDrawdown).toBe(0);
      expect(metrics.margin).toBe(1_100);
      expect(metrics.freeMargin).toBe(9_400);
      expect(metrics.marginLevel).toBeCloseTo(954.55, 2);

      // Pullback to 1.0900 (-1,000 from open) -> equity 9,000
      // Drawdown = 10,500 - 9,000 = 1,500 (14.29% of 10,500)
      broker.syncFromBar(makeCandle(1_700_000_120, 1.105, 1.105, 1.09, 1.09));
      metrics = broker.getMetrics();
      expect(metrics.equity).toBe(9_000);
      expect(metrics.peakEquity).toBe(10_500);
      expect(metrics.maxDrawdown).toBe(1_500);
      expect(metrics.maxDrawdownPercent).toBe(14.29);

      // Recovery to 1.1020 (+200) -> equity 10,200; max drawdown stays locked at 1,500 / 14.29%
      broker.syncFromBar(makeCandle(1_700_000_180, 1.09, 1.102, 1.09, 1.102));
      metrics = broker.getMetrics();
      expect(metrics.equity).toBe(10_200);
      expect(metrics.maxDrawdown).toBe(1_500);
      expect(metrics.maxDrawdownPercent).toBe(14.29);
    });
  });

  describe('currency conversion math (quote_usd, base_usd, crosses, lotDivisor)', () => {
    it('computes quote_usd P&L and margin accurately for XAUUSD and BTCUSD', () => {
      const goldBroker = new SimulatedReplayBroker(makeSnapshot({
        symbol: 'XAUUSD',
        digits: 2,
        tickSize: 0.01,
        contractSize: 100,
        spreadPoints: 0,
        leverage: 100,
      }));
      goldBroker.seedPrice(makeCandle(1_700_000_000, 2_650, 2_650, 2_650, 2_650));

      const goldPos = goldBroker.placeMarketOrder({ side: 'BUY', volume: 1, isPlaying: true });
      // Margin = (1 * 100 * 2650) / 100 = $2,650
      expect(goldPos.margin).toBe(2_650);

      goldBroker.syncFromBar(makeCandle(1_700_000_060, 2_650, 2_660, 2_650, 2_660));
      // PnL = (2660 - 2650) * 1 * 100 = +$1,000
      expect(goldBroker.getPositions()[0].unrealizedPnL).toBe(1_000);

      const btcBroker = new SimulatedReplayBroker(makeSnapshot({
        symbol: 'BTCUSD',
        digits: 2,
        tickSize: 0.01,
        contractSize: 1,
        spreadPoints: 0,
        leverage: 20,
      }));
      btcBroker.seedPrice(makeCandle(1_700_000_000, 90_000, 90_000, 90_000, 90_000));
      const btcPos = btcBroker.placeMarketOrder({ side: 'BUY', volume: 0.5, isPlaying: true });
      // Margin = (0.5 * 1 * 90,000) / 20 = $2,250
      expect(btcPos.margin).toBe(2_250);
      btcBroker.syncFromBar(makeCandle(1_700_000_060, 90_000, 92_000, 90_000, 92_000));
      expect(btcBroker.getPositions()[0].unrealizedPnL).toBe(1_000);
    });

    it('computes base_usd P&L and margin accurately for USDJPY', () => {
      const jpyBroker = new SimulatedReplayBroker(makeSnapshot({
        symbol: 'USDJPY',
        digits: 3,
        tickSize: 0.001,
        contractSize: 100_000,
        spreadPoints: 0,
        leverage: 100,
      }));
      jpyBroker.seedPrice(makeCandle(1_700_000_000, 150, 150, 150, 150));

      const pos = jpyBroker.placeMarketOrder({ side: 'BUY', volume: 1, isPlaying: true });
      // Margin for 1.00 lot USDJPY at 1:100 = (1 * 100,000 * 150 * (1/150)) / 100 = $1,000
      expect(pos.margin).toBe(1_000);

      // Price moves from 150.000 to 151.000 -> +100,000 JPY / 151 = $662.25
      jpyBroker.syncFromBar(makeCandle(1_700_000_060, 150, 151, 150, 151));
      expect(jpyBroker.getPositions()[0].unrealizedPnL).toBe(662.25);

      const closed = jpyBroker.closePosition(pos.id, { isPlaying: true });
      expect(closed.realizedPnL).toBe(662.25);
      expect(jpyBroker.getMetrics().balance).toBe(10_662.25);
    });

    it('computes cross-pair P&L and margin via quoteToAccountRate and respects lotDivisor', () => {
      const crossBroker = new SimulatedReplayBroker(makeSnapshot({
        symbol: 'EURGBP',
        digits: 5,
        contractSize: 100_000,
        spreadPoints: 0,
        leverage: 100,
        lotDivisor: 10,
        quoteToAccountRate: 1.25, // GBPUSD = 1.25
      }));
      crossBroker.seedPrice(makeCandle(1_700_000_000, 0.85, 0.85, 0.85, 0.85));

      const pos = crossBroker.placeMarketOrder({ side: 'BUY', volume: 1, isPlaying: true });
      // Margin = (1 * 100,000 * 0.85 * 1.25) / (10 * 100) = $106.25
      expect(pos.margin).toBe(106.25);

      // +0.01000 * 1 * 100,000 / 10 = 100 GBP * 1.25 = $125.00
      crossBroker.syncFromBar(makeCandle(1_700_000_060, 0.85, 0.86, 0.85, 0.86));
      expect(crossBroker.getPositions()[0].unrealizedPnL).toBe(125);
    });
  });

  describe('buildSessionSummary', () => {
    it('computes accurate win rate, net P&L, drawdown, and openPositionsAtExit', () => {
      const broker = new SimulatedReplayBroker(makeSnapshot({
        spreadPoints: 0,
        commissionPerLot: 5,
      }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));

      // Trade 1: win (+$200 gross - $5 comm = +$195)
      const p1 = broker.placeMarketOrder({ side: 'BUY', volume: 1, isPlaying: true });
      broker.syncFromBar(makeCandle(1_700_000_060, 1.1, 1.102, 1.1, 1.102));
      broker.closePosition(p1.id, { isPlaying: true });

      // Trade 2: loss (-$100 gross - $5 comm = -$105)
      const p2 = broker.placeMarketOrder({ side: 'BUY', volume: 1, isPlaying: true });
      broker.syncFromBar(makeCandle(1_700_000_120, 1.102, 1.102, 1.101, 1.101));
      broker.closePosition(p2.id, { isPlaying: true });

      // Trade 3: win (+$150 gross - $5 comm = +$145)
      const p3 = broker.placeMarketOrder({ side: 'SELL', volume: 1, isPlaying: true });
      broker.syncFromBar(makeCandle(1_700_000_180, 1.101, 1.101, 1.0995, 1.0995));
      broker.closePosition(p3.id, { isPlaying: true });

      // Open Position 4 left open at exit (+$50 floating, -$5 comm already debited)
      broker.placeMarketOrder({ side: 'BUY', volume: 1, isPlaying: true });
      broker.syncFromBar(makeCandle(1_700_000_240, 1.0995, 1.1, 1.0995, 1.1));

      const summary = broker.buildSessionSummary();
      expect(summary.symbol).toBe('EURUSD');
      expect(summary.currency).toBe('USD');
      expect(summary.initialBalance).toBe(10_000);
      // Realized net: +195 - 105 + 145 = +235; minus $5 commission on open position 4 -> balance 10,230
      expect(summary.finalBalance).toBe(10_230);
      // Equity: 10,230 + 50 floating = 10,280
      expect(summary.finalEquity).toBe(10_280);
      expect(summary.netPnL).toBe(280);
      expect(summary.totalTrades).toBe(3);
      expect(summary.winningTrades).toBe(2);
      expect(summary.losingTrades).toBe(1);
      expect(summary.winRatePercent).toBe(66.67);
      // Peak equity was 10,195 after Trade 1; trough was 10,085 when Trade 3 opened ($5 comm debited)
      // Drawdown = 10,195 - 10,085 = 110 (110 / 10,195 * 100 = 1.0789% -> 1.08%)
      expect(summary.maxDrawdown).toBe(110);
      expect(summary.maxDrawdownPercent).toBe(1.08);
      expect(summary.openPositionsAtExit).toBe(1);
      expect(summary.realizedPnL).toBe(235);
      expect(summary.floatingPnL).toBe(50);
      expect(summary.grossProfit).toBe(340);
      expect(summary.grossLoss).toBe(105);
      expect(summary.profitFactor).toBe(3.24);
      expect(summary.totalCommission).toBe(20);
    });
  });

  describe('pure in-memory isolation', () => {
    it('never mutates real useAppStore state or localStorage', () => {
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
      const beforePositions = useAppStore.getState().positions;
      const beforeOrders = useAppStore.getState().orders;
      const beforeTrades = useAppStore.getState().trades;

      const broker = new SimulatedReplayBroker(makeSnapshot({ spreadPoints: 10 }));
      broker.seedPrice(makeCandle(1_700_000_000, 1.1, 1.1, 1.1, 1.1));
      const pos = broker.placeMarketOrder({ side: 'BUY', volume: 0.1, isPlaying: true });
      broker.placePendingOrder({
        type: 'SELL_LIMIT',
        volume: 0.1,
        price: 1.12,
        isPlaying: true,
      });
      broker.syncFromBar(makeCandle(1_700_000_060, 1.1, 1.105, 1.099, 1.104));
      broker.closePosition(pos.id, { isPlaying: true });

      expect(useAppStore.getState().positions).toBe(beforePositions);
      expect(useAppStore.getState().orders).toBe(beforeOrders);
      expect(useAppStore.getState().trades).toBe(beforeTrades);
      expect(setItemSpy).not.toHaveBeenCalled();

      setItemSpy.mockRestore();
    });
  });
});

describe('symbolSnapshotResolver', () => {
  const originalState = useAppStore.getState();

  beforeEach(() => {
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    resetDailyChangePriceModeRegistryForTests();
    useAppStore.setState({
      ticks: {},
      tickLookup: {},
      account: null,
    });
  });

  afterEach(() => {
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    resetDailyChangePriceModeRegistryForTests();
    useAppStore.setState({
      ticks: originalState.ticks,
      tickLookup: originalState.tickLookup,
      account: originalState.account,
    });
    // Clean any test-attached instruments property
    const storeState = useAppStore.getState() as unknown as Record<string, unknown>;
    delete storeState.instruments;
  });

  it('returns sensible defaults when no symbol specs, ticks, or account are loaded', () => {
    const snapshot = resolveReplaySymbolSnapshot('EURUSD');
    expect(snapshot).toEqual({
      symbol: 'EURUSD',
      digits: 5,
      tickSize: 0.00001,
      contractSize: 100_000,
      minVolume: 0.01,
      maxVolume: undefined,
      volumeStep: 0.01,
      stopsLevel: 0,
      spreadPoints: DEFAULT_REPLAY_SPREAD_POINTS,
      commissionPerLot: 0,
      leverage: DEFAULT_REPLAY_LEVERAGE,
      accountCurrency: 'USD',
      lotDivisor: 1,
    });

    expect(createDefaultReplayOverrides()).toEqual({
      initialBalance: DEFAULT_REPLAY_INITIAL_BALANCE,
      leverageOverride: null,
      spreadPointsOverride: null,
      commissionPerLotOverride: null,
    });
    expect(createDefaultReplayOverrides(25_000).initialBalance).toBe(25_000);
  });

  it('reads specs from registered price/contract catalog, live tick spread, store instruments, and account', () => {
    commitBrokerAccountSessionScope({
      brokerId: 'broker-a',
      serverUrl: 'https://demo.example.com',
      accountId: '1001',
      authenticated: true,
    });

    registerDailyChangePriceModes([
      {
        symbol: 'XAUUSD',
        digits: 2,
        tickSize: 0.01,
        contractSize: 100,
        stopsLevel: 30,
      },
    ]);

    useAppStore.setState({
      ticks: {
        XAUUSD: makeTick('XAUUSD', 2_650.10, 2_650.35, 2),
      },
      tickLookup: { XAUUSD: 'XAUUSD' },
      account: makeAccount({
        leverage: 500,
        currency: 'EUR',
      }),
    });
    (useAppStore.getState() as unknown as Record<string, unknown>).instruments = [
      {
        symbol: 'XAUUSD',
        minVolume: 0.05,
        maxVolume: 50,
        volumeStep: 0.05,
        commission: 4.5,
      },
    ];

    const snapshot = resolveReplaySymbolSnapshot('XAUUSD');
    expect(snapshot).toEqual({
      symbol: 'XAUUSD',
      digits: 2,
      tickSize: 0.01,
      contractSize: 100,
      minVolume: 0.05,
      maxVolume: 50,
      volumeStep: 0.05,
      stopsLevel: 30,
      spreadPoints: 25, // (2650.35 - 2650.10) / 0.01
      commissionPerLot: 4.5,
      leverage: 500,
      accountCurrency: 'EUR',
      lotDivisor: 1,
    });
  });

  it('falls back to instrument spread and resolves quoteToAccountRate for cross pairs', () => {
    useAppStore.setState({
      ticks: {
        GBPUSD: makeTick('GBPUSD', 1.27, 1.2702, 5),
      },
      tickLookup: { GBPUSD: 'GBPUSD' },
      account: makeAccount({ leverage: 100, currency: 'USD' }),
    });
    (useAppStore.getState() as unknown as Record<string, unknown>).instruments = [
      {
        symbol: 'EURGBP',
        digits: 5,
        contractSize: 100_000,
        spread: 14,
        commission: 3,
      },
    ];

    const snapshot = resolveReplaySymbolSnapshot('EURGBP');
    expect(snapshot.spreadPoints).toBe(14);
    expect(snapshot.commissionPerLot).toBe(3);
    expect(snapshot.quoteToAccountRate).toBe(1.27);
  });

  it('caps abnormal transient tick spread spikes at replay start while keeping normal spreads intact', () => {
    registerDailyChangePriceModes([
      {
        symbol: 'BTCUSD',
        digits: 2,
        tickSize: 0.01,
        contractSize: 1,
        stopsLevel: 0,
      },
    ]);

    // Transient 120.44 spread spike (12,044 points = 0.27% of price) must not freeze permanently.
    useAppStore.setState({
      ticks: {
        BTCUSD: makeTick('BTCUSD', 44_634.52, 44_754.96, 2),
      },
      tickLookup: { BTCUSD: 'BTCUSD' },
      account: makeAccount({ leverage: 100, currency: 'USD' }),
    });
    const spikedSnapshot = resolveReplaySymbolSnapshot('BTCUSD');
    // Capped at 0.05% of 44,634.52 = 22.32 (2,232 points), not 12,044 points.
    expect(spikedSnapshot.spreadPoints).toBe(2232);

    // When broker spec reports a normal spread (e.g. 800 points = $8.00), prefer it over the spike.
    (useAppStore.getState() as unknown as Record<string, unknown>).instruments = [
      { symbol: 'BTCUSD', digits: 2, spread: 800 },
    ];
    expect(resolveReplaySymbolSnapshot('BTCUSD').spreadPoints).toBe(800);

    // Normal live spread (8.04 = 804 points <= 0.05%) passes through untouched.
    delete (useAppStore.getState() as unknown as Record<string, unknown>).instruments;
    useAppStore.setState({
      ticks: {
        BTCUSD: makeTick('BTCUSD', 44_530.12, 44_538.16, 2),
      },
      tickLookup: { BTCUSD: 'BTCUSD' },
    });
    expect(resolveReplaySymbolSnapshot('BTCUSD').spreadPoints).toBe(804);
  });
});
