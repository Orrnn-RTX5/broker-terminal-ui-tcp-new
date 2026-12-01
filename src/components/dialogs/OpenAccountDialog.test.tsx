import React from 'react';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { loadSavedLogin, saveLogin } from '../../services/savedLogins';
import * as savedLogins from '../../services/savedLogins';
import { saveLogin as savePreviousLogin } from '../../test/fixtures/savedLogins.1.2.20';
import { failVaultOpen, legacyLoginKey, readVaultKeys } from '../../test/fixtures/savedLoginVaultKeys';
import { desktopPipelineSuspended } from '../../services/desktopBrokerRouting';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
    createAccount: vi.fn(),
    login: vi.fn(),
    persistBrokerSessionDiscovery: vi.fn(),
    updateDynamicUrls: vi.fn(),
    setAuthTokens: vi.fn(),
    setAuthenticated: vi.fn(),
    addSavedAccount: vi.fn(),
    clearAuth: vi.fn(),
    loadBrokerDirectory: vi.fn(),
    loadAppBrokerDirectory: vi.fn(),
    getCachedBrokerDirectory: vi.fn(),
    desktop: true,
    configuration: { valid: true, brokerTermsUrl: '' },
    savedAccounts: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../api/trade', () => ({
    tradeApi: {
        account: { create: mocks.createAccount },
        auth: { login: mocks.login },
    },
}));

vi.mock('../../api/client', () => ({
    parseTokenExpiresAt: vi.fn((value: unknown) => value == null ? null : 1_900_000_000_000),
}));

vi.mock('../../config/api', () => ({
    BROKER_DISCOVERY_URL: 'https://directory.test',
    normalizeBrokerServerUrl: (value: string) => value.replace(/\/$/, ''),
    toLocalDevProxyUrl: (value: string) => value,
    updateDynamicUrls: mocks.updateDynamicUrls,
}));

vi.mock('../../config/backendTarget.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../config/backendTarget.js')>()),
    isDesktopBackendTarget: () => mocks.desktop,
    getRuntimeBrokerConfiguration: () => mocks.configuration,
    normalizeBrokerInfoForTarget: (broker: Record<string, unknown>) => broker,
    resolveBrokerBackendUrl: (broker: Record<string, unknown>) =>
        String(broker.backend_url || broker.server_url || broker.server || ''),
    resolveBrokerExtApiUrl: (broker: Record<string, unknown>) =>
        String(broker.market_api_url || broker.backend_url || broker.server_url || broker.server || ''),
}));

vi.mock('../../services/brokerSession', () => ({
    persistBrokerSessionDiscovery: mocks.persistBrokerSessionDiscovery,
}));

vi.mock('../../services/brokerDirectory', () => ({
  subscribeBrokerDirectoryCaptionMetadata: () => () => undefined,
    loadBrokerDirectory: mocks.loadAppBrokerDirectory,
    loadAppBrokerDirectory: mocks.loadAppBrokerDirectory,
    getCachedBrokerDirectory: mocks.getCachedBrokerDirectory,
}));

vi.mock('../../store/useAppStore', () => ({
    useAppStore: {
        getState: () => ({
            setAuthTokens: mocks.setAuthTokens,
            setAuthenticated: mocks.setAuthenticated,
            addSavedAccount: mocks.addSavedAccount,
            clearAuth: mocks.clearAuth,
            savedAccounts: mocks.savedAccounts,
        }),
    },
}));

import { OpenAccountDialog } from './OpenAccountDialog';

const brokers = [
    {
        id: 1,
        broker_id: 'broker-one',
        broker_name: 'Broker One',
        server: 'one.example:443',
        server_url: 'https://one.example',
        backend_url: 'https://one-backend.example',
        market_api_url: 'https://one-market.example',
        server_ip: '192.0.2.1',
        server_port: 443,
        enabled: true,
    },
    {
        id: 2,
        broker_id: 'broker-two',
        broker_name: 'Broker Two',
        server: 'two.example:443',
        server_url: 'https://two.example',
        backend_url: 'https://two-backend.example',
        market_api_url: 'https://two-market.example',
        server_ip: '192.0.2.2',
        server_port: 443,
        enabled: true,
    },
];

const renderDialog = async (onClose = vi.fn()) => {
    render(<OpenAccountDialog isOpen onClose={onClose} />);
    await screen.findAllByText('Broker One');
    return onClose;
};

const pending = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
};

const selectSecondBrokerAndContinue = async () => {
    fireEvent.click(screen.getByText('Broker Two'));
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByRole('radio', { name: 'Demo account' });
};

describe('OpenAccountDialog account flows', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.desktop = true;
        mocks.configuration = { valid: true, brokerTermsUrl: '' };
        mocks.savedAccounts = [];
        localStorage.clear();
        sessionStorage.clear();
        mocks.loadAppBrokerDirectory.mockReset().mockResolvedValue(brokers);
        mocks.getCachedBrokerDirectory.mockReset().mockReturnValue(null);
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => brokers,
        }));
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('shows Broker for an unnamed directory entry without displaying the routing id', async () => {
        mocks.loadAppBrokerDirectory.mockResolvedValue([{ ...brokers[0], broker_name: undefined }]);
        render(<OpenAccountDialog isOpen onClose={vi.fn()} />);
        expect((await screen.findAllByText('Broker')).length).toBeGreaterThan(0);
        expect(screen.getByRole('dialog')).not.toHaveTextContent(brokers[0].broker_id);
    });

    it.each(['distinct feed', 'pinned alias'])('masks an owned %s in the broker picker', async source => {
        const route = 'private-routing';
        const broker = { ...brokers[0], broker_name: route, feed_broker_id: source === 'distinct feed' ? route : undefined };
        if (source === 'pinned alias') {
            Object.assign(mocks.configuration, { pinned: true, brokerId: broker.broker_id, defaultMt5Server: route });
        }
        mocks.getCachedBrokerDirectory.mockReturnValue([broker]);
        mocks.loadAppBrokerDirectory.mockResolvedValue([broker]);
        render(<OpenAccountDialog isOpen onClose={vi.fn()} />);
        expect((await screen.findAllByText('Broker')).length).toBeGreaterThan(0);
        expect(screen.getByRole('dialog')).not.toHaveTextContent(route);
    });

    it('contains keyboard focus and restores the trigger without creating or connecting an account', () => {
        vi.stubGlobal('electron', { window: {} });
        mocks.getCachedBrokerDirectory.mockReturnValue(brokers);
        mocks.loadAppBrokerDirectory.mockReturnValue(new Promise(() => {}));
        const trigger = document.createElement('button');
        document.body.append(trigger);
        trigger.focus();
        const onClose = vi.fn();
        const view = render(<OpenAccountDialog isOpen onClose={onClose} />);
        expect(screen.getByRole('textbox', { name: 'Search brokers' })).toHaveFocus();
        const close = screen.getByRole('button', { name: 'Close' });
        const next = screen.getByRole('button', { name: 'Next' });
        close.focus();
        fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
        expect(next).toHaveFocus();
        fireEvent.keyDown(next, { key: 'Tab' });
        expect(close).toHaveFocus();
        fireEvent.keyDown(close, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledOnce();
        expect(mocks.createAccount).not.toHaveBeenCalled();
        expect(mocks.login).not.toHaveBeenCalled();
        view.rerender(<OpenAccountDialog isOpen={false} onClose={onClose} />);
        expect(trigger).toHaveFocus();
        trigger.remove();
    });

    it('opens a warm directory with broker selection and Next available immediately', () => {
        vi.stubGlobal('electron', { window: {} });
        mocks.getCachedBrokerDirectory.mockReturnValue(brokers);
        mocks.loadAppBrokerDirectory.mockReturnValue(new Promise(() => {}));
        render(<OpenAccountDialog isOpen onClose={vi.fn()} />);

        expect(screen.getByText('Broker One')).toBeInTheDocument();
        expect(screen.getByText('Broker Two')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
        expect(screen.queryByText(/Loading brokers/i)).not.toBeInTheDocument();
        expect(mocks.persistBrokerSessionDiscovery).not.toHaveBeenCalled();
        expect(mocks.updateDynamicUrls).not.toHaveBeenCalled();
    });

    it('waits until opened to load the directory without changing the active session', async () => {
        vi.stubGlobal('electron', { window: {} });
        const directory = pending<typeof brokers>();
        mocks.loadAppBrokerDirectory.mockReturnValue(directory.promise);
        const onClose = vi.fn();
        const dialog = render(<OpenAccountDialog isOpen={false} onClose={onClose} />);
        expect(mocks.loadAppBrokerDirectory).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();

        dialog.rerender(<OpenAccountDialog isOpen onClose={onClose} />);
        expect(mocks.loadAppBrokerDirectory).toHaveBeenCalledOnce();
        expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
        await act(async () => directory.resolve(brokers));
        expect(screen.getByText('Broker One')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
        expect(mocks.persistBrokerSessionDiscovery).not.toHaveBeenCalled();
        expect(mocks.updateDynamicUrls).not.toHaveBeenCalled();
    });

    it('ignores an earlier opening request that finishes after the reopened picker has newer brokers', async () => {
        vi.stubGlobal('electron', { window: {} });
        const earlier = pending<typeof brokers>();
        const latest = pending<typeof brokers>();
        let activeRequest = earlier.promise;
        mocks.loadAppBrokerDirectory.mockImplementation(() => activeRequest);
        const onClose = vi.fn();
        const dialog = render(<OpenAccountDialog isOpen onClose={onClose} />);
        dialog.rerender(<OpenAccountDialog isOpen={false} onClose={onClose} />);
        activeRequest = latest.promise;
        dialog.rerender(<OpenAccountDialog isOpen onClose={onClose} />);

        await act(async () => latest.resolve([brokers[1]]));
        expect(screen.getByText('Broker Two')).toBeInTheDocument();
        await act(async () => earlier.resolve([brokers[0]]));
        expect(screen.getByText('Broker Two')).toBeInTheDocument();
        expect(screen.queryByText('Broker One')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    });

    it('keeps Next disabled after a directory failure and lets Retry recover the picker', async () => {
        vi.stubGlobal('electron', { window: {} });
        mocks.loadAppBrokerDirectory.mockRejectedValue(new Error('Directory unavailable'));
        render(<OpenAccountDialog isOpen onClose={vi.fn()} />);
        expect(await screen.findByRole('alert')).toHaveTextContent('Broker servers are unavailable');
        expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

        mocks.loadAppBrokerDirectory.mockResolvedValue(brokers);
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await screen.findByText('Broker One');
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('omits disabled, inactive, and suspended brokers from the cached picker', () => {
        vi.stubGlobal('electron', { window: {} });
        const unavailable = [
            { ...brokers[0], id: 3, broker_id: 'disabled', broker_name: 'Disabled Broker', enabled: false },
            { ...brokers[0], id: 4, broker_id: 'inactive', broker_name: 'Inactive Broker', active: false },
            { ...brokers[0], id: 5, broker_id: 'suspended', broker_name: 'Suspended Broker', status: 'suspended' },
        ];
        mocks.getCachedBrokerDirectory.mockReturnValue([...unavailable, brokers[1]]);
        mocks.loadAppBrokerDirectory.mockReturnValue(new Promise(() => {}));
        render(<OpenAccountDialog isOpen onClose={vi.fn()} />);

        expect(screen.getByText('Broker Two')).toBeInTheDocument();
        for (const broker of unavailable) expect(screen.queryByText(broker.broker_name)).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getByRole('radio', { name: 'Demo account' })).toBeInTheDocument();
    });

    it('keeps a typed desktop country through Back and sends its code to the broker', async () => {
        vi.stubGlobal('electron', { window: {} });
        mocks.createAccount.mockResolvedValue({ login: 400001, currency: 'USD', leverage: 100 });
        await renderDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Alex' } });
        fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Taylor' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'alex@example.test' } });
        fireEvent.change(screen.getByRole('combobox', { name: 'Country' }), { target: { value: 'Canada' } });
        fireEvent.blur(screen.getByRole('combobox', { name: 'Country' }));
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getByRole('heading', { name: 'Demo Account Settings' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(screen.getByLabelText('First name')).toHaveValue('Alex');
        expect(screen.getByRole('combobox', { name: 'Country' })).toHaveValue('Canada');
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        fireEvent.click(screen.getByLabelText('Accept account terms'));
        fireEvent.click(screen.getByRole('button', { name: 'Create Demo Account' }));
        await waitFor(() => expect(mocks.createAccount).toHaveBeenCalledWith(
            expect.objectContaining({ country: 'CA', name: 'Alex Taylor', email: 'alex@example.test' }),
            expect.objectContaining({ baseUrl: 'https://one-market.example/api/v2', skipDynamicUrl: true }),
        ));
    });

    it('keeps desktop details open until a typed country is resolved', async () => {
        vi.stubGlobal('electron', { window: {} });
        await renderDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Alex' } });
        fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Taylor' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'alex@example.test' } });
        fireEvent.change(screen.getByRole('combobox', { name: 'Country' }), { target: { value: 'Unknown country' } });
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getByRole('combobox', { name: 'Country' })).toHaveAttribute('aria-invalid', 'true');
        expect(screen.getByRole('heading', { name: 'Demo Account Details' })).toBeInTheDocument();
        expect(mocks.createAccount).not.toHaveBeenCalled();
        fireEvent.change(screen.getByRole('combobox', { name: 'Country' }), { target: { value: 'NZ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getByRole('heading', { name: 'Demo Account Settings' })).toBeInTheDocument();
    });

    it('starts demo registration with empty personal data and no prefilled credentials', async () => {
        await renderDialog();
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));

        expect(screen.getByLabelText('First name')).toHaveValue('');
        expect(screen.getByLabelText('Last name')).toHaveValue('');
        expect(screen.getByLabelText('Email')).toHaveValue('');
        expect(screen.queryByDisplayValue('Strong-Pass-123')).not.toBeInTheDocument();
        expect(screen.queryByDisplayValue('Read-Only-Pass')).not.toBeInTheDocument();
        expect(mocks.createAccount).not.toHaveBeenCalled();
    });

    it('creates a demo bookmark through the selected broker API without saving the generated password', async () => {
        vi.stubGlobal('crypto', webcrypto);
        vi.stubGlobal('indexedDB', new IDBFactory());
        const save = vi.spyOn(savedLogins, 'saveLogin').mockResolvedValue(undefined);
        mocks.createAccount.mockResolvedValue({
            login: 400001,
            currency: 'EUR',
            leverage: 200,
            group: 'demo-standard',
            master_password: 'generated-fixture-password',
        });
        await renderDialog();
        await selectSecondBrokerAndContinue();

        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Ada' } });
        fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Lovelace' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
        fireEvent.change(screen.getByLabelText('Mobile phone'), { target: { value: '+44 20 0000 0000' } });
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'EUR' } });
        fireEvent.change(screen.getByLabelText('Leverage'), { target: { value: '200' } });
        fireEvent.click(screen.getByLabelText('Accept account terms'));
        fireEvent.click(screen.getByRole('button', { name: 'Create Demo Account' }));

        await waitFor(() => expect(mocks.createAccount).toHaveBeenCalledTimes(1));
        expect(mocks.createAccount).toHaveBeenCalledWith({
            name: 'Ada Lovelace',
            email: 'ada@example.com',
            phone: '+44 20 0000 0000',
            country: 'US',
            currency: 'EUR',
            leverage: 200,
        }, {
            baseUrl: 'https://two-market.example/api/v2',
            skipDynamicUrl: true,
        });
        expect(mocks.createAccount.mock.calls[0][0]).not.toHaveProperty('master_pass');
        expect(mocks.createAccount.mock.calls[0][0]).not.toHaveProperty('investor_pass');
        expect(await screen.findByText('Registration Complete')).toBeInTheDocument();
        expect(document.querySelector('.rtx-open-account-dialog__complete-header')).not.toBeNull();
        expect(document.querySelector('.rtx-open-account-dialog__summary')).not.toBeNull();
        expect(document.querySelector('.rtx-open-account-dialog__summary-value--highlight')).toBeNull();
        expect(
            screen.queryByText('Keep these credentials private. You can save your password on this device when logging in.'),
        ).not.toBeInTheDocument();
        expect(screen.getByText('generated-fixture-password')).toBeInTheDocument();
        expect(mocks.addSavedAccount).toHaveBeenCalledWith(expect.objectContaining({
            login: 400001, brokerId: 'broker-two', serverUrl: 'https://two-backend.example',
        }));
        expect(save).not.toHaveBeenCalled();
        expect(mocks.login).not.toHaveBeenCalled();
    });

    it.each(['demo', 'real', 'contest'])('connects an existing %s account through broker auth with the returned classification', async accountType => {
        const onClose = vi.fn();
        mocks.login.mockResolvedValue({
            access_token: 'account-token',
            refresh_token: 'refresh-token',
            expires_at: 1_900_000_000,
            account_login: 200009,
            broker_id: 'broker-two',
            user: { username: 'Existing Trader', account_type: accountType },
        });
        await renderDialog(onClose);
        await selectSecondBrokerAndContinue();

        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: '200009' } });
        fireEvent.change(screen.getByLabelText('Existing account password'), { target: { value: 'runtime-secret' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

        await waitFor(() => expect(mocks.login).toHaveBeenCalledTimes(1));
        expect(mocks.login).toHaveBeenCalledWith({
            username: '200009',
            password: 'runtime-secret',
            broker_id: 'broker-two',
        }, expect.objectContaining({
            baseUrl: 'https://two-market.example/api/v2',
            skipDynamicUrl: true,
            persistSession: false,
        }));
        expect(mocks.persistBrokerSessionDiscovery).toHaveBeenCalledWith(expect.objectContaining({
            access_token: 'account-token',
            broker_id: 'broker-two',
            market_api_url: 'https://two-market.example',
        }));
        expect(mocks.setAuthTokens).toHaveBeenCalledWith('account-token', 'refresh-token', 1_900_000_000_000);
        expect(mocks.setAuthenticated).toHaveBeenCalledWith(
            true,
            '200009',
            'account-token',
            'refresh-token',
            1_900_000_000_000,
            expect.objectContaining({ login: 200009, server: 'Broker Two', accountType, isLive: accountType === 'real' }),
        );
        expect(localStorage.getItem('rtx_saved_password')).toBeNull();
        expect(mocks.createAccount).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it.each(['https://two-market.example', 'https://previous-market.example'])('only connects with a saved password at its HTTPS endpoint (%s)', async savedUrl => {
        vi.stubGlobal('indexedDB', new IDBFactory());
        vi.stubGlobal('crypto', webcrypto);
        await saveLogin({ brokerId: 'broker-two', serverUrl: savedUrl }, '200009', 'fixture-vault-password');
        const restore = vi.spyOn(savedLogins, 'loadSavedLogin');
        mocks.login.mockResolvedValue({ access_token: 'fixture-access', account_login: 200009, broker_id: 'broker-two' });
        await renderDialog();
        await selectSecondBrokerAndContinue();
        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: '200009' } });
        await waitFor(() => expect(restore).toHaveBeenCalledOnce());
        await act(async () => { await restore.mock.results[0].value; });

        const sameEndpoint = savedUrl === 'https://two-market.example';
        const connect = screen.getByRole('button', { name: 'Connect' });
        const password = screen.getByLabelText('Existing account password');
        expect(password).toHaveValue(sameEndpoint ? 'fixture-vault-password' : '');
        expect(mocks.login).not.toHaveBeenCalled();
        if (!sameEndpoint) {
            fireEvent.click(connect);
            await screen.findByText('Password is required.');
            expect(mocks.login).not.toHaveBeenCalled();
            fireEvent.change(password, { target: { value: 'fixture-interactive-password' } });
        }

        fireEvent.click(connect);
        await waitFor(() => expect(mocks.login).toHaveBeenCalledOnce());
        expect(mocks.login).toHaveBeenCalledWith(expect.objectContaining({ password: sameEndpoint ? 'fixture-vault-password' : 'fixture-interactive-password' }), expect.objectContaining({ baseUrl: 'https://two-market.example/api/v2' }));
    });

    it('clears 1.2.20 rows after connecting an existing account with a manually entered password', async () => {
        vi.stubGlobal('indexedDB', new IDBFactory());
        vi.stubGlobal('crypto', webcrypto);
        const scope = { brokerId: 'broker-two', serverUrl: 'https://two-market.example' };
        const previousScope = { ...scope, serverUrl: 'https://previous-market.example' };
        await savePreviousLogin(scope, '200009', 'previous-fixture');
        await savePreviousLogin(previousScope, '200009', 'previous-fixture');
        await savePreviousLogin(scope, '200008', 'other-account-fixture');
        mocks.login.mockResolvedValue({ access_token: 'fixture-access', account_login: 200009, broker_id: 'broker-two' });

        await renderDialog();
        await selectSecondBrokerAndContinue();
        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: '200009' } });
        await screen.findByText('Please re-enter your password once after this update.');
        const password = screen.getByLabelText('Existing account password');
        expect(password).toHaveValue('');
        expect(mocks.login).not.toHaveBeenCalled();
        fireEvent.change(password, { target: { value: 'manual-fixture' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

        await waitFor(() => expect(mocks.setAuthenticated).toHaveBeenCalledOnce());
        expect(mocks.login).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ password: 'manual-fixture' }), expect.any(Object));
        expect((await readVaultKeys()).filter(key => typeof key === 'string' && /^(?:direct-)?login:/.test(key)))
            .toEqual([legacyLoginKey(scope, '200008')]);
    });

    it.each(['unavailable', 'blocked'] as const)('publishes a manual Open Account connection when the vault is %s', async failure => {
        vi.stubGlobal('indexedDB', new IDBFactory());
        vi.stubGlobal('crypto', webcrypto);
        const open = vi.spyOn(indexedDB, 'open');
        mocks.login.mockImplementationOnce(async () => {
            open.mockClear().mockImplementation(() => failVaultOpen(failure));
            return { access_token: 'fixture-access', account_login: 200009, broker_id: 'broker-two' };
        });
        const onClose = await renderDialog();
        await selectSecondBrokerAndContinue();
        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: '200009' } });
        fireEvent.change(screen.getByLabelText('Existing account password'), { target: { value: 'manual-fixture' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
        await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        expect(mocks.setAuthenticated).toHaveBeenCalledOnce();
        expect(open).toHaveBeenCalledOnce();
    });

    it('clears the prior account credentials before publishing an access-only login without saving its password', async () => {
        vi.stubGlobal('crypto', webcrypto);
        vi.stubGlobal('indexedDB', new IDBFactory());
        const prepare = vi.spyOn(savedLogins, 'prepareSavedLoginWrite');
        const keys = ['auth_token', 'refresh_token', 'token_expires_at'];
        for (const key of keys) {
            localStorage.setItem(key, 'prior-account-' + key);
            sessionStorage.setItem(key, 'prior-session-' + key);
        }
        mocks.persistBrokerSessionDiscovery.mockImplementationOnce(() => {
            expect(keys.map(key => sessionStorage.getItem(key))).toEqual([null, null, null]);
            expect(localStorage.getItem('refresh_token')).toBeNull();
            expect(localStorage.getItem('token_expires_at')).toBeNull();
        });
        mocks.login.mockResolvedValue({
            access_token: 'next-account-token',
            account_login: 200009,
            broker_id: 'broker-two',
        });
        const onClose = await renderDialog();
        await selectSecondBrokerAndContinue();
        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: '200009' } });
        fireEvent.change(screen.getByLabelText('Existing account password'), { target: { value: 'runtime-secret' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

        await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        expect(mocks.setAuthTokens).toHaveBeenCalledWith('next-account-token', undefined, undefined);
        expect(mocks.setAuthenticated).toHaveBeenCalledWith(
            true, '200009', 'next-account-token', undefined, undefined, expect.objectContaining({ login: 200009 }),
        );
        expect(prepare).not.toHaveBeenCalled();
    });

    it.each([
        [undefined, "Broker 'broker-two' not found", 'Broker temporarily unavailable'],
        [401, "Broker 'broker-two' not found", 'Broker temporarily unavailable'],
        [undefined, 'Sign-in rejected by Second Desk Private-Live.', 'Sign-in rejected by Broker Two.'],
        [403, 'This account has been disabled', 'This account has been disabled'],
        [403, 'Trading account is no longer active', 'Trading account is no longer active'],
        [403, 'Account on broker-two is disabled; contact support.', 'Account on Broker Two is disabled; contact support.'],
        [undefined, 'Additional verification is required.', 'Additional verification is required.'],
    ])('shows safe existing-account feedback for status %s and %s', async (status, message, displayMessage) => {
        mocks.loadAppBrokerDirectory.mockResolvedValue([
            brokers[0],
            { ...brokers[1], lookup_alias: 'Second Desk Private-Live' },
        ]);
        const rejection = status === undefined
            ? new Error(message)
            : Object.assign(new Error(message), { status });
        mocks.login.mockRejectedValueOnce(rejection);

        const onClose = await renderDialog();
        await selectSecondBrokerAndContinue();
        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: '200009' } });
        fireEvent.change(screen.getByLabelText('Existing account password'), { target: { value: 'example-password' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

        expect(await screen.findByRole('alert')).toHaveTextContent(displayMessage);
        expect(screen.getByRole('dialog')).not.toHaveTextContent(/broker-two|Second Desk Private-Live/i);
        expect(mocks.login).toHaveBeenCalledWith(
            { username: '200009', password: 'example-password', broker_id: 'broker-two' },
            expect.objectContaining({ baseUrl: 'https://two-market.example/api/v2', skipDynamicUrl: true }),
        );
        expect(onClose).not.toHaveBeenCalled();
    });

    it('disables the real-account option without a broker onboarding contract instead of closing without effect', async () => {
        const onClose = vi.fn();
        await renderDialog(onClose);
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        const realOption = screen.getByRole('radio', { name: 'Real account' });
        expect(realOption).toBeDisabled();
        expect(screen.getByRole('note')).toHaveTextContent(/Real-account creation is not enabled for this broker configuration/i);
        // A disabled option cannot be chosen in a real browser. If a stale
        // real selection ever reaches Next anyway, the guard explains and
        // keeps the dialog open instead of closing without effect.
        fireEvent.click(realOption);
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        expect(screen.getByRole('alert')).toHaveTextContent(/Real-account creation is not enabled for this broker configuration/i);
        expect(screen.getByRole('radio', { name: 'Real account' })).toBeInTheDocument();
        expect(screen.queryByLabelText('First name')).not.toBeInTheDocument();
        expect(onClose).not.toHaveBeenCalled();
        expect(mocks.createAccount).not.toHaveBeenCalled();
        expect(mocks.login).not.toHaveBeenCalled();
    });

    it('validates demo identity and existing account credentials before any API call', async () => {
        await renderDialog();
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));

        expect(screen.getByRole('alert')).toHaveTextContent('First name and last name are required.');
        expect(mocks.createAccount).not.toHaveBeenCalled();

        cleanup();
        await renderDialog();
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));
        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: 'not-an-account' } });
        fireEvent.change(screen.getByLabelText('Existing account password'), { target: { value: 'secret' } });
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid positive account ID.');
        expect(mocks.login).not.toHaveBeenCalled();
    });

    it('hides demo and real account creation options once both demo and real accounts are created for the broker', async () => {
        mocks.savedAccounts = [
            { login: 200001, name: 'Real Trader', server: 'Broker One', brokerId: 'broker-one', accountType: 'real', isLive: true },
            { login: 200091, name: 'Demo Trader', server: 'Broker One', brokerId: 'broker-one', accountType: 'demo', isLive: false },
        ];
        await renderDialog();
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));

        expect(screen.queryByRole('radio', { name: 'Demo account' })).not.toBeInTheDocument();
        expect(screen.queryByRole('radio', { name: 'Real account' })).not.toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Existing account' })).toBeChecked();
        expect(screen.getByLabelText('Existing account ID')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument();
    });

    it('moves focus from Existing account ID to password on Enter without connecting, then connects on Enter in password', async () => {
        const onClose = vi.fn();
        mocks.login.mockResolvedValue({
            access_token: 'account-token',
            account_login: 200009,
            broker_id: 'broker-two',
        });
        await renderDialog(onClose);
        await selectSecondBrokerAndContinue();

        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        const loginInput = screen.getByLabelText('Existing account ID');
        const passwordInput = screen.getByLabelText('Existing account password');

        loginInput.focus();
        fireEvent.change(loginInput, { target: { value: '200009' } });
        fireEvent.keyDown(loginInput, { key: 'Enter', code: 'Enter' });

        expect(passwordInput).toHaveFocus();
        expect(mocks.login).not.toHaveBeenCalled();

        fireEvent.change(passwordInput, { target: { value: 'runtime-secret' } });
        fireEvent.keyDown(passwordInput, { key: 'Enter', code: 'Enter' });

        await waitFor(() => expect(mocks.login).toHaveBeenCalledTimes(1));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('drops the prefilled password when the account ID or broker selection changes', async () => {
        vi.stubGlobal('crypto', webcrypto);
        vi.stubGlobal('indexedDB', new IDBFactory());
        await saveLogin({ brokerId: 'broker-two', serverUrl: 'https://two-market.example' }, '200009', 'stored-fixture');
        await renderDialog();
        await selectSecondBrokerAndContinue();

        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        const login = screen.getByLabelText('Existing account ID');
        const password = screen.getByLabelText('Existing account password');
        fireEvent.change(login, { target: { value: '200009' } });
        await waitFor(() => expect(password).toHaveValue('stored-fixture'));
        fireEvent.change(login, { target: { value: '200010' } });
        expect(password).toHaveValue('');
        fireEvent.change(login, { target: { value: '200009' } });
        await waitFor(() => expect(password).toHaveValue('stored-fixture'));
        fireEvent.click(screen.getByRole('button', { name: /Broker Two/ }));
        fireEvent.click(screen.getByRole('button', { name: /Broker One/ }));
        expect(password).toHaveValue('');
        fireEvent.keyDown(password, { key: 'Enter', code: 'Enter' });
        expect(mocks.login).not.toHaveBeenCalled();
    });

    it('retries a failed desktop switch and status read on the next submission', async () => {
        vi.stubGlobal('indexedDB', new IDBFactory());
        vi.stubGlobal('crypto', webcrypto);
        const previousScope = { brokerId: 'broker-two', serverUrl: 'https://previous-market.example' };
        await savePreviousLogin(previousScope, '200009', 'previous-fixture');
        const oldKey = legacyLoginKey(previousScope, '200009');
        const runtime = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };
        const initialRoute = { broker_id: 'broker-one', tcp_addr: '192.0.2.1:4443', route_generation: '1' };
        const selectedRoute = { broker_id: 'broker-two', tcp_addr: '192.0.2.2:4443', route_generation: '2' };
        runtime.__RTX_RUNTIME_CONFIG__ = {
            BROKER_ID: initialRoute.broker_id, TCP_SERVER_ADDR: initialRoute.tcp_addr,
            TCP_ROUTE_GENERATION: initialRoute.route_generation,
        };
        window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
        const selected = { ...brokers[1], tcp_addr: selectedRoute.tcp_addr };
        mocks.loadAppBrokerDirectory.mockResolvedValue([brokers[0], selected]);
        mocks.login.mockResolvedValue({ access_token: 'retry-fixture-token', account_login: 200009, broker_id: 'broker-two' });
        const fetchSwitch = vi.fn().mockRejectedValueOnce(new TypeError('Switch unavailable'))
            .mockImplementation(async () => new Response(JSON.stringify(selectedRoute)));
        const fetchStatus = vi.fn().mockRejectedValueOnce(new TypeError('Status unavailable'))
            .mockImplementation(async () => new Response(JSON.stringify(initialRoute)));
        const discoveryFetch = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation((url, init) => {
            if (url === '/api/tcp-client/switch-broker') return fetchSwitch(init);
            if (url === '/api/tcp-client/status') return fetchStatus(init);
            return discoveryFetch(url, init);
        });
        try {
            const onClose = await renderDialog();
            await selectSecondBrokerAndContinue();
            fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
            fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: '200009' } });
            const password = screen.getByLabelText('Existing account password');
            fireEvent.change(password, { target: { value: 'typed-fixture' } });
            const submit = () => fireEvent.keyDown(password, { key: 'Enter', code: 'Enter' });

            submit();
            await screen.findByText('Could not connect to the selected broker.');
            expect(fetchSwitch).toHaveBeenCalledOnce();
            expect(fetchStatus).toHaveBeenCalledOnce();
            expect(desktopPipelineSuspended()).toBe(true);
            expect(onClose).not.toHaveBeenCalled();
            expect(await readVaultKeys()).toContain(oldKey);

            submit();
            await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
            expect(fetchStatus).toHaveBeenCalledTimes(2);
            expect(fetchStatus).toHaveBeenLastCalledWith(expect.objectContaining({ redirect: 'error', credentials: 'omit' }));
            expect(fetchSwitch).toHaveBeenCalledTimes(2);
            expect(mocks.login).toHaveBeenCalledTimes(2);
            expect(mocks.setAuthenticated).toHaveBeenCalledOnce();
            expect(await readVaultKeys()).not.toContain(oldKey);
        } finally {
            delete runtime.__RTX_RUNTIME_CONFIG__;
            window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
        }
    });

    it('does not persist a token or password when desktop login returns another broker', async () => {
        vi.stubGlobal('crypto', webcrypto);
        vi.stubGlobal('indexedDB', new IDBFactory());
        mocks.login.mockResolvedValue({ access_token: 'unexpected-token', account_login: 200009, broker_id: 'broker-one' });
        await renderDialog();
        await selectSecondBrokerAndContinue();
        fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
        fireEvent.change(screen.getByLabelText('Existing account ID'), { target: { value: '200009' } });
        const password = screen.getByLabelText('Existing account password');
        fireEvent.change(password, { target: { value: 'typed-fixture' } });
        fireEvent.keyDown(password, { key: 'Enter', code: 'Enter' });

        expect(await screen.findByText('Authentication failed')).toBeInTheDocument();
        expect(mocks.login).toHaveBeenCalledWith(expect.objectContaining({ broker_id: 'broker-two' }),
            expect.objectContaining({ persistSession: false }));
        expect(mocks.setAuthTokens).not.toHaveBeenCalled();
        expect(mocks.setAuthenticated).not.toHaveBeenCalled();
        expect(mocks.persistBrokerSessionDiscovery).not.toHaveBeenCalled();
        expect(await loadSavedLogin({ brokerId: 'broker-two', serverUrl: 'https://two-market.example' }, '200009')).toBeNull();
        expect(await loadSavedLogin({ brokerId: 'broker-one', serverUrl: 'https://one-market.example' }, '200009')).toBeNull();
        expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain('typed-fixture');
    });

    it('opens directly on Demo Account Details with the active broker pre-selected when forceDemoCreation is true', async () => {
        localStorage.setItem('broker_id', 'broker-two');
        mocks.createAccount.mockResolvedValue({
            login: 900123,
            broker_id: 'broker-two',
            balance: 10000,
            currency: 'USD',
            leverage: 100,
        });
        render(<OpenAccountDialog isOpen forceDemoCreation onClose={vi.fn()} />);

        await waitFor(() => expect(screen.getByText('Open an Account: Broker Two')).toBeInTheDocument());
        expect(screen.getByText('Demo Account Details')).toBeInTheDocument();
        expect(screen.getByLabelText('First name')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Back/ })).not.toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Ada' } });
        fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Lovelace' } });
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: /Next/ }));

        expect(screen.getByText('Demo Account Settings')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Back/ })).toBeInTheDocument();

        fireEvent.click(screen.getByLabelText('Accept account terms'));
        fireEvent.click(screen.getByRole('button', { name: 'Create Demo Account' }));

        await waitFor(() => expect(mocks.createAccount).toHaveBeenCalledTimes(1));
        expect(mocks.createAccount).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'Ada Lovelace', email: 'ada@example.com' }),
            { baseUrl: 'https://two-market.example/api/v2', skipDynamicUrl: true },
        );
        expect(await screen.findByText('Registration Complete')).toBeInTheDocument();
    });

    it('anchors the demo dialog directly beside the FileMenu right edge when anchorRef is provided', async () => {
        const originalInnerWidth = window.innerWidth;
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
        const anchorEl = document.createElement('div');
        anchorEl.getBoundingClientRect = () => ({
            left: 260,
            right: 528,
            top: 120,
            bottom: 700,
            width: 268,
            height: 580,
            x: 260,
            y: 120,
            toJSON: () => ({}),
        });
        const anchorRef = { current: anchorEl };
        try {
            render(<OpenAccountDialog isOpen forceDemoCreation anchorRef={anchorRef} onClose={vi.fn()} />);
            const backdrop = document.body.querySelector<HTMLElement>('.rtx-open-account-backdrop');
            expect(backdrop).not.toBeNull();
            expect(backdrop?.style.justifyContent).toBe('flex-start');
            expect(backdrop?.style.paddingLeft).toBe('528px');
        } finally {
            Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
        }
    });

    it('toggles visibility and copies the existing account password without closing or submitting', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });
        try {
            await renderDialog();
            await selectSecondBrokerAndContinue();

            fireEvent.click(screen.getByRole('radio', { name: 'Existing account' }));
            const passwordInput = screen.getByLabelText('Existing account password');
            const showButton = screen.getByRole('button', { name: 'Show password' });
            const copyButton = screen.getByRole('button', { name: 'Copy Password' });

            expect(passwordInput).toHaveClass('rtx-secret-input');
            expect(copyButton).toBeDisabled();

            fireEvent.change(passwordInput, { target: { value: 'ExistingPass1!' } });
            expect(copyButton).toBeEnabled();

            fireEvent.click(showButton);
            expect(passwordInput).not.toHaveClass('rtx-secret-input');
            expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');

            fireEvent.click(copyButton);
            await waitFor(() => expect(writeText).toHaveBeenCalledWith('ExistingPass1!'));
            await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
            expect(mocks.login).not.toHaveBeenCalled();
        } finally {
            if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
            else Reflect.deleteProperty(navigator, 'clipboard');
        }
    });
});
