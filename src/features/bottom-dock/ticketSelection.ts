import type { MouseEvent as ReactMouseEvent } from 'react';

export const COPYABLE_CELL_CLASS = 'rtx-cell-selectable select-text cursor-default';

export function isCopyableCellValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  const text = String(value).trim();
  return text.length > 0 && text !== '-' && text !== '—';
}

export function hasActiveTextSelectionInElement(element: HTMLElement): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') {
    return false;
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.toString().trim().length === 0) {
    return false;
  }
  if (selection.anchorNode && element.contains(selection.anchorNode)) {
    return true;
  }
  if (selection.focusNode && element.contains(selection.focusNode)) {
    return true;
  }
  if (selection.rangeCount > 0) {
    try {
      const range = selection.getRangeAt(0);
      if (element.contains(range.commonAncestorContainer)) {
        return true;
      }
      if (typeof range.intersectsNode === 'function' && range.intersectsNode(element)) {
        return true;
      }
    } catch {
      // Ignore invalid range access in synthetic DOM environments.
    }
  }
  return typeof selection.containsNode === 'function' && selection.containsNode(element, true);
}

export function stopCopyableCellDoubleClick(event: ReactMouseEvent<HTMLElement>): void {
  event.stopPropagation();
}

export function handleCopyableCellContextMenu(event: ReactMouseEvent<HTMLElement>): void {
  if (hasActiveTextSelectionInElement(event.currentTarget)) {
    event.stopPropagation();
  }
}
