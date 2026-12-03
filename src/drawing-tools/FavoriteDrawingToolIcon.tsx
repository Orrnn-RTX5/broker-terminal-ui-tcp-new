import { Icon, type IconName } from '../components/ui/Icon';
import { AnnotationToolIcon } from './AnnotationToolIcon';
import { BrushShapeToolIcon } from './BrushShapeToolIcon';
import { BrushToolsIcon } from './BrushToolsIcon';
import { ChartPatternToolIcon } from './ChartPatternToolIcon';
import type { FavoriteDrawingToolEntry } from './favoriteDrawingToolsCatalog';
import type { ForecastingMeasurementToolId } from './forecastingMeasurementToolCatalog';
import { ForecastingMeasurementToolIcon } from './ForecastingMeasurementToolIcon';
import type { GannFibonacciToolId } from './gannFibonacciToolCatalog';
import { GannFibonacciToolIcon } from './GannFibonacciToolIcon';
import type { TrendLineToolId } from './toolCatalog';
import { DRAWING_TOOL_ICONS } from './toolIcons';

export function FavoriteDrawingToolIcon({
  entry,
  size = 19,
}: {
  entry: FavoriteDrawingToolEntry;
  size?: number;
}) {
  switch (entry.iconKind) {
    case 'trend': {
      const TrendIcon = DRAWING_TOOL_ICONS[entry.iconId as TrendLineToolId];
      return TrendIcon ? <TrendIcon aria-hidden="true" size={size} strokeWidth={1.35} /> : null;
    }
    case 'fibonacci':
      return <GannFibonacciToolIcon id={entry.iconId as GannFibonacciToolId} size={size} />;
    case 'pattern':
      return <ChartPatternToolIcon id={entry.iconId} size={size} />;
    case 'forecasting':
      return <ForecastingMeasurementToolIcon id={entry.iconId as ForecastingMeasurementToolId} size={size} />;
    case 'brush':
      return <BrushToolsIcon size={size + 2} />;
    case 'shape':
      return <BrushShapeToolIcon id={entry.iconId} size={size} />;
    case 'annotation':
      return <AnnotationToolIcon id={entry.iconId} size={size} />;
    case 'icon':
      return <Icon name={(entry.iconName ?? entry.iconId) as IconName} size={size - 1} />;
  }
}
