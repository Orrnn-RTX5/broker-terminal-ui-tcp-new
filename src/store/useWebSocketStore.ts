/**
 * WebSocket Connection State Store
 * Centralized Zustand store for WebSocket connection status and metrics
 */

import { create } from 'zustand';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'reconnecting' | 'error' | 'offline';

export type QuoteTransport = 'feed' | 'v2' | 'none';

export interface ConnectionMetrics {
  messagesSent: number;
  messagesReceived: number;
  reconnectAttempts: number;
  lastLatency: number;
  latencyMeasuredAt?: number | null;
  averageLatency: number;
  uptime: number;
  lastConnectedAt: number | null;
  lastDisconnectedAt: number | null;
}

interface WebSocketStoreState {
  // Connection state
  connectionState: ConnectionState;
  legacyConnectionState: ConnectionState;
  fixConnectionState: ConnectionState;
  isStale: boolean;
  lastMessageTime: number | null;

  // Quote transport state (Market Watch bid/ask stream)
  quoteTransport: QuoteTransport;
  quoteFallbackActive: boolean;

  // Metrics
  fixMetrics: ConnectionMetrics;
  legacyMetrics: ConnectionMetrics;

  // Actions
  setConnectionState: (state: ConnectionState, source?: 'fix_socket' | 'legacy_mt5') => void;
  setQuoteTransportState: (transport: QuoteTransport, fallbackActive: boolean) => void;
  updateMetrics: (metrics: Partial<ConnectionMetrics>, source?: 'fix_socket' | 'legacy_mt5') => void;
  markStale: (stale: boolean) => void;
  updateLastMessageTime: (time: number) => void;
  resetReconnectAttempts: (source?: 'fix_socket' | 'legacy_mt5') => void;
  incrementReconnectAttempts: (source?: 'fix_socket' | 'legacy_mt5') => void;
}


const initialMetrics: ConnectionMetrics = {
  messagesSent: 0,
  messagesReceived: 0,
  reconnectAttempts: 0,
  lastLatency: 0,
  averageLatency: 0,
  uptime: 0,
  lastConnectedAt: null,
  lastDisconnectedAt: null,
};

export const useWebSocketStore = create<WebSocketStoreState>((set) => ({
  // Initial state
  connectionState: 'disconnected',
  legacyConnectionState: 'disconnected',
  fixConnectionState: 'disconnected',
  isStale: false,
  lastMessageTime: null,

  quoteTransport: 'none',
  quoteFallbackActive: false,

  fixMetrics: { ...initialMetrics },
  legacyMetrics: { ...initialMetrics },

  // Actions
  setConnectionState: (newState, source) =>
    set((prev) => {
      const fixState = source === 'fix_socket' ? newState : prev.fixConnectionState;
      const legacyState = source === 'legacy_mt5' ? newState : prev.legacyConnectionState;

      // Determine the most optimistic connection state for the UI indicator
      // while never masking an explicit offline state behind a stale socket.
      let nextUiState: ConnectionState = legacyState;
      if (
        fixState === 'offline'
        || legacyState === 'offline'
        || (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        nextUiState = 'offline';
      } else if (fixState === 'connected' || legacyState === 'connected') {
        nextUiState = 'connected';
      } else if (fixState !== 'disconnected') {
        nextUiState = fixState;
      }

      return {
        fixConnectionState: fixState,
        legacyConnectionState: legacyState,
        connectionState: nextUiState,
      };
    }),

  setQuoteTransportState: (quoteTransport, quoteFallbackActive) =>
    set({ quoteTransport, quoteFallbackActive }),

  updateMetrics: (metricsUpdate, source) =>
    set((state) => {
      if (source === 'legacy_mt5') {
        return { legacyMetrics: { ...state.legacyMetrics, ...metricsUpdate } };
      }
      return { fixMetrics: { ...state.fixMetrics, ...metricsUpdate } };
    }),

  markStale: (isStale) => set({ isStale }),

  updateLastMessageTime: (lastMessageTime) => set({ lastMessageTime, isStale: false }),

  resetReconnectAttempts: (source) =>
    set((state) => {
      if (source === 'legacy_mt5') {
        return { legacyMetrics: { ...state.legacyMetrics, reconnectAttempts: 0 } };
      }
      return { fixMetrics: { ...state.fixMetrics, reconnectAttempts: 0 } };
    }),

  incrementReconnectAttempts: (source) =>
    set((state) => {
      if (source === 'legacy_mt5') {
        return { legacyMetrics: { ...state.legacyMetrics, reconnectAttempts: state.legacyMetrics.reconnectAttempts + 1 } };
      }
      return { fixMetrics: { ...state.fixMetrics, reconnectAttempts: state.fixMetrics.reconnectAttempts + 1 } };
    }),
}));
