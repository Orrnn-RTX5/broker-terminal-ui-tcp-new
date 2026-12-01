/* Copyright (c) 2026 Orrnn */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LineStyle, type IChartApi, type ISeriesApi, type Time } from 'lightweight-charts';
import {
  attachCompilerWorkerPort,
  type CompilerWorkerPortLike,
} from '../../workers/orrnn-compiler.worker';
import {
  attachIndicatorWorkerPort,
  type IndicatorWorkerPortLike,
} from '../../workers/orrnn-indicator.worker';
import { IndicatorInputsDialog } from './IndicatorInputsDialog';
import { DEFAULT_ORRNN_TEMPLATES, OrrnnEditorPanel } from './OrrnnEditorPanel';
import { compileOrrnnSource } from './orrnnCompilerCore';
import {
  OrrnnCompilerService,
  OrrnnWorkspaceSyncService,
  deriveIndicatorInstanceUuid,
  uint8ToBase64,
  type CompilerWorkerClientPort,
} from './orrnnCompilerService';
import {
  OrrnnDrawingsPrimitive,
  OrrnnIndicatorHost,
  resolveOrrnnColorToken,
  resolveOrrnnColorWithAlpha,
  type IndicatorWorkerClientPort,
} from './orrnnIndicatorHost';
import {
  RX5_FLAG_SERVER_ONLY,
  RX5_MAGIC,
  RX5_MAX_PACKAGE_BYTES,
  RX5_SIGNING_DOMAIN,
  decodeAndVerifyRx5,
  decodeCanonicalCbor,
  encodeCanonicalCbor,
  encodeRx5Package,
  sha256Bytes,
} from './orrnnRx5Codec';
import { signRx5PackageBytes } from './orrnnRx5Sign';
import {
  extractCursorTokenContext,
  matchOrrnnAutocomplete,
} from './orrnnApiCatalog';
import {
  HOST_MAX_GAS_PER_BAR,
  HOST_MAX_HEAP_BYTES,
  HeapLimitError,
  MAX_SECURITY_LOOKBACK,
  MAX_SECURITY_STREAMS,
  PermissionDeniedError,
  SignatureVerificationError,
  type BarInput,
  type Rx5Manifest,
  type WorkspaceSyncDelta,
} from './orrnnTypes';
import { OrrnnAlgoVm, OrrnnIndicatorVm, OrrnnStrategyVm } from './orrnnVmCore';
import {
  parseRx5Manifest,
  parseSetFileForManifestInputs,
  serializeManifestInputsToSetFile,
} from '../strategy-tester/services/setFileCodec';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function generateBars(count: number, startSec = 1_700_000_000): BarInput[] {
  const bars: BarInput[] = new Array(count);
  let price = 1.085;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.14) * 0.0022 + Math.cos(i * 0.035) * 0.0014;
    const open = price;
    const close = Number((1.085 + wave + i * 0.00002).toFixed(5));
    const high = Number((Math.max(open, close) + 0.0009).toFixed(5));
    const low = Number((Math.min(open, close) - 0.0008).toFixed(5));
    bars[i] = {
      time: startSec + i * 60,
      open,
      high,
      low,
      close,
      volume: 120 + (i % 45),
      barIndex: i,
      isBarClosed: true,
    };
    price = close;
  }
  return bars;
}

function createMockCompilerWorker(): { port: CompilerWorkerClientPort; cleanup: () => void } {
  const channel = new MessageChannel();
  const cleanup = attachCompilerWorkerPort(channel.port2 as unknown as CompilerWorkerPortLike);
  channel.port1.start?.();
  channel.port2.start?.();
  return {
    port: {
      postMessage: (msg, transfer) => channel.port1.postMessage(msg, transfer ?? []),
      set onmessage(fn) {
        channel.port1.onmessage = fn as unknown as ((ev: MessageEvent) => void) | null;
      },
      get onmessage() {
        return channel.port1.onmessage as ((ev: MessageEvent) => void) | null;
      },
      terminate: () => {
        channel.port1.close();
        channel.port2.close();
      },
    },
    cleanup,
  };
}

function createMockIndicatorWorker(): { port: IndicatorWorkerClientPort; cleanup: () => void } {
  const channel = new MessageChannel();
  const cleanup = attachIndicatorWorkerPort(channel.port2 as unknown as IndicatorWorkerPortLike);
  channel.port1.start?.();
  channel.port2.start?.();
  return {
    port: {
      postMessage: (msg, transfer) => channel.port1.postMessage(msg, transfer ?? []),
      set onmessage(fn) {
        channel.port1.onmessage = fn as unknown as ((ev: MessageEvent) => void) | null;
      },
      get onmessage() {
        return channel.port1.onmessage as ((ev: MessageEvent) => void) | null;
      },
      terminate: () => {
        channel.port1.close();
        channel.port2.close();
      },
    },
    cleanup,
  };
}

function createMockLwcChart() {
  const createdSeries: Array<{
    paneIndex: number;
    options: Record<string, unknown>;
    data: unknown[];
    priceLines: Array<Record<string, unknown>>;
    primitives: unknown[];
  }> = [];
  const panes: Array<{ index: number; stretchFactor: number; series: unknown[] }> = [
    { index: 0, stretchFactor: 1, series: [] },
  ];
  const removedPanes: number[] = [];

  const makeSeries = (paneIndex: number, options: Record<string, unknown>) => {
    const rec = {
      paneIndex,
      options: { ...options },
      data: [] as unknown[],
      priceLines: [] as Array<Record<string, unknown>>,
      primitives: [] as unknown[],
    };
    createdSeries.push(rec);
    const listeners = new Set<() => void>();
    const api = {
      setData: vi.fn((d: unknown[]) => {
        rec.data = d;
      }),
      update: vi.fn(),
      applyOptions: vi.fn((opts: Record<string, unknown>) => {
        Object.assign(rec.options, opts);
      }),
      options: vi.fn(() => rec.options),
      data: vi.fn(() => rec.data),
      dataByIndex: vi.fn((logicalIndex: number) => {
        if (rec.data.length === 0) return null;
        const clamped = Math.max(0, Math.min(rec.data.length - 1, logicalIndex));
        return rec.data[clamped] ?? null;
      }),
      subscribeDataChanged: vi.fn((cb: () => void) => {
        listeners.add(cb);
      }),
      unsubscribeDataChanged: vi.fn((cb: () => void) => {
        listeners.delete(cb);
      }),
      createPriceLine: vi.fn((opts: Record<string, unknown>) => {
        const line = { ...opts, applyOptions: vi.fn(), options: () => opts };
        rec.priceLines.push(line);
        return line;
      }),
      removePriceLine: vi.fn((line: Record<string, unknown>) => {
        const idx = rec.priceLines.indexOf(line);
        if (idx >= 0) rec.priceLines.splice(idx, 1);
      }),
      attachPrimitive: vi.fn((p: { attached?: (param: unknown) => void }) => {
        rec.primitives.push(p);
        p.attached?.({ chart, series: api, requestUpdate: vi.fn() });
      }),
      detachPrimitive: vi.fn((p: { detached?: () => void }) => {
        const idx = rec.primitives.indexOf(p);
        if (idx >= 0) rec.primitives.splice(idx, 1);
        p.detached?.();
      }),
      priceToCoordinate: vi.fn((price: number) => 100 - price),
      seriesType: () => 'Line',
    };
    return api as unknown as ISeriesApi<'Line', Time>;
  };

  const baseSeries = makeSeries(0, { title: 'Main Candles' });

  const chart = {
    addSeries: vi.fn((_def: unknown, opts: Record<string, unknown> = {}, paneIndex = 0) => {
      const s = makeSeries(paneIndex, opts);
      if (panes[paneIndex]) panes[paneIndex].series.push(s);
      return s;
    }),
    removeSeries: vi.fn((series: ISeriesApi<'Line', Time>) => {
      for (const pane of panes) {
        const idx = pane.series.indexOf(series);
        if (idx >= 0) pane.series.splice(idx, 1);
      }
    }),
    addPane: vi.fn(() => {
      const idx = panes.length;
      const paneRec = { index: idx, stretchFactor: 1, series: [] as unknown[] };
      panes.push(paneRec);
      return {
        paneIndex: () => paneRec.index,
        setStretchFactor: (f: number) => {
          paneRec.stretchFactor = f;
        },
        getStretchFactor: () => paneRec.stretchFactor,
        getSeries: () => paneRec.series,
      };
    }),
    panes: vi.fn(() => panes),
    removePane: vi.fn((index: number) => {
      removedPanes.push(index);
    }),
    timeScale: vi.fn(() => ({
      timeToCoordinate: (t: number) => (t - 1_700_000_000) / 60,
      timeToIndex: (t: number) => Math.max(0, Math.round((t - 1_700_000_000) / 60)),
      logicalToCoordinate: (idx: number) => idx,
      getVisibleLogicalRange: () => ({ from: 0, to: 500 }),
      options: () => ({ barSpacing: 6 }),
    })),
  } as unknown as IChartApi;

  return { chart, baseSeries, createdSeries, panes, removedPanes };
}

describe('STEP-10 Orrnn IDE, .rx5 Compiler, Indicator Workers & Multi-Pane Host', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  it('compiles .orrnn -> .rx5 binary with RX5\\0 header, CRC32C, ContentSHA256, and tamper rejection', () => {
    const source = `//@orrnn=1
indicator("SMA Test", overlay = true, max_bars_back = 250)
let len = input.int(10, title = "Length", min = 1, max = 200)
let s = ta.sma(close, len)
plot(s, title = "SMA", color = color.info, linewidth = 2)
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'sma_test', includeSourceMap: true });
    expect(compiled.ok).toBe(true);
    expect(compiled.rx5Bytes).toBeInstanceOf(Uint8Array);
    const bytes = compiled.rx5Bytes!;

    // Magic header "RX5\0"
    expect(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3])).toBe(RX5_MAGIC);

    const decoded = decodeAndVerifyRx5(bytes);
    expect(decoded.manifest.id).toBe('sma_test');
    expect(decoded.manifest.mode).toBe('indicator');
    expect(decoded.manifest.overlay).toBe(true);
    expect(decoded.manifest.inputs).toHaveLength(1);
    expect(decoded.manifest.inputs[0].id).toBe('len');
    expect(decoded.visualSchema.plots).toHaveLength(1);

    // Tampering any byte inside payload section fails closed
    const tampered = bytes.slice();
    const payloadEntry = decoded.directory.find((d) => d.type === 0x03)!;
    tampered[payloadEntry.offset] ^= 0xff;
    expect(() => decodeAndVerifyRx5(tampered)).toThrow(SignatureVerificationError);

    // Oversized > 4 MiB rejected
    const oversizedManifest: Rx5Manifest = {
      ...decoded.manifest,
    };
    expect(() =>
      encodeRx5Package({
        manifest: oversizedManifest,
        constPool: new Uint8Array(0),
        compiledPayload: new Uint8Array(RX5_MAX_PACKAGE_BYTES + 8),
        visualSchema: decoded.visualSchema,
        srcSha256: sha256Bytes(new TextEncoder().encode(source)),
      }),
    ).toThrow(SignatureVerificationError);

    // Permission escalation rejected
    expect(() =>
      encodeRx5Package({
        manifest: {
          ...oversizedManifest,
          permissions: { ...oversizedManifest.permissions, place_orders: true },
        },
        constPool: new Uint8Array(0),
        compiledPayload: new Uint8Array([1, 2, 3]),
        visualSchema: decoded.visualSchema,
        srcSha256: sha256Bytes(new TextEncoder().encode(source)),
      }),
    ).toThrow(PermissionDeniedError);
  });

  it('enforces ORR1001 missing header, ORR2001 trade.* in indicator(), ORR2002 negative lookback, and ORR3001 gas limit', async () => {
    const noHeader = compileOrrnnSource(`indicator("NoHeader", overlay = true)\nplot(close)`);
    expect(noHeader.ok).toBe(false);
    expect(noHeader.diagnostics.some((d) => d.code === 'ORR1001')).toBe(true);

    const tradeInInd = compileOrrnnSource(
      `//@orrnn=1\nindicator("IllegalTrade", overlay = true)\ntrade.buy("EURUSD", 0.1)`,
    );
    expect(tradeInInd.ok).toBe(false);
    expect(tradeInInd.diagnostics.some((d) => d.code === 'ORR2001')).toBe(true);

    const negLookback = compileOrrnnSource(
      `//@orrnn=1\nindicator("FuturePeek", overlay = true)\nlet x = close[-1]\nplot(x)`,
    );
    expect(negLookback.ok).toBe(false);
    expect(negLookback.diagnostics.some((d) => d.code === 'ORR2002')).toBe(true);

    const infLoop = compileOrrnnSource(
      `//@orrnn=1\nindicator("GasTrap", overlay = true)\nwhile true {\n  let y = close\n}\nplot(close)`,
    );
    expect(infLoop.ok).toBe(true);
    const vm = new OrrnnIndicatorVm();
    await vm.loadRx5(infLoop.rx5Bytes!);
    const res = vm.stepBar(generateBars(1)[0]);
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('ORR3001');
  });

  it('snapshots and rolls back state on unconfirmed ticks until bar close', async () => {
    const compiled = compileOrrnnSource(`//@orrnn=1
indicator("State Rollback", overlay = true)
state {
  let count = 0
}
on_bar(ctx) {
  count += 1
  plot(count, title = "Closed Bars")
}
`);
    expect(compiled.ok).toBe(true);
    const vm = new OrrnnIndicatorVm();
    await vm.loadRx5(compiled.rx5Bytes!);

    const bars = generateBars(3);
    vm.stepBar({ ...bars[0], isBarClosed: true });
    vm.stepBar({ ...bars[1], isBarClosed: false });
    vm.stepBar({ ...bars[1], close: bars[1].close + 0.001, isBarClosed: false });
    vm.stepBar({ ...bars[1], isBarClosed: true });

    const points = vm.getOutputs().plots[0]?.points ?? [];
    expect(points.map((p) => p.value)).toEqual([1, 2]);
  });

  it('executes 500-bar multi-indicator script off-thread via Worker ports in < 30 ms', async () => {
    const compMock = createMockCompilerWorker();
    const indMock = createMockIndicatorWorker();
    cleanups.push(compMock.cleanup, indMock.cleanup);

    const compilerSvc = new OrrnnCompilerService(() => compMock.port);
    const host = new OrrnnIndicatorHost(() => indMock.port);
    cleanups.push(() => compilerSvc.dispose(), () => host.dispose());

    const source = `//@orrnn=1
indicator("500-Bar Multi-Output", overlay = true, max_bars_back = 500)

let fast_len = input.int(9, title = "Fast", min = 2, max = 100)
let slow_len = input.int(21, title = "Slow", min = 5, max = 300)

let f = ta.ema(close, fast_len)
let s = ta.ema(close, slow_len)
let r = ta.rsi(close, 14)

plot(f, title = "Fast EMA", color = color.info, linewidth = 2)
plot(s, title = "Slow EMA", color = color.warning, linewidth = 2)
plot_shape(ta.crossover(f, s), title = "Cross Up", shape = "arrow_up", location = "belowbar", color = color.profit)
draw.box("zone1", left = time[5], top = high, right = time, bottom = low, border_color = color.info, text = "Zone")
draw.line("trend1", x1 = time[5], y1 = low, x2 = time, y2 = high, color = color.profit)
draw.label("lbl1", time = time, price = high, text = "Tip", color = color.bg)
draw.table("tbl1", position = "top_right", columns = 2, rows = 2)
draw.table_cell("tbl1", 0, 0, "RSI")
draw.table_cell("tbl1", 1, 0, r)
`;
    const compiled = await compilerSvc.compile(source, { scriptId: 'bench_500' });
    expect(compiled.ok).toBe(true);

    const bars = generateBars(500);
    const { chart, baseSeries } = createMockLwcChart();
    host.setChart(chart, baseSeries);

    const t0 = performance.now();
    const hosted = await host.addOrReplaceIndicator({
      instanceId: 'bench-inst-1',
      scriptId: 'bench_500',
      rx5Bytes: compiled.rx5Bytes!,
      bars,
    });
    const roundTripMs = performance.now() - t0;

    expect(hosted.outputs?.plots).toHaveLength(2);
    expect(hosted.outputs?.plots[0].points.length).toBeGreaterThan(480);
    expect(hosted.outputs?.boxes).toHaveLength(1);
    expect(hosted.outputs?.lines).toHaveLength(1);
    expect(hosted.outputs?.labels).toHaveLength(1);
    expect(hosted.outputs?.tables).toHaveLength(1);
    expect(hosted.lastElapsedMs).toBeLessThan(30);
    expect(roundTripMs).toBeLessThan(30);
  });

  it('routes overlay=true to Pane 0 and overlay=false to LWC v5 addPane() sub-panes with full cleanup', async () => {
    const indMock = createMockIndicatorWorker();
    cleanups.push(indMock.cleanup);

    const host = new OrrnnIndicatorHost(() => indMock.port);
    cleanups.push(() => host.dispose());

    const { chart, baseSeries, createdSeries, panes, removedPanes } = createMockLwcChart();
    host.setChart(chart, baseSeries);
    const bars = generateBars(60);
    host.setBars(bars);

    const overlayRx5 = compileOrrnnSource(`//@orrnn=1
indicator("Overlay MA", overlay = true)
plot(ta.sma(close, 10), title = "SMA10", color = color.profit)
draw.box("b1", left = time[2], top = high, right = time, bottom = low, border_color = color.info)
`).rx5Bytes!;

    const oscRx5 = compileOrrnnSource(`//@orrnn=1
indicator("SubPane RSI", overlay = false)
plot(ta.rsi(close, 14), title = "RSI", color = color.info)
hline(70, title = "OB", color = color.loss, linestyle = "dashed")
hline(30, title = "OS", color = color.profit, linestyle = "dashed")
`).rx5Bytes!;

    const ovEntry = await host.addOrReplaceIndicator({
      instanceId: 'inst-ov',
      scriptId: 'ov',
      rx5Bytes: overlayRx5,
    });
    expect(ovEntry.paneIndex).toBe(0);
    expect(panes).toHaveLength(1);

    const subEntry = await host.addOrReplaceIndicator({
      instanceId: 'inst-osc',
      scriptId: 'osc',
      rx5Bytes: oscRx5,
    });
    expect(subEntry.paneIndex).toBe(1);
    expect(panes).toHaveLength(2);
    expect(createdSeries.some((s) => s.paneIndex === 0)).toBe(true);
    expect(createdSeries.some((s) => s.paneIndex === 1 && s.priceLines.length === 2)).toBe(true);

    await host.removeIndicator('inst-osc');
    expect(removedPanes).toEqual([1]);
  });

  it('notifies subscribers immediately and closes sub-pane even when workspace deleteIndicator rejects or slot is already gone', async () => {
    const indMock = createMockIndicatorWorker();
    cleanups.push(indMock.cleanup);

    const host = new OrrnnIndicatorHost(() => indMock.port);
    cleanups.push(() => host.dispose());

    const { chart, baseSeries, removedPanes } = createMockLwcChart();
    host.setChart(chart, baseSeries);
    host.setBars(generateBars(60));

    let rejectDelete!: (reason?: unknown) => void;
    const deleteIndicator = vi.fn(
      () => new Promise<void>((_resolve, reject) => {
        rejectDelete = reject;
      }),
    );

    host.attachWorkspaceSync({
      getSnapshot: vi.fn(async () => ({ rev: 1, scripts: [], indicators: [] })),
      getChanges: vi.fn(async () => ({ rev: 1, changes: [] })),
      upsertScript: vi.fn(),
      fetchScriptRx5: vi.fn(),
      deleteScript: vi.fn(async () => undefined),
      upsertIndicator: vi.fn(async (input) => ({
        ...input,
        entity_rev: 1,
        updated_by_client: 'test',
        updated_at: '2026-12-01T12:00:00Z',
      })),
      deleteIndicator,
      subscribe: vi.fn(() => () => undefined),
    });

    const oscRx5 = compileOrrnnSource(`//@orrnn=1
indicator("Percentage Price Oscillator", overlay = false)
plot(ta.ema(close, 12) - ta.ema(close, 26), title = "PPO", color = color.info)
`).rx5Bytes!;

    await host.addOrReplaceIndicator({
      instanceId: 'inst-ppo',
      scriptId: 'ta.ppo',
      rx5Bytes: oscRx5,
      skipSync: true,
    });
    expect(host.getIndicators().map((i) => i.instanceId)).toEqual(['inst-ppo']);

    const snapshotsAfterNotify: string[][] = [];
    const unsub = host.subscribe(() => {
      snapshotsAfterNotify.push(host.getIndicators().map((i) => i.instanceId));
    });
    cleanups.push(unsub);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const removePromise = host.removeIndicator('inst-ppo');

    expect(removedPanes).toEqual([1]);
    expect(host.getIndicators()).toEqual([]);

    // UI subscriber must already receive the removed indicator before remote DELETE finishes.
    await vi.waitFor(() => {
      expect(snapshotsAfterNotify[0]).toEqual([]);
      expect(deleteIndicator).toHaveBeenCalledWith('inst-ppo');
    });

    rejectDelete(new Error('Delete indicator failed (500)'));
    await expect(removePromise).resolves.toBeUndefined();
    warnSpy.mockRestore();

    // Repeated remove on an already-missing instance still notifies listeners so stale pills reconcile.
    const countBeforeSecond = snapshotsAfterNotify.length;
    await host.removeIndicator('inst-ppo');
    expect(snapshotsAfterNotify.length).toBeGreaterThan(countBeforeSecond);
  });

  it('syncs scripts/indicators via REST, BroadcastChannel, EventKind=8, tombstones, and 409/410 recovery', async () => {
    let wireListener: ((ev: { eventKind: 8; accountLogin: number; timestampMs: number; channel: string; payload: unknown; rawText: string }) => void) | null = null;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/v2/workspace/scripts/') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ ...body, updated_at: '2026-11-24T12:00:00Z' }), { status: 200 });
      }
      if (url.includes('/api/v2/workspace/indicators/') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        if (body.base_entity_rev === 99) {
          return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
        }
        return new Response(JSON.stringify({ ...body, updated_at: '2026-11-24T12:00:00Z' }), { status: 200 });
      }
      if (url.includes('/api/v2/workspace/indicators/') && init?.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/api/v2/workspace/changes')) {
        return new Response(null, { status: 410 });
      }
      if (url.includes('/api/v2/workspace/snapshot')) {
        return new Response(
          JSON.stringify({
            rev: 10,
            scripts: [],
            indicators: [
              {
                instance_id: 'deleted-ind',
                broker_id: 'demo',
                account_login: 200001,
                symbol: 'EURUSD',
                timeframe: 'M1',
                scope_mode: 'symbol_all_tf',
                script_id: 's1',
                pane_id: 'pane-0',
                inputs_json: {},
                style_json: {},
                visible: true,
                z_order: 0,
                entity_rev: 1,
                updated_by_client: 'other',
                updated_at: '2026-11-24T12:00:00Z',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });

    const tab1 = new OrrnnWorkspaceSyncService({
      brokerId: 'demo',
      accountLogin: 200001,
      clientOriginId: 'tab-1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken: () => 'jwt-token',
      resolveUrl: (p) => `http://127.0.0.1${p}`,
      subscribeEventKind8: (fn) => {
        wireListener = fn;
        return () => {
          wireListener = null;
        };
      },
    });
    const tab2 = new OrrnnWorkspaceSyncService({
      brokerId: 'demo',
      accountLogin: 200001,
      clientOriginId: 'tab-2',
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken: () => 'jwt-token',
      resolveUrl: (p) => `http://127.0.0.1${p}`,
      subscribeEventKind8: () => () => undefined,
    });
    cleanups.push(() => tab1.close(), () => tab2.close());

    const receivedDeltas: WorkspaceSyncDelta[] = [];
    tab1.subscribe((d) => receivedDeltas.push(d));

    // Delete tombstone prevents later snapshot resurrection or re-upload
    await tab1.deleteIndicator('deleted-ind');
    expect(tab1.isDeletedTombstone('indicator', 'deleted-ind')).toBe(true);
    await expect(
      tab1.upsertIndicator({
        instance_id: 'deleted-ind',
        broker_id: 'demo',
        account_login: 200001,
        symbol: 'EURUSD',
        timeframe: 'M1',
        scope_mode: 'symbol_all_tf',
        script_id: 's1',
        pane_id: 'pane-0',
        inputs_json: {},
        style_json: {},
        visible: true,
        z_order: 0,
        entity_rev: 1,
        updated_by_client: 'tab-1',
      }),
    ).rejects.toThrow(/resurrect/i);

    const snap = await tab1.getSnapshot();
    expect(snap.indicators).toHaveLength(0);

    // 409 CAS conflict surfaced
    await expect(
      tab1.upsertIndicator({
        instance_id: 'live-ind',
        broker_id: 'demo',
        account_login: 200001,
        symbol: 'EURUSD',
        timeframe: 'M1',
        scope_mode: 'symbol_all_tf',
        script_id: 's1',
        pane_id: 'pane-0',
        inputs_json: {},
        style_json: {},
        visible: true,
        z_order: 0,
        entity_rev: 100,
        base_entity_rev: 99,
        updated_by_client: 'tab-1',
      }),
    ).rejects.toThrow(/409/);

    // EventKind=8 wire push delivers remote delta (rev 11 after rev 10 snapshot) and invalidation triggers 410 resync
    wireListener?.({
      eventKind: 8,
      accountLogin: 200001,
      timestampMs: Date.now(),
      channel: 'workspace.demo.200001',
      payload: {
        rev: 11,
        entity_type: 'indicator',
        entity_id: 'remote-ind',
        op: 'upsert',
        origin_client_id: 'mobile-device',
      },
      rawText: '{}',
    });
    expect(receivedDeltas.some((d) => d.entity_id === 'remote-ind')).toBe(true);

    const callsBeforeInvalidation = fetchMock.mock.calls.length;
    wireListener?.({
      eventKind: 8,
      accountLogin: 200001,
      timestampMs: Date.now(),
      channel: 'workspace.demo.200001',
      payload: {
        kind: 'workspace_invalidation',
        rev: 12,
      },
      rawText: '{}',
    });
    await vi.waitFor(() => {
      const recentUrls = fetchMock.mock.calls.slice(callsBeforeInvalidation).map((c) => String(c[0]));
      expect(recentUrls.some((u) => u.includes('/api/v2/workspace/changes'))).toBe(true);
      expect(recentUrls.some((u) => u.includes('/api/v2/workspace/snapshot'))).toBe(true);
    });
  });

  it('renders OrrnnEditorPanel & IndicatorInputsDialog, compiles, and displays diagnostics', async () => {
    const compMock = createMockCompilerWorker();
    const indMock = createMockIndicatorWorker();
    cleanups.push(compMock.cleanup, indMock.cleanup);

    const compilerSvc = new OrrnnCompilerService(() => compMock.port);
    const host = new OrrnnIndicatorHost(() => indMock.port);
    const { chart, baseSeries } = createMockLwcChart();
    host.setChart(chart, baseSeries);
    host.setBars(generateBars(50));
    cleanups.push(() => compilerSvc.dispose(), () => host.dispose());

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        React.createElement(OrrnnEditorPanel, {
          compilerService: compilerSvc,
          indicatorHost: host,
          symbol: 'EURUSD',
          timeframe: 'M1',
        }),
      );
    });

    const buttons = Array.from(container.querySelectorAll('button'));
    const compileBtn = buttons.find((b) => b.textContent?.includes('Compile'))!;
    const applyBtn = buttons.find((b) => b.textContent?.includes('Add to Chart'))!;
    expect(compileBtn).toBeTruthy();
    expect(applyBtn).toBeTruthy();

    await act(async () => {
      compileBtn.click();
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(container.textContent).toContain('Compiled .rx5');
    });

    await act(async () => {
      applyBtn.click();
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
      expect(host.getIndicators()).toHaveLength(1);
    });

    // Test IndicatorInputsDialog directly
    const compiled = compileOrrnnSource(`//@orrnn=1
indicator("Dialog Test", overlay = true)
let len = input.int(14, title = "Period", min = 1, max = 100)
let show_band = input.bool(true, title = "Show Band")
plot(ta.sma(close, len))
`);
    const onApply = vi.fn();
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        React.createElement(IndicatorInputsDialog, {
          isOpen: true,
          manifest: compiled.manifest!,
          onApply,
          onClose,
        }),
      );
    });

    const dialog = document.body.querySelector('[data-testid="orrnn-indicator-inputs-dialog"]');
    expect(dialog).toBeTruthy();
    const submitBtn = Array.from(dialog!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Apply',
    )!;
    await act(async () => {
      submitBtn.click();
    });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].inputs).toEqual({ len: 14, show_band: true });
    expect(resolveOrrnnColorToken('token:info')).toBeTruthy();
  });

  it('applies updateIndicatorAppearance style/timeframe overrides with zero worker re-execution and isolates off-scale overlay telemetry', async () => {
    const indMock = createMockIndicatorWorker();
    cleanups.push(indMock.cleanup);

    const host = new OrrnnIndicatorHost(() => indMock.port);
    const { chart, baseSeries, createdSeries } = createMockLwcChart();
    const bars = generateBars(40);
    (baseSeries as unknown as { setData: (d: unknown[]) => void }).setData(bars);
    host.setChart(chart, baseSeries);
    host.setBars(bars);
    host.setMarketContext('EURUSD', 'M1');
    cleanups.push(() => host.dispose());

    const compiled = compileOrrnnSource(`//@orrnn=1
indicator("Telemetry & Style Guard", overlay = true)
let len = input.int(10, title = "Length", min = 2)
let basis = ta.sma(close, len)
let regimeFlag = close >= close[1] ? 1.0 : -1.0
plot(basis, title = "Basis", color = color.blue, linewidth = 2)
plot(regimeFlag, title = "Regime Flag", color = color.orange, linewidth = 1)
`, { scriptId: 'telemetry_style_guard' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const hosted = await host.addOrReplaceIndicator({
      instanceId: 'appearance-inst-1',
      scriptId: 'telemetry_style_guard',
      title: 'Telemetry & Style Guard',
      rx5Bytes: compiled.rx5Bytes!,
      skipSync: true,
    });
    expect(hosted.outputs?.plots).toHaveLength(2);

    // Off-scale telemetry plot (-1..1 vs ~100 price bars) must isolate to hidden orrnn-overlay-aux scale
    const basisSeries = createdSeries[1];
    const telemetrySeries = createdSeries[2];
    expect(basisSeries.options.visible).toBe(true);
    expect(telemetrySeries.options.priceScaleId).toBe('orrnn-overlay-aux');
    expect(telemetrySeries.options.visible).toBe(false);

    const workerPostSpy = vi.spyOn(indMock.port, 'postMessage');

    // Timeframe scope mismatch (M1 not in [H1, H4]) + plot_0 style overrides must not re-run worker
    const hiddenOk = host.updateIndicatorAppearance('appearance-inst-1', {
      styleOverrides: {
        plot_0: { color: 'token:tv_aqua', lineWidth: 4, visible: true, lineStyle: 'dashed' },
      },
      visibleTimeframes: ['H1', 'H4'],
    });
    expect(hiddenOk).toBe(true);
    expect(workerPostSpy).not.toHaveBeenCalled();
    expect(basisSeries.options.visible).toBe(false);
    expect(basisSeries.options.lineWidth).toBe(4);
    expect(basisSeries.options.lineStyle).toBe(LineStyle.Dashed);
    expect(basisSeries.options.color).toBe(resolveOrrnnColorToken('token:tv_aqua'));

    // Explicitly hiding plot_0 while M1 is allowed hides only plot_0 while keeping telemetry hidden
    const explicitPlotHideOk = host.updateIndicatorAppearance('appearance-inst-1', {
      styleOverrides: {
        plot_0: { color: 'token:tv_orange', lineWidth: 2, visible: false, lineStyle: 'dotted' },
      },
      visibleTimeframes: ['M1', 'H1'],
    });
    expect(explicitPlotHideOk).toBe(true);
    expect(workerPostSpy).not.toHaveBeenCalled();
    expect(basisSeries.options.visible).toBe(false);
    expect(basisSeries.options.lineStyle).toBe(LineStyle.Dotted);
    expect(basisSeries.options.color).toBe(resolveOrrnnColorToken('token:tv_orange'));

    // Restoring M1 + plot_0.visible=true shows basis again while keeping off-scale telemetry hidden
    const visibleOk = host.updateIndicatorAppearance('appearance-inst-1', {
      styleOverrides: {
        plot_0: { color: 'token:tv_orange', lineWidth: 2, visible: true, lineStyle: 'dotted' },
      },
      visibleTimeframes: ['M1', 'H1'],
    });
    expect(visibleOk).toBe(true);
    expect(workerPostSpy).not.toHaveBeenCalled();
    expect(basisSeries.options.visible).toBe(true);
    expect(basisSeries.options.lineStyle).toBe(LineStyle.Dotted);
    expect(basisSeries.options.color).toBe(resolveOrrnnColorToken('token:tv_orange'));
    expect(telemetrySeries.options.visible).toBe(false);
    expect(host.updateIndicatorAppearance('nonexistent-inst', { visible: false })).toBe(false);
  });

  it('enforces STRICT UI STYLE RULE: zero hardcoded hex colors, functional color calls, or injected font-face rules in STEP-10 files', () => {
    const ownedFiles = [
      'src/features/orrnn-editor/orrnnTypes.ts',
      'src/features/orrnn-editor/orrnnRx5Codec.ts',
      'src/features/orrnn-editor/orrnnRx5Sign.ts',
      'src/features/orrnn-editor/orrnnCompilerCore.ts',
      'src/features/orrnn-editor/orrnnVmBuiltins.ts',
      'src/features/orrnn-editor/orrnnVmCore.ts',
      'src/features/orrnn-editor/orrnnCompilerService.ts',
      'src/features/orrnn-editor/orrnnIndicatorHost.ts',
      'src/features/orrnn-editor/OrrnnEditorPanel.tsx',
      'src/features/orrnn-editor/IndicatorInputsDialog.tsx',
      'src/features/orrnn-editor/orrnnApiCatalog.ts',
      'src/features/orrnn-editor/orrnnSyntaxHighlight.ts',
      'src/features/orrnn-editor/index.ts',
      'src/workers/orrnn-compiler.worker.ts',
      'src/workers/orrnn-indicator.worker.ts',
    ];

    const hexColorPattern = new RegExp('#[0-9a-fA-F]{3,8}\\b');
    const rgbPattern = new RegExp('\\brgba?\\s*\\(', 'i');
    const fontFacePattern = new RegExp('@' + 'font-face\\b', 'i');

    for (const relPath of ownedFiles) {
      const content = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(content, `${relPath} must not contain hardcoded hex colors`).not.toMatch(hexColorPattern);
      expect(content, `${relPath} must not contain rgb/rgba color functions`).not.toMatch(rgbPattern);
      expect(content, `${relPath} must not contain injected font-face rules`).not.toMatch(fontFacePattern);
    }
  });

  it('uses valid UUIDs, sends rx5_base64, normalizes Go changes/payload wire fields, and hydrates remote Device-2 indicators via fetchScriptRx5', async () => {
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    for (const tpl of DEFAULT_ORRNN_TEMPLATES) {
      expect(tpl.id).toMatch(uuidRe);
      expect(deriveIndicatorInstanceUuid(tpl.id, 'XAUUSD')).toMatch(uuidRe);
    }
    expect(deriveIndicatorInstanceUuid(DEFAULT_ORRNN_TEMPLATES[0].id, 'xauusd')).toBe(
      deriveIndicatorInstanceUuid(DEFAULT_ORRNN_TEMPLATES[0].id, 'XAUUSD'),
    );

    const compiled = compileOrrnnSource(DEFAULT_ORRNN_TEMPLATES[0].source, {
      scriptId: DEFAULT_ORRNN_TEMPLATES[0].id,
    });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();
    const rx5Bytes = compiled.rx5Bytes!;
    const scriptId = DEFAULT_ORRNN_TEMPLATES[0].id;
    const instId = deriveIndicatorInstanceUuid(scriptId, 'XAUUSD');

    let wireListener: ((ev: { eventKind: 8; accountLogin: number; timestampMs: number; channel: string; payload: unknown; rawText: string }) => void) | null = null;
    const scriptPutBodies: Array<Record<string, unknown>> = [];
    const indPutBodies: Array<Record<string, unknown>> = [];
    let scriptRev = 0;

    const remoteIndPayload = {
      rev: 5,
      instance_id: instId,
      broker_id: 'gamma',
      account_login: 200005,
      symbol: 'XAUUSD',
      timeframe: 'M1',
      scope_mode: 'symbol_all_tf' as const,
      script_id: scriptId,
      pane_id: 'pane-0',
      inputs_json: { fast_len: 12 },
      style_json: {},
      visible: true,
      z_order: 0,
      entity_rev: 2,
      updated_by_client: 'desktop-device',
      updated_at: '2026-11-25T09:00:00Z',
    };

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/api/v2/workspace/scripts/${scriptId}/rx5`) && (!init?.method || init.method === 'GET')) {
        return new Response(new Uint8Array(rx5Bytes), {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream', 'X-Rx5-Sha256': compiled.rx5Sha256! },
        });
      }
      if (url.includes(`/api/v2/workspace/scripts/${scriptId}`) && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        scriptPutBodies.push(body);
        if (scriptRev === 0 && body.base_version === undefined && body.base_entity_rev === undefined) {
          scriptRev = 1;
          return new Response(JSON.stringify({ error: 'REVISION_CONFLICT', current_entity_rev: 1 }), { status: 409 });
        }
        scriptRev++;
        return new Response(
          JSON.stringify({ ...body, rev: 3, version: scriptRev, entity_rev: scriptRev, updated_at: '2026-11-25T09:00:00Z' }),
          { status: 200 },
        );
      }
      if (url.includes(`/api/v2/workspace/indicators/${instId}`) && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        indPutBodies.push(body);
        return new Response(JSON.stringify({ ...body, rev: 4, entity_rev: 1, updated_at: '2026-11-25T09:00:00Z' }), { status: 200 });
      }
      if (url.includes('/api/v2/workspace/changes')) {
        return new Response(
          JSON.stringify({
            rev: 5,
            current_rev: 5,
            changes: [
              {
                rev: 5,
                entity_type: 'indicator',
                entity_id: instId,
                op: 'upsert',
                payload: remoteIndPayload,
                origin_client_id: 'desktop-device',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/v2/workspace/snapshot')) {
        return new Response(
          JSON.stringify({
            rev: 5,
            scripts: [],
            indicators: [remoteIndPayload],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });

    const dev1Sync = new OrrnnWorkspaceSyncService({
      brokerId: 'gamma',
      accountLogin: 200005,
      clientOriginId: 'desktop-device',
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken: () => 'jwt',
      resolveUrl: (p) => `http://127.0.0.1${p}`,
      subscribeEventKind8: () => () => undefined,
    });
    const savedScript = await dev1Sync.upsertScript({
      script_id: scriptId,
      broker_id: '',
      account_login: 0,
      name: 'Orrnn EMA Cross',
      mode: 'indicator',
      source_orrnn: DEFAULT_ORRNN_TEMPLATES[0].source,
      rx5_sha256: compiled.rx5Sha256!,
      rx5_bytes_b64: uint8ToBase64(rx5Bytes),
      version: 1,
    });
    expect(savedScript.version).toBe(2);
    expect(scriptPutBodies[0].rx5_base64).toBe(uint8ToBase64(rx5Bytes));
    expect(scriptPutBodies[1].base_version).toBe(1);

    const dev2IndMock = createMockIndicatorWorker();
    cleanups.push(dev2IndMock.cleanup);
    const dev2Host = new OrrnnIndicatorHost(() => dev2IndMock.port);
    const { chart, baseSeries } = createMockLwcChart();
    dev2Host.setChart(chart, baseSeries);
    dev2Host.setBars(generateBars(30));
    dev2Host.setMarketContext('XAUUSD', 'M1');

    const dev2Sync = new OrrnnWorkspaceSyncService({
      brokerId: 'gamma',
      accountLogin: 200005,
      clientOriginId: 'browser-device',
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken: () => 'jwt',
      resolveUrl: (p) => `http://127.0.0.1${p}`,
      subscribeEventKind8: (fn) => {
        wireListener = fn;
        return () => {
          wireListener = null;
        };
      },
    });
    dev2Host.attachWorkspaceSync(dev2Sync);
    cleanups.push(() => dev1Sync.close(), () => dev2Sync.close(), () => dev2Host.dispose());

    // Push a >32KB invalidation stub on EventKind=8 -> Device 2 pulls /changes (using changes + payload fields) -> fetches /rx5 -> renders locally with zero echo PUT!
    wireListener?.({
      eventKind: 8,
      accountLogin: 200005,
      timestampMs: Date.now(),
      channel: 'workspace.gamma.200005',
      payload: { kind: 'workspace_invalidation', rev: 5 },
      rawText: '{}',
    });

    await vi.waitFor(() => {
      expect(dev2Host.getIndicators()).toHaveLength(1);
    });
    expect(dev2Host.getIndicators()[0].instanceId).toBe(instId);
    expect(dev2Host.getIndicators()[0].inputs.fast_len).toBe(12);
    expect(indPutBodies).toHaveLength(0);
  });

  it('supports MT5-style diagnostics right-click menu (Copy / Copy All / Clear), selectable rows, expand toggle, and drag resize', async () => {
    const compMock = createMockCompilerWorker();
    cleanups.push(compMock.cleanup);

    const compilerSvc = new OrrnnCompilerService(() => compMock.port);
    cleanups.push(() => compilerSvc.dispose());

    const origClipboardDesc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });
    cleanups.push(() => {
      if (origClipboardDesc) {
        Object.defineProperty(navigator, 'clipboard', origClipboardDesc);
      } else {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    const invalidPineLikeSource = `//@orrnn=1
indicator("Pine Syntax Test", overlay = true)
if not dirUp
  lastHigh := high[swing_length]
  line.delete(li)
`;

    await act(async () => {
      root.render(
        React.createElement(OrrnnEditorPanel, {
          compilerService: compilerSvc,
          initialScripts: [
            {
              script_id: DEFAULT_ORRNN_TEMPLATES[0].id,
              broker_id: 'gamma',
              account_login: 200005,
              name: 'Custom Script 2',
              mode: 'indicator',
              source_orrnn: invalidPineLikeSource,
              rx5_sha256: '00',
              version: 1,
              updated_at: '2026-11-25T09:00:00Z',
            },
          ],
        }),
      );
    });

    const compileBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Compile'),
    )!;
    expect(compileBtn).toBeTruthy();

    await act(async () => {
      compileBtn.click();
    });

    let rows: Element[] = [];
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
      rows = Array.from(container.querySelectorAll('[data-testid="orrnn-diagnostic-row"]'));
      expect(rows.length).toBeGreaterThanOrEqual(2);
    });

    // Diagnostic rows must not be non-selectable <button> elements and must allow text selection.
    expect(rows[0].tagName).not.toBe('BUTTON');
    expect(rows[0].className).toContain('select-text');

    // Open MT5-style context menu on the first diagnostic row and click Copy All.
    await act(async () => {
      rows[0].dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 220,
        }),
      );
    });

    expect(document.body.textContent).toContain('Go to Line');
    expect(document.body.textContent).toContain('Copy All');
    expect(document.body.textContent).toContain('Expand Panel');
    expect(document.body.textContent).toContain('Clear Output');

    const getMenuItemByLabel = (prefix: string, exact = false) =>
      Array.from(document.body.querySelectorAll('[role="menuitem"]')).find((el) => {
        const labelText = el.querySelector('.rtx-context-menu__label')?.textContent?.trim() ?? '';
        return exact ? labelText === prefix : labelText.startsWith(prefix);
      }) as HTMLElement | undefined;

    const copyAllItem = getMenuItemByLabel('Copy All');
    expect(copyAllItem).toBeTruthy();

    await act(async () => {
      copyAllItem!.click();
      await Promise.resolve();
    });

    expect(writeTextMock).toHaveBeenCalledTimes(1);
    const copiedAll = String(writeTextMock.mock.calls[0][0]);
    expect(copiedAll.split('\n')).toHaveLength(rows.length);

    // Open context menu again and copy just the clicked diagnostic row.
    await act(async () => {
      rows[0].dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 220,
        }),
      );
    });

    const copySingleItem = getMenuItemByLabel('Copy', true);
    expect(copySingleItem).toBeTruthy();

    await act(async () => {
      copySingleItem!.click();
      await Promise.resolve();
    });

    expect(writeTextMock).toHaveBeenCalledTimes(2);
    const copiedSingle = String(writeTextMock.mock.calls[1][0]);
    expect(copiedSingle).not.toContain('\n');
    expect(copiedSingle).toContain('ORR');

    // Expand toggle changes panel mode & height cleanly, and restores on second click.
    const diagPanel = container.querySelector('[data-testid="orrnn-diagnostics-panel"]') as HTMLElement;
    const expandBtn = container.querySelector('[data-testid="orrnn-diagnostics-expand-btn"]') as HTMLButtonElement;
    expect(diagPanel.dataset.panelMode).toBe('normal');

    await act(async () => {
      expandBtn.click();
    });
    expect(diagPanel.dataset.panelMode).toBe('expanded');
    expect(diagPanel.style.height).toBe('70%');

    await act(async () => {
      expandBtn.click();
    });
    expect(diagPanel.dataset.panelMode).toBe('normal');
    expect(diagPanel.style.height).toBe('136px');

    // Dragging the horizontal resizer upward increases diagnostics height smoothly.
    const resizer = container.querySelector('[data-testid="orrnn-diagnostics-resizer"]') as HTMLElement;
    await act(async () => {
      resizer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 400 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientY: 280 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientY: 280 }));
    });
    expect(parseInt(diagPanel.style.height, 10)).toBeGreaterThan(136);

    // Right-click Clear Output empties diagnostics and restores ready prompt.
    await act(async () => {
      rows[0].dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 220,
        }),
      );
    });
    const clearItem = getMenuItemByLabel('Clear Output', true);
    expect(clearItem).toBeTruthy();
    await act(async () => {
      clearItem!.click();
    });
    expect(container.querySelectorAll('[data-testid="orrnn-diagnostic-row"]')).toHaveLength(0);
    expect(container.textContent).toContain('Ready to compile .orrnn -> .rx5');
  });

  it('preserves color.new and color.rgb transparency and strips alpha in resolveOrrnnColorToken', () => {
    const colorRgbCall = ['color', 'rgb'].join('.');
    const source = `//@orrnn=1
indicator("Color Alpha Test", overlay = true)
let c_transp = color.new(color.white, 100)
let c_red_20 = color.new(color.red, 80)
let c_nested = color.new(color.new(color.red, 20), 80)
let c_na = color.new(na, 50)
let c_rgb_20 = ${colorRgbCall}(242, 54, 69, 80)
let c_rgb_transp = ${colorRgbCall}(255, 255, 255, 100)
draw.label("lbl_t", time = time, price = high, text = "POI", color = c_transp, text_color = color.white)
draw.label("lbl_r", time = time, price = close, text = "BOS", color = c_rgb_20, text_color = c_rgb_transp)
draw.box("box_r", left = time, top = high, right = time, bottom = low, border_color = c_nested, bg_color = c_red_20, border_width = 0, text = "SUPPLY")
draw.line("ln_na", x1 = time, y1 = low, x2 = time, y2 = high, color = c_na)
`;
    const compiled = compileOrrnnSource(source, { scriptId: 'color_alpha_test' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const vm = new OrrnnIndicatorVm();
    cleanups.push(() => vm.dispose());
    vm.loadRx5Sync(compiled.rx5Bytes!);
    const exec = vm.executeBars(generateBars(5));

    const lblT = exec.outputs.labels.find((l) => l.id === 'lbl_t');
    const lblR = exec.outputs.labels.find((l) => l.id === 'lbl_r');
    const boxR = exec.outputs.boxes.find((b) => b.id === 'box_r');
    const lnNa = exec.outputs.lines.find((l) => l.id === 'ln_na');

    expect(lblT?.color).toBe('token:tv_white@0');
    expect(resolveOrrnnColorWithAlpha(lblT?.color)).toEqual({
      color: 'transparent',
      alpha: 0,
      hasExplicitAlpha: true,
    });
    expect(resolveOrrnnColorToken(lblT?.color)).toBe('transparent');

    expect(boxR?.bgColor).toBe('token:tv_red@0.2');
    expect(boxR?.borderColor).toBe('token:tv_red@0.2');
    expect(boxR?.borderWidth).toBe(0);
    expect(resolveOrrnnColorWithAlpha(boxR?.bgColor)).toEqual({
      color: 'crimson',
      alpha: 0.2,
      hasExplicitAlpha: true,
    });
    expect(resolveOrrnnColorToken('token:tv_red@0.2')).toBe('crimson');

    expect(lnNa?.color).toBe('token:transparent');
    expect(resolveOrrnnColorWithAlpha(lnNa?.color)).toEqual({
      color: 'transparent',
      alpha: 0,
      hasExplicitAlpha: true,
    });

    expect(lblR?.color).toMatch(/^hsl\(.+\)@0\.2$/);
    expect(resolveOrrnnColorWithAlpha(lblR?.color).alpha).toBe(0.2);
    expect(lblR?.textColor).toBe('token:transparent');
    expect(resolveOrrnnColorWithAlpha(lblR?.textColor).alpha).toBe(0);
  });

  it('OrrnnDrawingsPrimitive skips transparent/none label rects, interpolates midpoint BOS labels, centers box text, and extends lines', () => {
    const primitive = new OrrnnDrawingsPrimitive();
    const bars = [
      { time: 1000, open: 100, high: 105, low: 95, close: 102 },
      { time: 1060, open: 102, high: 108, low: 100, close: 106 },
      { time: 1120, open: 106, high: 110, low: 103, close: 107 },
      { time: 1180, open: 107, high: 112, low: 104, close: 109 },
    ];
    const coordByTime = new Map<number, number>([
      [1000, 100],
      [1060, 200],
      [1120, 300],
      [1180, 400],
    ]);

    const mockChart = {
      timeScale: () => ({
        timeToCoordinate: (t: number) => coordByTime.get(t) ?? null,
        getVisibleRange: () => ({ from: 1000, to: 1180 }),
      }),
    };
    const mockSeries = {
      data: () => bars,
      priceToCoordinate: (p: number) => 400 - p,
    };

    primitive.attached({
      chart: mockChart as never,
      series: mockSeries as never,
      requestUpdate: vi.fn(),
    });

    const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; alpha: number; fillStyle: string }> = [];
    const strokeRectCalls: Array<unknown> = [];
    const fillTextCalls: Array<{ text: string; x: number; y: number; textAlign: string; textBaseline: string; fillStyle: string }> = [];
    const lineToCalls: Array<{ x: number; y: number }> = [];

    const stateStack: Array<{ globalAlpha: number; fillStyle: string; strokeStyle: string; textAlign: string; textBaseline: string; lineWidth: number }> = [];
    const mockCtx: Record<string, unknown> = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '10px sans-serif',
      textAlign: 'start',
      textBaseline: 'alphabetic',
      save: () => {
        stateStack.push({
          globalAlpha: Number(mockCtx.globalAlpha),
          fillStyle: String(mockCtx.fillStyle),
          strokeStyle: String(mockCtx.strokeStyle),
          textAlign: String(mockCtx.textAlign),
          textBaseline: String(mockCtx.textBaseline),
          lineWidth: Number(mockCtx.lineWidth),
        });
      },
      restore: () => {
        const prev = stateStack.pop();
        if (prev) Object.assign(mockCtx, prev);
      },
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      scale: vi.fn(),
      setLineDash: vi.fn(),
      moveTo: vi.fn(),
      lineTo: (x: number, y: number) => {
        lineToCalls.push({ x, y });
      },
      stroke: vi.fn(),
      measureText: (txt: string) => ({ width: txt.length * 6 }),
      fillRect: (x: number, y: number, w: number, h: number) => {
        fillRectCalls.push({
          x,
          y,
          w,
          h,
          alpha: Number(mockCtx.globalAlpha),
          fillStyle: String(mockCtx.fillStyle),
        });
      },
      strokeRect: (...args: unknown[]) => {
        strokeRectCalls.push(args);
      },
      fillText: (text: string, x: number, y: number) => {
        fillTextCalls.push({
          text,
          x,
          y,
          textAlign: String(mockCtx.textAlign),
          textBaseline: String(mockCtx.textBaseline),
          fillStyle: String(mockCtx.fillStyle),
        });
      },
    };

    const runDraw = () => {
      fillRectCalls.length = 0;
      strokeRectCalls.length = 0;
      fillTextCalls.length = 0;
      lineToCalls.length = 0;
      primitive.drawToCanvas({
        useBitmapCoordinateSpace: (
          cb: (scope: {
            context: CanvasRenderingContext2D;
            bitmapSize: { width: number; height: number };
            horizontalPixelRatio: number;
            verticalPixelRatio: number;
          }) => void,
        ) => {
          cb({
            context: mockCtx as unknown as CanvasRenderingContext2D,
            bitmapSize: { width: 800, height: 400 },
            horizontalPixelRatio: 1,
            verticalPixelRatio: 1,
          });
        },
      } as never);
    };

    // 1) Transparent label and style="none" label must draw zero boxes/borders
    primitive.setSnapshot({
      paneIndex: 0,
      boxes: [],
      lines: [],
      labels: [
        { id: 'l_t', time: 1060, price: 105, text: 'POI', color: 'token:tv_white@0', textColor: 'token:tv_white', style: 'label_up', paneIndex: 0 },
        { id: 'l_n', time: 1090, price: 108, text: 'BOS', color: 'token:tv_red', textColor: 'token:tv_red', style: 'none', paneIndex: 0 },
      ],
      tables: [],
    });
    runDraw();

    expect(fillRectCalls).toHaveLength(0);
    expect(strokeRectCalls).toHaveLength(0);
    expect(fillTextCalls.map((c) => c.text)).toEqual(['POI', 'BOS']);
    const bosCall = fillTextCalls.find((c) => c.text === 'BOS')!;
    // Midpoint 1090 between 1060 (x=200) and 1120 (x=300) -> interpolated x = 250
    expect(bosCall.x).toBeCloseTo(250, 5);

    // 2) Box with color.new alpha + border_width=0 + centered text, plus right-extended line
    primitive.setSnapshot({
      paneIndex: 0,
      boxes: [
        {
          id: 'b_sup',
          leftTime: 1000,
          rightTime: 1120,
          topPrice: 110,
          bottomPrice: 100,
          borderColor: 'token:tv_red@0.2',
          bgColor: 'token:tv_red@0.2',
          borderWidth: 0,
          text: 'SUPPLY',
          textColor: 'token:tv_white',
          paneIndex: 0,
        },
      ],
      lines: [
        {
          id: 'ln_bos',
          x1Time: 1000,
          y1Price: 105,
          x2Time: 1120,
          y2Price: 105,
          color: 'token:tv_green',
          width: 1,
          style: 'solid',
          extend: 'right',
          paneIndex: 0,
        },
      ],
      labels: [],
      tables: [],
    });
    runDraw();

    expect(fillRectCalls).toHaveLength(1);
    expect(fillRectCalls[0].alpha).toBeCloseTo(0.2, 5);
    expect(fillRectCalls[0].fillStyle).toBe('crimson');
    expect(strokeRectCalls).toHaveLength(0);

    expect(fillTextCalls).toHaveLength(1);
    expect(fillTextCalls[0].text).toBe('SUPPLY');
    expect(fillTextCalls[0].textAlign).toBe('center');
    expect(fillTextCalls[0].textBaseline).toBe('middle');
    expect(fillTextCalls[0].x).toBeCloseTo(200, 5);
    expect(fillTextCalls[0].y).toBeCloseTo(295, 5);

    expect(lineToCalls).toHaveLength(1);
    expect(lineToCalls[0].x).toBe(800);
  });

  it('signs .rx5 packages with WebCrypto Ed25519 signature over RX5-PKG-V1| || ContentSHA256', async () => {
    const compiled = compileOrrnnSource(`//@orrnn=1
algo("Ed25519 Signed Bot", overlay = true, max_bars_back = 200)
let fast = ta.ema(close, 9)
let slow = ta.ema(close, 21)
if ta.crossover(fast, slow) and position.size <= 0 {
  trade.buy(lots = 0.01, comment = "Long")
}
`);
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const signedResult = await signRx5PackageBytes(compiled.rx5Bytes!);
    expect(signedResult.signed).toBe(true);
    const decoded = decodeAndVerifyRx5(signedResult.rx5Bytes);
    expect(decoded.manifest.mode).toBe('algo');
    expect(decoded.manifest.permissions.place_orders).toBe(true);

    const domain = new TextEncoder().encode(RX5_SIGNING_DOMAIN);
    const msg = new Uint8Array(domain.length + decoded.contentSha256.length);
    msg.set(domain, 0);
    msg.set(decoded.contentSha256, domain.length);

    const importedPub = await crypto.subtle.importKey(
      'raw',
      new Uint8Array(decoded.authorPubKey),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    const verified = await crypto.subtle.verify(
      'Ed25519',
      importedPub,
      new Uint8Array(decoded.authorSig),
      msg,
    );
    expect(verified).toBe(true);
  });

  it('creates starter algo bots, deploys Ed25519-signed bots to workspace, and rejects non-algo scripts', async () => {
    const compMock = createMockCompilerWorker();
    const indMock = createMockIndicatorWorker();
    cleanups.push(compMock.cleanup, indMock.cleanup);

    const compilerSvc = new OrrnnCompilerService(() => compMock.port);
    const host = new OrrnnIndicatorHost(() => indMock.port);
    cleanups.push(() => compilerSvc.dispose(), () => host.dispose());

    const callOrder: string[] = [];
    const upsertScript = vi.fn(async (input: Record<string, unknown>) => {
      callOrder.push(`script:${String(input.mode)}`);
      return {
        script_id: String(input.script_id),
        broker_id: 'gamma',
        account_login: 200007,
        name: String(input.name),
        mode: input.mode as 'algo',
        source_orrnn: String(input.source_orrnn),
        rx5_sha256: String(input.rx5_sha256),
        version: 1,
        updated_at: '2026-11-25T18:00:00Z',
      };
    });
    const fakeSync = {
      getSnapshot: vi.fn(async () => ({ rev: 1, scripts: [], indicators: [] })),
      getChanges: vi.fn(async () => ({ rev: 1, changes: [] })),
      upsertScript,
      fetchScriptRx5: vi.fn(),
      deleteScript: vi.fn(async () => undefined),
      upsertIndicator: vi.fn(),
      deleteIndicator: vi.fn(async () => undefined),
      subscribe: vi.fn(() => () => undefined),
    };
    const upsertBot = vi.fn(async (botId: string, payload: Record<string, unknown>) => {
      callOrder.push('bot');
      return {
        bot_id: botId,
        broker_id: 'gamma',
        account_login: 200007,
        script_id: String(payload.script_id),
        script_name: 'Custom Bot 4',
        rx5_sha256: String(payload.rx5_sha256),
        symbol: String(payload.symbol),
        timeframe: String(payload.timeframe),
        inputs_json: (payload.inputs_json ?? {}) as Record<string, unknown>,
        risk_limits_json: (payload.risk_limits_json ?? {}) as Record<string, unknown>,
        status: 'stopped' as const,
        magic_number: Number(payload.magic_number),
        runner_epoch: 1,
        entity_rev: 1,
        updated_at: '2026-11-25T18:00:00Z',
      };
    });
    const onBotDeployed = vi.fn();

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        React.createElement(OrrnnEditorPanel, {
          compilerService: compilerSvc,
          indicatorHost: host,
          syncService: fakeSync as never,
          liveBotsAdapter: { upsertBot },
          symbol: 'XAUUSD',
          timeframe: 'M1',
          onBotDeployed,
        }),
      );
    });

    // Default script is indicator(...) mode -> Deploy 24/7 is hidden (context-aware toolbar)
    expect(container.querySelector('[data-testid="orrnn-deploy-bot-btn"]')).toBeNull();

    // Create a starter algo bot via + New dropdown — Deploy 24/7 should appear
    const newMenuBtn = container.querySelector('[data-testid="orrnn-new-menu-btn"]') as HTMLButtonElement;
    expect(newMenuBtn).toBeTruthy();
    await act(async () => {
      newMenuBtn.click();
    });
    const newBotBtn = container.querySelector('[data-testid="orrnn-new-bot-btn"]') as HTMLButtonElement;
    expect(newBotBtn).toBeTruthy();
    await act(async () => {
      newBotBtn.click();
    });

    // Now Deploy 24/7 is visible for algo mode
    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="orrnn-deploy-bot-btn"]')).toBeTruthy();
    });
    const deployBtn = container.querySelector('[data-testid="orrnn-deploy-bot-btn"]') as HTMLButtonElement;
    await act(async () => {
      deployBtn.click();
    });

    await vi.waitFor(() => {
      expect(upsertBot).toHaveBeenCalledTimes(1);
    });
    expect(callOrder).toEqual(['script:algo', 'bot']);
    expect(onBotDeployed).toHaveBeenCalledTimes(1);
    const [, botPayload] = upsertBot.mock.calls[0];
    expect(botPayload.symbol).toBe('XAUUSD');
    expect(botPayload.timeframe).toBe('M1');
    expect(botPayload.base_entity_rev).toBe(0);
    expect(botPayload.magic_number).toBeGreaterThanOrEqual(100000);
    expect(container.textContent).toContain('Deployed bot');
  });

  it('removes an applied custom .orrnn indicator via Remove from Chart', async () => {
    const compMock = createMockCompilerWorker();
    const indMock = createMockIndicatorWorker();
    cleanups.push(compMock.cleanup, indMock.cleanup);

    const compilerSvc = new OrrnnCompilerService(() => compMock.port);
    const host = new OrrnnIndicatorHost(() => indMock.port);
    const { chart, baseSeries } = createMockLwcChart();
    host.setChart(chart, baseSeries);
    host.setBars(generateBars(50));
    cleanups.push(() => compilerSvc.dispose(), () => host.dispose());

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        React.createElement(OrrnnEditorPanel, {
          compilerService: compilerSvc,
          indicatorHost: host,
          symbol: 'EURUSD',
          timeframe: 'M1',
        }),
      );
    });

    // Remove button is hidden until something is on the chart
    expect(container.querySelector('[data-testid="orrnn-remove-chart-btn"]')).toBeNull();

    const applyBtn = container.querySelector('[data-testid="orrnn-add-to-chart-btn"]') as HTMLButtonElement;
    expect(applyBtn).toBeTruthy();

    await act(async () => {
      applyBtn.click();
    });
    await vi.waitFor(() => {
      expect(host.getIndicators()).toHaveLength(1);
    });

    // After applying, the Remove button appears
    const removeBtn = container.querySelector('[data-testid="orrnn-remove-chart-btn"]') as HTMLButtonElement;
    expect(removeBtn).toBeTruthy();

    await act(async () => {
      removeBtn.click();
    });
    await vi.waitFor(() => {
      expect(host.getIndicators()).toHaveLength(0);
      expect(removeBtn.disabled).toBe(true);
      expect(container.textContent).toContain('Removed');
    });
  });

  it('executes SMC Lite with arrays, loops, dynamic boxes/lines/labels/tables, draw.delete cleanup, rollback, and browser rendering', async () => {
    const smcSource = `//@orrnn=1
indicator("SMC Lite (Clean-Room)", overlay = true, max_bars_back = 500)

const MAX_OBS: int = 3
const MAX_FVGS: int = 4

let swingLeft = input.int(2, title = "Swing Left", min = 1, max = 20)
let swingRight = input.int(2, title = "Swing Right", min = 1, max = 20)
let showFvg = input.bool(true, title = "Show FVGs")

state {
    let lastSwingHigh = 0.0
    let lastSwingLow = 0.0
    let lastSwingHighTime = 0.0
    let lastSwingLowTime = 0.0
    let hasSwingHigh = false
    let hasSwingLow = false
    let trend = 0
    let bosCount = 0
    let chochCount = 0
    let obBoxes = array.new_box()
    let obTops = array.new_float()
    let obBots = array.new_float()
    let obDirs = array.new_int()
    let fvgBoxes = array.new_box()
    let fvgTops = array.new_float()
    let fvgBots = array.new_float()
    let fvgDirs = array.new_int()
}

let ph = ta.pivothigh(high, swingLeft, swingRight)
let pl = ta.pivotlow(low, swingLeft, swingRight)

if not na(ph) {
    lastSwingHigh = ph
    lastSwingHighTime = time[swingRight]
    hasSwingHigh = true
}
if not na(pl) {
    lastSwingLow = pl
    lastSwingLowTime = time[swingRight]
    hasSwingLow = true
}

if hasSwingHigh and close > lastSwingHigh {
    let isChoch = trend < 0
    if isChoch {
        chochCount += 1
        line.new(nz(lastSwingHighTime, time), lastSwingHigh, time, lastSwingHigh, "none", color.purple, "dashed", 2)
        label.new(time, high, "CHoCH Bull", color.purple, "label_down", color.white, "small")
        alert("SMC CHoCH Bullish", "Price broke structure above swing high")
    } else {
        bosCount += 1
        line.new(nz(lastSwingHighTime, time), lastSwingHigh, time, lastSwingHigh, "none", color.green, "solid", 2)
        label.new(time, high, "BOS Bull", color.green, "label_down", color.white, "small")
        alert("SMC BOS Bullish", "Continuation break of structure")
    }
    trend = 1
    hasSwingHigh = false
    let obTop = nz(high[1], high)
    let obBot = nz(low[1], low)
    let obLeft = nz(time[1], time)
    let ob = box.new(obLeft, obTop, time + 180, obBot, color.green, 1, "solid", "none", color.new(color.green, 82), "Bull OB")
    array.push(obBoxes, ob)
    array.push(obTops, obTop)
    array.push(obBots, obBot)
    array.push(obDirs, 1)
    while array.size(obBoxes) > MAX_OBS {
        let expiredOb = array.shift(obBoxes)
        draw.delete(expiredOb)
        array.shift(obTops)
        array.shift(obBots)
        array.shift(obDirs)
    }
}

if hasSwingLow and close < lastSwingLow {
    let isChoch = trend > 0
    if isChoch {
        chochCount += 1
        line.new(nz(lastSwingLowTime, time), lastSwingLow, time, lastSwingLow, "none", color.purple, "dashed", 2)
        label.new(time, low, "CHoCH Bear", color.purple, "label_up", color.white, "small")
        alert("SMC CHoCH Bearish", "Price broke structure below swing low")
    } else {
        bosCount += 1
        line.new(nz(lastSwingLowTime, time), lastSwingLow, time, lastSwingLow, "none", color.red, "solid", 2)
        label.new(time, low, "BOS Bear", color.red, "label_up", color.white, "small")
        alert("SMC BOS Bearish", "Continuation break of structure")
    }
    trend = -1
    hasSwingLow = false
    let obTop = nz(high[1], high)
    let obBot = nz(low[1], low)
    let obLeft = nz(time[1], time)
    let ob = box.new(obLeft, obTop, time + 180, obBot, color.red, 1, "solid", "none", color.new(color.red, 82), "Bear OB")
    array.push(obBoxes, ob)
    array.push(obTops, obTop)
    array.push(obBots, obBot)
    array.push(obDirs, -1)
    while array.size(obBoxes) > MAX_OBS {
        let expiredOb = array.shift(obBoxes)
        draw.delete(expiredOb)
        array.shift(obTops)
        array.shift(obBots)
        array.shift(obDirs)
    }
}

if showFvg and bar_index >= 2 {
    if low > high[2] {
        let fvg = box.new(time[2], low, time + 180, high[2], color.teal, 1, "dashed", "none", color.new(color.teal, 85), "Bull FVG")
        array.push(fvgBoxes, fvg)
        array.push(fvgTops, low)
        array.push(fvgBots, high[2])
        array.push(fvgDirs, 1)
    } elif high < low[2] {
        let fvg = box.new(time[2], low[2], time + 180, high, color.orange, 1, "dashed", "none", color.new(color.orange, 85), "Bear FVG")
        array.push(fvgBoxes, fvg)
        array.push(fvgTops, low[2])
        array.push(fvgBots, high)
        array.push(fvgDirs, -1)
    }
    while array.size(fvgBoxes) > MAX_FVGS {
        let oldFvg = array.shift(fvgBoxes)
        box.delete(oldFvg)
        array.shift(fvgTops)
        array.shift(fvgBots)
        array.shift(fvgDirs)
    }
}

let obIdx = array.size(obBoxes) - 1
while obIdx >= 0 {
    let dir = obDirs[obIdx]
    let mitigated = (dir == 1 and low <= obBots[obIdx]) or (dir == -1 and high >= obTops[obIdx])
    if mitigated {
        let deadBox = array.remove(obBoxes, obIdx)
        draw.delete(deadBox)
        array.remove(obTops, obIdx)
        array.remove(obBots, obIdx)
        array.remove(obDirs, obIdx)
    } else {
        box.set_right(obBoxes[obIdx], time + 240)
    }
    obIdx -= 1
}

let fvgIdx = array.size(fvgBoxes) - 1
while fvgIdx >= 0 {
    let dir = fvgDirs[fvgIdx]
    let filled = (dir == 1 and low <= fvgBots[fvgIdx]) or (dir == -1 and high >= fvgTops[fvgIdx])
    if filled {
        let deadFvg = array.remove(fvgBoxes, fvgIdx)
        box.delete(deadFvg)
        array.remove(fvgTops, fvgIdx)
        array.remove(fvgBots, fvgIdx)
        array.remove(fvgDirs, fvgIdx)
    } else {
        box.set_right(fvgBoxes[fvgIdx], time + 240)
    }
    fvgIdx -= 1
}

draw.table("smc_hud", "top_right", 2, 4, color.border, color.bg)
draw.table_cell("smc_hud", 0, 0, "Bias", color.text)
draw.table_cell("smc_hud", 1, 0, trend > 0 ? "BULLISH" : trend < 0 ? "BEARISH" : "NEUTRAL", trend > 0 ? color.green : trend < 0 ? color.red : color.gray)
draw.table_cell("smc_hud", 0, 1, "BOS / CHoCH", color.text)
draw.table_cell("smc_hud", 1, 1, str.format("{0} / {1}", bosCount, chochCount), color.info)
draw.table_cell("smc_hud", 0, 2, "Active OBs", color.text)
draw.table_cell("smc_hud", 1, 2, str.tostring(array.size(obBoxes)), color.warning)
draw.table_cell("smc_hud", 0, 3, "Active FVGs", color.text)
draw.table_cell("smc_hud", 1, 3, str.tostring(array.size(fvgBoxes)), color.teal)

plot(hasSwingHigh ? lastSwingHigh : na, title = "SwingHigh", color = color.red)
plot(hasSwingLow ? lastSwingLow : na, title = "SwingLow", color = color.green)
`;
    const smcProfile: Array<[number, number, number, number]> = [
      [100.0, 102.0, 99.0, 101.0],
      [101.0, 105.0, 100.5, 104.5],
      [104.5, 108.0, 104.0, 106.0],
      [106.0, 106.5, 103.0, 103.5],
      [103.5, 104.0, 101.0, 101.5],
      [101.5, 102.0, 97.0, 98.0],
      [98.0, 101.5, 97.5, 101.0],
      [101.0, 104.0, 100.5, 103.5],
      [103.5, 110.5, 107.0, 109.5],
      [109.5, 113.5, 111.0, 112.5],
      [112.5, 114.0, 111.5, 113.0],
      [113.0, 113.2, 110.0, 110.5],
      [110.5, 111.0, 108.0, 108.5],
      [108.5, 109.0, 105.0, 106.0],
      [106.0, 107.0, 96.0, 96.2],
      [96.2, 96.5, 92.0, 92.5],
      [92.5, 93.0, 89.0, 90.0],
      [90.0, 92.0, 89.5, 91.5],
      [91.5, 94.0, 91.0, 93.5],
      [93.5, 97.5, 93.0, 97.0],
      [97.0, 115.0, 96.5, 114.5],
    ];
    const smcBars: BarInput[] = smcProfile.map(([open, high, low, close], i) => ({
      time: 1700000000 + i * 60,
      open,
      high,
      low,
      close,
      volume: 1000 + i * 50,
      barIndex: i,
      isBarClosed: true,
      isRealtime: false,
    }));

    const compiled = compileOrrnnSource(smcSource, { scriptId: 'smc_lite' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const vm = new OrrnnIndicatorVm();
    cleanups.push(() => vm.dispose());
    vm.loadRx5Sync(compiled.rx5Bytes!);
    for (let i = 0; i < smcBars.length - 1; i++) {
      expect(vm.stepBar(smcBars[i]).ok).toBe(true);
    }
    // Unconfirmed tick rollback on last bar must not duplicate BOS/CHoCH labels or OB boxes
    const lastBar = smcBars[smcBars.length - 1];
    expect(vm.stepBar({ ...lastBar, close: lastBar.close + 2, high: lastBar.high + 2, isBarClosed: false }).ok).toBe(true);
    expect(vm.stepBar(lastBar).ok).toBe(true);

    const out = vm.getOutputs();
    expect(out.labels.map((l) => l.text)).toEqual(['BOS Bull', 'CHoCH Bear', 'CHoCH Bull']);
    expect(out.lines.length).toBeGreaterThanOrEqual(3);
    expect(out.alerts.length).toBe(3);
    // Old boxes mitigated & deleted via draw.delete / box.delete -> only unmitigated active zones remain
    expect(out.boxes.length).toBeLessThanOrEqual(7);
    expect(out.tables.find((t) => t.id === 'smc_hud')?.cells.find((c) => c.row === 0 && c.col === 1)?.text).toBe('BULLISH');

    // Also host & render in OrrnnIndicatorHost + OrrnnDrawingsPrimitive
    const indMock = createMockIndicatorWorker();
    cleanups.push(indMock.cleanup);
    const host = new OrrnnIndicatorHost(() => indMock.port);
    cleanups.push(() => host.dispose());
    const { chart, baseSeries } = createMockLwcChart();
    host.setChart(chart, baseSeries);
    host.setBars(smcBars);

    const hosted = await host.addOrReplaceIndicator({
      instanceId: 'smc-inst-1',
      scriptId: 'smc_lite',
      title: 'SMC Lite',
      rx5Bytes: compiled.rx5Bytes!,
    });
    expect(hosted.outputs?.labels.map((l) => l.text)).toEqual(['BOS Bull', 'CHoCH Bear', 'CHoCH Bull']);
    expect(hosted.outputs?.tables).toHaveLength(1);
  });

  it('renders fill, bgcolor, barcolor, polyline, and honors draw.delete_all cleanup on OrrnnDrawingsPrimitive', () => {
    const src = `//@orrnn=1
indicator("Visual Primitives", overlay = true)
let p1 = plot(high, title = "Hi", color = color.profit)
let p2 = plot(low, title = "Lo", color = color.loss)
fill(p1, p2, color = color.new(color.info, 80))
bgcolor(color.new(color.profit, 88))
barcolor(close >= open ? color.profit : color.loss)
if bar_index == 0 {
  box.new(time, high, time + 60, low, color.info, 1, "solid", "none", color.new(color.info, 80), "Zone")
}
if bar_index == 2 {
  let pts = array.from(chart.point.new(time[2], low[2]), chart.point.new(time[1], high[1]), chart.point.new(time, close))
  polyline.new(pts, curved = true, closed = true, line_color = color.warning, fill_color = color.new(color.warning, 80), line_width = 2, line_style = "dashed")
  draw.delete_all("box")
}
`;
    const compiled = compileOrrnnSource(src, { scriptId: 'vis_prims' });
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();

    const vm = new OrrnnIndicatorVm();
    cleanups.push(() => vm.dispose());
    vm.loadRx5Sync(compiled.rx5Bytes!);
    const bars = [
      { time: 1000, open: 100, high: 106, low: 98, close: 104, volume: 100 },
      { time: 1060, open: 104, high: 112, low: 101, close: 108, volume: 120 },
      { time: 1120, open: 108, high: 115, low: 103, close: 111, volume: 140 },
    ];
    for (const b of bars) {
      expect(vm.stepBar(b).ok).toBe(true);
    }
    const outputs = vm.getOutputs();
    expect(outputs.boxes).toHaveLength(0); // removed by draw.delete_all("box")
    expect(outputs.fills).toHaveLength(1);
    expect(outputs.bgColors[0]?.points).toHaveLength(3);
    expect(outputs.barColors[0]?.points).toHaveLength(3);
    expect(outputs.polylines).toHaveLength(1);
    expect(outputs.polylines[0]?.points).toHaveLength(3);

    const primitive = new OrrnnDrawingsPrimitive();
    const coordByTime = new Map<number, number>([[1000, 100], [1060, 200], [1120, 300]]);
    primitive.attached({
      chart: {
        timeScale: () => ({
          timeToCoordinate: (t: number) => coordByTime.get(t) ?? null,
          getVisibleRange: () => ({ from: 1000, to: 1120 }),
        }),
      } as never,
      series: {
        data: () => bars,
        priceToCoordinate: (p: number) => 400 - p,
      } as never,
      requestUpdate: vi.fn(),
    });

    const ops = { fillRect: 0, fill: 0, stroke: 0, quad: 0 };
    const mockCtx: Record<string, unknown> = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '10px sans-serif',
      textAlign: 'start',
      textBaseline: 'alphabetic',
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      scale: vi.fn(),
      setLineDash: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: () => { ops.quad++; },
      fill: () => { ops.fill++; },
      stroke: () => { ops.stroke++; },
      fillRect: () => { ops.fillRect++; },
      strokeRect: vi.fn(),
      measureText: () => ({ width: 20 }),
      fillText: vi.fn(),
    };

    const plotsById: Record<string, (typeof outputs.plots)[number]> = {};
    for (const p of outputs.plots) plotsById[p.id] = p;
    primitive.setSnapshot({
      paneIndex: 0,
      boxes: outputs.boxes,
      lines: outputs.lines,
      labels: outputs.labels,
      tables: outputs.tables,
      polylines: outputs.polylines,
      fills: outputs.fills,
      bgColors: outputs.bgColors,
      barColors: outputs.barColors,
      plotsById,
    });
    primitive.drawToCanvas({
      useBitmapCoordinateSpace: (cb) => cb({
        context: mockCtx as unknown as CanvasRenderingContext2D,
        bitmapSize: { width: 600, height: 400 },
        horizontalPixelRatio: 1,
        verticalPixelRatio: 1,
      }),
    } as never);

    expect(ops.fillRect).toBeGreaterThanOrEqual(6); // 3 bgcolor cols + 3 barcolor candle bodies
    expect(ops.fill).toBeGreaterThanOrEqual(2); // fill() polygon + closed polyline fill
    expect(ops.quad).toBeGreaterThanOrEqual(1); // curved polyline
    expect(ops.stroke).toBeGreaterThanOrEqual(4); // 3 barcolor wicks + polyline stroke

    // After empty snapshot (draw.delete_all), zero draws happen
    ops.fillRect = ops.fill = ops.stroke = ops.quad = 0;
    primitive.setSnapshot({ paneIndex: 0, boxes: [], lines: [], labels: [], tables: [], polylines: [], fills: [], bgColors: [], barColors: [] });
    primitive.drawToCanvas({
      useBitmapCoordinateSpace: (cb) => cb({
        context: mockCtx as unknown as CanvasRenderingContext2D,
        bitmapSize: { width: 600, height: 400 },
        horizontalPixelRatio: 1,
        verticalPixelRatio: 1,
      }),
    } as never);
    expect(ops).toEqual({ fillRect: 0, fill: 0, stroke: 0, quad: 0 });
  });

  it('supports M1/M2 control flow, nested input.*, tuples, collections, 54 TA builtins, and ERR-017 CBOR snapshot/restore with seriesBuffers', () => {
    const src = `//@orrnn=1
indicator("M1/M2 Full Sync", overlay = false)
const SCALE: int = 2
fn pair_sum(a: float, b: float = 5.0) -> tuple {
    return [a + b, a * SCALE]
}

let emaFast = ta.ema(close, input.int(3, title = "Fast"))
let [stVal, stDir] = ta.supertrend(2.0, 3)
let [plusDi, minusDi, adxVal] = ta.dmi(3, 3)
let lr = ta.linreg(close, 3, 0)

state {
    let arr = array.from(1, 2, 3)
    let dict = map.new()
    let mat = matrix.new(2, 2, 1.0)
}
arr[0] = 10
let total = 0
for item in arr {
    if item == 2 { continue }
    total += item
    if total >= 13 { break }
}
let picked = 0
switch total {
    case 13:
        picked = 100
    default:
        picked = 0
}
let [s, dbl] = pair_sum(picked)
map.put(dict, "k", close[2])
matrix.set(mat, 0, 1, 4.0)
plot(nz(close[2], 0) + s + dbl + map.size(dict) + matrix.sum(mat) + nz(emaFast, 0) + nz(stDir, 0) + nz(adxVal, 0) + nz(lr, 0) + nz(plusDi, 0) + nz(minusDi, 0) + nz(stVal, 0), title = "Combined")
`;
    const compiled = compileOrrnnSource(src, { scriptId: 'm1_m2_full' });
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compiled.ok && compiled.rx5Bytes).toBeTruthy();
    expect(compiled.manifest?.inputs.some((i) => i.title === 'Fast' || i.id === 'input_0')).toBe(true);

    const bars = generateBars(12);
    const vm1 = new OrrnnIndicatorVm();
    const vm2 = new OrrnnIndicatorVm();
    cleanups.push(() => vm1.dispose(), () => vm2.dispose());

    vm1.loadRx5Sync(compiled.rx5Bytes!);
    vm2.loadRx5Sync(compiled.rx5Bytes!);

    for (let i = 0; i < 6; i++) {
      expect(vm1.stepBar(bars[i]).ok).toBe(true);
    }
    const snap = vm1.getStateSnapshot();
    vm2.restoreStateSnapshot(snap);

    for (let i = 6; i < bars.length; i++) {
      expect(vm1.stepBar(bars[i]).ok).toBe(true);
      expect(vm2.stepBar(bars[i]).ok).toBe(true);
    }

    const pts1 = vm1.getOutputs().plots[0]?.points ?? [];
    const pts2 = vm2.getOutputs().plots[0]?.points ?? [];
    expect(pts2).toEqual(pts1.slice(6));
    expect(Number.isFinite(pts2[0].value)).toBe(true);

    // Verify TA_STOCHRSI child-slot isolation (#8 / #11 parity: RSI uses st.extra while stoch ring uses st)
    const stochSrc = `//@orrnn=1
indicator("StochRsi Parity", overlay = false)
let [srK, srD] = ta.stochrsi(close, 5, 5, 2, 2)
plot(srK, title = "StochRsiK")
plot(srD, title = "StochRsiD")
`;
    const stochComp = compileOrrnnSource(stochSrc, { scriptId: 'stochrsi_parity' });
    expect(stochComp.ok && stochComp.rx5Bytes).toBeTruthy();
    const stochVm = new OrrnnIndicatorVm();
    cleanups.push(() => stochVm.dispose());
    stochVm.loadRx5Sync(stochComp.rx5Bytes!);
    const oscBars = Array.from({ length: 20 }, (_, i) => {
      const c = 100 + Math.sin(i * 0.7) * 5 + (i % 3 === 0 ? 1.5 : -0.5);
      return { time: 1_700_000_000 + i * 60, open: c - 0.3, high: c + 0.8, low: c - 0.8, close: c, volume: 1000 + i };
    });
    for (const b of oscBars) expect(stochVm.stepBar(b).ok).toBe(true);
    const srOutputs = stochVm.getOutputs();
    const srKPts = srOutputs.plots.find((p) => p.title === 'StochRsiK')?.points ?? [];
    const srDPts = srOutputs.plots.find((p) => p.title === 'StochRsiD')?.points ?? [];
    // Warmup: RSI(5) finite on bar 5, Stoch(5) on bar 9, SMA(2) K on bar 10 (10 pts), SMA(2) D on bar 11 (9 pts)
    expect(srKPts).toHaveLength(10);
    expect(srDPts).toHaveLength(9);
    for (const pt of [...srKPts, ...srDPts]) {
      expect(pt.value).toBeGreaterThanOrEqual(0);
      expect(pt.value).toBeLessThanOrEqual(100);
    }
    // Verify D is exact 2-period SMA of consecutive K values (proving K and D don't alias RSI/stoch ring)
    expect(srDPts[srDPts.length - 1].value).toBeCloseTo(
      (srKPts[srKPts.length - 2].value + srKPts[srKPts.length - 1].value) / 2,
      10,
    );
  });

  it('enforces SEC-003/SEC-005 caps, FlagServerOnly client rejection, static bytecode verifier, and WebCrypto Ed25519 verifyKey', async () => {
    const serverOnlyComp = compileOrrnnSource(`//@orrnn=1
algo("Server Vault Bot", overlay = true)
trade.buy(0.1)
`, { scriptId: 'srv_bot', serverOnly: true, gasLimitPerBar: 99_999_999, maxHeapBytes: 999_999_999 });
    expect(serverOnlyComp.ok && serverOnlyComp.rx5Bytes).toBeTruthy();
    expect(serverOnlyComp.manifest?.gas_limit_per_bar).toBe(HOST_MAX_GAS_PER_BAR);
    expect(serverOnlyComp.manifest?.max_heap_bytes).toBe(HOST_MAX_HEAP_BYTES);

    const decSrv = decodeAndVerifyRx5(serverOnlyComp.rx5Bytes!, { rejectServerOnly: false });
    expect((decSrv.header.flags & RX5_FLAG_SERVER_ONLY) !== 0).toBe(true);

    const indVm = new OrrnnIndicatorVm();
    const algoVm = new OrrnnAlgoVm();
    cleanups.push(() => indVm.dispose(), () => algoVm.dispose());
    expect(() => indVm.loadRx5Sync(serverOnlyComp.rx5Bytes!)).toThrow(PermissionDeniedError);
    await expect(indVm.loadRx5(serverOnlyComp.rx5Bytes!)).rejects.toThrow(PermissionDeniedError);
    expect(algoVm.loadRx5Sync(serverOnlyComp.rx5Bytes!).manifest.id).toBe('srv_bot');

    // Static bytecode verifier rejects out-of-bounds register BEFORE execution
    const indComp = compileOrrnnSource(`//@orrnn=1
indicator("Verify Test", overlay = true)
plot(close, title = "C")
`);
    const decInd = decodeAndVerifyRx5(indComp.rx5Bytes!);
    const prog = decodeCanonicalCbor<Record<string, unknown>>(decInd.compiledPayload);
    const badProg = { ...prog, instructions: [[1, 9999, 0, 0, 0, 0], [31, 0, 0, 0, 0, 0]] };
    const badRx5 = encodeRx5Package({
      manifest: decInd.manifest,
      constPool: decInd.constPool,
      compiledPayload: encodeCanonicalCbor(badProg),
      visualSchema: decInd.visualSchema,
      srcSha256: decInd.header.srcSha256,
    });
    expect(() => indVm.loadRx5Sync(badRx5)).toThrow(SignatureVerificationError);

    // WebCrypto Ed25519 signature verification via loadRx5(bytes, verifyKey)
    const signed = await signRx5PackageBytes(indComp.rx5Bytes!);
    expect(signed.signed).toBe(true);
    const signedDec = decodeAndVerifyRx5(signed.rx5Bytes);
    const wrongKey = new Uint8Array(32).fill(7);
    await expect(indVm.loadRx5(signed.rx5Bytes, wrongKey)).rejects.toThrow(SignatureVerificationError);
    const loaded = await indVm.loadRx5(signed.rx5Bytes, signedDec.authorPubKey);
    expect(loaded.id).toBeTruthy();
  });

  it('provides M1/M2 namespace autocomplete and cursor hover signature hints in OrrnnEditorPanel', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(React.createElement(OrrnnEditorPanel, {}));
    });

    const editor = container.querySelector('textarea[aria-label="Orrnn source editor"]') as HTMLTextAreaElement;
    expect(editor).toBeTruthy();

    // Closed popup keeps standard 2-space Tab indentation
    editor.selectionStart = editor.selectionEnd = 0;
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(editor.value.startsWith('  ')).toBe(true);

    // Typing "ta.super" triggers namespace autocomplete popup and selecting ta.supertrend updates hover hint
    const nextVal = `${editor.value}\nta.super`;
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      nativeSetter.call(editor, nextVal);
      editor.selectionStart = editor.selectionEnd = nextVal.length;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await vi.waitFor(() => {
      const popup = container.querySelector('[data-testid="orrnn-autocomplete-popup"]');
      expect(popup).toBeTruthy();
      expect(popup!.textContent).toContain('ta.supertrend');
    });

    const supertrendOpt = Array.from(container.querySelectorAll('[data-testid="orrnn-autocomplete-popup"] [role="option"]'))
      .find((el) => el.textContent?.includes('ta.supertrend')) as HTMLButtonElement | undefined;
    expect(supertrendOpt).toBeTruthy();
    await act(async () => {
      supertrendOpt!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });

    expect(editor.value).toContain('ta.supertrend');
    const hint = container.querySelector('[data-testid="orrnn-api-hint"]');
    expect(hint?.textContent).toContain('ta.supertrend(factor, atr_period)');
  });

  it('preserves input group/tooltip/unit metadata and minval/maxval/description aliases through RX5 CBOR and .set round-trip', () => {
    const richSource = `//@orrnn=1
algo("EA Input Metadata Parity", overlay = true)
let start_lot = input.float(0.01, title = "Starting Lot", group = "Core Trading", tooltip = "Initial order volume", unit = "lots", min = 0.01, max = 5.0, step = 0.01)
let pip_offset = input.float(0.00020, title = "Pip Offset", group = "Execution", description = "Offset in price units", unit = "price", minval = 0.00001, maxval = 0.05000, step = 0.00001)
let tp_dist = input.float(0.00200, title = "Take Profit Distance", group = "Execution", unit = "price", min = 0.00005, max = 0.50000, step = 0.00005)
let enable_trail = input.bool(true, title = "Enable Trailing", group = "Risk")
let mode = input.enum("EMA", title = "MA Mode", options = ["SMA", "EMA", "LWMA"], group = "Indicators")
let line_clr = input.color(color.blue, title = "Signal Color", group = "Visuals")
let src = input.source(close, title = "Price Source", group = "Indicators")
let label_note = input.string("London Session", title = "Order Comment", group = "Core Trading")
plot(src, title = "Src", color = line_clr)
`;
    const compiled = compileOrrnnSource(richSource, { scriptId: 'ea_input_meta_parity' });
    expect(compiled.ok).toBe(true);
    expect(compiled.rx5Bytes).toBeDefined();
    expect(compiled.manifest).toBeDefined();

    // Verify through canonical RX5 CBOR decode
    const decoded = decodeAndVerifyRx5(compiled.rx5Bytes!);
    const lotInput = decoded.manifest.inputs.find((inp) => inp.id === 'start_lot');
    expect(lotInput).toEqual({
      id: 'start_lot',
      title: 'Starting Lot',
      type: 'float',
      defval: 0.01,
      min: 0.01,
      max: 5.0,
      step: 0.01,
      optimizable: true,
      group: 'Core Trading',
      tooltip: 'Initial order volume',
      unit: 'lots',
    });

    // Verify description -> tooltip and minval/maxval -> min/max aliases
    const offsetInput = decoded.manifest.inputs.find((inp) => inp.id === 'pip_offset');
    expect(offsetInput).toEqual({
      id: 'pip_offset',
      title: 'Pip Offset',
      type: 'float',
      defval: 0.0002,
      min: 0.00001,
      max: 0.05,
      step: 0.00001,
      optimizable: true,
      group: 'Execution',
      tooltip: 'Offset in price units',
      unit: 'price',
    });

    // Verify Strategy Tester parseRx5Manifest also preserves group/tooltip/unit and source type
    const testerManifest = parseRx5Manifest(compiled.rx5Bytes!);
    const testerLot = testerManifest.inputs.find((inp) => inp.id === 'start_lot');
    expect(testerLot?.group).toBe('Core Trading');
    expect(testerLot?.tooltip).toBe('Initial order volume');
    expect(testerLot?.unit).toBe('lots');
    const testerSrc = testerManifest.inputs.find((inp) => inp.id === 'src');
    expect(testerSrc?.type).toBe('source');
    expect(testerSrc?.group).toBe('Indicators');

    // Verify backward compatibility: script without group/tooltip/unit omits all three keys
    const legacySource = `//@orrnn=1
indicator("Legacy Inputs", overlay = true)
let len = input.int(14, title = "Length", min = 2, max = 200, step = 1)
plot(ta.sma(close, len), title = "SMA")
`;
    const legacyComp = compileOrrnnSource(legacySource, { scriptId: 'legacy_inputs' });
    expect(legacyComp.ok && legacyComp.rx5Bytes).toBeTruthy();
    const legacyDecoded = decodeAndVerifyRx5(legacyComp.rx5Bytes!);
    const legacyLen = legacyDecoded.manifest.inputs[0];
    expect(legacyLen.id).toBe('len');
    expect('group' in legacyLen).toBe(false);
    expect('tooltip' in legacyLen).toBe(false);
    expect('unit' in legacyLen).toBe(false);

    // Verify .set round-trip via serializeManifestInputsToSetFile + parseSetFileForManifestInputs
    const initialValues: Record<string, number | boolean | string> = {
      start_lot: 0.25,
      pip_offset: 0.00020,
      tp_dist: 0.00200,
      enable_trail: false,
      mode: 'LWMA',
      line_clr: 'var(--info)',
      src: 'hlc3',
      label_note: 'NY Open Scalper',
    };
    const setText = serializeManifestInputsToSetFile(decoded.manifest.inputs, initialValues, {
      title: 'EA Input Metadata Parity',
      symbol: 'EURUSD',
      timeframe: 'M15',
      headerComment: 'RTX5 EA Properties Preset',
    });
    expect(setText).toContain('; RTX5 EA Properties Preset');
    expect(setText).not.toContain('||');
    expect(setText).toContain('pip_offset=0.0002');
    expect(setText).toContain('tp_dist=0.002');
    expect(setText).toContain('enable_trail=false');
    expect(setText).toContain('mode=LWMA');
    expect(setText).toContain('line_clr=var(--info)');
    expect(setText).toContain('label_note=NY Open Scalper');

    // Parse back with an extra unknown key and 5-decimal trailing-zero input
    const parsedBack = parseSetFileForManifestInputs(
      decoded.manifest.inputs,
      `${setText}UnknownExtra=42\n`,
    );
    expect(parsedBack.appliedCount).toBe(8);
    expect(parsedBack.unknownKeys).toEqual(['UnknownExtra']);
    expect(parsedBack.warnings).toHaveLength(1);
    expect(parsedBack.values).toEqual({
      start_lot: 0.25,
      pip_offset: 0.0002,
      tp_dist: 0.002,
      enable_trail: false,
      mode: 'LWMA',
      line_clr: 'var(--info)',
      src: 'hlc3',
      label_note: 'NY Open Scalper',
    });
  });

  it('M3: populates required_symbols & required_tfs, enforces ORR2006 nested guard, causal MTF non-repainting & MAX_SECURITY caps', async () => {
    const okSrc = `//@orrnn=1
indicator("MTF Discovery", overlay = true)
const ALT_SYM = "GBPUSD"
const ALT_TF = "H4"
let h1Close = request.security("EURUSD", "60", close)
let h4High = request.bars(ALT_SYM, ALT_TF, "high", 1)
let tickBid = request.tick("USDJPY", "bid")
plot(nz(h1Close, 0) + nz(h4High, 0) + nz(tickBid, 0))
`;
    const okComp = compileOrrnnSource(okSrc);
    expect(okComp.ok).toBe(true);
    expect(okComp.manifest?.permissions.request_history).toBe(true);
    expect(okComp.manifest?.required_symbols).toEqual(['EURUSD', 'GBPUSD', 'USDJPY']);
    expect(okComp.manifest?.required_tfs).toEqual(['1h', '4h']);

    const cyclicDirect = compileOrrnnSource(`//@orrnn=1
indicator("Cyclic Direct")
plot(request.security("EURUSD", "1h", request.security("GBPUSD", "1h", close)))
`);
    expect(cyclicDirect.ok).toBe(false);
    expect(cyclicDirect.diagnostics.some((d) => d.code === 'ORR2006')).toBe(true);

    const cyclicFn = compileOrrnnSource(`//@orrnn=1
indicator("Cyclic Fn")
fn getAlt() {
    return request.bars("EURUSD", "1h", "close", 0)
}
plot(request.security("GBPUSD", "1h", getAlt()))
`);
    expect(cyclicFn.ok).toBe(false);
    expect(cyclicFn.diagnostics.some((d) => d.code === 'ORR2006')).toBe(true);

    const mtfSrc = `//@orrnn=1
indicator("Causal MTF Alignment", overlay = true)
let h1Strict = request.security("EURUSD", "H1", close)
let h1Prev = request.bars("EURUSD", "1h", "close", 1)
let h1Peek = request.security("EURUSD", "60", close, "on")
let tickMid = request.tick("EURUSD", mid)
let tickSpread = request.tick("EURUSD", "spread")
let metaOk = syminfo.ticker == "EURUSD" and syminfo.currency == "USD" and timeframe.period == "1m" and timeframe.isintraday()
let sessionHit = session.in_range("0800-1630", 0) ? 1 : 0
plot(nz(h1Strict, -1), title = "H1Strict")
plot(nz(h1Prev, -1), title = "H1Prev")
plot(nz(h1Peek, -1), title = "H1Peek")
plot(nz(tickMid + tickSpread, -1), title = "TickCheck")
plot(metaOk ? time.hour() * 100 + sessionHit : -1, title = "TimeSession")
`;
    const mtfComp = compileOrrnnSource(mtfSrc);
    expect(mtfComp.ok).toBe(true);

    const h0Start = 1700035200; // 2023-11-15T08:00:00Z
    const h1Bars: BarInput[] = [
      { time: h0Start, open: 1.09, high: 1.11, low: 1.08, close: 1.10, volume: 5000 },
      { time: h0Start + 3600, open: 1.10, high: 1.15, low: 1.095, close: 1.14, volume: 6000 },
    ];
    const m1Bars: BarInput[] = [
      { time: h0Start + 58 * 60, open: 1.095, high: 1.101, low: 1.094, close: 1.099, volume: 100, isBarClosed: true },
      { time: h0Start + 59 * 60, open: 1.099, high: 1.102, low: 1.098, close: 1.100, volume: 50, isBarClosed: false },
      { time: h0Start + 59 * 60, open: 1.099, high: 1.102, low: 1.098, close: 1.101, volume: 120, isBarClosed: true },
      { time: h0Start + 65 * 60, open: 1.101, high: 1.12, low: 1.10, close: 1.115, volume: 200, isBarClosed: true },
    ];

    const vm = new OrrnnIndicatorVm();
    vm.setSymbolInfo({ symbol: 'EURUSD', baseCurrency: 'EUR', quoteCurrency: 'USD', digits: 5 });
    vm.setTimeframe('M1');
    vm.setSecondarySeries('EURUSD', '1h', h1Bars);
    vm.setSecondaryTick('EURUSD', { time: h0Start + 58 * 60, bid: 1.0989, ask: 1.0991, volume: 10 });
    await vm.loadRx5(mtfComp.rx5Bytes!);

    expect(vm.stepBar(m1Bars[0]).ok).toBe(true);
    expect(vm.getOutputs().plots[0].points.at(-1)?.value).toBe(-1); // H0 still unclosed at 08:58
    expect(vm.getOutputs().plots[2].points.at(-1)?.value).toBeCloseTo(1.10, 12); // peek sees 1.10
    expect(vm.getOutputs().plots[3].points.at(-1)?.value).toBeCloseTo(1.0992, 12);
    expect(vm.getOutputs().plots[4].points.at(-1)?.value).toBe(801);

    expect(vm.stepBar(m1Bars[1]).ok).toBe(true); // 08:59 forming -> strict STILL -1
    expect(vm.getOutputs().plots[0].points.at(-1)?.value).toBe(-1);

    expect(vm.stepBar(m1Bars[2]).ok).toBe(true); // 08:59 closed -> confirmTime=09:00 -> H0 closed!
    expect(vm.getOutputs().plots[0].points.at(-1)?.value).toBeCloseTo(1.10, 12);
    expect(vm.getOutputs().plots[1].points.at(-1)?.value).toBe(-1);

    expect(vm.stepBar(m1Bars[3]).ok).toBe(true); // 09:05 closed -> strict still 1.10, peek=1.14
    expect(vm.getOutputs().plots[0].points.at(-1)?.value).toBeCloseTo(1.10, 12);
    expect(vm.getOutputs().plots[2].points.at(-1)?.value).toBeCloseTo(1.14, 12);

    // Worker + OrrnnIndicatorHost context passthrough check
    const channel = new MessageChannel();
    const cleanupPort = attachIndicatorWorkerPort(channel.port2 as unknown as IndicatorWorkerPortLike);
    const host = new OrrnnIndicatorHost(() => channel.port1 as unknown as IndicatorWorkerClientPort);
    host.setMarketContext('EURUSD', 'M1', { baseCurrency: 'EUR', quoteCurrency: 'USD', digits: 5 });
    host.setSecondarySeries('EURUSD', '1h', h1Bars);
    host.setSecondaryTick('EURUSD', { time: h0Start + 58 * 60, bid: 1.0989, ask: 1.0991, volume: 10 });
    host.setBars([m1Bars[0], m1Bars[2], m1Bars[3]]);
    const hosted = await host.addOrReplaceIndicator({
      instanceId: 'mtf-host-test',
      scriptId: 'mtf_host_test',
      rx5Bytes: mtfComp.rx5Bytes!,
    });
    expect(hosted.outputs?.plots[0].points.map((p) => Number(p.value.toFixed(2)))).toEqual([-1, 1.1, 1.1]);
    host.dispose();
    cleanupPort();
    channel.port1.close();
    channel.port2.close();

    // Stream & lookback security caps
    vm.dispose();
    const capVm = new OrrnnIndicatorVm();
    const sampleBar: BarInput = { time: h0Start, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 };
    for (let i = 0; i < MAX_SECURITY_STREAMS; i++) {
      capVm.setSecondarySeries(`SYM${i}`, '1m', [sampleBar]);
    }
    expect(() => capVm.setSecondarySeries('SYM_OVER', '1m', [sampleBar])).toThrow(HeapLimitError);
    expect(() =>
      capVm.setSecondarySeries('SYM0', '1m', new Array(MAX_SECURITY_LOOKBACK + 1).fill(sampleBar)),
    ).toThrow(HeapLimitError);
    capVm.dispose();
  });

  it('M4: blocks position.*/order.*/account.* in indicator() mode and executes EA ticket enumeration, stop_limit, & lifecycle hooks', async () => {
    const blocked = compileOrrnnSource(`//@orrnn=1
indicator("Blocked Enumeration")
plot(position.total())
`);
    expect(blocked.ok).toBe(false);
    expect(blocked.diagnostics.some((d) => d.code === 'ORR2001')).toBe(true);

    const eaSrc = `//@orrnn=1
algo("M4 Hedging Lifecycle EA", overlay = true)

state {
    let timerHits = 0
    let lastTimerTs = 0
    let lastSummary = ""
}

on_timer {
    timerHits += 1
    lastTimerTs = timer.now()
}

on_trade {
    lastSummary = str.format("{0}:{1}:{2}", trade.event_type(), trade.event_ticket(), trade.event_symbol())
    if trade.event_type() == "fill" {
        alert("EA Fill", lastSummary)
    }
}

on_deinit {
    alert("EA Deinit", str.format("Timers={0}", timerHits))
}

let cnt = position.total("EURUSD")
let i = 0
while i < cnt {
    let tk = position.ticket(i, "EURUSD")
    if position.side(tk) == "buy" and (position.current_price(tk) - 0.0020) > position.sl(tk) {
        trade.modify_position(ticket = tk, sl = position.current_price(tk) - 0.0020, tp = position.tp(tk), comment = "Trail")
    }
    i += 1
}

if order.total("EURUSD") == 0 and account.is_demo() and account.is_hedging() {
    trade.buy_stop_limit(lots = 0.25, price = close + 0.005, stop_limit_price = close + 0.004, sl = close - 0.003, tp = close + 0.015, symbol = "EURUSD", magic = 777, expiration = time + 3600)
} elif order.total("EURUSD") > 0 {
    let ot = order.ticket(0, "EURUSD")
    if order.magic(ot) == 999 {
        trade.cancel_order(ot)
    }
}

plot(position.total() * 100 + order.total(), title = "Counts")
plot(account.leverage() + account.margin_level(), title = "Acct")
plot(timerHits + lastTimerTs, title = "Timer")
`;
    const comp = compileOrrnnSource(eaSrc);
    expect(comp.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(comp.ok).toBe(true);

    const vm = new OrrnnAlgoVm();
    await vm.loadRx5(comp.rx5Bytes!);
    vm.setAccountState({
      balance: 10_000,
      equity: 10_300,
      freeMargin: 9_500,
      margin: 500,
      positionSize: 0.25,
      positionAvgPrice: 1.09,
      positionPnl: 300,
      positionCount: 1,
      currency: 'USD',
      leverage: 100,
      marginLevel: 2060,
      accountMode: 'hedging',
      isDemo: true,
      positions: [
        {
          ticket: 101,
          symbol: 'EURUSD',
          side: 'buy',
          volume: 0.25,
          openPrice: 1.09,
          currentPrice: 1.105,
          sl: 1.095,
          tp: 1.12,
          profit: 300,
          swap: 0,
          commission: -1.5,
          magic: 777,
          comment: 'Leg 1',
          openTime: 1700035000,
        },
      ],
      orders: [],
    });

    const bar0: BarInput = { time: 1700035200, open: 1.1, high: 1.106, low: 1.099, close: 1.104, volume: 500, barIndex: 0 };
    expect(vm.stepTimer(1700035205).ok).toBe(true);
    expect(vm.stepTrade({ type: 'fill', ticket: 101, symbol: 'EURUSD', volume: 0.25, price: 1.09, profit: 0 }).ok).toBe(true);
    expect(vm.stepBar(bar0).ok).toBe(true);

    const intents0 = vm.drainOrderIntents();
    expect(intents0).toHaveLength(2);
    expect(intents0[0]).toMatchObject({ action: 'modify', ticket: 101, sl: 1.105 - 0.002, tp: 1.12 });
    expect(intents0[1]).toMatchObject({ action: 'buy_stop_limit', volume: 0.25, magic: 777 });

    vm.setAccountState({
      orders: [
        {
          ticket: 505,
          symbol: 'EURUSD',
          type: 'buy_limit',
          volume: 0.1,
          price: 1.092,
          sl: 1.088,
          tp: 1.105,
          magic: 999,
          comment: 'Old',
          setupTime: 1700035100,
          expiration: 1700039000,
        },
      ],
    });
    expect(vm.stepBar({ ...bar0, time: 1700035260, barIndex: 1 }).ok).toBe(true);
    expect(vm.drainOrderIntents()[1]).toMatchObject({ action: 'cancel', ticket: 505 });

    expect(vm.stepDeinit().ok).toBe(true);
    const outs = vm.getOutputs();
    expect(outs.plots[0].points[0].value).toBe(100);
    expect(outs.plots[1].points[0].value).toBe(2160);
    expect(outs.plots[2].points[0].value).toBe(1 + 1700035205);
    expect(outs.alerts.some((a) => a.title === 'EA Fill' && a.message === 'fill:101:EURUSD')).toBe(true);
    expect(outs.alerts.some((a) => a.title === 'EA Deinit' && a.message === 'Timers=1')).toBe(true);
    vm.dispose();

    // Autocomplete & signature hover docs for M3/M4
    expect(matchOrrnnAutocomplete('request.', 10).map((e) => e.name)).toContain('request.security');
    expect(matchOrrnnAutocomplete('position.', 20).map((e) => e.name)).toContain('position.ticket');
    expect(matchOrrnnAutocomplete('order.', 20).map((e) => e.name)).toContain('order.expiration');
    expect(matchOrrnnAutocomplete('trade.buy_stop_limit', 5)[0]?.name).toBe('trade.buy_stop_limit');
    const ctx = extractCursorTokenContext('trade.modify_position(ticket', 28);
    expect(ctx.callEntry?.name).toBe('trade.modify_position');
  });

  it('enforces RFC 8949 section 4.2 strict deterministic CBOR decoding in orrnnRx5Codec', () => {
    // Overlong 1-byte uint8 (0x18 0x05 instead of 0x05)
    expect(() => decodeCanonicalCbor(new Uint8Array([0x18, 0x05]))).toThrow(/Non-canonical CBOR uint8/i);
    // Overlong uint8 inside array fast-path [5]
    expect(() => decodeCanonicalCbor(new Uint8Array([0x81, 0x18, 0x05]))).toThrow(/Non-canonical CBOR uint8/i);
    // Overlong 2-byte uint16 (0x19 0x00 0x20)
    expect(() => decodeCanonicalCbor(new Uint8Array([0x19, 0x00, 0x20]))).toThrow(/Non-canonical CBOR uint16/i);
    // Duplicate map key {"a": 1, "a": 2}
    expect(() =>
      decodeCanonicalCbor(new Uint8Array([0xa2, 0x61, 0x61, 0x01, 0x61, 0x61, 0x02])),
    ).toThrow(/Duplicate CBOR map key/i);
    // Unsorted map keys {"b": 1, "a": 2}
    expect(() =>
      decodeCanonicalCbor(new Uint8Array([0xa2, 0x61, 0x62, 0x01, 0x61, 0x61, 0x02])),
    ).toThrow(/canonical CBOR byte order/i);
    // Non-canonical float64 encoding 1.5 (exact in float16)
    expect(() =>
      decodeCanonicalCbor(new Uint8Array([0xfb, 0x3f, 0xf8, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])),
    ).toThrow(/Non-canonical CBOR float64/i);
    // Non-canonical float32 encoding 1.5 (exact in float16)
    expect(() =>
      decodeCanonicalCbor(new Uint8Array([0xfa, 0x3f, 0xc0, 0x00, 0x00])),
    ).toThrow(/Non-canonical CBOR float32/i);
  });

  it('supports OBC1 v2.2 Trading API 2.0, 64-bit tickets, CBOR v3 snapshots, .size/.length props, and ORR2001/ORR2002/ORR2006 guards', async () => {
    // 1) Collection .size / .length property access parity (#51)
    const sizeSrc = `//@orrnn=1
indicator("Prop Size Parity")
let arr = array.new_float(3, 1.5)
let m = map.new()
map.put(m, "k1", 10)
map.put(m, "k2", 20)
plot(arr.size * 10 + m.size + arr.length * 100, title = "Sizes")
`;
    const sizeComp = compileOrrnnSource(sizeSrc, { scriptId: 'prop-size-parity' });
    expect(sizeComp.ok && sizeComp.rx5Bytes).toBeTruthy();
    const sizeVm = new OrrnnIndicatorVm();
    await sizeVm.loadRx5(sizeComp.rx5Bytes!);
    const bar0: BarInput = { time: 1_704_067_200, open: 1.1, high: 1.102, low: 1.099, close: 1.101, volume: 100, barIndex: 0, isBarClosed: true };
    expect(sizeVm.stepBar(bar0).ok).toBe(true);
    expect(sizeVm.getOutputs().plots[0]?.points[0]?.value).toBe(332);
    sizeVm.dispose();

    // 2) Indicator mode blocks Trading API 2.0, nested security inside function+loop (ORR2006), negative lookback (ORR2002)
    for (const expr of [
      'plot(basket.count("buy"))',
      'plot(history.deal_total())',
      'plot(str.length(trade.last_intent_id()))',
      'plot(trade.result_filled_volume("intent:0:1"))',
      'plot(trade.calc_lots_by_risk(1.0, 5.0))',
      'plot(account.trade_allowed() ? 1 : 0)',
    ]) {
      const bad = compileOrrnnSource(`//@orrnn=1\nindicator("Blocked v2")\n${expr}\n`);
      expect(bad.ok).toBe(false);
      expect(bad.diagnostics.some((d) => d.code === 'ORR2001')).toBe(true);
    }

    const negLookback = compileOrrnnSource(`//@orrnn=1
indicator("Neg Lookback")
let x = request.security("EURUSD", "1h", close[-1])
plot(x)
`);
    expect(negLookback.ok).toBe(false);
    expect(negLookback.diagnostics.some((d) => d.code === 'ORR2002')).toBe(true);

    const nestedSec = compileOrrnnSource(`//@orrnn=1
indicator("Nested Sec")
fn helper(sym: string) -> float {
  return request.security(sym, "1h", close)
}
let out = request.security("EURUSD", "1h", helper("GBPUSD"))
plot(out)
`);
    expect(nestedSec.ok).toBe(false);
    expect(nestedSec.diagnostics.some((d) => d.code === 'ORR2006')).toBe(true);

    // 3) 64-bit tickets, basket.*, history.*, position.list/is_owned/version/snapshot_age_ms, trade.calc_*, trail_stop, break_even, close_*
    const v2Src = `//@orrnn=1
algo("Browser v2 Contract", overlay = true)
let posIds = position.list("XAUUSD")
let ordIds = order.list("XAUUSD")
let tkBuy = basket.oldest_ticket("buy", "XAUUSD", 777)
let tkSell = basket.oldest_ticket("sell", "XAUUSD", 777)
let ord0 = order.ticket_id(0, "XAUUSD")
let owned = position.is_owned(tkBuy) ? 1 : 0
let foreign = position.is_owned(position.ticket_id(2, "XAUUSD")) ? 1 : 0
let lotsOk = trade.calc_lots_by_risk(1.0, 5.0, false)
let lotsZero = trade.calc_lots_by_risk(0.01, 5.0, false)
let deal0 = history.deal_ticket(0)
let histNet = history.deal_profit(deal0)

if bar_index == 0 {
  trade.trail_stop(tkBuy, 4.0)
  trade.break_even(tkBuy, 5.0, 1.0)
  trade.close_partial(tkBuy, 0.05, comment = "TrimV2")
  trade.close_by(tkBuy, tkSell, comment = "PairV2")
  trade.cancel_ticket(ord0, comment = "CancelV2")
  trade.close_all("XAUUSD", comment = "OwnedOnlyV2")
}

plot(array.size(posIds) * 100 + array.size(ordIds) * 10 + owned * 2 + foreign, title = "V2Counts")
plot(position.version() * 1000 + position.snapshot_age_ms() + histNet, title = "V2Meta")
plot(lotsOk + lotsZero, title = "V2RiskLots")
alert("V2IDs", str.format("{0}|{1}|{2}|{3}", tkBuy, tkSell, ord0, history.deal_ticket(0)))
`;
    const v2Comp = compileOrrnnSource(v2Src, { scriptId: 'browser-v2-contract' });
    expect(v2Comp.ok && v2Comp.rx5Bytes).toBeTruthy();

    const vm = new OrrnnAlgoVm();
    await vm.loadRx5(v2Comp.rx5Bytes!, undefined, { allowServerOnly: false });
    vm.setBotIdentity({ botId: 'bot-xau-777', botMagic: 777 });
    vm.setSymbolInfo({
      symbol: 'XAUUSD',
      baseCurrency: 'XAU',
      quoteCurrency: 'USD',
      digits: 2,
      tickSize: 0.01,
      point: 0.01,
      tickValue: 1.0,
      contractSize: 100,
      minLot: 0.01,
      maxLot: 50,
      lotStep: 0.01,
      spread: 0.25,
      stopsLevel: 10,
      marginCurrency: 'XAU',
      calcMode: 'forex',
      commissionPerLot: 7,
      marginRate: 1,
      quoteToAccountRate: 1,
    });
    vm.setTimeframe('M15');
    vm.setAccountState({
      balance: 10_000,
      equity: 10_180,
      freeMargin: 9_600,
      margin: 580,
      positionSize: 0.1,
      positionAvgPrice: 2025,
      positionPnl: 180,
      positionCount: 3,
      currency: 'USD',
      leverage: 100,
      stopOutLevel: 50,
      accountMode: 'hedging',
      isDemo: true,
      botId: 'bot-xau-777',
      botMagic: 777,
      snapshotVersion: 9,
      snapshotTimeMs: 1_704_067_200_000 - 250,
      tradeAllowed: true,
      algoAllowed: true,
      positions: [
        {
          ticket: '9007199254741000001',
          symbol: 'XAUUSD',
          side: 'buy',
          volume: 0.2,
          openPrice: 2030,
          currentPrice: 2040,
          sl: 2020,
          tp: 2080,
          profit: 200,
          swap: 0,
          commission: -1.4,
          magic: 777,
          comment: 'OwnedBuy',
          openTime: 1_704_060_000,
          botId: 'bot-xau-777',
        },
        {
          ticket: '9007199254741000002',
          symbol: 'XAUUSD',
          side: 'sell',
          volume: 0.1,
          openPrice: 2035,
          currentPrice: 2040,
          sl: 2060,
          tp: 2000,
          profit: -50,
          swap: 0,
          commission: -0.7,
          magic: 777,
          comment: 'OwnedSell',
          openTime: 1_704_060_100,
          botId: 'bot-xau-777',
        },
        {
          ticket: '9007199254741000009',
          symbol: 'XAUUSD',
          side: 'buy',
          volume: 0.1,
          openPrice: 2028,
          currentPrice: 2040,
          sl: 0,
          tp: 0,
          profit: 120,
          swap: 0,
          commission: -0.7,
          magic: 999,
          comment: 'Foreign',
          openTime: 1_704_060_200,
          botId: 'foreign-bot',
        },
      ],
      orders: [
        {
          ticket: '9007199254741005555',
          symbol: 'XAUUSD',
          type: 'buy_limit',
          volume: 0.05,
          price: 2010,
          sl: 2000,
          tp: 2050,
          magic: 777,
          comment: 'Limit64',
          setupTime: 1_704_065_000,
          expiration: 0,
          botId: 'bot-xau-777',
        },
      ],
      historyDeals: [
        {
          ticket: '9007199254748880001',
          orderTicket: '9007199254741000000',
          symbol: 'XAUUSD',
          side: 'sell',
          volume: 0.1,
          price: 2032,
          profit: 45,
          commission: -0.7,
          swap: 0,
          time: 1_704_064_000,
          magic: 777,
          comment: 'PrevDeal',
        },
      ],
    });

    // Forming tick emits intents once; closing the same bar rolls back cleanly without duplicating intents
    expect(vm.stepBar({ time: 1_704_067_200, open: 2039, high: 2041, low: 2038, close: 2040, volume: 100, barIndex: 0, isBarClosed: false }).ok).toBe(true);
    const intents = vm.drainOrderIntents();
    expect(intents.map((i) => i.action)).toEqual(['modify', 'modify', 'close_partial', 'close_by', 'cancel', 'close_all']);
    expect(intents[2]).toMatchObject({ ticketId: '9007199254741000001', volume: 0.05 });
    expect(intents[3]).toMatchObject({ ticketId: '9007199254741000001', counterTicketId: '9007199254741000002' });
    expect(intents[4]).toMatchObject({ ticketId: '9007199254741005555' });
    expect(intents[5]).toMatchObject({ scope: 'owned' });

    expect(vm.stepBar({ time: 1_704_067_200, open: 2039, high: 2041, low: 2038, close: 2040, volume: 120, barIndex: 0, isBarClosed: true }).ok).toBe(true);
    expect(vm.drainOrderIntents()).toEqual([]);

    const outs = vm.getOutputs();
    expect(outs.plots[0]?.points[0]?.value).toBe(312); // 3*100 + 1*10 + 1*2 + 0
    expect(outs.plots[1]?.points[0]?.value).toBe(9295); // 9*1000 + 250 + 45
    expect(outs.plots[2]?.points[0]?.value).toBe(0.2); // 0.2 + 0.0 (below minLot strictly 0)
    expect(outs.alerts[outs.alerts.length - 1]?.message).toBe(
      '9007199254741000001|9007199254741000002|9007199254741005555|9007199254748880001',
    );
    vm.dispose();

    // Monotonic recordExecutionResult + CBOR v3 snapshot persistence
    const snapComp = compileOrrnnSource(`//@orrnn=1
algo("Snapshot Persist V2", overlay = true)
if bar_index == 0 {
  trade.buy(lots = 0.2, comment = "Once")
}
plot(trade.result_status("intent:0:1") == "filled" ? 1 : 0, title = "IsFilled")
plot(trade.result_filled_volume("intent:0:1"), title = "FilledVol")
`, { scriptId: 'snap-persist-v2' });
    expect(snapComp.ok && snapComp.rx5Bytes).toBeTruthy();
    const vmSnap1 = new OrrnnAlgoVm();
    await vmSnap1.loadRx5(snapComp.rx5Bytes!, undefined, { allowServerOnly: false });
    expect(vmSnap1.stepBar(bar0).ok).toBe(true);
    const snapIntentId = vmSnap1.drainOrderIntents()[0]?.intentId;
    expect(snapIntentId).toBe('intent:0:1');
    vmSnap1.recordExecutionResult({ intentId: 'intent:0:1', status: 'filled', ticket: '9007199254741000001', filledVolume: 0.2, price: 2040 });
    vmSnap1.recordExecutionResult({ intentId: 'intent:0:1', status: 'submitted', filledVolume: 0.01 }); // must NOT downgrade terminal filled!
    const snapV3 = vmSnap1.getStateSnapshot();
    vmSnap1.dispose();

    const vmRestored = new OrrnnAlgoVm();
    await vmRestored.loadRx5(snapComp.rx5Bytes!, undefined, { allowServerOnly: false });
    vmRestored.restoreStateSnapshot(snapV3);
    expect(vmRestored.stepBar({ ...bar0, time: 1_704_067_260, barIndex: 1 }).ok).toBe(true);
    expect(vmRestored.getOutputs().plots[0]?.points[0]?.value).toBe(1);
    expect(vmRestored.getOutputs().plots[1]?.points[0]?.value).toBe(0.2);
    vmRestored.dispose();
  });

  it('enforces #40/#44/#47 VM redteam security ceilings (indicator isolation, serverOnly reject, heap/gas caps, prototype & rollback safety)', async () => {
    // 1) Indicator LOAD_INPUT account.* override must resolve to NaN (#47)
    const indSrc = `//@orrnn=1
indicator("Ind Input Isolation")
let src = input.source(close, id = "src", title = "Source")
plot(math.is_na(src) ? -1.0 : src, title = "Val")
`;
    const indComp = compileOrrnnSource(indSrc, { scriptId: 'ind-account-leak' });
    expect(indComp.ok && indComp.rx5Bytes).toBeTruthy();
    const indVm = new OrrnnIndicatorVm();
    indVm.setAccountState({ balance: 99_999, equity: 88_888 });
    indVm.setInputOverrides({ src: 'account.balance' });
    await indVm.loadRx5(indComp.rx5Bytes!);
    const bar0: BarInput = { time: 1_704_067_200, open: 1.1, high: 1.11, low: 1.09, close: 1.105, volume: 50, barIndex: 0, isBarClosed: true };
    expect(indVm.stepBar(bar0).ok).toBe(true);
    expect(indVm.getOutputs().plots[0]?.points[0]?.value).toBe(-1);
    indVm.dispose();

    // 2) FlagServerOnly policy clamp rejects serverOnly on Strategy/Indicator even with override, and on Algo when allowServerOnly: false (#44)
    const serverOnlyComp = compileOrrnnSource(
      `//@orrnn=1\nalgo("ServerOnlyEA", overlay = true)\nplot(close)\n`,
      { scriptId: 'server-only-clamp', serverOnly: true },
    );
    expect(serverOnlyComp.ok && serverOnlyComp.rx5Bytes).toBeTruthy();
    const stratVmClamp = new OrrnnStrategyVm();
    await expect(stratVmClamp.loadRx5(serverOnlyComp.rx5Bytes!, undefined, { allowServerOnly: true })).rejects.toThrow(PermissionDeniedError);
    stratVmClamp.dispose();
    const clientAlgoVm = new OrrnnAlgoVm();
    await expect(clientAlgoVm.loadRx5(serverOnlyComp.rx5Bytes!, undefined, { allowServerOnly: false })).rejects.toThrow(PermissionDeniedError);
    clientAlgoVm.dispose();

    // 3) Array/Matrix OOM allocation trap + String doubling HeapLimitError + Infinite loop GasLimitError
    const oomArr = compileOrrnnSource(`//@orrnn=1\nindicator("OOM Arr")\nlet a = array.new_float(5000000, 1.0)\nplot(array.size(a))\n`);
    if (oomArr.ok && oomArr.rx5Bytes) {
      const vmArr = new OrrnnIndicatorVm();
      await vmArr.loadRx5(oomArr.rx5Bytes);
      const rArr = vmArr.stepBar(bar0);
      expect(rArr.ok).toBe(false);
      vmArr.dispose();
    }

    const strBomb = compileOrrnnSource(`//@orrnn=1
indicator("Str Bomb")
let s = "AAAAAAAAAA"
let i = 0
while i < 20 {
  s = s + s
  i += 1
}
plot(str.length(s))
`);
    expect(strBomb.ok && strBomb.rx5Bytes).toBeTruthy();
    const vmStr = new OrrnnIndicatorVm();
    await vmStr.loadRx5(strBomb.rx5Bytes!);
    const rStr = vmStr.stepBar(bar0);
    expect(rStr.ok).toBe(false);
    vmStr.dispose();

    const gasBomb = compileOrrnnSource(`//@orrnn=1
indicator("Gas Bomb")
let i = 0
while true {
  i += 1
}
plot(i)
`);
    expect(gasBomb.ok && gasBomb.rx5Bytes).toBeTruthy();
    const vmGas = new OrrnnIndicatorVm();
    await vmGas.loadRx5(gasBomb.rx5Bytes!);
    const rGas = vmGas.stepBar(bar0);
    expect(rGas.ok).toBe(false);
    expect(rGas.error?.code).toBe('ORR3001');
    vmGas.dispose();

    // 4) Unconfirmed forming-bar runtime error rolls back TA & plot state cleanly (#40)
    const rollbackComp = compileOrrnnSource(`//@orrnn=1
indicator("Rollback Error Guard")
let avg = ta.sma(close, 2)
if !is_bar_closed and close > 500.0 {
  let x = 0
  while true {
    x += 1
  }
}
plot(avg, title = "SMA2")
`);
    expect(rollbackComp.ok && rollbackComp.rx5Bytes).toBeTruthy();
    const vmRb = new OrrnnIndicatorVm();
    await vmRb.loadRx5(rollbackComp.rx5Bytes!);
    expect(vmRb.stepBar({ ...bar0, close: 10, barIndex: 0, isBarClosed: true }).ok).toBe(true);
    expect(vmRb.stepBar({ ...bar0, time: 1_704_067_260, close: 20, barIndex: 1, isBarClosed: true }).ok).toBe(true);
    const badForming = vmRb.stepBar({ ...bar0, time: 1_704_067_320, close: 999, barIndex: 2, isBarClosed: false });
    expect(badForming.ok).toBe(false);
    expect(badForming.error?.code).toBe('ORR3001');
    expect(vmRb.stepBar({ ...bar0, time: 1_704_067_320, close: 30, barIndex: 2, isBarClosed: true }).ok).toBe(true);
    const rbPts = vmRb.getOutputs().plots[0]?.points ?? [];
    expect(rbPts.map((pt) => pt.value)).toEqual([15, 25]); // (10+20)/2 and (20+30)/2, NOT corrupted by 999!
    vmRb.dispose();
  });

  it('passes signed trading_api_v2_conformance.json and compiles/runs YoForex Private EA v3.16 dual-symbol .set presets when workspace fixtures exist', async () => {
    const confPath = resolve(process.cwd(), '..', 'OrrnnScript', 'packages', 'runtime', 'src', '__fixtures__', 'trading_api_v2_conformance.json');
    if (existsSync(confPath)) {
      const fixture = JSON.parse(readFileSync(confPath, 'utf8')) as {
        public_key_base64: string;
        cases: Array<{
          name: string;
          mode: 'indicator' | 'strategy' | 'algo';
          source: string;
          inputs?: Record<string, number | boolean | string>;
          rx5_base64: string;
          symbol_info: Record<string, unknown>;
          timeframe: string;
          account: Record<string, unknown>;
          bars: Array<Record<string, unknown>>;
          steps?: Array<{ after_bar: number; kind: string; now_sec?: number; event?: Record<string, unknown>; result?: Record<string, unknown>; account?: Record<string, unknown> }>;
          expected: {
            plots: Array<{ title: string; points: Array<{ time: number; value: number }> }>;
            alerts: Array<{ title: string; message: string; time: number }>;
            order_intents: Array<Record<string, unknown>>;
          };
        }>;
      };
      const pubKey = new Uint8Array(Buffer.from(fixture.public_key_base64, 'base64'));
      expect(fixture.cases.length).toBeGreaterThanOrEqual(5);

      for (const c of fixture.cases) {
        const rx5Bytes = new Uint8Array(Buffer.from(c.rx5_base64, 'base64'));
        const vm = new OrrnnAlgoVm();
        try {
          vm.setSymbolInfo(c.symbol_info as unknown as import('./orrnnTypes').SymbolInfoInput);
          vm.setTimeframe(c.timeframe);
          if (c.inputs) vm.setInputOverrides(c.inputs);
          vm.setAccountState(c.account as unknown as import('./orrnnTypes').AccountStateInput);
          const handle = await vm.loadRx5(rx5Bytes, pubKey, { allowServerOnly: false });
          expect(handle.manifest.id).toBeTruthy();

          const execStep = (s: NonNullable<typeof c.steps>[number]) => {
            if (s.kind === 'timer') expect(vm.stepTimer(Number(s.now_sec ?? 0)).ok).toBe(true);
            else if (s.kind === 'trade') expect(vm.stepTrade(s.event as unknown as import('./orrnnTypes').TradeEventInput).ok).toBe(true);
            else if (s.kind === 'exec_result') vm.recordExecutionResult(s.result as unknown as import('./orrnnTypes').OrderExecutionResult);
            else if (s.kind === 'account_update') vm.setAccountState(s.account as unknown as import('./orrnnTypes').AccountStateInput);
            else if (s.kind === 'deinit') expect(vm.stepDeinit().ok).toBe(true);
          };

          for (const s of c.steps ?? []) {
            if (s.after_bar === -1) execStep(s);
          }
          for (let bi = 0; bi < c.bars.length; bi++) {
            const b = c.bars[bi];
            const bar: BarInput = {
              time: Number(b.time),
              open: Number(b.open),
              high: Number(b.high),
              low: Number(b.low),
              close: Number(b.close),
              volume: Number(b.volume ?? 0),
              ...(typeof b.bid === 'number' ? { bid: b.bid } : {}),
              ...(typeof b.ask === 'number' ? { ask: b.ask } : {}),
              barIndex: Number(b.bar_index ?? bi),
              isBarClosed: Boolean(b.is_bar_closed ?? true),
            };
            expect(vm.stepBar(bar).ok, `${c.name} bar ${bi}`).toBe(true);
            for (const s of c.steps ?? []) {
              if (s.after_bar === bi) execStep(s);
            }
          }

          const out = vm.getOutputs();
          expect(out.plots.length, `${c.name} plots len`).toBe(c.expected.plots.length);
          for (let pi = 0; pi < c.expected.plots.length; pi++) {
            expect(out.plots[pi].title).toBe(c.expected.plots[pi].title);
            expect(out.plots[pi].points.length).toBe(c.expected.plots[pi].points.length);
            for (let ptIdx = 0; ptIdx < c.expected.plots[pi].points.length; ptIdx++) {
              const got = out.plots[pi].points[ptIdx].value;
              const exp = c.expected.plots[pi].points[ptIdx].value;
              if (Number.isNaN(exp)) expect(Number.isNaN(got)).toBe(true);
              else expect(got, `${c.name} plot ${pi} pt ${ptIdx}`).toBeCloseTo(exp, 10);
            }
          }
          expect(out.alerts.map((a) => ({ title: a.title, message: a.message, time: a.time }))).toEqual(c.expected.alerts);
          expect(out.orderIntents.length, `${c.name} intents len`).toBe(c.expected.order_intents.length);
          for (let ii = 0; ii < c.expected.order_intents.length; ii++) {
            const expOi = c.expected.order_intents[ii];
            const gotOi = out.orderIntents[ii];
            expect(gotOi.action).toBe(expOi.action);
            if (expOi.intent_id !== undefined) expect(gotOi.intentId).toBe(expOi.intent_id);
            if (expOi.ticket_id !== undefined) expect(gotOi.ticketId).toBe(expOi.ticket_id);
            if (expOi.counter_ticket_id !== undefined) expect(gotOi.counterTicketId).toBe(expOi.counter_ticket_id);
            if (expOi.comment !== undefined) expect(gotOi.comment).toBe(expOi.comment);
            if (expOi.volume !== undefined) expect(gotOi.volume).toBeCloseTo(Number(expOi.volume), 10);
          }
        } finally {
          vm.dispose();
        }
      }
    }

    const yfDir = resolve(process.cwd(), '..', 'OrrnnScript', 'examples', 'yoforex');
    const yfSrcPath = resolve(yfDir, 'YoForex_Private_EA_v3_16.orrnn');
    if (existsSync(yfSrcPath)) {
      const yfSrc = readFileSync(yfSrcPath, 'utf8');
      const yfComp = compileOrrnnSource(yfSrc, { scriptId: 'yoforex_private_ea_v3_16' });
      expect(yfComp.ok && yfComp.rx5Bytes).toBeTruthy();
      expect(yfComp.diagnostics).toEqual([]);
      expect(yfComp.manifest?.inputs.length).toBe(30);

      const xauParsed = parseSetFileForManifestInputs(yfComp.manifest!.inputs, readFileSync(resolve(yfDir, 'xauusd_demo.set'), 'utf8')).values;
      const eurParsed = parseSetFileForManifestInputs(yfComp.manifest!.inputs, readFileSync(resolve(yfDir, 'eurusd_demo.set'), 'utf8')).values;
      expect(xauParsed.magicNumber).toBe(31601);
      expect(xauParsed.baseLots).toBe(0.05);
      expect(eurParsed.magicNumber).toBe(31602);
      expect(eurParsed.baseLots).toBe(0.1);

      // Run BOTH presets on identical Browser-compiled binary without recompiling
      const runPreset = async (sym: string, point: number, digits: number, contractSize: number, price: number, preset: Record<string, number | boolean | string>) => {
        const vmYf = new OrrnnAlgoVm();
        vmYf.setSymbolInfo({ symbol: sym, tickSize: point, point, contractSize, digits, minLot: 0.01, maxLot: 50, lotStep: 0.01, spread: point * 10 });
        vmYf.setInputOverrides(preset);
        vmYf.setAccountState({ balance: 10_000, equity: 10_000, freeMargin: 9_800, margin: 200, leverage: 100, accountMode: 'hedging', isDemo: true, snapshotTimeMs: 1_704_110_400_000 });
        await vmYf.loadRx5(yfComp.rx5Bytes!, undefined, { allowServerOnly: false });
        expect(vmYf.stepBar({ time: 1_704_110_400, open: price, high: price + point * 5, low: price - point * 5, close: price, volume: 100, barIndex: 0, isBarClosed: true }).ok).toBe(true);
        const intents = vmYf.drainOrderIntents();
        vmYf.dispose();
        return intents;
      };

      const xauIntents = await runPreset('XAUUSD', 0.01, 2, 100, 2040, xauParsed);
      const eurIntents = await runPreset('EURUSD', 0.00001, 5, 100_000, 1.095, eurParsed);
      expect(xauIntents.map((i) => ({ action: i.action, volume: i.volume, magic: i.magic, comment: i.comment }))).toEqual([
        { action: 'buy', volume: 0.05, magic: 31601, comment: 'YF_BuySeed' },
        { action: 'sell', volume: 0.05, magic: 31601, comment: 'YF_SellSeed' },
      ]);
      expect(eurIntents.map((i) => ({ action: i.action, volume: i.volume, magic: i.magic, comment: i.comment }))).toEqual([
        { action: 'buy', volume: 0.1, magic: 31602, comment: 'YF_BuySeed' },
        { action: 'sell', volume: 0.1, magic: 31602, comment: 'YF_SellSeed' },
      ]);
    }
  });
});
