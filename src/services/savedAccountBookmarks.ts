import type { SavedAccount } from '../store/useAppStore';

export const SAVED_ACCOUNTS_STORAGE_KEY = 'rtx_saved_accounts_v1';

// The store writes canonical broker IDs and server URLs to this shared record.
// Read it directly when a storage event from another tab may still be queued.
export const hasPersistedSavedAccount = (brokerId: string, serverUrl: string, login: string): boolean => {
  try {
    const accounts: unknown = JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY) || '[]');
    return Array.isArray(accounts) && accounts.some((account: SavedAccount | null) => account
      && String(account.login) === login && account.brokerId === brokerId && account.serverUrl === serverUrl);
  } catch {
    return false;
  }
};
