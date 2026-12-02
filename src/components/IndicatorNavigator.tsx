import { useUiTranslation } from '../hooks/useUiTranslation';
/**
 * Indicator Navigator
 * Dialog for managing active indicators, configuring properties, and browsing/adding technical indicators
 */

import { Icon } from './ui/Icon';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Eye, EyeOff, Plus, RotateCcw, SlidersHorizontal, Trash2 } from 'lucide-react';
import { isIndicatorSupported } from '../utils/indicatorSupport';
import { useDraggableSheet } from '../hooks/useDraggableSheet';
import {
  APPLIED_PRICE_OPTIONS,
  LINE_STYLE_OPTIONS,
  LINE_WIDTH_OPTIONS,
  clampIndicatorParameters,
  getDefaultIndicatorConfig,
  getIndicatorSpec,
  normalizeAppliedPrice,
  normalizeLineStyle,
  normalizeLineWidth,
  type AppliedPrice,
  type IndicatorConfig,
  type IndicatorLineStyle,
  type IndicatorLineWidth,
  type IndicatorParameterSpec,
  type IndicatorSpec,
} from '../features/trading-chart/model/indicatorSpecs';
import type { IndicatorUpdatePatch } from '../services/indicatorManager';
import './IndicatorNavigator.css';

export interface IndicatorInfo {
  id: string;
  name: string;
  category: string;
  description: string;
  parameters?: Record<string, string | number>;
}

export interface IndicatorNavigatorProps {
  isOpen: boolean;
  onClose: () => void;
  onAddIndicator: (indicator: IndicatorInfo) => void;
  initialCategory?: string;
  activeIndicators?: IndicatorConfig[];
  editIndicatorId?: string;
  onUpdateIndicator?: (id: string, patch: IndicatorUpdatePatch) => void;
  onRemoveIndicator?: (id: string) => void;
  onToggleIndicator?: (id: string) => void;
  onClearAllIndicators?: () => void;
}

const INDICATOR_CATEGORIES: Record<string, {
  indicators: Omit<IndicatorInfo, 'category'>[];
}> = {
  'Trend': {
    indicators: [
      {
        id: 'ma',
        name: 'Moving Average',
        description: 'Simple, Exponential, or Weighted moving average',
        parameters: { period: 20, type: 'SMA' }
      },
      {
        id: 'ema',
        name: 'Exponential MA',
        description: 'Exponential moving average',
        parameters: { period: 12 }
      },
      {
        id: 'bb',
        name: 'Bollinger Bands',
        description: 'Volatility bands around moving average',
        parameters: { period: 20, deviation: 2 }
      },
      {
        id: 'ichimoku',
        name: 'Ichimoku Cloud',
        description: 'Japanese trend indicator with cloud',
        parameters: { tenkan: 9, kijun: 26, senkou: 52 }
      },
      {
        id: 'parabolic',
        name: 'Parabolic SAR',
        description: 'Stop and reverse indicator',
        parameters: { acceleration: 0.02, maximum: 0.2 }
      }
    ]
  },
  'Oscillators': {
    indicators: [
      {
        id: 'rsi',
        name: 'RSI',
        description: 'Relative Strength Index (momentum oscillator)',
        parameters: { period: 14 }
      },
      {
        id: 'macd',
        name: 'MACD',
        description: 'Moving Average Convergence Divergence',
        parameters: { fast: 12, slow: 26, signal: 9 }
      },
      {
        id: 'stochastic',
        name: 'Stochastic',
        description: 'Stochastic oscillator (%K and %D)',
        parameters: { kPeriod: 14, dPeriod: 3 }
      },
      {
        id: 'cci',
        name: 'CCI',
        description: 'Commodity Channel Index',
        parameters: { period: 20 }
      },
      {
        id: 'momentum',
        name: 'Momentum',
        description: 'Rate of price change',
        parameters: { period: 10 }
      }
    ]
  },
  'Volume': {
    indicators: [
      {
        id: 'volume',
        name: 'Volume',
        description: 'Trading volume bars',
        parameters: {}
      },
      {
        id: 'obv',
        name: 'On Balance Volume',
        description: 'Cumulative volume indicator',
        parameters: {}
      },
      {
        id: 'vwap',
        name: 'VWAP',
        description: 'Volume Weighted Average Price',
        parameters: {}
      },
      {
        id: 'mfi',
        name: 'Money Flow Index',
        description: 'Volume-weighted RSI',
        parameters: { period: 14 }
      }
    ]
  },
  'Bill Williams': {
    indicators: [
      {
        id: 'alligator',
        name: 'Alligator',
        description: 'Three smoothed moving averages',
        parameters: { jaw: 13, teeth: 8, lips: 5 }
      },
      {
        id: 'awesome',
        name: 'Awesome Oscillator',
        description: 'Momentum indicator',
        parameters: { fast: 5, slow: 34 }
      },
      {
        id: 'fractals',
        name: 'Fractals',
        description: 'Reversal pattern indicator',
        parameters: {}
      },
      {
        id: 'gator',
        name: 'Gator Oscillator',
        description: 'Alligator derivative',
        parameters: { jaw: 13, teeth: 8, lips: 5 }
      }
    ]
  }
};

const createIndicatorInstanceId = (indicatorId: string): string => (
  `${indicatorId}-${Date.now()}`
);

const normalizeHexColor = (value: unknown, fallback: string): string => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
      const [, r, g, b] = trimmed;
      return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
    }
  }
  return fallback.toLowerCase();
};

const getFallbackParameterSpecs = (parameters: Record<string, unknown>): IndicatorParameterSpec[] =>
  Object.entries(parameters)
    .filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
    .map(([key, value]) => ({
      key,
      label: key.charAt(0).toUpperCase() + key.slice(1),
      type: Number.isInteger(value) ? 'integer' : 'number',
      defaultValue: value as number,
      min: 0.01,
      max: 1000,
      step: Number.isInteger(value) ? 1 : 0.1,
    }));

const formatActiveIndicatorLabel = (indicator: IndicatorConfig, spec?: IndicatorSpec): string => {
  if (spec) {
    if (spec.parameters.length === 0) return indicator.name;
    const values = spec.parameters.map(param => indicator.parameters[param.key] ?? param.defaultValue);
    return `${indicator.name} (${values.join(', ')})`;
  }
  const numericValues = Object.values(indicator.parameters).filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  );
  return numericValues.length > 0 ? `${indicator.name} (${numericValues.join(', ')})` : indicator.name;
};

const formatActiveIndicatorMeta = (
  indicator: IndicatorConfig,
  spec: IndicatorSpec | undefined,
  tr: (text: string) => string,
): string => {
  const parts: string[] = [];
  if (spec?.supportsAppliedPrice !== false && indicator.appliedPrice) {
    const option = APPLIED_PRICE_OPTIONS.find(candidate => candidate.value === indicator.appliedPrice);
    if (option) parts.push(tr(option.label));
  }
  if (spec?.type !== 'volume') {
    const width = normalizeLineWidth(indicator.lineWidth, spec?.lineWidth ?? 2);
    const style = normalizeLineStyle(indicator.lineStyle, spec?.lineStyle ?? 'solid');
    const styleLabel = LINE_STYLE_OPTIONS.find(candidate => candidate.value === style)?.label ?? style;
    parts.push(`${width}px ${tr(styleLabel)}`);
  }
  if (indicator.visible === false) {
    parts.push(tr('Hidden'));
  }
  return parts.join(' · ');
};

interface IndicatorPropertiesPanelProps {
  indicator: IndicatorConfig;
  canGoBack: boolean;
  onBack: () => void;
  onCancel: () => void;
  onApply: (id: string, patch: IndicatorUpdatePatch) => void;
}

function IndicatorPropertiesPanel({
  indicator,
  canGoBack,
  onBack,
  onCancel,
  onApply,
}: IndicatorPropertiesPanelProps) {
  const tr = useUiTranslation();
  const formId = useId();
  const firstInputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const spec = getIndicatorSpec(indicator.type) ?? getIndicatorSpec(indicator.id);

  const paramSpecs = spec
    ? spec.parameters
    : getFallbackParameterSpecs(indicator.parameters);
  const clampedInitialParams = clampIndicatorParameters(indicator.type, {
    ...(spec?.defaultParameters ?? {}),
    ...indicator.parameters,
  });

  const [draftParams, setDraftParams] = useState<Record<string, string>>(() =>
    paramSpecs.reduce<Record<string, string>>((acc, param) => {
      const value = clampedInitialParams[param.key] ?? param.defaultValue;
      acc[param.key] = String(value);
      return acc;
    }, {}),
  );
  const [draftAppliedPrice, setDraftAppliedPrice] = useState<AppliedPrice>(() =>
    normalizeAppliedPrice(indicator.appliedPrice, spec?.appliedPrice ?? 'close'),
  );
  const [draftColor, setDraftColor] = useState<string>(() =>
    normalizeHexColor(indicator.color, spec?.color ?? '#2196F3'),
  );
  const [draftUpperColor, setDraftUpperColor] = useState<string>(() =>
    normalizeHexColor(indicator.upperColor, spec?.upperColor ?? '#E91E63'),
  );
  const [draftLowerColor, setDraftLowerColor] = useState<string>(() =>
    normalizeHexColor(indicator.lowerColor, spec?.lowerColor ?? '#E91E63'),
  );
  const [draftLineWidth, setDraftLineWidth] = useState<IndicatorLineWidth>(() =>
    normalizeLineWidth(indicator.lineWidth, spec?.lineWidth ?? 2),
  );
  const [draftLineStyle, setDraftLineStyle] = useState<IndicatorLineStyle>(() =>
    normalizeLineStyle(indicator.lineStyle, spec?.lineStyle ?? 'solid'),
  );

  useEffect(() => {
    firstInputRef.current?.focus();
  }, [indicator.id]);

  const supportsAppliedPrice = spec ? spec.supportsAppliedPrice : indicator.appliedPrice !== undefined;
  const hasUpperColor = spec?.upperColor !== undefined || indicator.upperColor !== undefined;
  const hasLowerColor = spec?.lowerColor !== undefined || indicator.lowerColor !== undefined;
  const supportsLineStyle = spec?.type !== 'volume';

  const handleReset = () => {
    const defaults = getDefaultIndicatorConfig(indicator.type, {
      id: indicator.id,
      name: indicator.name,
    });
    setDraftParams(
      paramSpecs.reduce<Record<string, string>>((acc, param) => {
        const value = defaults.parameters[param.key] ?? param.defaultValue;
        acc[param.key] = String(value);
        return acc;
      }, {}),
    );
    setDraftAppliedPrice(normalizeAppliedPrice(defaults.appliedPrice, 'close'));
    setDraftColor(normalizeHexColor(defaults.color, '#2196F3'));
    if (defaults.upperColor) setDraftUpperColor(normalizeHexColor(defaults.upperColor, '#E91E63'));
    if (defaults.lowerColor) setDraftLowerColor(normalizeHexColor(defaults.lowerColor, '#E91E63'));
    setDraftLineWidth(normalizeLineWidth(defaults.lineWidth, 2));
    setDraftLineStyle(normalizeLineStyle(defaults.lineStyle, 'solid'));
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const rawParams: Record<string, unknown> = { ...indicator.parameters };
    for (const param of paramSpecs) {
      const numeric = Number(draftParams[param.key]);
      rawParams[param.key] = Number.isFinite(numeric) && draftParams[param.key].trim() !== ''
        ? numeric
        : param.defaultValue;
    }
    const clampedParameters = clampIndicatorParameters(indicator.type, rawParams);
    const patch: IndicatorUpdatePatch = {
      parameters: clampedParameters,
      color: draftColor,
      ...(supportsAppliedPrice ? { appliedPrice: draftAppliedPrice } : {}),
      ...(supportsLineStyle ? { lineWidth: draftLineWidth, lineStyle: draftLineStyle } : {}),
      ...(hasUpperColor ? { upperColor: draftUpperColor } : {}),
      ...(hasLowerColor ? { lowerColor: draftLowerColor } : {}),
    };
    onApply(indicator.id, patch);
  };

  return (
    <form className="rtx-indicator-props-form" onSubmit={handleSubmit}>
      <div className="rtx-indicator-props-subheader">
        {canGoBack && (
          <button
            type="button"
            className="rtx-indicator-back"
            onClick={onBack}
            aria-label={tr('Back to indicators')}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{tr('Back')}</span>
          </button>
        )}
        <div className="rtx-indicator-props-identity">
          <span className="rtx-indicator-props-name">{indicator.name}</span>
          {spec && (
            <span className="rtx-indicator-props-badge">
              {tr(spec.category)} · {spec.defaultWindow === 'overlay' ? tr('Overlay') : tr('Separate pane')}
            </span>
          )}
        </div>
      </div>

      <div className="rtx-indicator-props-body">
        {paramSpecs.length > 0 && (
          <fieldset className="rtx-indicator-props-group">
            <legend>{tr('Parameters')}</legend>
            <div className="rtx-indicator-props-grid">
              {paramSpecs.map((param, index) => {
                const inputId = `${formId}-param-${param.key}`;
                return (
                  <div key={param.key} className="rtx-indicator-field">
                    <label htmlFor={inputId}>{tr(param.label)}</label>
                    <input
                      ref={index === 0 ? (node) => { firstInputRef.current = node; } : undefined}
                      id={inputId}
                      type="number"
                      min={param.min}
                      max={param.max}
                      step={param.step}
                      value={draftParams[param.key] ?? String(param.defaultValue)}
                      onChange={(event) => {
                        const nextValue = event.target.value;
                        setDraftParams(prev => ({ ...prev, [param.key]: nextValue }));
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </fieldset>
        )}

        {supportsAppliedPrice && (
          <fieldset className="rtx-indicator-props-group">
            <legend>{tr('Source')}</legend>
            <div className="rtx-indicator-field">
              <label htmlFor={`${formId}-applied-price`}>{tr('Applied Price')}</label>
              <select
                ref={paramSpecs.length === 0 ? (node) => { firstInputRef.current = node; } : undefined}
                id={`${formId}-applied-price`}
                value={draftAppliedPrice}
                onChange={(event) => setDraftAppliedPrice(normalizeAppliedPrice(event.target.value))}
              >
                {APPLIED_PRICE_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>{tr(option.label)}</option>
                ))}
              </select>
            </div>
          </fieldset>
        )}

        <fieldset className="rtx-indicator-props-group">
          <legend>{tr('Style')}</legend>
          <div className="rtx-indicator-props-grid">
            <div className="rtx-indicator-field">
              <label htmlFor={`${formId}-color`}>
                {hasUpperColor || hasLowerColor ? tr('Middle Color') : tr('Color')}
              </label>
              <span className="rtx-indicator-color-wrap">
                <input
                  ref={paramSpecs.length === 0 && !supportsAppliedPrice ? (node) => { firstInputRef.current = node; } : undefined}
                  id={`${formId}-color`}
                  type="color"
                  value={draftColor}
                  onChange={(event) => setDraftColor(event.target.value)}
                />
                <span className="rtx-indicator-color-hex" aria-hidden="true">{draftColor.toUpperCase()}</span>
              </span>
            </div>

            {hasUpperColor && (
              <div className="rtx-indicator-field">
                <label htmlFor={`${formId}-upper-color`}>{tr('Upper Band Color')}</label>
                <span className="rtx-indicator-color-wrap">
                  <input
                    id={`${formId}-upper-color`}
                    type="color"
                    value={draftUpperColor}
                    onChange={(event) => setDraftUpperColor(event.target.value)}
                  />
                  <span className="rtx-indicator-color-hex" aria-hidden="true">{draftUpperColor.toUpperCase()}</span>
                </span>
              </div>
            )}

            {hasLowerColor && (
              <div className="rtx-indicator-field">
                <label htmlFor={`${formId}-lower-color`}>{tr('Lower Band Color')}</label>
                <span className="rtx-indicator-color-wrap">
                  <input
                    id={`${formId}-lower-color`}
                    type="color"
                    value={draftLowerColor}
                    onChange={(event) => setDraftLowerColor(event.target.value)}
                  />
                  <span className="rtx-indicator-color-hex" aria-hidden="true">{draftLowerColor.toUpperCase()}</span>
                </span>
              </div>
            )}

            {supportsLineStyle && (
              <>
                <div className="rtx-indicator-field">
                  <label htmlFor={`${formId}-line-width`}>{tr('Line Width')}</label>
                  <select
                    id={`${formId}-line-width`}
                    value={String(draftLineWidth)}
                    onChange={(event) => setDraftLineWidth(normalizeLineWidth(event.target.value))}
                  >
                    {LINE_WIDTH_OPTIONS.map(width => (
                      <option key={width} value={String(width)}>{width} px</option>
                    ))}
                  </select>
                </div>

                <div className="rtx-indicator-field">
                  <label htmlFor={`${formId}-line-style`}>{tr('Line Style')}</label>
                  <select
                    id={`${formId}-line-style`}
                    value={draftLineStyle}
                    onChange={(event) => setDraftLineStyle(normalizeLineStyle(event.target.value))}
                  >
                    {LINE_STYLE_OPTIONS.map(option => (
                      <option key={option.value} value={option.value}>{tr(option.label)}</option>
                    ))}
                  </select>
                </div>
              </>
            )}
          </div>
        </fieldset>
      </div>

      <div className="rtx-indicator-props-footer">
        <button
          type="button"
          className="rtx-indicator-props-reset"
          onClick={handleReset}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>{tr('Reset')}</span>
        </button>
        <div className="rtx-indicator-props-actions">
          <button
            type="button"
            className="rtx-indicator-props-cancel"
            onClick={onCancel}
          >
            {tr('Cancel')}
          </button>
          <button
            type="submit"
            className="rtx-indicator-props-apply"
          >
            {tr('Apply')}
          </button>
        </div>
      </div>
    </form>
  );
}

export function IndicatorNavigator({
  isOpen,
  onClose,
  onAddIndicator,
  initialCategory,
  activeIndicators = [],
  editIndicatorId,
  onUpdateIndicator,
  onRemoveIndicator,
  onToggleIndicator,
  onClearAllIndicators,
}: IndicatorNavigatorProps) {
  const tr = useUiTranslation();
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string | null>(initialCategory ?? null);
  const [editingIndicatorId, setEditingIndicatorId] = useState<string | null>(editIndicatorId ?? null);
  const [prevOpenProps, setPrevOpenProps] = useState({ isOpen, editIndicatorId });
  if (prevOpenProps.isOpen !== isOpen || prevOpenProps.editIndicatorId !== editIndicatorId) {
    setPrevOpenProps({ isOpen, editIndicatorId });
    setEditingIndicatorId(isOpen ? (editIndicatorId ?? null) : null);
  }
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { dragStyle, dragHandleProps } = useDraggableSheet({ isOpen, elementRef: dialogRef });
  const titleId = useId();

  useEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    searchRef.current?.focus();
    return () => { previousFocus?.focus(); };
  }, [isOpen]);

  if (!isOpen) return null;

  const editingIndicator = editingIndicatorId
    ? activeIndicators.find(indicator => indicator.id === editingIndicatorId) ?? null
    : null;
  const openedDirectlyToProperties = Boolean(editIndicatorId && editingIndicator?.id === editIndicatorId);

  const exitProperties = () => {
    if (openedDirectlyToProperties) {
      onClose();
      return;
    }
    setEditingIndicatorId(null);
    queueMicrotask(() => { searchRef.current?.focus(); });
  };

  const query = searchTerm.trim().toLowerCase();
  const filteredActiveIndicators = query
    ? activeIndicators.filter(indicator =>
      indicator.name.toLowerCase().includes(query)
      || indicator.type.toLowerCase().includes(query)
    )
    : activeIndicators;

  const filteredCategories = Object.entries(INDICATOR_CATEGORIES).map(([category, data]) => {
    const filtered = data.indicators.filter(ind =>
      ind.name.toLowerCase().includes(query) ||
      ind.description.toLowerCase().includes(query)
    );
    return { category, indicators: filtered };
  }).filter(cat => cat.indicators.length > 0 && (selectedCategory === null || cat.category === selectedCategory));

  const handleAddIndicator = (category: string, indicator: Omit<IndicatorInfo, 'category'>) => {
    onAddIndicator({
      id: createIndicatorInstanceId(indicator.id),
      name: indicator.name,
      category,
      description: indicator.description,
      parameters: indicator.parameters
    });
  };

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
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (editingIndicator && !openedDirectlyToProperties) {
              exitProperties();
            } else {
              onClose();
            }
            return;
          }
          if (event.key !== 'Tab') return;
          const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button, input, select') ?? [])
            .filter(control => !control.matches(':disabled'));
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
          <h2 id={titleId}>
            {editingIndicator ? tr('Indicator Properties') : tr('Indicators')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("Close")}
            className="rtx-indicator-close"
          >
            <Icon name="x-close" size={18} />
          </button>
        </div>

        {editingIndicator ? (
          <IndicatorPropertiesPanel
            key={editingIndicator.id}
            indicator={editingIndicator}
            canGoBack={!openedDirectlyToProperties}
            onBack={exitProperties}
            onCancel={exitProperties}
            onApply={(id, patch) => {
              onUpdateIndicator?.(id, patch);
              exitProperties();
            }}
          />
        ) : (
          <>
            {/* Search */}
            <div className="rtx-indicator-search-wrap">
              <div className="rtx-indicator-search-field">
                <Icon name="search" size={16} className="rtx-indicator-search-icon" />
                <input
                  ref={searchRef}
                  type="text"
                  aria-label={tr("Search indicators...")}
                  placeholder={tr("Search indicators...")}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="rtx-indicator-search"
                />
              </div>
            </div>

            {/* Category Tabs */}
            <div className="rtx-indicator-categories">
              <button
                type="button"
                onClick={() => setSelectedCategory(null)}
                aria-pressed={selectedCategory === null}
                className="rtx-indicator-category"
              >
                {tr("All")}
              </button>
              {Object.keys(INDICATOR_CATEGORIES).map(category => (
                <button
                  key={category}
                  type="button"
                  onClick={() => setSelectedCategory(category)}
                  aria-pressed={selectedCategory === category}
                  className="rtx-indicator-category"
                >
                  {tr(category)}
                </button>
              ))}
            </div>

            {/* Indicators List */}
            <div className="rtx-indicator-list">
              {filteredActiveIndicators.length > 0 && (
                <section className="rtx-indicator-section rtx-indicator-active-section" aria-label={tr("Active Indicators")}>
                  <div className="rtx-indicator-section-heading rtx-indicator-active-heading">
                    <h3>{tr("Active Indicators")} ({filteredActiveIndicators.length})</h3>
                    {onClearAllIndicators && (
                      <button
                        type="button"
                        className="rtx-indicator-clear-all"
                        onClick={() => onClearAllIndicators()}
                      >
                        {tr("Delete All")}
                      </button>
                    )}
                  </div>

                  <div className="rtx-indicator-rows">
                    {filteredActiveIndicators.map(indicator => {
                      const spec = getIndicatorSpec(indicator.type) ?? getIndicatorSpec(indicator.id);
                      const isVisible = indicator.visible !== false;
                      const swatchColor = normalizeHexColor(indicator.color, spec?.color ?? '#2196F3');
                      const meta = formatActiveIndicatorMeta(indicator, spec, tr);
                      return (
                        <div
                          key={indicator.id}
                          data-indicator-id={indicator.id}
                          className={`rtx-indicator-row rtx-indicator-active-row${isVisible ? '' : ' is-hidden'}`}
                        >
                          <span
                            className="rtx-indicator-swatch"
                            style={{ backgroundColor: swatchColor }}
                            aria-hidden="true"
                          />
                          <div className="rtx-indicator-details">
                            <span className="rtx-indicator-active-name">
                              {formatActiveIndicatorLabel(indicator, spec)}
                            </span>
                            {meta && (
                              <p className="rtx-indicator-description" title={meta}>
                                {meta}
                              </p>
                            )}
                          </div>
                          <div className="rtx-indicator-active-actions">
                            <button
                              type="button"
                              className="rtx-indicator-icon-btn"
                              aria-label={tr("Properties")}
                              title={tr("Properties")}
                              onClick={() => setEditingIndicatorId(indicator.id)}
                            >
                              <SlidersHorizontal size={14} aria-hidden="true" />
                            </button>
                            {onToggleIndicator && (
                              <button
                                type="button"
                                className="rtx-indicator-icon-btn"
                                aria-label={isVisible ? tr("Hide") : tr("Show")}
                                title={isVisible ? tr("Hide") : tr("Show")}
                                aria-pressed={!isVisible}
                                onClick={() => onToggleIndicator(indicator.id)}
                              >
                                {isVisible
                                  ? <Eye size={14} aria-hidden="true" />
                                  : <EyeOff size={14} aria-hidden="true" />}
                              </button>
                            )}
                            {onRemoveIndicator && (
                              <button
                                type="button"
                                className="rtx-indicator-icon-btn is-danger"
                                aria-label={tr("Delete")}
                                title={tr("Delete")}
                                onClick={() => onRemoveIndicator(indicator.id)}
                              >
                                <Trash2 size={14} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {filteredCategories
                .map(({ category, indicators }) => (
                  <section key={category} className="rtx-indicator-section" aria-label={tr(category)}>
                    {selectedCategory === null && (
                      <div className="rtx-indicator-section-heading">
                        <h3>{tr(category)}</h3>
                      </div>
                    )}

                    <div className="rtx-indicator-rows">
                      {indicators.map(indicator => (
                        <div
                          key={indicator.id}
                          onDoubleClick={() => {
                            if (isIndicatorSupported(indicator.id)) handleAddIndicator(category, indicator);
                          }}
                          aria-disabled={!isIndicatorSupported(indicator.id)}
                          title={isIndicatorSupported(indicator.id) ? undefined : tr("This indicator is not available in the current chart engine")}
                          className="rtx-indicator-row"
                        >
                          <div className="rtx-indicator-details">
                            <h4>{indicator.name}</h4>
                            <p className="rtx-indicator-description" title={indicator.description}>
                              {indicator.description}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!isIndicatorSupported(indicator.id)) return;
                              handleAddIndicator(category, indicator);
                            }}
                            disabled={!isIndicatorSupported(indicator.id)}
                            className="rtx-indicator-add"
                          >
                            {isIndicatorSupported(indicator.id) && <Plus size={14} aria-hidden="true" />}
                            {!isIndicatorSupported(indicator.id) ? tr("Unavailable") : indicator.id === 'volume' ? tr("Enable") : tr("Add")}
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}

              {filteredCategories.length === 0 && filteredActiveIndicators.length === 0 && (
                <div className="rtx-indicator-empty" role="status">
                  <Icon name="search" size={24} />
                  <p>{tr("No indicators found matching \"")}{searchTerm}"</p>
                </div>
              )}
            </div>
          </>
        )}

      </div>
    </div>
  );
}
