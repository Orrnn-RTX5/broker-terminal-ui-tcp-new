// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const activeChartSource = vi.hoisted(() => ({
  id: 'chart-xauusd-m5' as string | undefined,
}));

vi.mock('../services/activeChartSource', () => ({
  activateActiveChartSource: (id: string) => {
    activeChartSource.id = id;
    return { id, canvas: null, container: null };
  },
  getActiveChartSourceId: () => activeChartSource.id ?? null,
  subscribeActiveChartSource: () => () => {},
  getActiveChartSource: () => activeChartSource.id ? {
    id: activeChartSource.id,
    canvas: null,
    container: null,
    symbol: 'XAUUSD',
    timeframe: 'M5',
  } : null,
}));

import { useToolbarState } from '../hooks/useToolbarState';
import { commandBus } from '../services/commandBus';
import { drawingManager } from '../services/drawingManager';
import { keyboardShortcutManager } from '../services/keyboardShortcutManager';
import { useDrawingToolPreferencesStore } from '../store/useDrawingToolPreferencesStore';
import { useFavoriteDrawingToolsStore } from '../store/useFavoriteDrawingToolsStore';
import { AnnotationEditor } from './AnnotationEditor';
import { FavoriteDrawingToolsToolbar } from './FavoriteDrawingToolsToolbar';
import { acquireKeepDrawingController } from './keepDrawingController';
import type { Drawing } from './model/drawing';
import { WebDrawingToolsRail } from './WebDrawingToolsRail';

const flushMicrotasks = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('Keep drawing (Stay in Drawing Mode)', () => {
  let disposeKeyboard: (() => void) | undefined;

  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    commandBus.clearHistory();
    keyboardShortcutManager.clear();
    disposeKeyboard = keyboardShortcutManager.initialize();
    activeChartSource.id = 'chart-xauusd-m5';
    useDrawingToolPreferencesStore.setState({
      keepDrawing: false,
      magnetMode: 'off',
      snapToIndicators: false,
    });
    useFavoriteDrawingToolsStore.setState({
      favorites: ['trendline:trendline', 'shapes:rectangle', 'text:text'],
      hasCustomized: true,
      toolbarVisible: true,
      position: null,
    });
  });

  afterEach(() => {
    cleanup();
    disposeKeyboard?.();
    keyboardShortcutManager.clear();
    vi.restoreAllMocks();
  });

  it('keeps editable Text annotation open while Keep drawing is ON, saves it without deleting, and re-arms after commit', async () => {
    const deleteSpy = vi.spyOn(drawingManager, 'deleteDrawing').mockReturnValue(true);
    const updateSpy = vi.spyOn(drawingManager, 'updateDrawingProperties').mockReturnValue(true);
    const drawing: Drawing = {
      id: 'ann-text-1',
      type: 'text',
      subtype: 'text',
      points: [{ time: 1000, price: 2500 }],
      text: 'Text',
      color: '#2962ff',
    };
    vi.spyOn(drawingManager, 'getDrawings').mockReturnValue([drawing]);

    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    render(
      <>
        <WebDrawingToolsRail selectedSymbol="XAUUSD" />
        <AnnotationEditor />
      </>,
    );

    const annotationsBtn = screen.getByRole('button', { name: 'Annotation Tools' });
    fireEvent.click(annotationsBtn);
    const menu = screen.getByRole('menu', { name: 'Annotation tools' });
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Text' }));
    expect(annotationsBtn).toHaveAttribute('data-active', 'true');
    const historyAfterArm = commandBus.getHistory().length;

    // Simulate clickHandler: addPoint emits drawing:saved, then editAnnotation opens AnnotationEditor(isNew=true).
    act(() => {
      window.dispatchEvent(new CustomEvent('drawing:saved', {
        detail: { ...drawing, contextId: 'chart-xauusd-m5' },
      }));
      window.dispatchEvent(new CustomEvent('drawing:edit-annotation', {
        detail: { drawing, contextId: 'chart-xauusd-m5', x: 120, y: 120, isNew: true },
      }));
    });
    await flushMicrotasks();

    // Editor must remain open, drawing must NOT be deleted, and SELECT_TOOL must NOT have replayed yet.
    expect(screen.getByRole('dialog', { name: 'Edit annotation' })).toBeInTheDocument();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(commandBus.getHistory()).toHaveLength(historyAfterArm);

    // User types text and commits with OK -> drawing updates and Text tool re-arms for the next placement.
    fireEvent.change(screen.getByLabelText('Annotation text'), { target: { value: 'Support zone' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await flushMicrotasks();

    expect(updateSpy).toHaveBeenCalledWith(
      'ann-text-1',
      expect.objectContaining({ text: 'Support zone' }),
      'chart-xauusd-m5',
    );
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(commandBus.getHistory()).toHaveLength(historyAfterArm + 1);
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: { tool: 'text', subtype: 'text', targetContextId: 'chart-xauusd-m5' },
    });
    expect(annotationsBtn).toHaveAttribute('data-active', 'true');
  });

  it('keeps dialog-based Callout annotation open until OK, then re-arms Callout', async () => {
    const deleteSpy = vi.spyOn(drawingManager, 'deleteDrawing').mockReturnValue(true);
    const updateSpy = vi.spyOn(drawingManager, 'updateDrawingProperties').mockReturnValue(true);
    const drawing: Drawing = {
      id: 'ann-callout-1',
      type: 'text',
      subtype: 'callout',
      points: [{ time: 1000, price: 2500 }, { time: 1060, price: 2510 }],
      text: 'Callout',
      color: '#2962ff',
    };
    vi.spyOn(drawingManager, 'getDrawings').mockReturnValue([drawing]);

    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    render(
      <>
        <WebDrawingToolsRail selectedSymbol="XAUUSD" />
        <AnnotationEditor />
      </>,
    );

    act(() => {
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { tool: 'text', subtype: 'callout', targetContextId: 'chart-xauusd-m5' },
      });
      window.dispatchEvent(new CustomEvent('drawing:saved', {
        detail: { ...drawing, contextId: 'chart-xauusd-m5' },
      }));
      window.dispatchEvent(new CustomEvent('drawing:edit-annotation', {
        detail: { drawing, contextId: 'chart-xauusd-m5', x: 140, y: 140, isNew: true },
      }));
    });
    await flushMicrotasks();

    expect(screen.getByRole('dialog', { name: 'Edit annotation' })).toBeInTheDocument();
    expect(deleteSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Annotation text'), { target: { value: 'Breakout' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await flushMicrotasks();

    expect(updateSpy).toHaveBeenCalledWith(
      'ann-callout-1',
      expect.objectContaining({ text: 'Breakout' }),
      'chart-xauusd-m5',
    );
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: { tool: 'text', subtype: 'callout', targetContextId: 'chart-xauusd-m5' },
    });
  });

  it('immediately re-arms non-editable annotations like Price label on drawing:saved', async () => {
    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    render(<WebDrawingToolsRail selectedSymbol="XAUUSD" />);

    act(() => {
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { tool: 'text', subtype: 'price_label', targetContextId: 'chart-xauusd-m5' },
      });
    });
    const historyAfterArm = commandBus.getHistory().length;

    act(() => {
      window.dispatchEvent(new CustomEvent('drawing:saved', {
        detail: { id: 'price-label-1', type: 'text', subtype: 'price_label', contextId: 'chart-xauusd-m5' },
      }));
    });
    await flushMicrotasks();

    expect(commandBus.getHistory()).toHaveLength(historyAfterArm + 1);
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: { tool: 'text', subtype: 'price_label', targetContextId: 'chart-xauusd-m5' },
    });
  });

  it('clears tool highlights and does not re-arm when cancelling a new annotation editor while Keep drawing is ON', async () => {
    const deleteSpy = vi.spyOn(drawingManager, 'deleteDrawing').mockReturnValue(true);
    const drawing: Drawing = {
      id: 'ann-note-1',
      type: 'text',
      subtype: 'note',
      points: [{ time: 1000, price: 2500 }, { time: 1060, price: 2510 }],
      text: 'Note',
      color: '#2962ff',
    };
    vi.spyOn(drawingManager, 'getDrawings').mockReturnValue([drawing]);

    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    const toolbarHook = renderHook(() => useToolbarState());
    render(
      <>
        <WebDrawingToolsRail selectedSymbol="XAUUSD" />
        <FavoriteDrawingToolsToolbar />
        <AnnotationEditor />
      </>,
    );

    act(() => {
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { tool: 'text', subtype: 'text', targetContextId: 'chart-xauusd-m5' },
      });
      window.dispatchEvent(new CustomEvent('drawing:saved', {
        detail: { ...drawing, subtype: 'text', contextId: 'chart-xauusd-m5' },
      }));
      window.dispatchEvent(new CustomEvent('drawing:edit-annotation', {
        detail: { drawing: { ...drawing, subtype: 'text' }, contextId: 'chart-xauusd-m5', x: 100, y: 100, isNew: true },
      }));
    });
    await flushMicrotasks();
    const historyBeforeCancel = commandBus.getHistory().length;

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await flushMicrotasks();

    expect(deleteSpy).toHaveBeenCalledWith('ann-note-1', 'chart-xauusd-m5');
    expect(commandBus.getHistory()).toHaveLength(historyBeforeCancel);
    expect(screen.getByRole('button', { name: 'Annotation Tools' })).toHaveAttribute('data-active', 'false');
    expect(screen.getByTestId('favorite-drawing-tool-text:text')).toHaveAttribute('data-active', 'false');
    expect(toolbarHook.result.current.state.activeTool).toBeNull();
  });

  it('clears highlights and skips re-arm if Keep drawing is toggled OFF before committing an annotation', async () => {
    vi.spyOn(drawingManager, 'updateDrawingProperties').mockReturnValue(true);
    const drawing: Drawing = {
      id: 'ann-text-2',
      type: 'text',
      subtype: 'text',
      points: [{ time: 1000, price: 2500 }],
      text: 'Text',
      color: '#2962ff',
    };
    vi.spyOn(drawingManager, 'getDrawings').mockReturnValue([drawing]);

    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    const toolbarHook = renderHook(() => useToolbarState());
    render(
      <>
        <WebDrawingToolsRail selectedSymbol="XAUUSD" />
        <FavoriteDrawingToolsToolbar />
        <AnnotationEditor />
      </>,
    );

    act(() => {
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { tool: 'text', subtype: 'text', targetContextId: 'chart-xauusd-m5' },
      });
      window.dispatchEvent(new CustomEvent('drawing:saved', {
        detail: { ...drawing, contextId: 'chart-xauusd-m5' },
      }));
      window.dispatchEvent(new CustomEvent('drawing:edit-annotation', {
        detail: { drawing, contextId: 'chart-xauusd-m5', x: 100, y: 100, isNew: true },
      }));
    });
    await flushMicrotasks();
    const historyBeforeSave = commandBus.getHistory().length;

    // User turns Keep drawing OFF before saving the annotation.
    act(() => {
      useDrawingToolPreferencesStore.getState().setKeepDrawing(false);
    });
    fireEvent.change(screen.getByLabelText('Annotation text'), { target: { value: 'Final note' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await flushMicrotasks();

    expect(commandBus.getHistory()).toHaveLength(historyBeforeSave);
    expect(screen.getByRole('button', { name: 'Annotation Tools' })).toHaveAttribute('data-active', 'false');
    expect(screen.getByTestId('favorite-drawing-tool-text:text')).toHaveAttribute('data-active', 'false');
    expect(toolbarHook.result.current.state.activeTool).toBeNull();
  });

  it('does not arm Text when saving edits to an existing annotation (isNew: false)', async () => {
    vi.spyOn(drawingManager, 'updateDrawingProperties').mockReturnValue(true);
    const drawing: Drawing = {
      id: 'ann-existing-1',
      type: 'text',
      subtype: 'text',
      points: [{ time: 1000, price: 2500 }],
      text: 'Old text',
      color: '#2962ff',
    };
    vi.spyOn(drawingManager, 'getDrawings').mockReturnValue([drawing]);

    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    render(
      <>
        <WebDrawingToolsRail selectedSymbol="XAUUSD" />
        <AnnotationEditor />
      </>,
    );

    act(() => {
      window.dispatchEvent(new CustomEvent('drawing:edit-annotation', {
        detail: { drawing, contextId: 'chart-xauusd-m5', x: 100, y: 100, isNew: false },
      }));
    });
    fireEvent.change(screen.getByLabelText('Annotation text'), { target: { value: 'Updated text' } });
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await flushMicrotasks();

    expect(commandBus.getHistory()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Annotation Tools' })).toHaveAttribute('data-active', 'false');
  });

  it('still re-arms tools from FavoriteDrawingToolsToolbar when the left drawing rail is hidden', async () => {
    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    // Render ONLY FavoriteDrawingToolsToolbar (WebDrawingToolsRail unmounted / sidebar hidden).
    render(<FavoriteDrawingToolsToolbar />);

    const rectBtn = screen.getByTestId('favorite-drawing-tool-shapes:rectangle');
    fireEvent.click(rectBtn);
    expect(rectBtn).toHaveAttribute('data-active', 'true');
    const historyAfterArm = commandBus.getHistory().length;

    act(() => {
      window.dispatchEvent(new CustomEvent('drawing:saved', {
        detail: { id: 'rect-1', type: 'shapes', subtype: 'rectangle', contextId: 'chart-xauusd-m5' },
      }));
    });
    await flushMicrotasks();

    expect(commandBus.getHistory()).toHaveLength(historyAfterArm + 1);
    expect(commandBus.getHistory().at(-1)).toEqual({
      type: 'SELECT_TOOL',
      payload: { tool: 'shapes', subtype: 'rectangle', targetContextId: 'chart-xauusd-m5' },
    });
    expect(rectBtn).toHaveAttribute('data-active', 'true');
  });

  it('dispatches SELECT_TOOL only once when rail, favorites bar, and app controller are all active', async () => {
    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    const releaseAppController = acquireKeepDrawingController();
    try {
      render(
        <>
          <WebDrawingToolsRail selectedSymbol="XAUUSD" />
          <FavoriteDrawingToolsToolbar />
        </>,
      );

      fireEvent.click(screen.getByTestId('favorite-drawing-tool-trendline:trendline'));
      const historyAfterArm = commandBus.getHistory().length;

      act(() => {
        window.dispatchEvent(new CustomEvent('drawing:saved', {
          detail: { id: 'tl-1', type: 'trendline', subtype: 'trendline', contextId: 'chart-xauusd-m5' },
        }));
      });
      await flushMicrotasks();

      expect(commandBus.getHistory()).toHaveLength(historyAfterArm + 1);
      expect(commandBus.getHistory().at(-1)).toEqual({
        type: 'SELECT_TOOL',
        payload: { tool: 'trendline', subtype: 'trendline', targetContextId: 'chart-xauusd-m5' },
      });
    } finally {
      releaseAppController();
    }
  });

  it('cancels a pending microtask re-arm if cursor or another tool is selected immediately after save', async () => {
    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    const release = acquireKeepDrawingController();
    try {
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { tool: 'trendline', subtype: 'trendline', targetContextId: 'chart-xauusd-m5' },
      });
      window.dispatchEvent(new CustomEvent('drawing:saved', {
        detail: { id: 'tl-1', type: 'trendline', subtype: 'trendline', contextId: 'chart-xauusd-m5' },
      }));
      // Immediately exit to cursor before the microtask drains.
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { tool: 'cursor', targetContextId: 'chart-xauusd-m5' },
      });
      const historyCount = commandBus.getHistory().length;
      await flushMicrotasks();

      expect(commandBus.getHistory()).toHaveLength(historyCount);
      expect(commandBus.getHistory().at(-1)).toEqual({
        type: 'SELECT_TOOL',
        payload: { tool: 'cursor', targetContextId: 'chart-xauusd-m5' },
      });
    } finally {
      release();
    }
  });

  it('does not re-arm in frameless Electron desktop shell even when keepDrawing is true', async () => {
    const previousElectron = window.electron;
    Object.defineProperty(window, 'electron', { configurable: true, value: { window: {} } });
    useDrawingToolPreferencesStore.setState({ keepDrawing: true });
    const release = acquireKeepDrawingController();
    try {
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { tool: 'trendline', subtype: 'trendline', targetContextId: 'chart-xauusd-m5' },
      });
      const historyCount = commandBus.getHistory().length;
      window.dispatchEvent(new CustomEvent('drawing:saved', {
        detail: { id: 'tl-desktop', type: 'trendline', subtype: 'trendline', contextId: 'chart-xauusd-m5' },
      }));
      await flushMicrotasks();
      expect(commandBus.getHistory()).toHaveLength(historyCount);
    } finally {
      release();
      Object.defineProperty(window, 'electron', { configurable: true, value: previousElectron });
    }
  });
});
