/**
 * Chart Template Store with Zustand + Persist
 * Manages chart configuration templates with automatic persistence
 * Similar to MT5 chart templates functionality
 */

import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { storeDevtoolsOptions } from './storeDevtools';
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
  createdAt: number;
  isDefault?: boolean;
}

interface TemplateState {
  templates: ChartTemplate[];

  // Actions
  saveTemplate: (template: Omit<ChartTemplate, 'id' | 'createdAt'>) => ChartTemplate;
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

// Built-in default templates (MT5-inspired)
const defaultTemplates: ChartTemplate[] = [
  {
    id: 'default',
    name: 'Default',
    chartType: 'candlestick',
    timeframe: 'M1',
    showGrid: true,
    showVolumes: false,
    indicators: [],
    drawingTools: [],
    colors: DEFAULT_TEMPLATE_COLORS,
    createdAt: Date.now(),
    isDefault: true,
  },
];

export const useTemplateStore = create<TemplateState>()(
  devtools(
    persist(
      (set, get) => ({
        templates: defaultTemplates,

        saveTemplate: (template) => {
          const newTemplate: ChartTemplate = {
            ...template,
            indicators: cloneTemplateIndicators(template.indicators),
            id: `template-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
            createdAt: Date.now(),
            isDefault: false,
          };

          set((state) => ({
            templates: [...state.templates, newTemplate],
          }));

          return newTemplate;
        },

        loadTemplate: (id) => {
          const state = get();
          return state.templates.find((t) => t.id === id) || null;
        },

        deleteTemplate: (id) => {
          set((state) => {
            // Prevent deletion of default templates
            const template = state.templates.find((t) => t.id === id);
            if (template?.isDefault) {
              console.warn('Cannot delete default templates');
              return state;
            }

            return {
              templates: state.templates.filter((t) => t.id !== id),
            };
          });
        },

        updateTemplate: (id, updates) => {
          set((state) => {
            // Prevent updating default templates
            const template = state.templates.find((t) => t.id === id);
            if (template?.isDefault) {
              console.warn('Cannot update default templates');
              return state;
            }

            return {
              templates: state.templates.map((t) =>
                t.id === id
                  ? {
                      ...t,
                      ...updates,
                      ...(updates.indicators ? { indicators: cloneTemplateIndicators(updates.indicators) } : {}),
                    }
                  : t
              ),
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
          set({ templates: defaultTemplates });
        },
      }),
      {
        name: 'rtx5-chart-templates',
        // Persist all templates
        partialize: (state) => ({
          templates: state.templates,
        }),
        merge: (persisted, current) => {
          const persistedState = persisted as Partial<TemplateState> | undefined;
          const templates = Array.isArray(persistedState?.templates)
            ? persistedState.templates
                .filter((template) => !(template?.isDefault && REMOVED_BUILTIN_TEMPLATE_IDS.has(template.id)))
                .map((template) => {
                  const indicators = cloneTemplateIndicators(template?.indicators);
                  return template?.isDefault && DEFAULT_TEMPLATE_IDS.has(template.id)
                    ? { ...template, indicators, showVolumes: false, colors: DEFAULT_TEMPLATE_COLORS }
                    : { ...template, indicators };
                })
            : current.templates;
          return {
            ...current,
            ...persistedState,
            templates,
          };
        },
      }
    ),
    storeDevtoolsOptions('template-store')
  )
);

// Selectors
export const useTemplates = () => useTemplateStore((state) => state.templates);
export const useDefaultTemplates = () =>
  useTemplateStore((state) => state.templates.filter((t) => t.isDefault));
export const useCustomTemplates = () =>
  useTemplateStore((state) => state.templates.filter((t) => !t.isDefault));
