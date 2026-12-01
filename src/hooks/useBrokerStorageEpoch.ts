import { useSyncExternalStore } from 'react';
import { applyGuestBrokerChrome, BROKER_CHROME_EVENT, type BrokerChromeState } from '../services/brokerChrome';
import { useAppStore } from '../store/useAppStore';
import { onCommittedBrokerAccountSessionScopeChange, onSessionChange } from '../services/brokerSession';
import { subscribeKnownBrokerServerName } from '../services/brokerServerIdentity';
import { subscribeBrokerRoutingHandles } from '../services/brokerRoutingHandles';
import { subscribeBrokerDirectoryCaptionMetadata } from '../services/brokerDirectory';
import { BROKER_ROUTING_HANDLES_STORAGE_KEY } from '../services/brokerRoutingHandles';
import { setSignInCaption } from '../services/brokerSignInCaption';

/**
 * A counter that moves only when the broker identity kept in browser storage can have changed:
 * an identity storage key, a routing or session change, a committed scope change, a published
 * server name, a learned routing handle, a directory caption refresh or a broker chrome update.
 * Render code memoises its synchronous storage reads on it, so a re-render with no such change does no storage I/O.
 */
let epoch = 0;
const listeners = new Set<() => void>();
let bound = false;
// The sign-in caption name, read once from storage at the sign-in commit (the last broker_name the sign-in wrote).
const captureSignInCaptionName = (): string =>
  (localStorage.getItem('rtx_broker_caption_name') || localStorage.getItem('broker_name') || '').trim();

const bump = (): void => {
  epoch += 1;
  listeners.forEach(listener => listener());
};

/** Storage keys that hold broker identity (ids, names, endpoints, logo, caption and handle caches) and the account session scope. */
const IDENTITY_STORAGE_KEYS: ReadonlySet<string> = new Set([
  'broker_id', 'broker_name', 'broker_theme_color', 'broker_url_change', 'logo_url',
  'server_url', 'backend_url', 'market_api_url', 'feed_url', 'ws_url', 'feed_broker_id',
  'rtx_broker_id', 'rtx_broker_server', 'rtx_broker_caption_name', 'rtx_broker_caption_feed_id',
  'rtx_committed_broker_account_scope_v1', 'rtx_account_sessions_v1', 'rtx_account_sessions_v2', 'rtx_account_sessions_v3',
  BROKER_ROUTING_HANDLES_STORAGE_KEY, 'account_type',
]);

/** A null key means storage was cleared. Any other key moves the epoch only when it holds broker identity. */
export const isBrokerIdentityStorageKey = (key: string | null): boolean =>
  key === null || IDENTITY_STORAGE_KEYS.has(key) || key.startsWith('rtx_broker_');

const onStorageEvent = (event: Event): void => {
  if (isBrokerIdentityStorageKey((event as StorageEvent).key ?? null)) bump();
};

// The same chrome state again (an effect that re-applies unchanged chrome) does not move the epoch.
let lastChromeKey = '';
const onBrokerChrome = (event: Event): void => {
  const detail = (event as CustomEvent<BrokerChromeState | undefined>).detail;
  const key = detail
    ? [detail.brokerId, detail.brokerName, detail.verifiedServerUrl ?? '', detail.logoUrl, detail.themeColor].join('\u0001')
    : '';
  if (key === lastChromeKey) return;
  lastChromeKey = key;
  bump();
};

// Bound once, on first use, and kept for the page lifetime: the epoch then never misses a change
// that happens while no component is mounted, and mounting a component does not move it.
const ensureBound = (): void => {
  if (bound) return;
  bound = true;
  onSessionChange(bump);
  onCommittedBrokerAccountSessionScopeChange(bump);
  subscribeKnownBrokerServerName(bump);
  subscribeBrokerRoutingHandles(bump);
  subscribeBrokerDirectoryCaptionMetadata(bump);
  // Signed in -> signed out: the broker chrome of the previous session is reset to the configured brand
  // (applyGuestBrokerChrome), so the logged-out caption never shows the previous session's broker.
  // The sign-in caption state is set here, at the auth transition, and read from memory afterwards.
  // Storage keeps broker_name (logout keeps it for saved logins), but a signed-in caption never reads it again.
  // Guarded: test stores without zustand's subscribe skip the transition hook; the real store always has it.
  if (typeof useAppStore.subscribe === 'function') useAppStore.subscribe((state, previous) => {
    if (previous.isAuthenticated && !state.isAuthenticated) {
      setSignInCaption(false, '');
      applyGuestBrokerChrome();
      bump();
      return;
    }
    if (state.isAuthenticated && (!previous.isAuthenticated || state.accountId !== previous.accountId)) {
      setSignInCaption(true, captureSignInCaptionName());
      bump();
    }
  });
  // A session restored before this module bound is already signed in: capture its caption now.
  const current = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
  if (current?.isAuthenticated) setSignInCaption(true, captureSignInCaptionName());
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorageEvent);
    window.addEventListener('rtx5:broker-routing-changed', bump);
    window.addEventListener('rtx5:login-owner-changed', bump);
    window.addEventListener(BROKER_CHROME_EVENT, onBrokerChrome);
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

const getEpoch = (): number => epoch;

export function useBrokerStorageEpoch(): number {
  ensureBound();
  return useSyncExternalStore(subscribe, getEpoch, () => 0);
}

// Bound at module load: an SSO sign-in that commits before any consumer mounts still captures its caption name.
ensureBound();
