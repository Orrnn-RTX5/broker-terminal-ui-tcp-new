/* Copyright (c) 2026 Orrnn */

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useDialogFocusScope } from '../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../hooks/useDraggableSheet';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import type {
  IndicatorScopeMode,
  Rx5Manifest,
  Rx5ManifestInput,
} from './orrnnTypes';

export interface IndicatorInputsDialogProps {
  isOpen: boolean;
  manifest: Rx5Manifest | null;
  initialValues?: Record<string, number | boolean | string>;
  initialVisible?: boolean;
  initialScopeMode?: IndicatorScopeMode;
  onApply: (payload: {
    inputs: Record<string, number | boolean | string>;
    visible: boolean;
    scopeMode: IndicatorScopeMode;
  }) => void;
  onClose: () => void;
}

const COLOR_TOKEN_OPTIONS = [
  { value: 'token:info', label: 'Theme Info' },
  { value: 'token:profit', label: 'Theme Profit' },
  { value: 'token:loss', label: 'Theme Loss' },
  { value: 'token:warning', label: 'Theme Warning' },
  { value: 'token:primary', label: 'Theme Neutral' },
  { value: 'token:text', label: 'Theme Foreground' },
] as const;

const SOURCE_OPTIONS = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] as const;
const TIMEFRAME_OPTIONS = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'] as const;

function buildDefaultInputs(manifest: Rx5Manifest | null): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  if (!manifest) return out;
  for (const inp of manifest.inputs) {
    out[inp.id] = inp.defval;
  }
  return out;
}

export const IndicatorInputsDialog: React.FC<IndicatorInputsDialogProps> = ({
  isOpen,
  manifest,
  initialValues,
  initialVisible = true,
  initialScopeMode = 'symbol_all_tf',
  onApply,
  onClose,
}) => {
  const tr = useUiTranslation();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLButtonElement>(null);

  useDialogFocusScope({
    isOpen,
    dialogRef,
    onClose,
    initialFocusRef: firstInputRef,
  });
  const { dragStyle, dragHandleProps } = useDraggableSheet({ isOpen, elementRef: dialogRef });

  const defaults = useMemo(() => buildDefaultInputs(manifest), [manifest]);
  const [values, setValues] = useState<Record<string, number | boolean | string>>(() => ({
    ...defaults,
    ...(initialValues ?? {}),
  }));
  const [visible, setVisible] = useState(initialVisible);
  const [scopeMode, setScopeMode] = useState<IndicatorScopeMode>(initialScopeMode);

  useEffect(() => {
    if (!isOpen) return;
    setValues({ ...defaults, ...(initialValues ?? {}) });
    setVisible(initialVisible);
    setScopeMode(initialScopeMode);
  }, [defaults, initialScopeMode, initialValues, initialVisible, isOpen]);

  if (!isOpen || !manifest) return null;

  const setFieldValue = (input: Rx5ManifestInput, raw: string | boolean) => {
    setValues((prev) => {
      if (input.type === 'bool') {
        return { ...prev, [input.id]: Boolean(raw) };
      }
      if (input.type === 'int' || input.type === 'float') {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return prev;
        let clamped = parsed;
        if (input.min !== undefined) clamped = Math.max(input.min, clamped);
        if (input.max !== undefined) clamped = Math.min(input.max, clamped);
        return {
          ...prev,
          [input.id]: input.type === 'int' ? Math.round(clamped) : clamped,
        };
      }
      return { ...prev, [input.id]: String(raw) };
    });
  };

  const handleReset = () => {
    setValues({ ...defaults });
    setVisible(true);
    setScopeMode('symbol_all_tf');
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    onApply({ inputs: values, visible, scopeMode });
    onClose();
  };

  const content = (
    <div
      className="fixed inset-0 z-[10020] flex items-center justify-center bg-transparent p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="orrnn-indicator-inputs-dialog"
        style={{ ...dragStyle, fontFamily: 'var(--font-sans)' }}
        className="flex w-full max-w-[460px] max-h-[calc(100dvh-32px)] flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-secondary)] bg-[var(--bg-secondary)] text-[var(--text-primary)] shadow-[var(--shadow-xl)]"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header
          className="flex items-center justify-between gap-3 border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-4 py-3"
          {...dragHandleProps}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--color-info-dim)] bg-[var(--color-info-dim)] text-[var(--color-info)]">
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                {manifest.title} — {tr('Inputs')}
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {manifest.overlay ? tr('Main Chart (Pane 0)') : tr('Indicator Sub-Pane')} · v{manifest.version}
              </p>
            </div>
          </div>
          <button
            ref={firstInputRef}
            type="button"
            aria-label={tr('Close indicator inputs')}
            onClick={onClose}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-quaternary)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-info)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-[12px]">
            <div className="grid grid-cols-2 gap-3 rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] p-2.5">
              <label className="flex items-center gap-2 text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={(e) => setVisible(e.currentTarget.checked)}
                  className="h-3.5 w-3.5 accent-[var(--color-info)]"
                />
                <span>{tr('Visible on Chart')}</span>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-secondary)]">{tr('Sync Scope')}</span>
                <select
                  value={scopeMode}
                  onChange={(e) => setScopeMode(e.currentTarget.value as IndicatorScopeMode)}
                  className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                >
                  <option value="symbol_all_tf">{tr('All Timeframes (Symbol)')}</option>
                  <option value="symbol_tf">{tr('Current Timeframe Only')}</option>
                </select>
              </label>
            </div>

            {manifest.inputs.length === 0 ? (
              <div className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-4 text-center text-[11px] text-[var(--text-secondary)]">
                {tr('This script defines no configurable inputs.')}
              </div>
            ) : (
              <div className="space-y-2.5">
                {manifest.inputs.map((inp) => {
                  const val = values[inp.id] ?? inp.defval;
                  const labelText = inp.title || inp.id;
                  const controlId = `orrnn-input-${inp.id}`;

                  return (
                    <div
                      key={inp.id}
                      className="grid grid-cols-[minmax(0,1fr)_minmax(140px,180px)] items-center gap-3"
                    >
                      <label htmlFor={controlId} className="truncate text-[var(--text-secondary)]">
                        {labelText}
                      </label>

                      {inp.type === 'bool' ? (
                        <div className="flex justify-end">
                          <input
                            id={controlId}
                            type="checkbox"
                            checked={Boolean(val)}
                            onChange={(e) => setFieldValue(inp, e.currentTarget.checked)}
                            className="h-4 w-4 accent-[var(--color-info)]"
                          />
                        </div>
                      ) : inp.type === 'enum' || inp.type === 'source' || inp.type === 'timeframe' || inp.type === 'color' ? (
                        <select
                          id={controlId}
                          value={String(val)}
                          onChange={(e) => setFieldValue(inp, e.currentTarget.value)}
                          className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                        >
                          {inp.type === 'color' &&
                            COLOR_TOKEN_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          {inp.type === 'source' &&
                            SOURCE_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          {inp.type === 'timeframe' &&
                            TIMEFRAME_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          {inp.type === 'enum' &&
                            (inp.options ?? [String(val)]).map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                        </select>
                      ) : inp.type === 'int' || inp.type === 'float' ? (
                        <input
                          id={controlId}
                          type="number"
                          value={Number(val)}
                          min={inp.min}
                          max={inp.max}
                          step={inp.step ?? (inp.type === 'int' ? 1 : 0.1)}
                          onChange={(e) => setFieldValue(inp, e.currentTarget.value)}
                          style={{ fontFamily: 'var(--font-mono)' }}
                          className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-right text-[12px] tabular-nums text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                        />
                      ) : (
                        <input
                          id={controlId}
                          type="text"
                          value={String(val)}
                          onChange={(e) => setFieldValue(inp, e.currentTarget.value)}
                          className="h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <footer className="flex items-center justify-between gap-2 border-t border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-4 py-2.5">
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-tertiary)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {tr('Reset Defaults')}
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-3 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-tertiary)]"
              >
                {tr('Cancel')}
              </button>
              <button
                type="submit"
                className="h-7 rounded-[var(--radius-sm)] border border-[var(--color-info)] bg-[var(--color-info-dim)] px-3 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)]"
              >
                {tr('Apply')}
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(content, document.body);
  }
  return content;
};

export default IndicatorInputsDialog;
