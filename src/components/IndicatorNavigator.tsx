import { useUiTranslation } from '../hooks/useUiTranslation';
/**
 * Indicator Navigator
 * Categorized Indicator Library UI + Personal Scripts + Active Chart Indicators
 */

import { Icon } from './ui/Icon';
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDownAZ,
  BookOpen,
  Clock,
  Code2,
  Lock,
  Plus,
  SlidersHorizontal,
  Star,
  Trash2,
} from 'lucide-react';
import { isIndicatorSupported } from '../utils/indicatorSupport';
import { useDraggableSheet } from '../hooks/useDraggableSheet';
import { useIndicatorPropertiesEditor } from '../hooks/useIndicatorPropertiesEditor';
import { IndicatorPropertiesModalHost } from './IndicatorPropertiesModalHost';
import type { IndicatorPlotStyleOverride } from '../features/orrnn-editor/IndicatorInputsDialog';
import type { IndicatorScopeMode } from '../features/orrnn-editor/orrnnTypes';
import {
  formatIndicatorLegendLabel,
  resolveBuiltInIndicatorSpec,
} from '../services/builtinIndicatorMeta';
import {
  getChartIndicatorBridge,
  subscribeChartIndicatorBridge,
} from '../services/indicatorManager';
import {
  BUILTIN_CATALOG_BY_ID,
  BUILTIN_CATALOG_CATEGORIES,
  BUILTIN_INDICATOR_CATALOG,
  formatDataRequirementLabel,
  getBuiltinCatalogStats,
  loadBuiltinIndicatorSource,
  loadBuiltinRx5Bytes,
  type BuiltinCategoryCode,
  type BuiltinIndicatorCatalogEntry,
} from '../features/orrnn-editor/orrnnBuiltinCatalog';
import {
  LOCAL_ORRNN_CHANGED_EVENT,
  listLocalOrrnnScripts,
  readLocalRx5Bytes,
  type LocalOrrnnScriptEntry,
} from '../features/orrnn-editor/orrnnLocalStorage';
import { deriveIndicatorInstanceUuid } from '../features/orrnn-editor/orrnnCompilerService';
import './IndicatorNavigator.css';

export interface IndicatorInfo {
  id: string;
  name: string;
  category: string;
  description: string;
  parameters?: Record<string, unknown>;
  visible?: boolean;
  styleOverrides?: Record<string, IndicatorPlotStyleOverride>;
  visibleTimeframes?: string[];
}

export interface OrrnnIndicatorAddRequest {
  kind: 'catalog' | 'local';
  id: string;
  scriptId: string;
  name: string;
  category: string;
  description: string;
  sourceLoader: () => Promise<string | null>;
  rx5Loader?: () => Promise<Uint8Array | null>;
  rx5Bytes?: Uint8Array;
  inputs?: Record<string, number | boolean | string>;
  visible?: boolean;
  scopeMode?: IndicatorScopeMode;
  styleOverrides?: Record<string, IndicatorPlotStyleOverride>;
  visibleTimeframes?: string[];
}

interface ActiveChartIndicatorItem {
  id: string;
  name: string;
  kind: 'builtin' | 'orrnn';
  subtitle: string;
  editable: boolean;
}

interface IndicatorNavigatorProps {
  isOpen: boolean;
  onClose: () => void;
  onAddIndicator: (indicator: IndicatorInfo) => void;
  onAddOrrnnIndicator?: (request: OrrnnIndicatorAddRequest) => Promise<void> | void;
  initialCategory?: string;
  targetContextId?: string;
  targetSymbol?: string;
  targetTimeframe?: string;
}

type LibraryViewState =
  | { kind: 'all_quick' }
  | { kind: 'all_500' }
  | { kind: 'quick_category'; category: string }
  | { kind: 'catalog_category'; code: BuiltinCategoryCode }
  | { kind: 'favorites' }
  | { kind: 'my_scripts' }
  | { kind: 'recent' };

interface RecentIndicatorRecord {
  key: string;
  source: 'quick' | 'catalog' | 'local';
  id: string;
  name: string;
  category: string;
  description: string;
  parameters?: Record<string, unknown>;
  usedAt: string;
}

const FAVORITES_STORAGE_KEY = 'rtx5.indicator.favorites.v1';
const RECENT_STORAGE_KEY = 'rtx5.indicator.recent.v1';
const MAX_RECENT_ITEMS = 25;

const INDICATOR_CATEGORIES: Record<string, {
  indicators: Omit<IndicatorInfo, 'category'>[];
}> = {
  'Trend': {
    indicators: [
      {
        id: 'ma',
        name: 'Moving Average',
        description: 'Simple, Exponential, or Weighted moving average',
        parameters: { period: 20, type: 'SMA' },
      },
      {
        id: 'ema',
        name: 'Exponential MA',
        description: 'Exponential moving average',
        parameters: { period: 12 },
      },
      {
        id: 'bb',
        name: 'Bollinger Bands',
        description: 'Volatility bands around moving average',
        parameters: { period: 20, deviation: 2 },
      },
      {
        id: 'ichimoku',
        name: 'Ichimoku Cloud',
        description: 'Japanese trend indicator with cloud',
        parameters: { tenkan: 9, kijun: 26, senkou: 52 },
      },
      {
        id: 'parabolic',
        name: 'Parabolic SAR',
        description: 'Stop and reverse indicator',
        parameters: { acceleration: 0.02, maximum: 0.2 },
      },
    ],
  },
  'Oscillators': {
    indicators: [
      {
        id: 'rsi',
        name: 'RSI',
        description: 'Relative Strength Index (momentum oscillator)',
        parameters: { period: 14 },
      },
      {
        id: 'macd',
        name: 'MACD',
        description: 'Moving Average Convergence Divergence',
        parameters: { fast: 12, slow: 26, signal: 9 },
      },
      {
        id: 'stochastic',
        name: 'Stochastic',
        description: 'Stochastic oscillator (%K and %D)',
        parameters: { kPeriod: 14, dPeriod: 3 },
      },
      {
        id: 'cci',
        name: 'CCI',
        description: 'Commodity Channel Index',
        parameters: { period: 20 },
      },
      {
        id: 'momentum',
        name: 'Momentum',
        description: 'Rate of price change',
        parameters: { period: 10 },
      },
    ],
  },
  'Volume': {
    indicators: [
      {
        id: 'volume',
        name: 'Volume',
        description: 'Trading volume bars',
        parameters: {},
      },
      {
        id: 'obv',
        name: 'On Balance Volume',
        description: 'Cumulative volume indicator',
        parameters: {},
      },
      {
        id: 'vwap',
        name: 'VWAP',
        description: 'Volume Weighted Average Price',
        parameters: {},
      },
      {
        id: 'mfi',
        name: 'Money Flow Index',
        description: 'Volume-weighted RSI',
        parameters: { period: 14 },
      },
    ],
  },
  'Bill Williams': {
    indicators: [
      {
        id: 'alligator',
        name: 'Alligator',
        description: 'Three smoothed moving averages',
        parameters: { jaw: 13, teeth: 8, lips: 5 },
      },
      {
        id: 'awesome',
        name: 'Awesome Oscillator',
        description: 'Momentum indicator',
        parameters: { fast: 5, slow: 34 },
      },
      {
        id: 'fractals',
        name: 'Fractals',
        description: 'Reversal pattern indicator',
        parameters: {},
      },
      {
        id: 'gator',
        name: 'Gator Oscillator',
        description: 'Alligator derivative',
        parameters: { jaw: 13, teeth: 8, lips: 5 },
      },
    ],
  },
};

const QUICK_INDICATOR_BY_ID = new Map<string, IndicatorInfo>(
  Object.entries(INDICATOR_CATEGORIES).flatMap(([category, data]) =>
    data.indicators.map((ind) => [ind.id, { ...ind, category }] as const),
  ),
);

const createIndicatorInstanceId = (indicatorId: string): string => (
  `${indicatorId}-${Date.now()}`
);

function readFavoriteKeys(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeFavoriteKeys(keys: readonly string[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(keys));
    }
  } catch {
    // Ignore storage quota / blocked storage errors
  }
}

function readRecentItems(): RecentIndicatorRecord[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentIndicatorRecord =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as RecentIndicatorRecord).key === 'string' &&
        typeof (item as RecentIndicatorRecord).name === 'string',
    );
  } catch {
    return [];
  }
}

function writeRecentItems(items: readonly RecentIndicatorRecord[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(items));
    }
  } catch {
    // Ignore storage quota / blocked storage errors
  }
}

function resolveInitialView(initialCategory?: string): LibraryViewState {
  if (!initialCategory) return { kind: 'all_quick' };
  const trimmed = initialCategory.trim();
  if (!trimmed || trimmed === 'All') return { kind: 'all_quick' };
  if (trimmed === 'All Indicators') return { kind: 'all_500' };
  if (trimmed === 'Favorites') return { kind: 'favorites' };
  if (trimmed === 'My Scripts') return { kind: 'my_scripts' };
  if (trimmed === 'Recently Used') return { kind: 'recent' };
  if (Object.prototype.hasOwnProperty.call(INDICATOR_CATEGORIES, trimmed)) {
    return { kind: 'quick_category', category: trimmed };
  }
  const catMatch = BUILTIN_CATALOG_CATEGORIES.find(
    (c) => c.code === trimmed.toUpperCase() || c.name.toLowerCase() === trimmed.toLowerCase(),
  );
  if (catMatch) {
    return { kind: 'catalog_category', code: catMatch.code };
  }
  return { kind: 'quick_category', category: trimmed };
}

const readActiveChartIndicators = (targetContextId?: string): ActiveChartIndicatorItem[] => {
  const bridge = getChartIndicatorBridge(targetContextId);
  if (!bridge) return [];

  const builtInItems: ActiveChartIndicatorItem[] = bridge
    .getIndicatorManager()
    .getIndicators()
    .map((ind) => ({
      id: ind.id,
      name: ind.name,
      kind: 'builtin',
      subtitle: `Built-in · ${formatIndicatorLegendLabel(String(ind.type).toUpperCase(), ind.parameters)}`,
      editable: Boolean(resolveBuiltInIndicatorSpec(ind.type, ind.name)),
    }));

  const host = bridge.getOrrnnHost?.();
  const orrnnItems: ActiveChartIndicatorItem[] = host
    ? host.getIndicators().map((entry) => ({
        id: entry.instanceId,
        name: entry.title,
        kind: 'orrnn',
        subtitle: entry.paneIndex === 0 ? 'Orrnn Script · Overlay' : `Orrnn Script · Pane ${entry.paneIndex}`,
        editable: true,
      }))
    : [];

  return [...builtInItems, ...orrnnItems];
};

const sameActiveIndicatorList = (
  a: ActiveChartIndicatorItem[],
  b: ActiveChartIndicatorItem[],
): boolean => (
  a.length === b.length
  && a.every((item, idx) => (
    item.id === b[idx].id
    && item.name === b[idx].name
    && item.kind === b[idx].kind
    && item.subtitle === b[idx].subtitle
    && item.editable === b[idx].editable
  ))
);

export function IndicatorNavigator({
  isOpen,
  onClose,
  onAddIndicator,
  onAddOrrnnIndicator,
  initialCategory,
  targetContextId,
  targetSymbol,
  targetTimeframe,
}: IndicatorNavigatorProps) {
  const tr = useUiTranslation();
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearch = useDeferredValue(searchTerm);
  const [activeView, setActiveView] = useState<LibraryViewState>(() => resolveInitialView(initialCategory));
  const [sortAlpha, setSortAlpha] = useState(false);
  const [favoriteKeys, setFavoriteKeys] = useState<string[]>(() => readFavoriteKeys());
  const [recentItems, setRecentItems] = useState<RecentIndicatorRecord[]>(() => readRecentItems());
  const [localScripts, setLocalScripts] = useState<LocalOrrnnScriptEntry[]>([]);
  const [attachingKey, setAttachingKey] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [activeIndicators, setActiveIndicators] = useState<ActiveChartIndicatorItem[]>(
    () => (isOpen ? readActiveChartIndicators(targetContextId) : []),
  );

  const indicatorPropsEditor = useIndicatorPropertiesEditor({
    defaultContextId: targetContextId,
    onError: (msg) => setAttachError(msg),
  });

  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { dragStyle, dragHandleProps } = useDraggableSheet({ isOpen, elementRef: dialogRef });
  const titleId = useId();
  const catalogStats = useMemo(() => getBuiltinCatalogStats(), []);
  const favoriteSet = useMemo(() => new Set(favoriteKeys), [favoriteKeys]);

  const refreshActiveIndicators = useCallback(() => {
    const next = readActiveChartIndicators(targetContextId);
    setActiveIndicators((prev) => (sameActiveIndicatorList(prev, next) ? prev : next));
  }, [targetContextId]);

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const localScriptsRef = useRef<LocalOrrnnScriptEntry[]>(localScripts);
  localScriptsRef.current = localScripts;

  const refreshLocalScripts = useCallback((isCancelled?: () => boolean) => {
    void listLocalOrrnnScripts()
      .then((entries) => {
        if (isCancelled?.() || !isOpenRef.current) return;
        const nextList = entries.filter((entry) => entry.mode === 'indicator');
        const prev = localScriptsRef.current;
        if (
          prev.length === nextList.length &&
          prev.every((p, idx) => p.scriptId === nextList[idx].scriptId && p.updatedAt === nextList[idx].updatedAt)
        ) {
          return;
        }
        localScriptsRef.current = nextList;
        setLocalScripts(nextList);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setActiveView(resolveInitialView(initialCategory));
    setSearchTerm('');
    setAttachError(null);
    setFavoriteKeys(readFavoriteKeys());
    setRecentItems(readRecentItems());
    refreshLocalScripts(() => cancelled);
    const previousFocus = document.activeElement as HTMLElement | null;
    searchRef.current?.focus();
    return () => {
      cancelled = true;
      isOpenRef.current = false;
      previousFocus?.focus();
    };
  }, [initialCategory, isOpen, refreshLocalScripts]);

  useEffect(() => {
    if (!isOpen) return undefined;
    refreshActiveIndicators();

    let hostUnsub: (() => void) | null = null;
    const bindHost = () => {
      hostUnsub?.();
      hostUnsub = null;
      const host = getChartIndicatorBridge(targetContextId)?.getOrrnnHost?.();
      if (host && typeof host.subscribe === 'function') {
        hostUnsub = host.subscribe(refreshActiveIndicators);
      }
    };
    bindHost();

    const unsubBridge = subscribeChartIndicatorBridge(() => {
      bindHost();
      refreshActiveIndicators();
    });
    const handleIndicatorsChanged = () => {
      refreshActiveIndicators();
    };
    const handleLocalOrrnnChanged = () => {
      refreshLocalScripts();
    };
    window.addEventListener('indicators:changed', handleIndicatorsChanged);
    window.addEventListener(LOCAL_ORRNN_CHANGED_EVENT, handleLocalOrrnnChanged);

    return () => {
      hostUnsub?.();
      unsubBridge();
      window.removeEventListener('indicators:changed', handleIndicatorsChanged);
      window.removeEventListener(LOCAL_ORRNN_CHANGED_EVENT, handleLocalOrrnnChanged);
    };
  }, [isOpen, refreshActiveIndicators, refreshLocalScripts, targetContextId]);

  const toggleFavorite = useCallback((favKey: string) => {
    setFavoriteKeys((prev) => {
      const exists = prev.includes(favKey);
      const next = exists ? prev.filter((k) => k !== favKey) : [favKey, ...prev];
      writeFavoriteKeys(next);
      return next;
    });
  }, []);

  const recordRecent = useCallback((entry: Omit<RecentIndicatorRecord, 'usedAt'>) => {
    setRecentItems((prev) => {
      const filtered = prev.filter((item) => item.key !== entry.key);
      const next: RecentIndicatorRecord[] = [
        { ...entry, usedAt: new Date().toISOString() },
        ...filtered,
      ].slice(0, MAX_RECENT_ITEMS);
      writeRecentItems(next);
      return next;
    });
  }, []);

  const query = deferredSearch.trim().toLowerCase();

  const filteredActive = useMemo(() => (
    query
      ? activeIndicators.filter((item) =>
          item.name.toLowerCase().includes(query) || item.subtitle.toLowerCase().includes(query))
      : activeIndicators
  ), [activeIndicators, query]);

  const filteredQuickCategories = useMemo(() => {
    if (activeView.kind !== 'all_quick' && activeView.kind !== 'quick_category') {
      return [];
    }
    return Object.entries(INDICATOR_CATEGORIES)
      .map(([category, data]) => {
        const matched = data.indicators.filter((ind) =>
          !query ||
          ind.name.toLowerCase().includes(query) ||
          ind.description.toLowerCase().includes(query));
        const ordered = sortAlpha
          ? [...matched].sort((a, b) => a.name.localeCompare(b.name))
          : matched;
        return { category, indicators: ordered };
      })
      .filter((cat) =>
        cat.indicators.length > 0 &&
        (activeView.kind === 'all_quick' || cat.category === activeView.category));
  }, [activeView, query, sortAlpha]);

  const filteredCatalogItems = useMemo(() => {
    let items: readonly BuiltinIndicatorCatalogEntry[] = [];
    if (activeView.kind === 'all_500') {
      items = BUILTIN_INDICATOR_CATALOG;
    } else if (activeView.kind === 'catalog_category') {
      items = BUILTIN_INDICATOR_CATALOG.filter((it) => it.categoryCode === activeView.code);
    } else if (activeView.kind === 'all_quick' && query.length > 0) {
      items = BUILTIN_INDICATOR_CATALOG;
    } else {
      return [];
    }

    const matched = query
      ? items.filter((item) =>
          item.name.toLowerCase().includes(query) ||
          item.id.toLowerCase().includes(query) ||
          item.subcategory.toLowerCase().includes(query) ||
          item.category.toLowerCase().includes(query) ||
          item.specification.toLowerCase().includes(query))
      : [...items];

    if (!sortAlpha) return matched;
    return [...matched].sort((a, b) => a.name.localeCompare(b.name));
  }, [activeView, query, sortAlpha]);

  const filteredLocalScripts = useMemo(() => {
    if (activeView.kind !== 'my_scripts' && !(activeView.kind === 'all_quick' && query.length > 0)) {
      return [];
    }
    const matched = query
      ? localScripts.filter((s) =>
          s.name.toLowerCase().includes(query) || s.folder.toLowerCase().includes(query))
      : [...localScripts];
    return sortAlpha ? [...matched].sort((a, b) => a.name.localeCompare(b.name)) : matched;
  }, [activeView, localScripts, query, sortAlpha]);

  const favoriteQuickItems = useMemo(() => {
    if (activeView.kind !== 'favorites') return [];
    const items: IndicatorInfo[] = [];
    for (const [category, data] of Object.entries(INDICATOR_CATEGORIES)) {
      for (const ind of data.indicators) {
        if (!favoriteSet.has(`quick:${ind.id}`)) continue;
        if (query && !ind.name.toLowerCase().includes(query) && !ind.description.toLowerCase().includes(query)) {
          continue;
        }
        items.push({ ...ind, category });
      }
    }
    return sortAlpha ? items.sort((a, b) => a.name.localeCompare(b.name)) : items;
  }, [activeView.kind, favoriteSet, query, sortAlpha]);

  const favoriteCatalogItems = useMemo(() => {
    if (activeView.kind !== 'favorites') return [];
    const items = BUILTIN_INDICATOR_CATALOG.filter((item) => {
      if (!favoriteSet.has(`catalog:${item.id}`)) return false;
      if (!query) return true;
      return (
        item.name.toLowerCase().includes(query) ||
        item.subcategory.toLowerCase().includes(query) ||
        item.specification.toLowerCase().includes(query)
      );
    });
    return sortAlpha ? [...items].sort((a, b) => a.name.localeCompare(b.name)) : items;
  }, [activeView.kind, favoriteSet, query, sortAlpha]);

  const favoriteLocalScripts = useMemo(() => {
    if (activeView.kind !== 'favorites') return [];
    const items = localScripts.filter((script) => {
      if (!favoriteSet.has(`local:${script.scriptId}`)) return false;
      return !query || script.name.toLowerCase().includes(query);
    });
    return sortAlpha ? [...items].sort((a, b) => a.name.localeCompare(b.name)) : items;
  }, [activeView.kind, favoriteSet, localScripts, query, sortAlpha]);

  const filteredRecentItems = useMemo(() => {
    if (activeView.kind !== 'recent') return [];
    const items = query
      ? recentItems.filter((item) =>
          item.name.toLowerCase().includes(query) || item.category.toLowerCase().includes(query))
      : [...recentItems];
    return sortAlpha ? [...items].sort((a, b) => a.name.localeCompare(b.name)) : items;
  }, [activeView.kind, query, recentItems, sortAlpha]);

  if (!isOpen) return null;

  const handleRemoveActive = (item: ActiveChartIndicatorItem) => {
    const bridge = getChartIndicatorBridge(targetContextId);
    if (!bridge) return;
    if (item.kind === 'builtin') {
      if (bridge.removeBuiltInIndicator) {
        bridge.removeBuiltInIndicator(item.id);
      } else {
        bridge.getIndicatorManager().removeIndicator(item.id);
      }
    } else {
      const host = bridge.getOrrnnHost?.();
      if (host) {
        void host.removeIndicator(item.id).then(() => refreshActiveIndicators());
      }
    }
    refreshActiveIndicators();
  };

  const handleRemoveAllActive = () => {
    const bridge = getChartIndicatorBridge(targetContextId);
    if (!bridge) return;
    if (bridge.clearAllIndicators) {
      bridge.clearAllIndicators();
    } else {
      for (const ind of bridge.getIndicatorManager().getIndicators()) {
        bridge.getIndicatorManager().removeIndicator(ind.id);
      }
      const host = bridge.getOrrnnHost?.();
      if (host) {
        for (const entry of host.getIndicators()) {
          void host.removeIndicator(entry.instanceId);
        }
      }
    }
    refreshActiveIndicators();
  };

  const handleAddIndicator = (category: string, indicator: Omit<IndicatorInfo, 'category'>) => {
    recordRecent({
      key: `quick:${indicator.id}`,
      source: 'quick',
      id: indicator.id,
      name: indicator.name,
      category,
      description: indicator.description,
      parameters: indicator.parameters,
    });
    onAddIndicator({
      id: createIndicatorInstanceId(indicator.id),
      name: indicator.name,
      category,
      description: indicator.description,
      parameters: indicator.parameters,
    });
  };

  const attachOrrnnRequest = async (req: OrrnnIndicatorAddRequest, recentKey: string) => {
    setAttachError(null);
    setAttachingKey(recentKey);
    try {
      if (onAddOrrnnIndicator) {
        await onAddOrrnnIndicator(req);
        recordRecent({
          key: recentKey,
          source: req.kind,
          id: req.id,
          name: req.name,
          category: req.category,
          description: req.description,
        });
        return;
      }

      const bridge = getChartIndicatorBridge(targetContextId);
      const host = bridge?.getOrrnnHost?.();
      if (host && typeof host.addOrReplaceIndicator === 'function') {
        let rx5Bytes = req.rx5Bytes ?? (req.rx5Loader ? await req.rx5Loader() : null);
        if (!rx5Bytes || rx5Bytes.byteLength === 0) {
          const source = await req.sourceLoader();
          if (!source) {
            throw new Error(`No source available for ${req.name}`);
          }
          const { compileOrrnnSource } = await import('../features/orrnn-editor/orrnnCompilerCore');
          const compiled = compileOrrnnSource(source, {
            scriptId: req.scriptId,
            authorId: req.kind === 'catalog' ? 'orrnn-builtin' : 'local-trader',
          });
          if (!compiled.ok || !compiled.rx5Bytes) {
            throw new Error(compiled.diagnostics[0]?.message || `Failed to compile ${req.name}`);
          }
          rx5Bytes = compiled.rx5Bytes;
        }
        const resolvedSymbol = ((targetSymbol || bridge?.getSymbol?.() || 'EURUSD').trim().toUpperCase() || 'EURUSD');
        const resolvedTimeframe = ((targetTimeframe || bridge?.getTimeframe?.() || 'M1').trim() || 'M1');
        await host.addOrReplaceIndicator({
          instanceId: deriveIndicatorInstanceUuid(req.scriptId, resolvedSymbol),
          scriptId: req.scriptId,
          rx5Bytes,
          symbol: resolvedSymbol,
          timeframe: resolvedTimeframe,
          ...(req.inputs ? { inputs: req.inputs } : {}),
          ...(req.visible !== undefined ? { visible: req.visible } : {}),
          ...(req.scopeMode ? { scopeMode: req.scopeMode } : {}),
          ...(req.styleOverrides ? { styleOverrides: req.styleOverrides } : {}),
          ...(req.visibleTimeframes ? { visibleTimeframes: req.visibleTimeframes } : {}),
        });
        recordRecent({
          key: recentKey,
          source: req.kind,
          id: req.id,
          name: req.name,
          category: req.category,
          description: req.description,
        });
        onClose();
        return;
      }

      recordRecent({
        key: recentKey,
        source: req.kind,
        id: req.id,
        name: req.name,
        category: req.category,
        description: req.description,
      });
      onAddIndicator({
        id: createIndicatorInstanceId(req.id),
        name: req.name,
        category: req.category,
        description: req.description,
        parameters: {},
      });
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : String(err));
    } finally {
      setAttachingKey(null);
    }
  };

  const buildCatalogRequest = (item: BuiltinIndicatorCatalogEntry): OrrnnIndicatorAddRequest => ({
    kind: 'catalog',
    id: item.id,
    scriptId: item.scriptId,
    name: item.name,
    category: item.category,
    description: item.description,
    rx5Loader: item.hasNativeRx5 ? () => loadBuiltinRx5Bytes(item.id) : undefined,
    sourceLoader: () => loadBuiltinIndicatorSource(item.id),
  });

  const buildLocalScriptRequest = (script: LocalOrrnnScriptEntry): OrrnnIndicatorAddRequest => ({
    kind: 'local',
    id: script.scriptId,
    scriptId: script.scriptId,
    name: script.name,
    category: 'My Scripts',
    description: `${script.folder} · ${script.storageKind === 'disk' ? 'Local Disk' : 'Browser Storage'}`,
    rx5Loader: () => readLocalRx5Bytes(script.folder, script.name),
    sourceLoader: async () => script.sourceOrrnn ?? null,
  });

  const handleAddCatalogIndicator = (item: BuiltinIndicatorCatalogEntry) => {
    if (item.status === 'blocked_exchange' || (!item.hasNativeRx5 && !item.hasNativeSource)) return;
    void attachOrrnnRequest(buildCatalogRequest(item), `catalog:${item.id}`);
  };

  const handleAddLocalScript = (script: LocalOrrnnScriptEntry) => {
    void attachOrrnnRequest(buildLocalScriptRequest(script), `local:${script.scriptId}`);
  };

  const handleConfigureQuickIndicator = (
    category: string,
    indicator: Omit<IndicatorInfo, 'category'>,
  ) => {
    const createdId = createIndicatorInstanceId(indicator.id);
    indicatorPropsEditor.openAttachBuiltIn({
      id: createdId,
      name: indicator.name,
      indicatorType: indicator.id,
      category,
      parameters: indicator.parameters,
      targetContextId,
      symbol: targetSymbol,
      onSubmitOverride: (payload) => {
        recordRecent({
          key: `quick:${indicator.id}`,
          source: 'quick',
          id: indicator.id,
          name: indicator.name,
          category,
          description: indicator.description,
          parameters: payload.inputs as Record<string, string | number>,
        });
        onAddIndicator({
          id: createdId,
          name: indicator.name,
          category,
          description: indicator.description,
          parameters: payload.inputs,
          visible: payload.visible,
          styleOverrides: payload.styleOverrides,
          visibleTimeframes: payload.visibleTimeframes,
        });
      },
    });
  };

  const handleConfigureOrrnnRequest = (req: OrrnnIndicatorAddRequest, recentKey: string) => {
    void indicatorPropsEditor.openAttachOrrnn({
      ...req,
      targetContextId,
      symbol: targetSymbol,
      timeframe: targetTimeframe,
      onSubmitOverride: async (payload) => {
        await attachOrrnnRequest(
          {
            ...req,
            inputs: payload.inputs,
            visible: payload.visible,
            scopeMode: payload.scopeMode,
            styleOverrides: payload.styleOverrides,
            visibleTimeframes: payload.visibleTimeframes,
          },
          recentKey,
        );
      },
    });
  };

  const renderQuickRow = (
    category: string,
    indicator: Omit<IndicatorInfo, 'category'>,
    allowFavoriteButton: boolean,
  ) => {
    const supported = isIndicatorSupported(indicator.id);
    const configurable = supported && Boolean(resolveBuiltInIndicatorSpec(indicator.id, indicator.name));
    const favKey = `quick:${indicator.id}`;
    const isFav = favoriteSet.has(favKey);

    return (
      <div
        key={`${category}-${indicator.id}`}
        onDoubleClick={() => {
          if (supported) handleAddIndicator(category, indicator);
        }}
        aria-disabled={!supported}
        title={supported ? undefined : tr('This indicator is not available in the current chart engine')}
        className="rtx-indicator-row"
      >
        <div className="rtx-indicator-details">
          <div className="rtx-indicator-title-line">
            <h4>{indicator.name}</h4>
          </div>
          <p className="rtx-indicator-description" title={indicator.description}>
            {indicator.description}
          </p>
        </div>
        <div className="rtx-indicator-row-actions">
          {allowFavoriteButton && (
            <button
              type="button"
              aria-label={isFav ? `Remove favorite ${indicator.name}` : `Favorite ${indicator.name}`}
              aria-pressed={isFav}
              onClick={(e) => {
                e.stopPropagation();
                toggleFavorite(favKey);
              }}
              className="rtx-indicator-fav"
            >
              <Star size={14} fill={isFav ? 'currentColor' : 'none'} aria-hidden="true" />
            </button>
          )}
          {configurable && (
            <button
              type="button"
              aria-label={`Configure ${indicator.name}`}
              title={tr('Configure inputs & style before adding')}
              onClick={(e) => {
                e.stopPropagation();
                handleConfigureQuickIndicator(category, indicator);
              }}
              className="rtx-indicator-configure"
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (!supported) return;
              handleAddIndicator(category, indicator);
            }}
            disabled={!supported}
            className="rtx-indicator-add"
          >
            {supported && <Plus size={14} aria-hidden="true" />}
            {!supported ? tr('Unavailable') : indicator.id === 'volume' ? tr('Enable') : tr('Add')}
          </button>
        </div>
      </div>
    );
  };

  const renderCatalogRow = (item: BuiltinIndicatorCatalogEntry) => {
    const isBlocked = item.status === 'blocked_exchange';
    const isNativeReady = item.status === 'native_ready' && (item.hasNativeRx5 || item.hasNativeSource);
    const isInteractive = isNativeReady && !isBlocked;
    const favKey = `catalog:${item.id}`;
    const isFav = favoriteSet.has(favKey);
    const isAttaching = attachingKey === favKey;

    const rowTooltip = isBlocked
      ? 'Blocked (Feed Unavailable): Requires exchange L1/L2 order book, aggressor tape, or open interest feed not provided by the current broker feed.'
      : !isNativeReady
        ? `Scheduled in Batch ${item.batch} · ${item.specification}`
        : item.description;

    return (
      <div
        key={`cat-${item.id}`}
        data-testid={`catalog-indicator-row-${item.id}`}
        onDoubleClick={() => {
          if (isInteractive) handleAddCatalogIndicator(item);
        }}
        aria-disabled={!isInteractive}
        title={rowTooltip}
        className="rtx-indicator-row"
      >
        <div className="rtx-indicator-details">
          <div className="rtx-indicator-title-line">
            <h4>{item.name}</h4>
            <span className="rtx-indicator-badge">
              {item.overlay ? 'Overlay' : 'Sub-Pane'}
            </span>
            <span
              className={`rtx-indicator-badge ${
                isBlocked ? 'rtx-indicator-badge--blocked' : isNativeReady ? 'rtx-indicator-badge--ready' : ''
              }`}
            >
              {formatDataRequirementLabel(item.dataRequirements)}
            </span>
          </div>
          <p className="rtx-indicator-description" title={item.description}>
            {item.description}
          </p>
          <p className="rtx-indicator-provenance">
            Spec: {item.specification} · {item.author} ({item.license})
          </p>
        </div>
        <div className="rtx-indicator-row-actions">
          <button
            type="button"
            aria-label={isFav ? `Remove favorite ${item.name}` : `Favorite ${item.name}`}
            aria-pressed={isFav}
            onClick={(e) => {
              e.stopPropagation();
              toggleFavorite(favKey);
            }}
            className="rtx-indicator-fav"
          >
            <Star size={14} fill={isFav ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>
          {isInteractive && (
            <button
              type="button"
              aria-label={`Configure ${item.name}`}
              title={tr('Configure inputs & style before adding')}
              disabled={isAttaching || indicatorPropsEditor.loadingKey === item.id}
              onClick={(e) => {
                e.stopPropagation();
                handleConfigureOrrnnRequest(buildCatalogRequest(item), favKey);
              }}
              className="rtx-indicator-configure"
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (isInteractive) handleAddCatalogIndicator(item);
            }}
            disabled={!isInteractive || isAttaching}
            className="rtx-indicator-add"
          >
            {isInteractive && <Plus size={14} aria-hidden="true" />}
            {isBlocked
              ? 'Blocked (Feed Unavailable)'
              : isNativeReady
                ? isAttaching
                  ? 'Adding...'
                  : tr('Add')
                : `Planned (B${item.batch})`}
          </button>
        </div>
      </div>
    );
  };

  const renderLocalScriptRow = (script: LocalOrrnnScriptEntry) => {
    const favKey = `local:${script.scriptId}`;
    const isFav = favoriteSet.has(favKey);
    const isAttaching = attachingKey === favKey;
    const canAttach = script.hasSource || script.hasRx5;
    const storageLabel = script.storageKind === 'disk' ? 'Local Disk' : 'Browser Storage';
    const desc = `${script.folder} · ${storageLabel}${script.hasRx5 ? ' · .rx5 ready' : ' · .orrnn source'}`;

    return (
      <div
        key={`local-${script.scriptId}`}
        data-testid={`local-script-row-${script.scriptId}`}
        onDoubleClick={() => {
          if (canAttach) handleAddLocalScript(script);
        }}
        aria-disabled={!canAttach}
        className="rtx-indicator-row"
      >
        <div className="rtx-indicator-details">
          <div className="rtx-indicator-title-line">
            <h4>{script.name}</h4>
            <span className="rtx-indicator-badge rtx-indicator-badge--ready">{storageLabel}</span>
          </div>
          <p className="rtx-indicator-description" title={desc}>
            {desc}
          </p>
          <p className="rtx-indicator-provenance">
            {tr('Author')}: Local Workspace · .orrnn
          </p>
        </div>
        <div className="rtx-indicator-row-actions">
          <button
            type="button"
            aria-label={isFav ? `Remove favorite ${script.name}` : `Favorite ${script.name}`}
            aria-pressed={isFav}
            onClick={(e) => {
              e.stopPropagation();
              toggleFavorite(favKey);
            }}
            className="rtx-indicator-fav"
          >
            <Star size={14} fill={isFav ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>
          {canAttach && (
            <button
              type="button"
              aria-label={`Configure ${script.name}`}
              title={tr('Configure inputs & style before adding')}
              disabled={isAttaching || indicatorPropsEditor.loadingKey === script.scriptId}
              onClick={(e) => {
                e.stopPropagation();
                handleConfigureOrrnnRequest(buildLocalScriptRequest(script), favKey);
              }}
              className="rtx-indicator-configure"
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            disabled={!canAttach || isAttaching}
            onClick={(e) => {
              e.stopPropagation();
              if (canAttach) handleAddLocalScript(script);
            }}
            className="rtx-indicator-add"
          >
            {canAttach && <Plus size={14} aria-hidden="true" />}
            {isAttaching ? 'Adding...' : tr('Add')}
          </button>
        </div>
      </div>
    );
  };

  const hasAnyVisibleResults = (() => {
    if (activeView.kind === 'all_quick') {
      return (
        filteredQuickCategories.length > 0 ||
        filteredCatalogItems.length > 0 ||
        filteredLocalScripts.length > 0
      );
    }
    if (activeView.kind === 'quick_category') {
      return filteredQuickCategories.length > 0;
    }
    if (activeView.kind === 'all_500' || activeView.kind === 'catalog_category') {
      return filteredCatalogItems.length > 0;
    }
    if (activeView.kind === 'favorites') {
      return (
        favoriteQuickItems.length > 0 ||
        favoriteCatalogItems.length > 0 ||
        favoriteLocalScripts.length > 0
      );
    }
    if (activeView.kind === 'my_scripts') {
      return filteredLocalScripts.length > 0;
    }
    if (activeView.kind === 'recent') {
      return filteredRecentItems.length > 0;
    }
    return false;
  })();

  const activeCategoryMeta =
    activeView.kind === 'catalog_category'
      ? BUILTIN_CATALOG_CATEGORIES.find((c) => c.code === activeView.code)
      : null;

  return (
    <div className="rtx-indicator-backdrop">
      <div
        ref={dialogRef}
        className="rtx-indicator-dialog"
        style={dragStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !indicatorPropsEditor.modalState) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
          if (event.key !== 'Tab') return;
          const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button, input') ?? [])
            .filter((control) => !control.matches(':disabled'));
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        {/* Header */}
        <div className="rtx-indicator-header" {...dragHandleProps}>
          <div className="rtx-indicator-header-title">
            <h2 id={titleId}>{tr('Indicators')}</h2>
            <span className="rtx-indicator-header-subtitle">
              {catalogStats.total} Catalog · {catalogStats.nativeReady} Native Ready
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('Close')}
            className="rtx-indicator-close"
          >
            <Icon name="x-close" size={18} />
          </button>
        </div>

        {/* Search & Sort */}
        <div className="rtx-indicator-search-wrap">
          <div className="rtx-indicator-search-field">
            <Icon name="search" size={16} className="rtx-indicator-search-icon" />
            <input
              ref={searchRef}
              type="text"
              aria-label={tr('Search indicators...')}
              placeholder={tr('Search indicators...')}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="rtx-indicator-search"
            />
          </div>
          <button
            type="button"
            data-testid="indicator-sort-toggle"
            aria-pressed={sortAlpha}
            aria-label="Sort alphabetically A-Z"
            onClick={() => setSortAlpha((v) => !v)}
            className="rtx-indicator-sort-btn"
          >
            <ArrowDownAZ size={14} aria-hidden="true" />
            <span>A–Z</span>
          </button>
        </div>

        {/* Two-pane Categorized Library Body */}
        <div className="rtx-indicator-body">
          <aside className="rtx-indicator-sidebar" aria-label="Indicator categories">
            <div className="rtx-indicator-nav-group">
              <div className="rtx-indicator-nav-group-label">PERSONAL</div>
              <button
                type="button"
                aria-label={tr('Favorites')}
                aria-pressed={activeView.kind === 'favorites'}
                onClick={() => setActiveView({ kind: 'favorites' })}
                className="rtx-indicator-category"
              >
                <span className="rtx-indicator-category-label">
                  <Star size={13} aria-hidden="true" />
                  <span>{tr('Favorites')}</span>
                </span>
                <span aria-hidden="true" className="rtx-indicator-category-count">{favoriteKeys.length}</span>
              </button>
              <button
                type="button"
                aria-label="My Scripts"
                aria-pressed={activeView.kind === 'my_scripts'}
                onClick={() => setActiveView({ kind: 'my_scripts' })}
                className="rtx-indicator-category"
              >
                <span className="rtx-indicator-category-label">
                  <Code2 size={13} aria-hidden="true" />
                  <span>My Scripts</span>
                </span>
                <span aria-hidden="true" className="rtx-indicator-category-count">{localScripts.length}</span>
              </button>
              <button
                type="button"
                aria-label="Recently Used"
                aria-pressed={activeView.kind === 'recent'}
                onClick={() => setActiveView({ kind: 'recent' })}
                className="rtx-indicator-category"
              >
                <span className="rtx-indicator-category-label">
                  <Clock size={13} aria-hidden="true" />
                  <span>Recently Used</span>
                </span>
                <span aria-hidden="true" className="rtx-indicator-category-count">{recentItems.length}</span>
              </button>
            </div>

            <div className="rtx-indicator-nav-group">
              <div className="rtx-indicator-nav-group-label">BUILT-IN</div>
              <button
                type="button"
                onClick={() => setActiveView({ kind: 'all_quick' })}
                aria-pressed={activeView.kind === 'all_quick'}
                className="rtx-indicator-category"
              >
                {tr('All')}
              </button>
              <button
                type="button"
                aria-label={tr('All Indicators')}
                onClick={() => setActiveView({ kind: 'all_500' })}
                aria-pressed={activeView.kind === 'all_500'}
                className="rtx-indicator-category"
              >
                <span className="rtx-indicator-category-label">
                  <BookOpen size={13} aria-hidden="true" />
                  <span>{tr('All Indicators')}</span>
                </span>
                <span aria-hidden="true" className="rtx-indicator-category-count">{catalogStats.total}</span>
              </button>

              {Object.keys(INDICATOR_CATEGORIES).map((category) => (
                <button
                  key={category}
                  type="button"
                  onClick={() => setActiveView({ kind: 'quick_category', category })}
                  aria-pressed={activeView.kind === 'quick_category' && activeView.category === category}
                  className="rtx-indicator-category"
                >
                  {tr(category)}
                </button>
              ))}

              {BUILTIN_CATALOG_CATEGORIES.map((cat) => (
                <button
                  key={cat.code}
                  type="button"
                  aria-label={tr(cat.name)}
                  onClick={() => setActiveView({ kind: 'catalog_category', code: cat.code })}
                  aria-pressed={activeView.kind === 'catalog_category' && activeView.code === cat.code}
                  className="rtx-indicator-category"
                >
                  <span className="rtx-indicator-category-label">
                    <span>{tr(cat.name)}</span>
                  </span>
                  <span aria-hidden="true" className="rtx-indicator-category-count">{cat.count}</span>
                </button>
              ))}
            </div>

            <div className="rtx-indicator-nav-group">
              <div className="rtx-indicator-nav-group-label">COMMUNITY</div>
              <button
                type="button"
                disabled
                aria-disabled="true"
                className="rtx-indicator-category"
              >
                <span className="rtx-indicator-category-label">
                  <Lock size={12} aria-hidden="true" />
                  <span>Community (Coming Soon)</span>
                </span>
              </button>
            </div>
          </aside>

          {/* Indicators List */}
          <div className="rtx-indicator-list">
            {attachError && (
              <div className="rtx-indicator-error-banner">
                {attachError}
              </div>
            )}

            {filteredActive.length > 0 && (
              <section className="rtx-indicator-section" aria-label="Active on Chart">
                <div className="rtx-indicator-section-heading rtx-indicator-section-heading--active">
                  <h3>Active on Chart ({filteredActive.length})</h3>
                  {activeIndicators.length > 1 && (
                    <button
                      type="button"
                      onClick={handleRemoveAllActive}
                      className="rtx-indicator-remove-all"
                    >
                      Remove All
                    </button>
                  )}
                </div>
                <div className="rtx-indicator-rows">
                  {filteredActive.map((item) => (
                    <div
                      key={`${item.kind}-${item.id}`}
                      aria-disabled="false"
                      onDoubleClick={() => {
                        if (item.editable) {
                          indicatorPropsEditor.openEditIndicator(
                            item.kind,
                            item.id,
                            targetContextId,
                            refreshActiveIndicators,
                          );
                        }
                      }}
                      className="rtx-indicator-row"
                    >
                      <div className="rtx-indicator-details">
                        <h4>{item.name}</h4>
                        <p className="rtx-indicator-description" title={item.subtitle}>
                          {item.subtitle}
                        </p>
                      </div>
                      <div className="rtx-indicator-row-actions">
                        {item.editable && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              indicatorPropsEditor.openEditIndicator(
                                item.kind,
                                item.id,
                                targetContextId,
                                refreshActiveIndicators,
                              );
                            }}
                            aria-label={`${tr('Settings')} ${item.name}`}
                            title={tr('Inputs & Settings')}
                            className="rtx-indicator-settings"
                          >
                            <SlidersHorizontal size={13} aria-hidden="true" />
                            <span>{tr('Settings')}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveActive(item);
                          }}
                          aria-label={`${tr('Remove')} ${item.name}`}
                          className="rtx-indicator-remove"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          {tr('Remove')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {activeView.kind === 'all_500' && (
              <div className="rtx-indicator-view-banner">
                <span className="rtx-indicator-view-banner-title">
                  Built-in Indicator Library ({filteredCatalogItems.length} / {catalogStats.total})
                </span>
                <span className="rtx-indicator-view-banner-meta">
                  {catalogStats.nativeReady} Native Ready · {catalogStats.blockedExchange} Feed Unavailable
                </span>
              </div>
            )}

            {activeCategoryMeta && (
              <div className="rtx-indicator-view-banner">
                <span className="rtx-indicator-view-banner-title">
                  {activeCategoryMeta.code}. {activeCategoryMeta.name} ({filteredCatalogItems.length})
                </span>
                <span className="rtx-indicator-view-banner-meta">
                  Clean-Room Orrnn Library
                </span>
              </div>
            )}

            {/* Quick-engine sections (Trend, Oscillators, Volume, Bill Williams) */}
            {filteredQuickCategories.map(({ category, indicators }) => (
              <section key={category} className="rtx-indicator-section" aria-label={tr(category)}>
                {activeView.kind === 'all_quick' && (
                  <div className="rtx-indicator-section-heading">
                    <h3>{tr(category)}</h3>
                  </div>
                )}
                <div className="rtx-indicator-rows">
                  {indicators.map((indicator) =>
                    renderQuickRow(
                      category,
                      indicator,
                      activeView.kind !== 'all_quick' || Boolean(query) || sortAlpha || isIndicatorSupported(indicator.id),
                    ),
                  )}
                </div>
              </section>
            ))}

            {/* 500-Indicator Clean-Room Catalog rows */}
            {filteredCatalogItems.length > 0 && (
              <section
                className="rtx-indicator-section"
                aria-label={activeCategoryMeta ? activeCategoryMeta.name : 'Built-in Library'}
              >
                {activeView.kind === 'all_quick' && (
                  <div className="rtx-indicator-section-heading">
                    <h3>Built-in Library ({filteredCatalogItems.length})</h3>
                  </div>
                )}
                <div className="rtx-indicator-rows">
                  {filteredCatalogItems.map(renderCatalogRow)}
                </div>
              </section>
            )}

            {/* My Scripts rows */}
            {filteredLocalScripts.length > 0 && (
              <section className="rtx-indicator-section" aria-label="My Scripts">
                {activeView.kind !== 'my_scripts' && (
                  <div className="rtx-indicator-section-heading">
                    <h3>My Scripts</h3>
                  </div>
                )}
                <div className="rtx-indicator-rows">
                  {filteredLocalScripts.map(renderLocalScriptRow)}
                </div>
              </section>
            )}

            {/* Favorites view */}
            {activeView.kind === 'favorites' && hasAnyVisibleResults && (
              <section className="rtx-indicator-section" aria-label={tr('Favorites')}>
                <div className="rtx-indicator-rows">
                  {favoriteQuickItems.map((q) => renderQuickRow(q.category, q, true))}
                  {favoriteCatalogItems.map(renderCatalogRow)}
                  {favoriteLocalScripts.map(renderLocalScriptRow)}
                </div>
              </section>
            )}

            {/* Recently Used view */}
            {activeView.kind === 'recent' && filteredRecentItems.length > 0 && (
              <section className="rtx-indicator-section" aria-label="Recently Used">
                <div className="rtx-indicator-rows">
                  {filteredRecentItems.map((rec) => {
                    if (rec.source === 'quick') {
                      const q = QUICK_INDICATOR_BY_ID.get(rec.id);
                      if (q) return renderQuickRow(q.category, q, true);
                    }
                    if (rec.source === 'catalog') {
                      const catItem = BUILTIN_CATALOG_BY_ID.get(rec.id);
                      if (catItem) return renderCatalogRow(catItem);
                    }
                    if (rec.source === 'local') {
                      const localItem = localScripts.find((s) => s.scriptId === rec.id);
                      if (localItem) return renderLocalScriptRow(localItem);
                    }
                    return (
                      <div key={rec.key} aria-disabled="true" className="rtx-indicator-row">
                        <div className="rtx-indicator-details">
                          <h4>{rec.name}</h4>
                          <p className="rtx-indicator-description">{rec.description}</p>
                        </div>
                        <button type="button" disabled className="rtx-indicator-add">
                          {tr('Unavailable')}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {!hasAnyVisibleResults && (
              <div className="rtx-indicator-empty" role="status">
                <Icon name="search" size={24} />
                {query ? (
                  <p>{tr('No indicators found matching "')}{searchTerm}"</p>
                ) : activeView.kind === 'favorites' ? (
                  <p>No favorite indicators yet. Click the star icon on any indicator to pin it here.</p>
                ) : activeView.kind === 'my_scripts' ? (
                  <p>No saved local indicator scripts yet. Create and save one in the Orrnn Script Editor.</p>
                ) : activeView.kind === 'recent' ? (
                  <p>No recently used indicators yet.</p>
                ) : (
                  <p>No indicators available in this category.</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      <IndicatorPropertiesModalHost
        modalState={indicatorPropsEditor.modalState}
        onApply={indicatorPropsEditor.applyProperties}
        onClose={indicatorPropsEditor.closeProperties}
      />
    </div>
  );
}
