import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  getCommittedBrokerAccountSessionScope,
  getCommittedBrokerAccountSessionScopeKey,
  onCommittedBrokerAccountSessionScopeChange,
  onSessionChange,
} from '../services/brokerSession';
import { SESSION_VIEW_KEYS } from '../services/sessionViewState';

export interface ChartObjectState {
  drawingsHidden: boolean;
  indicatorsHidden: boolean;
  tradesHidden: boolean;
  drawingsLocked: boolean;
  indicatorsLocked: boolean;
}

export const defaultChartObjectState: ChartObjectState = {
  drawingsHidden: false,
  indicatorsHidden: false,
  tradesHidden: false,
  drawingsLocked: false,
  indicatorsLocked: false,
};

interface ChartObjectStateStore {
  scopeKey: string | null;
  byContext: Record<string, ChartObjectState>;
  setDrawingsHidden: (contextId: string, hidden: boolean) => void;
  setIndicatorsHidden: (contextId: string, hidden: boolean) => void;
  setTradesHidden: (contextId: string, hidden: boolean) => void;
  setAllHidden: (contextId: string, hidden: boolean) => void;
  setDrawingsLocked: (contextId: string, locked: boolean) => void;
  setIndicatorsLocked: (contextId: string, locked: boolean) => void;
  setAllLocked: (contextId: string, locked: boolean) => void;
  resetAll: () => void;
}

const resolveCurrentObjectStateScopeKey = (): string | null => {
  if (
    typeof getCommittedBrokerAccountSessionScope !== 'function'
    || typeof getCommittedBrokerAccountSessionScopeKey !== 'function'
  ) {
    return null;
  }
  return getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
};

const patchContext = (
  byContext: Record<string, ChartObjectState>,
  contextId: string,
  patch: Partial<ChartObjectState>,
): Record<string, ChartObjectState> => ({
  ...byContext,
  [contextId]: {
    ...defaultChartObjectState,
    ...byContext[contextId],
    ...patch,
  },
});

export const getChartObjectState = (
  byContext: Record<string, ChartObjectState>,
  contextId: string | null | undefined,
): ChartObjectState => (contextId ? byContext[contextId] ?? defaultChartObjectState : defaultChartObjectState);

export const useChartObjectStateStore = create<ChartObjectStateStore>()(
  persist(
    (set) => ({
      scopeKey: null,
      byContext: {},
      setDrawingsHidden: (contextId, drawingsHidden) =>
        set((state) => ({
          scopeKey: state.scopeKey ?? resolveCurrentObjectStateScopeKey(),
          byContext: patchContext(state.byContext, contextId, { drawingsHidden }),
        })),
      setIndicatorsHidden: (contextId, indicatorsHidden) =>
        set((state) => ({
          scopeKey: state.scopeKey ?? resolveCurrentObjectStateScopeKey(),
          byContext: patchContext(state.byContext, contextId, { indicatorsHidden }),
        })),
      setTradesHidden: (contextId, tradesHidden) =>
        set((state) => ({
          scopeKey: state.scopeKey ?? resolveCurrentObjectStateScopeKey(),
          byContext: patchContext(state.byContext, contextId, { tradesHidden }),
        })),
      setAllHidden: (contextId, hidden) =>
        set((state) => ({
          scopeKey: state.scopeKey ?? resolveCurrentObjectStateScopeKey(),
          byContext: patchContext(state.byContext, contextId, {
            drawingsHidden: hidden,
            indicatorsHidden: hidden,
            tradesHidden: hidden,
          }),
        })),
      setDrawingsLocked: (contextId, drawingsLocked) =>
        set((state) => ({
          scopeKey: state.scopeKey ?? resolveCurrentObjectStateScopeKey(),
          byContext: patchContext(state.byContext, contextId, { drawingsLocked }),
        })),
      setIndicatorsLocked: (contextId, indicatorsLocked) =>
        set((state) => ({
          scopeKey: state.scopeKey ?? resolveCurrentObjectStateScopeKey(),
          byContext: patchContext(state.byContext, contextId, { indicatorsLocked }),
        })),
      setAllLocked: (contextId, locked) =>
        set((state) => ({
          scopeKey: state.scopeKey ?? resolveCurrentObjectStateScopeKey(),
          byContext: patchContext(state.byContext, contextId, {
            drawingsLocked: locked,
            indicatorsLocked: locked,
          }),
        })),
      resetAll: () => set({ byContext: {}, scopeKey: resolveCurrentObjectStateScopeKey() }),
    }),
    {
      name: SESSION_VIEW_KEYS.chartObjectState,
      storage: createJSONStorage(() => sessionStorage),
      partialize: (state) => ({ scopeKey: state.scopeKey, byContext: state.byContext }),
    },
  ),
);

if (typeof onCommittedBrokerAccountSessionScopeChange === 'function') {
  onCommittedBrokerAccountSessionScopeChange((nextScope) => {
    const nextScopeKey = typeof getCommittedBrokerAccountSessionScopeKey === 'function'
      ? getCommittedBrokerAccountSessionScopeKey(nextScope)
      : null;
    const state = useChartObjectStateStore.getState();
    if (!nextScope.authenticated || state.scopeKey !== nextScopeKey) {
      useChartObjectStateStore.setState({ byContext: {}, scopeKey: nextScopeKey });
    }
  });
}

if (typeof onSessionChange === 'function') {
  onSessionChange((reason) => {
    if (reason === 'token_rotation') return;
    const currentScopeKey = resolveCurrentObjectStateScopeKey();
    const state = useChartObjectStateStore.getState();
    if (reason === 'login' && state.scopeKey && state.scopeKey === currentScopeKey) {
      return;
    }
    useChartObjectStateStore.setState({ byContext: {}, scopeKey: currentScopeKey });
  });
}
