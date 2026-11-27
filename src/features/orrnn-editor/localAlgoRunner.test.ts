/* Copyright (c) 2026 Orrnn */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { parseSetFileForManifestInputs } from '../strategy-tester/services/setFileCodec';
import { ApiError } from '../../api/client';
import { tradingV2Api } from '../../api/trade';
import {
  isTradeOrderUuidV4,
  TradeSocketOrderRejectedError,
  TradeSocketTransportError,
} from '../../api/tradeSocket';
import { ordersApi } from '../../services/api';
import { useAppStore } from '../../store/useAppStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { deriveLocalBotMagic } from './localAlgoRunner';
import {
  decodeLocalRx5ManifestTitle,
  deletePersistedBotSettings,
  listPersistedBotSettings,
  loadPersistedBotSettings,
  savePersistedBotSettings,
} from './orrnnLocalStorage';
import { compileOrrnnSource } from './orrnnCompilerCore';
import { OrrnnIndicatorHost } from './orrnnIndicatorHost';
import { decodeAndVerifyRx5, encodeRx5Package } from './orrnnRx5Codec';
import {
  LOCAL_ORRNN_CHANGED_EVENT,
  LocalAlgoRunnerManager,
  deleteLocalOrrnnScript,
  folderForScriptMode,
  getLocalOrrnnInfo,
  listLocalOrrnnScripts,
  localAlgoRunner,
  openLocalDataFolder,
  readLocalRx5Bytes,
  saveLocalOrrnnScript,
} from './index';
import type { BarInput } from './orrnnTypes';

describe('orrnnLocalStorage & localAlgoRunner', () => {
  const originalAutomation = { ...useSettingsStore.getState().automation };
  const originalAccountId = useAppStore.getState().accountId;
  const originalAccount = useAppStore.getState().account;
  const originalPositions = useAppStore.getState().positions;
  const originalOrders = useAppStore.getState().orders;
  const originalTicks = useAppStore.getState().ticks;
  const originalTickLookup = useAppStore.getState().tickLookup;
  const originalFetch = globalThis.fetch;

  afterEach(async () => {
    localAlgoRunner.detachAll();
    useSettingsStore.getState().updateAutomationSettings(originalAutomation);
    useAppStore.setState({
      accountId: originalAccountId,
      account: originalAccount,
      positions: originalPositions,
      orders: originalOrders,
      ticks: originalTicks,
      tickLookup: originalTickLookup,
    });
    globalThis.fetch = originalFetch;
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('rtx5.local.orrnn.scripts.v1');
      localStorage.removeItem('rtx5.local.orrnn.botSettings.v1');
    }
    await getLocalOrrnnInfo(true);
    vi.restoreAllMocks();
  });

  it('maps script modes to MT5-style local folders and falls back to browser localStorage when desktop endpoint is unavailable', async () => {
    expect(folderForScriptMode('indicator')).toBe('Indicators');
    expect(folderForScriptMode('algo')).toBe('Experts');
    expect(folderForScriptMode('strategy')).toBe('Strategies');

    globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;

    const info = await getLocalOrrnnInfo(true);
    expect(info.desktop).toBe(false);
    expect(info.dataDir).toBe('browser://localStorage');

    const compiled = compileOrrnnSource(`//@orrnn=1
algo("Local Storage EA", overlay = true)
state {
  let bought = false
}
if is_bar_closed and not bought {
  bought = true
  trade.buy(lots = 0.01, comment = "local-mt5")
}
`);
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    let changedCount = 0;
    const onChanged = () => {
      changedCount += 1;
    };
    window.addEventListener(LOCAL_ORRNN_CHANGED_EVENT, onChanged);

    try {
      const saved = await saveLocalOrrnnScript({
        name: 'Local Storage EA',
        mode: 'algo',
        sourceOrrnn: '//@orrnn=1\nalgo("Local Storage EA", overlay = true)',
        rx5Bytes: compiled.rx5Bytes!,
        rx5Sha256: compiled.rx5Sha256,
      });

      expect(saved.folder).toBe('Experts');
      expect(saved.mode).toBe('algo');
      expect(saved.hasSource).toBe(true);
      expect(saved.hasRx5).toBe(true);
      expect(saved.storageKind).toBe('browser');
      expect(changedCount).toBe(1);

      const list = await listLocalOrrnnScripts();
      expect(list).toHaveLength(1);
      expect(list[0].name).toBe('Local Storage EA');
      expect((list[0] as unknown as Record<string, unknown>).rx5Base64).toBeUndefined();

      const rawStorage = localStorage.getItem('rtx5.local.orrnn.scripts.v1');
      expect(rawStorage).toBeTruthy();
      expect(rawStorage!).toContain('rx5Base64');

      const readBytes = await readLocalRx5Bytes('Experts', 'Local Storage EA');
      expect(readBytes).toBeInstanceOf(Uint8Array);
      expect(readBytes!.length).toBe(compiled.rx5Bytes!.length);
      expect(Array.from(readBytes!)).toEqual(Array.from(compiled.rx5Bytes!));

      const folderRes = await openLocalDataFolder('Experts');
      expect(folderRes.opened).toBe(false);
      expect(folderRes.message).toContain('RTX5 Desktop Terminal');

      const deleted = await deleteLocalOrrnnScript('Experts', 'Local Storage EA');
      expect(deleted).toBe(true);
      expect(changedCount).toBe(2);
      expect(await listLocalOrrnnScripts()).toHaveLength(0);
      expect(await readLocalRx5Bytes('Experts', 'Local Storage EA')).toBeNull();
    } finally {
      window.removeEventListener(LOCAL_ORRNN_CHANGED_EVENT, onChanged);
    }
  });

  it('uses desktop disk endpoints when /__rtx5_local_orrnn/info reports desktop mode', async () => {
    const sampleBytes = new Uint8Array([82, 88, 53, 0, 1, 2, 3, 4]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/info')) {
        return new Response(
          JSON.stringify({
            desktop: true,
            dataDir: 'C:/RTX5/Data',
            expertsDir: 'C:/RTX5/Data/Experts',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/save')) {
        return new Response(
          JSON.stringify({
            id: 'Experts/DiskBot',
            scriptId: 'disk-1',
            name: 'DiskBot',
            folder: 'Experts',
            mode: 'algo',
            hasSource: true,
            hasRx5: true,
            updatedAt: '2026-11-25T12:00:00Z',
            rx5Path: 'C:/RTX5/Data/Experts/DiskBot.rx5',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/list')) {
        return new Response(
          JSON.stringify({
            scripts: [
              {
                id: 'Experts/DiskBot',
                scriptId: 'disk-1',
                name: 'DiskBot',
                folder: 'Experts',
                mode: 'algo',
                hasSource: true,
                hasRx5: true,
                updatedAt: '2026-11-25T12:00:00Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/open-folder')) {
        return new Response(
          JSON.stringify({ opened: true, path: 'C:/RTX5/Data/Experts' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/delete')) {
        return new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const info = await getLocalOrrnnInfo(true);
    expect(info.desktop).toBe(true);
    expect(info.dataDir).toBe('C:/RTX5/Data');

    const saved = await saveLocalOrrnnScript({
      scriptId: 'disk-1',
      name: 'DiskBot',
      mode: 'algo',
      sourceOrrnn: '//@orrnn=1\nalgo("DiskBot")',
      rx5Bytes: sampleBytes,
    });
    expect(saved.storageKind).toBe('disk');
    expect(saved.rx5Path).toBe('C:/RTX5/Data/Experts/DiskBot.rx5');

    // In-memory cache provides zero-latency read without extra fetch call.
    const callCountBeforeRead = fetchMock.mock.calls.length;
    const cachedBytes = await readLocalRx5Bytes('Experts', 'DiskBot');
    expect(Array.from(cachedBytes!)).toEqual(Array.from(sampleBytes));
    expect(fetchMock.mock.calls.length).toBe(callCountBeforeRead);

    const listed = await listLocalOrrnnScripts();
    expect(listed).toHaveLength(1);
    expect(listed[0].storageKind).toBe('disk');

    const openRes = await openLocalDataFolder('Experts');
    expect(openRes).toEqual({ opened: true, path: 'C:/RTX5/Data/Experts' });

    const deleted = await deleteLocalOrrnnScript('Experts', 'DiskBot');
    expect(deleted).toBe(true);
  });

  it('discards historical warmup intents, gates execution on Algo Trading OFF/ON, submits placeOrder, and cleans up on detachBot', async () => {
    const source = `//@orrnn=1
algo("Test EA", overlay = true)
state {
  let bought = false
}
if is_bar_closed and not bought {
  bought = true
  trade.buy(lots = 0.01, comment = "local-mt5")
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-warmup-test' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const dec = decodeAndVerifyRx5(compiled.rx5Bytes!);
    const rx5Bytes = encodeRx5Package({
      manifest: dec.manifest,
      constPool: dec.constPool,
      compiledPayload: dec.compiledPayload,
      visualSchema: dec.visualSchema,
      srcSha256: dec.header.srcSha256,
    });

    const placeOrderSpy = vi.fn().mockResolvedValue({ id: 101 });
    const algoEnabled = false;
    const journalSpy = vi.fn();

    const warmupRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => algoEnabled,
      placeOrder: placeOrderSpy as unknown as typeof import('../../api/trade').tradingV2Api.placeOrder,
      getAccountLogin: () => 500123,
      logJournal: journalSpy,
    });

    const warmupBar: BarInput = {
      time: 1_700_000_000,
      open: 1.1,
      high: 1.105,
      low: 1.098,
      close: 1.104,
      volume: 100,
      isBarClosed: true,
    };

    const attached = await warmupRunner.attachBot({
      contextId: 'chart-warmup',
      scriptId: 'ea-warmup-test',
      name: 'Test EA',
      symbol: 'EURUSD',
      timeframe: 'M1',
      rx5Bytes,
      warmupBars: [warmupBar],
    });

    expect(attached.status).toBe('paused_algo_off');
    expect(attached.ordersSubmitted).toBe(0);
    expect(attached.ordersBlocked).toBe(0);
    // Warmup bar generated an intent that MUST be discarded during attachBot.
    expect(placeOrderSpy).not.toHaveBeenCalled();
    warmupRunner.detachBot('chart-warmup');

    // Now test gating OFF -> ON on live bars with the singleton localAlgoRunner.
    const liveSource = `//@orrnn=1
algo("Test EA", overlay = true)
if is_bar_closed and close > open {
  trade.buy(lots = 0.01, comment = "local-mt5")
}
`;
    const liveCompiled = compileOrrnnSource(liveSource, { scriptId: 'ea-live-gate' });
    expect(liveCompiled.ok && liveCompiled.rx5Bytes).toBeTruthy();

    const liveDec = decodeAndVerifyRx5(liveCompiled.rx5Bytes!);
    const liveRx5 = encodeRx5Package({
      manifest: liveDec.manifest,
      constPool: liveDec.constPool,
      compiledPayload: liveDec.compiledPayload,
      visualSchema: liveDec.visualSchema,
      srcSha256: liveDec.header.srcSha256,
    });

    const livePlaceOrder = vi.fn().mockResolvedValue({ id: 202 });
    const liveRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => useSettingsStore.getState().automation.enableStrategies,
      placeOrder: livePlaceOrder as unknown as typeof import('../../api/trade').tradingV2Api.placeOrder,
      getAccountLogin: () => 500123,
      logJournal: journalSpy,
    });

    useSettingsStore.getState().updateAutomationSettings({ enableStrategies: false });

    const feedbackEvents: Array<{ message: string; type: string }> = [];
    const onFeedback = (ev: Event) => {
      feedbackEvents.push((ev as CustomEvent<{ message: string; type: string }>).detail);
    };
    window.addEventListener('rtx:order-feedback', onFeedback);

    try {
      await liveRunner.attachBot({
        contextId: 'chart-1',
        scriptId: 'ea-live-gate',
        name: 'Test EA',
        symbol: 'EURUSD',
        timeframe: 'M1',
        rx5Bytes: liveRx5,
        warmupBars: [warmupBar],
      });

      // Warmup intent discarded even though close > open on warmup bar.
      expect(livePlaceOrder).not.toHaveBeenCalled();

      // Feed bar with Algo Trading OFF -> blocked!
      await liveRunner.feedBar('chart-1', {
        time: 1_700_000_060,
        open: 1.104,
        high: 1.11,
        low: 1.103,
        close: 1.109,
        volume: 80,
        isBarClosed: true,
      });

      const afterBlocked = liveRunner.getAttachedBot('chart-1')!;
      expect(afterBlocked.ordersBlocked).toBeGreaterThanOrEqual(1);
      expect(afterBlocked.ordersSubmitted).toBe(0);
      expect(afterBlocked.status).toBe('paused_algo_off');
      expect(livePlaceOrder).not.toHaveBeenCalled();

      // Toggle Algo Trading ON -> status updates reactively!
      useSettingsStore.getState().updateAutomationSettings({ enableStrategies: true });
      const afterToggle = liveRunner.getAttachedBot('chart-1')!;
      expect(afterToggle.algoTradingEnabled).toBe(true);
      expect(afterToggle.status).toBe('running');

      // Feed bar with Algo Trading ON -> submits order!
      await liveRunner.feedBar('chart-1', {
        time: 1_700_000_120,
        open: 1.109,
        high: 1.115,
        low: 1.108,
        close: 1.114,
        volume: 95,
        isBarClosed: true,
      });

      expect(livePlaceOrder).toHaveBeenCalledTimes(1);
      expect(livePlaceOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          login: 500123,
          symbol: 'EURUSD',
          side: 'buy',
          volume: 0.01,
          comment: 'local-mt5',
        }),
      );

      const afterSubmit = liveRunner.getAttachedBot('chart-1')!;
      expect(afterSubmit.ordersSubmitted).toBe(1);
      expect(afterSubmit.lastError).toBeNull();
      expect(feedbackEvents.some((f) => f.type === 'success' && f.message.includes('BUY 0.01 EURUSD'))).toBe(true);

      expect(liveRunner.detachBot('chart-1')).toBe(true);
      expect(liveRunner.getAttachedBot('chart-1')).toBeNull();
      expect(liveRunner.listAttachedBots()).toHaveLength(0);
    } finally {
      window.removeEventListener('rtx:order-feedback', onFeedback);
      liveRunner.dispose();
    }
  });

  it('rolls over forming bars on timeframe bucket change, deduplicates same-bar entries, and enforces 10/60s rate limit', async () => {
    const source = `//@orrnn=1
algo("Tick Rollover EA", overlay = true)
if is_bar_closed and close > open {
  trade.buy(lots = 0.02, comment = "rollover")
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-rollover' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const placeOrder = vi.fn().mockResolvedValue({ id: 301 });
    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      placeOrder: placeOrder as unknown as typeof import('../../api/trade').tradingV2Api.placeOrder,
      getAccountLogin: () => 500123,
      logJournal: vi.fn(),
    });

    await runner.attachBot({
      contextId: 'chart-rollover',
      scriptId: 'ea-rollover',
      name: 'Tick Rollover EA',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      rx5Bytes: compiled.rx5Bytes!,
    });

    // Ticks inside minute bucket 1700000040 (exact 60s boundary): forming bar only, no close yet.
    const bucket0 = 1_700_000_040;
    await runner.feedTick('chart-rollover', { time: bucket0 + 10, bid: 2000.0, ask: 2000.2, volume: 10 });
    await runner.feedTick('chart-rollover', { time: bucket0 + 45, bid: 2005.0, ask: 2005.2, volume: 12 });
    expect(placeOrder).not.toHaveBeenCalled();

    // Tick enters bucket 1700000100 -> closes 1700000040 bar (close > open) and submits order!
    await runner.feedTick('chart-rollover', { time: bucket0 + 65, bid: 2006.0, ask: 2006.2, volume: 5 });
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({
        symbol: 'XAUUSD',
        side: 'buy',
        volume: 0.02,
        comment: 'rollover',
      }),
    );

    // Rate limit guard: max 10 orders per 60s rolling window per bot.
    for (let i = 1; i <= 11; i++) {
      await runner.feedBar('chart-rollover', {
        time: bucket0 + 120 + i * 60,
        open: 2000,
        high: 2010,
        low: 1999,
        close: 2008,
        volume: 20,
        isBarClosed: true,
      });
    }
    const state = runner.getAttachedBot('chart-rollover')!;
    expect(state.ordersSubmitted).toBe(10);
    expect(state.ordersBlocked).toBeGreaterThanOrEqual(2);
    expect(placeOrder).toHaveBeenCalledTimes(10);

    // Same-bar intra-bar entry deduplication check.
    const intraSource = `//@orrnn=1
algo("Intraday Dedup EA", overlay = true)
if not is_bar_closed {
  trade.sell(lots = 0.03, comment = "intraday")
}
`;
    const intraCompiled = compileOrrnnSource(intraSource, { scriptId: 'ea-dedup' });
    expect(intraCompiled.ok && intraCompiled.rx5Bytes).toBeTruthy();

    const dedupPlaceOrder = vi.fn().mockResolvedValue({ id: 401 });
    const dedupRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      placeOrder: dedupPlaceOrder as unknown as typeof import('../../api/trade').tradingV2Api.placeOrder,
      getAccountLogin: () => 500123,
      logJournal: vi.fn(),
    });
    await dedupRunner.attachBot({
      contextId: 'chart-dedup',
      scriptId: 'ea-dedup',
      name: 'Intraday Dedup EA',
      symbol: 'GBPUSD',
      timeframe: 'M1',
      rx5Bytes: intraCompiled.rx5Bytes!,
    });
    await dedupRunner.feedTick('chart-dedup', { time: bucket0 + 10, bid: 1.25, ask: 1.2502 });
    await dedupRunner.feedTick('chart-dedup', { time: bucket0 + 20, bid: 1.2505, ask: 1.2507 });
    expect(dedupPlaceOrder).toHaveBeenCalledTimes(1);

    runner.dispose();
    dedupRunner.dispose();
  });

  it('runs independent bots on multiple symbol tabs of the same chart panel and records per-bot activity logs', async () => {
    const compiled = compileOrrnnSource(`//@orrnn=1
algo("Multi Tab EA", overlay = true)
if is_bar_closed and close > open {
  trade.buy(lots = 0.01, comment = "multi-tab")
}
`, { scriptId: 'ea-multi-tab' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    let algoOn = false;
    const placeOrder = vi.fn().mockResolvedValue({ id: 777 });
    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => algoOn,
      placeOrder: placeOrder as unknown as typeof import('../../api/trade').tradingV2Api.placeOrder,
      getAccountLogin: () => 500123,
      logJournal: vi.fn(),
    });

    const base = { contextId: 'trading-chart:chart-1', scriptId: 'ea-multi-tab', timeframe: 'M1', rx5Bytes: compiled.rx5Bytes! };
    await runner.attachBot({ ...base, name: 'Gold Bot', symbol: 'XAUUSD' });
    await runner.attachBot({ ...base, name: 'Crypto Bot', symbol: 'BTCUSD' });

    expect(runner.listAttachedBots()).toHaveLength(2);
    const xau = runner.getAttachedBot('trading-chart:chart-1', 'XAUUSD')!;
    const btc = runner.getAttachedBot('trading-chart:chart-1', 'BTCUSD')!;
    expect(xau.name).toBe('Gold Bot');
    expect(btc.name).toBe('Crypto Bot');
    expect(xau.botKey).toBe('trading-chart:chart-1::XAUUSD');
    expect(btc.botKey).toBe('trading-chart:chart-1::BTCUSD');
    expect(xau.logs.some((entry) => entry.message.includes('Attached Algo'))).toBe(true);
    expect(xau.logs.some((entry) => entry.level === 'warn' && entry.message.includes('Algo Trading is OFF'))).toBe(true);

    const bullBar: BarInput = { time: 1_700_000_040, open: 100, high: 110, low: 99, close: 108, volume: 5, isBarClosed: true };
    await runner.feedBar(xau.botKey, bullBar);
    expect(placeOrder).not.toHaveBeenCalled();
    expect(runner.getAttachedBot(xau.botKey)!.ordersBlocked).toBeGreaterThanOrEqual(1);
    expect(runner.getAttachedBot(xau.botKey)!.logs.some((entry) => entry.message.includes('blocked'))).toBe(true);

    algoOn = true;
    await runner.feedBar('trading-chart:chart-1', { ...bullBar, time: bullBar.time + 60 }, 'BTCUSD');
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder).toHaveBeenLastCalledWith(expect.objectContaining({ symbol: 'BTCUSD' }));
    expect(runner.getAttachedBot(btc.botKey)!.ordersSubmitted).toBe(1);

    // Closing the XAUUSD tab stops only its bot; BTCUSD keeps running.
    expect(runner.detachBot('trading-chart:chart-1', 'XAUUSD')).toBe(true);
    expect(runner.getAttachedBot('trading-chart:chart-1', 'XAUUSD')).toBeNull();
    expect(runner.getAttachedBot('trading-chart:chart-1', 'BTCUSD')).not.toBeNull();
    expect(runner.listAttachedBots()).toHaveLength(1);

    // Closing the whole panel stops the rest.
    expect(runner.detachBotsForPanel('trading-chart:chart-1')).toBe(1);
    expect(runner.listAttachedBots()).toHaveLength(0);
    runner.dispose();
  });

  it('supports pending, modify, close, and cancel intents and works end-to-end with singleton localAlgoRunner', async () => {
    const source = `//@orrnn=1
algo("Order Actions EA", overlay = true)
if is_bar_closed {
  trade.buy_limit(lots = 0.05, price = 1.08, sl = 1.075, tp = 1.09, comment = "limit-1")
  trade.modify(sl = 1.081, tp = 1.095)
  trade.close()
  trade.cancel_all()
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-actions' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const placePendingOrder = vi.fn().mockResolvedValue({ ticket: 7001 });
    const modifyPosition = vi.fn().mockResolvedValue({ id: 8001 });
    const closePosition = vi.fn().mockResolvedValue({ ticket: 8001 });
    const cancelPendingOrder = vi.fn().mockResolvedValue({ message: 'cancelled' });

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      placePendingOrder: placePendingOrder as unknown as typeof import('../../api/trade').tradingV2Api.placePendingOrder,
      modifyPosition: modifyPosition as unknown as typeof import('../../api/trade').tradingV2Api.modifyPosition,
      closePosition: closePosition as unknown as typeof import('../../api/trade').tradingV2Api.closePosition,
      cancelPendingOrder: cancelPendingOrder as unknown as typeof import('../../api/trade').tradingV2Api.cancelPendingOrder,
      getAccountLogin: () => 500123,
      getOpenPositionsForSymbol: () => [{ ticket: 8001, volume: 0.05, symbol: 'EURUSD' }],
      getPendingOrdersForSymbol: () => [{ ticket: 7001, symbol: 'EURUSD' }],
      logJournal: vi.fn(),
    });

    await runner.attachBot({
      contextId: 'chart-actions',
      scriptId: 'ea-actions',
      name: 'Order Actions EA',
      symbol: 'EURUSD',
      timeframe: 'M5',
      rx5Bytes: compiled.rx5Bytes!,
    });

    await runner.feedBar('chart-actions', {
      time: 1_700_000_300,
      open: 1.085,
      high: 1.088,
      low: 1.084,
      close: 1.087,
      volume: 42,
      isBarClosed: true,
    });

    expect(placePendingOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        login: 500123,
        symbol: 'EURUSD',
        side: 'buy',
        type: 'buy_limit',
        volume: 0.05,
        price: 1.08,
        price_sl: 1.075,
        price_tp: 1.09,
        comment: 'limit-1',
      }),
    );
    expect(modifyPosition).toHaveBeenCalledWith(8001, { price_sl: 1.081, price_tp: 1.095 });
    expect(closePosition).toHaveBeenCalledWith(8001, { account_login: 500123 });
    expect(cancelPendingOrder).toHaveBeenCalledWith(7001);
    runner.dispose();

    // Verify singleton localAlgoRunner attach/detach lifecycle & store account computation.
    useAppStore.setState({
      accountId: '998877',
      account: {
        balance: 10_000,
        equity: 10_250,
        margin: 200,
        freeMargin: 10_050,
        unrealizedPL: 250,
        marginLevel: 5125,
        currency: 'USD',
        leverage: 100,
      },
      positions: [
        {
          id: 1,
          symbol: 'EURUSD',
          side: 'BUY',
          volume: 0.1,
          openPrice: 1.08,
          currentPrice: 1.09,
          openTime: '2026-11-25T00:00:00Z',
          sl: 0,
          tp: 0,
          swap: 0,
          commission: 0,
          unrealizedPnL: 100,
        },
      ],
    });
    useSettingsStore.getState().updateAutomationSettings({ enableStrategies: true });

    const saved = await saveLocalOrrnnScript({
      name: 'Singleton EA',
      mode: 'algo',
      rx5Bytes: compiled.rx5Bytes!,
    });
    const loadedBytes = await readLocalRx5Bytes('Experts', saved.name);
    expect(loadedBytes).toBeTruthy();

    const singletonState = await localAlgoRunner.attachBot({
      contextId: 'singleton-ctx',
      scriptId: saved.scriptId,
      name: saved.name,
      symbol: 'EURUSD',
      timeframe: 'M1',
      rx5Bytes: loadedBytes!,
    });
    expect(singletonState.status).toBe('running');
    expect(localAlgoRunner.listAttachedBots()).toHaveLength(1);
    expect(localAlgoRunner.detachBot('singleton-ctx')).toBe(true);
    expect(localAlgoRunner.listAttachedBots()).toHaveLength(0);
  });

  it('runs a YoForex Private EA v3.16 algo end-to-end: dashboard table, bgColor, barColor, plots, live order + alert forwarding, freeMargin fallback, and OrrnnIndicatorHost external overlays', async () => {
    const yoforexSource = `//@orrnn=1
algo("YoForex Private EA v3.16", overlay = true)

let MaxSpread = input.float(0.50, "Max Spread", min = 0.01, max = 5.0, step = 0.01)
let BaseLot = input.float(0.01, "Base Lot", min = 0.01, max = 10.0, step = 0.01)
let EmaLen = input.int(5, "EMA Period", min = 2, max = 200)

state {
  let trades_taken = 0
  let next_lot = 0.01
  let last_status = "WAITING"
}

on_init(ctx) {
  next_lot = BaseLot
  draw.table("yoforex_dashboard", position = "top_right", columns = 2, rows = 5, border_color = color.border, bg_color = color.bg)
  draw.table_cell("yoforex_dashboard", 0, 0, "YoForex Private EA v3.16", color.yellow)
  draw.table_cell("yoforex_dashboard", 1, 0, "INIT", color.info)
}

on_bar(ctx) {
  let ema_fast = ta.ema(close, EmaLen)
  plot(ema_fast, title = "YoForex EMA", color = color.yellow, line_width = 2)
  bgcolor(close >= open ? color.new(color.profit, 90) : color.new(color.loss, 90))
  barcolor(close >= open ? color.profit : color.loss)

  let can_trade = account.balance > 0 and account.free_margin > 0 and spread <= MaxSpread

  if is_realtime == 1 and is_bar_closed == 1 and can_trade and position.count == 0 and close >= open {
    trades_taken = trades_taken + 1
    last_status = "BUY ACTIVE"
    trade.buy(lots = next_lot, comment = "YoForex Private EA BUY")
    alert("YoForex BUY", "Opened BUY 0.01 on XAUUSD")
  }

  draw.table("yoforex_dashboard", position = "top_right", columns = 2, rows = 5, border_color = color.border, bg_color = color.bg)
  draw.table_cell("yoforex_dashboard", 0, 0, "YoForex Private EA v3.16", color.yellow)
  draw.table_cell("yoforex_dashboard", 1, 0, last_status, color.profit)
  draw.table_cell("yoforex_dashboard", 0, 1, "Balance", color.text)
  draw.table_cell("yoforex_dashboard", 1, 1, str.tostring(account.balance), color.text)
  draw.table_cell("yoforex_dashboard", 0, 2, "Free Margin", color.text)
  draw.table_cell("yoforex_dashboard", 1, 2, str.tostring(account.free_margin), color.text)
  draw.table_cell("yoforex_dashboard", 0, 3, "Spread", color.text)
  draw.table_cell("yoforex_dashboard", 1, 3, str.tostring(spread), color.info)
  draw.table_cell("yoforex_dashboard", 0, 4, "Positions", color.text)
  draw.table_cell("yoforex_dashboard", 1, 4, str.tostring(position.count), color.text)
}
`;

    const compiled = compileOrrnnSource(yoforexSource, { scriptId: 'yoforex-ea-v316' });
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compiled.ok).toBe(true);
    expect(compiled.rx5Bytes).toBeTruthy();

    // Verify defaultGetAccountState freeMargin fallback when account.freeMargin is 0 while equity > 0.
    useAppStore.setState({
      accountId: '900316',
      account: {
        balance: 90_000,
        equity: 90_000,
        margin: 0,
        freeMargin: 0,
        unrealizedPL: 0,
        marginLevel: 0,
        currency: 'USD',
        leverage: 100,
      },
      positions: [],
    });
    useSettingsStore.getState().updateAutomationSettings({ enableStrategies: true });

    const placeOrderSpy = vi.fn().mockResolvedValue({ id: 9101 });
    const journalSpy = vi.fn();
    const runner = new LocalAlgoRunnerManager({
      placeOrder: placeOrderSpy as unknown as typeof import('../../api/trade').tradingV2Api.placeOrder,
      logJournal: journalSpy,
    });

    const ctxId = 'trading-chart:yoforex-pane';
    const warmupBars: BarInput[] = [
      { time: 1_700_000_000, open: 3555.0, high: 3557.0, low: 3554.0, close: 3556.5, volume: 120, bid: 3556.45, ask: 3556.58, isBarClosed: true },
      { time: 1_700_000_060, open: 3556.5, high: 3558.0, low: 3556.0, close: 3557.8, volume: 140, bid: 3557.74, ask: 3557.87, isBarClosed: true },
    ];

    try {
      const attached = await runner.attachBot({
        contextId: ctxId,
        scriptId: 'yoforex-ea-v316',
        name: 'YoForex Private EA v3.16',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
        warmupBars,
      });

      expect(attached.status).toBe('running');
      expect(placeOrderSpy).not.toHaveBeenCalled();

      const warmupOutputs = runner.getBotOutputs(ctxId, 'XAUUSD');
      expect(warmupOutputs).not.toBeNull();
      expect(warmupOutputs!.tables.some((t) => t.id === 'yoforex_dashboard')).toBe(true);
      expect(warmupOutputs!.bgColors.length).toBeGreaterThan(0);
      expect(warmupOutputs!.barColors.length).toBeGreaterThan(0);
      expect(warmupOutputs!.plots.length).toBeGreaterThan(0);

      const manifest = runner.getBotManifest(ctxId, 'XAUUSD');
      expect(manifest?.overlay).toBe(true);
      expect(manifest?.title).toBe('YoForex Private EA v3.16');

      // Now update account with explicit 90000 freeMargin and feed a live closed M1 bar (spread = 0.13 <= 0.50).
      useAppStore.setState({
        account: {
          balance: 90_000,
          equity: 90_000,
          margin: 0,
          freeMargin: 90_000,
          unrealizedPL: 0,
          marginLevel: 0,
          currency: 'USD',
          leverage: 100,
        },
      });

      await runner.feedBar(
        ctxId,
        {
          time: 1_700_000_120,
          open: 3557.8,
          high: 3559.0,
          low: 3557.5,
          close: 3558.385,
          volume: 95,
          bid: 3558.32,
          ask: 3558.45,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );

      expect(placeOrderSpy).toHaveBeenCalledTimes(1);
      expect(placeOrderSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          login: 900316,
          symbol: 'XAUUSD',
          side: 'buy',
          volume: 0.01,
          comment: 'YoForex Private EA BUY',
        }),
      );

      const stateAfterLive = runner.getAttachedBot(ctxId, 'XAUUSD')!;
      expect(stateAfterLive.ordersSubmitted).toBe(1);
      expect(
        stateAfterLive.logs.some(
          (entry) => entry.message.includes('[ALERT] YoForex BUY:') && entry.message.includes('Opened BUY 0.01 on XAUUSD'),
        ),
      ).toBe(true);

      // Verify freeMargin fallback also passes can_trade when freeMargin is 0 and equity is 90000.
      useAppStore.setState({
        account: {
          balance: 90_000,
          equity: 90_000,
          margin: 500,
          freeMargin: 0,
          unrealizedPL: 0,
          marginLevel: 0,
          currency: 'USD',
          leverage: 100,
        },
      });
      await runner.feedBar(
        ctxId,
        {
          time: 1_700_000_180,
          open: 3558.3,
          high: 3559.5,
          low: 3558.1,
          close: 3559.2,
          volume: 88,
          bid: 3559.14,
          ask: 3559.27,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );
      expect(placeOrderSpy).toHaveBeenCalledTimes(2);
      const outputsAfterFallback = runner.getBotOutputs(ctxId, 'XAUUSD')!;
      const dashTable = outputsAfterFallback.tables.find((t) => t.id === 'yoforex_dashboard')!;
      const freeMarginCell = dashTable.cells.find((c) => c.col === 1 && c.row === 2);
      expect(freeMarginCell?.text).toBe('89500');

      // Verify OrrnnIndicatorHost external overlay API renders onto pane0BaseSeries and cleans up cleanly.
      const attachedPrimitives: unknown[] = [];
      const detachedPrimitives: unknown[] = [];
      const baseSeriesMock = {
        data: () => warmupBars,
        attachPrimitive: vi.fn((p: unknown) => attachedPrimitives.push(p)),
        detachPrimitive: vi.fn((p: unknown) => detachedPrimitives.push(p)),
        createPriceLine: vi.fn(() => ({})),
        removePriceLine: vi.fn(),
        applyOptions: vi.fn(),
        setData: vi.fn(),
      } as unknown as ISeriesApi<SeriesType, Time>;

      const addedPlotSeries: Array<{ setData: ReturnType<typeof vi.fn>; applyOptions: ReturnType<typeof vi.fn> }> = [];
      const chartMock = {
        addSeries: vi.fn(() => {
          const s = {
            setData: vi.fn(),
            applyOptions: vi.fn(),
            attachPrimitive: vi.fn(),
            detachPrimitive: vi.fn(),
            createPriceLine: vi.fn(() => ({})),
            removePriceLine: vi.fn(),
          };
          addedPlotSeries.push(s);
          return s;
        }),
        removeSeries: vi.fn(),
      } as unknown as IChartApi;

      const host = new OrrnnIndicatorHost();
      host.setChart(chartMock, baseSeriesMock);

      const eaOverlayId = `local-ea:${ctxId}`;
      host.upsertExternalOutputs(
        eaOverlayId,
        {
          scriptId: 'yoforex-ea-v316',
          title: 'YoForex Private EA v3.16',
          overlay: true,
          visible: true,
          symbol: 'XAUUSD',
          timeframe: 'M1',
        },
        outputsAfterFallback,
      );

      // External overlays must NOT pollute indicator list, and MUST attach primitive to pane0BaseSeries even when plots exist.
      expect(host.getIndicators()).toHaveLength(0);
      expect(addedPlotSeries).toHaveLength(1);
      expect(baseSeriesMock.attachPrimitive).toHaveBeenCalledTimes(1);

      const snap = host.getLastPrimitiveSnapshot(eaOverlayId);
      expect(snap).not.toBeNull();
      expect(snap!.tables.some((t) => t.id === 'yoforex_dashboard')).toBe(true);
      expect(snap!.barColors.length).toBeGreaterThan(0);
      expect(snap!.bgColors.length).toBeGreaterThan(0);

      // Remove external overlay -> detaches primitive and clears snapshot.
      host.removeExternalOutputs(eaOverlayId);
      expect(baseSeriesMock.detachPrimitive).toHaveBeenCalledTimes(1);
      expect(chartMock.removeSeries).toHaveBeenCalledTimes(1);
      expect(host.getLastPrimitiveSnapshot(eaOverlayId)).toBeNull();

      host.dispose();
    } finally {
      runner.dispose();
    }
  });

  it('routes local bot orders via tradeSocket Binary TCP fast-path with comment, deterministic magic, and UUID v4 clientOrderId without calling REST', async () => {
    const source = `//@orrnn=1
algo("Binary FastPath EA", overlay = true)
if is_bar_closed and close > open {
  trade.buy(lots = 0.01, sl = 3540.0, tp = 3580.0, comment = "YoForex FastPath")
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-binary-fastpath' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const restPlaceOrderSpy = vi.spyOn(tradingV2Api, 'placeOrder');
    const socketPlaceOrder = vi.fn().mockResolvedValue({
      type: 'order_filled',
      status: 'filled',
      success: true,
      request_id: 'req-1',
      client_order_id: 'coid-1',
      data: {
        position_ticket: 55101,
        order_ticket: 55101,
        symbol: 'XAUUSD',
        side: 'buy',
        volume: 0.01,
        price: 3558.45,
        status: 'filled',
      },
    });

    const expectedMagic = deriveLocalBotMagic('ea-binary-fastpath', 'XAUUSD');
    expect(expectedMagic).toBeGreaterThanOrEqual(100_000);
    expect(expectedMagic).toBeLessThanOrEqual(999_999);
    expect(deriveLocalBotMagic('ea-binary-fastpath', 'xauusd')).toBe(expectedMagic);

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      tradeSocket: {
        isReadyForOrders: () => true,
        placeOrder: socketPlaceOrder,
      },
      getAccountLogin: () => 900316,
      logJournal: vi.fn(),
    });

    try {
      await runner.attachBot({
        contextId: 'chart-fastpath',
        scriptId: 'ea-binary-fastpath',
        name: 'Binary FastPath EA',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
      });

      await runner.feedBar('chart-fastpath', {
        time: 1_700_000_120,
        open: 3557.0,
        high: 3559.0,
        low: 3556.5,
        close: 3558.45,
        volume: 100,
        isBarClosed: true,
        isRealtime: true,
      });

      expect(socketPlaceOrder).toHaveBeenCalledTimes(1);
      expect(restPlaceOrderSpy).not.toHaveBeenCalled();

      const [sentPayload, sentClientOrderId] = socketPlaceOrder.mock.calls[0];
      expect(isTradeOrderUuidV4(sentClientOrderId)).toBe(true);
      expect(sentPayload).toMatchObject({
        account_login: 900316,
        symbol: 'XAUUSD',
        side: 'buy',
        volume: 0.01,
        sl: 3540.0,
        tp: 3580.0,
        comment: 'YoForex FastPath',
        magic: expectedMagic,
      });

      const state = runner.getAttachedBot('chart-fastpath', 'XAUUSD')!;
      expect(state.ordersSubmitted).toBe(1);
      expect(state.ordersRejected).toBe(0);
      expect(state.lastError).toBeNull();
      expect(state.lastRejectionReason).toBeNull();
      expect(state.lastOrderNote).toBe('FILLED BUY 0.01 XAUUSD #55101 @ 3558.45');
    } finally {
      runner.dispose();
    }
  });

  it('falls back to REST with the SAME client_order_id ONLY on TradeSocketTransportError and never retries or falls back on 503 quote policy rejection', async () => {
    const source = `//@orrnn=1
algo("Fallback Guard EA", overlay = true)
if is_bar_closed and close > open {
  trade.buy(lots = 0.01, comment = "fallback-guard")
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-fallback-guard' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    // Case 1: Retryable TradeSocketTransportError -> falls back to REST reusing the EXACT same client_order_id UUID v4.
    const socketTransportErr = vi.fn().mockRejectedValue(
      new TradeSocketTransportError('Binary TCP tunnel unavailable', {
        code: 'BINARY_TUNNEL_UNAVAILABLE',
        orderWasSent: false,
      }),
    );
    const restFallbackSpy = vi.fn().mockResolvedValue({
      ticket: 66202,
      price: 3560.1,
    });

    const fallbackRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      tradeSocket: {
        isReadyForOrders: () => true,
        placeOrder: socketTransportErr,
      },
      placeOrder: restFallbackSpy as unknown as typeof tradingV2Api.placeOrder,
      getAccountLogin: () => 900316,
      logJournal: vi.fn(),
    });

    try {
      await fallbackRunner.attachBot({
        contextId: 'chart-fallback',
        scriptId: 'ea-fallback-guard',
        name: 'Fallback Guard EA',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
      });

      await fallbackRunner.feedBar('chart-fallback', {
        time: 1_700_000_180,
        open: 3558.0,
        high: 3561.0,
        low: 3557.5,
        close: 3560.1,
        volume: 80,
        isBarClosed: true,
        isRealtime: true,
      });

      expect(socketTransportErr).toHaveBeenCalledTimes(1);
      expect(restFallbackSpy).toHaveBeenCalledTimes(1);
      const socketClientOrderId = socketTransportErr.mock.calls[0][1];
      const restPayload = restFallbackSpy.mock.calls[0][0];
      expect(isTradeOrderUuidV4(socketClientOrderId)).toBe(true);
      expect(restPayload.client_order_id).toBe(socketClientOrderId);

      const fallbackState = fallbackRunner.getAttachedBot('chart-fallback', 'XAUUSD')!;
      expect(fallbackState.ordersSubmitted).toBe(1);
      expect(fallbackState.ordersRejected).toBe(0);
      expect(fallbackState.lastRejectionReason).toBeNull();
    } finally {
      fallbackRunner.dispose();
    }

    // Case 2: 503 quote policy rejection -> NO REST fallback, NO duplicate retry, increments ordersRejected, sets lastRejectionReason, logs error.
    const quotePolicyMsg = 'instrument quote source/version differs from approved quote policy for XAUUSD';
    const socketQuotePolicyReject = vi.fn().mockRejectedValue(
      new ApiError(503, quotePolicyMsg),
    );
    const restNeverCalled = vi.fn();
    const journalSpy = vi.fn();

    const rejectRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      tradeSocket: {
        isReadyForOrders: () => true,
        placeOrder: socketQuotePolicyReject,
      },
      placeOrder: restNeverCalled as unknown as typeof tradingV2Api.placeOrder,
      getAccountLogin: () => 900316,
      logJournal: journalSpy,
    });

    try {
      await rejectRunner.attachBot({
        contextId: 'chart-reject',
        scriptId: 'ea-fallback-guard',
        name: 'Fallback Guard EA',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
      });

      await rejectRunner.feedBar('chart-reject', {
        time: 1_700_000_240,
        open: 3560.0,
        high: 3562.0,
        low: 3559.5,
        close: 3561.5,
        volume: 90,
        isBarClosed: true,
        isRealtime: true,
      });

      expect(socketQuotePolicyReject).toHaveBeenCalledTimes(1);
      expect(restNeverCalled).not.toHaveBeenCalled();

      const rejectedState = rejectRunner.getAttachedBot('chart-reject', 'XAUUSD')!;
      expect(rejectedState.ordersSubmitted).toBe(0);
      expect(rejectedState.ordersRejected).toBe(1);
      expect(rejectedState.lastError).toBe(quotePolicyMsg);
      expect(rejectedState.lastRejectionReason).toBe(quotePolicyMsg);
      expect(rejectedState.lastOrderNote).toBe(`REJECTED (BUY): ${quotePolicyMsg}`);
      expect(
        rejectedState.logs.some(
          (entry) => entry.level === 'error' && entry.message.includes(quotePolicyMsg),
        ),
      ).toBe(true);
      expect(journalSpy).toHaveBeenCalledWith(
        'error',
        expect.stringContaining(quotePolicyMsg),
      );

      // TradeSocketOrderRejectedError also never falls back to REST.
      socketQuotePolicyReject.mockRejectedValueOnce(
        new TradeSocketOrderRejectedError(quotePolicyMsg, { code: 'QUOTE_POLICY_MISMATCH' }),
      );
      await rejectRunner.feedBar('chart-reject', {
        time: 1_700_000_300,
        open: 3561.0,
        high: 3563.0,
        low: 3560.5,
        close: 3562.5,
        volume: 75,
        isBarClosed: true,
        isRealtime: true,
      });

      expect(socketQuotePolicyReject).toHaveBeenCalledTimes(2);
      expect(restNeverCalled).not.toHaveBeenCalled();
      expect(rejectRunner.getAttachedBot('chart-reject', 'XAUUSD')!.ordersRejected).toBe(2);
    } finally {
      rejectRunner.dispose();
    }
  });

  it('routes Desktop Binary TCP market orders to binaryOrdersApi.placeMarketOrder even when tradeSocket is not ready, with zero tradeSocket or REST calls', async () => {
    const source = `//@orrnn=1
algo("Desktop Binary Buy EA", overlay = true)
if is_bar_closed and close > open {
  trade.buy(lots = 0.02, sl = 3540.0, tp = 3590.0, comment = "Desktop Binary BUY")
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-desktop-binary-buy' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const expectedMagic = deriveLocalBotMagic('ea-desktop-binary-buy', 'XAUUSD');
    const binaryPlaceMarketOrder = vi.fn().mockResolvedValue({
      position_ticket: 88101,
      price: 3562.4,
    });
    const socketPlaceOrder = vi.fn();
    const restPlaceOrder = vi.fn();
    const globalRestSpy = vi.spyOn(tradingV2Api, 'placeOrder');

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      isBinaryTcpEnabled: () => true,
      binaryOrdersApi: {
        placeMarketOrder: binaryPlaceMarketOrder,
      },
      tradeSocket: {
        isReadyForOrders: () => false,
        placeOrder: socketPlaceOrder,
      },
      placeOrder: restPlaceOrder as unknown as typeof tradingV2Api.placeOrder,
      getAccountLogin: () => 900316,
      logJournal: vi.fn(),
    });

    try {
      await runner.attachBot({
        contextId: 'chart-desktop-buy',
        scriptId: 'ea-desktop-binary-buy',
        name: 'Desktop Binary Buy EA',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
      });

      await runner.feedBar('chart-desktop-buy', {
        time: 1_700_000_120,
        open: 3560.0,
        high: 3563.0,
        low: 3559.5,
        close: 3562.4,
        volume: 110,
        isBarClosed: true,
        isRealtime: true,
      });

      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(1);
      expect(socketPlaceOrder).not.toHaveBeenCalled();
      expect(restPlaceOrder).not.toHaveBeenCalled();
      expect(globalRestSpy).not.toHaveBeenCalled();

      const sentPayload = binaryPlaceMarketOrder.mock.calls[0][0];
      expect(isTradeOrderUuidV4(sentPayload.client_order_id)).toBe(true);
      expect(sentPayload).toMatchObject({
        login: 900316,
        account_login: 900316,
        symbol: 'XAUUSD',
        side: 'buy',
        volume: 0.02,
        price_sl: 3540.0,
        sl: 3540.0,
        price_tp: 3590.0,
        tp: 3590.0,
        comment: 'Desktop Binary BUY',
        magic: expectedMagic,
      });

      const state = runner.getAttachedBot('chart-desktop-buy', 'XAUUSD')!;
      expect(state.ordersSubmitted).toBe(1);
      expect(state.ordersRejected).toBe(0);
      expect(state.lastOrderNote).toBe('FILLED BUY 0.02 XAUUSD #88101 @ 3562.4');
    } finally {
      runner.dispose();
    }

    // Also verify default production ordersApi.placeMarketOrder is invoked when binaryOrdersApi is not injected.
    const defaultOrdersSpy = vi.spyOn(ordersApi, 'placeMarketOrder').mockResolvedValue({
      position_ticket: 88102,
      price: 3564.1,
    } as unknown as Awaited<ReturnType<typeof ordersApi.placeMarketOrder>>);

    const defaultRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      isBinaryTcpEnabled: () => true,
      getAccountLogin: () => 900316,
      logJournal: vi.fn(),
    });

    try {
      await defaultRunner.attachBot({
        contextId: 'chart-desktop-default-api',
        scriptId: 'ea-desktop-binary-buy',
        name: 'Desktop Binary Buy EA',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
      });

      await defaultRunner.feedBar('chart-desktop-default-api', {
        time: 1_700_000_180,
        open: 3562.0,
        high: 3565.0,
        low: 3561.5,
        close: 3564.1,
        volume: 95,
        isBarClosed: true,
        isRealtime: true,
      });

      expect(defaultOrdersSpy).toHaveBeenCalledTimes(1);
      expect(globalRestSpy).not.toHaveBeenCalled();
      expect(defaultOrdersSpy.mock.calls[0][0]).toMatchObject({
        login: 900316,
        account_login: 900316,
        symbol: 'XAUUSD',
        side: 'buy',
        volume: 0.02,
        comment: 'Desktop Binary BUY',
        magic: expectedMagic,
      });
    } finally {
      defaultRunner.dispose();
    }
  });

  it('routes Desktop Binary TCP buy_limit, close, modify, and cancel intents to binaryOrdersApi and binaryPositionsApi', async () => {
    const source = `//@orrnn=1
algo("Desktop Binary Actions EA", overlay = true)
if is_bar_closed {
  trade.buy_limit(lots = 0.05, price = 1.08, sl = 1.075, tp = 1.09, comment = "desktop-limit")
  trade.modify(sl = 1.081, tp = 1.095)
  trade.close()
  trade.cancel()
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-desktop-actions' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const expectedMagic = deriveLocalBotMagic('ea-desktop-actions', 'EURUSD');
    const binaryPlacePending = vi.fn().mockResolvedValue({ order_ticket: 71001 });
    const binaryCancelOrder = vi.fn().mockResolvedValue(undefined);
    const binaryClosePosition = vi.fn().mockResolvedValue({ ticket: 81001 });
    const binaryModifyPosition = vi.fn().mockResolvedValue({ id: '81001' });

    const restPendingSpy = vi.spyOn(tradingV2Api, 'placePendingOrder');
    const restCloseSpy = vi.spyOn(tradingV2Api, 'closePosition');
    const restModifySpy = vi.spyOn(tradingV2Api, 'modifyPosition');
    const restCancelSpy = vi.spyOn(tradingV2Api, 'cancelPendingOrder');

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      isBinaryTcpEnabled: () => true,
      binaryOrdersApi: {
        placePendingOrder: binaryPlacePending,
        cancelOrder: binaryCancelOrder,
      },
      binaryPositionsApi: {
        closePosition: binaryClosePosition,
        modifyPosition: binaryModifyPosition,
      },
      getAccountLogin: () => 500123,
      getOpenPositionsForSymbol: () => [{ ticket: 81001, volume: 0.05, symbol: 'EURUSD' }],
      getPendingOrdersForSymbol: () => [{ ticket: 71001, symbol: 'EURUSD' }],
      logJournal: vi.fn(),
    });

    try {
      await runner.attachBot({
        contextId: 'chart-desktop-actions',
        scriptId: 'ea-desktop-actions',
        name: 'Desktop Binary Actions EA',
        symbol: 'EURUSD',
        timeframe: 'M5',
        rx5Bytes: compiled.rx5Bytes!,
      });

      await runner.feedBar('chart-desktop-actions', {
        time: 1_700_000_300,
        open: 1.085,
        high: 1.088,
        low: 1.084,
        close: 1.087,
        volume: 42,
        isBarClosed: true,
        isRealtime: true,
      });

      expect(binaryPlacePending).toHaveBeenCalledTimes(1);
      const pendingPayload = binaryPlacePending.mock.calls[0][0];
      expect(isTradeOrderUuidV4(pendingPayload.client_order_id)).toBe(true);
      expect(pendingPayload).toMatchObject({
        login: 500123,
        account_login: 500123,
        symbol: 'EURUSD',
        side: 'buy',
        type: 'buy_limit',
        volume: 0.05,
        price: 1.08,
        price_sl: 1.075,
        sl: 1.075,
        price_tp: 1.09,
        tp: 1.09,
        comment: 'desktop-limit',
        magic: expectedMagic,
      });

      expect(binaryModifyPosition).toHaveBeenCalledTimes(1);
      expect(binaryModifyPosition).toHaveBeenCalledWith(81001, { price_sl: 1.081, price_tp: 1.095 });

      expect(binaryClosePosition).toHaveBeenCalledTimes(1);
      expect(binaryClosePosition).toHaveBeenCalledWith(
        81001,
        expect.objectContaining({ account_login: 500123 }),
      );
      expect(isTradeOrderUuidV4(binaryClosePosition.mock.calls[0][1]?.client_order_id)).toBe(true);

      expect(binaryCancelOrder).toHaveBeenCalledTimes(1);
      expect(binaryCancelOrder).toHaveBeenCalledWith(71001);

      expect(restPendingSpy).not.toHaveBeenCalled();
      expect(restCloseSpy).not.toHaveBeenCalled();
      expect(restModifySpy).not.toHaveBeenCalled();
      expect(restCancelSpy).not.toHaveBeenCalled();

      const state = runner.getAttachedBot('chart-desktop-actions', 'EURUSD')!;
      expect(state.ordersSubmitted).toBe(4);
      expect(state.ordersRejected).toBe(0);
    } finally {
      runner.dispose();
    }
  });

  it('records Desktop Binary TCP rejection cleanly without REST fallback or duplicate orders on the same bar', async () => {
    const source = `//@orrnn=1
algo("Desktop Reject Guard EA", overlay = true)
if not is_bar_closed {
  trade.buy(lots = 0.01, comment = "desktop-reject-guard")
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-desktop-reject' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const rejectReason = 'Binary TCP channel rejected order: insufficient margin';
    const binaryPlaceMarketOrder = vi.fn().mockRejectedValue(new ApiError(503, rejectReason));
    const restPlaceOrder = vi.fn();
    const globalRestSpy = vi.spyOn(tradingV2Api, 'placeOrder');
    const journalSpy = vi.fn();

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      isBinaryTcpEnabled: () => true,
      binaryOrdersApi: {
        placeMarketOrder: binaryPlaceMarketOrder,
      },
      placeOrder: restPlaceOrder as unknown as typeof tradingV2Api.placeOrder,
      getAccountLogin: () => 900316,
      logJournal: journalSpy,
    });

    try {
      await runner.attachBot({
        contextId: 'chart-desktop-reject',
        scriptId: 'ea-desktop-reject',
        name: 'Desktop Reject Guard EA',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
      });

      const bucket0 = 1_700_000_040;
      await runner.feedTick('chart-desktop-reject', { time: bucket0 + 10, bid: 3560.0, ask: 3560.2, volume: 5 });
      // Second tick on the same bar must NOT fire a duplicate order after rejection.
      await runner.feedTick('chart-desktop-reject', { time: bucket0 + 25, bid: 3560.5, ask: 3560.7, volume: 6 });

      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(1);
      expect(restPlaceOrder).not.toHaveBeenCalled();
      expect(globalRestSpy).not.toHaveBeenCalled();

      const state = runner.getAttachedBot('chart-desktop-reject', 'XAUUSD')!;
      expect(state.ordersRejected).toBe(1);
      expect(state.ordersSubmitted).toBe(0);
      expect(state.lastRejectionReason).toBe(rejectReason);
      expect(state.lastError).toBe(rejectReason);
      expect(state.lastOrderNote).toBe(`REJECTED (BUY): ${rejectReason}`);
      expect(
        state.logs.some((entry) => entry.level === 'error' && entry.message.includes(rejectReason)),
      ).toBe(true);
      expect(journalSpy).toHaveBeenCalledWith('error', expect.stringContaining(rejectReason));
    } finally {
      runner.dispose();
    }
  });

  it('runs a YoForex-style on_bar script in Desktop Binary TCP mode and submits 0.01 lot BUY on the first live M1 bar close', async () => {
    const yoforexOnBarSource = `//@orrnn=1
algo("YoForex Private EA Desktop", overlay = true)

on_bar(ctx) {
  if is_realtime == 1 and is_bar_closed == 1 {
    trade.buy(lots = 0.01, comment = "YoForex Private EA BUY")
  }
}
`;
    const compiled = compileOrrnnSource(yoforexOnBarSource, { scriptId: 'yoforex-desktop-onbar' });
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const expectedMagic = deriveLocalBotMagic('yoforex-desktop-onbar', 'XAUUSD');
    const binaryPlaceMarketOrder = vi.fn().mockResolvedValue({
      position_ticket: 99011,
      price: 3566.5,
    });
    const globalRestSpy = vi.spyOn(tradingV2Api, 'placeOrder');

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      isBinaryTcpEnabled: () => true,
      binaryOrdersApi: {
        placeMarketOrder: binaryPlaceMarketOrder,
      },
      getAccountLogin: () => 900316,
      logJournal: vi.fn(),
    });

    const bucket0 = 1_700_000_040; // exact M1 boundary (divisible by 60)
    const warmupBars: BarInput[] = [
      { time: bucket0 - 60, open: 3562.0, high: 3564.0, low: 3561.5, close: 3563.5, volume: 100, isBarClosed: true },
      { time: bucket0, open: 3563.5, high: 3565.0, low: 3563.0, close: 3564.8, volume: 110, isBarClosed: true },
    ];

    try {
      await runner.attachBot({
        contextId: 'chart-yoforex-desktop',
        scriptId: 'yoforex-desktop-onbar',
        name: 'YoForex Private EA Desktop',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
        warmupBars,
      });

      // Warmup bars must not submit orders.
      expect(binaryPlaceMarketOrder).not.toHaveBeenCalled();

      // Live ticks inside bucket0 (same minute as last warmup bar): forming bar only, no close yet.
      await runner.feedTick('chart-yoforex-desktop', { time: bucket0 + 15, bid: 3565.2, ask: 3565.4, volume: 8 }, 'XAUUSD');
      await runner.feedTick('chart-yoforex-desktop', { time: bucket0 + 45, bid: 3566.4, ask: 3566.6, volume: 12 }, 'XAUUSD');
      expect(binaryPlaceMarketOrder).not.toHaveBeenCalled();

      // First tick in bucket0 + 60 rolls over and closes the live M1 bar -> triggers on_bar BUY!
      await runner.feedTick('chart-yoforex-desktop', { time: bucket0 + 65, bid: 3566.8, ask: 3567.0, volume: 5 }, 'XAUUSD');

      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(1);
      expect(globalRestSpy).not.toHaveBeenCalled();

      const sentPayload = binaryPlaceMarketOrder.mock.calls[0][0];
      expect(isTradeOrderUuidV4(sentPayload.client_order_id)).toBe(true);
      expect(sentPayload).toMatchObject({
        login: 900316,
        account_login: 900316,
        symbol: 'XAUUSD',
        side: 'buy',
        volume: 0.01,
        comment: 'YoForex Private EA BUY',
        magic: expectedMagic,
      });

      const state = runner.getAttachedBot('chart-yoforex-desktop', 'XAUUSD')!;
      expect(state.ordersSubmitted).toBe(1);
      expect(state.ordersRejected).toBe(0);
      expect(state.lastOrderNote).toBe('FILLED BUY 0.01 XAUUSD #99011 @ 3566.5');
    } finally {
      runner.dispose();
    }
  });

  it('persists per-symbol bot settings with exact-key priority and decodes local .rx5 manifest titles', async () => {
    const compiled = compileOrrnnSource(`//@orrnn=1
algo("YoForex Manifest Title EA", overlay = true)
let GridSpacing = input.float(2.0, title = "Grid Spacing", min = 0.00001, max = 100.0, step = 0.00001)
on_bar(ctx) {
  plot(close, title = "Close")
}
`, { scriptId: 'persist-title-ea' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    expect(await decodeLocalRx5ManifestTitle(compiled.rx5Bytes!)).toBe('YoForex Manifest Title EA');
    expect(await decodeLocalRx5ManifestTitle(new Uint8Array([1, 2, 3]))).toBeNull();

    // Script-level fallback entry (no symbol)
    savePersistedBotSettings({
      scriptId: 'persist-title-ea',
      symbol: '',
      timeframe: 'M5',
      inputs: { GridSpacing: 5.0 },
      allowLiveTrading: true,
      visible: true,
      updatedAt: '2026-11-26T10:00:00Z',
    });

    // Exact symbol entries for XAUUSD and EURUSD
    savePersistedBotSettings({
      scriptId: 'persist-title-ea',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      inputs: { GridSpacing: 2.0 },
      allowLiveTrading: true,
      visible: true,
      updatedAt: '2026-11-26T10:01:00Z',
    });
    savePersistedBotSettings({
      scriptId: 'persist-title-ea',
      symbol: 'eurusd',
      timeframe: 'M15',
      inputs: { GridSpacing: 0.002 },
      allowLiveTrading: false,
      visible: true,
      allowedTimeframes: ['M15', 'H1'],
      updatedAt: '2026-11-26T10:02:00Z',
    });

    expect(loadPersistedBotSettings('persist-title-ea', 'XAUUSD')?.inputs.GridSpacing).toBe(2.0);
    expect(loadPersistedBotSettings('persist-title-ea', 'EURUSD')).toMatchObject({
      symbol: 'EURUSD',
      timeframe: 'M15',
      inputs: { GridSpacing: 0.002 },
      allowLiveTrading: false,
      allowedTimeframes: ['M15', 'H1'],
    });
    // Unconfigured symbol falls back to scriptId default entry
    expect(loadPersistedBotSettings('persist-title-ea', 'GBPUSD')?.inputs.GridSpacing).toBe(5.0);

    expect(listPersistedBotSettings()).toHaveLength(3);

    deletePersistedBotSettings('persist-title-ea', 'XAUUSD');
    // XAUUSD now falls back to scriptId entry; EURUSD remains intact
    expect(loadPersistedBotSettings('persist-title-ea', 'XAUUSD')?.inputs.GridSpacing).toBe(5.0);
    expect(loadPersistedBotSettings('persist-title-ea', 'EURUSD')?.inputs.GridSpacing).toBe(0.002);

    // Deleting without symbol removes all entries for scriptId
    deletePersistedBotSettings('persist-title-ea');
    expect(listPersistedBotSettings()).toHaveLength(0);
    expect(loadPersistedBotSettings('persist-title-ea', 'EURUSD')).toBeNull();
  });

  it('Dual-Instance Acceptance: runs ONE compiled YoForex .rx5 independently on XAUUSD and EURUSD with 5-decimal precision, isolated spread gates, Binary TCP orders, and restart persistence', async () => {
    const dualSource = `//@orrnn=1
algo("YoForex Dual-Instance Grid EA", overlay = true)

let GridSpacing = input.float(2.00, title = "Grid Spacing", min = 0.00001, max = 100.0, step = 0.00001)
let MaxSpread = input.float(0.50, title = "Max Spread", min = 0.00001, max = 10.0, step = 0.00001)
let BaseTP = input.int(50, title = "Base TP", min = 1, max = 5000)
let TradingSide = input.enum("BUY", title = "Trading Side", options = ["BUY", "SELL", "BOTH"])
let StartingLot = input.float(0.01, title = "Starting Lot", min = 0.01, max = 10.0, step = 0.01)
let MaxLevels = input.int(5, title = "Max Levels", min = 1, max = 50)

on_bar(ctx) {
  plot(close, title = "Ref Close", color = color.yellow, line_width = 1)
  draw.table("grid_dash", position = "top_right", columns = 2, rows = 2, border_color = color.border, bg_color = color.bg)
  draw.table_cell("grid_dash", 0, 0, "BaseTP", color.text)
  draw.table_cell("grid_dash", 1, 0, str.tostring(BaseTP), color.info)
  draw.table_cell("grid_dash", 0, 1, "Side", color.text)
  draw.table_cell("grid_dash", 1, 1, TradingSide, color.profit)

  if is_realtime == 1 and is_bar_closed == 1 and spread <= MaxSpread {
    if TradingSide == "SELL" {
      trade.sell(lots = StartingLot, tp = close - GridSpacing, comment = "YoForex Grid SELL")
    } else {
      trade.buy(lots = StartingLot, tp = close + GridSpacing, comment = "YoForex Grid BUY")
    }
  }
}
`;

    const compiled = compileOrrnnSource(dualSource, { scriptId: 'yoforex-dual-grid' });
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const sharedRx5Bytes = compiled.rx5Bytes!;
    expect(await decodeLocalRx5ManifestTitle(sharedRx5Bytes)).toBe('YoForex Dual-Instance Grid EA');

    const binaryPlaceMarketOrder = vi.fn().mockImplementation(async (req: { symbol: string; side: string; volume: number }) => ({
      position_ticket: req.symbol === 'XAUUSD' ? 4001 : 4002,
      price: req.symbol === 'XAUUSD' ? 3550.2 : 1.10015,
    }));

    const runner1 = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      isBinaryTcpEnabled: () => true,
      binaryOrdersApi: {
        placeMarketOrder: binaryPlaceMarketOrder,
      },
      getAccountLogin: () => 900316,
      logJournal: vi.fn(),
    });

    const ctxId = 'trading-chart:dual-pane';
    try {
      const xauAttached = await runner1.attachBot({
        contextId: ctxId,
        scriptId: 'yoforex-dual-grid',
        name: 'Untitled',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: sharedRx5Bytes,
        inputs: {
          GridSpacing: 2.00,
          MaxSpread: 0.50,
          BaseTP: 50,
          TradingSide: 'BUY',
          StartingLot: 0.05,
          MaxLevels: 5,
        },
      });

      const eurAttached = await runner1.attachBot({
        contextId: ctxId,
        scriptId: 'yoforex-dual-grid',
        name: '',
        symbol: 'EURUSD',
        timeframe: 'M1',
        rx5Bytes: sharedRx5Bytes,
        inputs: {
          GridSpacing: 0.00200,
          MaxSpread: 0.00020,
          BaseTP: 5,
          TradingSide: 'BUY',
          StartingLot: 0.02,
          MaxLevels: 4,
        },
      });

      expect(xauAttached.manifestTitle).toBe('YoForex Dual-Instance Grid EA');
      expect(eurAttached.manifestTitle).toBe('YoForex Dual-Instance Grid EA');
      expect(xauAttached.name).toBe('YoForex Dual-Instance Grid EA');
      expect(eurAttached.name).toBe('YoForex Dual-Instance Grid EA');

      // Verify independent overrides and exact 5-decimal Forex precision
      const xauInputs = runner1.getBotInputs(ctxId, 'XAUUSD')!;
      const eurInputs = runner1.getBotInputs(ctxId, 'EURUSD')!;
      expect(xauInputs).toMatchObject({
        GridSpacing: 2.0,
        MaxSpread: 0.5,
        BaseTP: 50,
        TradingSide: 'BUY',
        StartingLot: 0.05,
        MaxLevels: 5,
      });
      expect(eurInputs).toMatchObject({
        GridSpacing: 0.00200,
        MaxSpread: 0.00020,
        BaseTP: 5,
        TradingSide: 'BUY',
        StartingLot: 0.02,
        MaxLevels: 4,
      });
      expect(eurInputs.GridSpacing).toBe(0.002);
      expect(eurInputs.MaxSpread).toBe(0.0002);

      // EURUSD spread = 0.00030 > MaxSpread (0.00020) -> MUST be rejected by EURUSD EA
      await runner1.feedBar(
        ctxId,
        {
          time: 1_700_000_060,
          open: 1.1000,
          high: 1.1004,
          low: 1.0999,
          close: 1.10015,
          volume: 50,
          bid: 1.10000,
          ask: 1.10030,
          isBarClosed: true,
          isRealtime: true,
        },
        'EURUSD',
      );
      expect(binaryPlaceMarketOrder).not.toHaveBeenCalled();

      // EURUSD spread = 0.00015 <= MaxSpread (0.00020) -> MUST execute EURUSD BUY via Binary TCP
      await runner1.feedBar(
        ctxId,
        {
          time: 1_700_000_120,
          open: 1.1000,
          high: 1.1003,
          low: 1.0999,
          close: 1.10000,
          volume: 65,
          bid: 1.10000,
          ask: 1.10015,
          isBarClosed: true,
          isRealtime: true,
        },
        'EURUSD',
      );
      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(1);
      const eurOrder = binaryPlaceMarketOrder.mock.calls[0][0];
      expect(eurOrder).toMatchObject({
        symbol: 'EURUSD',
        side: 'buy',
        volume: 0.02,
        magic: deriveLocalBotMagic('yoforex-dual-grid', 'EURUSD'),
      });
      expect(eurOrder.tp).toBeCloseTo(1.10200, 5);

      // XAUUSD spread = 0.20 <= MaxSpread (0.50) -> MUST execute XAUUSD BUY via Binary TCP
      await runner1.feedBar(
        ctxId,
        {
          time: 1_700_000_120,
          open: 3549.0,
          high: 3551.0,
          low: 3548.5,
          close: 3550.0,
          volume: 120,
          bid: 3550.00,
          ask: 3550.20,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );
      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(2);
      const xauOrder = binaryPlaceMarketOrder.mock.calls[1][0];
      expect(xauOrder).toMatchObject({
        symbol: 'XAUUSD',
        side: 'buy',
        volume: 0.05,
        magic: deriveLocalBotMagic('yoforex-dual-grid', 'XAUUSD'),
      });
      expect(xauOrder.tp).toBeCloseTo(3552.0, 4);
      expect(xauOrder.magic).not.toBe(eurOrder.magic);
    } finally {
      runner1.dispose();
    }

    // Simulate terminal restart: brand-new manager re-attaches with sharedRx5Bytes and NO explicit inputs
    const runner2 = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      isBinaryTcpEnabled: () => true,
      binaryOrdersApi: {
        placeMarketOrder: binaryPlaceMarketOrder,
      },
      getAccountLogin: () => 900316,
      logJournal: vi.fn(),
    });

    try {
      const restoredXau = await runner2.attachBot({
        contextId: ctxId,
        scriptId: 'yoforex-dual-grid',
        name: 'YoForex Dual-Instance Grid EA',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: sharedRx5Bytes,
      });
      const restoredEur = await runner2.attachBot({
        contextId: ctxId,
        scriptId: 'yoforex-dual-grid',
        name: 'YoForex Dual-Instance Grid EA',
        symbol: 'EURUSD',
        timeframe: 'M1',
        rx5Bytes: sharedRx5Bytes,
      });

      expect(restoredXau.inputs).toMatchObject({
        GridSpacing: 2.0,
        MaxSpread: 0.5,
        BaseTP: 50,
        TradingSide: 'BUY',
        StartingLot: 0.05,
        MaxLevels: 5,
      });
      expect(restoredEur.inputs).toMatchObject({
        GridSpacing: 0.002,
        MaxSpread: 0.0002,
        BaseTP: 5,
        TradingSide: 'BUY',
        StartingLot: 0.02,
        MaxLevels: 4,
      });
      expect(restoredXau.manifestTitle).toBe('YoForex Dual-Instance Grid EA');
      expect(restoredEur.manifestTitle).toBe('YoForex Dual-Instance Grid EA');
    } finally {
      runner2.dispose();
    }
  });

  it('supports safe updateBotInputs without recompilation, preserves counters & bar dedup, guards open-position direction flips, honors allowLiveTrading & visible/allowedTimeframes, and awaits in-flight orders', async () => {
    const source = `//@orrnn=1
algo("Safe Update Guard EA", overlay = true)

let GridSpacing = input.float(2.00, title = "Grid Spacing", min = 0.00001, max = 50.0, step = 0.00001)
let BaseTP = input.int(50, title = "Base TP", min = 1, max = 1000)
let TradingSide = input.enum("BUY", title = "Trading Side", options = ["BUY", "SELL", "BOTH"])
let StartingLot = input.float(0.05, title = "Starting Lot", min = 0.01, max = 5.0, step = 0.01)
let MaxLevels = input.int(4, title = "Max Levels", min = 1, max = 20)

on_bar(ctx) {
  plot(close, title = "Guard Close", color = color.yellow, line_width = 1)
  if is_realtime == 1 and is_bar_closed == 1 {
    if TradingSide == "SELL" {
      trade.sell(lots = StartingLot, tp = close - GridSpacing, comment = "SafeUpdate SELL")
    } else {
      trade.buy(lots = StartingLot, tp = close + GridSpacing, comment = "SafeUpdate BUY")
    }
  }
}
`;

    const compiled = compileOrrnnSource(source, { scriptId: 'safe-update-ea' });
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    let openPositions: Array<{ ticket: number | string; volume: number; symbol: string; side?: string }> = [];
    let pendingResolve: ((val: unknown) => void) | null = null;
    const binaryPlaceMarketOrder = vi.fn().mockImplementation(() => {
      if (pendingResolve === undefined) {
        return Promise.resolve({ position_ticket: 5001, price: 3560.0 });
      }
      return Promise.resolve({ position_ticket: 5001, price: 3560.0 });
    });

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      isBinaryTcpEnabled: () => true,
      binaryOrdersApi: {
        placeMarketOrder: binaryPlaceMarketOrder,
      },
      getAccountLogin: () => 900316,
      getOpenPositionsForSymbol: () => openPositions,
      getAccountState: () => ({
        balance: 50_000,
        equity: 50_000,
        freeMargin: 49_000,
        margin: 1_000,
        positionSize: openPositions.reduce((acc, p) => acc + (p.side === 'SELL' ? -p.volume : p.volume), 0),
        positionAvgPrice: openPositions.length > 0 ? 3560.0 : 0,
        positionPnl: 0,
        positionCount: openPositions.length,
      }),
      logJournal: vi.fn(),
    });

    const ctxId = 'trading-chart:safe-update';
    try {
      await runner.attachBot({
        contextId: ctxId,
        scriptId: 'safe-update-ea',
        name: 'Safe Update Guard EA',
        symbol: 'XAUUSD',
        timeframe: 'M1',
        rx5Bytes: compiled.rx5Bytes!,
        warmupBars: [
          { time: 1_700_000_000, open: 3558.0, high: 3560.0, low: 3557.5, close: 3559.5, volume: 100, isBarClosed: true },
        ],
      });

      const retainedBytes = runner.getBotRx5Bytes(ctxId, 'XAUUSD');
      expect(retainedBytes).toBeInstanceOf(Uint8Array);
      expect(Array.from(retainedBytes!)).toEqual(Array.from(compiled.rx5Bytes!));

      // Live bar 1 at t = 1_700_000_060 -> places 1st BUY (0.05 lot, tp = close + 2.00)
      await runner.feedBar(
        ctxId,
        {
          time: 1_700_000_060,
          open: 3559.5,
          high: 3561.0,
          low: 3559.0,
          close: 3560.0,
          volume: 90,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );
      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(1);
      expect(runner.getAttachedBot(ctxId, 'XAUUSD')!.ordersSubmitted).toBe(1);

      // Update inputs without recompilation (including int rounding/clamping & enum fallback)
      const updateRes = await runner.updateBotInputs(
        ctxId,
        {
          GridSpacing: 3.5,
          StartingLot: 0.12,
          BaseTP: 1500, // clamped to max = 1000
          MaxLevels: 2.6, // rounded to 3
        },
        { symbol: 'XAUUSD' },
      );
      expect(updateRes.ok).toBe(true);
      expect(updateRes.state?.ordersSubmitted).toBe(1);
      expect(updateRes.state?.inputs).toMatchObject({
        GridSpacing: 3.5,
        StartingLot: 0.12,
        BaseTP: 1000,
        MaxLevels: 3,
      });
      expect(
        updateRes.state?.logs.some((entry) => entry.message.includes('Updated strategy inputs (no recompile)')),
      ).toBe(true);

      // Re-feeding the SAME bar timestamp must NOT fire a duplicate order (dispatchedBarSignals preserved)
      await runner.feedBar(
        ctxId,
        {
          time: 1_700_000_060,
          open: 3559.5,
          high: 3561.0,
          low: 3559.0,
          close: 3560.0,
          volume: 90,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );
      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(1);

      // Next bar uses updated inputs (StartingLot = 0.12, GridSpacing = 3.5)
      await runner.feedBar(
        ctxId,
        {
          time: 1_700_000_120,
          open: 3560.0,
          high: 3562.0,
          low: 3559.5,
          close: 3561.0,
          volume: 95,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );
      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(2);
      expect(binaryPlaceMarketOrder.mock.calls[1][0]).toMatchObject({
        symbol: 'XAUUSD',
        side: 'buy',
        volume: 0.12,
      });
      expect(binaryPlaceMarketOrder.mock.calls[1][0].tp).toBeCloseTo(3564.5, 4);

      // Simulate 2 open BUY positions on XAUUSD -> unsafe direction flip & MaxLevels reduction must be refused!
      openPositions = [
        { ticket: 5001, volume: 0.05, symbol: 'XAUUSD', side: 'BUY' },
        { ticket: 5002, volume: 0.12, symbol: 'XAUUSD', side: 'BUY' },
      ];

      const safetyCheck = runner.checkUnsafeInputChanges(
        ctxId,
        { TradingSide: 'SELL', MaxLevels: 1 },
        'XAUUSD',
      );
      expect(safetyCheck.unsafe).toBe(true);
      expect(safetyCheck.openPositionsCount).toBe(2);
      expect(safetyCheck.reasons.length).toBeGreaterThanOrEqual(2);

      const refused = await runner.updateBotInputs(
        ctxId,
        { TradingSide: 'SELL' },
        { symbol: 'XAUUSD' },
      );
      expect(refused.ok).toBe(false);
      expect(refused.openPositionsCount).toBe(2);
      expect(refused.unsafeReasons?.length).toBeGreaterThan(0);
      expect(runner.getBotInputs(ctxId, 'XAUUSD')?.TradingSide).toBe('BUY');

      // Explicit forceApplyWithOpenPositions allows direction flip to SELL
      const forced = await runner.updateBotInputs(
        ctxId,
        { TradingSide: 'SELL' },
        { symbol: 'XAUUSD', forceApplyWithOpenPositions: true },
      );
      expect(forced.ok).toBe(true);
      expect(forced.state?.inputs.TradingSide).toBe('SELL');

      await runner.feedBar(
        ctxId,
        {
          time: 1_700_000_180,
          open: 3561.0,
          high: 3562.5,
          low: 3560.0,
          close: 3560.5,
          volume: 85,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );
      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(3);
      expect(binaryPlaceMarketOrder.mock.calls[2][0]).toMatchObject({
        symbol: 'XAUUSD',
        side: 'sell',
        volume: 0.12,
      });

      // Test in-flight order reconciliation before VM swap
      let inFlightSettled = false;
      binaryPlaceMarketOrder.mockImplementationOnce(
        () => new Promise((resolve) => {
          pendingResolve = (val: unknown) => {
            inFlightSettled = true;
            resolve(val);
          };
        }),
      );
      const feedPromise = runner.feedBar(
        ctxId,
        {
          time: 1_700_000_240,
          open: 3560.5,
          high: 3561.0,
          low: 3559.0,
          close: 3559.5,
          volume: 70,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );
      const updateWhileInFlight = runner.updateBotInputs(
        ctxId,
        { StartingLot: 0.08 },
        { symbol: 'XAUUSD' },
      );

      // Update must wait until in-flight order settles
      await Promise.resolve();
      expect(inFlightSettled).toBe(false);
      pendingResolve!({ position_ticket: 5004, price: 3559.5 });
      const [, reconciledRes] = await Promise.all([feedPromise, updateWhileInFlight]);
      expect(inFlightSettled).toBe(true);
      expect(reconciledRes.ok).toBe(true);
      expect(reconciledRes.state?.ordersSubmitted).toBe(4);
      expect(reconciledRes.state?.inputs.StartingLot).toBe(0.08);

      // Per-bot allowLiveTrading = false blocks orders even while global Algo Trading is ON
      const disableLiveRes = await runner.updateBotInputs(
        ctxId,
        {},
        { symbol: 'XAUUSD', allowLiveTrading: false },
      );
      expect(disableLiveRes.ok).toBe(true);
      expect(disableLiveRes.state?.allowLiveTrading).toBe(false);

      const callsBeforeBlock = binaryPlaceMarketOrder.mock.calls.length;
      await runner.feedBar(
        ctxId,
        {
          time: 1_700_000_300,
          open: 3559.5,
          high: 3560.0,
          low: 3558.0,
          close: 3558.5,
          volume: 80,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );
      expect(binaryPlaceMarketOrder).toHaveBeenCalledTimes(callsBeforeBlock);
      const blockedState = runner.getAttachedBot(ctxId, 'XAUUSD')!;
      expect(blockedState.ordersBlocked).toBeGreaterThanOrEqual(1);
      expect(blockedState.lastOrderNote).toBe('Allow Algo Trading is disabled in strategy properties');

      // Visualization gating: visible = false & allowedTimeframes filtering
      expect(runner.getBotOutputs(ctxId, 'XAUUSD')).not.toBeNull();

      await runner.updateBotInputs(ctxId, {}, { symbol: 'XAUUSD', visible: false });
      expect(runner.getBotOutputs(ctxId, 'XAUUSD')).toBeNull();

      await runner.updateBotInputs(
        ctxId,
        {},
        { symbol: 'XAUUSD', visible: true, allowedTimeframes: ['H1', 'H4'] },
      );
      expect(runner.getBotOutputs(ctxId, 'XAUUSD')).toBeNull();

      await runner.updateBotInputs(
        ctxId,
        {},
        { symbol: 'XAUUSD', visible: true, allowedTimeframes: ['M1', 'M5'] },
      );
      expect(runner.getBotOutputs(ctxId, 'XAUUSD')).not.toBeNull();
    } finally {
      runner.dispose();
    }
  });

  it('hydrates full positions, pending orders, symbol metadata, timeframe, on_timer, on_trade, and on_deinit hooks', async () => {
    const source = `//@orrnn=1
algo("Full M4 Lifecycle EA", overlay = true)

on_timer {
  alert("TimerHook", str.format("t={0}", timer.now()))
}
on_trade {
  alert("TradeHook", str.format("{0}:{1}", trade.event_type(), trade.event_ticket()))
}
on_deinit {
  alert("DeinitHook", "clean-exit")
}

let sym = symbol.name()
let tf = timeframe.period()
let p_tot = position.total("XAUUSD")
let p_all = position.total()
let p_tkt = position.ticket(0)
let o_tot = order.total("XAUUSD")
let cur = account.currency()
let lev = account.leverage()
alert("Snapshot", str.format("{0}:{1}:p={2}/{3}:t={4}:o={5}:{6}:{7}", sym, tf, p_tot, p_all, p_tkt, o_tot, cur, lev))
if is_bar_closed {
  trade.buy(lots = 0.05, comment = "m4-life")
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-m4-lifecycle' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    useAppStore.setState({
      accountId: '500999',
      account: {
        balance: 25_000,
        equity: 25_240,
        margin: 400,
        freeMargin: 24_840,
        unrealizedPL: 240,
        marginLevel: 6310,
        currency: 'USD',
        leverage: 200,
      },
      positions: [
        {
          id: 9101,
          symbol: 'XAUUSD',
          side: 'BUY',
          volume: 0.25,
          openPrice: 3550.0,
          currentPrice: 3558.0,
          openTime: '2026-11-27T10:00:00Z',
          sl: 3540.0,
          tp: 3580.0,
          swap: -1.5,
          commission: -2.0,
          unrealizedPnL: 200.0,
          comment: 'pos-xau',
        },
        {
          id: 9102,
          symbol: 'EURUSD',
          side: 'SELL',
          volume: 0.1,
          openPrice: 1.09,
          currentPrice: 1.086,
          openTime: '2026-11-27T10:05:00Z',
          sl: 1.095,
          tp: 1.08,
          swap: 0,
          commission: -0.7,
          unrealizedPnL: 40.0,
          comment: 'pos-eur',
        },
      ],
      orders: [
        {
          id: '7201',
          symbol: 'XAUUSD',
          type: 'LIMIT',
          side: 'BUY',
          volume: 0.15,
          price: 3530.0,
          sl: 3510.0,
          tp: 3560.0,
          status: 'PENDING',
          createdAt: '2026-11-27T10:02:00Z',
        },
      ],
      ticks: {
        XAUUSD: {
          symbol: 'XAUUSD',
          bid: 3558.1,
          ask: 3558.35,
          spread: 0.25,
          digits: 2,
          timestamp: 1_700_000_060_000,
        },
      },
    });

    const placeOrder = vi.fn().mockResolvedValue({ position_ticket: 99101, price: 3558.35 });
    const logs: Array<{ level: string; message: string }> = [];
    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      placeOrder: placeOrder as unknown as typeof tradingV2Api.placeOrder,
      getAccountLogin: () => 500999,
      logJournal: (level, message) => logs.push({ level, message }),
    });

    try {
      await runner.attachBot({
        contextId: 'chart-m4-life',
        scriptId: 'ea-m4-lifecycle',
        name: 'Full M4 Lifecycle EA',
        symbol: 'XAUUSD',
        timeframe: 'M15',
        rx5Bytes: compiled.rx5Bytes!,
        persistSettings: false,
      });

      await runner.feedBar(
        'chart-m4-life',
        {
          time: 1_700_000_120,
          open: 3557.0,
          high: 3559.0,
          low: 3556.5,
          close: 3558.5,
          volume: 110,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );

      expect(placeOrder).toHaveBeenCalledTimes(1);
      expect(logs.some((l) => l.message.includes('[ALERT] Snapshot: XAUUSD:15m:p=1/2:t=9101:o=1:USD:200'))).toBe(true);
      expect(logs.some((l) => l.message.includes('[ALERT] TimerHook: t=1700000120'))).toBe(true);
      expect(logs.some((l) => l.message.includes('[ALERT] TradeHook: fill:99101'))).toBe(true);
      expect(runner.getAttachedBot('chart-m4-life', 'XAUUSD')?.lastExecutionResult).toMatchObject({
        action: 'buy',
        status: 'filled',
        ticket: 99101,
        price: 3558.35,
      });

      expect(runner.detachBot('chart-m4-life', 'XAUUSD')).toBe(true);
      expect(logs.some((l) => l.message.includes('[ALERT] DeinitHook: clean-exit'))).toBe(true);
    } finally {
      runner.dispose();
    }
  });

  it('dispatches buy_stop_limit (with price_limit & expiration) and routes trade.modify_order to modifyPendingOrder', async () => {
    const source = `//@orrnn=1
algo("StopLimit & ModifyPending EA", overlay = true)
if is_bar_closed {
  trade.buy_stop_limit(lots = 0.04, price = 3570.0, stop_limit_price = 3571.5, sl = 3550.0, tp = 3600.0, expiration = 1700003600, comment = "stop-lim")
  trade.modify_order(ticket = 7001, price = 3568.0, stop_limit_price = 3569.5, sl = 3548.0, tp = 3598.0)
}
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'ea-stop-limit' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const placePendingOrder = vi.fn().mockResolvedValue({ order_ticket: 7009 });
    const modifyPendingOrder = vi.fn().mockResolvedValue({ id: 7001 });
    const modifyPosition = vi.fn().mockResolvedValue({ id: 7001 });

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      placePendingOrder: placePendingOrder as unknown as typeof tradingV2Api.placePendingOrder,
      modifyPendingOrder: modifyPendingOrder as unknown as typeof tradingV2Api.modifyPendingOrder,
      modifyPosition: modifyPosition as unknown as typeof tradingV2Api.modifyPosition,
      getAccountLogin: () => 500123,
      getPendingOrdersForSymbol: () => [{ ticket: 7001, symbol: 'XAUUSD', type: 'buy_stop_limit' }],
      logJournal: vi.fn(),
    });

    try {
      await runner.attachBot({
        contextId: 'chart-stop-limit',
        scriptId: 'ea-stop-limit',
        name: 'StopLimit EA',
        symbol: 'XAUUSD',
        timeframe: 'M5',
        rx5Bytes: compiled.rx5Bytes!,
        persistSettings: false,
      });

      await runner.feedBar(
        'chart-stop-limit',
        {
          time: 1_700_000_300,
          open: 3560.0,
          high: 3562.0,
          low: 3559.0,
          close: 3561.0,
          volume: 65,
          isBarClosed: true,
          isRealtime: true,
        },
        'XAUUSD',
      );

      expect(placePendingOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: 'XAUUSD',
          side: 'buy',
          type: 'buy_stop_limit',
          volume: 0.04,
          price: 3570.0,
          price_limit: 3571.5,
          expiration: 1700003600,
          price_sl: 3550.0,
          price_tp: 3600.0,
        }),
      );
      expect(modifyPendingOrder).toHaveBeenCalledWith(
        7001,
        expect.objectContaining({
          price: 3568.0,
          price_limit: 3569.5,
          price_sl: 3548.0,
          price_tp: 3598.0,
        }),
      );
      expect(modifyPosition).not.toHaveBeenCalled();
    } finally {
      runner.dispose();
    }
  });

  it('enforces SEC-003 FlagServerOnly rejection, rejects invalid/NaN lots without 0.01 fallback, scopes close_all to bot magic, and never retries permanent rejects', async () => {
    // 1) SEC-003: FlagServerOnly scripts must be rejected by browser localAlgoRunner
    const serverOnly = compileOrrnnSource(`//@orrnn=1
algo("Server Only EA", overlay = true)
trade.buy(lots = 0.01)
`, { scriptId: 'ea-server-only', serverOnly: true });
    expect(serverOnly.ok && serverOnly.rx5Bytes).toBeTruthy();

    const secRunner = new LocalAlgoRunnerManager({ isAlgoEnabled: () => true, logJournal: vi.fn() });
    await expect(
      secRunner.attachBot({
        contextId: 'chart-sec',
        scriptId: 'ea-server-only',
        name: 'Server Only EA',
        symbol: 'EURUSD',
        timeframe: 'M1',
        rx5Bytes: serverOnly.rx5Bytes!,
        persistSettings: false,
      }),
    ).rejects.toThrow(/serverOnly|server-only|SEC-003/i);
    secRunner.dispose();

    // 2) Invalid/NaN lot rejection (NO silent 0.01 live order fallback) + on_trade reject notification
    const nanLotSrc = `//@orrnn=1
algo("Invalid Lot Guard EA", overlay = true)
on_trade {
  alert("OnReject", str.format("{0}:{1}", trade.event_type(), trade.event_comment()))
}
let bad = 0.0 / 0.0
if is_bar_closed {
  trade.buy(lots = bad, comment = "should-reject")
}
`;
    const nanCompiled = compileOrrnnSource(nanLotSrc, { scriptId: 'ea-nan-lot' });
    expect(nanCompiled.ok && nanCompiled.rx5Bytes).toBeTruthy();

    const placeOrderSpy = vi.fn().mockResolvedValue({ position_ticket: 1 });
    const nanLogs: string[] = [];
    const lotRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      placeOrder: placeOrderSpy as unknown as typeof tradingV2Api.placeOrder,
      getAccountLogin: () => 500123,
      logJournal: (_lvl, msg) => nanLogs.push(msg),
    });

    await lotRunner.attachBot({
      contextId: 'chart-nan',
      scriptId: 'ea-nan-lot',
      name: 'Invalid Lot Guard EA',
      symbol: 'EURUSD',
      timeframe: 'M1',
      rx5Bytes: nanCompiled.rx5Bytes!,
      persistSettings: false,
    });
    await lotRunner.feedBar(
      'chart-nan',
      { time: 1_700_000_060, open: 1.08, high: 1.09, low: 1.07, close: 1.085, volume: 10, isBarClosed: true },
      'EURUSD',
    );
    expect(placeOrderSpy).not.toHaveBeenCalled();
    expect(lotRunner.getAttachedBot('chart-nan', 'EURUSD')?.ordersSubmitted).toBe(0);

    // Runner-level defensive guard also rejects any invalid/NaN lot intent directly and invokes on_trade reject
    const botsMap = (lotRunner as unknown as { bots: Map<string, unknown> }).bots;
    const attachedBot = botsMap.values().next().value;
    await (lotRunner as unknown as {
      dispatchOrderIntents: (bot: unknown, intents: unknown[]) => Promise<void>;
    }).dispatchOrderIntents(attachedBot, [
      {
        intentId: 'intent:99:1',
        action: 'buy',
        symbol: 'EURUSD',
        volume: Number.NaN,
        barTime: 1_700_000_120,
        barIndex: 99,
      },
    ]);
    expect(placeOrderSpy).not.toHaveBeenCalled();
    const nanState = lotRunner.getAttachedBot('chart-nan', 'EURUSD')!;
    expect(nanState.ordersRejected).toBe(1);
    expect(nanState.lastExecutionResult?.status).toBe('rejected');
    expect(nanLogs.some((m) => m.includes('[ALERT] OnReject: reject:'))).toBe(true);
    lotRunner.dispose();

    // 3) Bot-scoped close_all must NOT close manual (magic=0) or other bots' positions
    const closeAllSrc = `//@orrnn=1
algo("Scoped CloseAll EA", overlay = true)
if is_bar_closed {
  trade.close_all()
}
`;
    const closeAllComp = compileOrrnnSource(closeAllSrc, { scriptId: 'ea-close-scoped' });
    expect(closeAllComp.ok && closeAllComp.rx5Bytes).toBeTruthy();
    const ownMagic = deriveLocalBotMagic('ea-close-scoped', 'XAUUSD');
    const closeSpy = vi.fn().mockResolvedValue({ closed: true });
    const closeRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      closePosition: closeSpy as unknown as typeof tradingV2Api.closePosition,
      getAccountLogin: () => 500123,
      getOpenPositionsForSymbol: () => [
        { ticket: 1001, volume: 0.1, symbol: 'XAUUSD', side: 'BUY', magic: 0 },
        { ticket: 1002, volume: 0.2, symbol: 'XAUUSD', side: 'BUY', magic: ownMagic },
        { ticket: 1003, volume: 0.3, symbol: 'XAUUSD', side: 'SELL', magic: ownMagic + 1 },
      ],
      logJournal: vi.fn(),
    });
    await closeRunner.attachBot({
      contextId: 'chart-close-scope',
      scriptId: 'ea-close-scoped',
      name: 'Scoped CloseAll EA',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      rx5Bytes: closeAllComp.rx5Bytes!,
      persistSettings: false,
    });
    await closeRunner.feedBar(
      'chart-close-scope',
      { time: 1_700_000_060, open: 3560, high: 3562, low: 3558, close: 3561, volume: 20, isBarClosed: true },
      'XAUUSD',
    );
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledWith(1002, expect.anything());
    closeRunner.dispose();

    // 4) Permanent WebSocket business rejection never falls back/retries and records structured result + on_trade reject
    const rejectSrc = `//@orrnn=1
algo("Permanent Reject EA", overlay = true)
on_trade {
  alert("RejectedHook", str.format("{0}:{1}", trade.event_type(), trade.event_comment()))
}
if is_bar_closed {
  trade.buy(lots = 0.05)
}
`;
    const rejectComp = compileOrrnnSource(rejectSrc, { scriptId: 'ea-perm-reject' });
    expect(rejectComp.ok && rejectComp.rx5Bytes).toBeTruthy();
    const restFallback = vi.fn();
    const rejectLogs: string[] = [];
    const rejectRunner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      tradeSocket: {
        isReadyForOrders: () => true,
        placeOrder: vi.fn().mockRejectedValue(
          new TradeSocketOrderRejectedError('Not enough money', { code: 'INSUFFICIENT_FUNDS', status: 'rejected' }),
        ),
      },
      placeOrder: restFallback as unknown as typeof tradingV2Api.placeOrder,
      getAccountLogin: () => 500123,
      logJournal: (_lvl, msg) => rejectLogs.push(msg),
    });
    await rejectRunner.attachBot({
      contextId: 'chart-perm-reject',
      scriptId: 'ea-perm-reject',
      name: 'Permanent Reject EA',
      symbol: 'EURUSD',
      timeframe: 'M1',
      rx5Bytes: rejectComp.rx5Bytes!,
      persistSettings: false,
    });
    await rejectRunner.feedBar(
      'chart-perm-reject',
      { time: 1_700_000_060, open: 1.08, high: 1.09, low: 1.07, close: 1.085, volume: 10, isBarClosed: true },
      'EURUSD',
    );
    expect(restFallback).not.toHaveBeenCalled();
    const rejState = rejectRunner.getAttachedBot('chart-perm-reject', 'EURUSD')!;
    expect(rejState.ordersRejected).toBe(1);
    expect(rejState.lastExecutionResult).toMatchObject({
      action: 'buy',
      status: 'rejected',
      rejectCode: 'INSUFFICIENT_FUNDS',
      rejectReason: 'Not enough money',
    });
    expect(rejectLogs.some((m) => m.includes('[ALERT] RejectedHook: reject:Not enough money'))).toBe(true);
    rejectRunner.dispose();
  });

  it('executes Trading API 2.0 close_partial, close_side, close_by with 64-bit ticket_ids, records VM result before on_trade, and runs dual-basket entries without dedup collision', async () => {
    const v2Source = `//@orrnn=1
algo("Local Runner v2", overlay = true)
state {
  let tradeLog = ""
}
on_trade {
  let id = trade.last_intent_id()
  let st = trade.result_status(id)
  let tk = trade.result_ticket(id)
  tradeLog = str.format("{0}|{1}|{2}|{3}", trade.event_type(), id, st, tk)
  alert("TradeV2", tradeLog)
}
if is_bar_closed == 1 and bar_index == 0 {
  trade.buy(lots = 0.05, comment = "LegA")
  trade.sell(lots = 0.05, comment = "LegB")
  trade.buy(lots = 0.03, comment = "LegC")
}
if is_bar_closed == 1 and bar_index == 1 {
  trade.close_partial("9007199254742000001", 0.04, comment = "Trim64")
  trade.close_side("buy", "XAUUSD", scope = "owned", comment = "CloseBuyOwned")
  trade.close_by("9007199254742000001", "9007199254742000002", comment = "Pair64")
}
`;
    const comp = compileOrrnnSource(v2Source, { scriptId: 'ea-local-v2' });
    expect(comp.ok && comp.rx5Bytes).toBeTruthy();

    const expectedMagic = deriveLocalBotMagic('ea-local-v2', 'XAUUSD');
    const placeOrder = vi.fn().mockImplementation(async (req: { side: string; volume: number }) => ({
      position_ticket: req.side === 'buy' ? 8001 : 8002,
      price: 2040.5,
      filled_volume: req.volume,
    }));
    const closePosition = vi.fn().mockResolvedValue({ ticket: 8001, price: 2041.0 });
    const closeBy = vi.fn().mockResolvedValue({ ticket: 8001 });
    const logs: string[] = [];

    const openPositions = [
      { ticket: '9007199254742000001', symbol: 'XAUUSD', side: 'buy', volume: 0.1, magic: expectedMagic },
      { ticket: '9007199254742000002', symbol: 'XAUUSD', side: 'sell', volume: 0.1, magic: expectedMagic },
      { ticket: '9007199254742000999', symbol: 'XAUUSD', side: 'buy', volume: 0.2, magic: 999_999 },
    ];

    const runner = new LocalAlgoRunnerManager({
      isAlgoEnabled: () => true,
      placeOrder: placeOrder as unknown as typeof tradingV2Api.placeOrder,
      closePosition: closePosition as unknown as typeof tradingV2Api.closePosition,
      binaryPositionsApi: {
        closeBy: closeBy as unknown as typeof import('../../services/api').positionsApi.closeBy,
      },
      getAccountLogin: () => 500123,
      getOpenPositionsForSymbol: () => openPositions,
      logJournal: (_lvl, msg) => logs.push(msg),
    });

    await runner.attachBot({
      contextId: 'chart-local-v2',
      scriptId: 'ea-local-v2',
      name: 'Local Runner v2',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      rx5Bytes: comp.rx5Bytes!,
      persistSettings: false,
    });

    // Bar 0: multiple simultaneous buys + sell in single step must all dispatch (no same-bar action collision)
    await runner.feedBar(
      'chart-local-v2',
      { time: 1_704_067_200, open: 2040, high: 2041, low: 2039, close: 2040.5, volume: 100, isBarClosed: true },
      'XAUUSD',
    );
    expect(placeOrder).toHaveBeenCalledTimes(3);
    expect(logs.some((m) => m.includes('TradeV2: fill|intent:0:3|filled|8001'))).toBe(true);

    // Bar 1: close_partial, bot-scoped close_side("buy"), and 64-bit close_by
    await runner.feedBar(
      'chart-local-v2',
      { time: 1_704_067_260, open: 2040.5, high: 2042, low: 2040, close: 2041, volume: 120, isBarClosed: true },
      'XAUUSD',
    );
    expect(closePosition).toHaveBeenCalledWith(
      '9007199254742000001',
      expect.objectContaining({ volume: 0.04 }),
    );
    // close_side("buy", scope="owned") closes ...001 but NOT sell ...002 and NOT foreign buy ...999
    expect(closePosition).not.toHaveBeenCalledWith('9007199254742000999', expect.anything());
    expect(closePosition).not.toHaveBeenCalledWith('9007199254742000002', expect.anything());
    expect(closeBy).toHaveBeenCalledWith(
      '9007199254742000001',
      '9007199254742000002',
      expect.objectContaining({ symbol: 'XAUUSD' }),
    );

    const st = runner.getAttachedBot('chart-local-v2', 'XAUUSD')!;
    expect(st.lastExecutionResult?.intentId).toBeTruthy();
    runner.dispose();

    // Workspace YoForex v3.16 dual-seed via LocalAlgoRunnerManager when workspace fixture exists
    const yfDir = resolve(process.cwd(), '..', 'OrrnnScript', 'examples', 'yoforex');
    const yfSrcPath = resolve(yfDir, 'YoForex_Private_EA_v3_16.orrnn');
    if (existsSync(yfSrcPath)) {
      const yfComp = compileOrrnnSource(readFileSync(yfSrcPath, 'utf8'), { scriptId: 'yoforex_local_test' });
      expect(yfComp.ok && yfComp.rx5Bytes).toBeTruthy();
      const xauInputs = parseSetFileForManifestInputs(yfComp.manifest!.inputs, readFileSync(resolve(yfDir, 'xauusd_demo.set'), 'utf8')).values;
      const yfOrders = vi.fn().mockResolvedValue({ position_ticket: 9001, price: 2040 });
      const yfRunner = new LocalAlgoRunnerManager({
        isAlgoEnabled: () => true,
        placeOrder: yfOrders as unknown as typeof tradingV2Api.placeOrder,
        getAccountLogin: () => 500123,
        getSymbolInfo: () => ({ symbol: 'XAUUSD', tickSize: 0.01, point: 0.01, contractSize: 100, digits: 2, spread: 0.25 }),
        getAccountState: () => ({
          balance: 10_000,
          equity: 10_000,
          freeMargin: 9_800,
          margin: 200,
          positionSize: 0,
          positionAvgPrice: 0,
          positionPnl: 0,
          positionCount: 0,
          leverage: 100,
          accountMode: 'hedging',
          isDemo: true,
        }),
        logJournal: vi.fn(),
      });
      await yfRunner.attachBot({
        contextId: 'chart-yf-xau',
        scriptId: 'yoforex_local_test',
        name: 'YoForex v3.16',
        symbol: 'XAUUSD',
        timeframe: 'H1',
        rx5Bytes: yfComp.rx5Bytes!,
        inputs: xauInputs,
        persistSettings: false,
      });
      await yfRunner.feedBar(
        'chart-yf-xau',
        { time: 1_704_110_400, open: 2040, high: 2042, low: 2039, close: 2041, volume: 500, isBarClosed: true },
        'XAUUSD',
      );
      expect(yfOrders).toHaveBeenCalledTimes(2);
      expect(yfOrders.mock.calls.map((c) => (c[0] as { side: string; comment: string; volume: number })).map((r) => [r.side, r.volume, r.comment])).toEqual([
        ['buy', 0.05, 'YF_BuySeed'],
        ['sell', 0.05, 'YF_SellSeed'],
      ]);
      yfRunner.dispose();
    }
  });
});
