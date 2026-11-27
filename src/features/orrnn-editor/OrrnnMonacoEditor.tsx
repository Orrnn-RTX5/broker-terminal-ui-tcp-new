/* Copyright (c) 2026 Orrnn */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type * as MonacoNs from 'monaco-editor/editor/editor.api';
import { syntaxTokenClassName, type OrrnnSyntaxToken } from './orrnnSyntaxHighlight';
import type { OrrnnDiagnostic } from './orrnnCompilerService';

export interface OrrnnMonacoJumpTarget {
  line: number;
  column: number;
  nonce: number;
}

export interface OrrnnMonacoEditorProps {
  scriptId: string;
  value: string;
  diagnostics: OrrnnDiagnostic[];
  errorLineSet: Set<number>;
  ariaLabel: string;
  syntaxLines: OrrnnSyntaxToken[][];
  cursorLine: number;
  gutterRef?: React.RefObject<HTMLDivElement | null>;
  highlightRef?: React.RefObject<HTMLDivElement | null>;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  onChange: (nextValue: string, cursorOffset: number) => void;
  onCursorChange: (line: number, column: number, offset: number, source: string) => void;
  onFallbackClick?: (source: string, cursorOffset: number) => void;
  onFallbackKeyUp?: (source: string, cursorOffset: number, key: string) => void;
  onFallbackKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onSaveShortcut?: () => void;
  jumpTarget?: OrrnnMonacoJumpTarget | null;
  children?: React.ReactNode;
}

const FONT_SIZE_KEY = 'rtx5.orrnn.editor.fontSize';
const LIGATURES_KEY = 'rtx5.orrnn.editor.ligatures';
const MINIMAP_KEY = 'rtx5.orrnn.editor.minimap';

const MIN_FONT_SIZE = 11;
const MAX_FONT_SIZE = 20;
const DEFAULT_FONT_SIZE = 13;

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Ignore storage restriction errors
  }
  return fallback;
}

function readNumPref(key: string, fallback: number, min: number, max: number): number {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    if (raw === null || raw.trim() === '') return fallback;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.max(min, Math.min(max, Math.round(parsed)));
    }
  } catch {
    // Ignore storage restriction errors
  }
  return fallback;
}

function writePref(key: string, val: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, val);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

export function isRealBrowserMonacoSupported(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if ((import.meta as { env?: { VITEST?: boolean } }).env?.VITEST) return false;
  if (/jsdom/i.test(window.navigator?.userAgent ?? '')) return false;
  if (typeof ResizeObserver === 'undefined') return false;
  return true;
}

function sanitizeUriSegment(raw: string): string {
  return (raw || 'untitled').replace(/[^a-zA-Z0-9_-]/g, '_');
}

export const OrrnnMonacoEditor: React.FC<OrrnnMonacoEditorProps> = ({
  scriptId,
  value,
  diagnostics,
  errorLineSet,
  ariaLabel,
  syntaxLines,
  cursorLine,
  gutterRef,
  highlightRef,
  textareaRef,
  onChange,
  onCursorChange,
  onFallbackClick,
  onFallbackKeyUp,
  onFallbackKeyDown,
  onSaveShortcut,
  jumpTarget,
  children,
}) => {
  const [monacoAvailable, setMonacoAvailable] = useState<boolean>(isRealBrowserMonacoSupported);
  const [monacoLoaded, setMonacoLoaded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [fontSize, setFontSize] = useState<number>(() =>
    readNumPref(FONT_SIZE_KEY, DEFAULT_FONT_SIZE, MIN_FONT_SIZE, MAX_FONT_SIZE),
  );
  const [ligatures, setLigatures] = useState<boolean>(() => readBoolPref(LIGATURES_KEY, false));
  const [minimapEnabled, setMinimapEnabled] = useState<boolean>(() => readBoolPref(MINIMAP_KEY, false));

  const lineHeight = useMemo(() => Math.round((fontSize * 20) / DEFAULT_FONT_SIZE), [fontSize]);

  const hostRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const monacoRef = useRef<typeof MonacoNs | null>(null);
  const langHelperRef = useRef<typeof import('./orrnnMonacoLanguage') | null>(null);
  const editorRef = useRef<MonacoNs.editor.IStandaloneCodeEditor | null>(null);
  const modelsRef = useRef<Map<string, MonacoNs.editor.ITextModel>>(new Map());
  const applyingExternalRef = useRef(false);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onCursorChangeRef = useRef(onCursorChange);
  onCursorChangeRef.current = onCursorChange;
  const onSaveShortcutRef = useRef(onSaveShortcut);
  onSaveShortcutRef.current = onSaveShortcut;

  useEffect(() => {
    writePref(FONT_SIZE_KEY, String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    writePref(LIGATURES_KEY, String(ligatures));
  }, [ligatures]);

  useEffect(() => {
    writePref(MINIMAP_KEY, String(minimapEnabled));
  }, [minimapEnabled]);

  useEffect(() => {
    if (!settingsOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(ev.target as Node)) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [settingsOpen]);

  useEffect(() => {
    if (!monacoAvailable) return;
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    const disposables: MonacoNs.IDisposable[] = [];

    (async () => {
      try {
        const [
          monacoMod,
          langMod,
        ] = await Promise.all([
          import('monaco-editor/editor/editor.api'),
          import('./orrnnMonacoLanguage'),
          import('monaco-editor/editor/browser/coreCommands'),
          import('monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching'),
          import('monaco-editor/editor/contrib/caretOperations/browser/caretOperations'),
          import('monaco-editor/editor/contrib/clipboard/browser/clipboard'),
          import('monaco-editor/editor/contrib/comment/browser/comment'),
          import('monaco-editor/editor/contrib/contextmenu/browser/contextmenu'),
          import('monaco-editor/editor/contrib/cursorUndo/browser/cursorUndo'),
          import('monaco-editor/editor/contrib/find/browser/findController'),
          import('monaco-editor/editor/contrib/folding/browser/folding'),
          import('monaco-editor/editor/contrib/fontZoom/browser/fontZoom'),
          import('monaco-editor/editor/contrib/gotoError/browser/gotoError'),
          import('monaco-editor/editor/contrib/hover/browser/hoverContribution'),
          import('monaco-editor/editor/contrib/indentation/browser/indentation'),
          import('monaco-editor/editor/contrib/lineSelection/browser/lineSelection'),
          import('monaco-editor/editor/contrib/linesOperations/browser/linesOperations'),
          import('monaco-editor/editor/contrib/multicursor/browser/multicursor'),
          import('monaco-editor/editor/contrib/parameterHints/browser/parameterHints'),
          import('monaco-editor/editor/contrib/smartSelect/browser/smartSelect'),
          import('monaco-editor/editor/contrib/snippet/browser/snippetController2'),
          import('monaco-editor/editor/contrib/suggest/browser/suggestController'),
          import('monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter'),
          import('monaco-editor/editor/contrib/wordOperations/browser/wordOperations'),
          import('monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoLineQuickAccess'),
        ]);
        if (cancelled || !hostRef.current) return;

        const monaco = monacoMod as unknown as typeof MonacoNs;
        monacoRef.current = monaco;
        langHelperRef.current = langMod;

        langMod.configureMonacoWorkers();
        langMod.registerOrrnnMonacoLanguage(monaco);
        const activeTheme = langMod.syncOrrnnMonacoThemes(monaco);
        const fontFamily = langMod.readOrrnnEditorCssFont();

        const uri = monaco.Uri.parse(`orrnn://scripts/${sanitizeUriSegment(scriptId)}.orrnn`);
        let model = monaco.editor.getModel(uri);
        if (!model) {
          model = monaco.editor.createModel(value, langMod.ORRNN_LANGUAGE_ID, uri);
        } else if (model.getValue() !== value) {
          applyingExternalRef.current = true;
          model.setValue(value);
          applyingExternalRef.current = false;
        }
        modelsRef.current.set(scriptId, model);

        const editor = monaco.editor.create(hostRef.current, {
          model,
          theme: activeTheme,
          ariaLabel,
          fontFamily,
          fontSize,
          fontWeight: '400',
          lineHeight,
          fontLigatures: ligatures,
          tabSize: 4,
          insertSpaces: true,
          detectIndentation: false,
          automaticLayout: true,
          minimap: { enabled: minimapEnabled },
          lineNumbers: 'on',
          lineNumbersMinChars: 3,
          glyphMargin: false,
          folding: true,
          showFoldingControls: 'mouseover',
          renderLineHighlight: 'all',
          bracketPairColorization: { enabled: true },
          matchBrackets: 'always',
          guides: {
            indentation: true,
            bracketPairs: true,
            highlightActiveIndentation: true,
          },
          smoothScrolling: true,
          cursorSmoothCaretAnimation: 'on',
          cursorBlinking: 'smooth',
          renderWhitespace: 'selection',
          scrollBeyondLastLine: false,
          padding: { top: 8, bottom: 8 },
          scrollbar: {
            verticalScrollbarSize: 8,
            horizontalScrollbarSize: 8,
            useShadows: false,
          },
          suggestOnTriggerCharacters: true,
          quickSuggestions: { other: true, comments: false, strings: false },
          parameterHints: { enabled: true },
          hover: { enabled: true, delay: 250 },
          fixedOverflowWidgets: true,
        });
        editorRef.current = editor;

        disposables.push(
          editor.onDidChangeModelContent(() => {
            if (applyingExternalRef.current) return;
            const currentModel = editor.getModel();
            if (!currentModel) return;
            const pos = editor.getPosition() ?? { lineNumber: 1, column: 1 };
            const offset = currentModel.getOffsetAt(pos);
            onChangeRef.current(currentModel.getValue(), offset);
          }),
        );

        disposables.push(
          editor.onDidChangeCursorPosition((ev) => {
            const currentModel = editor.getModel();
            if (!currentModel) return;
            const offset = currentModel.getOffsetAt(ev.position);
            onCursorChangeRef.current(
              ev.position.lineNumber,
              ev.position.column,
              offset,
              currentModel.getValue(),
            );
          }),
        );

        disposables.push(
          editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
            onSaveShortcutRef.current?.();
          }),
        );

        const markers = langMod.mapDiagnosticsToMonacoMarkers(monaco, model, diagnostics);
        monaco.editor.setModelMarkers(model, langMod.ORRNN_LANGUAGE_ID, markers);

        resizeObserver = new ResizeObserver(() => {
          editor.layout();
        });
        resizeObserver.observe(hostRef.current);

        // Adapt automatically when terminal dark/light skin classes change
        themeObserver = new MutationObserver(() => {
          if (!monacoRef.current || !langHelperRef.current) return;
          const nextTheme = langHelperRef.current.syncOrrnnMonacoThemes(monacoRef.current);
          monacoRef.current.editor.setTheme(nextTheme);
          editor.updateOptions({ fontFamily: langHelperRef.current.readOrrnnEditorCssFont() });
        });
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'data-theme', 'style'],
        });
        if (document.body) {
          themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class', 'data-theme'],
          });
        }

        // Wait briefly for JetBrains Mono to finish font swap, then remeasure glyph widths cleanly
        if (document.fonts?.ready) {
          void document.fonts.ready.then(() => {
            if (!cancelled) {
              monaco.editor.remeasureFonts();
              editor.layout();
            }
          });
        }

        setMonacoLoaded(true);
      } catch {
        if (!cancelled) {
          setMonacoAvailable(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      while (disposables.length > 0) {
        disposables.pop()?.dispose();
      }
      if (editorRef.current) {
        editorRef.current.dispose();
        editorRef.current = null;
      }
      for (const model of modelsRef.current.values()) {
        if (!model.isDisposed()) {
          model.dispose();
        }
      }
      modelsRef.current.clear();
      setMonacoLoaded(false);
    };
    // Initial mount only; reactive props sync via dedicated effects below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monacoAvailable]);

  // Switch/sync ITexModel when active scriptId or external value changes
  useEffect(() => {
    const monaco = monacoRef.current;
    const langMod = langHelperRef.current;
    const editor = editorRef.current;
    if (!monaco || !langMod || !editor || !monacoLoaded) return;

    const uri = monaco.Uri.parse(`orrnn://scripts/${sanitizeUriSegment(scriptId)}.orrnn`);
    let model = monaco.editor.getModel(uri);
    if (!model) {
      model = monaco.editor.createModel(value, langMod.ORRNN_LANGUAGE_ID, uri);
      modelsRef.current.set(scriptId, model);
    }

    if (editor.getModel() !== model) {
      editor.setModel(model);
    }

    if (model.getValue() !== value) {
      applyingExternalRef.current = true;
      model.setValue(value);
      applyingExternalRef.current = false;
    }
  }, [scriptId, value, monacoLoaded]);

  // Sync compiler errors and warning squiggles directly onto Monaco markers
  useEffect(() => {
    const monaco = monacoRef.current;
    const langMod = langHelperRef.current;
    const editor = editorRef.current;
    if (!monaco || !langMod || !editor || !monacoLoaded) return;
    const model = editor.getModel();
    if (!model) return;
    const markers = langMod.mapDiagnosticsToMonacoMarkers(monaco, model, diagnostics);
    monaco.editor.setModelMarkers(model, langMod.ORRNN_LANGUAGE_ID, markers);
  }, [diagnostics, scriptId, value, monacoLoaded]);

  // Apply live typography & display preferences without rebuilding the editor
  useEffect(() => {
    const monaco = monacoRef.current;
    const editor = editorRef.current;
    if (!monaco || !editor || !monacoLoaded) return;
    editor.updateOptions({
      fontSize,
      lineHeight,
      fontLigatures: ligatures,
      minimap: { enabled: minimapEnabled },
    });
    monaco.editor.remeasureFonts();
    editor.layout();
  }, [fontSize, lineHeight, ligatures, minimapEnabled, monacoLoaded]);

  // Programmatic jump to diagnostic line/column
  useEffect(() => {
    const editor = editorRef.current;
    if (!jumpTarget || !editor || !monacoLoaded) return;
    const lineNumber = Math.max(1, jumpTarget.line);
    const column = Math.max(1, jumpTarget.column);
    editor.revealLineInCenter(lineNumber);
    editor.setPosition({ lineNumber, column });
    editor.focus();
  }, [jumpTarget, monacoLoaded]);

  const fallbackInlineVars = useMemo(
    () =>
      ({
        '--orrnn-editor-font-size': `${fontSize}px`,
        '--orrnn-editor-line-height': `${lineHeight}px`,
        '--orrnn-editor-ligatures': ligatures ? 'normal' : 'none',
      }) as React.CSSProperties,
    [fontSize, lineHeight, ligatures],
  );

  const cornerControls = (
    <div ref={settingsRef} className="pointer-events-auto absolute right-3 top-1.5 z-30 flex items-center gap-1">
      <button
        type="button"
        data-testid="orrnn-editor-display-settings-btn"
        aria-label="Editor typography and display settings"
        aria-expanded={settingsOpen}
        onClick={() => setSettingsOpen((prev) => !prev)}
        className="orrnn-code-corner-panel flex items-center gap-1 rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] opacity-75 transition-opacity hover:opacity-100"
      >
        <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
        <span>{fontSize}px</span>
      </button>
      {settingsOpen && (
        <div
          role="dialog"
          aria-label="Code editor display options"
          data-testid="orrnn-editor-display-popover"
          className="orrnn-code-corner-panel absolute right-0 top-7 w-52 rounded-[var(--radius-md)] border p-2.5 text-[11px] shadow-xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[var(--text-secondary)]">Font size</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Decrease editor font size"
                data-testid="orrnn-font-dec-btn"
                onClick={() => setFontSize((s) => Math.max(MIN_FONT_SIZE, s - 1))}
                className="rounded border border-[var(--orrnn-editor-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-quaternary)]"
              >
                -
              </button>
              <span className="min-w-[34px] text-center font-medium">{fontSize}px</span>
              <button
                type="button"
                aria-label="Increase editor font size"
                data-testid="orrnn-font-inc-btn"
                onClick={() => setFontSize((s) => Math.min(MAX_FONT_SIZE, s + 1))}
                className="rounded border border-[var(--orrnn-editor-border)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-quaternary)]"
              >
                +
              </button>
            </div>
          </div>
          <label className="mb-1.5 flex cursor-pointer items-center justify-between gap-2 py-0.5">
            <span className="text-[var(--text-secondary)]">Font ligatures</span>
            <input
              type="checkbox"
              data-testid="orrnn-ligatures-toggle"
              checked={ligatures}
              onChange={(e) => setLigatures(e.target.checked)}
            />
          </label>
          <label className="mb-2 flex cursor-pointer items-center justify-between gap-2 py-0.5">
            <span className="text-[var(--text-secondary)]">Minimap</span>
            <input
              type="checkbox"
              data-testid="orrnn-minimap-toggle"
              checked={minimapEnabled}
              onChange={(e) => setMinimapEnabled(e.target.checked)}
            />
          </label>
          <div className="flex items-center justify-between border-t border-[var(--orrnn-editor-border)] pt-1.5 text-[10px] text-[var(--text-tertiary)]">
            <span>JetBrains Mono</span>
            <span>Spaces: 4</span>
          </div>
        </div>
      )}
    </div>
  );

  if (monacoAvailable) {
    return (
      <div
        className="orrnn-code-surface relative flex min-h-0 flex-1 overflow-hidden border-t border-[var(--orrnn-editor-border)]"
        data-testid="orrnn-monaco-surface"
        style={fallbackInlineVars}
      >
        <div
          ref={hostRef}
          data-testid="orrnn-monaco-host"
          className="h-full w-full min-h-0 flex-1"
        />
        {cornerControls}
      </div>
    );
  }

  return (
    <div
      className="orrnn-code-surface relative flex min-h-0 flex-1 overflow-hidden"
      style={fallbackInlineVars}
    >
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="orrnn-code-gutter w-10 shrink-0 overflow-hidden border-r border-[var(--border-primary)] py-2 pr-2 text-right text-[var(--text-tertiary)] select-none"
      >
        {syntaxLines.map((_, idx) => {
          const lineNumber = idx + 1;
          const hasError = errorLineSet.has(lineNumber);
          const isActive = cursorLine === lineNumber;
          return (
            <div
              key={idx}
              className={
                hasError
                  ? 'text-[var(--color-loss)] font-semibold'
                  : isActive
                    ? 'text-[var(--orrnn-editor-active-line-num)] font-medium'
                    : ''
              }
            >
              {lineNumber}
            </div>
          );
        })}
      </div>
      <div className="relative flex-1 min-w-0 overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 overflow-hidden"
        >
          <div
            ref={highlightRef}
            className="orrnn-code-layer min-h-full min-w-full w-max px-3 py-2 will-change-transform"
          >
            {syntaxLines.map((lineTokens, lineIdx) => {
              const lineNumber = lineIdx + 1;
              const hasError = errorLineSet.has(lineNumber);
              const isActive = cursorLine === lineNumber;
              return (
                <div
                  key={lineIdx}
                  className={`orrnn-code-line ${
                    hasError
                      ? 'orrnn-code-line--error'
                      : isActive
                        ? 'orrnn-code-line--active'
                        : ''
                  }`}
                >
                  {lineTokens.length === 0
                    ? '\n'
                    : lineTokens.map((tk, tkIdx) => (
                        <span key={tkIdx} className={syntaxTokenClassName(tk.kind)}>
                          {tk.text}
                        </span>
                      ))}
                </div>
              );
            })}
          </div>
        </div>
        <textarea
          ref={textareaRef}
          aria-label={ariaLabel}
          spellCheck={false}
          value={value}
          onChange={(e) => {
            onChange(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onClick={(e) => onFallbackClick?.(e.currentTarget.value, e.currentTarget.selectionStart)}
          onKeyUp={(e) =>
            onFallbackKeyUp?.(e.currentTarget.value, e.currentTarget.selectionStart, e.key)
          }
          onKeyDown={onFallbackKeyDown}
          onScroll={(e) => {
            if (gutterRef.current) {
              gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }
            if (highlightRef.current) {
              highlightRef.current.style.transform = `translate3d(${-e.currentTarget.scrollLeft}px, ${-e.currentTarget.scrollTop}px, 0)`;
            }
          }}
          className="orrnn-code-layer orrnn-code-textarea relative z-10 h-full w-full resize-none overflow-auto border-0 px-3 py-2 focus:outline-none select-text"
        />
        {children}
      </div>
      {cornerControls}
    </div>
  );
};
