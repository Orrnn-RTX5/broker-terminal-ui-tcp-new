import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { i18nReady } from '../../i18n';
import { NavigatorPanel } from './NavigatorPanel';
import type { SavedAccount } from '../../store/useAppStore';
import { commitBrokerAccountSessionScope } from '../../services/brokerSession';

const mocks = vi.hoisted(() => ({
    accountId: '200003',
    isAuthenticated: true,
    savedAccounts: [] as SavedAccount[],
    addSavedAccount: vi.fn(),
    removeSavedAccount: vi.fn(),
    logout: vi.fn(),
    openWebTrader: vi.fn(),
}));

vi.mock('../../store/useAppStore', () => ({
    useAppStore: Object.assign((selector: (state: typeof mocks) => unknown) => selector(mocks), { getState: () => mocks }),
}));
vi.mock('../../api/trade', () => ({
    brokerV2Api: { getServers: vi.fn().mockResolvedValue([]), getBrokers: vi.fn().mockResolvedValue({ brokers: [] }) },
}));
vi.mock('../../services/api', () => ({ api: { auth: { logout: mocks.logout } } }));
vi.mock('../../services/webTrader', () => ({ openWebTrader: mocks.openWebTrader }));
vi.mock('../../services/brokerServers', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../services/brokerServers')>(),
    getStoredBrokerServer: () => 'Orrnn',
    getRawStoredBrokerServer: () => 'Orrnn',
}));
vi.mock('../../startup/runAfterTerminalReady', () => ({ runAfterTerminalReady: () => () => undefined }));
vi.mock('../../startup/terminalFeatures', () => ({
    openAccountFeature: {
        Component: ({ isOpen }: { isOpen: boolean }) => isOpen ? <div role="dialog" aria-label="Open an Account" /> : null,
    },
}));
vi.mock('../LoginDialog', () => ({
    LoginDialog: ({ isOpen, initialLogin, initialServer }: { isOpen: boolean; initialLogin: string; initialServer: string }) => (
        isOpen ? <div role="dialog" aria-label="Account login">{initialLogin} {initialServer}</div> : null
    ),
}));
vi.mock('../ChangePasswordDialog', () => ({
    ChangePasswordDialog: ({ isOpen, accountLogin }: { isOpen: boolean; accountLogin: string }) => (
        isOpen ? <div role="dialog" aria-label="Change Password">{accountLogin}</div> : null
    ),
}));

const rightClickAccount = (label = '200003: demo acc1') => {
    fireEvent.contextMenu(screen.getByText(label), { clientX: 120, clientY: 240 });
    return screen.getByRole('menu');
};

describe('Navigator account context menu', () => {
    beforeEach(async () => {
        await i18nReady;
        await i18n.changeLanguage('en');
        vi.clearAllMocks();
        localStorage.clear();
        mocks.accountId = '200003';
        mocks.isAuthenticated = true;
        mocks.savedAccounts = [{ login: 200003, name: 'demo acc1', server: 'Orrnn', isLive: false }];
        mocks.removeSavedAccount.mockResolvedValue('removed');
        mocks.openWebTrader.mockResolvedValue({ status: 'opened', brokerName: 'Orrnn' });
    });

    it('shows Broker for an account whose restored server and broker name equal its routing id', () => {
        const id = 'restored-private-routing';
        localStorage.setItem('broker_id', id);
        localStorage.setItem('broker_name', id);
        mocks.savedAccounts = [{ login: 200003, name: 'demo acc1', server: id, brokerId: id, isLive: false }];
        commitBrokerAccountSessionScope({ authenticated: true, accountId: '200003', brokerId: id });
        const { container, unmount } = render(<NavigatorPanel />);
        try {
            expect(screen.getByText('Broker')).toBeInTheDocument();
            expect(container).not.toHaveTextContent(id);
        } finally {
            unmount();
            commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
        }
    });

    it('opens one account menu from the name/number row, with the reference action order', () => {
        render(<NavigatorPanel />);
        const menu = rightClickAccount();
        expect(screen.getAllByRole('menu')).toHaveLength(1);
        expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
            'Open an AccountInsert', 'Login to Trade AccountEnter', 'Login to Web Trader',
            'Change Password', 'DeleteDelete', 'Deposit',
            'Withdrawal', 'Add to Favorites',
        ]);
        expect(within(menu).getAllByRole('separator')).toHaveLength(4);
        // The community link is hidden entirely (no disabled placeholder item in the menu).
        expect(within(menu).queryByRole('menuitem', { name: 'Login to the community' })).toBeNull();
        for (const name of ['Deposit', 'Withdrawal']) {
            expect(within(menu).getByRole('menuitem', { name })).toHaveAttribute('aria-disabled', 'true');
        }
    });

    it('opens the registration dialog from both account and Accounts menus', () => {
        const { unmount } = render(<NavigatorPanel />);
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'Open an AccountInsert' }));
        expect(screen.getByRole('dialog', { name: 'Open an Account' })).toBeInTheDocument();
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        unmount();
        render(<NavigatorPanel />);
        fireEvent.contextMenu(screen.getByText('Accounts'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Open an AccountInsert' }));
        expect(screen.getByRole('dialog', { name: 'Open an Account' })).toBeInTheDocument();
    });

    it('opens login prefilled for the account that was right-clicked', async () => {
        render(<NavigatorPanel />);
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'Login to Trade AccountEnter' }));
        expect(await screen.findByRole('dialog', { name: 'Account login' })).toHaveTextContent('200003 Orrnn');
    });

    it('opens password changes for the active account and disables them on saved inactive accounts', () => {
        mocks.savedAccounts.push({ login: 200004, name: 'other', server: 'Orrnn', isLive: false });
        render(<NavigatorPanel />);
        const otherMenu = rightClickAccount('200004: other');
        expect(within(otherMenu).getByRole('menuitem', { name: 'Change Password' })).toHaveAttribute('aria-disabled', 'true');
        fireEvent.keyDown(document, { key: 'Escape' });
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'Change Password' }));
        expect(screen.getByRole('dialog', { name: 'Change Password' })).toHaveTextContent('200003');
    });

    it('uses the existing broker Web Trader flow', async () => {
        render(<NavigatorPanel />);
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'Login to Web Trader' }));
        await waitFor(() => expect(mocks.openWebTrader).toHaveBeenCalledOnce());
    });

    it('uses the placeholder in Web Trader feedback when the result carries a routing alias', async () => {
        mocks.openWebTrader.mockResolvedValue({ status: 'opened', brokerId: 'route-only', brokerName: 'route-only' });
        const feedback = vi.fn();
        window.addEventListener('rtx:order-feedback', feedback);
        try {
            render(<NavigatorPanel />);
            fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'Login to Web Trader' }));
            await waitFor(() => expect(feedback).toHaveBeenCalledWith(expect.objectContaining({
                detail: { message: 'Opened Broker Web Trader.', type: 'success' },
            })));
        } finally {
            window.removeEventListener('rtx:order-feedback', feedback);
        }
    });

    it('saves Favorites on the selected account and lets them be removed', () => {
        const { rerender } = render(<NavigatorPanel />);
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'Add to Favorites' }));
        expect(mocks.addSavedAccount).toHaveBeenLastCalledWith({ ...mocks.savedAccounts[0], isFavorite: true });
        mocks.savedAccounts = [{ ...mocks.savedAccounts[0], isFavorite: true }];
        rerender(<NavigatorPanel />);
        const favorites = screen.getByRole('region', { name: 'Favorites' });
        expect(within(favorites).getByLabelText('Favorite account')).toBeInTheDocument();
        expect(within(favorites).getByText('200003: demo acc1 · Broker')).toBeInTheDocument();
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'Remove from Favorites' }));
        expect(mocks.addSavedAccount).toHaveBeenLastCalledWith({ ...mocks.savedAccounts[0], isFavorite: false });
        mocks.savedAccounts = [{ ...mocks.savedAccounts[0], isFavorite: false }];
        rerender(<NavigatorPanel />);
        expect(within(favorites).queryByText('200003: demo acc1 · Broker')).not.toBeInTheDocument();
        expect(within(favorites).getByText('No favorite accounts yet')).toBeInTheDocument();
    });

    it('shows saved favorites after logout and opens a prefilled interactive login', async () => {
        mocks.isAuthenticated = false;
        mocks.savedAccounts = [{ ...mocks.savedAccounts[0], isFavorite: true }];
        render(<NavigatorPanel />);
        const favorites = screen.getByRole('region', { name: 'Favorites' });
        fireEvent.click(within(favorites).getByText('200003: demo acc1 · Broker'));
        expect(await screen.findByRole('dialog', { name: 'Account login' })).toHaveTextContent('200003 Orrnn');
        expect(mocks.logout).not.toHaveBeenCalled();
    });

    it('removes a favorite through its own context menu', () => {
        mocks.savedAccounts = [{ ...mocks.savedAccounts[0], isFavorite: true }];
        render(<NavigatorPanel />);
        fireEvent.contextMenu(within(screen.getByRole('region', { name: 'Favorites' })).getByText('200003: demo acc1 · Broker'));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from Favorites' }));
        expect(mocks.addSavedAccount).toHaveBeenCalledWith({ ...mocks.savedAccounts[0], isFavorite: false });
    });

    it('closes on Escape, outside click and account session changes', async () => {
        const user = userEvent.setup();
        const { rerender } = render(<NavigatorPanel />);
        rightClickAccount();
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        rightClickAccount();
        await user.click(document.body);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        rightClickAccount();
        mocks.accountId = '200004';
        rerender(<NavigatorPanel />);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('shows a compact unblurred upper confirmation popup instead of browser confirm() when deleting an account', async () => {
        const user = userEvent.setup();
        const confirmSpy = vi.spyOn(window, 'confirm');
        render(<NavigatorPanel />);

        // Clicking Delete in the context menu opens the compact upper popup without native confirm()
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'DeleteDelete' }));
        expect(confirmSpy).not.toHaveBeenCalled();

        const popover = screen.getByRole('alertdialog', { name: 'Remove account 200003 from saved list?' });
        const backdrop = screen.getByTestId('account-delete-backdrop');
        expect(popover).toBeInTheDocument();
        expect(popover).toHaveAccessibleDescription('Are you sure?');
        expect(within(popover).queryByText('Remove Account')).not.toBeInTheDocument();
        expect(within(popover).queryByRole('button', { name: 'Close dialog' })).not.toBeInTheDocument();
        expect(backdrop).toBeInTheDocument();
        expect(popover).toHaveFocus();
        expect(mocks.removeSavedAccount).not.toHaveBeenCalled();
        expect(mocks.logout).not.toHaveBeenCalled();

        // Cancel dismisses without deleting
        await user.click(within(popover).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        expect(mocks.removeSavedAccount).not.toHaveBeenCalled();
        expect(mocks.logout).not.toHaveBeenCalled();

        // Escape and outside-backdrop click also dismiss without deleting
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'DeleteDelete' }));
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        expect(mocks.removeSavedAccount).not.toHaveBeenCalled();

        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'DeleteDelete' }));
        fireEvent.pointerDown(screen.getByTestId('account-delete-backdrop'));
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        expect(mocks.removeSavedAccount).not.toHaveBeenCalled();

        // Confirming Delete removes the saved account and logs out the active session
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'DeleteDelete' }));
        const confirmPopover = screen.getByRole('alertdialog', { name: 'Remove account 200003 from saved list?' });
        await user.click(within(confirmPopover).getByRole('button', { name: 'Delete' }));
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        expect(mocks.removeSavedAccount).toHaveBeenCalledWith(200003, 'Orrnn', mocks.savedAccounts[0]);
        expect(mocks.logout).toHaveBeenCalledOnce();
        confirmSpy.mockRestore();
    });

    it('announces bookmark-only removal and leaves the session signed in', async () => {
        mocks.removeSavedAccount.mockResolvedValueOnce('bookmark-only');
        render(<NavigatorPanel />);
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'DeleteDelete' }));
        fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
        expect(await screen.findByRole('status')).toHaveTextContent('Bookmark removed.');
        expect(mocks.logout).not.toHaveBeenCalled();
    });

    it('logs out if the account becomes active while its removal is pending', async () => {
        mocks.accountId = '200004';
        let complete!: (outcome: 'removed') => void;
        mocks.removeSavedAccount.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
        render(<NavigatorPanel />);
        fireEvent.click(within(rightClickAccount()).getByRole('menuitem', { name: 'DeleteDelete' }));
        fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
        expect(mocks.logout).not.toHaveBeenCalled();
        mocks.accountId = '200003';
        complete('removed');
        await waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());
    });

    it('keeps the upper delete popup compact at top-center with zero background blur', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/styles/account-delete-popover.css'), 'utf8');
        expect(css).toMatch(/\.rtx-account-delete-backdrop\s*\{[^}]*align-items:\s*flex-start;/);
        expect(css).toMatch(/\.rtx-account-delete-backdrop\s*\{[^}]*justify-content:\s*center;/);
        expect(css).toMatch(/\.rtx-account-delete-backdrop\s*\{[^}]*background:\s*transparent !important;/);
        expect(css).toMatch(/\.rtx-account-delete-backdrop\s*\{[^}]*backdrop-filter:\s*none !important;/);
        expect(css).toMatch(/\.rtx-account-delete-popover\s*\{[^}]*width:\s*min\(304px,\s*calc\(100vw - 24px\)\);/);
        expect(css).toMatch(/\.rtx-account-delete-popover\s*\{[^}]*backdrop-filter:\s*none !important;/);
    });

    it('hides Open an Account from context menus once both demo and real accounts are created and logged in', () => {
        mocks.savedAccounts = [
            { login: 200001, name: 'Trader', server: 'Orrnn', accountType: 'real', isLive: true },
            { login: 200091, name: 'Arijit Nayak', server: 'Orrnn', accountType: 'demo', isLive: false },
        ];
        const { unmount } = render(<NavigatorPanel />);
        const menu = rightClickAccount('200001: Trader');
        expect(within(menu).queryByRole('menuitem', { name: 'Open an AccountInsert' })).not.toBeInTheDocument();
        expect(within(menu).getByRole('menuitem', { name: 'Login to Trade AccountEnter' })).toBeInTheDocument();
        unmount();

        render(<NavigatorPanel />);
        fireEvent.contextMenu(screen.getByText('Accounts'));
        expect(screen.queryByRole('menuitem', { name: 'Open an AccountInsert' })).not.toBeInTheDocument();
        expect(screen.getByRole('menuitem', { name: 'Login to Trade AccountEnter' })).toBeInTheDocument();
    });
});
