import { useAppStore } from '../store/useAppStore';

type ReadOnlySessionSlice = {
  isAuthenticated?: boolean;
  isInvestorSession?: boolean;
  account?: { status?: string | null } | null;
};

export const checkReadOnlySessionState = (state: ReadOnlySessionSlice | null | undefined): boolean =>
  Boolean(
    state?.isAuthenticated
    && (
      state.isInvestorSession
      || /^(?:readonly|read_only)$/i.test(String(state.account?.status ?? '').trim())
    ),
  );

export const isReadOnlyAccountSession = (): boolean =>
  checkReadOnlySessionState(useAppStore.getState?.());

export const useIsReadOnlySession = (): boolean =>
  useAppStore((state) => checkReadOnlySessionState(state));
