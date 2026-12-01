export const parsePositiveLogin = (value: string | null | undefined): number | null => {
  if (!value) return null;

  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

export const WEB_TERMINAL_SSO_SESSION_KEY = 'rtx_web_terminal_sso_session';

// The shared account_login key also exists for password sessions. Only an SSO
// commit for the current account and broker can override remembered identities.
export const readStoredActiveAccountLogin = (): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    const storage = window.localStorage;
    const ssoSession = storage.getItem(WEB_TERMINAL_SSO_SESSION_KEY);
    if (!ssoSession) return null;
    const login = storage.getItem('account_login');
    const brokerId = storage.getItem('broker_id') || storage.getItem('rtx_broker_id');
    if (!login || !brokerId || !/^\d+$/.test(login)) return null;
    if (ssoSession !== JSON.stringify([brokerId, login])) return null;
    const numericLogin = Number(login);
    return Number.isSafeInteger(numericLogin) && numericLogin > 0 ? login : null;
  } catch {
    return null;
  }
};
