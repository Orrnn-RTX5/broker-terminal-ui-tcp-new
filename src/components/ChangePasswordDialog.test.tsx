import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { ChangePasswordDialog } from './ChangePasswordDialog';

const mocks = vi.hoisted(() => ({ changePassword: vi.fn(), setInvestorPassword: vi.fn() }));
vi.mock('../api/trade', () => ({
    tradeApi: {
        auth: { changePassword: mocks.changePassword },
        account: { setInvestorPassword: mocks.setInvestorPassword },
    },
}));

describe('ChangePasswordDialog keyboard access', () => {
    beforeEach(() => vi.clearAllMocks());
    afterEach(cleanup);

    it('focuses the current password, wraps Tab, closes on Escape, and restores the trigger without submitting', () => {
        const trigger = document.createElement('button');
        document.body.append(trigger);
        trigger.focus();
        const onClose = vi.fn();
        const view = render(<ChangePasswordDialog isOpen accountLogin="200003" onClose={onClose} />);
        const dialog = screen.getByRole('dialog', { name: 'Change Password - 200003' });
        expect(dialog).toHaveAttribute('aria-modal', 'true');
        expect(screen.getByLabelText('Current Password')).toHaveFocus();
        const close = screen.getByRole('button', { name: 'Close' });
        const submit = screen.getByRole('button', { name: 'Change Password' });
        close.focus();
        fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
        expect(submit).toHaveFocus();
        fireEvent.keyDown(submit, { key: 'Tab' });
        expect(close).toHaveFocus();
        fireEvent.keyDown(close, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledOnce();
        expect(mocks.changePassword).not.toHaveBeenCalled();
        expect(mocks.setInvestorPassword).not.toHaveBeenCalled();
        view.rerender(<ChangePasswordDialog isOpen={false} accountLogin="200003" onClose={onClose} />);
        expect(trigger).toHaveFocus();
        trigger.remove();
    });

    it('leaves a newer local dialog in control of Escape and Tab', () => {
        const onClose = vi.fn();
        render(<ChangePasswordDialog isOpen accountLogin="200003" onClose={onClose} />);
        const newerDialog = document.createElement('div');
        newerDialog.setAttribute('role', 'dialog');
        const button = document.createElement('button');
        newerDialog.append(button);
        document.body.append(newerDialog);
        button.focus();
        try {
            fireEvent.keyDown(button, { key: 'Escape' });
            fireEvent.keyDown(button, { key: 'Tab', shiftKey: true });
            expect(button).toHaveFocus();
            expect(onClose).not.toHaveBeenCalled();
            expect(mocks.changePassword).not.toHaveBeenCalled();
            expect(mocks.setInvestorPassword).not.toHaveBeenCalled();
        } finally {
            newerDialog.remove();
        }
    });

    it('provides eye visibility toggle and copy button for each password field', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });
        try {
            render(<ChangePasswordDialog isOpen accountLogin="200003" onClose={vi.fn()} />);

            const currentInput = screen.getByLabelText('Current Password');
            const newInput = screen.getByLabelText('New Password');
            const confirmInput = screen.getByLabelText('Confirm New Password');

            expect(currentInput).toHaveClass('rtx-secret-input');
            expect(newInput).toHaveClass('rtx-secret-input');
            expect(confirmInput).toHaveClass('rtx-secret-input');
            expect(currentInput).toHaveAttribute('type', 'password');
            expect(newInput).toHaveAttribute('type', 'password');
            expect(confirmInput).toHaveAttribute('type', 'password');

            const copyCurrentBtn = screen.getByRole('button', { name: 'Copy: Current Password' });
            const copyNewBtn = screen.getByRole('button', { name: 'Copy: New Password' });
            const copyConfirmBtn = screen.getByRole('button', { name: 'Copy: Confirm New Password' });

            expect(copyCurrentBtn).toBeDisabled();
            expect(copyNewBtn).toBeDisabled();
            expect(copyConfirmBtn).toBeDisabled();

            fireEvent.change(currentInput, { target: { value: 'OldPass1!' } });
            fireEvent.change(newInput, { target: { value: 'NewPass2!' } });
            fireEvent.change(confirmInput, { target: { value: 'NewPass2!' } });

            expect(copyCurrentBtn).toBeEnabled();
            expect(copyNewBtn).toBeEnabled();
            expect(copyConfirmBtn).toBeEnabled();

            fireEvent.click(screen.getByRole('button', { name: 'Show password: New Password' }));
            expect(newInput).not.toHaveClass('rtx-secret-input');
            expect(newInput).toHaveAttribute('type', 'text');
            expect(currentInput).toHaveClass('rtx-secret-input');
            expect(currentInput).toHaveAttribute('type', 'password');

            fireEvent.click(copyNewBtn);
            await waitFor(() => expect(writeText).toHaveBeenCalledWith('NewPass2!'));
            await waitFor(() => expect(screen.getByRole('button', { name: 'Copied: New Password' })).toBeInTheDocument());
        } finally {
            if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
            else Reflect.deleteProperty(navigator, 'clipboard');
        }
    });
});

describe('ChangePasswordDialog validation flow', () => {
    beforeEach(() => vi.clearAllMocks());
    afterEach(cleanup);

    it('displays the exact mismatch error when Master Password is valid but New and Confirm Passwords do not match', () => {
        render(<ChangePasswordDialog isOpen accountLogin="200187" onClose={vi.fn()} />);

        const currentInput = screen.getByLabelText('Current Password');
        const newInput = screen.getByLabelText('New Password');
        const confirmInput = screen.getByLabelText('Confirm New Password');
        const submit = screen.getByRole('button', { name: 'Change Password' });

        fireEvent.change(currentInput, { target: { value: 'YoForex@101' } });
        fireEvent.change(newInput, { target: { value: 'Raj@101' } });
        fireEvent.change(confirmInput, { target: { value: 'TechYoForex@101' } });

        expect(screen.getByRole('alert')).toHaveTextContent('New Password and Confirm Password do not match.');
        expect(confirmInput).toHaveAttribute('aria-invalid', 'true');
        expect(currentInput).not.toHaveAttribute('aria-invalid');
        expect(newInput).not.toHaveAttribute('aria-invalid');

        fireEvent.click(submit);

        expect(screen.getByRole('alert')).toHaveTextContent('New Password and Confirm Password do not match.');
        expect(confirmInput).toHaveFocus();
        expect(mocks.changePassword).not.toHaveBeenCalled();
        expect(mocks.setInvestorPassword).not.toHaveBeenCalled();
    });

    it('waits on matching prefix while typing Confirm New Password, flags mismatch on blur, and clears once matched', () => {
        render(<ChangePasswordDialog isOpen accountLogin="200187" onClose={vi.fn()} />);

        const currentInput = screen.getByLabelText('Current Password');
        const newInput = screen.getByLabelText('New Password');
        const confirmInput = screen.getByLabelText('Confirm New Password');

        fireEvent.change(currentInput, { target: { value: 'YoForex@101' } });
        fireEvent.change(newInput, { target: { value: 'NewPass@2026' } });
        fireEvent.change(confirmInput, { target: { value: 'NewPass' } });

        expect(screen.queryByRole('alert')).not.toBeInTheDocument();

        fireEvent.blur(confirmInput);
        expect(screen.getByRole('alert')).toHaveTextContent('New Password and Confirm Password do not match.');
        expect(confirmInput).toHaveAttribute('aria-invalid', 'true');

        fireEvent.change(confirmInput, { target: { value: 'NewPass@2026' } });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(confirmInput).not.toHaveAttribute('aria-invalid');
    });

    it('shows specific missing-field errors and focuses each missing password input in order', () => {
        render(<ChangePasswordDialog isOpen accountLogin="200187" onClose={vi.fn()} />);

        const currentInput = screen.getByLabelText('Current Password');
        const newInput = screen.getByLabelText('New Password');
        const confirmInput = screen.getByLabelText('Confirm New Password');
        const submit = screen.getByRole('button', { name: 'Change Password' });

        fireEvent.click(submit);
        expect(screen.getByRole('alert')).toHaveTextContent('Current Master Password is required.');
        expect(currentInput).toHaveAttribute('aria-invalid', 'true');
        expect(currentInput).toHaveFocus();

        fireEvent.change(currentInput, { target: { value: 'YoForex@101' } });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();

        fireEvent.click(submit);
        expect(screen.getByRole('alert')).toHaveTextContent('New Password is required.');
        expect(newInput).toHaveAttribute('aria-invalid', 'true');
        expect(newInput).toHaveFocus();

        fireEvent.change(newInput, { target: { value: 'NewPass@2026' } });
        fireEvent.click(submit);
        expect(screen.getByRole('alert')).toHaveTextContent('Confirm New Password is required.');
        expect(confirmInput).toHaveAttribute('aria-invalid', 'true');
        expect(confirmInput).toHaveFocus();
        expect(mocks.changePassword).not.toHaveBeenCalled();
    });

    it('rejects reusing the Current Master Password as the New Password before calling the API', () => {
        render(<ChangePasswordDialog isOpen accountLogin="200187" onClose={vi.fn()} />);

        const currentInput = screen.getByLabelText('Current Password');
        const newInput = screen.getByLabelText('New Password');
        const confirmInput = screen.getByLabelText('Confirm New Password');

        fireEvent.change(currentInput, { target: { value: 'YoForex@101' } });
        fireEvent.change(newInput, { target: { value: 'YoForex@101' } });
        fireEvent.change(confirmInput, { target: { value: 'YoForex@101' } });
        fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

        expect(screen.getByRole('alert')).toHaveTextContent('New Password must be different from your Current Master Password.');
        expect(newInput).toHaveAttribute('aria-invalid', 'true');
        expect(newInput).toHaveFocus();
        expect(mocks.changePassword).not.toHaveBeenCalled();
    });

    it('identifies an incorrect Current Master Password from the API, clears on edit, and completes on retry', async () => {
        mocks.changePassword
            .mockRejectedValueOnce(new ApiError(401, 'Current Master Password is incorrect.', {
                code: 'INVALID_CURRENT_PASSWORD',
                field: 'current',
            }))
            .mockResolvedValueOnce({ message: 'Password changed successfully' });

        render(<ChangePasswordDialog isOpen accountLogin="200187" onClose={vi.fn()} />);

        const currentInput = screen.getByLabelText('Current Password');
        const newInput = screen.getByLabelText('New Password');
        const confirmInput = screen.getByLabelText('Confirm New Password');
        const submit = screen.getByRole('button', { name: 'Change Password' });

        fireEvent.change(currentInput, { target: { value: 'WrongPass@101' } });
        fireEvent.change(newInput, { target: { value: 'NewPass@2026' } });
        fireEvent.change(confirmInput, { target: { value: 'NewPass@2026' } });
        fireEvent.click(submit);

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('Current Master Password is incorrect.');
        });
        expect(currentInput).toHaveAttribute('aria-invalid', 'true');
        expect(currentInput).toHaveFocus();
        expect(newInput).not.toHaveAttribute('aria-invalid');
        expect(confirmInput).not.toHaveAttribute('aria-invalid');

        fireEvent.change(currentInput, { target: { value: 'YoForex@101' } });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();

        fireEvent.click(submit);
        await waitFor(() => {
            expect(screen.getByRole('status')).toHaveTextContent('Password changed successfully');
        });
        expect(mocks.changePassword).toHaveBeenLastCalledWith({
            current_password: 'YoForex@101',
            new_password: 'NewPass@2026',
        });
        expect(currentInput).toHaveValue('');
        expect(newInput).toHaveValue('');
        expect(confirmInput).toHaveValue('');
    });

    it('replaces a stale API error with the mismatch error immediately when Confirm New Password diverges', async () => {
        mocks.changePassword.mockRejectedValueOnce(new ApiError(400, 'New Password must be at least 8 characters long.', {
            code: 'PASSWORD_TOO_SHORT',
            field: 'new',
        }));

        render(<ChangePasswordDialog isOpen accountLogin="200187" onClose={vi.fn()} />);

        const currentInput = screen.getByLabelText('Current Password');
        const newInput = screen.getByLabelText('New Password');
        const confirmInput = screen.getByLabelText('Confirm New Password');

        fireEvent.change(currentInput, { target: { value: 'YoForex@101' } });
        fireEvent.change(newInput, { target: { value: 'Raj@101' } });
        fireEvent.change(confirmInput, { target: { value: 'Raj@101' } });
        fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('New Password must be at least 8 characters long.');
        });
        expect(newInput).toHaveAttribute('aria-invalid', 'true');

        fireEvent.change(confirmInput, { target: { value: 'TechYoForex@101' } });
        expect(screen.getByRole('alert')).toHaveTextContent('New Password and Confirm Password do not match.');
        expect(confirmInput).toHaveAttribute('aria-invalid', 'true');
        expect(newInput).not.toHaveAttribute('aria-invalid');
    });

    it('validates and submits the Investor Password flow and resets state on close/reopen', async () => {
        mocks.setInvestorPassword
            .mockRejectedValueOnce(new ApiError(400, 'Investor Password must be different from your Master Password.', {
                code: 'INVESTOR_SAME_AS_MASTER',
                field: 'new',
            }))
            .mockResolvedValueOnce({ message: 'Investor password changed successfully' });

        const view = render(<ChangePasswordDialog isOpen accountLogin="200187" onClose={vi.fn()} />);

        fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'YoForex@101' } });
        fireEvent.change(screen.getByLabelText('Password Type'), { target: { value: 'investor' } });

        expect(screen.queryByLabelText('Current Password')).not.toBeInTheDocument();

        const newInput = screen.getByLabelText('New Password');
        const confirmInput = screen.getByLabelText('Confirm New Password');
        const submit = screen.getByRole('button', { name: 'Change Password' });

        fireEvent.change(newInput, { target: { value: 'Investor@101' } });
        fireEvent.change(confirmInput, { target: { value: 'Different@101' } });
        fireEvent.click(submit);

        expect(screen.getByRole('alert')).toHaveTextContent('New Password and Confirm Password do not match.');
        expect(mocks.setInvestorPassword).not.toHaveBeenCalled();

        fireEvent.change(confirmInput, { target: { value: 'Investor@101' } });
        fireEvent.click(submit);

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('Investor Password must be different from your Master Password.');
        });
        expect(newInput).toHaveAttribute('aria-invalid', 'true');

        fireEvent.change(newInput, { target: { value: 'Investor@202' } });
        fireEvent.change(confirmInput, { target: { value: 'Investor@202' } });
        fireEvent.click(submit);

        await waitFor(() => {
            expect(screen.getByRole('status')).toHaveTextContent('Investor password changed successfully');
        });
        expect(mocks.setInvestorPassword).toHaveBeenLastCalledWith('200187', { password: 'Investor@202' });

        // Closing and reopening clears previous state and resets Password Type to Master Password.
        view.rerender(<ChangePasswordDialog isOpen={false} accountLogin="200187" onClose={vi.fn()} />);
        view.rerender(<ChangePasswordDialog isOpen accountLogin="200187" onClose={vi.fn()} />);

        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Current Password')).toHaveValue('');
    });
});
