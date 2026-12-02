import { dockManager, type DockContainer, type DockLayout, type DockPanelConfig } from './dockManager';
import { useDockLayoutStore } from '../store/useDockLayoutStore';
import {
  applyVolumeBarsDefaultMigration,
  normalizeChartProperties,
  type ChartProperties,
  useChartSettingsStore,
} from '../store/useChartSettingsStore';
import { useAppStore } from '../store/useAppStore';
import { type Watchlist, useWatchlistStore } from '../store/useWatchlistStore';
import { DEFAULT_CHART_SYMBOL, DEFAULT_CHART_TIMEFRAME } from '../constants/chartDefaults';
import { CANDLE_TIMEFRAMES } from '../utils/timeframeBoundary';

export const LOCAL_WORKSPACE_PROFILES_STORAGE_KEY = 'rtx5-workspace-profiles-v1';
export const WORKSPACE_PROFILE_RESTORED_EVENT = 'workspace:profile-restored';
export const MARKET_WATCH_PROFILE_RESTORED_EVENT = 'workspace:marketwatch-restored';

const LOCAL_WORKSPACE_SCHEMA_VERSION = 1 as const;
const MAX_PROFILE_NAME_LENGTH = 80;
const MAX_ACCOUNT_ID_LENGTH = 160;
const MAX_PROFILES_PER_ACCOUNT = 50;
const MAX_WATCHLISTS = 100;
const MAX_SYMBOLS_PER_LIST = 1_000;

const SELECTED_SYMBOL_STORAGE_KEY = 'rtx5_selected_symbol';
const TIMEFRAME_STORAGE_KEY = 'rtx5_timeframe';
const CHART_TYPE_STORAGE_KEY = 'rtx5_chart_type';
const DOCK_HEIGHT_STORAGE_KEY = 'dockHeight';
const HIDDEN_SYMBOLS_STORAGE_KEY = 'rtx5_hidden_symbols';
const MARKET_WATCH_COLUMNS_STORAGE_KEY = 'rtx5_marketwatch_cols';
const MARKET_WATCH_OPTIONS_STORAGE_KEY = 'rtx5_marketwatch_options';
const MARKET_WATCH_SYMBOL_SETS_STORAGE_KEY = 'rtx5_symbol_sets';
const MARKET_WATCH_SYMBOL_SET_COLUMNS_STORAGE_KEY = 'rtx5_symbol_set_columns';

const CHART_TYPES = ['candlestick', 'bar', 'line', 'area'] as const;
const TIMEFRAMES = CANDLE_TIMEFRAMES;
const MARKET_WATCH_COLUMNS = [
  'symbol',
  'bid',
  'ask',
  'spread',
  'dailyChange',
  'last',
  'high',
  'low',
  'volume',
  'time',
  'source',
] as const;

export type WorkspaceChartType = typeof CHART_TYPES[number];
export type WorkspaceTimeframe = typeof TIMEFRAMES[number];
export type WorkspaceMarketWatchColumn = typeof MARKET_WATCH_COLUMNS[number];

export interface WorkspaceChartViewSnapshot {
  selectedSymbol: string;
  timeframe: WorkspaceTimeframe;
  chartType: WorkspaceChartType;
  orderVolume: number;
  dockHeight: number | null;
}

export interface WorkspaceChartSettingsSnapshot {
  globalProperties: ChartProperties;
  symbolProperties: Record<string, ChartProperties>;
  volumeBarsDefaultMigrationVersion: number;
  periodSeparatorsDefaultMigrationVersion: number;
  chartShiftDefaultMigrationVersion: number;
  ohlcDefaultMigrationVersion: number;
  fineGridDefaultMigrationVersion?: number;
}

export interface WorkspaceMarketWatchOptions {
  useSystemColors: boolean;
  showMilliseconds: boolean;
  autoRemoveExpired: boolean;
  autoArrange: boolean;
  showGrid: boolean;
}

export interface WorkspaceMarketWatchSnapshot {
  watchlists: Watchlist[];
  activeWatchlistId: string;
  hiddenSymbols: string[];
  columns: WorkspaceMarketWatchColumn[];
  options: WorkspaceMarketWatchOptions;
  symbolSets: Record<string, string[]>;
  symbolSetColumns: Record<string, WorkspaceMarketWatchColumn[]>;
}

export interface LocalWorkspaceProfileState {
  dockLayout: DockLayout;
  chartView: WorkspaceChartViewSnapshot;
  chartSettings: WorkspaceChartSettingsSnapshot;
  marketWatch: WorkspaceMarketWatchSnapshot;
}

export interface LocalWorkspaceProfile {
  schemaVersion: typeof LOCAL_WORKSPACE_SCHEMA_VERSION;
  /** Explicitly saved snapshots take precedence over regenerated presets. */
  origin?: 'saved';
  id: string;
  accountId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  state: LocalWorkspaceProfileState;
}

export interface WorkspaceProfileSummary {
  id: string;
  accountId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveCurrentWorkspaceProfileOptions {
  accountId: string;
  profileName: string;
  view?: Partial<WorkspaceChartViewSnapshot>;
}

export interface WorkspaceProfileLookup {
  accountId: string;
  profileName: string;
}

export interface BuiltinWorkspaceProfileOptions {
  /** The current broker/account catalog; retain the broker's exact identifiers. */
  symbols?: readonly string[];
}

export type RestoreWorkspaceProfileResult =
  | { status: 'restored'; profile: LocalWorkspaceProfile }
  | { status: 'missing'; profile: null };

interface LocalWorkspaceProfileRegistry {
  schemaVersion: typeof LOCAL_WORKSPACE_SCHEMA_VERSION;
  profiles: LocalWorkspaceProfile[];
}

type WorkspaceProfileStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export class LocalWorkspaceProfileError extends Error {
  readonly code: 'INVALID_ACCOUNT' | 'INVALID_NAME' | 'PRESET_UNAVAILABLE' | 'STORAGE_UNAVAILABLE' | 'STORAGE_WRITE_FAILED';

  constructor(
    code: LocalWorkspaceProfileError['code'],
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'LocalWorkspaceProfileError';
    this.code = code;
  }
}

const emptyRegistry = (): LocalWorkspaceProfileRegistry => ({
  schemaVersion: LOCAL_WORKSPACE_SCHEMA_VERSION,
  profiles: [],
});

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const normalizeAccountId = (value: unknown): string => {
  const accountId = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  if (!accountId || accountId.length > MAX_ACCOUNT_ID_LENGTH) {
    throw new LocalWorkspaceProfileError(
      'INVALID_ACCOUNT',
      `Account ID must contain between 1 and ${MAX_ACCOUNT_ID_LENGTH} characters.`,
    );
  }
  return accountId;
};

const normalizeProfileName = (value: unknown): string => {
  const profileName = typeof value === 'string' ? value.trim() : '';
  if (!profileName || profileName.length > MAX_PROFILE_NAME_LENGTH) {
    throw new LocalWorkspaceProfileError(
      'INVALID_NAME',
      `Workspace name must contain between 1 and ${MAX_PROFILE_NAME_LENGTH} characters.`,
    );
  }
  return profileName;
};

const normalizeSymbol = (value: unknown): string => {
  const symbol = typeof value === 'string' ? value.trim() : '';
  // Broker identifiers are opaque. Preserve their case, punctuation and suffix;
  // only reject control characters and unbounded input from corrupt storage.
  // eslint-disable-next-line no-control-regex -- Intentional ASCII control-char (0x00-0x1F, 0x7F) guard for symbols; \p{Cc} would also match 0x80-0x9F.
  return symbol.length <= 160 && !/[\u0000-\u001f\u007f]/.test(symbol) ? symbol : '';
};

const normalizeSymbolList = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map(normalizeSymbol).filter(Boolean))).slice(0, MAX_SYMBOLS_PER_LIST);
};

const normalizeTimeframe = (value: unknown): WorkspaceTimeframe => (
  TIMEFRAMES.includes(value as WorkspaceTimeframe) ? value as WorkspaceTimeframe : 'M5'
);

const normalizeChartType = (value: unknown): WorkspaceChartType => (
  CHART_TYPES.includes(value as WorkspaceChartType) ? value as WorkspaceChartType : 'candlestick'
);

const normalizePositiveNumber = (value: unknown, fallback: number): number => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
};

const normalizeOptionalDockHeight = (value: unknown): number | null => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 80 && numeric <= 2_000 ? numeric : null;
};

const normalizeTimestamp = (value: unknown, fallback: string): string => {
  if (typeof value !== 'string') return fallback;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : fallback;
};

const normalizeWatchlists = (value: unknown): Watchlist[] => {
  if (!Array.isArray(value)) return [];

  return value.slice(0, MAX_WATCHLISTS).flatMap((candidate, index) => {
    if (!isRecord(candidate)) return [];
    const id = typeof candidate.id === 'string' ? candidate.id.trim().slice(0, 100) : '';
    const name = typeof candidate.name === 'string' ? candidate.name.trim().slice(0, 100) : '';
    if (!id || !name) return [];

    const createdAt = normalizePositiveNumber(candidate.createdAt, Date.now() + index);
    const updatedAt = normalizePositiveNumber(candidate.updatedAt, createdAt);
    return [{
      id,
      name,
      symbols: normalizeSymbolList(candidate.symbols),
      isDefault: candidate.isDefault === true,
      createdAt,
      updatedAt,
    }];
  });
};

const DEFAULT_MARKET_WATCH_OPTIONS: WorkspaceMarketWatchOptions = {
  useSystemColors: true,
  showMilliseconds: false,
  autoRemoveExpired: false,
  autoArrange: true,
  showGrid: true,
};

const normalizeMarketWatchOptions = (value: unknown): WorkspaceMarketWatchOptions => {
  const record = isRecord(value) ? value : {};
  return {
    useSystemColors: typeof record.useSystemColors === 'boolean'
      ? record.useSystemColors
      : DEFAULT_MARKET_WATCH_OPTIONS.useSystemColors,
    showMilliseconds: typeof record.showMilliseconds === 'boolean'
      ? record.showMilliseconds
      : DEFAULT_MARKET_WATCH_OPTIONS.showMilliseconds,
    autoRemoveExpired: typeof record.autoRemoveExpired === 'boolean'
      ? record.autoRemoveExpired
      : DEFAULT_MARKET_WATCH_OPTIONS.autoRemoveExpired,
    autoArrange: typeof record.autoArrange === 'boolean'
      ? record.autoArrange
      : DEFAULT_MARKET_WATCH_OPTIONS.autoArrange,
    showGrid: typeof record.showGrid === 'boolean'
      ? record.showGrid
      : DEFAULT_MARKET_WATCH_OPTIONS.showGrid,
  };
};

const normalizeColumns = (value: unknown): WorkspaceMarketWatchColumn[] => {
  if (!Array.isArray(value)) return ['symbol', 'bid', 'ask', 'spread'];
  const columns = Array.from(new Set(
    value.filter((column): column is WorkspaceMarketWatchColumn => (
      MARKET_WATCH_COLUMNS.includes(column as WorkspaceMarketWatchColumn)
    )),
  ));
  return columns.length > 0 ? columns : ['symbol', 'bid', 'ask', 'spread'];
};

const normalizeSymbolSets = (value: unknown): Record<string, string[]> => {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value).slice(0, 100).flatMap(([name, symbols]) => {
    const normalizedName = name.trim().slice(0, 100);
    return normalizedName ? [[normalizedName, normalizeSymbolList(symbols)] as const] : [];
  });
  return Object.fromEntries(entries);
};

const normalizeSymbolSetColumns = (
  value: unknown,
): Record<string, WorkspaceMarketWatchColumn[]> => {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value).slice(0, 100).flatMap(([name, columns]) => {
    const normalizedName = name.trim().slice(0, 100);
    return normalizedName ? [[normalizedName, normalizeColumns(columns)] as const] : [];
  });
  return Object.fromEntries(entries);
};

const normalizeChartSettings = (value: unknown): WorkspaceChartSettingsSnapshot | null => {
  if (!isRecord(value)) return null;
  const globalProperties = normalizeChartProperties(
    isRecord(value.globalProperties) ? value.globalProperties : undefined,
  );
  const rawSymbolProperties = isRecord(value.symbolProperties) ? value.symbolProperties : {};
  const symbolProperties = Object.fromEntries(
    Object.entries(rawSymbolProperties).flatMap(([symbol, properties]) => {
      const normalizedSymbol = normalizeSymbol(symbol);
      if (!normalizedSymbol || !isRecord(properties)) return [];
      return [[normalizedSymbol, normalizeChartProperties(properties)] as const];
    }),
  );

  return {
    globalProperties,
    symbolProperties,
    volumeBarsDefaultMigrationVersion: Math.max(0, Number(value.volumeBarsDefaultMigrationVersion) || 0),
    periodSeparatorsDefaultMigrationVersion: Math.max(0, Number(value.periodSeparatorsDefaultMigrationVersion) || 0),
    chartShiftDefaultMigrationVersion: Math.max(0, Number(value.chartShiftDefaultMigrationVersion) || 0),
    ohlcDefaultMigrationVersion: Math.max(0, Number(value.ohlcDefaultMigrationVersion) || 0),
    ...(value.fineGridDefaultMigrationVersion !== undefined
      ? { fineGridDefaultMigrationVersion: Math.max(0, Number(value.fineGridDefaultMigrationVersion) || 0) }
      : {}),
  };
};

const isValidPanel = (value: unknown): value is DockPanelConfig => {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string'
    && value.id.length > 0
    && typeof value.component === 'string'
    && value.component.length > 0
    && (value.ratio === undefined || (Number.isFinite(value.ratio) && Number(value.ratio) >= 0))
  );
};

const isValidContainer = (value: unknown, depth = 0): value is DockContainer => {
  if (depth > 30 || !isRecord(value) || !Array.isArray(value.children)) return false;
  if (
    typeof value.id !== 'string'
    || !['root', 'split', 'tabs', 'panel'].includes(String(value.type))
    || !Number.isFinite(value.ratio)
    || Number(value.ratio) < 0
  ) return false;

  return value.children.every((child) => (
    isRecord(child) && Array.isArray(child.children)
      ? isValidContainer(child, depth + 1)
      : isValidPanel(child)
  ));
};

const normalizeDockLayout = (value: unknown): DockLayout | null => {
  if (!isRecord(value) || !isValidContainer(value.root) || !Array.isArray(value.floatingPanels)) {
    return null;
  }
  if (!value.floatingPanels.every((panel) => isValidContainer(panel))) return null;
  if (typeof value.version !== 'string' || !value.version) return null;
  return cloneJson(value as unknown as DockLayout);
};

const readJson = (storage: WorkspaceProfileStorage, key: string): unknown => {
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const normalizeStoredProfile = (value: unknown): LocalWorkspaceProfile | null => {
  if (!isRecord(value) || value.schemaVersion !== LOCAL_WORKSPACE_SCHEMA_VERSION) return null;

  let accountId: string;
  let name: string;
  try {
    accountId = normalizeAccountId(value.accountId);
    name = normalizeProfileName(value.name);
  } catch {
    return null;
  }

  if (!isRecord(value.state)) return null;
  const dockLayout = normalizeDockLayout(value.state.dockLayout);
  const chartSettings = normalizeChartSettings(value.state.chartSettings);
  if (!dockLayout || !chartSettings) return null;

  const rawChartView = isRecord(value.state.chartView) ? value.state.chartView : {};
  const rawMarketWatch = isRecord(value.state.marketWatch) ? value.state.marketWatch : {};
  const watchlists = normalizeWatchlists(rawMarketWatch.watchlists);
  const requestedActiveWatchlist = typeof rawMarketWatch.activeWatchlistId === 'string'
    ? rawMarketWatch.activeWatchlistId
    : '';
  const activeWatchlistId = watchlists.some((watchlist) => watchlist.id === requestedActiveWatchlist)
    ? requestedActiveWatchlist
    : (watchlists[0]?.id ?? '');
  const now = new Date().toISOString();
  const id = typeof value.id === 'string' && value.id ? value.id : `${accountId}:${name.toLocaleLowerCase()}`;
  const createdAt = normalizeTimestamp(value.createdAt, now);
  const updatedAt = normalizeTimestamp(value.updatedAt, now);
  // Earlier Save As retained an autogenerated preset's identity and creation
  // time. A later update marks that record as an intentional user override.
  const isSavedOverride = value.origin === 'saved'
    || (id.startsWith('local-builtin-') && createdAt !== updatedAt);

  return {
    schemaVersion: LOCAL_WORKSPACE_SCHEMA_VERSION,
    ...(isSavedOverride ? { origin: 'saved' as const } : {}),
    id,
    accountId,
    name,
    createdAt,
    updatedAt,
    state: {
      dockLayout,
      chartView: {
        selectedSymbol: normalizeSymbol(rawChartView.selectedSymbol),
        timeframe: normalizeTimeframe(rawChartView.timeframe),
        chartType: normalizeChartType(rawChartView.chartType),
        orderVolume: normalizePositiveNumber(rawChartView.orderVolume, 0.01),
        dockHeight: normalizeOptionalDockHeight(rawChartView.dockHeight),
      },
      chartSettings,
      marketWatch: {
        watchlists,
        activeWatchlistId,
        hiddenSymbols: normalizeSymbolList(rawMarketWatch.hiddenSymbols),
        columns: normalizeColumns(rawMarketWatch.columns),
        options: normalizeMarketWatchOptions(rawMarketWatch.options),
        symbolSets: normalizeSymbolSets(rawMarketWatch.symbolSets),
        symbolSetColumns: normalizeSymbolSetColumns(rawMarketWatch.symbolSetColumns),
      },
    },
  };
};

const profileMatches = (
  profile: Pick<LocalWorkspaceProfile, 'accountId' | 'name'>,
  accountId: string,
  profileName: string,
): boolean => (
  profile.accountId === accountId
  && profile.name.toLocaleLowerCase() === profileName.toLocaleLowerCase()
);

export class LocalWorkspaceProfileService {
  constructor(
    private readonly storageOverride?: WorkspaceProfileStorage,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private getStorage(): WorkspaceProfileStorage {
    const storage = this.storageOverride
      ?? (typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined);
    if (!storage) {
      throw new LocalWorkspaceProfileError(
        'STORAGE_UNAVAILABLE',
        'Workspace profiles are unavailable because local storage is not accessible.',
      );
    }
    return storage;
  }

  private readRegistry(): LocalWorkspaceProfileRegistry {
    const rawRegistry = readJson(this.getStorage(), LOCAL_WORKSPACE_PROFILES_STORAGE_KEY);
    if (!isRecord(rawRegistry) || rawRegistry.schemaVersion !== LOCAL_WORKSPACE_SCHEMA_VERSION) {
      return emptyRegistry();
    }

    const profiles = Array.isArray(rawRegistry.profiles)
      ? rawRegistry.profiles.map(normalizeStoredProfile).filter((profile): profile is LocalWorkspaceProfile => (
        profile !== null && (profile.origin === 'saved' || !profile.id.startsWith('local-builtin-'))
      ))
      : [];
    return { schemaVersion: LOCAL_WORKSPACE_SCHEMA_VERSION, profiles };
  }

  private writeRegistry(registry: LocalWorkspaceProfileRegistry): void {
    try {
      this.getStorage().setItem(LOCAL_WORKSPACE_PROFILES_STORAGE_KEY, JSON.stringify(registry));
    } catch (error) {
      throw new LocalWorkspaceProfileError(
        'STORAGE_WRITE_FAILED',
        'The workspace could not be saved to this device.',
        { cause: error },
      );
    }
  }

  captureCurrentWorkspaceProfile(options: SaveCurrentWorkspaceProfileOptions): LocalWorkspaceProfile {
    const accountId = normalizeAccountId(options.accountId);
    const name = normalizeProfileName(options.profileName);
    const storage = this.getStorage();
    const appState = useAppStore.getState();
    const chartSettings = useChartSettingsStore.getState();
    const watchlistState = useWatchlistStore.getState();
    const currentDate = this.now();
    const timestamp = currentDate.toISOString();

    const selectedSymbol = options.view?.selectedSymbol
      ?? storage.getItem(SELECTED_SYMBOL_STORAGE_KEY)
      ?? appState.selectedSymbol;
    const timeframe = options.view?.timeframe ?? storage.getItem(TIMEFRAME_STORAGE_KEY);
    const chartType = options.view?.chartType ?? storage.getItem(CHART_TYPE_STORAGE_KEY);
    const dockHeight = options.view?.dockHeight ?? storage.getItem(DOCK_HEIGHT_STORAGE_KEY);

    return {
      schemaVersion: LOCAL_WORKSPACE_SCHEMA_VERSION,
      origin: 'saved',
      id: `local-ws-${currentDate.getTime()}-${Math.random().toString(36).slice(2, 9)}`,
      accountId,
      name,
      createdAt: timestamp,
      updatedAt: timestamp,
      state: {
        dockLayout: cloneJson(useDockLayoutStore.getState().layout),
        chartView: {
          selectedSymbol: normalizeSymbol(selectedSymbol),
          timeframe: normalizeTimeframe(timeframe),
          chartType: normalizeChartType(chartType),
          orderVolume: normalizePositiveNumber(options.view?.orderVolume ?? appState.orderVolume, 0.01),
          dockHeight: normalizeOptionalDockHeight(dockHeight),
        },
        chartSettings: {
          globalProperties: cloneJson(chartSettings.globalProperties),
          symbolProperties: cloneJson(chartSettings.symbolProperties),
          volumeBarsDefaultMigrationVersion: chartSettings.volumeBarsDefaultMigrationVersion,
          periodSeparatorsDefaultMigrationVersion: chartSettings.periodSeparatorsDefaultMigrationVersion,
          chartShiftDefaultMigrationVersion: chartSettings.chartShiftDefaultMigrationVersion,
          ohlcDefaultMigrationVersion: chartSettings.ohlcDefaultMigrationVersion,
          fineGridDefaultMigrationVersion: chartSettings.fineGridDefaultMigrationVersion,
        },
        marketWatch: {
          watchlists: cloneJson(watchlistState.watchlists),
          activeWatchlistId: watchlistState.activeWatchlistId,
          hiddenSymbols: normalizeSymbolList(readJson(storage, HIDDEN_SYMBOLS_STORAGE_KEY)),
          columns: normalizeColumns(readJson(storage, MARKET_WATCH_COLUMNS_STORAGE_KEY)),
          options: normalizeMarketWatchOptions(readJson(storage, MARKET_WATCH_OPTIONS_STORAGE_KEY)),
          symbolSets: normalizeSymbolSets(readJson(storage, MARKET_WATCH_SYMBOL_SETS_STORAGE_KEY)),
          symbolSetColumns: normalizeSymbolSetColumns(
            readJson(storage, MARKET_WATCH_SYMBOL_SET_COLUMNS_STORAGE_KEY),
          ),
        },
      },
    };
  }

  saveCurrentWorkspaceProfile(options: SaveCurrentWorkspaceProfileOptions): LocalWorkspaceProfile {
    const captured = this.captureCurrentWorkspaceProfile(options);
    const registry = this.readRegistry();
    const existingIndex = registry.profiles.findIndex((profile) => (
      profileMatches(profile, captured.accountId, captured.name)
    ));

    if (existingIndex >= 0) {
      const existing = registry.profiles[existingIndex];
      captured.id = existing.id;
      captured.createdAt = existing.createdAt;
      registry.profiles[existingIndex] = captured;
    } else {
      const accountProfileCount = registry.profiles.filter(
        (profile) => profile.accountId === captured.accountId,
      ).length;
      if (accountProfileCount >= MAX_PROFILES_PER_ACCOUNT) {
        throw new LocalWorkspaceProfileError(
          'STORAGE_WRITE_FAILED',
          `A maximum of ${MAX_PROFILES_PER_ACCOUNT} workspace profiles can be saved per account.`,
        );
      }
      registry.profiles.push(captured);
    }

    this.writeRegistry(registry);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('workspace:profile-saved', { detail: cloneJson(captured) }));
    }
    return cloneJson(captured);
  }

  getWorkspaceProfile(lookup: WorkspaceProfileLookup): LocalWorkspaceProfile | null {
    const accountId = normalizeAccountId(lookup.accountId);
    const profileName = normalizeProfileName(lookup.profileName);
    const profile = this.readRegistry().profiles.find((candidate) => (
      profileMatches(candidate, accountId, profileName)
    ));
    return profile ? cloneJson(profile) : null;
  }

  listWorkspaceProfiles(accountIdValue: string): WorkspaceProfileSummary[] {
    const accountId = normalizeAccountId(accountIdValue);
    return this.readRegistry().profiles
      .filter((profile) => profile.accountId === accountId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map(({ id, name, createdAt, updatedAt }) => ({
        id,
        accountId,
        name,
        createdAt,
        updatedAt,
      }));
  }

  restoreWorkspaceProfile(lookup: WorkspaceProfileLookup): RestoreWorkspaceProfileResult {
    const profile = this.getWorkspaceProfile(lookup);
    if (!profile) return { status: 'missing', profile: null };

    return this.applyWorkspaceProfile(profile);
  }

  private applyWorkspaceProfile(profile: LocalWorkspaceProfile): RestoreWorkspaceProfileResult {
    const normalized = normalizeStoredProfile(profile);
    if (!normalized) return { status: 'missing', profile: null };
    const storage = this.getStorage();

    useDockLayoutStore.getState().setLayout(cloneJson(normalized.state.dockLayout));
    const volumeMigrated = applyVolumeBarsDefaultMigration(
      cloneJson(normalized.state.chartSettings.globalProperties),
      cloneJson(normalized.state.chartSettings.symbolProperties),
      normalized.state.chartSettings.volumeBarsDefaultMigrationVersion,
    );
    useChartSettingsStore.setState({
      globalProperties: volumeMigrated.globalProperties,
      symbolProperties: volumeMigrated.symbolProperties,
      volumeBarsDefaultMigrationVersion: Math.max(
        normalized.state.chartSettings.volumeBarsDefaultMigrationVersion,
        volumeMigrated.volumeBarsDefaultMigrationVersion,
      ),
      periodSeparatorsDefaultMigrationVersion: normalized.state.chartSettings.periodSeparatorsDefaultMigrationVersion,
      chartShiftDefaultMigrationVersion: normalized.state.chartSettings.chartShiftDefaultMigrationVersion,
      ohlcDefaultMigrationVersion: normalized.state.chartSettings.ohlcDefaultMigrationVersion,
      ...(normalized.state.chartSettings.fineGridDefaultMigrationVersion !== undefined
        ? { fineGridDefaultMigrationVersion: normalized.state.chartSettings.fineGridDefaultMigrationVersion }
        : {}),
    });
    useWatchlistStore.setState({
      watchlists: cloneJson(normalized.state.marketWatch.watchlists),
      activeWatchlistId: normalized.state.marketWatch.activeWatchlistId,
    });

    const { chartView, marketWatch } = normalized.state;
    if (chartView.selectedSymbol) {
      storage.setItem(SELECTED_SYMBOL_STORAGE_KEY, chartView.selectedSymbol);
      useAppStore.getState().setSelectedSymbol(chartView.selectedSymbol);
    } else {
      storage.removeItem(SELECTED_SYMBOL_STORAGE_KEY);
    }
    storage.setItem(TIMEFRAME_STORAGE_KEY, chartView.timeframe);
    storage.setItem(CHART_TYPE_STORAGE_KEY, chartView.chartType);
    if (chartView.dockHeight !== null) {
      storage.setItem(DOCK_HEIGHT_STORAGE_KEY, String(chartView.dockHeight));
    }
    useAppStore.getState().setOrderVolume(chartView.orderVolume);

    storage.setItem(HIDDEN_SYMBOLS_STORAGE_KEY, JSON.stringify(marketWatch.hiddenSymbols));
    storage.setItem(MARKET_WATCH_COLUMNS_STORAGE_KEY, JSON.stringify(marketWatch.columns));
    storage.setItem(MARKET_WATCH_OPTIONS_STORAGE_KEY, JSON.stringify(marketWatch.options));
    storage.setItem(MARKET_WATCH_SYMBOL_SETS_STORAGE_KEY, JSON.stringify(marketWatch.symbolSets));
    storage.setItem(
      MARKET_WATCH_SYMBOL_SET_COLUMNS_STORAGE_KEY,
      JSON.stringify(marketWatch.symbolSetColumns),
    );

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('change-timeframe', {
        detail: { timeframe: chartView.timeframe },
      }));
      window.dispatchEvent(new CustomEvent('change-chart-type', {
        detail: { chartType: chartView.chartType },
      }));
      if (chartView.selectedSymbol) {
        window.dispatchEvent(new CustomEvent('chartSymbolChanged', {
          detail: { symbol: chartView.selectedSymbol, timeframe: chartView.timeframe },
        }));
      }
      window.dispatchEvent(new CustomEvent(MARKET_WATCH_PROFILE_RESTORED_EVENT, {
        detail: cloneJson(marketWatch),
      }));
      window.dispatchEvent(new CustomEvent(WORKSPACE_PROFILE_RESTORED_EVENT, {
        detail: cloneJson(normalized),
      }));
    }

    return { status: 'restored', profile: cloneJson(normalized) };
  }

  deleteWorkspaceProfile(lookup: WorkspaceProfileLookup): boolean {
    const accountId = normalizeAccountId(lookup.accountId);
    const profileName = normalizeProfileName(lookup.profileName);
    const registry = this.readRegistry();
    const nextProfiles = registry.profiles.filter((profile) => (
      !profileMatches(profile, accountId, profileName)
    ));
    if (nextProfiles.length === registry.profiles.length) return false;
    this.writeRegistry({ ...registry, profiles: nextProfiles });
    return true;
  }

  restoreBuiltinWorkspaceProfile(
    lookup: WorkspaceProfileLookup,
    options: BuiltinWorkspaceProfileOptions = {},
  ): RestoreWorkspaceProfileResult {
    const accountId = normalizeAccountId(lookup.accountId);
    const profileName = normalizeBuiltinProfileName(lookup.profileName);
    const saved = this.getWorkspaceProfile({ accountId, profileName });
    return this.applyWorkspaceProfile(saved ?? createBuiltinWorkspaceProfile(accountId, profileName, options));
  }
}

export const localWorkspaceProfiles = new LocalWorkspaceProfileService();

export const captureCurrentWorkspaceProfile = (
  options: SaveCurrentWorkspaceProfileOptions,
): LocalWorkspaceProfile => localWorkspaceProfiles.captureCurrentWorkspaceProfile(options);

export const saveCurrentWorkspaceProfile = (
  options: SaveCurrentWorkspaceProfileOptions,
): LocalWorkspaceProfile => localWorkspaceProfiles.saveCurrentWorkspaceProfile(options);

export const getWorkspaceProfile = (
  lookup: WorkspaceProfileLookup,
): LocalWorkspaceProfile | null => localWorkspaceProfiles.getWorkspaceProfile(lookup);

export const listWorkspaceProfiles = (
  accountId: string,
): WorkspaceProfileSummary[] => localWorkspaceProfiles.listWorkspaceProfiles(accountId);

export const restoreWorkspaceProfile = (
  lookup: WorkspaceProfileLookup,
): RestoreWorkspaceProfileResult => localWorkspaceProfiles.restoreWorkspaceProfile(lookup);

export const deleteWorkspaceProfile = (
  lookup: WorkspaceProfileLookup,
): boolean => localWorkspaceProfiles.deleteWorkspaceProfile(lookup);

export const BUILTIN_WORKSPACE_PROFILE_NAMES = ['Default', 'Euro', 'Market Overview'] as const;

const normalizeBuiltinProfileName = (value: string): typeof BUILTIN_WORKSPACE_PROFILE_NAMES[number] => {
  const requested = normalizeProfileName(value);
  const name = BUILTIN_WORKSPACE_PROFILE_NAMES.find(candidate => (
    candidate.toLowerCase() === requested.toLowerCase()
  ));
  if (!name) {
    throw new LocalWorkspaceProfileError('INVALID_NAME', `Unknown built-in workspace profile "${requested}".`);
  }
  return name;
};

const resolvePresetSymbols = (requested: readonly string[], catalog: readonly string[]): string[] => {
  const symbols = Array.from(new Set(catalog.map(normalizeSymbol).filter(Boolean)));
  return requested.flatMap(base => {
    const exact = symbols.find(symbol => symbol.toUpperCase() === base);
    // Presets describe currency/metals pairs. Resolve that description to a
    // catalog identifier once; saved user symbols never undergo this matching.
    const resolved = exact ?? symbols.find(symbol => symbol.toUpperCase().startsWith(base));
    return resolved ? [resolved] : [];
  });
};

const createPresetChartArea = (
  symbols: readonly string[],
  timeframe: WorkspaceTimeframe,
): DockContainer => {
  const rows: DockContainer[] = [];
  for (let index = 0; index < symbols.length; index += 2) {
    const rowSymbols = symbols.slice(index, index + 2);
    rows.push({
      id: `profile-chart-row-${rows.length + 1}`,
      type: 'split',
      direction: 'horizontal',
      ratio: 1 / Math.ceil(symbols.length / 2),
      children: rowSymbols.map((symbol, offset) => ({
        id: `profile-chart-${index + offset + 1}`,
        title: `${symbol},${timeframe}`,
        component: 'Chart',
        props: { symbol, timeframe },
        ratio: 1 / rowSymbols.length,
        closable: true,
        floatable: true,
      })),
    });
  }
  return {
    id: 'profile-chart-area',
    type: 'split',
    direction: 'vertical',
    ratio: 0.75,
    children: rows,
  };
};

export const createBuiltinWorkspaceProfile = (
  accountIdValue: string,
  profileNameValue: string,
  options: BuiltinWorkspaceProfileOptions = {},
): LocalWorkspaceProfile => {
  const accountId = normalizeAccountId(accountIdValue);
  const profileName = normalizeBuiltinProfileName(profileNameValue);
  const now = new Date().toISOString();
  const dockLayout = dockManager.getDefaultLayout();
  let primarySymbol: string = DEFAULT_CHART_SYMBOL;
  let primaryTimeframe: WorkspaceTimeframe = DEFAULT_CHART_TIMEFRAME;

  if (profileName !== 'Default') {
    primaryTimeframe = profileName === 'Euro' ? 'M15' : 'H1';
    const requested = profileName === 'Euro'
      ? ['EURUSD', 'EURGBP', 'EURJPY', 'EURCHF']
      : ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD'];
    const symbols = resolvePresetSymbols(requested, options.symbols ?? []);
    if (symbols.length === 0) {
      throw new LocalWorkspaceProfileError(
        'PRESET_UNAVAILABLE',
        `The "${profileName}" profile has no supported instruments in the current broker catalog.`,
      );
    }
    primarySymbol = symbols[0];
    const center = dockLayout.root.children.find(child => child.id === 'center-main');
    if (center && 'children' in center) {
      center.children = center.children.map(child => (
        child.id === 'chart-default-container' ? createPresetChartArea(symbols, primaryTimeframe) : child
      ));
    }
  }

  const chartSettings = useChartSettingsStore.getState();
  const watchlistState = useWatchlistStore.getState();

  return {
    schemaVersion: LOCAL_WORKSPACE_SCHEMA_VERSION,
    id: `local-builtin-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    accountId,
    name: profileName,
    createdAt: now,
    updatedAt: now,
    state: {
      dockLayout,
      chartView: {
        selectedSymbol: primarySymbol,
        timeframe: primaryTimeframe,
        chartType: 'candlestick',
        orderVolume: 0.01,
        dockHeight: null,
      },
      chartSettings: {
        globalProperties: cloneJson(chartSettings.globalProperties),
        symbolProperties: cloneJson(chartSettings.symbolProperties),
        volumeBarsDefaultMigrationVersion: chartSettings.volumeBarsDefaultMigrationVersion,
        periodSeparatorsDefaultMigrationVersion: chartSettings.periodSeparatorsDefaultMigrationVersion,
        chartShiftDefaultMigrationVersion: chartSettings.chartShiftDefaultMigrationVersion,
        ohlcDefaultMigrationVersion: chartSettings.ohlcDefaultMigrationVersion,
        fineGridDefaultMigrationVersion: chartSettings.fineGridDefaultMigrationVersion,
      },
      marketWatch: {
        watchlists: cloneJson(watchlistState.watchlists),
        activeWatchlistId: watchlistState.activeWatchlistId,
        hiddenSymbols: [],
        columns: ['symbol', 'bid', 'ask', 'dailyChange'],
        options: {
          useSystemColors: false,
          showMilliseconds: false,
          autoRemoveExpired: false,
          autoArrange: true,
          showGrid: true,
        },
        symbolSets: {},
        symbolSetColumns: {},
      },
    },
  };
};

export const restoreBuiltinWorkspaceProfile = (
  accountOrName: string,
  maybeProfileName?: string,
  options: BuiltinWorkspaceProfileOptions = {},
): RestoreWorkspaceProfileResult => {
  const effectiveAccountId = maybeProfileName ? (accountOrName || 'default') : 'default';
  const effectiveProfileName = maybeProfileName || accountOrName;
  return localWorkspaceProfiles.restoreBuiltinWorkspaceProfile({
    accountId: effectiveAccountId,
    profileName: effectiveProfileName,
  }, options);
};

