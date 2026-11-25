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
  RX5_MAGIC,
  RX5_MAX_PACKAGE_BYTES,
  decodeAndVerifyRx5,
  encodeRx5Package,
  sha256Bytes,
} from './orrnnRx5Codec';
import {
  PermissionDeniedError,
  SignatureVerificationError,
  type BarInput,
  type Rx5Manifest,
  type WorkspaceSyncDelta,
} from './orrnnTypes';
import { OrrnnIndicatorVm } from './orrnnVmCore';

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
      'src/features/orrnn-editor/orrnnCompilerCore.ts',
      'src/features/orrnn-editor/orrnnVmCore.ts',
      'src/features/orrnn-editor/orrnnCompilerService.ts',
      'src/features/orrnn-editor/orrnnIndicatorHost.ts',
      'src/features/orrnn-editor/OrrnnEditorPanel.tsx',
      'src/features/orrnn-editor/IndicatorInputsDialog.tsx',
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
});
