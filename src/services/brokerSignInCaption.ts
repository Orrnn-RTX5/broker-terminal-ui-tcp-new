import { getRuntimeBrokerConfiguration } from '../config/backendTarget.js';

// In-memory sign-in state of this page for the broker caption. The auth transition (useBrokerStorageEpoch) sets it;
// while signed in the caption reads only this, never the stored broker_name, so a foreign tab cannot rename it.
let signedIn = false;
let captionName = '';

/** Records the sign-in state of this page. Called once per auth transition, never on a storage change. */
export const setSignInCaption = (nextSignedIn: boolean, nextCaptionName: string): void => {
  signedIn = nextSignedIn;
  captionName = nextSignedIn ? String(nextCaptionName || '').trim() : '';
};

/** True while this page is signed in (set at the sign-in commit, cleared at logout). */
export const isCaptionSignedIn = (): boolean => signedIn;

/** The broker name captured at the sign-in commit, or '' when signed out. */
export const getSignInCaptionName = (): string => captionName;

/** True when the id is the deployment's configured broker (the branding config): the only broker a logged-out page may name. */
export const isConfiguredBrokerId = (brokerId: unknown): boolean => {
  const id = String(brokerId ?? '').trim();
  if (!id) return false;
  try {
    const config = getRuntimeBrokerConfiguration();
    return Boolean(config.valid) && String(config.brokerId || '').trim() === id;
  } catch {
    return false;
  }
};
