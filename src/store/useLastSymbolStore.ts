/**
 * Last Symbol Store
 * Tracks the last traded symbol across the entire application.
 * When any trade is placed (OneClick, OrderEntry, etc.), the symbol
 * is stored here so the LastSymbolPanel can execute on it.
 */

import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import {
    getCommittedBrokerAccountSessionScope,
    getCommittedBrokerAccountSessionScopeKey,
    onCommittedBrokerAccountSessionScopeChange,
    onSessionChange,
} from '../services/brokerSession';
import { SESSION_VIEW_KEYS, writeSessionString } from '../services/sessionViewState';
import { storeDevtoolsOptions } from './storeDevtools';

export interface LastSymbolState {
    // Session ownership
    sessionScope: string | null;

    // Core tracking
    lastSymbol: string;
    lastTradeSide: 'BUY' | 'SELL' | null;
    lastTradeTime: number;

    // Panel visibility
    panelVisible: boolean;

    // Trade settings
    volume: number;
    useRiskSizing: boolean;
    riskPercent: number;
    autoSLTP: boolean;
    slPips: number;
    tpPips: number;

    // Actions
    setLastSymbol: (symbol: string, side?: 'BUY' | 'SELL') => void;
    togglePanel: () => void;
    setPanelVisible: (visible: boolean) => void;
    setVolume: (volume: number) => void;
    setUseRiskSizing: (use: boolean) => void;
    setRiskPercent: (percent: number) => void;
    setAutoSLTP: (enabled: boolean) => void;
    setSLPips: (pips: number) => void;
    setTPPips: (pips: number) => void;
    reset: () => void;
}

const initialState = {
    sessionScope: null as string | null,
    lastSymbol: '',
    lastTradeSide: null as 'BUY' | 'SELL' | null,
    lastTradeTime: 0,
    panelVisible: false,
    volume: 0.01,
    useRiskSizing: false,
    riskPercent: 1.0,
    autoSLTP: false,
    slPips: 30,
    tpPips: 60,
};

const resolveCurrentLastSymbolScope = (): string | null => {
    if (
        typeof getCommittedBrokerAccountSessionScope !== 'function'
        || typeof getCommittedBrokerAccountSessionScopeKey !== 'function'
    ) {
        return null;
    }
    return getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
};

const clearPersistedLastSymbolPanelVisibility = (): void => {
    if (typeof writeSessionString === 'function' && SESSION_VIEW_KEYS?.lastSymbolPanelVisible) {
        writeSessionString(SESSION_VIEW_KEYS.lastSymbolPanelVisible, null);
    }
};

export const useLastSymbolStore = create<LastSymbolState>()(
    devtools(
        persist(
            (set) => ({
                ...initialState,

                setLastSymbol: (symbol, side) =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        lastSymbol: symbol.trim().toUpperCase(),
                        lastTradeSide: side || null,
                        lastTradeTime: Date.now(),
                    })),

                togglePanel: () =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        panelVisible: !state.panelVisible,
                    })),

                setPanelVisible: (visible) =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        panelVisible: visible,
                    })),

                setVolume: (volume) =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        volume: Math.max(0.01, Math.round(volume * 100) / 100),
                    })),

                setUseRiskSizing: (use) =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        useRiskSizing: use,
                    })),

                setRiskPercent: (percent) =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        riskPercent: Math.max(0.1, Math.min(100, percent)),
                    })),

                setAutoSLTP: (enabled) =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        autoSLTP: enabled,
                    })),

                setSLPips: (pips) =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        slPips: Math.max(1, pips),
                    })),

                setTPPips: (pips) =>
                    set((state) => ({
                        sessionScope: state.sessionScope ?? resolveCurrentLastSymbolScope(),
                        tpPips: Math.max(1, pips),
                    })),

                reset: () => {
                    clearPersistedLastSymbolPanelVisibility();
                    set({
                        ...initialState,
                        sessionScope: resolveCurrentLastSymbolScope(),
                    });
                },
            }),
            {
                name: 'rtx5-last-symbol',
                partialize: (state) => ({
                    sessionScope: state.sessionScope,
                    lastSymbol: state.lastSymbol,
                    lastTradeSide: state.lastTradeSide,
                    lastTradeTime: state.lastTradeTime,
                    // panelVisible intentionally NOT persisted — always starts hidden
                    volume: state.volume,
                    useRiskSizing: state.useRiskSizing,
                    riskPercent: state.riskPercent,
                    autoSLTP: state.autoSLTP,
                    slPips: state.slPips,
                    tpPips: state.tpPips,
                }),
            }
        ),
        storeDevtoolsOptions('last-symbol-store')
    )
);

if (typeof onCommittedBrokerAccountSessionScopeChange === 'function') {
    onCommittedBrokerAccountSessionScopeChange((nextScope) => {
        const nextScopeKey = typeof getCommittedBrokerAccountSessionScopeKey === 'function'
            ? getCommittedBrokerAccountSessionScopeKey(nextScope)
            : null;
        const state = useLastSymbolStore.getState();
        if (!nextScope.authenticated || state.sessionScope !== nextScopeKey) {
            clearPersistedLastSymbolPanelVisibility();
            useLastSymbolStore.setState({
                ...initialState,
                sessionScope: nextScopeKey,
            });
        }
    });
}

if (typeof onSessionChange === 'function') {
    onSessionChange((reason) => {
        if (reason === 'token_rotation') return;
        const currentScopeKey = resolveCurrentLastSymbolScope();
        const state = useLastSymbolStore.getState();
        if (reason === 'login' && state.sessionScope && state.sessionScope === currentScopeKey) {
            return;
        }
        clearPersistedLastSymbolPanelVisibility();
        useLastSymbolStore.setState({
            ...initialState,
            sessionScope: currentScopeKey,
        });
    });
}
