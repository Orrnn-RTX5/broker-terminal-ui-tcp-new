import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfirmStore } from '../../store/useConfirmStore';
import { ConfirmDialog } from './ConfirmDialog';

describe('ConfirmDialog keyboard safety', () => {
  beforeEach(() => useConfirmStore.getState().closeConfirm());

  it('starts on Cancel and requires the focused native action to confirm', async () => {
    const user = userEvent.setup();
    let result: Promise<boolean> | undefined;
    render(<><button onClick={() => {
      result = useConfirmStore.getState().showConfirm('Clear history', 'Remove cached records?', { danger: true, confirmLabel: 'Clear' });
    }}>Open confirmation</button><ConfirmDialog /></>);
    await user.click(screen.getByRole('button', { name: 'Open confirmation' }));
    expect(screen.getByRole('alertdialog', { name: 'Clear history' })).toHaveAccessibleDescription('Remove cached records?');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(useConfirmStore.getState().isOpen).toBe(true);
    await user.keyboard('{Enter}');
    await expect(result!).resolves.toBe(false);
    expect(screen.getByRole('button', { name: 'Open confirmation' })).toHaveFocus();
  });

  it('closes the owned sheet with Escape without invoking confirmation', async () => {
    const user = userEvent.setup();
    let result: Promise<boolean> | undefined;
    render(<><button onClick={() => { result = useConfirmStore.getState().showConfirm('Remove item', 'Confirm removal'); }}>Open</button><ConfirmDialog /></>);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.tab();
    expect(screen.getByRole('button', { name: 'OK' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close dialog' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await expect(result!).resolves.toBe(false);
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('confirms pending order cancel on OK click and ignores drag-release clicks starting inside the dialog', async () => {
    const user = userEvent.setup();
    const onConfirmCancel = vi.fn();
    render(
      <>
        <button
          type="button"
          onClick={async () => {
            const ok = await useConfirmStore.getState().showConfirm('Cancel', 'pending order #34671?');
            if (ok) onConfirmCancel(34671);
          }}
        >
          Row Cancel
        </button>
        <ConfirmDialog />
      </>,
    );

    await user.click(screen.getByRole('button', { name: 'Row Cancel' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Cancel' });
    const backdrop = dialog.parentElement as HTMLElement;

    // A pointer drag starting inside the dialog and releasing on backdrop must not cancel.
    fireEvent.mouseDown(dialog);
    fireEvent.click(backdrop);
    expect(useConfirmStore.getState().isOpen).toBe(true);
    expect(onConfirmCancel).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'OK' }));
    expect(onConfirmCancel).toHaveBeenCalledTimes(1);
    expect(onConfirmCancel).toHaveBeenCalledWith(34671);
  });
});
