import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markQuoteFeedActivity, clearQuoteFeedActivity } from '../store/quoteFeedActivity';

import { ModifyPositionDialog } from './ModifyPositionDialog';
import { commitBrokerAccountSessionScope } from '../services/brokerSession';
import {
    registerDailyChangePriceModes,
    resetDailyChangePriceModeRegistryForTests,
} from '../services/dailyChangePriceModeRegistry';

// Live feed quotes for these symbols are stamped as alive (the SL/TP local check needs a feed stamp).
beforeEach(() => {
    clearQuoteFeedActivity();
    markQuoteFeedActivity('BTCUSD', Date.now()); markQuoteFeedActivity('GBPUSD', Date.now());
});


const mocks = vi.hoisted(() => ({
    closePosition: vi.fn(),
    commitPartialPositionClose: vi.fn(),
    modifyPendingOrder: vi.fn(),
    modifyPosition: vi.fn(),
    placeMarketOrder: vi.fn(),
    setPositions: vi.fn(),
    positions: [] as unknown[],
    tick: {
        symbol: 'GBPUSD', bid: 1.33981, ask: 1.33983, spread: 2,
        timestamp: 1_797_341_377_000,
    },
}));

vi.mock('../store/useMarketDataStore', () => ({
    useCurrentTick: () => mocks.tick,
}));

vi.mock('../store/useAppStore', () => ({
    // Shared Market Watch tick source (useTick / resolveTickFromLookup).
    commitPartialPositionClose: mocks.commitPartialPositionClose,
    useTick: () => mocks.tick,
    resolveTickFromLookup: () => mocks.tick,
    useAppStore: {
        getState: () => ({
      ticks: mocks.tick ? { [mocks.tick.symbol]: mocks.tick } : {},
      tickLookup: {},
            positions: mocks.positions,
            setPositions: mocks.setPositions,
        }),
    },
}));

vi.mock('../services/api', () => ({
    default: {
        orders: {
            modifyPendingOrder: mocks.modifyPendingOrder,
            placeMarketOrder: mocks.placeMarketOrder,
        },
        positions: {
            closePosition: mocks.closePosition,
            modifyPosition: mocks.modifyPosition,
        },
    },
}));

const makePosition = (id = 165) => ({
    id,
    symbol: 'GBPUSD',
    side: 'BUY' as const,
    volume: 0.01,
    openPrice: 1.33981,
    sl: 0,
    tp: 0,
    comment: '',
});

describe('ModifyPositionDialog chart toolbar', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.positions = [];
        mocks.tick = {
            symbol: 'GBPUSD', bid: 1.33981, ask: 1.33983, spread: 2,
            timestamp: 1_797_341_377_000,
        };
        mocks.modifyPosition.mockResolvedValue(undefined);
        mocks.modifyPendingOrder.mockResolvedValue(undefined);
        mocks.placeMarketOrder.mockResolvedValue(undefined);
        mocks.closePosition.mockResolvedValue(undefined);
        commitBrokerAccountSessionScope({
            authenticated: true,
            accountId: '77',
            brokerId: 'broker-a',
            serverUrl: 'https://broker.example',
        });
        // Broker catalog precision for the fixture symbol (spec data, never the name table).
        resetDailyChangePriceModeRegistryForTests();
        registerDailyChangePriceModes([{ symbol: 'GBPUSD', digits: 5 }]);
    });

    afterEach(() => {
        cleanup();
        vi.useRealTimers();
        commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
        resetDailyChangePriceModeRegistryForTests();
    });

    it('commits only the opening ticket values on first open, ticket switch, and reopen', () => {
        const commits: Array<{ title: string; sl: string; tp: string; volume: string; comment: string }> = [];
        const recordCommit = () => {
            const dialog = document.querySelector('[role="dialog"]');
            if (!dialog) return;
            const value = (field: string) => dialog.querySelector<HTMLInputElement>(`input[id$="-${field}"]`)!.value;
            commits.push({
                title: document.getElementById(dialog.getAttribute('aria-labelledby')!)!.textContent!,
                sl: value('sl'), tp: value('tp'), volume: value('volume'), comment: value('comment'),
            });
        };
        const first = { ...makePosition(165), sl: 1.31, tp: 1.37, volume: 0.02, comment: 'First position' };
        const second = { ...makePosition(166), comment: 'Second position' };
        const renderDialog = (position: typeof first, isOpen = true) => (
            <Profiler id="modify-dialog" onRender={recordCommit}>
                <ModifyPositionDialog isOpen={isOpen} onClose={vi.fn()} position={position} />
            </Profiler>
        );
        const { rerender } = render(renderDialog(first));
        expect(commits[0]).toEqual({
            title: expect.stringContaining('#165'), sl: '1.31000', tp: '1.37000', volume: '0.02', comment: 'First position',
        });
        commits.length = 0;
        rerender(renderDialog(second));
        expect(commits.length).toBeGreaterThan(0);
        // Empty SL/TP seed to the valid side of the live quote (BUY GBPUSD
        // bid 1.33981, 5 digits, default 5pt standoff), never '0.00'.
        expect(commits.every(commit => commit.title.includes('#166') && commit.sl === '1.33976' && commit.tp === '1.33986'
            && commit.volume === '0.01' && commit.comment === 'Second position')).toBe(true);

        fireEvent.change(screen.getByLabelText(/stop loss:$/i), { target: { value: '1.28' } });
        rerender(renderDialog(second, false));
        commits.length = 0;
        rerender(renderDialog({ ...second, sl: 1.32, tp: 1.38 }));
        expect(commits[0]).toEqual({
            title: expect.stringContaining('#166'), sl: '1.32000', tp: '1.38000', volume: '0.01', comment: 'Second position',
        });
        expect(mocks.modifyPosition).not.toHaveBeenCalled();
    });

    it('preserves an edited draft when quotes and the same position object refresh', async () => {
        const position = { ...makePosition(167), sl: 1.31, tp: 1.37, comment: 'Original' };
        const { rerender } = render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);
        fireEvent.change(screen.getByLabelText(/stop loss:$/i), { target: { value: '1.30' } });
        fireEvent.change(screen.getByLabelText(/comment/i), { target: { value: 'My draft' } });
        mocks.tick = { ...mocks.tick, bid: 1.34, ask: 1.34002, timestamp: mocks.tick.timestamp + 1_000 };
        rerender(<ModifyPositionDialog isOpen onClose={vi.fn()} position={{ ...position }} />);
        expect(screen.getByLabelText(/stop loss:$/i)).toHaveValue(1.3);
        expect(screen.getByLabelText(/take profit:$/i)).toHaveValue(1.37);
        expect(screen.getByLabelText(/comment/i)).toHaveValue('My draft');
        fireEvent.click(screen.getByRole('button', { name: 'Buy by Market' }));
        await waitFor(() => expect(mocks.placeMarketOrder).toHaveBeenCalledWith(
            expect.objectContaining({ symbol: 'GBPUSD', side: 'BUY', price_sl: 1.3, price_tp: 1.37, comment: 'My draft' }),
            expect.anything(),
        ));
    });

    it('does not close or move focus when Escape/Tab belongs to a newer local dialog', async () => {
        const onClose = vi.fn();
        render(<ModifyPositionDialog isOpen onClose={onClose} position={{
            id: 164, symbol: 'GBPUSD', side: 'BUY', volume: 0.01,
            openPrice: 1.33981, sl: 0, tp: 0, comment: '',
        }} />);
        const dialog = screen.getByRole('dialog');
        await waitFor(() => expect(dialog).toHaveFocus());
        const help = document.createElement('div'); help.setAttribute('role', 'dialog'); help.dataset.shortcutScope = 'local';
        const button = document.createElement('button'); help.append(button); document.body.append(help); button.focus();
        const local = vi.fn(); help.addEventListener('keydown', local);
        try {
            fireEvent.keyDown(button, { key: 'Escape', cancelable: true });
            fireEvent.keyDown(button, { key: 'Tab', shiftKey: true, cancelable: true });
            expect(local).toHaveBeenCalledTimes(2);
            expect(button).toHaveFocus(); expect(onClose).not.toHaveBeenCalled();
        } finally { help.remove(); }
        dialog.focus(); fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledOnce();
        expect(mocks.closePosition).not.toHaveBeenCalled();
        expect(mocks.modifyPosition).not.toHaveBeenCalled();
        expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
    });

    it('hides and restores the mini chart from the chart toolbar button', async () => {
        const user = userEvent.setup();

        render(
            <ModifyPositionDialog
                isOpen
                onClose={vi.fn()}
                position={{
                    id: 164,
                    symbol: 'GBPUSD',
                    side: 'BUY',
                    volume: 0.01,
                    openPrice: 1.33981,
                    sl: 1.34004,
                    tp: 1.33931,
                    comment: '',
                }}
            />
        );

        expect(screen.getByRole('img', { name: /gbpusd bid and ask tick chart/i })).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Hide chart' }));
        expect(screen.queryByRole('img', { name: /gbpusd bid and ask tick chart/i })).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Show chart' }));
        expect(screen.getByRole('img', { name: /gbpusd bid and ask tick chart/i })).toBeInTheDocument();
    });

    it('opens and closes the embedded market depth ladder from the first toolbar button', async () => {
        const user = userEvent.setup();

        render(
            <ModifyPositionDialog
                isOpen
                onClose={vi.fn()}
                position={{
                    id: 164,
                    symbol: 'GBPUSD',
                    side: 'BUY',
                    volume: 0.01,
                    openPrice: 1.33981,
                    sl: 1.34004,
                    tp: 1.33931,
                    comment: '',
                }}
            />
        );

        expect(screen.queryByRole('region', { name: /gbpusd market depth/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Pointer' })).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Show market depth' }));
        const depthRegion = screen.getByRole('region', { name: /gbpusd market depth/i });
        expect(depthRegion).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toHaveClass('rtx-modify-dialog--with-depth');
        expect(screen.getByText('Volume')).toBeInTheDocument();
        expect(screen.getByText('Price')).toBeInTheDocument();
        expect(screen.getByText('Trade')).toBeInTheDocument();
        expect(depthRegion.querySelectorAll('.rtx-modify-depth-empty')).toHaveLength(0);

        await user.click(screen.getByRole('button', { name: 'Hide market depth' }));
        expect(screen.queryByRole('region', { name: /gbpusd market depth/i })).not.toBeInTheDocument();
        expect(screen.getByRole('dialog')).toHaveClass('rtx-modify-dialog--standard');
    });

    it('sends typed comments when placing a market order from the position dialog', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();

        render(
            <ModifyPositionDialog
                isOpen
                onClose={onClose}
                position={{
                    id: 165,
                    symbol: 'GBPUSD',
                    side: 'BUY',
                    volume: 0.01,
                    openPrice: 1.33981,
                    sl: 0,
                    tp: 0,
                    comment: '',
                }}
            />
        );

        await user.type(screen.getByLabelText(/comment/i), 'hiiii');
        await user.click(screen.getByRole('button', { name: 'Buy by Market' }));

        await waitFor(() => {
            expect(mocks.placeMarketOrder).toHaveBeenCalledWith(expect.objectContaining({
                symbol: 'GBPUSD',
                side: 'BUY',
                comment: 'hiiii',
            }), expect.anything());
        });
        await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    });

    it('blocks submission after the dialog trading scope becomes stale', () => {
        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={makePosition(168)} />);

        act(() => commitBrokerAccountSessionScope({
            authenticated: true,
            accountId: '88',
            brokerId: 'broker-a',
            serverUrl: 'https://broker.example',
        }));
        fireEvent.click(screen.getByRole('button', { name: 'Buy by Market' }));

        expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
        expect(mocks.setPositions).not.toHaveBeenCalled();
        expect(screen.getByText('Trading session changed. Reopen the position and try again.')).toBeInTheDocument();
    });

    it('renders Modify # submit button alongside Sell/Buy by Market while omitting Close # and broker stops notice for positions', () => {
        const { rerender } = render(
            <ModifyPositionDialog
                isOpen
                onClose={vi.fn()}
                position={makePosition(171)}
            />
        );

        expect(screen.getByRole('button', { name: /modify #171/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /close #171 buy .* by market/i })).not.toBeInTheDocument();
        expect(screen.queryByText(/Stops processing is performed on the broker side\./i)).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Sell by Market' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Buy by Market' })).toBeInTheDocument();
        expect(screen.getByText('BUY')).toHaveClass('rtx-modify-badge-side');
        expect(screen.queryByText(/GBPUSD @/i)).not.toBeInTheDocument();

        rerender(
            <ModifyPositionDialog
                isOpen
                kind="pending-order"
                onClose={vi.fn()}
                position={makePosition(171)}
            />
        );
        expect(screen.getByRole('button', { name: /modify #171/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Sell by Market' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Buy by Market' })).not.toBeInTheDocument();
    });

    it('submits SL, TP, and comment edits via modifyPosition when clicking Modify # on an open position', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const position = { ...makePosition(172), sl: 1.31, tp: 1.37, comment: 'Initial' };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={onClose} position={position} />);

        const slInput = screen.getByLabelText(/stop loss:$/i);
        const tpInput = screen.getByLabelText(/take profit:$/i);
        const commentInput = screen.getByLabelText(/comment/i);

        await user.clear(slInput);
        await user.type(slInput, '1.32000');
        await user.clear(tpInput);
        await user.type(tpInput, '1.38000');
        await user.clear(commentInput);
        await user.type(commentInput, 'Tightened SL/TP');

        await user.click(screen.getByRole('button', { name: /modify #172/i }));

        await waitFor(() => {
            expect(mocks.modifyPosition).toHaveBeenCalledWith(172, {
                price_sl: 1.32,
                price_tp: 1.38,
                comment: 'Tightened SL/TP',
            });
        });
        expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
        expect(mocks.setPositions).toHaveBeenCalled();
        await waitFor(() => expect(screen.getByText('Position modified successfully')).toBeInTheDocument());
    });

    it('ignores a market order acknowledgement that resolves after the trading scope changes', async () => {
        let resolveOrder: (() => void) | null = null;
        const pendingOrder = new Promise<void>(resolve => { resolveOrder = resolve; });
        const position = makePosition(169);
        mocks.positions = [position];
        mocks.placeMarketOrder.mockReturnValueOnce(pendingOrder);
        const onClose = vi.fn();
        const forceRefresh = vi.fn();
        window.addEventListener('rtx:force-refresh-positions', forceRefresh);

        try {
            render(<ModifyPositionDialog isOpen onClose={onClose} position={position} />);
            fireEvent.click(screen.getByRole('button', { name: 'Buy by Market' }));
            expect(mocks.placeMarketOrder).toHaveBeenCalledOnce();

            act(() => commitBrokerAccountSessionScope({
                authenticated: true,
                accountId: '88',
                brokerId: 'broker-a',
                serverUrl: 'https://broker.example',
            }));
            await act(async () => {
                resolveOrder?.();
                await pendingOrder;
            });

            expect(mocks.setPositions).not.toHaveBeenCalled();
            expect(forceRefresh).not.toHaveBeenCalled();
            expect(onClose).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener('rtx:force-refresh-positions', forceRefresh);
        }
    });

    it('cancels the delayed saved close when the trading scope changes', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const onClose = vi.fn();
        const position = makePosition(170);
        mocks.positions = [position];
        render(<ModifyPositionDialog isOpen onClose={onClose} position={position} />);
        act(() => vi.runOnlyPendingTimers());

        fireEvent.click(screen.getByRole('button', { name: 'Buy by Market' }));
        await act(async () => {
            await Promise.resolve();
        });
        // Moving focus makes jsdom fire `selectionchange` from its own 0ms
        // setTimeout; drain it so only the dialog's delayed close is counted.
        act(() => vi.advanceTimersByTime(0));
        expect(vi.getTimerCount()).toBe(1);

        act(() => commitBrokerAccountSessionScope({
            authenticated: true,
            accountId: '88',
            brokerId: 'broker-a',
            serverUrl: 'https://broker.example',
        }));
        act(() => vi.advanceTimersByTime(0));
        expect(vi.getTimerCount()).toBe(0);
        act(() => vi.advanceTimersByTime(600));
        expect(onClose).not.toHaveBeenCalled();
    });

    it.each([
        { label: /stop loss:$/i, value: '1.32', expected: { price_sl: 1.32 } },
        { label: /take profit:$/i, value: '1.38', expected: { price_tp: 1.38 } },
        { label: /stop loss:$/i, value: '0', expected: { price_sl: 0 } },
        { label: /take profit:$/i, value: '0', expected: { price_tp: 0 } },
    ])('sends the edited level for pending order modification: $expected', async ({ label, value, expected }) => {
        const user = userEvent.setup();
        const position = {
            id: 166, symbol: 'GBPUSD', side: 'BUY' as const, volume: 0.01,
            openPrice: 1.34, sl: 1.31, tp: 1.37, comment: '',
            price_sl: 1.31, price_tp: 1.37,
            stopLoss: 1.31, stop_loss: 1.31, takeProfit: 1.37, take_profit: 1.37,
        };
        mocks.positions = [position];
        render(<ModifyPositionDialog isOpen kind="pending-order" onClose={vi.fn()} position={position} />);
        const input = screen.getByLabelText(label);
        await user.clear(input);
        await user.type(input, value);
        await user.click(screen.getByRole('button', { name: /modify #166/i }));
        await waitFor(() => expect(mocks.modifyPendingOrder).toHaveBeenCalledWith(166, expect.objectContaining(expected)));
    });

    it('does not render a minimum points distance notice and renders enhanced left chart elements', () => {
        render(
            <ModifyPositionDialog
                isOpen
                onClose={vi.fn()}
                position={{
                    id: 167,
                    symbol: 'BTCUSD',
                    side: 'BUY',
                    volume: 0.01,
                    openPrice: 85981.44,
                    sl: 0,
                    tp: 0,
                    comment: '',
                }}
            />
        );

        // Requirement 1 (owner ruling): no minimum-distance hint. The gateway
        // checks side + grid only, so no "at least N points" notice is shown.
        expect(screen.queryByText(/must differ from market price by at least/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/at least \d+ points/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/Stops processing is performed on the broker side\./i)).not.toBeInTheDocument();

        // Requirement 2: Left side chart elements (redundant header strip & zoom controls omitted)
        expect(screen.queryByText('TICK')).not.toBeInTheDocument();
        expect(screen.getByRole('img', { name: /btcusd bid and ask tick chart/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Zoom in' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Zoom out' })).not.toBeInTheDocument();
        expect(screen.queryByText('1.00x')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Fit chart' })).toBeInTheDocument();
    });

    it('supports switching Type to Close Position, validates volume <= position.volume, and passes partial volume to onClosePosition (BUG-0088)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const onClosePosition = vi.fn().mockResolvedValue(true);
        const position = { ...makePosition(168), volume: 0.15 };
        mocks.positions = [position];

        render(
            <ModifyPositionDialog
                isOpen
                onClose={onClose}
                onClosePosition={onClosePosition}
                position={position}
            />
        );

        const typeSelect = screen.getByLabelText(/Type:/i) as HTMLSelectElement;
        expect(typeSelect.value).toBe('modify');
        await user.selectOptions(typeSelect, 'close');

        const closeBtn = screen.getByRole('button', { name: /Close #168 buy 0\.15 GBPUSD/i });
        expect(closeBtn).toBeEnabled();

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        // Over-volume shows error and blocks close
        await user.clear(volInput);
        await user.type(volInput, '0.20');
        expect(screen.getByText(/cannot exceed position volume/i)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Close #168 buy 0\.20 GBPUSD/i })).toBeDisabled();

        // Off-step volume shows step error and blocks close
        await user.clear(volInput);
        await user.type(volInput, '0.055');
        expect(screen.getByText(/must be a multiple of/i)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Close #168 buy 0\.06 GBPUSD/i })).toBeDisabled();

        // Valid partial close volume calls onClosePosition(168, 0.05) and closes dialog
        await user.clear(volInput);
        await user.type(volInput, '0.05');
        const partialCloseBtn = screen.getByRole('button', { name: /Close #168 buy 0\.05 GBPUSD/i });
        expect(partialCloseBtn).toBeEnabled();
        await user.click(partialCloseBtn);

        await waitFor(() => expect(onClosePosition).toHaveBeenCalledWith(168, 0.05));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('invokes full close with undefined volume when initialMode="close" uses full position volume', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const onClosePosition = vi.fn().mockResolvedValue(true);
        const position = { ...makePosition(169), volume: 0.10 };
        mocks.positions = [position];

        render(
            <ModifyPositionDialog
                isOpen
                initialMode="close"
                onClose={onClose}
                onClosePosition={onClosePosition}
                position={position}
            />
        );

        const closeBtn = screen.getByRole('button', { name: /Close #169 buy 0\.10 GBPUSD/i });
        await user.click(closeBtn);

        await waitFor(() => expect(onClosePosition).toHaveBeenCalledWith(169, undefined));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('allows editing Volume in Modify Position mode, preserves valid volume into Switch to Partial Close, and clamps over-volume on switch', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const onClosePosition = vi.fn().mockResolvedValue(true);
        const position = { ...makePosition(176), volume: 0.10, sl: 1.31, tp: 1.37 };
        mocks.positions = [position];

        render(
            <ModifyPositionDialog
                isOpen
                onClose={onClose}
                onClosePosition={onClosePosition}
                position={position}
            />
        );

        const typeSelect = screen.getByLabelText(/Type:/i) as HTMLSelectElement;
        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        const incBtn = screen.getByRole('button', { name: 'Increase volume' });
        const decBtn = screen.getByRole('button', { name: 'Decrease volume' });

        expect(typeSelect.value).toBe('modify');
        expect(volInput).not.toHaveAttribute('readonly');
        expect(volInput.value).toBe('0.10');
        expect(incBtn).toBeEnabled();
        expect(decBtn).toBeEnabled();

        // Stepper works in Modify Position mode and enables Modify # for volume changes
        await user.click(incBtn);
        expect(volInput.value).toBe('0.11');
        expect(screen.getByRole('button', { name: /modify #176 buy 0\.11 gbpusd/i })).toBeEnabled();
        expect(screen.getByText('+0.01')).toBeInTheDocument();

        // Stepping back to the original position volume disables Modify # again
        await user.click(decBtn);
        expect(volInput.value).toBe('0.10');
        expect(screen.getByRole('button', { name: /modify #176/i })).toBeDisabled();

        // Step above position.volume again, then switching to Partial Close clamps to position.volume
        await user.click(incBtn);
        expect(volInput.value).toBe('0.11');
        await user.click(screen.getByRole('button', { name: 'Switch to Partial Close' }));
        expect(typeSelect.value).toBe('close');
        expect(volInput.value).toBe('0.10');

        // Switch back to Modify Position, type 0.05, and click Switch to Partial Close -> preserves 0.05
        await user.selectOptions(typeSelect, 'modify');
        expect(volInput).not.toHaveAttribute('readonly');
        await user.clear(volInput);
        await user.type(volInput, '0.05');
        await user.click(screen.getByRole('button', { name: 'Switch to Partial Close' }));
        expect(typeSelect.value).toBe('close');
        expect(volInput.value).toBe('0.05');

        await user.click(screen.getByRole('button', { name: /Close #176 buy 0\.05 GBPUSD/i }));
        await waitFor(() => expect(onClosePosition).toHaveBeenCalledWith(176, 0.05));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('submits the edited Volume from Modify Position mode on Sell/Buy by Market and keeps Volume read-only for pending orders', async () => {
        const user = userEvent.setup();
        const position = { ...makePosition(177), volume: 0.10 };
        mocks.positions = [position];

        const { rerender } = render(
            <ModifyPositionDialog
                isOpen
                onClose={vi.fn()}
                position={position}
            />
        );

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        await user.clear(volInput);
        await user.type(volInput, '0.25');
        await user.click(screen.getByRole('button', { name: 'Buy by Market' }));

        await waitFor(() => {
            expect(mocks.placeMarketOrder).toHaveBeenCalledWith(
                expect.objectContaining({ symbol: 'GBPUSD', side: 'BUY', volume: 0.25 }),
                expect.anything(),
            );
        });

        rerender(
            <ModifyPositionDialog
                isOpen
                kind="pending-order"
                onClose={vi.fn()}
                position={position}
            />
        );

        const pendingVolInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        expect(pendingVolInput).toHaveAttribute('readonly');
        expect(screen.getByRole('button', { name: 'Increase volume' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Decrease volume' })).toBeDisabled();
    });

    it('enables Modify # immediately when opening a position with unset SL/TP and submits seeded levels accurately', async () => {
        const user = userEvent.setup();
        const position = { ...makePosition(178), sl: 0, tp: 0, comment: '' };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);

        const modifyBtn = screen.getByRole('button', { name: /modify #178/i });
        const slInput = screen.getByLabelText(/stop loss:$/i) as HTMLInputElement;
        const tpInput = screen.getByLabelText(/take profit:$/i) as HTMLInputElement;

        // Seeded SL (1.33976) and TP (1.33986) differ from position's actual 0/0, so Modify # is enabled
        expect(slInput.value).toBe('1.33976');
        expect(tpInput.value).toBe('1.33986');
        expect(modifyBtn).toBeEnabled();

        // Clearing both back to empty (matching actual 0/0) disables Modify #
        await user.clear(slInput);
        await user.clear(tpInput);
        expect(modifyBtn).toBeDisabled();

        // Setting only SL enables Modify # and sends only price_sl (not price_tp)
        await user.type(slInput, '1.33900');
        expect(modifyBtn).toBeEnabled();
        await user.click(modifyBtn);

        await waitFor(() => {
            expect(mocks.modifyPosition).toHaveBeenCalledWith(178, {
                price_sl: 1.339,
                comment: '',
            });
        });
    });

    it('submits both seeded SL and TP directly when clicking Modify # without extra edits', async () => {
        const user = userEvent.setup();
        const position = { ...makePosition(179), sl: 0, tp: 0, comment: '' };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);

        const modifyBtn = screen.getByRole('button', { name: /modify #179/i });
        expect(modifyBtn).toBeEnabled();

        await user.click(modifyBtn);

        await waitFor(() => {
            expect(mocks.modifyPosition).toHaveBeenCalledWith(179, {
                price_sl: 1.33976,
                price_tp: 1.33986,
                comment: '',
            });
        });
        expect(mocks.setPositions).toHaveBeenCalled();
        await waitFor(() => expect(screen.getByText('Position modified successfully')).toBeInTheDocument());
    });

    it('rejects negative SL/TP inputs instead of coercing -1.05 to 0 and omits SL/TP points inputs', async () => {
        const position = { ...makePosition(170), sl: 1.31, tp: 1.37 };
        mocks.positions = [position];
        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);

        const slInput = screen.getByLabelText(/stop loss:$/i) as HTMLInputElement;
        const tpInput = screen.getByLabelText(/take profit:$/i) as HTMLInputElement;

        expect(slInput.min).toBe('0');
        expect(tpInput.min).toBe('0');
        expect(screen.queryByLabelText(/stop loss points/i)).not.toBeInTheDocument();
        expect(screen.queryByLabelText(/take profit points/i)).not.toBeInTheDocument();

        // Typing negative SL must mark invalid and block Modify without sending price_sl: 0
        fireEvent.change(slInput, { target: { value: '-1.05' } });
        expect(slInput.getAttribute('aria-invalid')).toBe('true');
        fireEvent.click(screen.getByRole('button', { name: /modify #170/i }));
        await waitFor(() => expect(screen.getByText('Stop Loss cannot be negative')).toBeInTheDocument());
        expect(mocks.modifyPosition).not.toHaveBeenCalled();

        // Market order must also refuse negative TP instead of dropping it to undefined/0
        fireEvent.change(slInput, { target: { value: '1.31000' } });
        fireEvent.change(tpInput, { target: { value: '-1.05' } });
        fireEvent.click(screen.getByRole('button', { name: 'Buy by Market' }));
        await waitFor(() => expect(screen.getByText('Take Profit cannot be negative')).toBeInTheDocument());
        expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
    });

    it('resets in-flight submitting and feedback state on account switch or logout', async () => {
        let resolveModify: (() => void) | null = null;
        mocks.modifyPosition.mockReturnValueOnce(new Promise<void>((resolve) => {
            resolveModify = resolve;
        }));
        const position = { ...makePosition(175), sl: 1.31, tp: 1.37 };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);
        fireEvent.change(screen.getByLabelText(/stop loss:$/i), { target: { value: '1.32000' } });

        const submitBtn = screen.getByRole('button', { name: /modify #175/i });
        fireEvent.click(submitBtn);
        expect(screen.getByRole('button', { name: /processing\.\.\./i })).toBeDisabled();

        act(() => commitBrokerAccountSessionScope({
            authenticated: true,
            accountId: '88',
            brokerId: 'broker-a',
            serverUrl: 'https://broker.example',
        }));

        await waitFor(() => {
            expect(screen.getByRole('button', { name: /modify #175/i })).toBeEnabled();
        });
        expect(screen.queryByText('Position modified successfully')).not.toBeInTheDocument();

        await act(async () => {
            resolveModify?.();
            await Promise.resolve();
        });
        expect(screen.queryByText('Position modified successfully')).not.toBeInTheDocument();
    });

    it('enforces 31-character comment limit on ModifyPositionDialog input and payload (BUG-0136)', async () => {
        mocks.modifyPosition.mockResolvedValueOnce(undefined);
        const position = { ...makePosition(176), sl: 1.31, tp: 1.37 };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);
        const commentInput = screen.getByLabelText(/comment/i) as HTMLInputElement;
        expect(commentInput.maxLength).toBe(31);
        fireEvent.change(commentInput, { target: { value: '1234567890123456789012345678901234567890' } });
        expect(commentInput.value).toBe('1234567890123456789012345678901');

        fireEvent.click(screen.getByRole('button', { name: /modify #176/i }));
        await waitFor(() => expect(mocks.modifyPosition).toHaveBeenCalled());
        expect(mocks.modifyPosition).toHaveBeenCalledWith(
            176,
            expect.objectContaining({ comment: '1234567890123456789012345678901' }),
        );
    });

    it('reduces position lot size (e.g. 1.00 -> 0.50) via Modify Position with or without SL/TP edits', async () => {
        const user = userEvent.setup();
        const onClosePosition = vi.fn().mockResolvedValue(true);
        const position = { ...makePosition(180), volume: 1.0, sl: 1.31, tp: 1.37, comment: '' };
        mocks.positions = [position];

        render(
            <ModifyPositionDialog
                isOpen
                onClose={vi.fn()}
                onClosePosition={onClosePosition}
                position={position}
            />,
        );

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        const slInput = screen.getByLabelText(/stop loss:$/i) as HTMLInputElement;
        const tpInput = screen.getByLabelText(/take profit:$/i) as HTMLInputElement;

        // Reduce 1.00 -> 0.50 AND update SL/TP
        await user.clear(volInput);
        await user.type(volInput, '0.50');
        expect(screen.getByText('-0.50')).toBeInTheDocument();

        await user.clear(slInput);
        await user.type(slInput, '1.32000');
        await user.clear(tpInput);
        await user.type(tpInput, '1.38000');

        const modifyBtn = screen.getByRole('button', { name: /modify #180 buy 0\.50 gbpusd/i });
        expect(modifyBtn).toBeEnabled();
        await user.click(modifyBtn);

        await waitFor(() => {
            expect(mocks.modifyPosition).toHaveBeenCalledWith(180, {
                price_sl: 1.32,
                price_tp: 1.38,
                comment: '',
            });
            expect(onClosePosition).toHaveBeenCalledWith(180, 0.5);
        });
        expect(mocks.modifyPosition.mock.invocationCallOrder[0]).toBeLessThan(
            onClosePosition.mock.invocationCallOrder[0],
        );
        expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.getByText('Position modified successfully')).toBeInTheDocument());
    });

    it('reduces position lot size via direct closePosition fallback when onClosePosition is omitted and SL/TP are unchanged', async () => {
        const user = userEvent.setup();
        mocks.closePosition.mockResolvedValueOnce({ status: 'partial_closed', closed_volume: 0.4 });
        const position = { ...makePosition(181), volume: 1.0, sl: 1.31, tp: 1.37, comment: '' };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        await user.clear(volInput);
        await user.type(volInput, '0.60');
        expect(screen.getByText('-0.40')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: /modify #181 buy 0\.60 gbpusd/i }));

        await waitFor(() => expect(mocks.closePosition).toHaveBeenCalledWith(181, 0.4));
        expect(mocks.modifyPosition).not.toHaveBeenCalled();
        expect(mocks.commitPartialPositionClose).toHaveBeenCalledWith(181, 0.6);
        await waitFor(() => expect(screen.getByText('Position modified successfully')).toBeInTheDocument());
    });

    it('increases position lot size (e.g. 1.00 -> 1.30) via Modify Position and applies SL/TP on both existing and added volume', async () => {
        const user = userEvent.setup();
        const position = { ...makePosition(182), volume: 1.0, sl: 1.31, tp: 1.37, comment: 'Core' };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        const slInput = screen.getByLabelText(/stop loss:$/i) as HTMLInputElement;
        const tpInput = screen.getByLabelText(/take profit:$/i) as HTMLInputElement;

        await user.clear(volInput);
        await user.type(volInput, '1.30');
        expect(screen.getByText('+0.30')).toBeInTheDocument();

        await user.clear(slInput);
        await user.type(slInput, '1.32500');
        await user.clear(tpInput);
        await user.type(tpInput, '1.38500');

        const modifyBtn = screen.getByRole('button', { name: /modify #182 buy 1\.30 gbpusd/i });
        expect(modifyBtn).toBeEnabled();
        await user.click(modifyBtn);

        await waitFor(() => {
            expect(mocks.modifyPosition).toHaveBeenCalledWith(182, {
                price_sl: 1.325,
                price_tp: 1.385,
                comment: 'Core',
            });
            expect(mocks.placeMarketOrder).toHaveBeenCalledWith(
                expect.objectContaining({
                    symbol: 'GBPUSD',
                    side: 'BUY',
                    volume: 0.3,
                    price_sl: 1.325,
                    price_tp: 1.385,
                    comment: 'Core',
                }),
                expect.anything(),
            );
        });
        expect(mocks.modifyPosition.mock.invocationCallOrder[0]).toBeLessThan(
            mocks.placeMarketOrder.mock.invocationCallOrder[0],
        );
        expect(mocks.closePosition).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.getByText('Position modified successfully')).toBeInTheDocument());
    });

    it('increases position lot size only without redundant modifyPosition call while carrying existing SL/TP', async () => {
        const user = userEvent.setup();
        const position = { ...makePosition(183), side: 'SELL' as const, volume: 1.0, sl: 1.36, tp: 1.31, comment: '' };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        await user.clear(volInput);
        await user.type(volInput, '1.50');

        await user.click(screen.getByRole('button', { name: /modify #183 sell 1\.50 gbpusd/i }));

        await waitFor(() => {
            expect(mocks.placeMarketOrder).toHaveBeenCalledWith(
                expect.objectContaining({
                    symbol: 'GBPUSD',
                    side: 'SELL',
                    volume: 0.5,
                    price_sl: 1.36,
                    price_tp: 1.31,
                }),
                expect.anything(),
            );
        });
        expect(mocks.modifyPosition).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.getByText('Position modified successfully')).toBeInTheDocument());
    });

    it('does not execute partial close or volume addition when modifyPosition fails first', async () => {
        const user = userEvent.setup();
        const onClosePosition = vi.fn().mockResolvedValue(true);
        mocks.modifyPosition.mockRejectedValueOnce(new Error('Invalid stops from broker'));
        const position = { ...makePosition(184), volume: 1.0, sl: 1.31, tp: 1.37 };
        mocks.positions = [position];

        render(
            <ModifyPositionDialog
                isOpen
                onClose={vi.fn()}
                onClosePosition={onClosePosition}
                position={position}
            />,
        );

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        const slInput = screen.getByLabelText(/stop loss:$/i) as HTMLInputElement;
        await user.clear(volInput);
        await user.type(volInput, '0.50');
        await user.clear(slInput);
        await user.type(slInput, '1.32000');

        await user.click(screen.getByRole('button', { name: /modify #184/i }));

        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/invalid stops from broker/i));
        expect(onClosePosition).not.toHaveBeenCalled();
        expect(mocks.closePosition).not.toHaveBeenCalled();
        expect(mocks.placeMarketOrder).not.toHaveBeenCalled();
    });

    it('reports partial failure clearly and avoids resending saved SL/TP on retry when volume increase fails', async () => {
        const user = userEvent.setup();
        mocks.modifyPosition.mockResolvedValueOnce(undefined);
        mocks.placeMarketOrder
            .mockRejectedValueOnce(new Error('Insufficient margin'))
            .mockResolvedValueOnce(undefined);
        const position = { ...makePosition(185), volume: 1.0, sl: 1.31, tp: 1.37 };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        const slInput = screen.getByLabelText(/stop loss:$/i) as HTMLInputElement;
        await user.clear(volInput);
        await user.type(volInput, '1.30');
        await user.clear(slInput);
        await user.type(slInput, '1.32000');

        await user.click(screen.getByRole('button', { name: /modify #185/i }));
        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent(
                /SL\/TP updated, but failed to increase position volume:.*Insufficient margin/i,
            );
        });
        expect(mocks.modifyPosition).toHaveBeenCalledTimes(1);

        // Retry with smaller increase 1.10 -> should NOT resend modifyPosition
        await user.clear(volInput);
        await user.type(volInput, '1.10');
        await user.click(screen.getByRole('button', { name: /modify #185 buy 1\.10 gbpusd/i }));

        await waitFor(() => expect(mocks.placeMarketOrder).toHaveBeenCalledTimes(2));
        expect(mocks.placeMarketOrder).toHaveBeenLastCalledWith(
            expect.objectContaining({ volume: 0.1, price_sl: 1.32, price_tp: 1.37 }),
            expect.anything(),
        );
        expect(mocks.modifyPosition).toHaveBeenCalledTimes(1);
    });

    it('blocks invalid volume values in Modify Position mode with inline alert and aria-invalid', async () => {
        const user = userEvent.setup();
        const position = { ...makePosition(186), volume: 1.0, sl: 1.31, tp: 1.37 };
        mocks.positions = [position];

        render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);

        const volInput = screen.getByLabelText(/Volume:/i) as HTMLInputElement;
        await user.clear(volInput);
        await user.type(volInput, '0.555');

        expect(volInput.getAttribute('aria-invalid')).toBe('true');
        expect(screen.getByRole('alert')).toHaveTextContent(/must be a multiple of 0\.01/i);
        expect(screen.getByRole('button', { name: /modify #186/i })).toBeDisabled();

        await user.clear(volInput);
        await user.type(volInput, '0');
        expect(screen.getByRole('alert')).toHaveTextContent(/Volume must be greater than zero/i);
        expect(screen.getByRole('button', { name: /modify #186/i })).toBeDisabled();
    });

    it('re-seeds untouched auto-seeded SL/TP when live quotes cross them so Modify stays enabled', () => {
        registerDailyChangePriceModes([{ symbol: 'BTCUSD', digits: 2 }]);
        mocks.tick = { symbol: 'BTCUSD', bid: 45133.31, ask: 45141.35, spread: 804, timestamp: 1_797_341_377_000 };
        const position = {
            ...makePosition(187),
            symbol: 'BTCUSD',
            volume: 1.0,
            openPrice: 45129.53,
            sl: 0,
            tp: 0,
        };
        mocks.positions = [position];

        const { rerender } = render(<ModifyPositionDialog isOpen onClose={vi.fn()} position={position} />);
        const slInput = screen.getByLabelText(/stop loss:$/i) as HTMLInputElement;
        expect(slInput.value).toBe('45125.27');
        expect(screen.getByRole('button', { name: /modify #187/i })).toBeEnabled();

        // Live Bid drops sharply below the initial auto-seeded SL (45125.27)
        mocks.tick = { symbol: 'BTCUSD', bid: 45059.25, ask: 45067.29, spread: 804, timestamp: 1_797_341_380_000 };
        rerender(<ModifyPositionDialog isOpen onClose={vi.fn()} position={{ ...position }} />);

        // Untouched auto-seeded SL automatically shifts below the live Bid (45059.25 - 8.04 = 45051.21)
        expect(slInput.value).toBe('45051.21');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /modify #187/i })).toBeEnabled();

        // Once the user manually types an invalid SL, it is NOT overwritten and disables Modify
        fireEvent.change(slInput, { target: { value: '45125.27' } });
        expect(slInput.value).toBe('45125.27');
        expect(screen.getByRole('alert')).toHaveTextContent(/SL 45,125\.27 must be below Bid 45,059\.25/);
        expect(screen.getByRole('button', { name: /modify #187/i })).toBeDisabled();
    });
});
