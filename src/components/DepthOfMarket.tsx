import { useUiTranslation } from '../hooks/useUiTranslation';
import React, { useMemo, useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useCurrentTick } from '../store/useMarketDataStore';
import { useAppStore } from '../store/useAppStore';
import { useChartSettingsStore } from '../store/useChartSettingsStore';
import { useBrokerAccountSessionScope } from '../hooks/useBrokerAccountSessionScope';
import { onCommittedBrokerAccountSessionScopeChange } from '../services/brokerSession';
import { useLiveOrderBook } from '../hooks/useLiveMarketData';
import { formatPrice } from '../utils/symbolUtils';
import { getFallbackSymbolDescription } from '../utils/symbolDescription';
import { inferObservedPriceDigits } from '../utils/chartPriceScale';
import { readRegisteredSymbolPriceSpec, readRegisteredSymbolVolumeSpec } from '../services/dailyChangePriceModeRegistry';
import {
  formatTradeVolume,
  isTradeVolumeValid,
  normalizeTradeVolume,
  parseTradeVolumeDraft,
  resolveLotInputChars,
  resolveTradeVolumeConstraints,
} from '../utils/tradeVolume';
import { isOneClickTradingAccepted } from '../store/useOneClickDisclaimerStore';
import { resolveMarketWatchPriceDigits } from './market-watch/marketWatchPanelModel';
import {
  buildDepthDialogDraft,
  buildDepthOrderRequest,
  buildDepthOwnLevelMap,
  depthExecutionForLevel,
  readDepthTypography,
  splitLadderPrice,
  toDepthLevelPriceKey,
  type DepthDialogDraft,
  type DepthOwnSide,
} from './depthOfMarketModel';
import type { DepthOrderRequest } from './depthOfMarketModel';
import './DepthOfMarket.css';

export type { DepthOrderExecution, DepthOrderRequest } from './depthOfMarketModel';

interface DepthOfMarketProps {
    symbol: string;
    onClose?: () => void;
    onPlaceOrder?: (request: DepthOrderRequest) => void;
    onCloseBulk?: (type: 'ALL' | 'WINNERS' | 'LOSERS', symbol?: string) => void;
    onDragHandleMouseDown?: (e: React.MouseEvent) => void;
    minVolume?: number;
    maxVolume?: number;
    volumeStep?: number;
}

/* ─── Project Theme Fonts (from theme.css) ──────────────────────────── */
const FONT = "var(--font-sans, 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif)";
const MONO = "var(--font-mono, 'Roboto Mono', 'Courier New', monospace)";

type DepthTypography = ReturnType<typeof readDepthTypography>;

function useDepthTypography() {
  const [typography, setTypography] = useState(readDepthTypography);
  useEffect(() => {
    const update = () => setTypography(current => {
      const next = readDepthTypography();
      for (const key in next) {
        if (current[key as keyof DepthTypography] !== next[key as keyof DepthTypography]) {
          return next;
        }
      }
      return current;
    });
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    return () => observer.disconnect();
  }, []);
  return typography;
}

/* ─── Chart display types ──────────────────────────────────────────── */
type ChartMode = 'bar' | 'candlestick' | 'line' | 'tick';

/* ─── Dark Charcoal Theme Colors (aligned with terminal surfaces) ────── */
const C = {
  bgPrimary:   '#141416',
  bgSecondary: '#1f1f1f',
  bgTertiary:  '#1f1f1f',
  bgElevated:  '#2a2a2c',
  bgHover:     '#303034',

  textPrimary:   '#e2e2e8',
  textSecondary: '#909098',
  textTertiary:  '#5c5c64',
  textDisabled:  '#46464e',

  borderPrimary:   '#38383c',
  borderSecondary: '#444448',
  borderHover:     '#56565c',

  profit:    '#4597ff',
  loss:      '#ff5858',
};

/* ─────────────────────────────────────────────────────────────────────── */
/*  Tick Chart Canvas (Left Panel) — supports bar/candle/line/tick modes  */
/* ─────────────────────────────────────────────────────────────────────── */
interface TickChartProps {
  symbol: string;
  sessionScopeKey: string;
  currentTick: ReturnType<typeof useCurrentTick>;
  width: number;
  height: number;
  chartMode: ChartMode;
  crosshair: boolean;
  zoomLevel: number; // 1=default, higher=zoomed in
  typography: DepthTypography;
  digits: number | null;
}

const TICK_CANVAS_DEFAULT_STYLE: React.CSSProperties = { width: '100%', height: '100%', display: 'block', cursor: 'default' };
const TICK_CANVAS_CROSSHAIR_STYLE: React.CSSProperties = { width: '100%', height: '100%', display: 'block', cursor: 'crosshair' };

interface TickData {
  bid: number;
  ask: number;
  time: number;
  volume: number;
}

// Aggregate ticks into OHLC bars for candle/bar display
interface OHLCBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  time: number;
}

function aggregateToOHLC(ticks: TickData[], barCount: number, startIndex = 0): OHLCBar[] {
  const length = ticks.length - startIndex;
  if (length < 2) return [];
  const bars: OHLCBar[] = [];
  const perBar = Math.max(1, Math.floor(length / barCount));

  for (let i = startIndex; i < ticks.length; i += perBar) {
    const end = Math.min(i + perBar, ticks.length);
    const first = ticks[i];
    const open = (first.bid + first.ask) / 2;
    let high = open;
    let low = open;
    let close = open;
    let volume = first.volume || 1;
    for (let j = i + 1; j < end; j++) {
      const t = ticks[j];
      const mid = (t.bid + t.ask) / 2;
      if (mid > high) high = mid;
      if (mid < low) low = mid;
      close = mid;
      volume += t.volume || 1;
    }
    bars.push({
      open,
      high,
      low,
      close,
      volume,
      time: first.time,
    });
  }
  return bars;
}

interface TickChartTheme {
  isLight: boolean;
  upColor: string;
  downColor: string;
  plotBg: string;
  axisBg: string;
  borderStroke: string;
  axisTextColor: string;
  gridStroke: string;
  askLineStroke: string;
  crosshairStroke: string;
  badgeBg: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  priceLineStroke: string;
  priceBadgeBg: string;
}

function readTickChartTheme(canvas: HTMLCanvasElement | null): TickChartTheme {
  const isLight = typeof document !== 'undefined'
    && document.documentElement.classList.contains('rtx-skin-untitled-light');
  const rootStyle = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null;
  const hostStyle = canvas ? getComputedStyle(canvas) : null;
  const readColor = (name: string, fallback: string) => (
    hostStyle?.getPropertyValue(name).trim()
    || rootStyle?.getPropertyValue(name).trim()
    || fallback
  );

  return {
    isLight,
    upColor: isLight ? '#2563eb' : '#4597ff',
    downColor: isLight ? '#dc2626' : '#ff5858',
    plotBg: isLight ? readColor('--rtx-light-panel', '#fafbfc') : C.bgPrimary,
    axisBg: isLight ? readColor('--rtx-light-panel-subtle', '#f1f5f9') : C.bgPrimary,
    borderStroke: isLight ? readColor('--rtx-light-border', '#cbd5e1') : readColor('--border-primary', C.borderPrimary),
    axisTextColor: isLight ? readColor('--rtx-light-text-secondary', '#475569') : readColor('--text-secondary', C.textSecondary),
    gridStroke: isLight ? 'rgba(100, 116, 139, 0.14)' : 'rgba(255, 255, 255, 0.05)',
    askLineStroke: isLight ? 'rgba(37, 99, 235, 0.72)' : 'rgba(69, 151, 255, 0.75)',
    crosshairStroke: isLight ? 'rgba(71, 85, 105, 0.55)' : 'rgba(255, 255, 255, 0.35)',
    badgeBg: isLight ? readColor('--rtx-light-accent', '#2563eb') : '#38383f',
    tooltipBg: isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(26, 26, 30, 0.95)',
    tooltipBorder: isLight ? readColor('--rtx-light-border-strong', '#94a3b8') : C.borderSecondary,
    tooltipText: isLight ? readColor('--rtx-light-text', '#0f172a') : C.textPrimary,
    priceLineStroke: isLight ? 'rgba(220, 38, 38, 0.55)' : 'rgba(255, 88, 88, 0.55)',
    priceBadgeBg: isLight ? '#dc2626' : '#d93a3e',
  };
}

const TickChart = React.memo(function TickChart({ symbol, sessionScopeKey, currentTick, width: fallbackWidth, height, chartMode, crosshair, zoomLevel, typography, digits }: TickChartProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tickHistoryRef = useRef<TickData[]>([]);
  const currentTickRef = useRef<ReturnType<typeof useCurrentTick>>(null);
  const themeRef = useRef<TickChartTheme | null>(null);
  const mouseRef = useRef<{ x: number; y: number } | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const renderFrameRef = useRef<() => void>(() => {});
  const MAX_TICKS = 500;

  const showVolumes = useChartSettingsStore((state) => {
    const props = state.symbolProperties[symbol] || state.globalProperties;
    return Boolean(props.showTickVolumes || props.showRealVolumes);
  });

  const cancelScheduledRender = useCallback(() => {
    if (rafIdRef.current !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafIdRef.current);
      }
      rafIdRef.current = null;
    }
  }, []);

  const scheduleRender = useCallback(() => {
    if (rafIdRef.current !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        renderFrameRef.current();
      });
    } else {
      renderFrameRef.current();
    }
  }, []);

  // Reset buffered tick history & crosshair state on symbol or account/session switch
  useEffect(() => {
    tickHistoryRef.current = [];
    currentTickRef.current = null;
    mouseRef.current = null;
    cancelScheduledRender();
  }, [symbol, sessionScopeKey, cancelScheduledRender]);

  // Accumulate ticks in ref without tearing down canvas subscriptions/timers
  useEffect(() => {
    currentTickRef.current = currentTick;
    if (!currentTick) return;
    const history = tickHistoryRef.current;
    history.push({
      bid: currentTick.bid,
      ask: currentTick.ask,
      time: currentTick.timestamp || Date.now(),
      volume: currentTick.volume || 1,
    });
    if (history.length > MAX_TICKS) {
      history.splice(0, history.length - MAX_TICKS);
    }
    scheduleRender();
  }, [symbol, currentTick, scheduleRender]);

  // Cache computed theme colors and refresh only when root theme/class/style changes
  useEffect(() => {
    const refreshTheme = () => {
      themeRef.current = readTickChartTheme(canvasRef.current);
      scheduleRender();
    };
    themeRef.current = readTickChartTheme(canvasRef.current);
    if (typeof MutationObserver !== 'function') return;
    const observer = new MutationObserver(refreshTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    });
    return () => observer.disconnect();
  }, [scheduleRender]);

  // Mouse tracking for crosshair
  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!crosshair) { mouseRef.current = null; return; }
    const rect = e.currentTarget.getBoundingClientRect();
    mouseRef.current = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
    scheduleRender();
  }, [crosshair, scheduleRender]);

  const handleMouseLeave = useCallback(() => {
    mouseRef.current = null;
    if (crosshair) scheduleRender();
  }, [crosshair, scheduleRender]);

  // Draw chart at 10fps (plus immediate draw on layout/settings changes and coalesced rAF on ticks)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const renderFrame = () => {
      const latestTick = currentTickRef.current;
      const rawHistory = tickHistoryRef.current;
      const allHistory = rawHistory.length >= 2
        ? rawHistory
        : rawHistory.length === 1
          ? [rawHistory[0], rawHistory[0]]
          : latestTick
            ? [
                { bid: latestTick.bid, ask: latestTick.ask, time: latestTick.timestamp || Date.now(), volume: latestTick.volume || 1 },
                { bid: latestTick.bid, ask: latestTick.ask, time: latestTick.timestamp || Date.now(), volume: latestTick.volume || 1 },
              ]
            : [];
      if (allHistory.length < 2) return;

      const width = canvas.clientWidth || fallbackWidth;
      const measuredHeight = canvas.clientHeight || height;
      const isLaptopCanvas = canvas.clientWidth > 0
        && typeof window !== 'undefined'
        && (window.innerWidth <= 1720 || window.innerHeight <= 920);
      const effectiveFontSize = isLaptopCanvas
        ? Math.min(typography.fontSize, window.innerWidth <= 1440 || window.innerHeight <= 780 ? 10.5 : 11)
        : typography.fontSize;
      const bodyFont = `${typography.bodyWeight} ${effectiveFontSize}px ${typography.fontFamily}`;
      const controlFont = `${typography.controlWeight} ${effectiveFontSize}px ${typography.fontFamily}`;
      const labelHeight = isLaptopCanvas ? Math.round(effectiveFontSize * 1.45) + 3 : typography.lineHeight + 4;

      const visibleCount = Math.max(20, Math.floor(MAX_TICKS / zoomLevel));
      const historyStart = allHistory.length <= visibleCount ? 0 : allHistory.length - visibleCount;
      const historyLen = allHistory.length - historyStart;

      const dpr = window.devicePixelRatio || 1;
      const targetWidth = Math.max(1, Math.round(width * dpr));
      const targetHeight = Math.max(1, Math.round(measuredHeight * dpr));
      const resized = canvas.width !== targetWidth || canvas.height !== targetHeight;
      if (resized) {
        canvas.width = targetWidth;
        canvas.height = targetHeight;
      }
      if (typeof ctx.setTransform === 'function') {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      } else if (resized) {
        ctx.scale(dpr, dpr);
      }

      const theme = themeRef.current ?? (themeRef.current = readTickChartTheme(canvas));
      const {
        isLight,
        upColor,
        downColor,
        plotBg,
        axisBg,
        borderStroke,
        axisTextColor,
        gridStroke,
        askLineStroke,
        crosshairStroke,
        badgeBg,
        tooltipBg,
        tooltipBorder,
        tooltipText,
        priceLineStroke,
        priceBadgeBg,
      } = theme;

      ctx.fillStyle = plotBg;
      ctx.fillRect(0, 0, width, measuredHeight);

      const chartH = showVolumes
        ? Math.max(labelHeight, (measuredHeight - 10) * 0.78)
        : Math.max(labelHeight, measuredHeight - 8);
      const volH = showVolumes ? Math.max(0, measuredHeight - chartH - 8) : 0;
      const volTop = chartH + 4;
      let minP = Infinity, maxP = -Infinity;
      let minVol = Infinity, maxVol = 1;
      for (let i = historyStart; i < allHistory.length; i++) {
        const t = allHistory[i];
        if (t.bid < minP) minP = t.bid;
        if (t.ask < minP) minP = t.ask;
        if (t.bid > maxP) maxP = t.bid;
        if (t.ask > maxP) maxP = t.ask;
        if (t.volume < minVol) minVol = t.volume;
        if (t.volume > maxVol) maxVol = t.volume;
      }
      const lastAllTick = allHistory[allHistory.length - 1];
      const spreadSpan = Math.max(maxP - minP, (lastAllTick?.ask - lastAllTick?.bid) || 1);
      const padding = spreadSpan * 0.22;
      minP -= padding;
      maxP += padding;
      const totalRange = Math.max(maxP - minP, 1e-9);

      const scaleDigits = digits ?? inferObservedPriceDigits(null, [minP, maxP, latestTick?.bid, latestTick?.ask]) ?? 5;
      ctx.font = bodyFont;
      const sampleLabel = formatPrice(maxP, scaleDigits);
      const axisWidth = Math.min(Math.max(62, ctx.measureText(sampleLabel).width + 18), Math.floor(width * 0.36));
      const plotWidth = Math.max(40, width - axisWidth);
      const plotLeft = 6;
      const plotInnerW = Math.max(20, plotWidth - plotLeft - 6);

      if (axisBg !== plotBg) {
        ctx.fillStyle = axisBg;
        ctx.fillRect(plotWidth, 0, axisWidth, measuredHeight);
      }

      // Quiet terminal grid lines inside plot area
      ctx.strokeStyle = gridStroke;
      ctx.lineWidth = 0.5;
      for (let i = 1; i < 5; i++) {
        const y = Math.round((chartH / 5) * i) + 0.5;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotWidth, y); ctx.stroke();
      }
      for (let i = 1; i < 4; i++) {
        const x = Math.round((plotWidth / 4) * i) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, chartH); ctx.stroke();
      }

      // Vertical separator between plot and price scale
      ctx.strokeStyle = borderStroke;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(plotWidth + 0.5, 0); ctx.lineTo(plotWidth + 0.5, measuredHeight); ctx.stroke();

      // Price scale on right (even vertical rhythm + collision guard around live badge)
      const lastLabelCenterY = historyLen > 0
        ? Math.max(labelHeight / 2, Math.min(chartH - labelHeight / 2, chartH - ((lastAllTick.bid - minP) / totalRange) * chartH))
        : null;
      ctx.fillStyle = axisTextColor;
      ctx.font = bodyFont;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const axisPadY = Math.max(10, Math.round(labelHeight * 0.65));
      const axisSpanH = Math.max(labelHeight, chartH - axisPadY * 2);
      const priceIntervals = Math.max(1, Math.min(4, Math.floor(axisSpanH / (labelHeight + 10))));
      for (let i = 0; i <= priceIntervals; i++) {
        const y = axisPadY + (axisSpanH / priceIntervals) * i;
        if (lastLabelCenterY !== null && Math.abs(y - lastLabelCenterY) < labelHeight * 1.05) continue;
        const price = maxP - (y / chartH) * totalRange;
        ctx.fillText(formatPrice(price, scaleDigits), width - 7, y);
      }

      const pointCount = Math.max(historyLen - 1, 1);
      const xForIndex = (index: number) => plotLeft + (index / pointCount) * plotInnerW;

      // === CHART MODE RENDERING ===
      if (chartMode === 'tick' || chartMode === 'line') {
        if (chartMode === 'line') {
          ctx.beginPath();
          for (let i = 0; i < historyLen; i++) {
            const x = xForIndex(i);
            const y = chartH - ((allHistory[historyStart + i].bid - minP) / totalRange) * chartH;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.lineTo(xForIndex(historyLen - 1), chartH);
          ctx.lineTo(xForIndex(0), chartH);
          ctx.closePath();
          if (typeof ctx.createLinearGradient === 'function') {
            const grad = ctx.createLinearGradient(0, 0, 0, chartH);
            grad.addColorStop(0, isLight ? 'rgba(220, 38, 38, 0.09)' : 'rgba(255, 88, 88, 0.08)');
            grad.addColorStop(1, 'rgba(255, 88, 88, 0)');
            ctx.fillStyle = grad;
          } else {
            ctx.fillStyle = isLight ? 'rgba(220, 38, 38, 0.05)' : 'rgba(255, 88, 88, 0.04)';
          }
          ctx.fill();
        }

        // Draw Ask line (Blue — crisp fine dashed)
        ctx.save?.();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = askLineStroke;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        for (let i = 0; i < historyLen; i++) {
          const x = xForIndex(i);
          const y = chartH - ((allHistory[historyStart + i].ask - minP) / totalRange) * chartH;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Draw Bid line (Red — continuous sharp trace)
        ctx.strokeStyle = downColor;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i < historyLen; i++) {
          const x = xForIndex(i);
          const y = chartH - ((allHistory[historyStart + i].bid - minP) / totalRange) * chartH;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore?.();
      } else {
        // Bar / Candlestick mode
        const barCount = Math.max(6, Math.min(36, Math.floor(historyLen / 2) || 6));
        const bars = aggregateToOHLC(allHistory, barCount, historyStart);
        if (bars.length > 0) {
          const slotW = plotInnerW / Math.max(bars.length, 1);
          const bw = Math.max(3, Math.min(12, slotW * 0.65));

          let bMinP = Infinity, bMaxP = -Infinity;
          for (let i = 0; i < bars.length; i++) {
            const b = bars[i];
            if (b.low < bMinP) bMinP = b.low;
            if (b.high > bMaxP) bMaxP = b.high;
          }
          const bPad = (bMaxP - bMinP || 1) * 0.12;
          bMinP -= bPad;
          bMaxP += bPad;
          const bRange = Math.max(bMaxP - bMinP, 1e-9);

          for (let i = 0; i < bars.length; i++) {
            const bar = bars[i];
            const x = plotLeft + (i + 0.5) * slotW;
            const isUp = bar.close >= bar.open;
            const color = isUp ? upColor : downColor;
            const oY = chartH - ((bar.open - bMinP) / bRange) * chartH;
            const cY = chartH - ((bar.close - bMinP) / bRange) * chartH;
            const hY = chartH - ((bar.high - bMinP) / bRange) * chartH;
            const lY = chartH - ((bar.low - bMinP) / bRange) * chartH;

            if (chartMode === 'candlestick') {
              ctx.strokeStyle = color;
              ctx.lineWidth = 1.2;
              ctx.beginPath(); ctx.moveTo(x, hY); ctx.lineTo(x, lY); ctx.stroke();
              const bodyTop = Math.min(oY, cY);
              const bodyH = Math.max(2, Math.abs(oY - cY));
              ctx.fillStyle = color;
              ctx.fillRect(x - bw / 2, bodyTop, bw, bodyH);
            } else {
              ctx.strokeStyle = color;
              ctx.lineWidth = 1.3;
              ctx.beginPath(); ctx.moveTo(x, hY); ctx.lineTo(x, lY); ctx.stroke();
              ctx.beginPath(); ctx.moveTo(x - bw / 2, oY); ctx.lineTo(x, oY); ctx.stroke();
              ctx.beginPath(); ctx.moveTo(x, cY); ctx.lineTo(x + bw / 2, cY); ctx.stroke();
            }
          }

          if (showVolumes && volH > 4) {
            let bMaxVol = 1;
            let bMinVol = Infinity;
            for (let i = 0; i < bars.length; i++) {
              const v = bars[i].volume;
              if (v > bMaxVol) bMaxVol = v;
              if (v < bMinVol) bMinVol = v;
            }
            const uniformBarVol = bMaxVol <= bMinVol;

            for (let i = 0; i < bars.length; i++) {
              const bar = bars[i];
              const x = plotLeft + (i + 0.5) * slotW;
              const bh = uniformBarVol ? volH * 0.32 : (bar.volume / bMaxVol) * (volH * 0.72);
              const isUp = bar.close >= bar.open;
              ctx.fillStyle = isUp
                ? (isLight ? 'rgba(37, 99, 235, 0.28)' : 'rgba(69, 151, 255, 0.30)')
                : (isLight ? 'rgba(220, 38, 38, 0.28)' : 'rgba(255, 88, 88, 0.30)');
              ctx.fillRect(x - bw / 2, volTop + volH - bh, bw, bh);
            }
          }
        }
      }

      // Draw volume bars for tick/line modes (spread cleanly across plot area)
      if (showVolumes && (chartMode === 'tick' || chartMode === 'line') && volH > 4) {
        const uniformVol = maxVol <= minVol;
        const slotW = plotInnerW / Math.max(historyLen, 1);
        const barWidth = Math.max(1.5, Math.min(6, slotW * 0.65));
        for (let i = 0; i < historyLen; i++) {
          const t = allHistory[historyStart + i];
          const x = xForIndex(i) - barWidth / 2;
          const bh = uniformVol ? volH * 0.28 : (t.volume / maxVol) * (volH * 0.68);
          const isUp = i === 0 || t.bid >= allHistory[historyStart + i - 1].bid;
          ctx.fillStyle = isUp
            ? (isLight ? 'rgba(37, 99, 235, 0.24)' : 'rgba(69, 151, 255, 0.26)')
            : (isLight ? 'rgba(220, 38, 38, 0.24)' : 'rgba(255, 88, 88, 0.26)');
          ctx.fillRect(x, volTop + volH - bh, barWidth, bh);
        }
      }

      // Border between chart and volume
      if (showVolumes) {
        ctx.strokeStyle = borderStroke;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, Math.round(chartH) + 0.5); ctx.lineTo(plotWidth, Math.round(chartH) + 0.5); ctx.stroke();
      }

      // === CROSSHAIR ===
      if (crosshair && mouseRef.current) {
        const { x: mx, y: my } = mouseRef.current;
        const clampedMx = Math.min(mx, plotWidth);
        ctx.strokeStyle = crosshairStroke;
        ctx.lineWidth = 0.8;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(clampedMx, 0); ctx.lineTo(clampedMx, measuredHeight); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, my); ctx.lineTo(plotWidth, my); ctx.stroke();
        ctx.setLineDash([]);

        const badgeFg = '#ffffff';

        if (my <= chartH) {
          const price = maxP - (my / chartH) * totalRange;
          const labelText = formatPrice(price, digits ?? undefined);
          ctx.font = bodyFont;
          ctx.fillStyle = badgeBg;
          const labelY = Math.max(0, Math.min(chartH - labelHeight, my - labelHeight / 2));
          ctx.fillRect(plotWidth + 1, labelY, axisWidth - 1, labelHeight);
          ctx.fillStyle = badgeFg;
          ctx.textAlign = 'right';
          ctx.fillText(labelText, width - 7, labelY + labelHeight / 2);
        }

        const idx = Math.min(historyLen - 1, Math.max(0, Math.floor((clampedMx / plotWidth) * historyLen)));
        if (idx >= 0 && idx < historyLen) {
          const tick = allHistory[historyStart + idx];
          const d = new Date(tick.time);
          const timeStr = `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}:${d.getSeconds().toString().padStart(2, '0')}`;
          ctx.font = bodyFont;
          const tw = ctx.measureText(timeStr).width + 10;
          const labelX = Math.max(0, Math.min(plotWidth - tw, clampedMx - tw / 2));
          ctx.fillStyle = badgeBg;
          ctx.fillRect(labelX, measuredHeight - labelHeight, tw, labelHeight);
          ctx.fillStyle = badgeFg;
          ctx.textAlign = 'center';
          ctx.fillText(timeStr, labelX + tw / 2, measuredHeight - labelHeight / 2);
        }

        if (my <= chartH) {
          const t = allHistory[historyStart + idx];
          if (t) {
            const tooltipLines = [
              `Bid: ${formatPrice(t.bid, digits ?? undefined)}`,
              `Ask: ${formatPrice(t.ask, digits ?? undefined)}`,
              ...(showVolumes ? [`Vol: ${t.volume.toFixed(2)}`] : []),
            ];
            ctx.font = bodyFont;
            const tooltipX = clampedMx + 10;
            let maxLineW = 0;
            for (let li = 0; li < tooltipLines.length; li++) {
              const lineW = ctx.measureText(tooltipLines[li]).width;
              if (lineW > maxLineW) maxLineW = lineW;
            }
            const tw = maxLineW + 14;
            const th = tooltipLines.length * typography.lineHeight + 8;
            const tooltipY = Math.max(4, Math.min(my, chartH - th - 4));
            ctx.fillStyle = tooltipBg;
            ctx.strokeStyle = tooltipBorder;
            ctx.lineWidth = 1;
            const rx = Math.max(4, Math.min(tooltipX, plotWidth - tw - 4));
            ctx.beginPath();
            ctx.roundRect(rx, tooltipY, tw, th, 3);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = tooltipText;
            ctx.textAlign = 'left';
            tooltipLines.forEach((line, li) => {
              ctx.fillText(line, rx + 7, tooltipY + 4 + typography.lineHeight * (li + 0.5));
            });
          }
        }
      }

      // Current price line & badge in the right axis strip
      if (historyLen > 0) {
        const lastTick = lastAllTick;
        const lastY = chartH - ((lastTick.bid - minP) / totalRange) * chartH;
        ctx.font = controlFont;
        const priceText = formatPrice(lastTick.bid, scaleDigits);
        const priceLabelY = Math.max(0, Math.min(chartH - labelHeight, lastY - labelHeight / 2));

        ctx.strokeStyle = priceLineStroke;
        ctx.lineWidth = 0.85;
        ctx.setLineDash([2, 2]);
        ctx.beginPath(); ctx.moveTo(0, lastY); ctx.lineTo(plotWidth, lastY); ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = priceBadgeBg;
        ctx.fillRect(plotWidth + 1, priceLabelY, axisWidth - 1, labelHeight);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'right';
        ctx.fillText(priceText, width - 7, priceLabelY + labelHeight / 2);
      }
    };

    renderFrameRef.current = renderFrame;
    renderFrame();
    const interval = setInterval(() => renderFrameRef.current(), 100);
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => renderFrameRef.current())
      : null;
    resizeObserver?.observe(canvas);

    return () => {
      cancelScheduledRender();
      clearInterval(interval);
      resizeObserver?.disconnect();
    };
  }, [fallbackWidth, height, symbol, chartMode, crosshair, zoomLevel, typography, digits, showVolumes, cancelScheduledRender]);

  return (
    <canvas
      ref={canvasRef}
      style={crosshair ? TICK_CANVAS_CROSSHAIR_STYLE : TICK_CANVAS_DEFAULT_STYLE}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    />
  );
});

/* ─────────────────────────────────────────────────────────────────────── */
/*  Toolbar (Fully Functional)                                            */
/* ─────────────────────────────────────────────────────────────────────── */
interface DOMToolbarProps {
  chartMode: ChartMode;
  crosshair: boolean;
  onChartModeChange: (mode: ChartMode) => void;
  onToggleCrosshair: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

const CHART_MODE_LABELS: Record<ChartMode, string> = {
  bar: 'OHLC Bar',
  candlestick: 'Candlestick',
  line: 'Line',
  tick: 'Tick Stream',
};

const TOOLBAR_BAR_STYLE: React.CSSProperties = { borderColor: 'var(--border-primary)', background: 'var(--bg-tertiary)' };
const TOOLBAR_SEPARATOR_STYLE: React.CSSProperties = { background: 'var(--border-primary, #38383c)' };
const TOOLBAR_CANDLESTICK_SVG = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3.5 3V13" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <rect x="2.2" y="5.4" width="2.6" height="5.2" rx="0.45" fill="currentColor" />
    <path d="M8 2V4.3M8 10.6V14" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <rect x="6.7" y="4.3" width="2.6" height="6.3" rx="0.45" stroke="currentColor" strokeWidth="1.2" fill="none" />
    <path d="M12.5 3.2V12.8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <rect x="11.2" y="5.8" width="2.6" height="4.6" rx="0.45" fill="currentColor" />
  </svg>
);
const TOOLBAR_BAR_SVG = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3.5 3.5V12.5M1.75 6.25H3.5M3.5 9.75H5.25" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    <path d="M8 2.25V13.75M6.25 8.5H8M8 5.25H9.75" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    <path d="M12.5 4V12M10.75 6H12.5M12.5 9.25H14.25" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);
const TOOLBAR_LINE_SVG = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <polyline
      points="1.75,11.25 5.25,6.75 8.75,9.25 14.25,3.75"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.45"
      strokeLinejoin="round"
      strokeLinecap="round"
    />
  </svg>
);
const TOOLBAR_TICK_SVG = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <polyline
      points="1.5,10 4,5.25 6.6,10.5 9.3,3.8 11.9,11.2 14.5,4"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.4"
      strokeLinejoin="round"
      strokeLinecap="round"
    />
  </svg>
);
const TOOLBAR_CROSSHAIR_SVG = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 1.75V5M8 11V14.25M1.75 8H5M11 8H14.25" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    <circle cx="8" cy="8" r="2.1" stroke="currentColor" fill="none" strokeWidth="1.25" />
  </svg>
);
const TOOLBAR_ZOOM_IN_SVG = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="7" cy="7" r="4.3" stroke="currentColor" strokeWidth="1.3" />
    <path d="M5 7H9M7 5V9M10.3 10.3L14 14" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);
const TOOLBAR_ZOOM_OUT_SVG = (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="7" cy="7" r="4.3" stroke="currentColor" strokeWidth="1.3" />
    <path d="M5 7H9M10.3 10.3L14 14" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);

const DOMToolbar = React.memo(function DOMToolbar({ chartMode, crosshair, onChartModeChange, onToggleCrosshair, onZoomIn, onZoomOut }: DOMToolbarProps) {
    const tr = useUiTranslation();
  const iconBtn = (active: boolean) => `rtx-dom-toolbar-btn ${active ? 'is-active' : ''}`;

  return (
    <div
      className="rtx-dom-toolbar flex items-center justify-between gap-2 px-3 py-1 border-b select-none shrink-0"
      style={TOOLBAR_BAR_STYLE}
    >
      <div className="flex items-center gap-1.5">
        <div className="rtx-dom-toolbar-group" role="group" aria-label={tr("Chart mode")}>
          {/* Candlestick */}
          <button
            type="button"
            className={iconBtn(chartMode === 'candlestick')}
            onClick={() => onChartModeChange('candlestick')}
            title={tr("Candlestick Chart")}
            aria-label={tr("Candlestick Chart")}
          >
            {TOOLBAR_CANDLESTICK_SVG}
          </button>

          {/* Bar Chart (OHLC) */}
          <button
            type="button"
            className={iconBtn(chartMode === 'bar')}
            onClick={() => onChartModeChange('bar')}
            title={tr("Bar Chart (OHLC)")}
            aria-label={tr("Bar Chart (OHLC)")}
          >
            {TOOLBAR_BAR_SVG}
          </button>

          {/* Line Chart */}
          <button
            type="button"
            className={iconBtn(chartMode === 'line')}
            onClick={() => onChartModeChange('line')}
            title={tr("Line Chart")}
            aria-label={tr("Line Chart")}
          >
            {TOOLBAR_LINE_SVG}
          </button>

          {/* Tick Stream */}
          <button
            type="button"
            className={iconBtn(chartMode === 'tick')}
            onClick={() => onChartModeChange('tick')}
            title={tr("Tick Chart")}
            aria-label={tr("Tick Chart")}
          >
            {TOOLBAR_TICK_SVG}
          </button>
        </div>

        {/* Separator */}
        <div className="w-px h-4 mx-0.5" style={TOOLBAR_SEPARATOR_STYLE} />

        {/* Crosshair */}
        <button
          type="button"
          className={`rtx-dom-toolbar-btn rtx-dom-toolbar-btn--tool ${crosshair ? 'is-active' : ''}`}
          onClick={onToggleCrosshair}
          title={crosshair ? tr("Crosshair: ON") : tr("Crosshair: OFF")}
          aria-label={tr("Crosshair")}
          aria-pressed={crosshair}
        >
          {TOOLBAR_CROSSHAIR_SVG}
        </button>

        {/* Separator */}
        <div className="w-px h-4 mx-0.5" style={TOOLBAR_SEPARATOR_STYLE} />

        {/* Zoom Controls */}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            className="rtx-dom-toolbar-btn rtx-dom-toolbar-btn--tool"
            onClick={onZoomIn}
            title={tr("Zoom In")}
            aria-label={tr("Zoom In")}
          >
            {TOOLBAR_ZOOM_IN_SVG}
          </button>

          <button
            type="button"
            className="rtx-dom-toolbar-btn rtx-dom-toolbar-btn--tool"
            onClick={onZoomOut}
            title={tr("Zoom Out")}
            aria-label={tr("Zoom Out")}
          >
            {TOOLBAR_ZOOM_OUT_SVG}
          </button>
        </div>
      </div>

      <span className="rtx-dom-toolbar-mode uppercase" aria-hidden="true">
        {tr(CHART_MODE_LABELS[chartMode])}
      </span>
    </div>
  );
});

const LADDER_COLUMNS = 'minmax(64px, 0.92fr) minmax(84px, 1.12fr) minmax(78px, 0.96fr)';
const LADDER_CELL_BORDER = 'color-mix(in srgb, var(--border-primary, #38383c) 58%, transparent)';
const LADDER_CELL_BORDER_STYLE: React.CSSProperties = { borderColor: LADDER_CELL_BORDER };
const MONO_FONT_STYLE: React.CSSProperties = { fontFamily: MONO };
const PIPS_FONT_WEIGHT_STYLE: React.CSSProperties = { fontWeight: 600 };
const VOLUME_STYLE_ASK_NEAR: React.CSSProperties = { fontFamily: MONO, color: C.loss, fontWeight: 600, opacity: 1 };
const VOLUME_STYLE_ASK_FAR: React.CSSProperties = { fontFamily: MONO, color: C.loss, fontWeight: 400, opacity: 0.78 };
const VOLUME_STYLE_BID_NEAR: React.CSSProperties = { fontFamily: MONO, color: C.profit, fontWeight: 600, opacity: 1 };
const VOLUME_STYLE_BID_FAR: React.CSSProperties = { fontFamily: MONO, color: C.profit, fontWeight: 400, opacity: 0.78 };
const ASK_ARROW_SVG = (
  <svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden="true">
    <path d="M2 3.25L5 6.75L8 3.25Z" fill="currentColor" />
  </svg>
);
const BID_ARROW_SVG = (
  <svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden="true">
    <path d="M2 6.75L5 3.25L8 6.75Z" fill="currentColor" />
  </svg>
);

const TITLEBAR_STYLE: React.CSSProperties = {
  background: 'var(--bg-tertiary)',
  borderColor: 'var(--border-primary)',
  color: 'var(--text-primary, #e2e2e8)',
  borderRadius: '6px 6px 0 0',
};
const TITLEBAR_DESC_STYLE: React.CSSProperties = { color: 'var(--text-secondary, #909098)', letterSpacing: 'normal' };
const PARAMS_BAR_STYLE: React.CSSProperties = { borderColor: 'var(--border-primary)', background: 'var(--bg-secondary)' };
const LEFT_CHART_PANEL_STYLE: React.CSSProperties = { borderColor: 'var(--border-primary)' };
const LADDER_SCROLL_STYLE: React.CSSProperties = { background: 'var(--bg-secondary)' };
const LADDER_HEADER_ROW_STYLE: React.CSSProperties = {
  gridTemplateColumns: LADDER_COLUMNS,
  minHeight: 28,
  fontSize: 10.5,
  fontWeight: 600,
  borderColor: 'var(--border-primary)',
  background: 'var(--bg-tertiary)',
};
const LADDER_HEADER_COL_STYLE: React.CSSProperties = {
  borderColor: 'var(--border-primary)',
  color: 'var(--text-secondary, #909098)',
  letterSpacing: '0.03em',
};
const LADDER_HEADER_LAST_COL_STYLE: React.CSSProperties = {
  color: 'var(--text-secondary, #909098)',
  letterSpacing: '0.03em',
};
const SPREAD_LABEL_STYLE: React.CSSProperties = {
  color: 'var(--text-secondary, #909098)',
  fontSize: 10.5,
  fontWeight: 500,
  letterSpacing: '0.06em',
};
const EXEC_FOOTER_STYLE: React.CSSProperties = { borderTop: '1px solid var(--border-primary)' };
const CLOSE_X_SVG = (
  <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
    <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
    <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
  </svg>
);
const stopEventPropagation = (e: React.MouseEvent) => e.stopPropagation();

interface DepthLadderRowProps {
  side: 'SELL' | 'BUY';
  price: number;
  volume: number;
  isNearSpread: boolean;
  digits: number | null;
  rowHeight: number;
  fontSize: number;
  ladderColumns: string;
  ownPosSide: DepthOwnSide | null;
  ownPosLabel: string;
  ownPosTooltip: string;
  ownOrderSide: DepthOwnSide | null;
  ownOrderLabel: string;
  ownOrderTooltip: string;
  onOrder: (side: 'SELL' | 'BUY', level: { price: number }) => void;
}

const DepthLadderRow = React.memo(function DepthLadderRow({
  side,
  price,
  volume,
  isNearSpread,
  digits,
  rowHeight,
  fontSize,
  ladderColumns,
  ownPosSide,
  ownPosLabel,
  ownPosTooltip,
  ownOrderSide,
  ownOrderLabel,
  ownOrderTooltip,
  onOrder,
}: DepthLadderRowProps) {
  const tr = useUiTranslation();
  const isAsk = side === 'SELL';
  const [priceBase, pricePips] = splitLadderPrice(price, digits);
  const sideColor = isAsk ? C.loss : C.profit;
  const formattedPrice = formatPrice(price, digits ?? undefined);
  const actionLabel = isAsk
    ? tr('Sell @ {{value0}}', { value0: formattedPrice })
    : tr('Buy @ {{value0}}', { value0: formattedPrice });
  const hasOwnPosition = ownPosLabel.length > 0;
  const hasOwnOrder = ownOrderLabel.length > 0;
  const ownPosTitle = hasOwnPosition
    ? tr('Own position: {{value0}}', { value0: ownPosTooltip })
    : undefined;
  const ownOrderTitle = hasOwnOrder
    ? tr('Pending order: {{value0}}', { value0: ownOrderTooltip })
    : undefined;

  const handleRowClick = useCallback(() => {
    onOrder(side, { price });
  }, [onOrder, side, price]);

  const handleButtonClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onOrder(side, { price });
  }, [onOrder, side, price]);

  const rowStyle = useMemo<React.CSSProperties>(() => ({
    gridTemplateColumns: ladderColumns,
    height: rowHeight,
    borderBottom: `1px solid ${LADDER_CELL_BORDER}`,
  }), [ladderColumns, rowHeight]);

  const priceTextStyle = useMemo<React.CSSProperties>(() => ({
    fontFamily: MONO,
    fontSize,
    fontWeight: isNearSpread ? 600 : 400,
    color: sideColor,
  }), [fontSize, isNearSpread, sideColor]);

  const volumeStyle = isAsk
    ? (isNearSpread ? VOLUME_STYLE_ASK_NEAR : VOLUME_STYLE_ASK_FAR)
    : (isNearSpread ? VOLUME_STYLE_BID_NEAR : VOLUME_STYLE_BID_FAR);

  const rowClassName =
    `rtx-depth-of-market__row rtx-dom-level ${isAsk ? 'rtx-dom-level--ask' : 'rtx-dom-level--bid'}${
      isNearSpread ? (isAsk ? ' rtx-dom-level--best-ask' : ' rtx-dom-level--best-bid') : ''
    }${hasOwnPosition ? ' rtx-dom-level--has-position' : ''}${
      hasOwnPosition && ownPosSide === 'BUY' ? ' rtx-dom-level--pos-buy' : ''
    }${hasOwnPosition && ownPosSide === 'SELL' ? ' rtx-dom-level--pos-sell' : ''
    }${hasOwnOrder ? ' rtx-dom-level--has-order' : ''}${
      hasOwnOrder && ownOrderSide === 'BUY' ? ' rtx-dom-level--order-buy' : ''
    }${hasOwnOrder && ownOrderSide === 'SELL' ? ' rtx-dom-level--order-sell' : ''} grid`;

  return (
    <div
      className={rowClassName}
      style={rowStyle}
      onClick={handleRowClick}
      onMouseDown={stopEventPropagation}
    >
      <div className="flex items-center justify-end px-2 border-r" style={LADDER_CELL_BORDER_STYLE}>
        {volume > 0 ? (
          <span className="text-[12px]" style={volumeStyle}>
            {volume.toFixed(2)}
          </span>
        ) : (
          <span className="rtx-dom-vol-placeholder text-[11px]" style={MONO_FONT_STYLE}>—</span>
        )}
      </div>
      <div className="flex items-center justify-end px-2 border-r" style={LADDER_CELL_BORDER_STYLE}>
        <span
          className={`rtx-dom-price ${isAsk ? 'rtx-dom-price--ask' : 'rtx-dom-price--bid'}`}
          style={priceTextStyle}
        >
          {priceBase}<span className="rtx-dom-price__pips" style={PIPS_FONT_WEIGHT_STYLE}>{pricePips}</span>
        </span>
      </div>
      <div className="rtx-dom-trade-cell flex items-center justify-end gap-1 px-1.5 min-w-0">
        {(hasOwnPosition || hasOwnOrder) && (
          <div className="rtx-dom-own-badges flex items-center justify-end gap-1 min-w-0">
            {hasOwnPosition && (
              <span
                className={`rtx-dom-own-badge rtx-dom-own-badge--pos ${
                  ownPosSide === 'SELL'
                    ? 'rtx-dom-own-badge--sell'
                    : ownPosSide === 'BUY'
                      ? 'rtx-dom-own-badge--buy'
                      : 'rtx-dom-own-badge--mixed'
                }`}
                style={MONO_FONT_STYLE}
                title={ownPosTitle}
                aria-label={ownPosTitle}
              >
                {ownPosLabel}
              </span>
            )}
            {hasOwnOrder && (
              <span
                className={`rtx-dom-own-badge rtx-dom-own-badge--order ${
                  ownOrderSide === 'SELL'
                    ? 'rtx-dom-own-badge--sell'
                    : ownOrderSide === 'BUY'
                      ? 'rtx-dom-own-badge--buy'
                      : 'rtx-dom-own-badge--mixed'
                }`}
                style={MONO_FONT_STYLE}
                title={ownOrderTitle}
                aria-label={ownOrderTitle}
              >
                {ownOrderLabel}
              </span>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={handleButtonClick}
          onMouseDown={stopEventPropagation}
          className={`rtx-dom-trade-btn shrink-0 ${isAsk ? 'rtx-dom-trade-btn--sell' : 'rtx-dom-trade-btn--buy'}`}
          title={actionLabel}
          aria-label={actionLabel}
        >
          {isAsk ? ASK_ARROW_SVG : BID_ARROW_SVG}
        </button>
      </div>
    </div>
  );
});

interface DepthLadderSideProps {
  side: 'SELL' | 'BUY';
  levels: readonly { price: number; volume: number }[];
  digits: number | null;
  rowHeight: number;
  fontSize: number;
  ownLevelMap: ReturnType<typeof buildDepthOwnLevelMap>;
  onOrder: (side: 'SELL' | 'BUY', level: { price: number }) => void;
}

const DepthLadderSide = React.memo(function DepthLadderSide({
  side,
  levels,
  digits,
  rowHeight,
  fontSize,
  ownLevelMap,
  onOrder,
}: DepthLadderSideProps) {
  const isAsk = side === 'SELL';
  const keyPrefix = isAsk ? 'ask-' : 'bid-';
  const nearSpreadIndex = isAsk ? levels.length - 1 : 0;
  const hasOwnLevels = ownLevelMap.size > 0;

  return (
    <>
      {levels.map((level, i) => {
        const own = hasOwnLevels ? ownLevelMap.get(toDepthLevelPriceKey(level.price, digits)) : undefined;
        return (
          <DepthLadderRow
            key={`${keyPrefix}${level.price}`}
            side={side}
            price={level.price}
            volume={level.volume}
            isNearSpread={i === nearSpreadIndex}
            digits={digits}
            rowHeight={rowHeight}
            fontSize={fontSize}
            ladderColumns={LADDER_COLUMNS}
            ownPosSide={own?.netPositionSide ?? null}
            ownPosLabel={own?.positionLabel ?? ''}
            ownPosTooltip={own?.positionTooltip ?? ''}
            ownOrderSide={own?.orderSide ?? null}
            ownOrderLabel={own?.orderLabel ?? ''}
            ownOrderTooltip={own?.orderTooltip ?? ''}
            onOrder={onOrder}
          />
        );
      })}
    </>
  );
});

/* ─────────────────────────────────────────────────────────────────────── */
/*  Main DepthOfMarket Component                                          */
/* ─────────────────────────────────────────────────────────────────────── */
export const DepthOfMarket: React.FC<DepthOfMarketProps> = ({
  symbol,
  onClose,
  onPlaceOrder,
  onCloseBulk,
  onDragHandleMouseDown,
  minVolume,
  maxVolume,
  volumeStep,
}) => {
    const tr = useUiTranslation();
  const typography = useDepthTypography();
  const accountId = useAppStore((state) => state.accountId);
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const { positions, orders } = useAppStore(
    useShallow((state) => ({
      positions: state.positions,
      orders: state.orders,
    })),
  );
  const committedSessionScope = useBrokerAccountSessionScope();
  const sessionScopeKey = `${committedSessionScope}|${accountId ?? ''}|${isAuthenticated ? '1' : '0'}`;
  const currentTick = useCurrentTick(symbol);
  const registeredVolumeSpec = readRegisteredSymbolVolumeSpec(symbol);
  const volumeConstraints = useMemo(() => resolveTradeVolumeConstraints({
    minVolume: minVolume ?? registeredVolumeSpec.minVolume,
    maxVolume: maxVolume ?? registeredVolumeSpec.maxVolume,
    volumeStep: volumeStep ?? registeredVolumeSpec.volumeStep,
  }), [minVolume, maxVolume, volumeStep, registeredVolumeSpec.minVolume, registeredVolumeSpec.maxVolume, registeredVolumeSpec.volumeStep]);
  // Inputs keep the raw text while typing (so clearing / "0." intermediates
  // work); orders always reject invalid / <= 0 / out-of-bounds volumes explicitly.
  const [volumeInput, setVolumeInput] = useState('0.01');
  const [domErrorState, setDomErrorState] = useState<{ symbol: string; message: string } | null>(null);
  const domError = domErrorState?.symbol === symbol ? domErrorState.message : null;
  const setDomError = useCallback((message: string | null) => {
    setDomErrorState(message ? { symbol, message } : null);
  }, [symbol]);
  const [slInput, setSlInput] = useState('0');
  const [tpInput, setTpInput] = useState('0');
  const parsedVolume = parseTradeVolumeDraft(volumeInput);
  const isVolumeValid = parsedVolume !== null
    && parsedVolume > 0
    && isTradeVolumeValid(parsedVolume, volumeConstraints);
  const volume = isVolumeValid ? parsedVolume : 0;

  const resetDomSessionDraftRef = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    resetDomSessionDraftRef.current = () => {
      const nextSpec = readRegisteredSymbolVolumeSpec(symbol);
      const nextConstraints = resolveTradeVolumeConstraints({
        minVolume: minVolume ?? nextSpec.minVolume,
        maxVolume: maxVolume ?? nextSpec.maxVolume,
        volumeStep: volumeStep ?? nextSpec.volumeStep,
      });
      setVolumeInput(formatTradeVolume(nextConstraints.min, nextConstraints));
      setSlInput('0');
      setTpInput('0');
      setDomErrorState(null);
    };
  }, [symbol, minVolume, maxVolume, volumeStep]);

  useEffect(() => {
    const unsubScope = onCommittedBrokerAccountSessionScopeChange(() => {
      resetDomSessionDraftRef.current();
    });
    let prevAccountId = useAppStore.getState().accountId;
    let prevIsAuthenticated = useAppStore.getState().isAuthenticated;
    const unsubStore = useAppStore.subscribe((state) => {
      if (state.accountId === prevAccountId && state.isAuthenticated === prevIsAuthenticated) return;
      prevAccountId = state.accountId;
      prevIsAuthenticated = state.isAuthenticated;
      resetDomSessionDraftRef.current();
    });
    return () => {
      unsubScope();
      unsubStore();
    };
  }, []);

  const adjustDomVolume = useCallback((direction: 1 | -1) => {
    const base = parsedVolume !== null && parsedVolume > 0 ? parsedVolume : volumeConstraints.min;
    const candidate = parsedVolume !== null && parsedVolume > 0 ? base + direction * volumeConstraints.step : base;
    const normalized = normalizeTradeVolume(candidate, volumeConstraints);
    setVolumeInput(formatTradeVolume(normalized, volumeConstraints));
    setDomError(null);
  }, [parsedVolume, volumeConstraints, setDomError]);

  const submitDomOrder = useCallback((
    dispatchDirect: () => void,
    dialogFallback: DepthDialogDraft,
    crossedQuote = false,
  ) => {
    if (!useAppStore.getState().isAuthenticated) {
      setDomError(tr('Your session has ended. Sign in again to place orders.'));
      return;
    }
    if (crossedQuote) {
      setDomError(tr('Crossed quote — waiting for a valid Bid/Ask spread before placing orders.'));
      return;
    }
    if (parsedVolume === null || parsedVolume <= 0) {
      setDomError(tr('Enter a valid volume greater than 0.'));
      return;
    }
    if (parsedVolume < volumeConstraints.min) {
      setDomError(tr('Volume must be at least {{value0}} lots.', { value0: volumeConstraints.min }));
      return;
    }
    if (volumeConstraints.max !== undefined && parsedVolume > volumeConstraints.max) {
      setDomError(tr('Volume cannot exceed {{value0}} lots.', { value0: volumeConstraints.max }));
      return;
    }
    if (!isTradeVolumeValid(parsedVolume, volumeConstraints)) {
      setDomError(tr('Volume must match step size {{value0}}.', { value0: volumeConstraints.step }));
      return;
    }
    setDomError(null);
    if (!isOneClickTradingAccepted()) {
      window.dispatchEvent(new CustomEvent('openNewOrder', {
        detail: { symbol, draft: dialogFallback },
      }));
      return;
    }
    dispatchDirect();
  }, [parsedVolume, symbol, tr, volumeConstraints, setDomError]);
  const sl = useMemo(() => {
    const parsed = Number.parseFloat(slInput);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  }, [slInput]);
  const tp = useMemo(() => {
    const parsed = Number.parseFloat(tpInput);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  }, [tpInput]);
  const mainContentRef = useRef<HTMLDivElement>(null);
  const [mainContentHeight, setMainContentHeight] = useState(280);
  const [hasMeasuredWidth, setHasMeasuredWidth] = useState(false);

  // Toolbar state
  const [chartMode, setChartMode] = useState<ChartMode>('tick');
  const [crosshair, setCrosshair] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(1);

  const handleToggleCrosshair = useCallback(() => {
    setCrosshair(prev => !prev);
  }, []);

  const handleZoomIn = useCallback(() => {
    setZoomLevel(prev => Math.min(8, prev * 1.5));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomLevel(prev => Math.max(0.5, prev / 1.5));
  }, []);

  const ROW_H = typography.rowHeight;
  const COLUMN_HEADER_HEIGHT = 28;
  const symbolDescription = useMemo(() => getFallbackSymbolDescription(symbol), [symbol]);
  const isLaptopDomSurface = typeof window !== 'undefined'
    && hasMeasuredWidth
    && (window.innerWidth <= 1720 || window.innerHeight <= 920);
  const effectiveRowH = isLaptopDomSurface
    ? (window.innerWidth <= 1440 || window.innerHeight <= 780 ? 18 : 20)
    : ROW_H;
  const effectiveHeaderH = isLaptopDomSurface
    ? (window.innerWidth <= 1440 || window.innerHeight <= 780 ? 22 : 23)
    : COLUMN_HEADER_HEIGHT;
  const availableForRows = Math.max(effectiveRowH * 4 * 2, mainContentHeight - effectiveHeaderH);
  const dynamicLevels = isLaptopDomSurface
    ? Math.max(4, Math.floor((availableForRows - effectiveRowH + 6) / (effectiveRowH * 2)))
    : Math.max(4, Math.floor((availableForRows - ROW_H + 6) / (ROW_H * 2)));
  const requestLevels = Math.max(10, dynamicLevels);
  const { orderBook, loading: depthLoading, error: depthError } = useLiveOrderBook(symbol, requestLevels);
  const bestBid = currentTick?.bid ?? orderBook?.bids[0]?.price ?? 0;
  const bestAsk = currentTick?.ask ?? orderBook?.asks[0]?.price ?? 0;
  const isCrossedQuote = bestBid > 0 && bestAsk > 0 && bestBid > bestAsk;
  const hasDepthSurface = Boolean(currentTick || orderBook);

  useEffect(() => {
    const element = mainContentRef.current;
    if (!element) return;

    const updateSize = () => {
      const rect = element.getBoundingClientRect();
      setMainContentHeight(Math.max(120, rect.height));
      setHasMeasuredWidth(rect.width > 0 || element.clientWidth > 0);
    };
    updateSize();

    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        setMainContentHeight(Math.max(120, entry.contentRect.height));
        setHasMeasuredWidth(entry.contentRect.width > 0 || element.clientWidth > 0);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasDepthSurface]);

  // Catalog (symbol-data) digits: the broker instrument catalog first, then
  // broker tick metadata. Unknown precision stays null and renders raw —
  // never guessed from the symbol name. Read on every render (cheap): the
  // catalog registry is not reactive, so a memo could pin a stale null.
  // (MarketData Tick carries no typed digits field; read defensively.)
  const currentTickDigits = (currentTick as { digits?: unknown } | null | undefined)?.digits;
  const digits = resolveMarketWatchPriceDigits(
    symbol,
    readRegisteredSymbolPriceSpec(symbol).digits,
    currentTickDigits,
    bestBid,
    bestAsk,
  );

  const ownLevelMap = useMemo(
    () => buildDepthOwnLevelMap(symbol, positions, orders, digits),
    [symbol, positions, orders, digits],
  );

  const rawTickBidVolume = (currentTick as { bidVolume?: unknown } | null | undefined)?.bidVolume;
  const rawTickAskVolume = (currentTick as { askVolume?: unknown } | null | undefined)?.askVolume;
  const bestBidTickVolume = typeof rawTickBidVolume === 'number' && Number.isFinite(rawTickBidVolume) && rawTickBidVolume > 0
    ? rawTickBidVolume
    : 0;
  const bestAskTickVolume = typeof rawTickAskVolume === 'number' && Number.isFinite(rawTickAskVolume) && rawTickAskVolume > 0
    ? rawTickAskVolume
    : 0;

  type DepthLevel = { price: number; volume: number };
  const hasOrderBookLevels = Boolean(orderBook && (orderBook.asks.length > 0 || orderBook.bids.length > 0));
  const fallbackBookAsk = hasOrderBookLevels && orderBook!.asks.length === 0 ? bestAsk : 0;
  const fallbackBookBid = hasOrderBookLevels && orderBook!.bids.length === 0 ? bestBid : 0;
  const syntheticBestBid = hasOrderBookLevels ? 0 : bestBid;
  const syntheticBestAsk = hasOrderBookLevels ? 0 : bestAsk;
  const syntheticBidTickVol = hasOrderBookLevels ? 0 : bestBidTickVolume;
  const syntheticAskTickVol = hasOrderBookLevels ? 0 : bestAskTickVolume;

  const depthLevels = useMemo(() => {
    if (hasOrderBookLevels && orderBook) {
      const asks: DepthLevel[] = orderBook.asks.slice(0, dynamicLevels);
      const bids: DepthLevel[] = orderBook.bids.slice(0, dynamicLevels);
      if (digits !== null && (asks.length < dynamicLevels || bids.length < dynamicLevels)) {
        const point = 10 ** -digits;
        const roundPrice = (value: number) => Number(value.toFixed(digits));
        let lastAsk = asks.length > 0 ? asks[asks.length - 1].price : fallbackBookAsk;
        while (asks.length < dynamicLevels && lastAsk > 0) {
          lastAsk = roundPrice(lastAsk + point);
          asks.push({ price: lastAsk, volume: 0 });
        }
        let lastBid = bids.length > 0 ? bids[bids.length - 1].price : fallbackBookBid;
        while (bids.length < dynamicLevels && lastBid > 0) {
          lastBid = roundPrice(lastBid - point);
          bids.push({ price: lastBid, volume: 0 });
        }
      }
      asks.reverse();
      let maxVolume = 0;
      for (let i = 0; i < asks.length; i++) {
        if (asks[i].volume > maxVolume) maxVolume = asks[i].volume;
      }
      for (let i = 0; i < bids.length; i++) {
        if (bids[i].volume > maxVolume) maxVolume = bids[i].volume;
      }
      return { asks, bids, maxVolume, synthetic: false };
    }

    // Broker without a depth feed: build a one-point price ladder around the
    // live tick so limit-order entry keeps working. Prices are real (derived
    // from the current bid/ask); no liquidity volumes are invented (only real
    // top-of-book tick volumes are shown when published by the broker).
    if (syntheticBestBid > 0 && syntheticBestAsk > 0) {
      const topMaxVolume = Math.max(syntheticAskTickVol, syntheticBidTickVol, 0);
      const isPurelySynthetic = topMaxVolume === 0;
      if (digits === null) {
        // Unknown precision: expose the live quote raw — no point-step
        // expansion and no rounding.
        return {
          asks: [{ price: syntheticBestAsk, volume: syntheticAskTickVol }],
          bids: [{ price: syntheticBestBid, volume: syntheticBidTickVol }],
          maxVolume: topMaxVolume,
          synthetic: isPurelySynthetic,
        };
      }
      const point = 10 ** -digits;
      const roundPrice = (value: number) => Number(value.toFixed(digits));
      const asks: DepthLevel[] = new Array<DepthLevel>(dynamicLevels);
      const bids: DepthLevel[] = new Array<DepthLevel>(dynamicLevels);
      for (let index = 0; index < dynamicLevels; index += 1) {
        const offsetFromBest = dynamicLevels - 1 - index;
        asks[index] = {
          price: roundPrice(syntheticBestAsk + offsetFromBest * point),
          volume: offsetFromBest === 0 ? syntheticAskTickVol : 0,
        };
        bids[index] = {
          price: roundPrice(syntheticBestBid - index * point),
          volume: index === 0 ? syntheticBidTickVol : 0,
        };
      }
      return { asks, bids, maxVolume: topMaxVolume, synthetic: isPurelySynthetic };
    }

    return { asks: [] as DepthLevel[], bids: [] as DepthLevel[], maxVolume: 0, synthetic: false };
  }, [
    hasOrderBookLevels,
    orderBook,
    dynamicLevels,
    fallbackBookAsk,
    fallbackBookBid,
    syntheticBestBid,
    syntheticBestAsk,
    syntheticBidTickVol,
    syntheticAskTickVol,
    digits,
  ]);

  const orderContextRef = useRef({
    bestBid,
    bestAsk,
    isCrossedQuote,
    volume,
    sl,
    tp,
    digits,
    onPlaceOrder,
    submitDomOrder,
  });
  useLayoutEffect(() => {
    orderContextRef.current = {
      bestBid,
      bestAsk,
      isCrossedQuote,
      volume,
      sl,
      tp,
      digits,
      onPlaceOrder,
      submitDomOrder,
    };
  });

  const handleLadderRowOrder = useCallback((side: 'BUY' | 'SELL', level: { price: number }) => {
    const {
      bestBid: liveBid,
      bestAsk: liveAsk,
      isCrossedQuote: liveCrossedQuote,
      volume: liveVolume,
      sl: liveSl,
      tp: liveTp,
      digits: liveDigits,
      onPlaceOrder: placeOrder,
      submitDomOrder: submitOrder,
    } = orderContextRef.current;

    const bestBid = liveBid;
    const bestAsk = liveAsk;
    const volume = liveVolume;

    if (side === 'SELL') {
      const request = buildDepthOrderRequest('SELL', level.price, volume, depthExecutionForLevel('SELL', level.price, bestBid, bestAsk), liveDigits, liveSl, liveTp);
      const orderType = request.execution === 'stop' ? 'Sell Stop' : 'Sell Limit';
      submitOrder(
        () => placeOrder?.(request),
        buildDepthDialogDraft(request, liveSl, liveTp, orderType),
        liveCrossedQuote,
      );
      return;
    }

    const request = buildDepthOrderRequest('BUY', level.price, volume, depthExecutionForLevel('BUY', level.price, bestBid, bestAsk), liveDigits, liveSl, liveTp);
    const orderType = request.execution === 'stop' ? 'Buy Stop' : 'Buy Limit';
    submitOrder(
      () => placeOrder?.(request),
      buildDepthDialogDraft(request, liveSl, liveTp, orderType),
      liveCrossedQuote,
    );
  }, []);

  const handleMarketSell = useCallback(() => {
    const {
      bestBid,
      isCrossedQuote: liveCrossedQuote,
      volume,
      sl: liveSl,
      tp: liveTp,
      digits: liveDigits,
      onPlaceOrder: placeOrder,
      submitDomOrder: submitOrder,
    } = orderContextRef.current;
    const request = buildDepthOrderRequest('SELL', bestBid, volume, 'market', liveDigits, liveSl, liveTp);
    submitOrder(
      () => placeOrder?.(request),
      buildDepthDialogDraft(request, liveSl, liveTp),
      liveCrossedQuote,
    );
  }, []);

  const handleMarketBuy = useCallback(() => {
    const {
      bestAsk,
      isCrossedQuote: liveCrossedQuote,
      volume,
      sl: liveSl,
      tp: liveTp,
      digits: liveDigits,
      onPlaceOrder: placeOrder,
      submitDomOrder: submitOrder,
    } = orderContextRef.current;
    const request = buildDepthOrderRequest('BUY', bestAsk, volume, 'market', liveDigits, liveSl, liveTp);
    submitOrder(
      () => placeOrder?.(request),
      buildDepthDialogDraft(request, liveSl, liveTp),
      liveCrossedQuote,
    );
  }, []);

  const handleCloseAll = useCallback(() => {
    if (!useAppStore.getState().isAuthenticated) {
      setDomError(tr('Your session has ended. Sign in again to place orders.'));
      return;
    }
    onCloseBulk?.('ALL', symbol);
  }, [onCloseBulk, symbol, setDomError, tr]);

  const rootStyle = useMemo<React.CSSProperties>(() => ({
    background: 'var(--bg-secondary)',
    fontFamily: FONT,
    fontSize: typography.fontSize,
    fontWeight: typography.bodyWeight,
    lineHeight: 1.5,
    borderRadius: 6,
  }), [typography.bodyWeight, typography.fontSize]);

  const emptyRootStyle = useMemo<React.CSSProperties>(() => ({
    ...rootStyle,
    color: C.textSecondary,
  }), [rootStyle]);

  const headingStyle = useMemo<React.CSSProperties>(() => ({
    color: 'var(--text-primary, #e2e2e8)',
    fontSize: typography.fontSize,
    fontWeight: 600,
  }), [typography.fontSize]);

  const spreadRowStyle = useMemo<React.CSSProperties>(() => ({
    height: ROW_H,
    background: 'var(--bg-tertiary)',
    borderBottom: '1px solid var(--border-primary)',
  }), [ROW_H]);

  const domVolumeInputStyle = useMemo<React.CSSProperties>(() => ({
    '--rtx-dom-vol-ch': String(resolveLotInputChars(volumeInput, 4, 10)),
    fontFamily: MONO,
  } as React.CSSProperties), [volumeInput]);

  if (!currentTick && !orderBook) {
    return (
      <div
        className="rtx-depth-of-market flex flex-col items-center justify-center h-full select-none"
        style={emptyRootStyle}
      >
        <div className="text-center">
          {depthLoading && (
            <div
              className="w-4 h-4 border-2 rounded-full animate-spin mx-auto mb-2"
              style={{ borderColor: 'var(--border-primary, #38383c)', borderTopColor: 'var(--text-secondary, #909098)' }}
            />
          )}
          {depthError || `Waiting for ${symbol} market depth...`}
        </div>
      </div>
    );
  }

  return (
    <div
      className="rtx-depth-of-market flex flex-col w-full h-full select-none overflow-hidden"
      style={rootStyle}
    >
      {/* ── Title Bar ── */}
      <div
        className="rtx-dom-titlebar flex min-h-[32px] items-center justify-between gap-2 px-3 py-1 border-b shrink-0 cursor-move"
        style={TITLEBAR_STYLE}
        onMouseDown={onDragHandleMouseDown}
      >
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="rtx-depth-of-market__heading uppercase tracking-normal shrink-0" style={headingStyle}>
            {symbol}
          </span>
          {symbolDescription && (
            <span className="rtx-dom-description text-[12px] leading-[18px] font-normal truncate" style={TITLEBAR_DESC_STYLE}>
              {tr(symbolDescription)}
            </span>
          )}
        </div>
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="rtx-dom-icon-btn rtx-dom-icon-btn--danger"
            onMouseDown={stopEventPropagation}
            title={tr("Close")}
            aria-label={tr("Close")}
          >
            {CLOSE_X_SVG}
          </button>
        </div>
      </div>

      {/* ── Top Trade Controls: SL | Volume | TP ── */}
      <div
        className="rtx-dom-params-bar flex items-center justify-between gap-3 px-3 py-1.5 border-b shrink-0"
        style={PARAMS_BAR_STYLE}
        onMouseDown={stopEventPropagation}
      >
        <div className="rtx-dom-param-group flex items-center gap-2">
          <span className="rtx-dom-stepper__label">{tr("SL")}</span>
          <div className="rtx-dom-stepper" title={tr("Stop Loss distance in points (0 = off)")}>
            <button type="button" className="rtx-dom-stepper__btn" onClick={() => setSlInput(String(Math.max(0, sl - 1)))} aria-label={tr("Decrease Stop Loss")}>−</button>
            <input
              type="number"
              value={slInput}
              min={0}
              step={1}
              onChange={e => setSlInput(e.target.value)}
              onBlur={() => setSlInput(String(sl))}
              className="rtx-dom-stepper__input"
              style={MONO_FONT_STYLE}
              aria-label={tr("Stop Loss points")}
            />
            <button type="button" className="rtx-dom-stepper__btn" onClick={() => setSlInput(String(sl + 1))} aria-label={tr("Increase Stop Loss")}>+</button>
          </div>
        </div>

        <div className="rtx-dom-param-group flex items-center gap-2">
          <span className="rtx-dom-stepper__label">{tr("Volume")}</span>
          <div className="rtx-dom-stepper rtx-dom-stepper--volume" title={tr("Order volume in lots")}>
            <button type="button" className="rtx-dom-stepper__btn" onClick={() => adjustDomVolume(-1)} aria-label={tr("Decrease volume")}>−</button>
            <input
              type="number"
              value={volumeInput}
              min={volumeConstraints.min}
              max={volumeConstraints.max}
              step={volumeConstraints.step}
              onChange={e => {
                setVolumeInput(e.target.value);
                if (domError) setDomError(null);
              }}
              onBlur={() => {
                if (parsedVolume !== null && parsedVolume > 0) {
                  setVolumeInput(parsedVolume.toFixed(volumeConstraints.precision));
                }
              }}
              className="rtx-dom-stepper__input rtx-dom-stepper__input--volume"
              style={domVolumeInputStyle}
              aria-label={tr("Order volume in lots")}
            />
            <button type="button" className="rtx-dom-stepper__btn" onClick={() => adjustDomVolume(1)} aria-label={tr("Increase volume")}>+</button>
          </div>
        </div>

        <div className="rtx-dom-param-group flex items-center gap-2">
          <span className="rtx-dom-stepper__label">{tr("TP")}</span>
          <div className="rtx-dom-stepper" title={tr("Take Profit distance in points (0 = off)")}>
            <button type="button" className="rtx-dom-stepper__btn" onClick={() => setTpInput(String(Math.max(0, tp - 1)))} aria-label={tr("Decrease Take Profit")}>−</button>
            <input
              type="number"
              value={tpInput}
              min={0}
              step={1}
              onChange={e => setTpInput(e.target.value)}
              onBlur={() => setTpInput(String(tp))}
              className="rtx-dom-stepper__input"
              style={MONO_FONT_STYLE}
              aria-label={tr("Take Profit points")}
            />
            <button type="button" className="rtx-dom-stepper__btn" onClick={() => setTpInput(String(tp + 1))} aria-label={tr("Increase Take Profit")}>+</button>
          </div>
        </div>
      </div>

      {/* ── Toolbar (Functional) ── */}
      <DOMToolbar
        chartMode={chartMode}
        crosshair={crosshair}
        onChartModeChange={setChartMode}
        onToggleCrosshair={handleToggleCrosshair}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
      />

      {/* ── Main Content: Tick Chart + DOM Table ── */}
      <div ref={mainContentRef} className="flex flex-1 min-h-0 overflow-hidden">

        {/* ── Left: Tick Chart ── */}
        <div className="flex-[51] h-full border-r min-w-0 relative" style={LEFT_CHART_PANEL_STYLE}>
          <TickChart
            symbol={symbol}
            sessionScopeKey={sessionScopeKey}
            currentTick={currentTick}
            width={250}
            height={mainContentHeight}
            chartMode={chartMode}
            crosshair={crosshair}
            zoomLevel={zoomLevel}
            typography={typography}
            digits={digits}
          />
        </div>

        {/* ── Right: DOM Table ── */}
        <div className="flex-[49] flex flex-col min-w-[232px] overflow-hidden">
          {/* Scrollable Price Levels (sticky column headers inside so vertical rules align 1:1 with scrollbar) */}
          <div className="rtx-dom-ladder-scroll flex-1 overflow-y-auto overflow-x-hidden" style={LADDER_SCROLL_STYLE}>
            {/* Column Headers */}
            <div
              className="rtx-depth-of-market__columns grid sticky top-0 z-[2] border-b"
              style={LADDER_HEADER_ROW_STYLE}
            >
              <div
                className="flex items-center justify-end px-2 border-r uppercase whitespace-nowrap"
                style={LADDER_HEADER_COL_STYLE}
                title={depthLevels.synthetic ? tr("No depth feed for this symbol — showing a price ladder around the live quote") : undefined}
              >
                {tr("Volume")}</div>
              <div className="flex items-center justify-end px-2 border-r uppercase whitespace-nowrap" style={LADDER_HEADER_COL_STYLE}>
                {tr("Price")}</div>
              <div className="flex items-center justify-end px-2 uppercase whitespace-nowrap" style={LADDER_HEADER_LAST_COL_STYLE}>
                {tr("Trade")}</div>
            </div>
            {depthLevels.asks.length === 0 && depthLevels.bids.length === 0 && (
              <div
                className="flex items-center justify-center px-3 text-center text-[13px] leading-[20px] font-normal"
                style={{ height: `calc(100% - ${effectiveHeaderH}px)`, color: 'var(--text-tertiary, #5c5c64)' }}
              >
                {depthLoading ? tr("Loading market depth...") : depthError || tr("No market depth available")}
              </div>
            )}
            {/* ── ASK (Sell) rows ── */}
            <DepthLadderSide
              side="SELL"
              levels={depthLevels.asks}
              digits={digits}
              rowHeight={ROW_H}
              fontSize={typography.fontSize}
              ownLevelMap={ownLevelMap}
              onOrder={handleLadderRowOrder}
            />

            {/* ── Spread row ── */}
            {(bestBid > 0 || bestAsk > 0) && (
              <div
                className="rtx-depth-of-market__row rtx-dom-spread flex items-center justify-center gap-1.5"
                style={spreadRowStyle}
              >
                <span className="rtx-dom-spread__label uppercase" style={SPREAD_LABEL_STYLE}>
                  {tr("Spread")}</span>
                <span className="rtx-dom-spread__badge uppercase" style={MONO_FONT_STYLE}>
                  {isCrossedQuote
                    ? tr("Crossed")
                    : digits === null
                      ? String(Number((bestAsk - bestBid).toFixed(8)))
                      : `${((bestAsk - bestBid) * Math.pow(10, digits)).toFixed(1)} ${tr("pts")}`}
                </span>
              </div>
            )}

            {/* ── BID (Buy) rows ── */}
            <DepthLadderSide
              side="BUY"
              levels={depthLevels.bids}
              digits={digits}
              rowHeight={ROW_H}
              fontSize={typography.fontSize}
              ownLevelMap={ownLevelMap}
              onOrder={handleLadderRowOrder}
            />
          </div>
        </div>
      </div>

      {(domError || isCrossedQuote) && (
        <div
          role="alert"
          className="px-3 py-1 text-[11px] leading-[15px] text-red-400 bg-red-950/35 border-t border-red-500/30 shrink-0"
        >
          {domError || tr('Crossed quote — live Bid exceeds Ask; order entry is paused.')}
        </div>
      )}

      {/* ── Sell / Close / Buy Buttons ── */}
      <div className="rtx-dom-exec-footer flex items-center shrink-0" style={EXEC_FOOTER_STYLE}>
        <button
          type="button"
          onClick={handleMarketSell}
          onMouseDown={stopEventPropagation}
          className="rtx-dom-exec-btn rtx-dom-exec-btn--sell"
          title={tr("Sell {{value0}} at market", { value0: (isVolumeValid ? volume : 0).toFixed(volumeConstraints.precision) })}
        >
          <span className="rtx-dom-exec-btn__caption">{tr("Sell")}</span>
          <span className="rtx-dom-exec-btn__price">{bestBid > 0 ? formatPrice(bestBid, digits ?? undefined) : '—'}</span>
        </button>
        <button
          type="button"
          onClick={handleCloseAll}
          onMouseDown={stopEventPropagation}
          className="rtx-dom-exec-btn rtx-dom-exec-btn--flat"
          title={tr("Close all {{value0}} positions", { value0: symbol })}
        >
          <span className="rtx-dom-exec-btn__caption">{tr("Close All")}</span>
          <span className="rtx-dom-exec-btn__price rtx-dom-exec-btn__symbol">{symbol}</span>
        </button>
        <button
          type="button"
          onClick={handleMarketBuy}
          onMouseDown={stopEventPropagation}
          className="rtx-dom-exec-btn rtx-dom-exec-btn--buy"
          title={tr("Buy {{value0}} at market", { value0: (isVolumeValid ? volume : 0).toFixed(volumeConstraints.precision) })}
        >
          <span className="rtx-dom-exec-btn__caption">{tr("Buy")}</span>
          <span className="rtx-dom-exec-btn__price">{bestAsk > 0 ? formatPrice(bestAsk, digits ?? undefined) : '—'}</span>
        </button>
      </div>
    </div>
  );
};
