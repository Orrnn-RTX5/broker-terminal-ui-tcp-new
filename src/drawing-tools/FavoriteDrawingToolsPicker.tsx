import { RotateCcw, Search, Star, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useUiTranslation } from '../hooks/useUiTranslation';
import { useFavoriteDrawingToolsStore } from '../store/useFavoriteDrawingToolsStore';
import { FavoriteDrawingToolIcon } from './FavoriteDrawingToolIcon';
import { FAVORITE_DRAWING_TOOL_GROUPS } from './favoriteDrawingToolsCatalog';
import './FavoriteDrawingToolsPicker.css';

export interface FavoriteDrawingToolsPickerProps {
  onClose?: () => void;
  placement?: 'above' | 'below';
  align?: 'left' | 'center' | 'right';
  maxHeight?: number;
}

/**
 * Interactive chooser listing ALL drawing tools grouped by category so traders
 * in Bar Replay can star/unstar tools to customize their horizontal Favorites bar.
 */
export function FavoriteDrawingToolsPicker({
  onClose,
  placement = 'above',
  align = 'center',
  maxHeight,
}: FavoriteDrawingToolsPickerProps) {
  const tr = useUiTranslation();
  const favorites = useFavoriteDrawingToolsStore((state) => state.favorites);
  const toggleFavorite = useFavoriteDrawingToolsStore((state) => state.toggleFavorite);
  const resetDefaults = useFavoriteDrawingToolsStore((state) => state.resetDefaults);
  const [query, setQuery] = useState('');

  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);
  const normalizedQuery = query.trim().toLowerCase();

  const filteredGroups = useMemo(() => {
    if (!normalizedQuery) return FAVORITE_DRAWING_TOOL_GROUPS;
    return FAVORITE_DRAWING_TOOL_GROUPS
      .map((group) => ({
        category: group.category,
        tools: group.tools.filter((tool) => (
          tool.label.toLowerCase().includes(normalizedQuery)
          || tr(tool.label).toLowerCase().includes(normalizedQuery)
          || group.category.toLowerCase().includes(normalizedQuery)
        )),
      }))
      .filter((group) => group.tools.length > 0);
  }, [normalizedQuery, tr]);

  return (
    <div
      role="dialog"
      aria-label={tr('Choose favorite drawing tools')}
      data-testid="favorite-drawing-tools-picker"
      data-placement={placement}
      data-align={align}
      className="favorite-drawing-tools-picker"
      style={maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="favorite-drawing-tools-picker__header">
        <div className="favorite-drawing-tools-picker__title-group">
          <Star size={13} strokeWidth={2} fill="currentColor" aria-hidden="true" className="favorite-drawing-tools-picker__title-star" />
          <span className="favorite-drawing-tools-picker__title">{tr('Favorite drawing tools')}</span>
          <span className="favorite-drawing-tools-picker__count" data-testid="favorite-drawing-tools-picker-count">
            {favorites.length}
          </span>
        </div>
        <div className="favorite-drawing-tools-picker__actions">
          <button
            type="button"
            data-testid="favorite-drawing-tools-picker-reset"
            className="favorite-drawing-tools-picker__icon-btn"
            title={tr('Reset default favorites')}
            aria-label={tr('Reset default favorites')}
            onClick={() => resetDefaults()}
          >
            <RotateCcw size={13} strokeWidth={1.9} aria-hidden="true" />
          </button>
          {onClose && (
            <button
              type="button"
              data-testid="favorite-drawing-tools-picker-close"
              className="favorite-drawing-tools-picker__icon-btn"
              title={tr('Close')}
              aria-label={tr('Close')}
              onClick={onClose}
            >
              <X size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="favorite-drawing-tools-picker__search">
        <Search size={13} strokeWidth={1.9} aria-hidden="true" className="favorite-drawing-tools-picker__search-icon" />
        <input
          type="text"
          data-testid="favorite-drawing-tools-picker-search"
          aria-label={tr('Search drawing tools')}
          placeholder={tr('Search all drawing tools...')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="favorite-drawing-tools-picker__search-input"
        />
      </div>

      <div className="favorite-drawing-tools-picker__list" role="listbox" aria-multiselectable="true">
        {filteredGroups.length === 0 ? (
          <div className="favorite-drawing-tools-picker__empty">
            {tr('No matching drawing tools')}
          </div>
        ) : (
          filteredGroups.map((group) => (
            <section
              key={group.category}
              className="favorite-drawing-tools-picker__group"
              aria-label={tr(group.category)}
            >
              <div className="favorite-drawing-tools-picker__heading">
                {tr(group.category)}
              </div>
              {group.tools.map((tool) => {
                const isFavorited = favoriteSet.has(tool.key);
                const label = tr(tool.label);
                return (
                  <button
                    key={tool.key}
                    type="button"
                    role="option"
                    aria-selected={isFavorited}
                    data-testid={`favorite-picker-option-${tool.key}`}
                    data-favorited={isFavorited ? 'true' : 'false'}
                    className="favorite-drawing-tools-picker__item"
                    onClick={() => toggleFavorite(tool.key)}
                  >
                    <span className="favorite-drawing-tools-picker__item-left">
                      <FavoriteDrawingToolIcon entry={tool} size={18} />
                      <span className="favorite-drawing-tools-picker__item-label">{label}</span>
                    </span>
                    <Star
                      size={14}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      fill={isFavorited ? 'currentColor' : 'none'}
                      className="favorite-drawing-tools-picker__item-star"
                    />
                  </button>
                );
              })}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
