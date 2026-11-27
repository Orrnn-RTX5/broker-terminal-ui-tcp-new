/* Copyright (c) 2026 Orrnn */

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Info,
  List,
  SlidersHorizontal,
  ToggleRight,
  Upload,
  X,
} from 'lucide-react';
import { useDialogFocusScope } from '../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../hooks/useDraggableSheet';
import { coerceInputValue, parseSetFile } from '../strategy-tester/services/setFileCodec';
import type { TesterInputDef, TesterInputFieldType } from '../strategy-tester/types';
import type { Rx5Manifest, Rx5ManifestInput } from './orrnnTypes';

export type StrategyManifestInput = Rx5ManifestInput & {
  group?: string;
  tooltip?: string;
  unit?: string;
};

export type StrategyManifestLike = Omit<Rx5Manifest, 'inputs'> & {
  inputs: StrategyManifestInput[];
};

export interface StrategyPropertiesResult {
  inputs: Record<string, number | boolean | string>;
  allowLiveTrading: boolean;
  visible: boolean;
  allowedTimeframes: string[];
  executionTarget: 'local' | 'server';
}

export interface StrategyPropertiesDialogProps {
  isOpen: boolean;
  manifest: StrategyManifestLike | null;
  scriptName?: string;
  symbol: string;
  timeframe: string;
  mode: 'attach' | 'edit';
  executionTarget?: 'local' | 'server';
  showExecutionTargetSelector?: boolean;
  initialValues?: Record<string, number | boolean | string>;
  initialAllowLiveTrading?: boolean;
  initialVisible?: boolean;
  initialAllowedTimeframes?: string[];
  openPositionsCount?: number;
  availableSymbols?: string[];
  unsafeChangeWarning?: string | null;
  isSubmitting?: boolean;
  onConfirm: (payload: StrategyPropertiesResult) => void | Promise<void>;
  onClose: () => void;
}

type DialogTab = 'common' | 'inputs' | 'visualization';

type InputDisplaySection =
  | { kind: 'single'; input: StrategyManifestInput }
  | { kind: 'group'; groupName: string; inputs: StrategyManifestInput[] };

const TIMEFRAME_OPTIONS = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'] as const;
const SOURCE_OPTIONS = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] as const;
const FALLBACK_SYMBOLS = ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD', 'BTCUSD', 'US500'] as const;
const NUMERIC_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const HEX_SIX_PATTERN = /^#[0-9a-fA-F]{6}$/;

const TOKEN_COLOR_MAP: Record<string, string> = {
  'token:info': 'var(--color-info)',
  'token:profit': 'var(--color-profit)',
  'token:loss': 'var(--color-loss)',
  'token:warning': 'var(--color-warning)',
  'token:primary': 'var(--accent-primary)',
  'token:text': 'var(--text-primary)',
};

function numberToPlainString(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const str = String(value);
  if (!/[eE]/.test(str)) return str;
  const sign = value < 0 ? '-' : '';
  const absStr = Math.abs(value).toString();
  const [coeff, expPart] = absStr.split(/[eE]/);
  const exp = Number(expPart);
  const [intPart, fracPart = ''] = coeff.split('.');
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) {
    return `${sign}0.${'0'.repeat(Math.abs(decimalPos))}${digits}`;
  }
  if (decimalPos >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalPos - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

function formatNumericDraft(val: number | boolean | string): string {
  if (typeof val === 'number') return numberToPlainString(val);
  if (typeof val === 'string') return val;
  return val ? '1' : '0';
}

function buildDefaultInputs(
  manifest: StrategyManifestLike | null,
): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  if (!manifest) return out;
  for (const inp of manifest.inputs) {
    out[inp.id] = inp.defval;
  }
  return out;
}

function buildInitialDrafts(
  manifest: StrategyManifestLike | null,
  values: Record<string, number | boolean | string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!manifest) return out;
  for (const inp of manifest.inputs) {
    if (inp.type === 'int' || inp.type === 'float') {
      const v = values[inp.id] ?? inp.defval;
      out[inp.id] = formatNumericDraft(v);
    }
  }
  return out;
}

function validateNumericDraft(inp: StrategyManifestInput, raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || !NUMERIC_PATTERN.test(trimmed)) {
    return 'Enter a valid number';
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return 'Enter a finite number';
  }
  if (inp.type === 'int' && !Number.isInteger(parsed)) {
    return 'Must be an integer';
  }
  if (inp.min !== undefined && Number.isFinite(inp.min) && parsed < inp.min) {
    return `Min ${numberToPlainString(inp.min)}`;
  }
  if (inp.max !== undefined && Number.isFinite(inp.max) && parsed > inp.max) {
    return `Max ${numberToPlainString(inp.max)}`;
  }
  return null;
}

function validateAllNumericDrafts(
  inputs: StrategyManifestInput[],
  drafts: Record<string, string>,
  values: Record<string, number | boolean | string>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const inp of inputs) {
    if (inp.type !== 'int' && inp.type !== 'float') continue;
    const raw = drafts[inp.id] ?? formatNumericDraft(values[inp.id] ?? inp.defval);
    const err = validateNumericDraft(inp, raw);
    if (err) errors[inp.id] = err;
  }
  return errors;
}

function toTesterInputDef(inp: StrategyManifestInput): TesterInputDef {
  const mappedType: TesterInputFieldType = inp.type === 'source' ? 'string' : inp.type;
  return {
    id: inp.id,
    title: inp.title,
    type: mappedType,
    defval: inp.defval,
    min: inp.min,
    max: inp.max,
    step: inp.step,
    options: inp.options,
    optimizable: inp.optimizable,
  };
}

function resolveColorSwatchStyle(raw: string): string {
  const trimmed = raw.trim();
  if (TOKEN_COLOR_MAP[trimmed]) return TOKEN_COLOR_MAP[trimmed];
  return trimmed || 'var(--bg-elevated)';
}

function countDecimalPlaces(text: string): number {
  const dotIdx = text.indexOf('.');
  if (dotIdx < 0) return 0;
  return Math.max(0, text.length - dotIdx - 1);
}

function buildInputSections(inputs: StrategyManifestInput[]): InputDisplaySection[] {
  const sections: InputDisplaySection[] = [];
  const groupIndexByName = new Map<string, number>();

  for (const inp of inputs) {
    const groupName = inp.group?.trim();
    if (!groupName) {
      sections.push({ kind: 'single', input: inp });
      continue;
    }
    const existingIdx = groupIndexByName.get(groupName);
    if (existingIdx !== undefined) {
      const existing = sections[existingIdx];
      if (existing.kind === 'group') {
        existing.inputs.push(inp);
      }
    } else {
      groupIndexByName.set(groupName, sections.length);
      sections.push({ kind: 'group', groupName, inputs: [inp] });
    }
  }
  return sections;
}

function sanitizeFileSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'Strategy';
}

export function formatStrategySetFile(
  inputs: StrategyManifestInput[],
  values: Record<string, number | boolean | string>,
  drafts: Record<string, string>,
  meta?: { title?: string; symbol?: string; timeframe?: string },
): string {
  const lines: string[] = ['; RTX5 Strategy Parameters'];
  if (meta?.title) lines.push(`; Script: ${meta.title}`);
  if (meta?.symbol || meta?.timeframe) {
    lines.push(`; Market: ${[meta.symbol, meta.timeframe].filter(Boolean).join(' ')}`);
  }
  for (const inp of inputs) {
    if (inp.type === 'float') {
      const draft = drafts[inp.id]?.trim();
      const serialized = draft && NUMERIC_PATTERN.test(draft)
        ? draft
        : formatNumericDraft(values[inp.id] ?? inp.defval);
      lines.push(`${inp.id}=${serialized}`);
    } else if (inp.type === 'int') {
      const val = values[inp.id] ?? inp.defval;
      lines.push(`${inp.id}=${typeof val === 'number' ? String(Math.trunc(val)) : String(val)}`);
    } else {
      const val = values[inp.id] ?? inp.defval;
      lines.push(`${inp.id}=${String(val)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

async function readTextFile(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read file'));
    reader.readAsText(file);
  });
}

function renderTypeBadge(inp: StrategyManifestInput, value: number | boolean | string) {
  switch (inp.type) {
    case 'string':
      return (
        <span
          aria-hidden="true"
          style={{ fontFamily: 'var(--font-mono)' }}
          className="inline-flex h-4 w-5 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] text-[10px] font-semibold leading-none text-[var(--color-warning)]"
        >
          ab
        </span>
      );
    case 'int':
      return (
        <span
          aria-hidden="true"
          style={{ fontFamily: 'var(--font-mono)' }}
          className="inline-flex h-4 w-5 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] text-[10px] font-semibold leading-none text-[var(--color-info)]"
        >
          01
        </span>
      );
    case 'float':
      return (
        <span
          aria-hidden="true"
          style={{ fontFamily: 'var(--font-mono)' }}
          className="inline-flex h-4 w-5 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] text-[10px] font-semibold leading-none text-[var(--color-info)]"
        >
          ½
        </span>
      );
    case 'bool':
      return (
        <span
          aria-hidden="true"
          className="inline-flex h-4 w-5 shrink-0 items-center justify-center text-[var(--color-profit)]"
        >
          <ToggleRight className="h-3.5 w-3.5" />
        </span>
      );
    case 'enum':
      return (
        <span
          aria-hidden="true"
          className="inline-flex h-4 w-5 shrink-0 items-center justify-center text-[var(--color-info)]"
        >
          <List className="h-3.5 w-3.5" />
        </span>
      );
    case 'color':
      return (
        <span
          aria-hidden="true"
          data-testid={`input-color-swatch-${inp.id}`}
          style={{
            backgroundColor: resolveColorSwatchStyle(String(value)),
            border: '1px solid var(--border-primary)',
          }}
          className="inline-block h-3.5 w-3.5 shrink-0 rounded-[2px]"
        />
      );
    case 'symbol':
      return (
        <span
          aria-hidden="true"
          style={{ fontFamily: 'var(--font-mono)' }}
          className="inline-flex h-4 w-5 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] text-[10px] font-semibold leading-none text-[var(--text-secondary)]"
        >
          ab
        </span>
      );
    case 'timeframe':
      return (
        <span
          aria-hidden="true"
          className="inline-flex h-4 w-5 shrink-0 items-center justify-center text-[var(--text-secondary)]"
        >
          <Clock className="h-3.5 w-3.5" />
        </span>
      );
    case 'source':
    default:
      return (
        <span
          aria-hidden="true"
          className="inline-flex h-4 w-5 shrink-0 items-center justify-center text-[var(--text-secondary)]"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </span>
      );
  }
}

export const StrategyPropertiesDialog: React.FC<StrategyPropertiesDialogProps> = ({
  isOpen,
  manifest,
  scriptName,
  symbol,
  timeframe,
  mode,
  executionTarget: initialExecutionTarget = 'local',
  showExecutionTargetSelector = false,
  initialValues,
  initialAllowLiveTrading = true,
  initialVisible = true,
  initialAllowedTimeframes,
  openPositionsCount = 0,
  availableSymbols,
  unsafeChangeWarning = null,
  isSubmitting = false,
  onConfirm,
  onClose,
}) => {
  const titleId = useId();
  const symbolDatalistId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useDialogFocusScope({
    isOpen,
    dialogRef,
    onClose,
    initialFocusRef: closeButtonRef,
  });
  const { dragStyle, dragHandleProps } = useDraggableSheet({ isOpen, elementRef: dialogRef });

  const defaults = useMemo(() => buildDefaultInputs(manifest), [manifest]);
  const [activeTab, setActiveTab] = useState<DialogTab>('inputs');
  const [values, setValues] = useState<Record<string, number | boolean | string>>(() => ({
    ...defaults,
    ...(initialValues ?? {}),
  }));
  const [rawDrafts, setRawDrafts] = useState<Record<string, string>>(() =>
    buildInitialDrafts(manifest, { ...defaults, ...(initialValues ?? {}) }),
  );
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [allowLiveTrading, setAllowLiveTrading] = useState<boolean>(initialAllowLiveTrading);
  const [executionTarget, setExecutionTarget] = useState<'local' | 'server'>(initialExecutionTarget);
  const [visible, setVisible] = useState<boolean>(initialVisible);
  const [allTimeframes, setAllTimeframes] = useState<boolean>(
    !initialAllowedTimeframes || initialAllowedTimeframes.length === 0,
  );
  const [selectedTimeframes, setSelectedTimeframes] = useState<string[]>(() =>
    initialAllowedTimeframes && initialAllowedTimeframes.length > 0
      ? [...initialAllowedTimeframes]
      : [...TIMEFRAME_OPTIONS],
  );
  const [statusMessage, setStatusMessage] = useState<{
    tone: 'info' | 'warning' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const merged = { ...defaults, ...(initialValues ?? {}) };
    setActiveTab('inputs');
    setValues(merged);
    setRawDrafts(buildInitialDrafts(manifest, merged));
    setCollapsedGroups({});
    setAllowLiveTrading(initialAllowLiveTrading);
    setExecutionTarget(initialExecutionTarget);
    setVisible(initialVisible);
    const useAll = !initialAllowedTimeframes || initialAllowedTimeframes.length === 0;
    setAllTimeframes(useAll);
    setSelectedTimeframes(useAll ? [...TIMEFRAME_OPTIONS] : [...initialAllowedTimeframes]);
    setStatusMessage(null);
  }, [
    defaults,
    initialAllowedTimeframes,
    initialAllowLiveTrading,
    initialExecutionTarget,
    initialValues,
    initialVisible,
    isOpen,
    manifest,
  ]);

  const symbolChoices = useMemo(() => {
    const base = availableSymbols && availableSymbols.length > 0 ? availableSymbols : [...FALLBACK_SYMBOLS];
    const unique = new Set<string>(base);
    if (symbol) unique.add(symbol);
    return Array.from(unique);
  }, [availableSymbols, symbol]);

  const inputSections = useMemo(
    () => buildInputSections(manifest?.inputs ?? []),
    [manifest],
  );

  const validationErrors = useMemo(
    () => validateAllNumericDrafts(manifest?.inputs ?? [], rawDrafts, values),
    [manifest, rawDrafts, values],
  );
  const validationErrorEntries = Object.entries(validationErrors);
  const hasValidationErrors = validationErrorEntries.length > 0;

  if (!isOpen || !manifest) return null;

  const displayTitle = manifest.title?.trim() || scriptName?.trim() || 'Strategy';
  const modeLabel = manifest.mode === 'indicator' ? 'Custom Indicator' : 'Automated Strategy';

  const permissionBadges: string[] = [];
  if (manifest.permissions?.place_orders) permissionBadges.push('Place Orders');
  if (manifest.permissions?.modify_orders) permissionBadges.push('Modify Orders');
  if (manifest.permissions?.simulated_orders) permissionBadges.push('Simulated Orders');
  if (manifest.permissions?.read_account) permissionBadges.push('Read Account');
  if (manifest.permissions?.request_history) permissionBadges.push('Request History');
  if (manifest.permissions?.emit_alerts) permissionBadges.push('Emit Alerts');
  if (manifest.permissions?.gpu_compute) permissionBadges.push('GPU Compute');

  const handleNumericChange = (inp: StrategyManifestInput, nextRaw: string) => {
    setRawDrafts((prev) => ({ ...prev, [inp.id]: nextRaw }));
    const err = validateNumericDraft(inp, nextRaw);
    if (!err) {
      const parsed = Number(nextRaw.trim());
      setValues((prev) => ({
        ...prev,
        [inp.id]: inp.type === 'int' ? Math.trunc(parsed) : parsed,
      }));
    }
  };

  const handleFloatKeyDown = (
    inp: StrategyManifestInput,
    event: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const step = inp.step;
    if (step === undefined || !Number.isFinite(step) || step <= 0) return;
    event.preventDefault();
    const currentRaw = rawDrafts[inp.id] ?? formatNumericDraft(values[inp.id] ?? inp.defval);
    const currentNum = Number(currentRaw.trim());
    const base = Number.isFinite(currentNum)
      ? currentNum
      : typeof inp.defval === 'number'
        ? inp.defval
        : 0;
    const delta = event.key === 'ArrowUp' ? step : -step;
    let nextNum = base + delta;
    if (inp.min !== undefined && Number.isFinite(inp.min)) nextNum = Math.max(inp.min, nextNum);
    if (inp.max !== undefined && Number.isFinite(inp.max)) nextNum = Math.min(inp.max, nextNum);
    const decimals = Math.max(
      countDecimalPlaces(currentRaw.trim()),
      countDecimalPlaces(numberToPlainString(step)),
    );
    const formatted = decimals > 0 ? nextNum.toFixed(Math.min(decimals, 10)) : numberToPlainString(nextNum);
    handleNumericChange(inp, formatted);
  };

  const handleDirectFieldChange = (inp: StrategyManifestInput, nextVal: string | boolean) => {
    setValues((prev) => ({
      ...prev,
      [inp.id]: inp.type === 'bool' ? Boolean(nextVal) : String(nextVal),
    }));
  };

  const handleReset = () => {
    const freshDefaults = buildDefaultInputs(manifest);
    setValues(freshDefaults);
    setRawDrafts(buildInitialDrafts(manifest, freshDefaults));
    setStatusMessage({ tone: 'info', text: 'Inputs reset to default values.' });
  };

  const handleLoadSetClick = () => {
    fileInputRef.current?.click();
  };

  const handleLoadSetFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;

    try {
      const rawText = await readTextFile(file);
      const parsed = parseSetFile(rawText);
      const byId = new Map<string, StrategyManifestInput>();
      for (const inp of manifest.inputs) {
        byId.set(inp.id, inp);
      }

      const nextValues = { ...values };
      const nextDrafts = { ...rawDrafts };
      let appliedCount = 0;
      const unknownKeys: string[] = [];

      for (const entry of parsed.entries) {
        const inp = byId.get(entry.key);
        if (!inp) {
          unknownKeys.push(entry.key);
          continue;
        }
        const coerced = coerceInputValue(toTesterInputDef(inp), entry.value);
        if (inp.type === 'source') {
          const str = String(coerced);
          nextValues[inp.id] = (SOURCE_OPTIONS as readonly string[]).includes(str)
            ? str
            : String(inp.defval);
        } else {
          nextValues[inp.id] = coerced;
        }

        if (inp.type === 'float') {
          const rawTrim = entry.rawValue.trim();
          const rawNum = Number(rawTrim);
          if (
            NUMERIC_PATTERN.test(rawTrim) &&
            Number.isFinite(rawNum) &&
            rawNum === Number(coerced)
          ) {
            nextDrafts[inp.id] = rawTrim;
          } else {
            nextDrafts[inp.id] = formatNumericDraft(coerced);
          }
        } else if (inp.type === 'int') {
          nextDrafts[inp.id] = formatNumericDraft(coerced);
        }
        appliedCount += 1;
      }

      setValues(nextValues);
      setRawDrafts(nextDrafts);

      if (appliedCount === 0) {
        setStatusMessage({
          tone: 'warning',
          text: `No matching parameters found in ${file.name}.`,
        });
      } else if (unknownKeys.length > 0) {
        setStatusMessage({
          tone: 'warning',
          text: `Loaded ${appliedCount} parameter(s) from ${file.name} (${unknownKeys.length} unrecognized skipped).`,
        });
      } else {
        setStatusMessage({
          tone: 'info',
          text: `Loaded ${appliedCount} parameter(s) from ${file.name}.`,
        });
      }
    } catch {
      setStatusMessage({
        tone: 'error',
        text: `Failed to read parameter file ${file.name}.`,
      });
    }
  };

  const handleSaveSetClick = () => {
    const content = formatStrategySetFile(manifest.inputs, values, rawDrafts, {
      title: displayTitle,
      symbol,
      timeframe,
    });
    const fileName = `${sanitizeFileSegment(displayTitle)}_${sanitizeFileSegment(symbol)}.set`;
    try {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setStatusMessage({
        tone: 'info',
        text: `Saved ${manifest.inputs.length} parameter(s) to ${fileName}.`,
      });
    } catch {
      setStatusMessage({
        tone: 'error',
        text: `Unable to export ${fileName}.`,
      });
    }
  };

  const handleToggleTimeframe = (tf: string, checked: boolean) => {
    setSelectedTimeframes((prev) => {
      if (checked) {
        return prev.includes(tf) ? prev : [...prev, tf];
      }
      return prev.filter((item) => item !== tf);
    });
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (hasValidationErrors || isSubmitting) return;

    const finalInputs: Record<string, number | boolean | string> = {};
    for (const inp of manifest.inputs) {
      if (inp.type === 'int' || inp.type === 'float') {
        const raw = rawDrafts[inp.id] ?? formatNumericDraft(values[inp.id] ?? inp.defval);
        const parsed = Number(raw.trim());
        finalInputs[inp.id] = inp.type === 'int' ? Math.trunc(parsed) : parsed;
      } else if (inp.type === 'bool') {
        finalInputs[inp.id] = Boolean(values[inp.id] ?? inp.defval);
      } else {
        finalInputs[inp.id] = String(values[inp.id] ?? inp.defval);
      }
    }

    const finalAllowedTimeframes = allTimeframes
      ? []
      : TIMEFRAME_OPTIONS.filter((tf) => selectedTimeframes.includes(tf));

    void onConfirm({
      inputs: finalInputs,
      allowLiveTrading,
      visible,
      allowedTimeframes: finalAllowedTimeframes,
      executionTarget,
    });
  };

  const renderInputRow = (inp: StrategyManifestInput, indented: boolean) => {
    const val = values[inp.id] ?? inp.defval;
    const labelText = inp.title?.trim() || inp.id;
    const controlId = `strategy-prop-input-${inp.id}`;
    const errorText = validationErrors[inp.id];
    const stringVal = String(val);

    return (
      <tr
        key={inp.id}
        data-testid={`input-row-${inp.id}`}
        className="border-b border-[var(--border-primary)] bg-[var(--bg-primary)] transition-colors hover:bg-[var(--bg-hover,var(--bg-quaternary))]"
      >
        <td
          title={inp.tooltip}
          className={`w-[54%] border-r border-[var(--border-primary)] py-1.5 pr-2 align-middle ${
            indented ? 'pl-6' : 'pl-2.5'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            {renderTypeBadge(inp, val)}
            <label
              htmlFor={controlId}
              title={inp.tooltip}
              className="truncate text-[12px] text-[var(--text-primary)]"
            >
              {labelText}
            </label>
            {inp.tooltip && (
              <span
                title={inp.tooltip}
                aria-label={inp.tooltip}
                data-testid={`input-tooltip-${inp.id}`}
                className="ml-auto inline-flex shrink-0 items-center text-[var(--text-muted,var(--text-secondary))]"
              >
                <Info className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}
          </div>
        </td>
        <td className="w-[46%] px-2 py-1 align-middle">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              {inp.type === 'bool' ? (
                <select
                  id={controlId}
                  data-testid={`input-control-${inp.id}`}
                  value={Boolean(val) ? 'true' : 'false'}
                  onChange={(e) => handleDirectFieldChange(inp, e.currentTarget.value === 'true')}
                  className="h-6 w-full rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                >
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              ) : inp.type === 'enum' ? (
                <select
                  id={controlId}
                  data-testid={`input-control-${inp.id}`}
                  value={stringVal}
                  onChange={(e) => handleDirectFieldChange(inp, e.currentTarget.value)}
                  className="h-6 w-full rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                >
                  {(inp.options && inp.options.length > 0 ? inp.options : [stringVal]).map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : inp.type === 'timeframe' ? (
                <select
                  id={controlId}
                  data-testid={`input-control-${inp.id}`}
                  value={stringVal}
                  onChange={(e) => handleDirectFieldChange(inp, e.currentTarget.value)}
                  className="h-6 w-full rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                >
                  {TIMEFRAME_OPTIONS.map((tf) => (
                    <option key={tf} value={tf}>
                      {tf}
                    </option>
                  ))}
                </select>
              ) : inp.type === 'source' ? (
                <select
                  id={controlId}
                  data-testid={`input-control-${inp.id}`}
                  value={stringVal}
                  onChange={(e) => handleDirectFieldChange(inp, e.currentTarget.value)}
                  className="h-6 w-full rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                >
                  {SOURCE_OPTIONS.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
              ) : inp.type === 'color' ? (
                <div className="flex w-full items-center gap-1.5">
                  {HEX_SIX_PATTERN.test(stringVal) && (
                    <input
                      type="color"
                      aria-label={`${labelText} color picker`}
                      data-testid={`input-color-picker-${inp.id}`}
                      value={stringVal}
                      onChange={(e) => handleDirectFieldChange(inp, e.currentTarget.value)}
                      className="h-6 w-7 shrink-0 cursor-pointer rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] p-0.5"
                    />
                  )}
                  <input
                    id={controlId}
                    type="text"
                    data-testid={`input-control-${inp.id}`}
                    value={stringVal}
                    onChange={(e) => handleDirectFieldChange(inp, e.currentTarget.value)}
                    style={{ fontFamily: 'var(--font-mono)' }}
                    className="h-6 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                  />
                </div>
              ) : inp.type === 'symbol' ? (
                <input
                  id={controlId}
                  type="text"
                  list={symbolDatalistId}
                  data-testid={`input-control-${inp.id}`}
                  value={stringVal}
                  onChange={(e) => handleDirectFieldChange(inp, e.currentTarget.value)}
                  className="h-6 w-full rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                />
              ) : inp.type === 'int' ? (
                <input
                  id={controlId}
                  type="number"
                  step={inp.step ?? 1}
                  data-testid={`input-control-${inp.id}`}
                  aria-invalid={Boolean(errorText)}
                  value={rawDrafts[inp.id] ?? formatNumericDraft(val)}
                  onChange={(e) => handleNumericChange(inp, e.currentTarget.value)}
                  style={{ fontFamily: 'var(--font-mono)' }}
                  className={`h-6 min-w-0 flex-1 rounded-[var(--radius-sm)] border bg-[var(--bg-elevated)] px-1.5 text-right text-[12px] tabular-nums text-[var(--text-primary)] focus:outline-none ${
                    errorText
                      ? 'border-[var(--color-loss)] focus:border-[var(--color-loss)]'
                      : 'border-[var(--border-primary)] focus:border-[var(--color-info)]'
                  }`}
                />
              ) : inp.type === 'float' ? (
                <input
                  id={controlId}
                  type="text"
                  inputMode="decimal"
                  data-step={inp.step !== undefined ? String(inp.step) : undefined}
                  data-testid={`input-control-${inp.id}`}
                  aria-invalid={Boolean(errorText)}
                  value={rawDrafts[inp.id] ?? formatNumericDraft(val)}
                  onChange={(e) => handleNumericChange(inp, e.currentTarget.value)}
                  onKeyDown={(e) => handleFloatKeyDown(inp, e)}
                  style={{ fontFamily: 'var(--font-mono)' }}
                  className={`h-6 min-w-0 flex-1 rounded-[var(--radius-sm)] border bg-[var(--bg-elevated)] px-1.5 text-right text-[12px] tabular-nums text-[var(--text-primary)] focus:outline-none ${
                    errorText
                      ? 'border-[var(--color-loss)] focus:border-[var(--color-loss)]'
                      : 'border-[var(--border-primary)] focus:border-[var(--color-info)]'
                  }`}
                />
              ) : (
                <input
                  id={controlId}
                  type="text"
                  data-testid={`input-control-${inp.id}`}
                  value={stringVal}
                  onChange={(e) => handleDirectFieldChange(inp, e.currentTarget.value)}
                  className="h-6 w-full rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                />
              )}
              {inp.unit && (
                <span
                  data-testid={`input-unit-${inp.id}`}
                  className="shrink-0 text-[11px] text-[var(--text-muted,var(--text-secondary))]"
                >
                  {inp.unit}
                </span>
              )}
            </div>
            {errorText && (
              <span
                role="alert"
                data-testid={`input-error-${inp.id}`}
                className="text-[11px] text-[var(--color-loss)]"
              >
                {errorText}
              </span>
            )}
          </div>
        </td>
      </tr>
    );
  };

  const content = (
    <div
      className="fixed inset-0 z-[10025] flex items-center justify-center bg-transparent p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="strategy-properties-dialog"
        style={{
          ...dragStyle,
          fontFamily: 'var(--font-sans)',
          width: '680px',
          height: '500px',
          minWidth: '540px',
          minHeight: '420px',
          maxWidth: 'calc(100vw - 32px)',
          maxHeight: 'calc(100dvh - 32px)',
          resize: 'both',
        }}
        className="flex flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-primary)] bg-[var(--bg-surface,var(--bg-secondary))] text-[var(--text-primary)] shadow-[var(--shadow-xl)]"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header
          className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-primary)] bg-[var(--bg-elevated)] px-3.5 py-2.5"
          {...dragHandleProps}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-primary)] text-[var(--color-info)]">
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <h2
              id={titleId}
              data-testid="strategy-props-title"
              className="truncate text-[13px] font-semibold text-[var(--text-primary)]"
            >
              Algo Properties — {displayTitle} ({symbol},{timeframe})
            </h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="Close properties dialog"
            data-testid="strategy-props-close"
            onClick={onClose}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover,var(--bg-quaternary))] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-info)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <nav
          role="tablist"
          aria-label="Algo properties sections"
          className="flex shrink-0 items-center gap-1 border-b border-[var(--border-primary)] bg-[var(--bg-surface,var(--bg-secondary))] px-3.5"
        >
          {(
            [
              { id: 'common', label: 'Common' },
              { id: 'inputs', label: 'Inputs' },
              { id: 'visualization', label: 'Visualization' },
            ] as const
          ).map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`strategy-props-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`-mb-px border-b-2 px-3 py-2 text-[12px] transition-colors ${
                  isActive
                    ? 'border-[var(--color-info)] font-semibold text-[var(--text-primary)]'
                    : 'border-transparent font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3.5 text-[12px]">
            {activeTab === 'common' && (
              <div
                role="tabpanel"
                data-testid="strategy-props-panel-common"
                className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1"
              >
                <section className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-primary)] p-3">
                  <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-y-1.5 text-[12px]">
                    <span className="text-[var(--text-secondary)]">Strategy</span>
                    <span className="truncate font-semibold text-[var(--text-primary)]">
                      {displayTitle} <span className="font-normal text-[var(--text-muted,var(--text-secondary))]">v{manifest.version}</span>
                    </span>

                    <span className="text-[var(--text-secondary)]">Script Mode</span>
                    <span className="text-[var(--text-primary)]">{modeLabel}</span>

                    <span className="text-[var(--text-secondary)]">Symbol & Timeframe</span>
                    <span style={{ fontFamily: 'var(--font-mono)' }} className="text-[var(--text-primary)]">
                      {symbol}, {timeframe}
                    </span>

                    <span className="text-[var(--text-secondary)]">Action</span>
                    <span className="text-[var(--text-primary)]">
                      {mode === 'edit' ? 'Edit Active Instance' : 'Attach to Chart'}
                    </span>

                    <span className="text-[var(--text-secondary)]">Permissions</span>
                    <div className="flex flex-wrap gap-1">
                      {permissionBadges.length > 0 ? (
                        permissionBadges.map((perm) => (
                          <span
                            key={perm}
                            className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
                          >
                            {perm}
                          </span>
                        ))
                      ) : (
                        <span className="text-[11px] text-[var(--text-muted,var(--text-secondary))]">
                          Standard read-only execution
                        </span>
                      )}
                    </div>
                  </div>
                </section>

                <section className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-primary)] p-3">
                  <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      data-testid="strategy-props-allow-algo"
                      checked={allowLiveTrading}
                      onChange={(e) => setAllowLiveTrading(e.currentTarget.checked)}
                      className="h-3.5 w-3.5 accent-[var(--color-info)]"
                    />
                    <span className="font-medium">Allow Algo Trading</span>
                  </label>
                  <p className="mt-1 pl-5 text-[11px] text-[var(--text-muted,var(--text-secondary))]">
                    Enables automated order execution signals emitted by this strategy.
                  </p>
                </section>

                {showExecutionTargetSelector && manifest.mode === 'algo' && (
                  <section
                    data-testid="strategy-props-execution-target"
                    className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-primary)] p-3"
                  >
                    <div className="mb-2 text-[12px] font-medium text-[var(--text-primary)]">
                      Execution Target
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label
                        className={`flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-2 text-[12px] transition-colors ${
                          executionTarget === 'local'
                            ? 'border-[var(--color-info)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                            : 'border-[var(--border-primary)] bg-[var(--bg-surface,var(--bg-secondary))] text-[var(--text-secondary)] hover:bg-[var(--bg-hover,var(--bg-quaternary))]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="strategy-execution-target"
                          value="local"
                          data-testid="strategy-props-target-local"
                          checked={executionTarget === 'local'}
                          onChange={() => setExecutionTarget('local')}
                          className="h-3.5 w-3.5 accent-[var(--color-info)]"
                        />
                        <div>
                          <div className="font-medium">Local · Chart</div>
                          <div className="text-[11px] text-[var(--text-muted,var(--text-secondary))]">
                            Runs in active terminal session
                          </div>
                        </div>
                      </label>

                      <label
                        className={`flex cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-2 text-[12px] transition-colors ${
                          executionTarget === 'server'
                            ? 'border-[var(--color-info)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                            : 'border-[var(--border-primary)] bg-[var(--bg-surface,var(--bg-secondary))] text-[var(--text-secondary)] hover:bg-[var(--bg-hover,var(--bg-quaternary))]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="strategy-execution-target"
                          value="server"
                          data-testid="strategy-props-target-server"
                          checked={executionTarget === 'server'}
                          onChange={() => setExecutionTarget('server')}
                          className="h-3.5 w-3.5 accent-[var(--color-info)]"
                        />
                        <div>
                          <div className="font-medium">Server · 24/7</div>
                          <div className="text-[11px] text-[var(--text-muted,var(--text-secondary))]">
                            Runs continuously on RTX5 host
                          </div>
                        </div>
                      </label>
                    </div>
                  </section>
                )}

                {openPositionsCount > 0 && (
                  <div
                    role="status"
                    data-testid="strategy-props-open-positions-warning"
                    className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--color-warning)] bg-[var(--bg-elevated)] px-3 py-2 text-[11px] text-[var(--color-warning)]"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {openPositionsCount} open position(s) on {symbol} will remain open; new inputs apply on the next bar/tick without closing existing positions.
                    </span>
                  </div>
                )}

                {unsafeChangeWarning && (
                  <div
                    role="alert"
                    data-testid="strategy-props-unsafe-warning"
                    className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--color-warning)] bg-[var(--bg-elevated)] px-3 py-2 text-[11px] text-[var(--color-warning)]"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{unsafeChangeWarning}</span>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'inputs' && (
              <div
                role="tabpanel"
                data-testid="strategy-props-panel-inputs"
                className="flex min-h-0 flex-1 flex-col gap-2"
              >
                <div className="flex min-h-0 flex-1 gap-3">
                  <div className="min-h-0 min-w-0 flex-1 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-primary)]">
                    <table className="w-full border-collapse text-left">
                      <thead className="sticky top-0 z-10 bg-[var(--bg-elevated)]">
                        <tr className="border-b border-[var(--border-primary)] text-[11px] font-semibold text-[var(--text-secondary)]">
                          <th className="w-[54%] border-r border-[var(--border-primary)] px-2.5 py-1.5 font-semibold">
                            Variable
                          </th>
                          <th className="w-[46%] px-2.5 py-1.5 font-semibold">Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {manifest.inputs.length === 0 ? (
                          <tr>
                            <td
                              colSpan={2}
                              className="px-3 py-6 text-center text-[12px] text-[var(--text-muted,var(--text-secondary))]"
                            >
                              This script defines no configurable inputs.
                            </td>
                          </tr>
                        ) : (
                          inputSections.map((section) => {
                            if (section.kind === 'single') {
                              return renderInputRow(section.input, false);
                            }
                            const isCollapsed = Boolean(collapsedGroups[section.groupName]);
                            return (
                              <React.Fragment key={`group-${section.groupName}`}>
                                <tr className="border-b border-[var(--border-primary)] bg-[var(--bg-elevated)]">
                                  <td colSpan={2} className="p-0">
                                    <button
                                      type="button"
                                      aria-expanded={!isCollapsed}
                                      data-testid={`input-group-toggle-${section.groupName}`}
                                      onClick={() =>
                                        setCollapsedGroups((prev) => ({
                                          ...prev,
                                          [section.groupName]: !prev[section.groupName],
                                        }))
                                      }
                                      className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover,var(--bg-quaternary))] hover:text-[var(--text-primary)]"
                                    >
                                      {isCollapsed ? (
                                        <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      ) : (
                                        <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      )}
                                      <span className="truncate">{section.groupName}</span>
                                    </button>
                                  </td>
                                </tr>
                                {!isCollapsed &&
                                  section.inputs.map((inp) => renderInputRow(inp, true))}
                              </React.Fragment>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                    <datalist id={symbolDatalistId}>
                      {symbolChoices.map((sym) => (
                        <option key={sym} value={sym} />
                      ))}
                    </datalist>
                  </div>

                  <div className="flex w-[88px] shrink-0 flex-col gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".set,.txt"
                      data-testid="strategy-props-file-input"
                      onChange={handleLoadSetFile}
                      className="hidden"
                    />
                    <button
                      type="button"
                      data-testid="strategy-props-load-set"
                      onClick={handleLoadSetClick}
                      className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover,var(--bg-quaternary))]"
                    >
                      <Upload className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                      <span>Load</span>
                    </button>
                    <button
                      type="button"
                      data-testid="strategy-props-save-set"
                      onClick={handleSaveSetClick}
                      className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover,var(--bg-quaternary))]"
                    >
                      <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                      <span>Save</span>
                    </button>
                  </div>
                </div>

                <div
                  data-testid="strategy-props-status"
                  className="min-h-[18px] truncate text-[11px]"
                >
                  {hasValidationErrors ? (
                    <span className="text-[var(--color-loss)]">
                      {validationErrorEntries.length} input validation error(s) — fix highlighted fields before confirming.
                    </span>
                  ) : statusMessage ? (
                    <span
                      className={
                        statusMessage.tone === 'error'
                          ? 'text-[var(--color-loss)]'
                          : statusMessage.tone === 'warning'
                            ? 'text-[var(--color-warning)]'
                            : 'text-[var(--text-secondary)]'
                      }
                    >
                      {statusMessage.text}
                    </span>
                  ) : unsafeChangeWarning ? (
                    <span className="text-[var(--color-warning)]">{unsafeChangeWarning}</span>
                  ) : (
                    <span className="text-[var(--text-muted,var(--text-secondary))]">
                      Double-click or edit values directly. Use Load/Save for Preset files.
                    </span>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'visualization' && (
              <div
                role="tabpanel"
                data-testid="strategy-props-panel-visualization"
                className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1"
              >
                <section className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-primary)] p-3">
                  <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      data-testid="strategy-props-visible"
                      checked={visible}
                      onChange={(e) => setVisible(e.currentTarget.checked)}
                      className="h-3.5 w-3.5 accent-[var(--color-info)]"
                    />
                    <span className="font-medium">Show on chart</span>
                  </label>
                  <p className="mt-1 pl-5 text-[11px] text-[var(--text-muted,var(--text-secondary))]">
                    Controls whether plots, markers, and drawings from this script render on the chart.
                  </p>
                </section>

                <section className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-primary)] p-3">
                  <label className="mb-3 flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      data-testid="strategy-props-all-tf"
                      checked={allTimeframes}
                      onChange={(e) => setAllTimeframes(e.currentTarget.checked)}
                      className="h-3.5 w-3.5 accent-[var(--color-info)]"
                    />
                    <span className="font-medium">All timeframes</span>
                  </label>

                  <div className="grid grid-cols-3 gap-2 pl-5">
                    {TIMEFRAME_OPTIONS.map((tf) => {
                      const isChecked = allTimeframes || selectedTimeframes.includes(tf);
                      return (
                        <label
                          key={tf}
                          className={`flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-primary)] px-2.5 py-1.5 text-[12px] ${
                            allTimeframes
                              ? 'cursor-not-allowed bg-[var(--bg-surface,var(--bg-secondary))] text-[var(--text-muted,var(--text-secondary))] opacity-60'
                              : 'cursor-pointer bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover,var(--bg-quaternary))]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={allTimeframes}
                            data-testid={`strategy-props-tf-${tf}`}
                            checked={isChecked}
                            onChange={(e) => handleToggleTimeframe(tf, e.currentTarget.checked)}
                            className="h-3.5 w-3.5 accent-[var(--color-info)]"
                          />
                          <span style={{ fontFamily: 'var(--font-mono)' }}>{tf}</span>
                        </label>
                      );
                    })}
                  </div>
                </section>
              </div>
            )}
          </div>

          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-primary)] bg-[var(--bg-elevated)] px-3.5 py-2.5">
            <button
              type="submit"
              disabled={hasValidationErrors || isSubmitting}
              data-testid="strategy-props-ok"
              className="h-7 min-w-[76px] rounded-[var(--radius-sm)] border border-[var(--color-info)] bg-[var(--accent-primary,var(--color-info))] px-3 text-[12px] font-semibold text-[var(--text-primary)] transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? 'Applying...' : 'OK'}
            </button>
            <button
              type="button"
              data-testid="strategy-props-cancel"
              onClick={onClose}
              className="h-7 min-w-[76px] rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-surface,var(--bg-secondary))] px-3 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover,var(--bg-quaternary))]"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="strategy-props-reset"
              onClick={handleReset}
              className="h-7 min-w-[76px] rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-surface,var(--bg-secondary))] px-3 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover,var(--bg-quaternary))]"
            >
              Reset
            </button>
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

export default StrategyPropertiesDialog;
