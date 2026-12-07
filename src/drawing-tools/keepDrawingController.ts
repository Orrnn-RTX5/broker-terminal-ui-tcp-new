import { useEffect } from 'react';
import { getActiveChartSource } from '../services/activeChartSource';
import { commandBus } from '../services/commandBus';
import { drawingManager } from '../services/drawingManager';
import { useDrawingToolPreferencesStore } from '../store/useDrawingToolPreferencesStore';
import type { PayloadFor } from '../types/commands';
import { isFramelessElectronDesktopShell } from '../utils/webRuntime';
import { getAnnotationTool } from './annotationToolCatalog';

export const ANNOTATION_EDITOR_CLOSED_EVENT = 'drawing:annotation-editor-closed';

export interface AnnotationEditorClosedDetail {
  drawingId: string;
  contextId: string;
  type: string;
  subtype?: string;
  isNew: boolean;
  saved: boolean;
}

type SelectToolPayload = PayloadFor<'SELECT_TOOL'>;
type DrawingCommandTool = SelectToolPayload['tool'];

interface ArmedKeepTool {
  tool: DrawingCommandTool;
  subtype?: string;
  targetContextId: string | null;
}

interface PendingAnnotationEdit {
  drawingId: string | null;
  contextId: string | null;
  tool: { tool: DrawingCommandTool; subtype?: string };
  generation: number;
}

export const isEditOnCreateAnnotation = (
  detail?: { type?: string; subtype?: string } | null,
): boolean => Boolean(
  detail?.type === 'text'
  && getAnnotationTool({ type: detail.type, subtype: detail.subtype })?.editOnCreate,
);

let activeConsumers = 0;
let armedTool: ArmedKeepTool | null = null;
let pendingAnnotationEdit: PendingAnnotationEdit | null = null;
let generation = 0;
let teardownListeners: (() => void) | null = null;

const resetState = (): void => {
  armedTool = null;
  pendingAnnotationEdit = null;
  generation += 1;
};

const matchesContext = (scopedContextId: string | null, eventContextId: string | null): boolean =>
  !scopedContextId || !eventContextId || scopedContextId === eventContextId;

const scheduleToolRearm = (
  tool: { tool: DrawingCommandTool; subtype?: string },
  targetContextId: string | undefined,
  scheduledGeneration: number,
): void => {
  queueMicrotask(() => {
    if (activeConsumers === 0) return;
    if (generation !== scheduledGeneration) return;
    if (isFramelessElectronDesktopShell()) return;
    if (!useDrawingToolPreferencesStore.getState().keepDrawing) return;
    commandBus.dispatch({
      type: 'SELECT_TOOL',
      payload: {
        tool: tool.tool,
        subtype: tool.subtype,
        targetContextId,
      },
    });
  });
};

const installListeners = (): (() => void) => {
  const unsubscribeSelectTool = commandBus.subscribe('SELECT_TOOL', (payload) => {
    const targetContextId = payload.targetContextId ?? getActiveChartSource()?.id ?? null;
    if (payload.tool === 'cursor' || payload.tool === 'ruler') {
      if (armedTool && matchesContext(armedTool.targetContextId, targetContextId)) {
        armedTool = null;
        generation += 1;
      }
      if (pendingAnnotationEdit && matchesContext(pendingAnnotationEdit.contextId, targetContextId)) {
        pendingAnnotationEdit = null;
      }
      return;
    }

    generation += 1;
    pendingAnnotationEdit = null;
    armedTool = {
      tool: payload.tool,
      subtype: payload.subtype,
      targetContextId,
    };
  });

  const handleDrawingSaved = (event: Event) => {
    const detail = (event as CustomEvent<{
      id?: string;
      contextId?: string;
      type?: string;
      subtype?: string;
    }>).detail;
    const contextId = detail?.contextId ?? null;

    if (!armedTool) return;
    if (!matchesContext(armedTool.targetContextId, contextId)) return;

    // Freehand (Brush / Highlighter) is re-armed synchronously by
    // useTradingChartDrawingCommands with its stroke styles preserved.
    if (detail?.type === 'freehand') return;

    if (isFramelessElectronDesktopShell() || !useDrawingToolPreferencesStore.getState().keepDrawing) {
      armedTool = null;
      pendingAnnotationEdit = null;
      return;
    }

    const keptTool = { tool: armedTool.tool, subtype: armedTool.subtype };
    const replayTargetContextId = contextId ?? armedTool.targetContextId ?? getActiveChartSource()?.id;

    // Editable annotations open AnnotationEditor immediately after drawing:saved.
    // Re-arming before the user commits would trigger AnnotationEditor's SELECT_TOOL
    // close handler and delete the newly created annotation.
    if (isEditOnCreateAnnotation(detail)) {
      pendingAnnotationEdit = {
        drawingId: detail?.id ?? null,
        contextId: replayTargetContextId ?? null,
        tool: keptTool,
        generation,
      };
      return;
    }

    scheduleToolRearm(keptTool, replayTargetContextId, generation);
  };

  const handleDrawingCancelled = (event: Event) => {
    const contextId = (event as CustomEvent<{ contextId?: string }>).detail?.contextId ?? null;
    const scheduledGeneration = generation;
    queueMicrotask(() => {
      if (activeConsumers === 0 || generation !== scheduledGeneration) return;
      if (drawingManager.getActiveDrawing(contextId ?? undefined)) return;
      if (armedTool && matchesContext(armedTool.targetContextId, contextId)) {
        armedTool = null;
      }
    });
  };

  const handleAnnotationEditorClosed = (event: Event) => {
    const detail = (event as CustomEvent<AnnotationEditorClosedDetail>).detail;
    if (!detail?.isNew) return;
    const pending = pendingAnnotationEdit;
    if (!pending) return;
    if (pending.drawingId && detail.drawingId && pending.drawingId !== detail.drawingId) return;
    if (!matchesContext(pending.contextId, detail.contextId ?? null)) return;

    pendingAnnotationEdit = null;
    if (!detail.saved || isFramelessElectronDesktopShell() || !useDrawingToolPreferencesStore.getState().keepDrawing) {
      if (armedTool && matchesContext(armedTool.targetContextId, detail.contextId ?? pending.contextId)) {
        armedTool = null;
      }
      return;
    }

    const replayTargetContextId = detail.contextId || pending.contextId || getActiveChartSource()?.id;
    scheduleToolRearm(pending.tool, replayTargetContextId, pending.generation);
  };

  const handleSymbolChanged = () => {
    pendingAnnotationEdit = null;
  };

  window.addEventListener('drawing:saved', handleDrawingSaved);
  window.addEventListener('drawing:cancelled', handleDrawingCancelled);
  window.addEventListener(ANNOTATION_EDITOR_CLOSED_EVENT, handleAnnotationEditorClosed);
  window.addEventListener('chartSymbolChanged', handleSymbolChanged);

  return () => {
    unsubscribeSelectTool();
    window.removeEventListener('drawing:saved', handleDrawingSaved);
    window.removeEventListener('drawing:cancelled', handleDrawingCancelled);
    window.removeEventListener(ANNOTATION_EDITOR_CLOSED_EVENT, handleAnnotationEditorClosed);
    window.removeEventListener('chartSymbolChanged', handleSymbolChanged);
  };
};

export function acquireKeepDrawingController(): () => void {
  activeConsumers += 1;
  if (activeConsumers === 1) {
    teardownListeners = installListeners();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeConsumers = Math.max(0, activeConsumers - 1);
    if (activeConsumers === 0) {
      teardownListeners?.();
      teardownListeners = null;
      resetState();
    }
  };
}

export function useKeepDrawingController(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    return acquireKeepDrawingController();
  }, [enabled]);
}
