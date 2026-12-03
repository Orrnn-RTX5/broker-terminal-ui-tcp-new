// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CompanyTab, DEFAULT_COMPANY_URL } from './CompanyTab';
import { BROKER_CHROME_EVENT } from '../../services/brokerPresentation';
import { useAppStore } from '../../store/useAppStore';

describe('CompanyTab', () => {
    afterEach(() => {
        cleanup();
        useAppStore.getState().reset();
    });

    it('renders the native broker company card with a safe external link and no cross-origin iframe', () => {
        const { container } = render(<CompanyTab />);
        expect(screen.getByTestId('company-tab')).toBeInTheDocument();
        expect(screen.queryByTestId('company-iframe')).toBeNull();
        expect(container.querySelector('iframe')).toBeNull();

        const card = screen.getByTestId('company-card');
        expect(card).toBeInTheDocument();
        expect(card).toHaveTextContent('orrnn.com');

        const externalLink = screen.getByTestId('company-external-link');
        expect(externalLink.tagName).toBe('A');
        expect(externalLink).toHaveAttribute('href', `${DEFAULT_COMPANY_URL}/`);
        expect(externalLink).toHaveAttribute('target', '_blank');
        expect(externalLink).toHaveAttribute('rel', 'noopener noreferrer');

        const toolbarLink = screen.getByTestId('company-toolbar-link');
        expect(toolbarLink).toHaveAttribute('href', `${DEFAULT_COMPANY_URL}/`);
        expect(toolbarLink).toHaveAttribute('target', '_blank');
        expect(toolbarLink).toHaveAttribute('rel', 'noopener noreferrer');
    });

    it('syncs session account info and refreshes broker chrome on Refresh click', () => {
        act(() => {
            useAppStore.setState({
                isAuthenticated: true,
                accountId: '9003',
                account: {
                    balance: 10000,
                    equity: 10000,
                    margin: 0,
                    freeMargin: 10000,
                    marginLevel: 0,
                    currency: 'USD',
                    leverage: 100,
                } as never,
            });
        });

        render(<CompanyTab />);
        expect(screen.getByTestId('company-card')).toHaveTextContent('Account #9003');
        expect(screen.getByTestId('company-card')).toHaveTextContent('USD · 1:100');

        fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
        act(() => {
            window.dispatchEvent(new CustomEvent(BROKER_CHROME_EVENT));
        });
        expect(screen.getByTestId('company-card')).toBeInTheDocument();
    });

    it('rejects unsafe or credential-bearing URLs and renders no iframe or external link', () => {
        for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'https://user:pass@orrnn.com', '']) {
            const view = render(<CompanyTab url={bad} />);
            expect(screen.queryByTestId('company-iframe'), bad).toBeNull();
            expect(view.container.querySelector('iframe'), bad).toBeNull();
            expect(screen.queryByTestId('company-external-link'), bad).toBeNull();
            expect(screen.getByRole('status'), bad).toHaveTextContent('Broker company information');
            view.unmount();
        }
    });
});
