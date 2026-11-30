import { create } from 'zustand';
import type { ToastNotification } from '../components/notifications/Toast';
import { getStoredTokenExpiryMs, parseStoredTokenExpiryMs } from '../app/session/authSessionStorage';
import {
  getCommittedBrokerAccountSessionGeneration,
  getCommittedBrokerAccountSessionScope,
  onCommittedBrokerAccountSessionScopeChange,
  onSessionChange,
  type CommittedBrokerAccountSessionScope,
} from '../services/brokerSession';
import { useAppStore } from './useAppStore';

export { getCommittedBrokerAccountSessionGeneration };

type PendingToast = Omit<ToastNotification, 'id' | 'onDismiss'>;
type ToastOwner = Pick<CommittedBrokerAccountSessionScope, 'brokerId' | 'accountId'> & { generation: number };

interface TerminalToastState {
  toasts: ToastNotification[];
  owner: ToastOwner | null;
  enqueue: (toast: PendingToast, owner: ToastOwner) => void;
  dismiss: (id: string) => void;
}

const emptyToasts: ToastNotification[] = [];
let nextToastId = 0;
let listeningForSessionChanges = false;

const ownsActiveSession = (owner: ToastOwner): boolean => {
  const scope = getCommittedBrokerAccountSessionScope();
  if (!scope.authenticated || !owner.brokerId || scope.brokerId !== owner.brokerId
    || !owner.accountId || scope.accountId !== owner.accountId
    || getCommittedBrokerAccountSessionGeneration() !== owner.generation) return false;

  const auth = useAppStore.getState();
  const expiresAt = parseStoredTokenExpiryMs(auth.tokenExpiresAt) ?? getStoredTokenExpiryMs();
  return auth.isAuthenticated && !!auth.authToken && auth.accountId?.trim() === owner.accountId
    && (expiresAt === null || expiresAt > Date.now());
};

export const selectActiveTerminalToasts = ({ toasts, owner }: TerminalToastState): ToastNotification[] =>
  toasts.length && owner && ownsActiveSession(owner) ? toasts : emptyToasts;

const clearTerminalToasts = () => {
  if (useTerminalToastStore.getState().owner) {
    useTerminalToastStore.setState({ toasts: emptyToasts, owner: null });
  }
};

// Login can enqueue a toast before the authenticated terminal mounts.
export const useTerminalToastStore = create<TerminalToastState>((set, get) => ({
  toasts: emptyToasts,
  owner: null,
  enqueue: (toast, owner) => {
    if (!ownsActiveSession(owner)) return;
    if (!listeningForSessionChanges) {
      listeningForSessionChanges = true;
      onCommittedBrokerAccountSessionScopeChange(clearTerminalToasts);
      onSessionChange((reason) => {
        const currentOwner = get().owner;
        if (reason === 'logout' || (currentOwner && !ownsActiveSession(currentOwner))) clearTerminalToasts();
      });
    }
    const id = `terminal-${++nextToastId}`;
    const notification = { ...toast, id, onDismiss: () => get().dismiss(id) };
    set((state) => ({ owner, toasts: [...state.toasts, notification] }));
  },
  dismiss: (id) => set((state) => {
    const toasts = state.toasts.filter((toast) => toast.id !== id);
    return { toasts, owner: toasts.length ? state.owner : null };
  }),
}));
