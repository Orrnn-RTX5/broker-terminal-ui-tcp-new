import React from 'react';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../store/useAppStore';
import { useTesterSessionStore } from '../../store/useTesterSessionStore';
import {
  applySetToInputs,
  checkDesktopCacheHas,
  escapeCsvCell,
  exportReportToCsv,
  exportReportToHtml,
  exportReportToJson,
  fetchDesktopCacheStats,
  isLoopbackCacheOrigin,
  parseRx5Manifest,
  parseSetFile,
  putDesktopCacheChunk,
  readDesktopCacheChunk,
  serializeSetFile,
  StrategyTesterPanel,
  TESTER_ROW_HEIGHT,
  updateDesktopCacheLimitGb,
  type TesterDealRecord,
  type TesterEquityPoint,
  type TesterOrderRecord,
  type TesterReport,
  type TesterScriptManifest,
} from './index';

function encodeCborText(str: string): number[] {
  const bytes = Array.from(new TextEncoder().encode(str));
  if (bytes.length < 24) return [0x60 | bytes.length, ...bytes];
  if (bytes.length < 256) return [0x78, bytes.length, ...bytes];
  return [0x79, (bytes.length >>> 8) & 0xff, bytes.length & 0xff, ...bytes];
}

function encodeCborUInt(n: number): number[] {
  if (n < 24) return [n];
  if (n < 256) return [0x18, n];
  return [0x19, (n >>> 8) & 0xff, n & 0xff];
}

function encodeCborSimpleMap(entries: Array<[string, number[]]>): number[] {
  const out: number[] = [0xa0 | entries.length];
  for (const [k, v] of entries) {
    out.push(...encodeCborText(k), ...v);
  }
  return out;
}

function buildTestRx5Binary(gpuCompatible = true): Uint8Array {
  const input1 = encodeCborSimpleMap([
    ['id', encodeCborText('FastPeriod')],
    ['type', encodeCborText('int')],
    ['defval', encodeCborUInt(12)],
    ['min', encodeCborUInt(2)],
    ['max', encodeCborUInt(100)],
    ['step', encodeCborUInt(1)],
    ['optimizable', [0xf5]],
  ]);
  const input2 = encodeCborSimpleMap([
    ['id', encodeCborText('Mode')],
    ['type', encodeCborText('enum')],
    ['defval', encodeCborText('EMA')],
    ['options', [0x82, ...encodeCborText('SMA'), ...encodeCborText('EMA')]],
    ['optimizable', [0xf4]],
  ]);
  const manifestBytes = new Uint8Array(
    encodeCborSimpleMap([
      ['id', encodeCborText('orrnn.ema.cross')],
      ['title', encodeCborText('Orrnn EMA Cross')],
      ['version', encodeCborText('1.2.0')],
      ['engine_kind', encodeCborText('orrnn-vm-v1')],
      ['mode', encodeCborText('strategy')],
      ['overlay', [0xf5]],
      ['inputs', [0x82, ...input1, ...input2]],
      ['required_symbols', [0x81, ...encodeCborText('EURUSD')]],
      ['required_tfs', [0x81, ...encodeCborText('M15')]],
    ]),
  );

  const headerSize = 64;
  const dirSize = 16;
  const manifestOffset = 80; // 8-byte aligned
  const totalBytes = manifestOffset + manifestBytes.byteLength;
  const buf = new Uint8Array(totalBytes);
  const view = new DataView(buf.buffer);

  buf[0] = 0x52; // 'R'
  buf[1] = 0x58; // 'X'
  buf[2] = 0x35; // '5'
  buf[3] = 0x00; // '\0'
  view.setUint16(4, 1, true);
  view.setUint16(6, 1, true);
  view.setUint32(8, gpuCompatible ? 1 << 1 : 0, true);
  view.setUint32(12, headerSize, true);
  view.setUint32(16, 1, true);
  view.setUint32(20, totalBytes, true);

  // Section 0x01 directory entry
  view.setUint16(64, 0x01, true);
  view.setUint16(66, 0, true);
  view.setUint32(68, manifestOffset, true);
  view.setUint32(72, manifestBytes.byteLength, true);
  view.setUint32(76, 0, true);

  buf.set(manifestBytes, manifestOffset);
  return buf;
}

const SAMPLE_MANIFEST: TesterScriptManifest = {
  id: 'strat-ema',
  title: 'EMA Trend Rider',
  version: '1.0.0',
  mode: 'strategy',
  gpuCompatible: true,
  inputs: [
    {
      id: 'FastPeriod',
      title: 'Fast EMA Period',
      type: 'int',
      defval: 14,
      min: 2,
      max: 100,
      step: 1,
      optimizable: true,
    },
    {
      id: 'RiskPercent',
      title: 'Risk %',
      type: 'float',
      defval: 1.5,
      min: 0.1,
      max: 10,
      step: 0.1,
      optimizable: true,
    },
    {
      id: 'UseTrailing',
      title: 'Enable Trailing Stop',
      type: 'bool',
      defval: true,
      optimizable: false,
    },
    {
      id: 'MaMethod',
      title: 'MA Method',
      type: 'enum',
      defval: 'EMA',
      options: ['SMA', 'EMA', 'LWMA'],
      optimizable: false,
    },
  ],
};

function makeSampleReport(overrides: Partial<TesterReport> = {}): TesterReport {
  return {
    scriptTitle: 'EMA Trend Rider',
    symbol: 'EURUSD',
    timeframe: 'M15',
    modelingMode: 'ohlc_1m',
    dateFrom: '2026-01-01',
    dateTo: '2026-02-01',
    depositCurrency: 'USD',
    initialDeposit: 10_000,
    leverage: 100,
    marginMode: 'hedging',
    ohlcPolicy: 'worst_case_sl_wins',
    historyQualityPct: 99.4,
    barsCount: 2200,
    ticksCount: 8800,
    symbolsCount: 1,
    totalNetProfit: 1450.5,
    grossProfit: 2300.5,
    grossLoss: -850,
    balanceDrawdownAbs: 120,
    balanceDrawdownMax: 340,
    balanceDrawdownMaxPct: 3.1,
    balanceDrawdownRelPct: 3.1,
    balanceDrawdownRelAbs: 340,
    equityDrawdownAbs: 150,
    equityDrawdownMax: 420,
    equityDrawdownMaxPct: 3.8,
    equityDrawdownRelPct: 3.8,
    equityDrawdownRelAbs: 420,
    profitFactor: 2.71,
    expectedPayoff: 72.52,
    recoveryFactor: 3.45,
    sharpeRatio: 1.84,
    ahpr: 1.0068,
    ghpr: 1.0064,
    lrCorrelation: 0.94,
    lrStandardError: 45.2,
    zScore: -1.12,
    zScoreConfidencePct: 73.7,
    marginLevelMinPct: 1240.5,
    totalTrades: 20,
    totalDeals: 40,
    totalOrders: 20,
    shortTradesTotal: 9,
    shortTradesWon: 6,
    longTradesTotal: 11,
    longTradesWon: 8,
    profitTradesCount: 14,
    lossTradesCount: 6,
    largestProfitTrade: 410,
    largestLossTrade: -195,
    averageProfitTrade: 164.32,
    averageLossTrade: -141.67,
    maxConsecutiveWinsCount: 5,
    maxConsecutiveWinsAmount: 780,
    maxConsecutiveLossesCount: 2,
    maxConsecutiveLossesAmount: -290,
    avgConsecutiveWins: 2.8,
    avgConsecutiveLosses: 1.4,
    minHoldingTimeSec: 180,
    maxHoldingTimeSec: 14400,
    avgHoldingTimeSec: 3600,
    totalCommission: -28,
    totalSwap: -11.5,
    totalFee: 0,
    stopsLevelPoints: 10,
    freezeLevelPoints: 15,
    freezeLevelLiveParityWarning: true,
    freezeLevelWarningText: 'freeze_level (15 pts) simulated; verify live broker enforcement.',
    elapsedMs: 42,
    ...overrides,
  };
}

const SAMPLE_CURVE: TesterEquityPoint[] = [
  { timeMs: 1767225600000, barIndex: 0, balance: 10_000, equity: 10_000, drawdownAbs: 0, drawdownPct: 0 },
  { timeMs: 1767312000000, barIndex: 10, balance: 10_600, equity: 10_420, drawdownAbs: 180, drawdownPct: 1.7 },
  { timeMs: 1767398400000, barIndex: 20, balance: 11_450.5, equity: 11_450.5, drawdownAbs: 0, drawdownPct: 0 },
];

const SAMPLE_DEALS: TesterDealRecord[] = [
  {
    id: 'd1',
    ticket: 1001,
    orderTicket: 2001,
    positionId: 3001,
    timeMs: 1767225600000,
    symbol: 'EURUSD',
    type: 'buy',
    direction: 'in',
    volume: 0.1,
    price: 1.0845,
    sl: 1.081,
    tp: 1.091,
    commission: -0.7,
    swap: 0,
    fee: 0,
    profit: 0,
    balance: 9999.3,
    comment: 'entry',
  },
  {
    id: 'd2',
    ticket: 1002,
    orderTicket: 2002,
    positionId: 3001,
    timeMs: 1767398400000,
    symbol: 'EURUSD',
    type: 'sell',
    direction: 'out',
    volume: 0.1,
    price: 1.091,
    sl: 1.081,
    tp: 1.091,
    commission: -0.7,
    swap: -0.5,
    fee: 0,
    profit: 65,
    balance: 10063.1,
    comment: '[tp 1.09100]',
  },
];

const SAMPLE_ORDERS: TesterOrderRecord[] = [
  {
    id: 'o1',
    ticket: 2001,
    timeMs: 1767225600000,
    symbol: 'EURUSD',
    type: 'buy',
    state: 'filled',
    volume: 0.1,
    filledVolume: 0.1,
    price: 1.0845,
    sl: 1.081,
    tp: 1.091,
    fillTimeMs: 1767225600000,
    comment: 'entry',
  },
];

describe('STEP-15 Strategy Tester Core UI & Isolated Store', () => {
  beforeEach(() => {
    useTesterSessionStore.getState().resetSession();
    useTesterSessionStore.setState({
      activeTab: 'settings',
      manifest: null,
      inputs: {},
      desktopCacheStats: null,
    });
  });

  it('strictly isolates useTesterSessionStore from live useAppStore positions, orders, and account', () => {
    const livePosition = {
      id: 999001,
      symbol: 'XAUUSD',
      side: 'BUY' as const,
      volume: 1.5,
      openPrice: 2650,
      currentPrice: 2660,
      openTime: '2026-01-01T00:00:00Z',
      sl: 2630,
      tp: 2700,
      swap: -2,
      commission: -5,
      unrealizedPnL: 1500,
    };
    const liveAccount = {
      balance: 50_000,
      equity: 51_500,
      margin: 1200,
      freeMargin: 50_300,
      marginLevel: 4291.67,
      currency: 'USD',
    };
    const liveOrder = {
      id: 777001,
      symbol: 'EURUSD',
      side: 'BUY' as const,
      type: 'LIMIT' as const,
      volume: 0.5,
      openPrice: 1.08,
      currentPrice: 1.085,
      sl: 0,
      tp: 0,
      profit: 0,
      commission: 0,
      swap: 0,
      openTime: '2026-01-01T00:00:00Z',
      status: 'PENDING' as const,
    };

    useAppStore.setState({
      account: liveAccount,
      positions: [livePosition],
      orders: [liveOrder],
    });
    const beforeSnapshot = {
      account: structuredClone(useAppStore.getState().account),
      positions: structuredClone(useAppStore.getState().positions),
      orders: structuredClone(useAppStore.getState().orders),
    };

    const store = useTesterSessionStore.getState();
    store.loadManifest(SAMPLE_MANIFEST);
    store.updateConfig({
      initialDeposit: 25_000,
      marginMode: 'netting',
      visualMode: true,
    });
    store.setStatus('running');
    expect(useTesterSessionStore.getState().visualModeActive).toBe(true);

    store.setResults({
      report: makeSampleReport(),
      equityCurve: SAMPLE_CURVE,
      deals: SAMPLE_DEALS,
      orders: SAMPLE_ORDERS,
    });
    store.appendJournal({
      timeMs: Date.now(),
      level: 'trade',
      source: 'Sim',
      message: 'Closed position #3001',
    });
    store.resetSession();

    expect(useAppStore.getState().account).toEqual(beforeSnapshot.account);
    expect(useAppStore.getState().positions).toEqual(beforeSnapshot.positions);
    expect(useAppStore.getState().orders).toEqual(beforeSnapshot.orders);

    const storeSrc = readFileSync(
      resolve(process.cwd(), 'src/store/useTesterSessionStore.ts'),
      'utf8',
    );
    expect(storeSrc).not.toContain('useAppStore');
  });

  it('round-trips MT5 .set parameters and parses .rx5 Section 0x01 CBOR manifests', () => {
    const store = useTesterSessionStore.getState();
    const rx5 = buildTestRx5Binary(true);
    const parsedManifest = parseRx5Manifest(rx5);
    expect(parsedManifest.id).toBe('orrnn.ema.cross');
    expect(parsedManifest.gpuCompatible).toBe(true);
    expect(parsedManifest.inputs).toHaveLength(2);

    store.importRx5ManifestBytes(rx5);
    expect(useTesterSessionStore.getState().inputs.FastPeriod.value).toBe(12);
    expect(useTesterSessionStore.getState().inputs.Mode.value).toBe('EMA');

    const rawSet = [
      '\uFEFF; MT5 parameter export',
      '# comment',
      'FastPeriod=21||5||2||55||Y',
      'Mode=SMA',
      'UnknownParam=99',
    ].join('\n');
    const parsedSet = parseSetFile(rawSet);
    expect(parsedSet.entries).toHaveLength(3);
    const applied = applySetToInputs(useTesterSessionStore.getState().inputs, parsedSet);
    expect(applied.appliedCount).toBe(2);
    expect(applied.unknownKeys).toEqual(['UnknownParam']);
    expect(applied.nextInputs.FastPeriod.value).toBe(21);
    expect(applied.nextInputs.FastPeriod.start).toBe(5);
    expect(applied.nextInputs.FastPeriod.step).toBe(2);
    expect(applied.nextInputs.FastPeriod.stop).toBe(55);
    expect(applied.nextInputs.FastPeriod.optimize).toBe(true);
    expect(applied.nextInputs.Mode.value).toBe('SMA');

    const serialized = serializeSetFile(applied.nextInputs, {
      scriptTitle: 'Orrnn EMA Cross',
      symbol: 'EURUSD',
      timeframe: 'M15',
    });
    expect(serialized).toContain('FastPeriod=21||5||2||55||Y');
    expect(serialized).toContain('Mode=SMA');

    expect(() => parseRx5Manifest(new Uint8Array([1, 2, 3, 4]))).toThrow(/truncated/);
  });

  it('escapes formula injection triggers in CSV and XSS payloads in HTML exports', () => {
    const triggers = ['=SUM(A1:A2)', "+cmd|'/C calc'!A0", '-2+3', '@SUM(1,1)', '\t=1', '\r+1', ' =1'];
    for (const raw of triggers) {
      const escaped = escapeCsvCell(raw);
      expect(escaped.startsWith("'") || escaped.startsWith('"\'')).toBe(true);
    }
    expect(escapeCsvCell(-42.5)).toBe('-42.5');

    const hostileReport = makeSampleReport({
      scriptTitle: '=cmd|calc<script>alert(1)</script>',
      symbol: '+EURUSD',
      freezeLevelWarningText: '<img src=x onerror=alert(1)>',
    });
    const hostileDeals: TesterDealRecord[] = [
      {
        ...SAMPLE_DEALS[0],
        symbol: '-BADSYM',
        comment: '=HYPERLINK("http://evil","click")',
      },
    ];

    const csv = exportReportToCsv(hostileReport, hostileDeals);
    expect(csv).toContain('"\'=cmd|calc<script>alert(1)</script>"');
    expect(csv).toContain('"\'+EURUSD"');
    expect(csv).toContain('"\'-BADSYM"');
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"",""click"")"');

    const html = exportReportToHtml(hostileReport, SAMPLE_CURVE, hostileDeals);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Live Parity Notice:');
    expect(html).toContain('<svg ');

    const json = exportReportToJson({
      config: useTesterSessionStore.getState().config,
      inputs: useTesterSessionStore.getState().inputs,
      report: hostileReport,
      equityCurve: SAMPLE_CURVE,
      deals: hostileDeals,
      orders: SAMPLE_ORDERS,
    });
    const parsedJson = JSON.parse(json) as { report: TesterReport; deals: TesterDealRecord[] };
    expect(parsedJson.report.profitFactor).toBe(2.71);
    expect(parsedJson.deals).toHaveLength(1);
  });

  it('bridges strictly to loopback 127.0.0.1 clientcore tester-cache routes', async () => {
    expect(isLoopbackCacheOrigin('http://127.0.0.1:18080')).toBe(true);
    expect(isLoopbackCacheOrigin('http://localhost:8080')).toBe(true);
    expect(isLoopbackCacheOrigin('https://remote.example.com')).toBe(false);
    expect(isLoopbackCacheOrigin('http://192.168.1.10:18080')).toBe(false);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/stats')) {
        return new Response(
          JSON.stringify({
            dir: 'C:\\Users\\test\\AppData\\Local\\RTX5\\TesterCache',
            max_bytes: 20 * 1024 * 1024 * 1024,
            used_bytes: 1024,
            entry_count: 1,
            hits: 5,
            misses: 1,
            evictions: 0,
            corruption_rejects: 0,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/config')) {
        expect(init?.method).toBe('POST');
        expect(init?.body).toBe(JSON.stringify({ limit_gb: 50 }));
        return new Response(
          JSON.stringify({
            ok: true,
            stats: {
              dir: 'C:\\TesterCache',
              max_bytes: 50 * 1024 * 1024 * 1024,
              used_bytes: 1024,
              entry_count: 1,
              hits: 5,
              misses: 1,
              evictions: 0,
              corruption_rejects: 0,
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/has')) {
        return new Response(
          JSON.stringify({ ok: true, present: ['EURUSD/2026/01.rtx4c'], missing: [] }),
          { status: 200 },
        );
      }
      if (url.includes('/chunks/')) {
        if (init?.method === 'PUT') {
          return new Response(JSON.stringify({ ok: true, used_bytes: 4, max_bytes: 1024 }), { status: 200 });
        }
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);
    try {
      const stats = await fetchDesktopCacheStats('http://127.0.0.1:18080');
      expect(stats.entry_count).toBe(1);
      const updated = await updateDesktopCacheLimitGb('http://127.0.0.1:18080', 99);
      expect(updated.ok).toBe(true);
      const has = await checkDesktopCacheHas('http://127.0.0.1:18080', [
        { key: 'EURUSD/2026/01.rtx4c' },
      ]);
      expect(has.present).toEqual(['EURUSD/2026/01.rtx4c']);
      const chunk = await readDesktopCacheChunk('http://127.0.0.1:18080', 'EURUSD/2026/01.rtx4c', {
        offset: 0,
        length: 4,
      });
      expect(Array.from(chunk)).toEqual([1, 2, 3, 4]);
      const putRes = await putDesktopCacheChunk(
        'http://127.0.0.1:18080',
        'EURUSD/2026/01.rtx4c',
        new Uint8Array([1, 2, 3, 4]),
        'a'.repeat(64),
      );
      expect(putRes.ok).toBe(true);
      await expect(fetchDesktopCacheStats('https://attacker.invalid')).rejects.toThrow(/non-loopback/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders StrategyTesterPanel sub-tabs, 30+ overview metrics, freeze_level badge, SVG graph, and 30px tables', () => {
    const store = useTesterSessionStore.getState();
    store.loadManifest(SAMPLE_MANIFEST);
    store.setResults({
      report: makeSampleReport(),
      equityCurve: SAMPLE_CURVE,
      deals: SAMPLE_DEALS,
      orders: SAMPLE_ORDERS,
    });
    store.appendJournal({
      timeMs: 1767225600000,
      level: 'info',
      source: 'Tester',
      message: 'Simulation completed cleanly',
    });

    render(
      React.createElement(StrategyTesterPanel, {
        optimizationSlot: React.createElement('div', { 'data-testid': 'opt-slot' }, 'Optimization Ready'),
      }),
    );

    // Settings tab active by default
    expect(screen.getByLabelText('Tick Modeling Mode')).toBeInTheDocument();

    // Inputs tab
    fireEvent.click(screen.getByRole('tab', { name: /Inputs/i }));
    expect(screen.getByLabelText('Fast EMA Period')).toBeInTheDocument();

    // Overview tab (30+ metrics + freeze_level parity badge)
    fireEvent.click(screen.getByRole('tab', { name: /Overview/i }));
    expect(screen.getByTestId('tester-freeze-parity-badge')).toHaveTextContent(/freeze_level/i);
    expect(screen.getByText('Profit Factor')).toBeInTheDocument();
    expect(screen.getByText('Sharpe Ratio')).toBeInTheDocument();
    expect(screen.getByText('Recovery Factor')).toBeInTheDocument();
    expect(screen.getByText('Z-Score (Confidence)')).toBeInTheDocument();

    // Graph tab (SVG Balance/Equity/DD with CSS vars)
    fireEvent.click(screen.getByRole('tab', { name: /Graph/i }));
    expect(screen.getByTestId('equity-curve-balance-line')).toHaveAttribute('stroke', 'var(--color-profit)');
    expect(screen.getByTestId('equity-curve-equity-line')).toHaveAttribute('stroke', 'var(--color-info)');
    expect(screen.getByTestId('equity-curve-drawdown-line')).toHaveAttribute('stroke', 'var(--color-loss)');

    // Deals & Orders tab (30px row density)
    fireEvent.click(screen.getByRole('tab', { name: /Deals & Orders/i }));
    expect(TESTER_ROW_HEIGHT).toBe(30);
    expect(screen.getByText('[tp 1.09100]')).toBeInTheDocument();
    const dealRow = screen.getByText('[tp 1.09100]').closest('tr');
    expect(dealRow?.className).toContain('h-[30px]');

    // Journal tab
    fireEvent.click(screen.getByRole('tab', { name: /Journal/i }));
    expect(screen.getByText('Simulation completed cleanly')).toBeInTheDocument();

    // Optimization slot tab
    fireEvent.click(screen.getByRole('tab', { name: /Optimization/i }));
    expect(screen.getByTestId('opt-slot')).toBeInTheDocument();
  });

  it('contains zero hardcoded hex colors, rgb(), rgba(), or @font-face declarations across STEP-15 source files', () => {
    const strategyDir = resolve(process.cwd(), 'src/features/strategy-tester');
    const files: string[] = [resolve(process.cwd(), 'src/store/useTesterSessionStore.ts')];

    const collect = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'optimization') continue; // Owned by STEP-18 worker
          collect(full);
        } else if (
          (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
          entry.name !== 'strategyTester.test.ts'
        ) {
          files.push(full);
        }
      }
    };
    collect(strategyDir);

    const hexPattern = new RegExp('#[0-9a-fA-F]{3,8}\\b');
    const rgbPattern = new RegExp('rgba?\\s*\\(', 'i');
    const fontFacePattern = new RegExp('@font-face', 'i');

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `Hardcoded hex color found in ${file}`).not.toMatch(hexPattern);
      expect(content, `Hardcoded rgb()/rgba() found in ${file}`).not.toMatch(rgbPattern);
      expect(content, `@font-face found in ${file}`).not.toMatch(fontFacePattern);
    }
  });
});
