/**
 * Chart Template Store with Zustand + Persist
 * Manages per-account chart configuration templates with automatic persistence
 * Similar to MT5 chart templates functionality
 */

import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { storeDevtoolsOptions } from './storeDevtools';
import {
  getCommittedBrokerAccountSessionScope,
  getCommittedBrokerAccountSessionScopeKey,
  onCommittedBrokerAccountSessionScopeChange,
  onSessionChange,
  type CommittedBrokerAccountSessionScope,
} from '../services/brokerSession';
import type { ChartType, Timeframe } from '../types/chart';
import type {
  AppliedPrice,
  IndicatorLineStyle,
  IndicatorLineWidth,
  IndicatorWindowMode,
} from '../features/trading-chart/model/indicatorSpecs';
import {
  defaultChartProperties,
  type ChartGridLineStyle,
  type ChartGridType,
  type ChartProperties,
  type ColorScheme,
} from './useChartSettingsStore';

export interface ChartTemplateIndicator {
  id: string;
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  params?: Record<string, unknown>;
  visible: boolean;
  color?: string;
  lineWidth?: IndicatorLineWidth;
  lineStyle?: IndicatorLineStyle;
  appliedPrice?: AppliedPrice;
  upperColor?: string;
  lowerColor?: string;
  window?: IndicatorWindowMode;
}

const cloneTemplateIndicators = (
  indicators: readonly ChartTemplateIndicator[] = [],
): ChartTemplateIndicator[] => indicators.map((indicator) => {
  const clonedParams = { ...(indicator.parameters ?? indicator.params ?? {}) };
  const cloned: ChartTemplateIndicator = {
    id: indicator.id,
    name: indicator.name,
    type: indicator.type,
    parameters: clonedParams,
    visible: indicator.visible !== false,
  };
  if (indicator.params !== undefined) cloned.params = { ...indicator.params };
  if (indicator.color !== undefined) cloned.color = indicator.color;
  if (indicator.lineWidth !== undefined) cloned.lineWidth = indicator.lineWidth;
  if (indicator.lineStyle !== undefined) cloned.lineStyle = indicator.lineStyle;
  if (indicator.appliedPrice !== undefined) cloned.appliedPrice = indicator.appliedPrice;
  if (indicator.upperColor !== undefined) cloned.upperColor = indicator.upperColor;
  if (indicator.lowerColor !== undefined) cloned.lowerColor = indicator.lowerColor;
  if (indicator.window !== undefined) cloned.window = indicator.window;
  return cloned;
});

// Template interface matching chart configuration
export interface ChartTemplate {
  id: string;
  name: string;
  chartType: ChartType;
  timeframe: Timeframe;
  showGrid: boolean;
  gridType?: ChartGridType;
  gridLineStyle?: ChartGridLineStyle;
  showVolumes: boolean;
  indicators: ChartTemplateIndicator[];
  drawingTools: Array<{
    id: string;
    type: string;
    data: unknown;
  }>;
  colors: {
    background: string;
    grid: string;
    candle: {
      up: string;
      down: string;
      border: string;
    };
    volume: {
      up: string;
      down: string;
    };
  };
  colorScheme?: ColorScheme;
  chartColors?: ChartProperties['colors'];
  createdAt: number;
  isDefault?: boolean;
}

type TemplateConfigInput = Omit<ChartTemplate, 'id' | 'name' | 'createdAt' | 'isDefault'>;

interface TemplateState {
  sessionScope: string | null;
  scopedTemplates: Record<string, ChartTemplate[]>;
  templates: ChartTemplate[];

  // Actions
  saveTemplate: (template: Omit<ChartTemplate, 'id' | 'createdAt'>) => ChartTemplate | null;
  loadTemplate: (id: string) => ChartTemplate | null;
  deleteTemplate: (id: string) => void;
  updateTemplate: (id: string, updates: Partial<ChartTemplate>) => void;
  listTemplates: () => ChartTemplate[];
  getTemplateById: (id: string) => ChartTemplate | null;
  resetToDefaults: () => void;
}

const DEFAULT_TEMPLATE_IDS = new Set(['default']);
const REMOVED_BUILTIN_TEMPLATE_IDS = new Set(['clean-chart', 'technical-analysis']);

export const DEFAULT_TEMPLATE_COLORS: ChartTemplate['colors'] = {
  background: defaultChartProperties.colors.background,
  grid: '#2b2b2b',
  candle: {
    up: defaultChartProperties.colors.bullCandle,
    down: defaultChartProperties.colors.bearCandle,
    border: defaultChartProperties.colors.barUp,
  },
  volume: {
    up: defaultChartProperties.colors.bullCandle,
    down: defaultChartProperties.colors.bearCandle,
  },
};

const cloneTemplateColors = (
  colors?: Partial<ChartTemplate['colors']>,
): ChartTemplate['colors'] => ({
  background: colors?.background ?? DEFAULT_TEMPLATE_COLORS.background,
  grid: colors?.grid ?? DEFAULT_TEMPLATE_COLORS.grid,
  candle: {
    up: colors?.candle?.up ?? DEFAULT_TEMPLATE_COLORS.candle.up,
    down: colors?.candle?.down ?? DEFAULT_TEMPLATE_COLORS.candle.down,
    border: colors?.candle?.border ?? DEFAULT_TEMPLATE_COLORS.candle.border,
  },
  volume: {
    up: colors?.volume?.up ?? DEFAULT_TEMPLATE_COLORS.volume.up,
    down: colors?.volume?.down ?? DEFAULT_TEMPLATE_COLORS.volume.down,
  },
});

const cloneDrawingTools = (
  drawingTools: ChartTemplate['drawingTools'] = [],
): ChartTemplate['drawingTools'] => drawingTools.map((tool) => ({
  id: tool.id,
  type: tool.type,
  data: tool.data && typeof tool.data === 'object'
    ? JSON.parse(JSON.stringify(tool.data))
    : tool.data,
}));

const cloneTemplate = (template: ChartTemplate): ChartTemplate => ({
  ...template,
  indicators: cloneTemplateIndicators(template.indicators),
  drawingTools: cloneDrawingTools(template.drawingTools),
  colors: cloneTemplateColors(template.colors),
  ...(template.chartColors ? { chartColors: { ...template.chartColors } } : {}),
});

const createDefaultTemplates = (): ChartTemplate[] => [
  {
    id: 'default',
    name: 'Default',
    chartType: 'candlestick',
    timeframe: 'M1',
    showGrid: true,
    showVolumes: false,
    indicators: [],
    drawingTools: [],
    colors: cloneTemplateColors(DEFAULT_TEMPLATE_COLORS),
    createdAt: Date.now(),
    isDefault: true,
  },
];

// Built-in default templates (MT5-inspired)
const defaultTemplates: ChartTemplate[] = createDefaultTemplates();

export const isAuthenticatedTemplateScopeKey = (
  scopeKey: string | null | undefined,
): scopeKey is string => {
  if (typeof scopeKey !== 'string' || !scopeKey.startsWith('authenticated|')) return false;
  const parts = scopeKey.split('|');
  return Boolean(parts[1]?.trim());
};

export const resolveAuthenticatedTemplateScopeKey = (
  scope?: CommittedBrokerAccountSessionScope,
): string | null => {
  if (
    typeof getCommittedBrokerAccountSessionScope !== 'function'
    || typeof getCommittedBrokerAccountSessionScopeKey !== 'function'
  ) {
    return null;
  }
  const effectiveScope = scope ?? getCommittedBrokerAccountSessionScope();
  if (!effectiveScope?.authenticated || !effectiveScope.accountId) return null;
  const scopeKey = getCommittedBrokerAccountSessionScopeKey(effectiveScope);
  return isAuthenticatedTemplateScopeKey(scopeKey) ? scopeKey : null;
};

const resolveCurrentTemplateScopeKey = (): string | null => {
  if (
    typeof getCommittedBrokerAccountSessionScope !== 'function'
    || typeof getCommittedBrokerAccountSessionScopeKey !== 'function'
  ) {
    return null;
  }
  return getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
};

const normalizeColorToken = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const stableNormalizeValue = (value: unknown): unknown => {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(stableNormalizeValue);
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => [key, stableNormalizeValue(entryValue)]);
    return Object.fromEntries(entries);
  }
  return value;
};

export const getTemplateConfigSignature = (template: TemplateConfigInput): string => {
  const normalizedColors = cloneTemplateColors(template.colors);
  const normalizedChartColors = template.chartColors
    ? Object.fromEntries(
        Object.entries(template.chartColors)
          .filter(([, value]) => value !== undefined)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, value]) => [key, normalizeColorToken(value)]),
      )
    : null;

  const normalizedIndicators = (template.indicators ?? [])
    .map((indicator) => ({
      type: String(indicator.type ?? '').trim().toLowerCase(),
      name: String(indicator.name ?? '').trim(),
      visible: indicator.visible !== false,
      parameters: stableNormalizeValue(indicator.parameters ?? indicator.params ?? {}),
      color: normalizeColorToken(indicator.color),
      lineWidth: indicator.lineWidth ?? null,
      lineStyle: indicator.lineStyle ?? null,
      appliedPrice: indicator.appliedPrice ?? null,
      upperColor: normalizeColorToken(indicator.upperColor),
      lowerColor: normalizeColorToken(indicator.lowerColor),
      window: indicator.window ?? null,
    }))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

  const normalizedDrawingTools = (template.drawingTools ?? [])
    .map((tool) => ({
      type: String(tool.type ?? '').trim(),
      data: stableNormalizeValue(tool.data),
    }))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

  return JSON.stringify({
    chartType: template.chartType,
    timeframe: template.timeframe,
    showGrid: Boolean(template.showGrid),
    gridType: template.gridType ?? 'mt5',
    gridLineStyle: template.gridLineStyle ?? 'dashed',
    showVolumes: Boolean(template.showVolumes),
    colorScheme: template.colorScheme ?? null,
    colors: {
      background: normalizeColorToken(normalizedColors.background),
      grid: normalizeColorToken(normalizedColors.grid),
      candle: {
        up: normalizeColorToken(normalizedColors.candle.up),
        down: normalizeColorToken(normalizedColors.candle.down),
        border: normalizeColorToken(normalizedColors.candle.border),
      },
      volume: {
        up: normalizeColorToken(normalizedColors.volume.up),
        down: normalizeColorToken(normalizedColors.volume.down),
      },
    },
    chartColors: normalizedChartColors,
    indicators: normalizedIndicators,
    drawingTools: normalizedDrawingTools,
  });
};

export const areTemplateConfigsEqual = (
  left: TemplateConfigInput,
  right: TemplateConfigInput,
): boolean => getTemplateConfigSignature(left) === getTemplateConfigSignature(right);

const sanitizeCustomTemplates = (rawTemplates: unknown): ChartTemplate[] => {
  if (!Array.isArray(rawTemplates)) return [];
  const seenIds = new Set<string>();
  const sanitized: ChartTemplate[] = [];

  for (const raw of rawTemplates) {
    if (!raw || typeof raw !== 'object') continue;
    const candidate = raw as Partial<ChartTemplate>;
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    if (!id || !name) continue;
    if (
      candidate.isDefault
      || DEFAULT_TEMPLATE_IDS.has(id)
      || REMOVED_BUILTIN_TEMPLATE_IDS.has(id)
      || seenIds.has(id)
    ) {
      continue;
    }
    seenIds.add(id);
    sanitized.push(cloneTemplate({
      ...(candidate as ChartTemplate),
      id,
      name,
      isDefault: false,
      createdAt: typeof candidate.createdAt === 'number' && Number.isFinite(candidate.createdAt)
        ? candidate.createdAt
        : Date.now(),
    }));
  }

  return sanitized;
};

export const useTemplateStore = create<TemplateState>()(
  devtools(
    persist(
      (set, get) => ({
        sessionScope: resolveCurrentTemplateScopeKey(),
        scopedTemplates: {},
        templates: defaultTemplates,

        saveTemplate: (template) => {
          const authScopeKey = resolveAuthenticatedTemplateScopeKey();
          if (!authScopeKey) {
            return null;
          }

          const trimmedName = template.name.trim();
          if (!trimmedName) {
            return null;
          }

          const normalizedIncoming: Omit<ChartTemplate, 'id' | 'createdAt'> = {
            ...template,
            name: trimmedName,
            indicators: cloneTemplateIndicators(template.indicators),
            drawingTools: cloneDrawingTools(template.drawingTools),
            colors: cloneTemplateColors(template.colors),
            ...(template.chartColors ? { chartColors: { ...template.chartColors } } : {}),
            isDefault: false,
          };
          const incomingSignature = getTemplateConfigSignature(normalizedIncoming);
          const normalizedNameKey = trimmedName.toLowerCase();

          let savedTemplate: ChartTemplate | null = null;

          set((state) => {
            const defaultList = state.templates.filter((t) => t.isDefault);
            const existingCustom = (
              state.sessionScope === authScopeKey
                ? state.templates.filter((t) => !t.isDefault)
                : (state.scopedTemplates[authScopeKey] ?? [])
            ).map(cloneTemplate);

            const sameNameIndex = existingCustom.findIndex(
              (t) => t.name.trim().toLowerCase() === normalizedNameKey,
            );
            const sameConfigIndex = existingCustom.findIndex(
              (t) => getTemplateConfigSignature(t) === incomingSignature,
            );

            let nextCustom: ChartTemplate[];

            if (sameNameIndex >= 0) {
              const target = existingCustom[sameNameIndex];
              const updated: ChartTemplate = {
                ...normalizedIncoming,
                id: target.id,
                name: trimmedName,
                createdAt: Date.now(),
                isDefault: false,
              };
              savedTemplate = updated;
              nextCustom = existingCustom
                .map((item, idx) => (idx === sameNameIndex ? updated : item))
                .filter((item) => (
                  item.id === updated.id
                  || getTemplateConfigSignature(item) !== incomingSignature
                ));
            } else if (sameConfigIndex >= 0) {
              const target = existingCustom[sameConfigIndex];
              const renamed: ChartTemplate = {
                ...normalizedIncoming,
                id: target.id,
                name: trimmedName,
                createdAt: Date.now(),
                isDefault: false,
              };
              savedTemplate = renamed;
              nextCustom = existingCustom
                .map((item, idx) => (idx === sameConfigIndex ? renamed : item))
                .filter((item) => (
                  item.id === renamed.id
                  || getTemplateConfigSignature(item) !== incomingSignature
                ));
            } else {
              const created: ChartTemplate = {
                ...normalizedIncoming,
                id: `template-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
                createdAt: Date.now(),
                isDefault: false,
              };
              savedTemplate = created;
              nextCustom = [...existingCustom, created];
            }

            return {
              sessionScope: authScopeKey,
              scopedTemplates: {
                ...state.scopedTemplates,
                [authScopeKey]: nextCustom,
              },
              templates: [...defaultList, ...nextCustom],
            };
          });

          return savedTemplate;
        },

        loadTemplate: (id) => {
          const state = get();
          return state.templates.find((t) => t.id === id) || null;
        },

        deleteTemplate: (id) => {
          const authScopeKey = resolveAuthenticatedTemplateScopeKey();
          set((state) => {
            // Prevent deletion of default templates
            const template = state.templates.find((t) => t.id === id);
            if (template?.isDefault) {
              console.warn('Cannot delete default templates');
              return state;
            }

            const nextTemplates = state.templates.filter((t) => t.id !== id);
            const nextCustom = nextTemplates.filter((t) => !t.isDefault).map(cloneTemplate);

            return {
              templates: nextTemplates,
              ...(authScopeKey
                ? {
                    sessionScope: authScopeKey,
                    scopedTemplates: {
                      ...state.scopedTemplates,
                      [authScopeKey]: nextCustom,
                    },
                  }
                : {}),
            };
          });
        },

        updateTemplate: (id, updates) => {
          const authScopeKey = resolveAuthenticatedTemplateScopeKey();
          set((state) => {
            // Prevent updating default templates
            const template = state.templates.find((t) => t.id === id);
            if (template?.isDefault) {
              console.warn('Cannot update default templates');
              return state;
            }

            const nextTemplates = state.templates.map((t) =>
              t.id === id
                ? {
                    ...t,
                    ...updates,
                    ...(updates.name !== undefined ? { name: updates.name.trim() || t.name } : {}),
                    ...(updates.indicators ? { indicators: cloneTemplateIndicators(updates.indicators) } : {}),
                    ...(updates.drawingTools ? { drawingTools: cloneDrawingTools(updates.drawingTools) } : {}),
                    ...(updates.colors ? { colors: cloneTemplateColors(updates.colors) } : {}),
                    ...(updates.chartColors ? { chartColors: { ...updates.chartColors } } : {}),
                  }
                : t,
            );
            const nextCustom = nextTemplates.filter((t) => !t.isDefault).map(cloneTemplate);

            return {
              templates: nextTemplates,
              ...(authScopeKey
                ? {
                    sessionScope: authScopeKey,
                    scopedTemplates: {
                      ...state.scopedTemplates,
                      [authScopeKey]: nextCustom,
                    },
                  }
                : {}),
            };
          });
        },

        listTemplates: () => {
          return get().templates;
        },

        getTemplateById: (id) => {
          return get().templates.find((t) => t.id === id) || null;
        },

        resetToDefaults: () => {
          const authScopeKey = resolveAuthenticatedTemplateScopeKey();
          set((state) => ({
            templates: createDefaultTemplates(),
            ...(authScopeKey
              ? {
                  sessionScope: authScopeKey,
                  scopedTemplates: {
                    ...state.scopedTemplates,
                    [authScopeKey]: [],
                  },
                }
              : {}),
          }));
        },
      }),
      {
        name: 'rtx5-chart-templates',
        // Persist only account-scoped custom templates (never expose custom templates without login)
        partialize: (state) => ({
          sessionScope: state.sessionScope,
          scopedTemplates: state.scopedTemplates,
        }),
        merge: (persisted, current) => {
          const persistedState = persisted as Partial<TemplateState> | undefined;
          const normalizedScopedTemplates: Record<string, ChartTemplate[]> = {};

          if (persistedState?.scopedTemplates && typeof persistedState.scopedTemplates === 'object') {
            for (const [scopeKey, rawList] of Object.entries(persistedState.scopedTemplates)) {
              if (!isAuthenticatedTemplateScopeKey(scopeKey)) continue;
              normalizedScopedTemplates[scopeKey] = sanitizeCustomTemplates(rawList);
            }
          }

          // Migrate legacy templates only when tied to a known authenticated scope.
          // Unscoped legacy custom templates are intentionally not loaded when logged out
          // or attached to arbitrary accounts.
          if (
            Array.isArray(persistedState?.templates)
            && isAuthenticatedTemplateScopeKey(persistedState?.sessionScope)
            && !normalizedScopedTemplates[persistedState.sessionScope]
          ) {
            normalizedScopedTemplates[persistedState.sessionScope] = sanitizeCustomTemplates(
              persistedState.templates,
            );
          }

          const activeAuthScopeKey = resolveAuthenticatedTemplateScopeKey();
          const activeCustomTemplates = activeAuthScopeKey
            ? (normalizedScopedTemplates[activeAuthScopeKey] ?? []).map(cloneTemplate)
            : [];

          return {
            ...current,
            sessionScope: activeAuthScopeKey ?? resolveCurrentTemplateScopeKey(),
            scopedTemplates: normalizedScopedTemplates,
            templates: [...createDefaultTemplates(), ...activeCustomTemplates],
          };
        },
      },
    ),
    storeDevtoolsOptions('template-store'),
  ),
);

const switchTemplateScope = (
  nextScopeKey: string | null,
  authenticated: boolean,
  forceResetActive = false,
): void => {
  const state = useTemplateStore.getState();
  if (!forceResetActive && state.sessionScope === nextScopeKey) return;

  const targetCustom = (
    !forceResetActive
    && authenticated
    && isAuthenticatedTemplateScopeKey(nextScopeKey)
    && Array.isArray(state.scopedTemplates[nextScopeKey])
  )
    ? state.scopedTemplates[nextScopeKey].map(cloneTemplate)
    : [];

  useTemplateStore.setState({
    sessionScope: forceResetActive ? null : nextScopeKey,
    templates: [...createDefaultTemplates(), ...targetCustom],
  });
};

if (typeof onCommittedBrokerAccountSessionScopeChange === 'function') {
  onCommittedBrokerAccountSessionScopeChange((nextScope) => {
    const nextScopeKey = typeof getCommittedBrokerAccountSessionScopeKey === 'function'
      ? getCommittedBrokerAccountSessionScopeKey(nextScope)
      : null;
    switchTemplateScope(nextScopeKey, Boolean(nextScope.authenticated && nextScope.accountId));
  });
}

if (typeof onSessionChange === 'function') {
  onSessionChange((reason) => {
    if (reason === 'token_rotation') return;
    const committedScope = typeof getCommittedBrokerAccountSessionScope === 'function'
      ? getCommittedBrokerAccountSessionScope()
      : null;
    const nextScopeKey = committedScope && typeof getCommittedBrokerAccountSessionScopeKey === 'function'
      ? getCommittedBrokerAccountSessionScopeKey(committedScope)
      : null;
    if (reason === 'logout') {
      switchTemplateScope(nextScopeKey, false, true);
      return;
    }
    const authenticated = Boolean(committedScope?.authenticated && committedScope?.accountId);
    switchTemplateScope(nextScopeKey, authenticated);
  });
}

// Selectors
export const useTemplates = () => useTemplateStore((state) => state.templates);
export const useDefaultTemplates = () =>
  useTemplateStore((state) => state.templates.filter((t) => t.isDefault));
export const useCustomTemplates = () =>
  useTemplateStore((state) => state.templates.filter((t) => !t.isDefault));
