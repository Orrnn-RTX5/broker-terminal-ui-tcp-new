/* Copyright (c) 2026 Orrnn */

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  Info,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useDialogFocusScope } from '../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../hooks/useDraggableSheet';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import {
  coerceInputValue,
  parseSetFileForManifestInputs,
  serializeManifestInputsToSetFile,
} from '../strategy-tester/services/setFileCodec';
import type { TesterInputDef, TesterInputFieldType } from '../strategy-tester/types';
import type {
  IndicatorScopeMode,
  Rx5Manifest,
  Rx5ManifestInput,
  Rx5VisualSchema,
} from './orrnnTypes';

export interface IndicatorPlotStyleOverride {
  color: string;
  lineWidth: number;
  visible: boolean;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
}

export interface IndicatorInputsApplyPayload {
  inputs: Record<string, number | boolean | string>;
  visible: boolean;
  scopeMode: IndicatorScopeMode;
  styleOverrides?: Record<string, IndicatorPlotStyleOverride>;
  visibleTimeframes?: string[];
}

export interface IndicatorInputsDialogProps {
  isOpen: boolean;
  manifest: Rx5Manifest | null;
  visualSchema?: Rx5VisualSchema | null;
  initialValues?: Record<string, number | boolean | string>;
  initialVisible?: boolean;
  initialScopeMode?: IndicatorScopeMode;
  initialStyleOverrides?: Record<string, IndicatorPlotStyleOverride>;
  initialVisibleTimeframes?: string[];
  onApply: (payload: IndicatorInputsApplyPayload) => void;
  onClose: () => void;
}

type IndicatorDialogTab = 'inputs' | 'style' | 'visibility' | 'presets';

type InputSection =
  | { kind: 'single'; input: Rx5ManifestInput }
  | { kind: 'group'; groupName: string; inputs: Rx5ManifestInput[] };

interface StyleTargetItem {
  id: string;
  label: string;
  kind: 'Plot' | 'Level';
  defaultStyle: IndicatorPlotStyleOverride;
}

export interface IndicatorPresetRecord {
  name: string;
  scriptId: string;
  inputs: Record<string, number | boolean | string>;
  styleOverrides: Record<string, IndicatorPlotStyleOverride>;
  visibleTimeframes: string[];
  scopeMode: IndicatorScopeMode;
  visible: boolean;
  updatedAt: string;
}

export const INDICATOR_STYLE_PALETTE = [
  { value: 'token:info', label: 'Theme Info', cssVar: 'var(--color-info)' },
  { value: 'token:profit', label: 'Theme Profit', cssVar: 'var(--color-profit)' },
  { value: 'token:loss', label: 'Theme Loss', cssVar: 'var(--color-loss)' },
  { value: 'token:warning', label: 'Theme Warning', cssVar: 'var(--color-warning)' },
  { value: 'token:primary', label: 'Theme Neutral', cssVar: 'var(--color-primary)' },
  { value: 'token:text', label: 'Theme Foreground', cssVar: 'var(--text-primary)' },
  { value: 'token:tv_blue', label: 'Orrnn Blue', cssVar: 'var(--orrnn-color-blue)' },
  { value: 'token:tv_green', label: 'Orrnn Green', cssVar: 'var(--orrnn-color-green)' },
  { value: 'token:tv_red', label: 'Orrnn Red', cssVar: 'var(--orrnn-color-red)' },
  { value: 'token:tv_orange', label: 'Orrnn Orange', cssVar: 'var(--orrnn-color-orange)' },
  { value: 'token:tv_teal', label: 'Orrnn Teal', cssVar: 'var(--orrnn-color-teal)' },
  { value: 'token:tv_purple', label: 'Orrnn Purple', cssVar: 'var(--orrnn-color-purple)' },
  { value: 'token:tv_aqua', label: 'Orrnn Aqua', cssVar: 'var(--orrnn-color-aqua)' },
  { value: 'token:tv_yellow', label: 'Orrnn Yellow', cssVar: 'var(--orrnn-color-yellow)' },
] as const;

const SOURCE_OPTIONS = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] as const;
const SOURCE_LABELS: Readonly<Record<(typeof SOURCE_OPTIONS)[number], string>> = {
  close: 'Close',
  open: 'Open',
  high: 'High',
  low: 'Low',
  hl2: 'HL/2 (Median)',
  hlc3: 'HLC/3 (Typical)',
  ohlc4: 'OHLC/4 (Weighted)',
};
const TIMEFRAME_OPTIONS = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'] as const;
const LINE_WIDTH_OPTIONS = [1, 2, 3, 4] as const;
const LINE_STYLE_OPTIONS = ['solid', 'dashed', 'dotted'] as const;
const PRESET_STORAGE_KEY = 'rtx5.orrnn.indicatorPresets.v1';

const PALETTE_CSS_VAR_BY_TOKEN: Readonly<Record<string, string>> = Object.fromEntries(
  INDICATOR_STYLE_PALETTE.map((entry) => [entry.value, entry.cssVar]),
);

let presetMemoryFallback: Record<string, IndicatorPresetRecord[]> = {};

function normalizeStyleColorToken(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return 'token:info';
  if (PALETTE_CSS_VAR_BY_TOKEN[trimmed]) return trimmed;
  const base = trimmed.split('@')[0]?.trim() ?? '';
  if (PALETTE_CSS_VAR_BY_TOKEN[base]) return base;
  return 'token:info';
}

function resolveSemanticSwatchCss(raw?: string): string {
  const token = normalizeStyleColorToken(raw);
  return PALETTE_CSS_VAR_BY_TOKEN[token] ?? 'var(--color-info)';
}

function clampLineWidth(width?: number): number {
  const rounded = Math.round(width ?? 2);
  return Math.max(1, Math.min(4, Number.isFinite(rounded) ? rounded : 2));
}

function buildDefaultInputs(manifest: Rx5Manifest | null): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  if (!manifest) return out;
  for (const inp of manifest.inputs) {
    out[inp.id] = inp.defval;
  }
  return out;
}

function buildStyleTargets(
  manifest: Rx5Manifest | null,
  visualSchema?: Rx5VisualSchema | null,
): StyleTargetItem[] {
  const items: StyleTargetItem[] = [];
  if (visualSchema?.plots) {
    for (const plot of visualSchema.plots) {
      items.push({
        id: plot.id,
        label: plot.title || plot.id,
        kind: 'Plot',
        defaultStyle: {
          color: normalizeStyleColorToken(plot.color),
          lineWidth: clampLineWidth(plot.line_width ?? 2),
          visible: true,
          lineStyle: 'solid',
        },
      });
    }
  }
  if (visualSchema?.hlines) {
    for (const hline of visualSchema.hlines) {
      items.push({
        id: hline.id,
        label: hline.title || hline.id,
        kind: 'Level',
        defaultStyle: {
          color: normalizeStyleColorToken(hline.color ?? 'token:primary'),
          lineWidth: clampLineWidth(hline.line_width ?? 1),
          visible: true,
          lineStyle: hline.line_style ?? 'dashed',
        },
      });
    }
  }
  if (items.length === 0 && manifest) {
    items.push({
      id: 'plot_0',
      label: manifest.title || 'Primary Plot',
      kind: 'Plot',
      defaultStyle: {
        color: 'token:info',
        lineWidth: 2,
        visible: true,
        lineStyle: 'solid',
      },
    });
  }
  return items;
}

function buildDefaultStyleOverrides(targets: readonly StyleTargetItem[]): Record<string, IndicatorPlotStyleOverride> {
  const out: Record<string, IndicatorPlotStyleOverride> = {};
  for (const target of targets) {
    out[target.id] = { ...target.defaultStyle };
  }
  return out;
}

function mergeStyleOverrides(
  targets: readonly StyleTargetItem[],
  overrides?: Record<string, IndicatorPlotStyleOverride>,
): Record<string, IndicatorPlotStyleOverride> {
  const defaults = buildDefaultStyleOverrides(targets);
  if (!overrides) return defaults;
  for (const [key, val] of Object.entries(overrides)) {
    if (!val || typeof val !== 'object') continue;
    const base = defaults[key] ?? {
      color: 'token:info',
      lineWidth: 2,
      visible: true,
      lineStyle: 'solid' as const,
    };
    defaults[key] = {
      color: normalizeStyleColorToken(val.color ?? base.color),
      lineWidth: clampLineWidth(val.lineWidth ?? base.lineWidth),
      visible: val.visible !== false,
      lineStyle: val.lineStyle ?? base.lineStyle ?? 'solid',
    };
  }
  return defaults;
}

function buildInputSections(inputs: readonly Rx5ManifestInput[]): InputSection[] {
  const sections: InputSection[] = [];
  const groupIdx = new Map<string, number>();
  for (const inp of inputs) {
    const groupName = inp.group?.trim();
    if (!groupName) {
      sections.push({ kind: 'single', input: inp });
      continue;
    }
    const existing = groupIdx.get(groupName);
    if (existing !== undefined) {
      const sec = sections[existing];
      if (sec.kind === 'group') sec.inputs.push(inp);
    } else {
      groupIdx.set(groupName, sections.length);
      sections.push({ kind: 'group', groupName, inputs: [inp] });
    }
  }
  return sections;
}

function readPresetsStore(): Record<string, IndicatorPresetRecord[]> {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(PRESET_STORAGE_KEY);
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, IndicatorPresetRecord[]>;
      }
    }
  } catch {
    // Fall back to in-memory store when storage is unavailable
  }
  return { ...presetMemoryFallback };
}

function writePresetsStore(next: Record<string, IndicatorPresetRecord[]>): void {
  presetMemoryFallback = { ...next };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Keep memory fallback intact on storage quota failure
  }
}

function loadPresetsForScript(scriptId: string): IndicatorPresetRecord[] {
  const store = readPresetsStore();
  const list = store[scriptId];
  return Array.isArray(list) ? list : [];
}

function savePresetForScript(record: IndicatorPresetRecord): IndicatorPresetRecord[] {
  const store = readPresetsStore();
  const current = Array.isArray(store[record.scriptId]) ? store[record.scriptId].slice() : [];
  const idx = current.findIndex((p) => p.name.toLowerCase() === record.name.toLowerCase());
  if (idx >= 0) current[idx] = record;
  else current.unshift(record);
  store[record.scriptId] = current;
  writePresetsStore(store);
  return current;
}

function deletePresetForScript(scriptId: string, name: string): IndicatorPresetRecord[] {
  const store = readPresetsStore();
  const current = Array.isArray(store[scriptId]) ? store[scriptId] : [];
  const next = current.filter((p) => p.name !== name);
  store[scriptId] = next;
  writePresetsStore(store);
  return next;
}

function sanitizeFileSegment(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'indicator';
}

function toTesterInputDef(inp: Rx5ManifestInput): TesterInputDef {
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

function triggerFileDownload(filename: string, content: string, mimeType: string): boolean {
  try {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    return true;
  } catch {
    return false;
  }
}

export const IndicatorInputsDialog: React.FC<IndicatorInputsDialogProps> = ({
  isOpen,
  manifest,
  visualSchema = null,
  initialValues,
  initialVisible = true,
  initialScopeMode = 'symbol_all_tf',
  initialStyleOverrides,
  initialVisibleTimeframes,
  onApply,
  onClose,
}) => {
  const tr = useUiTranslation();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useDialogFocusScope({
    isOpen,
    dialogRef,
    onClose,
    initialFocusRef: firstInputRef,
  });
  const { dragStyle, dragHandleProps } = useDraggableSheet({ isOpen, elementRef: dialogRef });

  const defaults = useMemo(() => buildDefaultInputs(manifest), [manifest]);
  const styleTargets = useMemo(() => buildStyleTargets(manifest, visualSchema), [manifest, visualSchema]);
  const inputSections = useMemo(() => buildInputSections(manifest?.inputs ?? []), [manifest]);

  const [activeTab, setActiveTab] = useState<IndicatorDialogTab>('inputs');
  const [values, setValues] = useState<Record<string, number | boolean | string>>(() => ({
    ...defaults,
    ...(initialValues ?? {}),
  }));
  const [visible, setVisible] = useState(initialVisible);
  const [scopeMode, setScopeMode] = useState<IndicatorScopeMode>(initialScopeMode);
  const [styleOverrides, setStyleOverrides] = useState<Record<string, IndicatorPlotStyleOverride>>(() =>
    mergeStyleOverrides(styleTargets, initialStyleOverrides),
  );
  const [allTimeframes, setAllTimeframes] = useState<boolean>(
    !initialVisibleTimeframes || initialVisibleTimeframes.length === 0,
  );
  const [selectedTimeframes, setSelectedTimeframes] = useState<string[]>(() =>
    initialVisibleTimeframes && initialVisibleTimeframes.length > 0
      ? [...initialVisibleTimeframes]
      : [...TIMEFRAME_OPTIONS],
  );
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [numericDrafts, setNumericDrafts] = useState<Record<string, string>>({});
  const [presetName, setPresetName] = useState('');
  const [savedPresets, setSavedPresets] = useState<IndicatorPresetRecord[]>(() =>
    manifest ? loadPresetsForScript(manifest.id) : [],
  );
  const [presetStatus, setPresetStatus] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab('inputs');
    setValues({ ...defaults, ...(initialValues ?? {}) });
    setNumericDrafts({});
    setVisible(initialVisible);
    setScopeMode(initialScopeMode);
    setStyleOverrides(mergeStyleOverrides(styleTargets, initialStyleOverrides));
    const useAll = !initialVisibleTimeframes || initialVisibleTimeframes.length === 0;
    setAllTimeframes(useAll);
    setSelectedTimeframes(useAll ? [...TIMEFRAME_OPTIONS] : [...initialVisibleTimeframes]);
    setCollapsedGroups({});
    setPresetName('');
    setPresetStatus(null);
    if (manifest) {
      setSavedPresets(loadPresetsForScript(manifest.id));
    }
  }, [
    defaults,
    initialScopeMode,
    initialStyleOverrides,
    initialValues,
    initialVisible,
    initialVisibleTimeframes,
    isOpen,
    manifest,
    styleTargets,
  ]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen || !manifest) return null;

  const normalizeNumericValue = (input: Rx5ManifestInput, parsed: number): number => {
    let clamped = parsed;
    if (input.min !== undefined) clamped = Math.max(input.min, clamped);
    if (input.max !== undefined) clamped = Math.min(input.max, clamped);
    return input.type === 'int' ? Math.round(clamped) : clamped;
  };

  const commitAllDrafts = (): Record<string, number | boolean | string> => {
    const resolved: Record<string, number | boolean | string> = { ...values };
    for (const inp of manifest.inputs) {
      if (inp.type !== 'int' && inp.type !== 'float') continue;
      if (!Object.prototype.hasOwnProperty.call(numericDrafts, inp.id)) continue;
      const draft = numericDrafts[inp.id].trim();
      if (draft !== '' && draft !== '-' && draft !== '.' && draft !== '-.') {
        const parsed = Number(draft);
        if (Number.isFinite(parsed)) {
          resolved[inp.id] = normalizeNumericValue(inp, parsed);
          continue;
        }
      }
      resolved[inp.id] = values[inp.id] ?? inp.defval;
    }
    return resolved;
  };

  const commitNumericDraft = (input: Rx5ManifestInput) => {
    const raw = numericDrafts[input.id];
    if (raw === undefined) return;
    const trimmed = raw.trim();
    if (trimmed !== '' && trimmed !== '-' && trimmed !== '.' && trimmed !== '-.') {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        const nextNum = normalizeNumericValue(input, parsed);
        setValues((prev) => ({ ...prev, [input.id]: nextNum }));
      }
    }
    setNumericDrafts((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, input.id)) return prev;
      const next = { ...prev };
      delete next[input.id];
      return next;
    });
  };

  const setFieldValue = (input: Rx5ManifestInput, raw: string | boolean) => {
    if (input.type === 'int' || input.type === 'float') {
      const text = String(raw);
      setNumericDrafts((prev) => ({ ...prev, [input.id]: text }));
      const trimmed = text.trim();
      if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
        return;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) return;
      const withinMin = input.min === undefined || parsed >= input.min;
      const withinMax = input.max === undefined || parsed <= input.max;
      if (withinMin && withinMax) {
        setValues((prev) => ({
          ...prev,
          [input.id]: input.type === 'int' ? Math.round(parsed) : parsed,
        }));
      }
      return;
    }

    setValues((prev) => {
      if (input.type === 'bool') {
        return { ...prev, [input.id]: Boolean(raw) };
      }
      return { ...prev, [input.id]: String(raw) };
    });
  };

  const updatePlotStyle = (plotId: string, patch: Partial<IndicatorPlotStyleOverride>) => {
    setStyleOverrides((prev) => {
      const current = prev[plotId] ?? {
        color: 'token:info',
        lineWidth: 2,
        visible: true,
        lineStyle: 'solid' as const,
      };
      return {
        ...prev,
        [plotId]: {
          ...current,
          ...patch,
          ...(patch.color !== undefined ? { color: normalizeStyleColorToken(patch.color) } : {}),
          ...(patch.lineWidth !== undefined ? { lineWidth: clampLineWidth(patch.lineWidth) } : {}),
        },
      };
    });
  };

  const handleToggleTimeframe = (tf: string, checked: boolean) => {
    setSelectedTimeframes((prev) => {
      if (checked) return prev.includes(tf) ? prev : [...prev, tf];
      return prev.filter((item) => item !== tf);
    });
  };

  const getCurrentVisibleTimeframes = (): string[] => (
    allTimeframes ? [] : TIMEFRAME_OPTIONS.filter((tf) => selectedTimeframes.includes(tf))
  );

  const handleReset = () => {
    setValues({ ...defaults });
    setNumericDrafts({});
    setVisible(true);
    setScopeMode('symbol_all_tf');
    setStyleOverrides(buildDefaultStyleOverrides(styleTargets));
    setAllTimeframes(true);
    setSelectedTimeframes([...TIMEFRAME_OPTIONS]);
    setPresetStatus('Reset all properties to script defaults.');
  };

  const handleSavePreset = () => {
    const cleanName = presetName.trim();
    if (!cleanName) {
      setPresetStatus('Enter a preset name before saving.');
      return;
    }
    const resolvedValues = commitAllDrafts();
    setValues(resolvedValues);
    setNumericDrafts({});
    const nextList = savePresetForScript({
      name: cleanName,
      scriptId: manifest.id,
      inputs: { ...resolvedValues },
      styleOverrides: { ...styleOverrides },
      visibleTimeframes: getCurrentVisibleTimeframes(),
      scopeMode,
      visible,
      updatedAt: new Date().toISOString(),
    });
    setSavedPresets(nextList);
    setPresetName('');
    setPresetStatus(`Saved preset "${cleanName}".`);
  };

  const handleLoadPreset = (preset: IndicatorPresetRecord) => {
    const merged: Record<string, number | boolean | string> = { ...defaults };
    for (const inp of manifest.inputs) {
      if (Object.prototype.hasOwnProperty.call(preset.inputs, inp.id)) {
        merged[inp.id] = coerceInputValue(toTesterInputDef(inp), preset.inputs[inp.id]);
      }
    }
    setValues(merged);
    setNumericDrafts({});
    setStyleOverrides(mergeStyleOverrides(styleTargets, preset.styleOverrides));
    setVisible(preset.visible !== false);
    setScopeMode(preset.scopeMode === 'symbol_tf' ? 'symbol_tf' : 'symbol_all_tf');
    const useAll = !preset.visibleTimeframes || preset.visibleTimeframes.length === 0;
    setAllTimeframes(useAll);
    setSelectedTimeframes(useAll ? [...TIMEFRAME_OPTIONS] : [...preset.visibleTimeframes]);
    setPresetStatus(`Loaded preset "${preset.name}".`);
  };

  const handleDeletePreset = (name: string) => {
    const nextList = deletePresetForScript(manifest.id, name);
    setSavedPresets(nextList);
    setPresetStatus(`Removed preset "${name}".`);
  };

  const handleExportSet = () => {
    const resolvedValues = commitAllDrafts();
    setValues(resolvedValues);
    setNumericDrafts({});
    const content = serializeManifestInputsToSetFile(manifest.inputs, resolvedValues, {
      title: manifest.title,
      headerComment: 'RTX5 Orrnn Indicator Parameter Set',
    });
    const fileName = `${sanitizeFileSegment(manifest.title)}.set`;
    const exported = triggerFileDownload(fileName, content, 'text/plain;charset=utf-8');
    setPresetStatus(
      exported
        ? `Exported ${fileName}.`
        : `Prepared ${fileName} (${manifest.inputs.length} inputs).`,
    );
  };

  const handleExportJson = () => {
    const resolvedValues = commitAllDrafts();
    setValues(resolvedValues);
    setNumericDrafts({});
    const payload = {
      schema: 'orrnn.indicator.preset.v1',
      scriptId: manifest.id,
      title: manifest.title,
      inputs: resolvedValues,
      styleOverrides,
      visibleTimeframes: getCurrentVisibleTimeframes(),
      scopeMode,
      visible,
    };
    const fileName = `${sanitizeFileSegment(manifest.title)}.preset.json`;
    const exported = triggerFileDownload(
      fileName,
      JSON.stringify(payload, null, 2) + '\n',
      'application/json;charset=utf-8',
    );
    setPresetStatus(exported ? `Exported ${fileName}.` : `Prepared ${fileName}.`);
  };

  const handleImportPresetFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      const rawText = await readTextFile(file);
      const trimmed = rawText.trim();
      if (file.name.toLowerCase().endsWith('.json') || trimmed.startsWith('{')) {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const rawInputs = (parsed.inputs && typeof parsed.inputs === 'object' ? parsed.inputs : parsed) as Record<string, unknown>;
        const nextValues: Record<string, number | boolean | string> = { ...values };
        let count = 0;
        for (const inp of manifest.inputs) {
          if (Object.prototype.hasOwnProperty.call(rawInputs, inp.id)) {
            const candidate = rawInputs[inp.id];
            if (typeof candidate === 'number' || typeof candidate === 'boolean' || typeof candidate === 'string') {
              nextValues[inp.id] = coerceInputValue(toTesterInputDef(inp), candidate);
              count++;
            }
          }
        }
        setValues(nextValues);
        setNumericDrafts({});
        if (parsed.styleOverrides && typeof parsed.styleOverrides === 'object') {
          setStyleOverrides(
            mergeStyleOverrides(styleTargets, parsed.styleOverrides as Record<string, IndicatorPlotStyleOverride>),
          );
        }
        if (Array.isArray(parsed.visibleTimeframes)) {
          const validTfs = parsed.visibleTimeframes
            .map((t) => String(t).trim().toUpperCase())
            .filter((t) => (TIMEFRAME_OPTIONS as readonly string[]).includes(t));
          const useAll = validTfs.length === 0;
          setAllTimeframes(useAll);
          setSelectedTimeframes(useAll ? [...TIMEFRAME_OPTIONS] : validTfs);
        }
        if (typeof parsed.visible === 'boolean') setVisible(parsed.visible);
        if (parsed.scopeMode === 'symbol_tf' || parsed.scopeMode === 'symbol_all_tf') {
          setScopeMode(parsed.scopeMode);
        }
        setPresetStatus(`Imported JSON preset "${file.name}" (${count} inputs).`);
      } else {
        const parsedSet = parseSetFileForManifestInputs(manifest.inputs, rawText);
        setValues(parsedSet.values);
        setNumericDrafts({});
        setPresetStatus(
          `Imported ${parsedSet.appliedCount} input(s) from ${file.name}.`,
        );
      }
    } catch {
      setPresetStatus(`Failed to import preset file "${file.name}".`);
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const resolvedValues = commitAllDrafts();
    setValues(resolvedValues);
    setNumericDrafts({});
    onApply({
      inputs: resolvedValues,
      visible,
      scopeMode,
      styleOverrides,
      visibleTimeframes: getCurrentVisibleTimeframes(),
    });
    onClose();
  };

  const renderInputRow = (inp: Rx5ManifestInput, indented: boolean) => {
    const val = values[inp.id] ?? inp.defval;
    const labelText = inp.title || inp.id;
    const controlId = `orrnn-input-${inp.id}`;

    return (
      <div
        key={inp.id}
        data-testid={`indicator-input-row-${inp.id}`}
        className={`grid grid-cols-[minmax(0,1fr)_minmax(150px,190px)] items-center gap-3 ${
          indented ? 'pl-3' : ''
        }`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <label htmlFor={controlId} title={inp.tooltip} className="truncate text-[var(--text-secondary)]">
            {labelText}
          </label>
          {inp.tooltip && (
            <span
              title={inp.tooltip}
              aria-label={inp.tooltip}
              className="inline-flex shrink-0 text-[var(--text-tertiary)]"
            >
              <Info className="h-3 w-3" aria-hidden="true" />
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {inp.type === 'bool' ? (
            <div className="flex w-full justify-end">
              <input
                id={controlId}
                type="checkbox"
                checked={Boolean(val)}
                onChange={(e) => setFieldValue(inp, e.currentTarget.checked)}
                className="h-4 w-4 accent-[var(--color-info)]"
              />
            </div>
          ) : inp.type === 'enum' || inp.type === 'source' || inp.type === 'timeframe' || inp.type === 'color' ? (
            <div className="flex w-full items-center gap-1.5">
              {inp.type === 'color' && (
                <span
                  aria-hidden="true"
                  style={{ backgroundColor: resolveSemanticSwatchCss(String(val)) }}
                  className="h-4 w-4 shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-secondary)]"
                />
              )}
              <select
                id={controlId}
                value={String(val)}
                onChange={(e) => setFieldValue(inp, e.currentTarget.value)}
                className="h-7 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
              >
                {inp.type === 'color' &&
                  INDICATOR_STYLE_PALETTE.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                {inp.type === 'source' &&
                  SOURCE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {SOURCE_LABELS[opt] ?? opt}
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
            </div>
          ) : inp.type === 'int' || inp.type === 'float' ? (
            <input
              id={controlId}
              type="number"
              value={Object.prototype.hasOwnProperty.call(numericDrafts, inp.id) ? numericDrafts[inp.id] : String(val)}
              min={inp.min}
              max={inp.max}
              step={inp.step ?? (inp.type === 'int' ? 1 : 0.1)}
              onChange={(e) => setFieldValue(inp, e.currentTarget.value)}
              onBlur={() => commitNumericDraft(inp)}
              style={{ fontFamily: 'var(--font-mono)' }}
              className="h-7 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-right text-[12px] tabular-nums text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
            />
          ) : (
            <input
              id={controlId}
              type="text"
              value={String(val)}
              onChange={(e) => setFieldValue(inp, e.currentTarget.value)}
              className="h-7 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
            />
          )}
          {inp.unit && (
            <span className="shrink-0 text-[11px] text-[var(--text-tertiary)]">{inp.unit}</span>
          )}
        </div>
      </div>
    );
  };

  const tabs: ReadonlyArray<{ id: IndicatorDialogTab; label: string }> = [
    { id: 'inputs', label: 'Inputs' },
    { id: 'style', label: tr('Style') },
    { id: 'visibility', label: 'Visibility' },
    { id: 'presets', label: 'Presets' },
  ];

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
        className="flex w-full max-w-[520px] max-h-[calc(100dvh-32px)] flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-secondary)] bg-[var(--bg-secondary)] text-[var(--text-primary)] shadow-[var(--shadow-xl)]"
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
                {manifest.title} — {tr('Properties')}
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {manifest.overlay ? 'Main Chart (Pane 0)' : 'Indicator Sub-Pane'} · v{manifest.version}
              </p>
            </div>
          </div>
          <button
            ref={firstInputRef}
            type="button"
            aria-label="Close indicator inputs"
            onClick={onClose}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-quaternary)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-info)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <nav
          role="tablist"
          aria-label="Indicator properties sections"
          className="flex shrink-0 items-center gap-1 border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-4"
        >
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`indicator-props-tab-${tab.id}`}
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

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-[12px]">
            {activeTab === 'inputs' && (
              <div role="tabpanel" data-testid="indicator-props-panel-inputs" className="space-y-3">
                {manifest.inputs.length === 0 ? (
                  <div className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-5 text-center text-[11px] text-[var(--text-secondary)]">
                    This script defines no configurable inputs.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {inputSections.map((section) => {
                      if (section.kind === 'single') {
                        return renderInputRow(section.input, false);
                      }
                      const isCollapsed = Boolean(collapsedGroups[section.groupName]);
                      return (
                        <div
                          key={section.groupName}
                          className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)]"
                        >
                          <button
                            type="button"
                            aria-expanded={!isCollapsed}
                            onClick={() =>
                              setCollapsedGroups((prev) => ({
                                ...prev,
                                [section.groupName]: !prev[section.groupName],
                              }))
                            }
                            className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>{section.groupName}</span>
                          </button>
                          {!isCollapsed && (
                            <div className="space-y-2 border-t border-[var(--border-primary)] bg-[var(--bg-secondary)] px-2.5 py-2.5">
                              {section.inputs.map((inp) => renderInputRow(inp, true))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'style' && (
              <div role="tabpanel" data-testid="indicator-props-panel-style" className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <Palette className="h-3.5 w-3.5 text-[var(--color-info)]" aria-hidden="true" />
                  <span>Customize plot colors, stroke width, line style, and plot visibility using theme tokens.</span>
                </div>
                {styleTargets.map((target) => {
                  const current = styleOverrides[target.id] ?? target.defaultStyle;
                  return (
                    <div
                      key={target.id}
                      data-testid={`indicator-style-row-${target.id}`}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-2"
                    >
                      <label className="flex min-w-0 items-center gap-2 text-[var(--text-primary)]">
                        <input
                          type="checkbox"
                          data-testid={`indicator-style-visible-${target.id}`}
                          aria-label={`${tr('Show')} ${target.label}`}
                          checked={current.visible}
                          onChange={(e) => updatePlotStyle(target.id, { visible: e.currentTarget.checked })}
                          className="h-3.5 w-3.5 accent-[var(--color-info)]"
                        />
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: resolveSemanticSwatchCss(current.color) }}
                          className="h-3 w-3 shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-secondary)]"
                        />
                        <span className="truncate font-medium">{target.label}</span>
                        <span className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-secondary)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                          {tr(target.kind)}
                        </span>
                      </label>

                      <div className="flex items-center gap-1.5">
                        <select
                          aria-label={`${target.label} ${tr('Color')}`}
                          data-testid={`indicator-style-color-${target.id}`}
                          value={normalizeStyleColorToken(current.color)}
                          onChange={(e) => updatePlotStyle(target.id, { color: e.currentTarget.value })}
                          className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                        >
                          {INDICATOR_STYLE_PALETTE.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label={`${target.label} ${tr('Line Width')}`}
                          data-testid={`indicator-style-width-${target.id}`}
                          value={String(clampLineWidth(current.lineWidth))}
                          onChange={(e) => updatePlotStyle(target.id, { lineWidth: Number(e.currentTarget.value) })}
                          className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-1.5 text-[11px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                        >
                          {LINE_WIDTH_OPTIONS.map((w) => (
                            <option key={w} value={String(w)}>
                              {w} px
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label={`${target.label} ${tr('Line Style')}`}
                          data-testid={`indicator-style-linestyle-${target.id}`}
                          value={current.lineStyle ?? 'solid'}
                          onChange={(e) =>
                            updatePlotStyle(target.id, {
                              lineStyle: e.currentTarget.value as 'solid' | 'dashed' | 'dotted',
                            })
                          }
                          className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-1.5 text-[11px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                        >
                          {LINE_STYLE_OPTIONS.map((ls) => (
                            <option key={ls} value={ls}>
                              {ls}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {activeTab === 'visibility' && (
              <div role="tabpanel" data-testid="indicator-props-panel-visibility" className="space-y-3">
                <div className="grid grid-cols-2 gap-3 rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] p-3">
                  <label className="flex items-center gap-2 text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      data-testid="indicator-props-visible"
                      checked={visible}
                      onChange={(e) => setVisible(e.currentTarget.checked)}
                      className="h-3.5 w-3.5 accent-[var(--color-info)]"
                    />
                    <span>Visible on Chart</span>
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-secondary)]">Sync Scope</span>
                    <select
                      data-testid="indicator-props-scope"
                      value={scopeMode}
                      onChange={(e) => setScopeMode(e.currentTarget.value as IndicatorScopeMode)}
                      className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                    >
                      <option value="symbol_all_tf">All Timeframes (Symbol)</option>
                      <option value="symbol_tf">Current Timeframe Only</option>
                    </select>
                  </label>
                </div>

                <section className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] p-3">
                  <label className="mb-2.5 flex cursor-pointer items-center gap-2 font-medium text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      data-testid="indicator-props-all-tf"
                      checked={allTimeframes}
                      onChange={(e) => setAllTimeframes(e.currentTarget.checked)}
                      className="h-3.5 w-3.5 accent-[var(--color-info)]"
                    />
                    <span>All Timeframes</span>
                  </label>

                  <div className="grid grid-cols-3 gap-2">
                    {TIMEFRAME_OPTIONS.map((tf) => {
                      const isChecked = allTimeframes || selectedTimeframes.includes(tf);
                      return (
                        <label
                          key={tf}
                          className={`flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-primary)] px-2.5 py-1.5 text-[11px] ${
                            allTimeframes
                              ? 'cursor-not-allowed bg-[var(--bg-secondary)] text-[var(--text-secondary)] opacity-60'
                              : 'cursor-pointer bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={allTimeframes}
                            data-testid={`indicator-props-tf-${tf}`}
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

                <section
                  data-testid="indicator-props-placement-summary"
                  className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] p-3"
                >
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-primary)]">
                    <Eye className="h-3.5 w-3.5 text-[var(--color-info)]" aria-hidden="true" />
                    <span>Chart Placement Summary</span>
                  </div>
                  <div className="grid grid-cols-[130px_minmax(0,1fr)] gap-y-1 text-[11px]">
                    <span className="text-[var(--text-secondary)]">Pane Target</span>
                    <span className="text-[var(--text-primary)]">
                      {manifest.overlay ? 'Main Chart Overlay (Pane 0)' : 'Separate Indicator Sub-Pane'}
                    </span>
                    <span className="text-[var(--text-secondary)]">Version</span>
                    <span style={{ fontFamily: 'var(--font-mono)' }} className="text-[var(--text-primary)]">
                      v{manifest.version}
                    </span>
                    <span className="text-[var(--text-secondary)]">Lookback Buffer</span>
                    <span style={{ fontFamily: 'var(--font-mono)' }} className="text-[var(--text-primary)]">
                      {manifest.max_bars_back} bars
                    </span>
                    <span className="text-[var(--text-secondary)]">Visibility</span>
                    <span className="text-[var(--text-primary)]">
                      {!visible
                        ? 'Hidden'
                        : allTimeframes
                          ? 'All Timeframes'
                          : selectedTimeframes.length > 0
                            ? TIMEFRAME_OPTIONS.filter((t) => selectedTimeframes.includes(t)).join(', ')
                            : 'No timeframes selected'}
                    </span>
                  </div>
                </section>
              </div>
            )}

            {activeTab === 'presets' && (
              <div role="tabpanel" data-testid="indicator-props-panel-presets" className="space-y-3">
                <section className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] p-3 space-y-2.5">
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                    Save Named Local Preset
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      aria-label="Preset name"
                      placeholder="e.g. London Session Tight"
                      data-testid="indicator-props-preset-name"
                      value={presetName}
                      onChange={(e) => setPresetName(e.currentTarget.value)}
                      className="h-7 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[12px] text-[var(--text-primary)] focus:border-[var(--color-info)] focus:outline-none"
                    />
                    <button
                      type="button"
                      data-testid="indicator-props-save-preset"
                      onClick={handleSavePreset}
                      className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-info)] bg-[var(--color-info-dim)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)]"
                    >
                      <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                      Save Preset
                    </button>
                  </div>

                  {savedPresets.length === 0 ? (
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      No saved local presets for this indicator yet.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {savedPresets.map((preset) => (
                        <div
                          key={preset.name}
                          data-testid={`indicator-preset-item-${preset.name}`}
                          className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-secondary)] px-2.5 py-1.5"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                              {preset.name}
                            </div>
                            <div className="text-[10px] text-[var(--text-secondary)]">
                              {Object.keys(preset.inputs).length} inputs ·{' '}
                              {preset.visibleTimeframes.length === 0 ? 'All TFs' : preset.visibleTimeframes.join(', ')}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleLoadPreset(preset)}
                              className="h-6 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)]"
                            >
                              Load
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete preset ${preset.name}`}
                              onClick={() => handleDeletePreset(preset.name)}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] text-[var(--color-loss)] hover:bg-[var(--bg-quaternary)]"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="rounded-[var(--radius-sm)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] p-3 space-y-2">
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                    Import & Export Parameter Files (.set / JSON)
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".set,.json,.txt"
                    data-testid="indicator-props-import-input"
                    onChange={handleImportPresetFile}
                    className="hidden"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="indicator-props-import-btn"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)]"
                    >
                      <Upload className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                      Import .set / JSON
                    </button>
                    <button
                      type="button"
                      data-testid="indicator-props-export-set"
                      onClick={handleExportSet}
                      className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)]"
                    >
                      <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                      Export .set
                    </button>
                    <button
                      type="button"
                      data-testid="indicator-props-export-json"
                      onClick={handleExportJson}
                      className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-quaternary)]"
                    >
                      <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                      Export JSON
                    </button>
                  </div>
                  {presetStatus && (
                    <div
                      data-testid="indicator-props-preset-status"
                      className="text-[11px] text-[var(--color-info)]"
                    >
                      {presetStatus}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>

          <footer className="flex items-center justify-between gap-2 border-t border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-4 py-2.5">
            <button
              type="button"
              data-testid="indicator-props-reset"
              onClick={handleReset}
              className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-tertiary)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset Defaults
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
