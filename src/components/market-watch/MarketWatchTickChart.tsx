import { type CSSProperties, type MouseEvent, type WheelEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  buildChartTheme,
  isLightChartBackground,
} from '../../features/trading-chart/presentation/chartTheme';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import { formatBrokerServerDate, formatBrokerServerTime } from '../../services/brokerServerClock';
import {
  getShortcutEventTarget,
  isShortcutInput,
  isShortcutLocalScope,
  isShortcutOverlay,
  shouldIgnoreShortcutEvent,
} from '../../services/keyboardShortcutManager';
import {
  getChartDirectionalQuoteColors,
  getEffectiveChartColors,
  useChartSettingsStore,
  type ChartProperties,
} from '../../store/useChartSettingsStore';
import { type Tick, useMarketDataStore } from '../../store/useMarketDataStore';
import { RTX_ADVANCED_VIEW_CHANGE_EVENT } from '../../utils/advancedViewRootClasses';
import { getCanonicalTickTimestamp } from '../../utils/liveTickSemantics';
import {
  loadMarketWatchTickChartOptions,
  saveMarketWatchTickChartOptions,
  type MarketWatchTickChartOptions,
} from '../../utils/marketWatchView';
import {
  CHART_GRID_DASH_PATTERN_CSS_PX,
  CHART_GRID_STROKE_CSS_PX,
  FINE_CHART_GRID_CELL_SIZE_PX,
  FINE_CHART_GRID_DASH_PATTERN_CSS_PX,
  FINE_CHART_GRID_OPACITY,
  FINE_CHART_GRID_STROKE_CSS_PX,
  getFineGridHorizontalPositions,
  getSquareGridLinePositions,
  SQUARE_CHART_GRID_CELL_SIZE_PX,
} from '../../utils/squareChartGridPrimitive';
import { ContextMenu, type ContextMenuItemConfig } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import { readMarketWatchSymbolSpecification } from './marketWatchSymbolDetailsModel';
import './market-watch-views.css';

import {
  buildTickChartCrosshair,
  buildTickChartGeometry,
  MARKET_WATCH_TICK_CHART_LIMIT,
  type TickChartGeometry,
  type TickChartPoint,
} from './tickChartGeometry';
import { useMarketWatchTickHistory } from './useMarketWatchTickHistory';

const EMPTY_TICKS: readonly Tick[] = Object.freeze([]);
const EMPTY_SOURCES: readonly unknown[] = Object.freeze([]);
/** Layout used until the container reports its size (and in non-layout test DOMs). */
const FALLBACK_SIZE = { width: 320, height: 240, fontSize: 12 };
const AXIS_FONT_OFFSET_PX = 2;
const MINIMUM_AXIS_FONT_PX = 10;

export interface MarketWatchTickChartProps {
  symbol: string;
  className?: string;
  /** Catalogue rows for the symbol, most authoritative first; they supply broker digits. */
  instrumentSources?: readonly unknown[];
  /** Broker/account scope that owns the tick history request; null skips it. */
  historyScopeKey?: string | null;
  /** Whether `New Order` is enabled for the symbol in the context menu. */
  canTrade?: boolean;
  /** Whether `Chart Window` is enabled for the symbol in the context menu. */
  canOpenChart?: boolean;
}

const normalizeSymbol = (value: string): string => value.trim().toUpperCase();

const toChartPoint = (tick: Tick): TickChartPoint | null => {
  const timestamp = getCanonicalTickTimestamp(tick);
  if (
    timestamp === null
    || !Number.isFinite(tick.bid) || tick.bid <= 0
    || !Number.isFinite(tick.ask) || tick.ask <= 0
  ) {
    return null;
  }
  const last = typeof tick.last === 'number' && Number.isFinite(tick.last) && tick.last > 0
    ? tick.last
    : undefined;
  return last !== undefined
    ? { timestamp, bid: tick.bid, ask: tick.ask, last }
    : { timestamp, bid: tick.bid, ask: tick.ask };
};

const formatServerTime = (epochMs: number): string => formatBrokerServerTime(epochMs).time;
const formatServerDate = (epochMs: number): string => formatBrokerServerDate(epochMs);

/** Axis text follows the user's interface size, a step smaller like MT5. */
const readAxisFontSize = (): number => {
  const uiSize = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue('--rtx-ui-font-size'),
  );
  return Number.isFinite(uiSize)
    ? Math.max(MINIMUM_AXIS_FONT_PX, uiSize - AXIS_FONT_OFFSET_PX)
    : FALLBACK_SIZE.fontSize;
};

const readIsLightSkin = (): boolean => {
  if (typeof document === 'undefined') return false;
  const root = document.documentElement;
  return root.classList.contains('rtx-skin-untitled-light') || root.classList.contains('theme-light');
};

const readThemeAppearanceSignature = (): string => {
  if (typeof document === 'undefined') return '';
  const root = document.documentElement;
  return [
    root.getAttribute('data-rtx-theme-configured') ?? '',
    root.getAttribute('data-rtx-theme-preset') ?? '',
    root.getAttribute('data-rtx-preset') ?? '',
    root.getAttribute('data-rtx-contrast') ?? '',
    root.style.getPropertyValue('--rtx-theme-chart-bg'),
    root.style.getPropertyValue('--rtx-theme-chart-fg'),
    root.style.getPropertyValue('--rtx-theme-chart-grid'),
  ].join('|');
};

interface TickChartGridLayout {
  bounds: { left: number; right: number; top: number; bottom: number };
  horizontalPositions: number[];
  verticalPositions: number[];
  strokeWidth: number;
  strokeOpacity?: number;
  strokeDasharray?: string;
  shapeRendering: 'crispEdges' | 'auto';
}

const buildTickChartGridLayout = (
  geometry: TickChartGeometry,
  gridType: ChartProperties['gridType'],
  gridLineStyle: ChartProperties['gridLineStyle'],
): TickChartGridLayout => {
  const { plot } = geometry;
  const plotWidth = plot.right - plot.left;
  const plotHeight = plot.bottom - plot.top;
  const bounds = {
    left: plotWidth >= 2 ? Math.ceil(plot.left) : plot.left,
    right: plotWidth >= 2 ? Math.floor(plot.right) : plot.right,
    top: plotHeight >= 2 ? Math.ceil(plot.top) : plot.top,
    bottom: plotHeight >= 2 ? Math.floor(plot.bottom) : plot.bottom,
  };
  const dashed = gridLineStyle !== 'solid';

  if (gridType === 'scale') {
    return {
      bounds,
      horizontalPositions: geometry.priceTicks.map(tick => tick.y),
      verticalPositions: geometry.timeTicks.slice(1).map(tick => tick.x),
      strokeWidth: 1,
      strokeDasharray: dashed ? '2 2' : undefined,
      shapeRendering: 'crispEdges',
    };
  }

  if (gridType === 'square') {
    return {
      bounds,
      horizontalPositions: getSquareGridLinePositions(plotHeight, SQUARE_CHART_GRID_CELL_SIZE_PX)
        .map(offset => plot.top + offset),
      verticalPositions: getSquareGridLinePositions(plotWidth, SQUARE_CHART_GRID_CELL_SIZE_PX)
        .map(offset => plot.left + offset),
      strokeWidth: CHART_GRID_STROKE_CSS_PX,
      strokeDasharray: dashed
        ? `${CHART_GRID_DASH_PATTERN_CSS_PX[0]} ${CHART_GRID_DASH_PATTERN_CSS_PX[1]}`
        : undefined,
      shapeRendering: 'auto',
    };
  }

  // Fine ('mt5') grid matches TradingChart's bottom-anchored 32px dotted lattice.
  return {
    bounds,
    horizontalPositions: getFineGridHorizontalPositions(plotHeight)
      .filter(position => position < plotHeight - 1)
      .map(position => plot.top + position),
    verticalPositions: getSquareGridLinePositions(plotWidth, FINE_CHART_GRID_CELL_SIZE_PX)
      .map(offset => plot.left + offset),
    strokeWidth: FINE_CHART_GRID_STROKE_CSS_PX,
    strokeOpacity: dashed ? FINE_CHART_GRID_OPACITY : undefined,
    strokeDasharray: dashed
      ? `${FINE_CHART_GRID_DASH_PATTERN_CSS_PX[0]} ${FINE_CHART_GRID_DASH_PATTERN_CSS_PX[1]}`
      : undefined,
    shapeRendering: 'crispEdges',
  };
};

const useChartSize = () => {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState(FALLBACK_SIZE);

  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      if (width <= 0 || height <= 0) return;
      const fontSize = readAxisFontSize();
      setSize((current) => (
        current.width === width && current.height === height && current.fontSize === fontSize
          ? current
          : { width, height, fontSize }
      ));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return [setElement, size] as const;
};

/**
 * MT5 Market Watch "Ticks" view: Bid and Ask step lines for the latest ticks,
 * on a broker-digit price axis and a broker-server-time axis. Recent backend
 * history precedes the ticks received in this session.
 */
export function MarketWatchTickChart({
  symbol,
  className = '',
  instrumentSources = EMPTY_SOURCES,
  historyScopeKey = null,
  canTrade = true,
  canOpenChart = true,
}: MarketWatchTickChartProps) {
  const tr = useUiTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const sectionRef = useRef<HTMLElement | null>(null);
  const normalizedSymbol = normalizeSymbol(symbol);
  const [setCanvas, size] = useChartSize();
  const [isLightSkin, setIsLightSkin] = useState(readIsLightSkin);
  const [themeAppearanceSignature, setThemeAppearanceSignature] = useState(readThemeAppearanceSignature);
  const chartCandleProperties = useChartSettingsStore((state) => (
    state.symbolProperties[symbol]
    || (normalizedSymbol ? state.symbolProperties[normalizedSymbol] : undefined)
    || (state.activeColorSymbol ? state.symbolProperties[state.activeColorSymbol] : undefined)
    || state.globalProperties
  ));
  const { upColor, downColor } = getChartDirectionalQuoteColors(chartCandleProperties, {
    isAdvancedUntitledLight: isLightSkin,
  });
  const chartColors = useMemo(
    () => {
      void themeAppearanceSignature;
      return getEffectiveChartColors(chartCandleProperties, { isAdvancedUntitledLight: isLightSkin });
    },
    [chartCandleProperties, isLightSkin, themeAppearanceSignature],
  );
  const useEnterpriseLightChartPalette = isLightSkin
    && (chartCandleProperties.colorScheme !== 'Custom' || isLightChartBackground(chartColors.background));
  const chartTheme = useMemo(
    () => buildChartTheme(
      chartColors,
      true,
      useEnterpriseLightChartPalette,
      chartCandleProperties.gridLineStyle,
      chartCandleProperties.gridType,
      chartCandleProperties.colorScheme,
    ),
    [
      chartCandleProperties.colorScheme,
      chartCandleProperties.gridLineStyle,
      chartCandleProperties.gridType,
      chartColors,
      useEnterpriseLightChartPalette,
    ],
  );
  const [options, setOptions] = useState<MarketWatchTickChartOptions>(() => loadMarketWatchTickChartOptions());
  const [scrollPause, setScrollPause] = useState<{
    symbol: string;
    anchorTimestamp: number | null;
    panOffset: number;
  } | null>(null);
  const [hoverState, setHoverState] = useState<{
    symbol: string;
    pointer: { x: number; y: number };
  } | null>(null);
  const pointer = hoverState?.symbol === normalizedSymbol ? hoverState.pointer : null;
  const tickBuffer = useMarketDataStore(state => (
    state.symbolData[normalizedSymbol]?.tickBuffer ?? EMPTY_TICKS
  ));
  // The store appends to tickBuffer in place, so identity alone no longer
  // signals new ticks; the revision counter does.
  const tickBufferRevision = useMarketDataStore(state => (
    state.symbolData[normalizedSymbol]?.tickBufferRevision ?? 0
  ));
  const history = useMarketWatchTickHistory(normalizedSymbol, historyScopeKey);
  const digits = useMemo(
    () => readMarketWatchSymbolSpecification(...instrumentSources).digits,
    [instrumentSources],
  );
  const points = useMemo(() => {
    const live = tickBuffer
      .slice(-MARKET_WATCH_TICK_CHART_LIMIT)
      .map(toChartPoint)
      .filter((point): point is TickChartPoint => point !== null);
    const firstLiveTime = live[0]?.timestamp ?? Number.POSITIVE_INFINITY;
    const earlier = history.filter(point => point.timestamp < firstLiveTime);
    return [...earlier, ...live].slice(-MARKET_WATCH_TICK_CHART_LIMIT);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revision signals in-place appends
  }, [history, tickBuffer, tickBufferRevision]);

  useEffect(() => {
    saveMarketWatchTickChartOptions(options);
  }, [options]);

  useEffect(() => {
    const root = document.documentElement;
    const syncAppearance = () => {
      setIsLightSkin(readIsLightSkin());
      setThemeAppearanceSignature(readThemeAppearanceSignature());
    };
    const handleAdvancedViewChange = (event: Event) => {
      const detail = (event as CustomEvent<{ isAdvancedUntitledLight?: boolean }>).detail;
      if (typeof detail?.isAdvancedUntitledLight === 'boolean') {
        setIsLightSkin(detail.isAdvancedUntitledLight);
        setThemeAppearanceSignature(readThemeAppearanceSignature());
        return;
      }
      syncAppearance();
    };
    syncAppearance();
    const observer = new MutationObserver(syncAppearance);
    observer.observe(root, {
      attributes: true,
      attributeFilter: [
        'class',
        'style',
        'data-rtx-theme-configured',
        'data-rtx-theme-preset',
        'data-rtx-preset',
        'data-rtx-contrast',
      ],
    });
    window.addEventListener(RTX_ADVANCED_VIEW_CHANGE_EVENT, handleAdvancedViewChange);
    return () => {
      observer.disconnect();
      window.removeEventListener(RTX_ADVANCED_VIEW_CHANGE_EVENT, handleAdvancedViewChange);
    };
  }, []);

  const displayedPoints = useMemo(() => {
    if (options.autoScroll || points.length === 0) return points;
    const activePause = scrollPause?.symbol === normalizedSymbol ? scrollPause : null;
    const anchored = activePause?.anchorTimestamp != null
      ? points.filter(point => point.timestamp <= activePause.anchorTimestamp!)
      : points;
    const base = anchored.length > 0 ? anchored : points;
    const panOffset = activePause?.panOffset ?? 0;
    if (panOffset <= 0) return base;
    return base.slice(0, Math.max(1, base.length - panOffset));
  }, [normalizedSymbol, options.autoScroll, points, scrollPause]);

  const geometry = useMemo(() => buildTickChartGeometry(displayedPoints, {
    ...size,
    digits,
    formatDate: formatServerDate,
    formatTime: formatServerTime,
  }), [digits, displayedPoints, size]);
  const gridLayout = useMemo(() => (
    geometry
      ? buildTickChartGridLayout(
        geometry,
        chartCandleProperties.gridType,
        chartCandleProperties.gridLineStyle,
      )
      : null
  ), [chartCandleProperties.gridLineStyle, chartCandleProperties.gridType, geometry]);
  const crosshair = useMemo(() => (
    options.crosshair && geometry
      ? buildTickChartCrosshair(geometry, pointer, {
        fontSize: size.fontSize,
        digits,
        formatDate: formatServerDate,
        formatTime: formatServerTime,
      })
      : null
  ), [digits, geometry, options.crosshair, pointer, size.fontSize]);

  const toggleAutoScroll = useCallback(() => {
    setOptions((current) => {
      const nextAutoScroll = !current.autoScroll;
      if (!nextAutoScroll) {
        setScrollPause({
          symbol: normalizedSymbol,
          anchorTimestamp: points.at(-1)?.timestamp ?? null,
          panOffset: 0,
        });
      } else {
        setScrollPause(null);
      }
      return { ...current, autoScroll: nextAutoScroll };
    });
  }, [normalizedSymbol, points]);

  const toggleCrosshair = useCallback(() => {
    setOptions(current => ({ ...current, crosshair: !current.crosshair }));
  }, []);

  const toggleBidLine = useCallback(() => {
    setOptions(current => ({ ...current, bidLine: !current.bidLine }));
  }, []);

  const toggleAskLine = useCallback(() => {
    setOptions(current => ({ ...current, askLine: !current.askLine }));
  }, []);

  const toggleLastLine = useCallback(() => {
    setOptions(current => ({ ...current, lastLine: !current.lastLine }));
  }, []);

  const toggleGrid = useCallback(() => {
    setOptions(current => ({ ...current, grid: !current.grid }));
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        shouldIgnoreShortcutEvent(event)
        || isShortcutInput(event)
        || isShortcutLocalScope(event)
        || isShortcutOverlay(event)
        || event.ctrlKey
        || event.altKey
        || event.shiftKey
        || event.metaKey
      ) {
        return;
      }
      const section = sectionRef.current;
      if (!section) return;
      const marketWatchOwner = section.closest('.rtx-market-watch');
      const target = getShortcutEventTarget(event);
      if (marketWatchOwner) {
        if (!target || !marketWatchOwner.contains(target)) return;
      } else if (
        target
        && target !== document.body
        && target !== document.documentElement
        && !section.contains(target)
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        toggleAutoScroll();
      } else if (key === 'c') {
        event.preventDefault();
        toggleCrosshair();
      } else if (key === 'b') {
        event.preventDefault();
        toggleBidLine();
      } else if (key === 'a') {
        event.preventDefault();
        toggleAskLine();
      } else if (key === 'l') {
        event.preventDefault();
        toggleLastLine();
      } else if (key === 'g') {
        event.preventDefault();
        toggleGrid();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    toggleAskLine,
    toggleAutoScroll,
    toggleBidLine,
    toggleCrosshair,
    toggleGrid,
    toggleLastLine,
  ]);

  const handleMouseMove = useCallback((event: MouseEvent<SVGSVGElement>) => {
    if (!geometry) {
      setHoverState(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const scaleX = rect.width > 0 ? size.width / rect.width : 1;
    const scaleY = rect.height > 0 ? size.height / rect.height : 1;
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;
    if (
      x < geometry.plot.left
      || x > geometry.plot.right
      || y < geometry.plot.top
      || y > geometry.plot.bottom
    ) {
      setHoverState((current) => (current === null ? null : null));
      return;
    }
    setHoverState({ symbol: normalizedSymbol, pointer: { x, y } });
  }, [geometry, normalizedSymbol, size.height, size.width]);

  const handleMouseLeave = useCallback(() => {
    setHoverState(null);
  }, []);

  const handleWheel = useCallback((event: WheelEvent<SVGSVGElement>) => {
    if (options.autoScroll || points.length <= 1) return;
    const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX;
    if (delta === 0) return;
    const step = delta > 0 ? 5 : -5;
    setScrollPause((current) => {
      const anchorTimestamp = current?.symbol === normalizedSymbol && current.anchorTimestamp != null
        ? current.anchorTimestamp
        : points.at(-1)?.timestamp ?? null;
      const currentOffset = current?.symbol === normalizedSymbol ? current.panOffset : 0;
      const maxOffset = Math.max(0, points.length - 1);
      return {
        symbol: normalizedSymbol,
        anchorTimestamp,
        panOffset: Math.min(maxOffset, Math.max(0, currentOffset + step)),
      };
    });
  }, [normalizedSymbol, options.autoScroll, points]);

  const contextMenuItems = useMemo<ContextMenuItemConfig[]>(() => [
    {
      label: 'New Order',
      icon: <Icon name="new-order" size="xs" />,
      shortcut: 'F9',
      disabled: !canTrade || !normalizedSymbol,
      action: () => {
        if (!canTrade || !normalizedSymbol) return;
        window.dispatchEvent(new CustomEvent('openOrderDialog', { detail: { symbol: normalizedSymbol } }));
      },
    },
    {
      label: 'Chart Window',
      icon: <Icon name="new-chart" size="xs" />,
      disabled: !canOpenChart || !normalizedSymbol,
      action: () => {
        if (!canOpenChart || !normalizedSymbol) return;
        window.dispatchEvent(new CustomEvent('openChart', { detail: { symbol: normalizedSymbol, newWindow: true } }));
      },
    },
    { divider: true },
    {
      label: 'Auto Scroll',
      checked: options.autoScroll,
      shortcut: 'S',
      action: toggleAutoScroll,
    },
    {
      label: 'Crosshair',
      checked: options.crosshair,
      shortcut: 'C',
      action: toggleCrosshair,
    },
    {
      label: 'Bid Line',
      checked: options.bidLine,
      shortcut: 'B',
      action: toggleBidLine,
    },
    {
      label: 'Ask Line',
      checked: options.askLine,
      shortcut: 'A',
      action: toggleAskLine,
    },
    {
      label: 'Last Line',
      checked: options.lastLine,
      shortcut: 'L',
      action: toggleLastLine,
    },
    {
      label: 'Grid',
      checked: options.grid,
      shortcut: 'G',
      action: toggleGrid,
    },
  ], [
    canOpenChart,
    canTrade,
    normalizedSymbol,
    options.askLine,
    options.autoScroll,
    options.bidLine,
    options.crosshair,
    options.grid,
    options.lastLine,
    toggleAskLine,
    toggleAutoScroll,
    toggleBidLine,
    toggleCrosshair,
    toggleGrid,
    toggleLastLine,
  ]);

  const chartName = normalizedSymbol || tr('Selected symbol');
  const rootClassName = ['rtx-market-tick-chart', className].filter(Boolean).join(' ');
  const tagLeadPx = Math.max(0, geometry ? geometry.tickLength - 1 : 0);
  const visibleTags = geometry
    ? ([
      options.askLine ? ['ask', geometry.askTag] as const : null,
      options.bidLine ? ['bid', geometry.bidTag] as const : null,
      options.lastLine && geometry.lastTag ? ['last', geometry.lastTag] as const : null,
    ]).filter((entry): entry is readonly ['ask' | 'bid' | 'last', typeof geometry.askTag] => entry !== null)
    : [];

  return (
    <section
      ref={sectionRef}
      className={rootClassName}
      aria-label={chartName}
      data-auto-scroll={options.autoScroll}
      data-crosshair={options.crosshair}
      data-grid={options.grid}
      style={{
        '--rtx-tick-chart-bid': upColor,
        '--rtx-tick-chart-ask': downColor,
        '--rtx-tick-chart-plot': chartTheme.background,
        '--rtx-tick-chart-grid': chartTheme.gridHorizontal,
        '--rtx-tick-chart-grid-vertical': chartTheme.gridVertical,
        '--rtx-tick-chart-grid-horizontal': chartTheme.gridHorizontal,
        '--rtx-tick-chart-text': chartTheme.axisText,
        '--rtx-tick-chart-frame': chartTheme.axisText,
      } as CSSProperties}
    >
      <ContextMenu
        items={contextMenuItems}
        variant={isLightSkin ? 'mt5-light' : 'mt5-dark'}
        density="compact"
      >
        <div
          ref={setCanvas}
          className="rtx-market-tick-chart__canvas"
          tabIndex={0}
          onMouseDown={(event) => event.currentTarget.focus()}
          onContextMenu={(event) => event.currentTarget.focus()}
        >
          {geometry ? (
            <svg
              width={size.width}
              height={size.height}
              viewBox={`0 0 ${size.width} ${size.height}`}
              role="img"
              aria-labelledby={`${titleId} ${descriptionId}`}
              data-tick-count={geometry.visibleCount}
              data-cursor={crosshair ? 'crosshair' : 'default'}
              style={{ fontSize: size.fontSize }}
              onMouseMove={handleMouseMove}
              onMouseLeave={handleMouseLeave}
              onWheel={handleWheel}
            >
              <title id={titleId}>{chartName}</title>
              <desc id={descriptionId}>
                {tr('{{value0}} live tick chart with {{value1}} recent broker quotes. Bid {{value2}}, Ask {{value3}}.', {
                  value0: chartName,
                  value1: geometry.visibleCount,
                  value2: geometry.bidTag.label,
                  value3: geometry.askTag.label,
                })}
              </desc>
              <rect
                className="rtx-market-tick-chart__plot"
                data-testid="market-tick-plot"
                x={geometry.plot.left}
                y={geometry.plot.top}
                width={geometry.plot.right - geometry.plot.left}
                height={geometry.plot.bottom - geometry.plot.top}
                onMouseLeave={handleMouseLeave}
              />
              {options.grid && gridLayout && (
                <g
                  className="rtx-market-tick-chart__grid"
                  data-testid="market-tick-grid"
                  data-grid-type={chartCandleProperties.gridType}
                  data-grid-style={chartCandleProperties.gridLineStyle}
                  aria-hidden="true"
                  strokeWidth={gridLayout.strokeWidth}
                  strokeOpacity={gridLayout.strokeOpacity}
                  strokeDasharray={gridLayout.strokeDasharray}
                  shapeRendering={gridLayout.shapeRendering}
                >
                  {gridLayout.horizontalPositions.map(y => (
                    <line
                      key={`h-${y}`}
                      className="rtx-market-tick-chart__grid-line rtx-market-tick-chart__grid-line--horizontal"
                      data-axis="horizontal"
                      stroke={chartTheme.gridHorizontal}
                      x1={gridLayout.bounds.left}
                      x2={gridLayout.bounds.right}
                      y1={y}
                      y2={y}
                    />
                  ))}
                  {gridLayout.verticalPositions.map(x => (
                    <line
                      key={`v-${x}`}
                      className="rtx-market-tick-chart__grid-line rtx-market-tick-chart__grid-line--vertical"
                      data-axis="vertical"
                      stroke={chartTheme.gridVertical}
                      x1={x}
                      x2={x}
                      y1={gridLayout.bounds.top}
                      y2={gridLayout.bounds.bottom}
                    />
                  ))}
                </g>
              )}
              <g className="rtx-market-tick-chart__separators" aria-hidden="true">
                {geometry.separators.map(x => (
                  <line key={x} x1={x} x2={x} y1={geometry.plot.top} y2={geometry.plot.bottom} />
                ))}
              </g>
              {options.askLine && (
                <path data-testid="market-tick-ask-line" className="rtx-market-tick-chart__line rtx-market-tick-chart__line--ask" d={geometry.askPath} />
              )}
              {options.bidLine && (
                <path data-testid="market-tick-bid-line" className="rtx-market-tick-chart__line rtx-market-tick-chart__line--bid" d={geometry.bidPath} />
              )}
              {options.lastLine && geometry.lastPath && (
                <path data-testid="market-tick-last-line" className="rtx-market-tick-chart__line rtx-market-tick-chart__line--last" d={geometry.lastPath} />
              )}
              {crosshair && (
                <g className="rtx-market-tick-chart__crosshair" data-testid="market-tick-crosshair" aria-hidden="true">
                  <line
                    data-testid="market-tick-crosshair-x"
                    x1={crosshair.x}
                    x2={crosshair.x}
                    y1={geometry.plot.top}
                    y2={geometry.plot.bottom}
                  />
                  <line
                    data-testid="market-tick-crosshair-y"
                    x1={geometry.plot.left}
                    x2={geometry.plot.right}
                    y1={crosshair.y}
                    y2={crosshair.y}
                  />
                  <g className="rtx-market-tick-chart__quote-pill" data-testid="market-tick-crosshair-pill">
                    <rect
                      x={crosshair.quotePill.x}
                      y={crosshair.quotePill.y}
                      width={crosshair.quotePill.width}
                      height={crosshair.quotePill.height}
                    />
                    <text
                      x={crosshair.quotePill.x + crosshair.quotePill.width / 2}
                      y={crosshair.quotePill.y + crosshair.quotePill.height / 2 + size.fontSize * 0.35}
                      textAnchor="middle"
                    >
                      {crosshair.quotePill.label}
                    </text>
                  </g>
                </g>
              )}
              <rect
                className="rtx-market-tick-chart__frame"
                x={geometry.plot.left}
                y={geometry.plot.top}
                width={geometry.plot.right - geometry.plot.left}
                height={geometry.plot.bottom - geometry.plot.top}
              />
              <text className="rtx-market-tick-chart__symbol" x={geometry.plot.left + 4} y={geometry.plot.top + size.fontSize + 3}>
                {chartName}
              </text>
              <g className="rtx-market-tick-chart__axis" aria-hidden="true">
                {geometry.priceTicks
                  .filter(tick => tick.y > geometry.plot.top + size.fontSize / 2 && tick.y < geometry.plot.bottom - size.fontSize / 2)
                  .map(tick => (
                    <g key={`price-label-${tick.label}`}>
                      <line x1={geometry.plot.right} x2={geometry.plot.right + geometry.tickLength} y1={tick.y} y2={tick.y} />
                      <text x={geometry.plot.right + geometry.tickLength + 3} y={tick.y + size.fontSize * 0.35}>{tick.label}</text>
                    </g>
                  ))}
                {geometry.timeTicks.map(tick => (
                  <g key={`time-label-${tick.x}`}>
                    <line x1={tick.x} x2={tick.x} y1={geometry.plot.bottom} y2={geometry.plot.bottom + geometry.tickLength} />
                    <text x={tick.x + 2} y={geometry.plot.bottom + geometry.tickLength + size.fontSize}>{tick.label}</text>
                  </g>
                ))}
              </g>
              {visibleTags.map(([side, tag]) => (
                <g key={side} className={`rtx-market-tick-chart__tag rtx-market-tick-chart__tag--${side}`} data-testid={`market-tick-${side}-tag`}>
                  <line
                    x1={geometry.plot.right}
                    x2={geometry.plot.right + tagLeadPx}
                    y1={tag.y}
                    y2={tag.y}
                  />
                  <rect
                    x={geometry.plot.right + tagLeadPx}
                    y={tag.y - geometry.tagHeight / 2}
                    width={Math.max(0, geometry.axisWidth - tagLeadPx)}
                    height={geometry.tagHeight}
                  />
                  <text x={geometry.plot.right + geometry.tickLength + 3} y={tag.y + size.fontSize * 0.35}>{tag.label}</text>
                </g>
              ))}
              {crosshair && (
                <>
                  <g
                    className="rtx-market-tick-chart__tag rtx-market-tick-chart__tag--crosshair"
                    data-testid="market-tick-crosshair-price-tag"
                    aria-hidden="true"
                  >
                    <line
                      x1={geometry.plot.right}
                      x2={geometry.plot.right + tagLeadPx}
                      y1={crosshair.priceTag.y}
                      y2={crosshair.priceTag.y}
                    />
                    <rect
                      x={geometry.plot.right + tagLeadPx}
                      y={crosshair.priceTag.y - geometry.tagHeight / 2}
                      width={Math.max(0, geometry.axisWidth - tagLeadPx)}
                      height={geometry.tagHeight}
                    />
                    <text
                      x={geometry.plot.right + geometry.tickLength + 3}
                      y={crosshair.priceTag.y + size.fontSize * 0.35}
                    >
                      {crosshair.priceTag.label}
                    </text>
                  </g>
                  <g
                    className="rtx-market-tick-chart__tag rtx-market-tick-chart__tag--crosshair"
                    data-testid="market-tick-crosshair-time-tag"
                    aria-hidden="true"
                  >
                    <rect
                      x={crosshair.timeTag.x}
                      y={crosshair.timeTag.y}
                      width={crosshair.timeTag.width}
                      height={crosshair.timeTag.height}
                    />
                    <text
                      x={crosshair.timeTag.x + crosshair.timeTag.width / 2}
                      y={crosshair.timeTag.y + crosshair.timeTag.height / 2 + size.fontSize * 0.35}
                      textAnchor="middle"
                    >
                      {crosshair.timeTag.label}
                    </text>
                  </g>
                </>
              )}
            </svg>
          ) : (
            <div className="rtx-market-tick-chart__empty" role="status">
              <strong>{tr('Waiting for live ticks')}</strong>
              <span>{tr('The chart will appear when the broker publishes a quote for {{value0}}.', { value0: chartName })}</span>
            </div>
          )}
        </div>
      </ContextMenu>
    </section>
  );
}

export default MarketWatchTickChart;
