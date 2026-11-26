/* Copyright (c) 2026 Orrnn */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { compileOrrnnSource } from './orrnnCompilerCore';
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
    expect(xau.logs.some((entry) => entry.message.includes('Attached local EA'))).toBe(true);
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
});
