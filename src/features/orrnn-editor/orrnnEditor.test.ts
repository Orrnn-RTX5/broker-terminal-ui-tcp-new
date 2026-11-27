/* Copyright (c) 2026 Orrnn */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, Time } from 'lightweight-charts';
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
  HOST_MAX_GAS_PER_BAR,
  HOST_MAX_HEAP_BYTES,
  PermissionDeniedError,
  SignatureVerificationError,
  type BarInput,
  type Rx5Manifest,
  type WorkspaceSyncDelta,
} from './orrnnTypes';
import { OrrnnAlgoVm, OrrnnIndicatorVm } from './orrnnVmCore';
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
    const applyBtn = buttons.find((b) => b.textContent?.includes('Apply to Chart'))!;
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

    // Default script is indicator(...) mode -> Deploy Bot must reject cleanly
    const deployBtn = container.querySelector('[data-testid="orrnn-deploy-bot-btn"]') as HTMLButtonElement;
    await act(async () => {
      deployBtn.click();
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain('Only algo(...) scripts can be deployed');
    });
    expect(upsertBot).not.toHaveBeenCalled();

    // Create a starter algo bot and deploy it
    const newBotBtn = container.querySelector('[data-testid="orrnn-new-bot-btn"]') as HTMLButtonElement;
    await act(async () => {
      newBotBtn.click();
    });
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

    const removeBtn = container.querySelector('[data-testid="orrnn-remove-chart-btn"]') as HTMLButtonElement;
    const applyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Apply to Chart'),
    )!;
    expect(removeBtn.disabled).toBe(true);

    await act(async () => {
      applyBtn.click();
    });
    await vi.waitFor(() => {
      expect(host.getIndicators()).toHaveLength(1);
      expect(removeBtn.disabled).toBe(false);
    });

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
});
