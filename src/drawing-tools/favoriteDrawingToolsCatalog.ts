import type { IconName } from '../components/ui/Icon';
import { STAMP_OPTIONS } from '../components/layout/stampOptions';
import type { PayloadFor } from '../types/commands';
import { ANNOTATION_TOOLS } from './annotationToolCatalog';
import { BRUSH_SHAPE_TOOLS } from './brushShapeToolCatalog';
import { CHART_PATTERN_TOOLS } from './chartPatternToolCatalog';
import { FORECASTING_MEASUREMENT_TOOLS } from './forecastingMeasurementToolCatalog';
import { GANN_FIBONACCI_TOOLS } from './gannFibonacciToolCatalog';
import { TREND_LINE_TOOLS, type TrendLineToolId } from './toolCatalog';

export type FavoriteDrawingCommandTool = PayloadFor<'SELECT_TOOL'>['tool'];

export type FavoriteDrawingIconKind =
  | 'trend'
  | 'fibonacci'
  | 'pattern'
  | 'forecasting'
  | 'brush'
  | 'shape'
  | 'annotation'
  | 'icon';

export const FAVORITE_DRAWING_TOOL_CATEGORIES = [
  'Forecasting and measurement tools',
  'Trend Line Tools',
  'Brushes, arrows, and shapes',
  'Gann and Fibonacci tools',
  'Chart patterns',
  'Annotation tools',
  'Icons and stamps',
] as const;

export type FavoriteDrawingToolCategory = typeof FAVORITE_DRAWING_TOOL_CATEGORIES[number];

export interface FavoriteDrawingToolEntry {
  key: string;
  tool: FavoriteDrawingCommandTool;
  subtype?: string;
  label: string;
  category: FavoriteDrawingToolCategory;
  shortcut?: string;
  iconKind: FavoriteDrawingIconKind;
  iconId: string;
  iconName?: IconName;
  trendToolId?: TrendLineToolId;
}

export const getFavoriteToolKey = (
  tool: FavoriteDrawingCommandTool,
  subtype?: string,
): string => (subtype ? `${tool}:${subtype}` : tool);

const CATALOG_ENTRIES: readonly FavoriteDrawingToolEntry[] = [
  ...FORECASTING_MEASUREMENT_TOOLS.map((item): FavoriteDrawingToolEntry => ({
    key: getFavoriteToolKey(item.drawingType, item.id),
    tool: item.drawingType,
    subtype: item.id,
    label: item.label,
    category: 'Forecasting and measurement tools',
    iconKind: 'forecasting',
    iconId: item.id,
  })),
  ...TREND_LINE_TOOLS.map((item): FavoriteDrawingToolEntry => ({
    key: getFavoriteToolKey(item.drawingType, item.id),
    tool: item.drawingType,
    subtype: item.id,
    label: item.label,
    category: 'Trend Line Tools',
    shortcut: item.shortcut,
    iconKind: 'trend',
    iconId: item.id,
    trendToolId: item.id,
  })),
  {
    key: getFavoriteToolKey('freehand'),
    tool: 'freehand',
    label: 'Brush',
    category: 'Brushes, arrows, and shapes',
    iconKind: 'brush',
    iconId: 'brush',
  },
  {
    key: getFavoriteToolKey('freehand', 'highlighter'),
    tool: 'freehand',
    subtype: 'highlighter',
    label: 'Highlighter',
    category: 'Brushes, arrows, and shapes',
    iconKind: 'icon',
    iconId: 'freehand',
    iconName: 'freehand',
  },
  ...BRUSH_SHAPE_TOOLS.map((item): FavoriteDrawingToolEntry => ({
    key: getFavoriteToolKey('shapes', item.id),
    tool: 'shapes',
    subtype: item.id,
    label: item.label,
    category: 'Brushes, arrows, and shapes',
    iconKind: 'shape',
    iconId: item.id,
  })),
  ...GANN_FIBONACCI_TOOLS.map((item): FavoriteDrawingToolEntry => ({
    key: getFavoriteToolKey(item.drawingType, item.id),
    tool: item.drawingType,
    subtype: item.id,
    label: item.label,
    category: 'Gann and Fibonacci tools',
    shortcut: item.shortcut,
    iconKind: 'fibonacci',
    iconId: item.id,
  })),
  ...CHART_PATTERN_TOOLS.map((item): FavoriteDrawingToolEntry => ({
    key: getFavoriteToolKey('pattern', item.id),
    tool: 'pattern',
    subtype: item.id,
    label: item.label,
    category: 'Chart patterns',
    iconKind: 'pattern',
    iconId: item.id,
  })),
  ...ANNOTATION_TOOLS.map((item): FavoriteDrawingToolEntry => ({
    key: getFavoriteToolKey('text', item.id),
    tool: 'text',
    subtype: item.id,
    label: item.label,
    category: 'Annotation tools',
    iconKind: 'annotation',
    iconId: item.id,
  })),
  ...STAMP_OPTIONS.map((item): FavoriteDrawingToolEntry => ({
    key: getFavoriteToolKey('stamp', item.subtype),
    tool: 'stamp',
    subtype: item.subtype,
    label: item.label,
    category: 'Icons and stamps',
    iconKind: 'icon',
    iconId: item.icon,
    iconName: item.icon,
  })),
];

const CATALOG_BY_KEY = new Map<string, FavoriteDrawingToolEntry>(
  CATALOG_ENTRIES.map((entry) => [entry.key, entry]),
);

export const FAVORITE_DRAWING_TOOL_CATALOG = CATALOG_ENTRIES;

export const FAVORITE_DRAWING_TOOL_GROUPS: readonly {
  category: FavoriteDrawingToolCategory;
  tools: readonly FavoriteDrawingToolEntry[];
}[] = FAVORITE_DRAWING_TOOL_CATEGORIES.map((category) => ({
  category,
  tools: CATALOG_ENTRIES.filter((entry) => entry.category === category),
}));

export const resolveFavoriteDrawingTool = (
  key: string,
): FavoriteDrawingToolEntry | undefined => CATALOG_BY_KEY.get(key);
