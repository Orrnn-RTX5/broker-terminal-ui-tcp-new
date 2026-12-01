/* Copyright (c) 2026 Orrnn */

import { ChevronDown, ChevronRight, Eye, EyeOff, SlidersHorizontal, X } from 'lucide-react';
import React, { useState } from 'react';
import { resolveOrrnnColorToken } from '../../orrnn-editor/orrnnIndicatorHost';
import {
  formatIndicatorLegendLabel,
  resolveBuiltInIndicatorSpec,
} from '../../../services/builtinIndicatorMeta';
import type { IndicatorConfig } from '../../../services/indicatorManager';

export interface ChartIndicatorLegendProps {
  indicators: readonly IndicatorConfig[];
  hasTopHud: boolean;
  hasOneClickPanel?: boolean;
  indicatorsHidden?: boolean;
  isAdvancedUntitledLight?: boolean;
  tr?: <T>(source: T, values?: Record<string, unknown>) => T;
  onEditIndicator?: (id: string, type: string) => void;
  onToggleIndicator?: (id: string, type: string) => void;
  onRemoveIndicator?: (id: string, type: string) => void;
}

const identityTranslate = <T,>(source: T): T => source;

function resolveLegendSwatchColor(ind: IndicatorConfig): string {
  if (ind.color) return resolveOrrnnColorToken(ind.color);
  const overrideColor =
    ind.styleOverrides?.plot_0?.color
    ?? (ind.styleOverrides ? Object.values(ind.styleOverrides).find((v) => v?.color)?.color : undefined);
  if (overrideColor) return resolveOrrnnColorToken(overrideColor);
  const spec = resolveBuiltInIndicatorSpec(ind.type, ind.name);
  if (spec) return resolveOrrnnColorToken(spec.defaultColorToken);
  return resolveOrrnnColorToken('token:info');
}

export const ChartIndicatorLegend: React.FC<ChartIndicatorLegendProps> = ({
  indicators,
  hasTopHud,
  hasOneClickPanel = false,
  indicatorsHidden = false,
  isAdvancedUntitledLight = false,
  tr = identityTranslate,
  onEditIndicator,
  onToggleIndicator,
  onRemoveIndicator,
}) => {
  const [collapsed, setCollapsed] = useState(false);

  if (indicators.length === 0) return null;

  const stopCanvasPointer = (event: React.SyntheticEvent) => {
    event.stopPropagation();
  };

  const pillSurfaceClass = isAdvancedUntitledLight
    ? 'border-[var(--rtx-light-border,var(--border-primary))] bg-[var(--rtx-light-panel,var(--bg-secondary))]/90 text-[var(--rtx-light-text,var(--text-primary))]'
    : 'border-[var(--border-primary)] bg-[var(--bg-secondary)]/85 text-[var(--text-primary)]';

  const topOffset = hasOneClickPanel ? (hasTopHud ? 66 : 42) : (hasTopHud ? 30 : 6);

  return (
    <div
      data-testid="chart-indicator-legend"
      style={{
        position: 'absolute',
        top: topOffset,
        left: 6,
        zIndex: 27,
        pointerEvents: 'none',
        maxWidth: 'calc(100% - 140px)',
      }}
      className="flex flex-col items-start gap-1"
    >
      {indicators.length > 3 && (
        <button
          type="button"
          data-testid="chart-indicator-legend-collapse"
          onPointerDown={stopCanvasPointer}
          onMouseDown={stopCanvasPointer}
          onClick={(event) => {
            event.stopPropagation();
            setCollapsed((v) => !v);
          }}
          className={`pointer-events-auto inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium shadow-sm backdrop-blur-sm ${pillSurfaceClass}`}
        >
          {collapsed ? <ChevronRight className="h-3 w-3" aria-hidden="true" /> : <ChevronDown className="h-3 w-3" aria-hidden="true" />}
          <span>{tr('Indicators')} ({indicators.length})</span>
        </button>
      )}

      {!collapsed && indicators.map((ind) => {
        const swatch = resolveLegendSwatchColor(ind);
        const label = formatIndicatorLegendLabel(ind.name, ind.parameters);
        const isVisible = !indicatorsHidden && ind.visible !== false;
        const paneIdx = typeof ind.parameters?.paneIndex === 'number' ? ind.parameters.paneIndex : 0;

        return (
          <div
            key={ind.id}
            data-testid={`chart-indicator-pill-${ind.id}`}
            onPointerDown={stopCanvasPointer}
            onMouseDown={stopCanvasPointer}
            className={`group pointer-events-auto inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] shadow-sm backdrop-blur-sm transition-opacity ${pillSurfaceClass} ${
              isVisible ? 'opacity-100' : 'opacity-60'
            }`}
          >
            <span
              aria-hidden="true"
              style={{ backgroundColor: swatch }}
              className="h-2 w-2 shrink-0 rounded-full"
            />
            <button
              type="button"
              data-testid={`chart-indicator-edit-label-${ind.id}`}
              title={`${label} — ${tr('Double-click to edit inputs & style')}`}
              onDoubleClick={(event) => {
                event.stopPropagation();
                onEditIndicator?.(ind.id, ind.type);
              }}
              onClick={(event) => {
                event.stopPropagation();
                if (event.detail >= 2) {
                  onEditIndicator?.(ind.id, ind.type);
                }
              }}
              className={`min-w-0 truncate bg-transparent p-0 text-left font-medium ${
                isVisible ? '' : 'line-through'
              }`}
            >
              {label}
            </button>

            {paneIdx > 0 && (
              <span className="shrink-0 rounded bg-[var(--bg-quaternary)] px-1 text-[10px] text-[var(--text-secondary)]">
                P{paneIdx}
              </span>
            )}

            <div className="ml-0.5 flex shrink-0 items-center gap-0.5">
              {onToggleIndicator && (
                <button
                  type="button"
                  data-testid={`chart-indicator-toggle-${ind.id}`}
                  aria-label={isVisible ? `${tr('Hide')} ${ind.name}` : `${tr('Show')} ${ind.name}`}
                  title={isVisible ? tr('Hide') : tr('Show')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleIndicator(ind.id, ind.type);
                  }}
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-quaternary)] hover:text-[var(--text-primary)]"
                >
                  {isVisible ? <Eye className="h-3 w-3" aria-hidden="true" /> : <EyeOff className="h-3 w-3" aria-hidden="true" />}
                </button>
              )}

              {onEditIndicator && (
                <button
                  type="button"
                  data-testid={`chart-indicator-settings-${ind.id}`}
                  aria-label={`${tr('Settings')} ${ind.name}`}
                  title={tr('Inputs & Settings')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onEditIndicator(ind.id, ind.type);
                  }}
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-quaternary)] hover:text-[var(--color-info)]"
                >
                  <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                </button>
              )}

              {onRemoveIndicator && (
                <button
                  type="button"
                  data-testid={`chart-indicator-remove-${ind.id}`}
                  aria-label={`${tr('Remove')} ${ind.name}`}
                  title={tr('Remove')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemoveIndicator(ind.id, ind.type);
                  }}
                  className="inline-flex h-4 w-4 items-center justify-center rounded text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-quaternary)] hover:text-[var(--color-loss)]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default ChartIndicatorLegend;
