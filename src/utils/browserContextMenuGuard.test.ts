// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import { installBrowserContextMenuGuard } from './browserContextMenuGuard';

describe('installBrowserContextMenuGuard', () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  it('prevents native browser Inspect context menu across unhandled screen areas', () => {
    cleanup = installBrowserContextMenuGuard(document);

    const blankDiv = document.createElement('div');
    document.body.appendChild(blankDiv);

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    blankDiv.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    blankDiv.remove();
  });

  it('allows native context menu inside input, textarea, and contenteditable targets (BUG-0163)', () => {
    cleanup = installBrowserContextMenuGuard(document);

    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const editableText = document.createTextNode('editable');
    editable.appendChild(editableText);
    const nonEditableChild = document.createElement('span');
    nonEditableChild.setAttribute('contenteditable', 'false');
    editable.appendChild(nonEditableChild);

    document.body.append(input, textarea, editable);

    for (const target of [input, textarea, editable, editableText]) {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }

    const blockedEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    nonEditableChild.dispatchEvent(blockedEvent);
    expect(blockedEvent.defaultPrevented).toBe(true);

    input.remove();
    textarea.remove();
    editable.remove();
  });

  it('does not block browser DevTools keyboard shortcuts on Windows/Linux or Mac', () => {
    cleanup = installBrowserContextMenuGuard(document);

    const winDevTools = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      shiftKey: true,
      key: 'I',
    });
    const macDevTools = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      metaKey: true,
      altKey: true,
      key: 'i',
    });
    const f12DevTools = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'F12',
    });

    document.dispatchEvent(winDevTools);
    document.dispatchEvent(macDevTools);
    document.dispatchEvent(f12DevTools);

    expect(winDevTools.defaultPrevented).toBe(false);
    expect(macDevTools.defaultPrevented).toBe(false);
    expect(f12DevTools.defaultPrevented).toBe(false);
  });
});
