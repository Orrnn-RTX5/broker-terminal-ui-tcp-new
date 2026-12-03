export const isEditableContextTarget = (target: EventTarget | null): boolean => {
  if (!target || typeof target !== 'object') return false;
  const node = target as { closest?: unknown; parentElement?: Element | null };
  const element = typeof node.closest === 'function'
    ? (target as Element)
    : node.parentElement ?? null;
  if (!element || typeof element.closest !== 'function') return false;
  if (element.closest('input, textarea')) return true;
  const contentEditable = element.closest('[contenteditable]');
  if (!contentEditable) {
    return Boolean((element as Partial<HTMLElement>).isContentEditable);
  }
  const attr = contentEditable.getAttribute('contenteditable')?.trim().toLowerCase();
  return attr !== 'false';
};

/**
 * Suppresses the browser's native right-click context menu (Inspect, Reload,
 * View Page Source) across the application viewport while leaving editable text
 * fields (Copy/Paste), custom application context menus, and browser DevTools
 * keyboard shortcuts (F12, Ctrl+Shift+I/J/C, Cmd+Option+I/J/C) active.
 */
export const installBrowserContextMenuGuard = (target: Document = document): (() => void) => {
  const handleContextMenu = (event: MouseEvent) => {
    if (!event.defaultPrevented && !isEditableContextTarget(event.target)) {
      event.preventDefault();
    }
  };
  target.addEventListener('contextmenu', handleContextMenu);
  return () => target.removeEventListener('contextmenu', handleContextMenu);
};
