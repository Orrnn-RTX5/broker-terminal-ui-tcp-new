import { useLayoutEffect, useRef } from 'react';
import { getChartPanels } from '../services/chartPanelNavigation';
import type { DockLayout } from '../services/dockManager';
import {
  canRetainChartAcrossAuthTransition,
  canRetainPublicChartOnLogin,
} from '../utils/chartLoginTransition';
import { resolveRenderedChartSymbol } from '../utils/chartSelectionReadiness';
import { normalizeSymbolName } from '../utils/symbolEligibility';

export interface RetainedGuestChart {
  symbol: string;
  timeframe: string;
}

interface GuestChartSnapshot {
  sessionScope: string;
  marketSource: string;
  panels: Record<string, RetainedGuestChart & { selection: string }>;
}

interface ContinuityState {
  guest: GuestChartSnapshot | null;
  authenticatedScope: string | null;
  finished: boolean;
}

interface Options {
  enabled: boolean;
  sessionScope: string;
  marketSource: string;
  guestReady: boolean;
  accountCatalogPending: boolean;
  layout: DockLayout;
  chartSymbols: string[];
  selectedSymbol: string;
  timeframe: string;
}

const EMPTY_STATE: ContinuityState = { guest: null, authenticatedScope: null, finished: false };
const EMPTY_CHARTS: Record<string, RetainedGuestChart> = {};

function captureCommittedPanels(options: Options): GuestChartSnapshot['panels'] {
  const panels: GuestChartSnapshot['panels'] = {};
  getChartPanels(options.layout).forEach(panel => {
    const selection = normalizeSymbolName(panel.props?.symbol ?? panel.title?.split(',')[0]);
    const symbol = resolveRenderedChartSymbol(selection, options.selectedSymbol, options.chartSymbols);
    if (symbol) panels[panel.id] = {
      selection, symbol, timeframe: panel.props?.timeframe || options.timeframe,
    };
  });
  return panels;
}

function collectMatchingCharts(
  baseline: GuestChartSnapshot,
  options: Options,
  canRetain: typeof canRetainPublicChartOnLogin,
): Record<string, RetainedGuestChart> {
  const matchingCharts: Record<string, RetainedGuestChart> = {};
  getChartPanels(options.layout).forEach(panel => {
    const previous = baseline.panels[panel.id];
    const selection = normalizeSymbolName(panel.props?.symbol ?? panel.title?.split(',')[0]);
    const timeframe = panel.props?.timeframe || options.timeframe;
    if (!previous || previous.selection !== selection) return;
    if (!canRetain({
      sessionScope: baseline.sessionScope, marketSource: baseline.marketSource,
      symbol: previous.symbol, timeframe: previous.timeframe,
    }, {
      sessionScope: options.sessionScope, marketSource: options.marketSource,
      symbol: previous.symbol, timeframe,
    })) return;
    matchingCharts[panel.id] = { symbol: previous.symbol, timeframe };
  });
  return matchingCharts;
}

function computeGuestContinuityState(
  prevState: ContinuityState,
  options: Options,
): {
  nextState: ContinuityState;
  retainedCharts: Record<string, RetainedGuestChart>;
  preserveGuestLayout: boolean;
} {
  let nextState = prevState;
  let retainedCharts = EMPTY_CHARTS;
  let preserveGuestLayout = false;

  const anonymous = options.sessionScope.startsWith('anonymous|');
  const authenticated = options.sessionScope.startsWith('authenticated|');
  if (!options.enabled || !options.marketSource) {
    nextState = EMPTY_STATE;
  } else if (anonymous && options.accountCatalogPending && nextState.guest
    && !nextState.authenticatedScope) {
    // The store publishes authentication just before the canonical owner
    // notification. Its catalogue can already be pending in that commit frame.
    // Keep the existing public presentation read-only until ownership catches up.
    const guest = nextState.guest;
    const matchingCharts: Record<string, RetainedGuestChart> = {};
    if (guest.marketSource === options.marketSource) {
      getChartPanels(options.layout).forEach(panel => {
        const previous = guest.panels[panel.id];
        const selection = normalizeSymbolName(panel.props?.symbol ?? panel.title?.split(',')[0]);
        const timeframe = panel.props?.timeframe || options.timeframe;
        if (previous?.selection === selection && previous.timeframe === timeframe) {
          matchingCharts[panel.id] = { symbol: previous.symbol, timeframe };
        }
      });
    }
    preserveGuestLayout = Object.keys(matchingCharts).length > 0;
    if (preserveGuestLayout) retainedCharts = matchingCharts;
    else nextState = EMPTY_STATE;
  } else if (anonymous) {
    // Logout from a settled authenticated session on the same broker market:
    // preserve the open chart layout and panels so logout never flashes or reloads.
    if (
      nextState.guest
      && nextState.authenticatedScope
      && nextState.finished
      && nextState.guest.sessionScope !== options.sessionScope
    ) {
      const matchingCharts = collectMatchingCharts(
        nextState.guest,
        options,
        canRetainChartAcrossAuthTransition,
      );
      preserveGuestLayout = Object.keys(matchingCharts).length > 0;
      if (preserveGuestLayout && (!options.guestReady || options.chartSymbols.length === 0)) {
        retainedCharts = matchingCharts;
      }
    }
    const panels = options.guestReady ? captureCommittedPanels(options) : {};
    if (Object.keys(panels).length > 0) {
      nextState = {
        guest: {
          sessionScope: options.sessionScope, marketSource: options.marketSource, panels,
        },
        authenticatedScope: null,
        finished: false,
      };
    } else if (!preserveGuestLayout) {
      nextState = {
        guest: null,
        authenticatedScope: null,
        finished: false,
      };
    }
  } else if (authenticated && nextState.guest && (
    !nextState.authenticatedScope
    || nextState.authenticatedScope === options.sessionScope
    || (nextState.finished && nextState.guest.sessionScope !== options.sessionScope)
  )) {
    const isCrossSessionSwitch = Boolean(
      nextState.authenticatedScope
      && nextState.authenticatedScope !== options.sessionScope
      && nextState.finished,
    );
    const baseline = nextState.guest;
    const isSameSessionRefresh = nextState.authenticatedScope === options.sessionScope
      && baseline.sessionScope === options.sessionScope;
    if (isSameSessionRefresh) {
      if (!options.accountCatalogPending) {
        const panels = captureCommittedPanels(options);
        if (Object.keys(panels).length > 0) {
          nextState = {
            guest: { sessionScope: options.sessionScope, marketSource: options.marketSource, panels },
            authenticatedScope: options.sessionScope,
            finished: true,
          };
        }
      }
      preserveGuestLayout = !options.accountCatalogPending && Boolean(nextState.guest);
    } else {
      const matcher = isCrossSessionSwitch || baseline.sessionScope.startsWith('authenticated|')
        ? canRetainChartAcrossAuthTransition
        : canRetainPublicChartOnLogin;
      const matchingCharts = collectMatchingCharts(baseline, options, matcher);
      preserveGuestLayout = Object.keys(matchingCharts).length > 0;
      if (preserveGuestLayout) {
        // Once this account's catalogue settles, a later refresh cannot restore
        // its old preview. Other account scopes only inherit a settled baseline.
        const justFinished = !options.accountCatalogPending;
        if (options.accountCatalogPending && (isCrossSessionSwitch || !nextState.finished)) {
          retainedCharts = matchingCharts;
        }
        const settledPanels = justFinished ? captureCommittedPanels(options) : {};
        nextState = {
          guest: justFinished && Object.keys(settledPanels).length > 0
            ? { sessionScope: options.sessionScope, marketSource: options.marketSource, panels: settledPanels }
            : baseline,
          authenticatedScope: options.sessionScope,
          finished: isCrossSessionSwitch ? justFinished : (nextState.finished || justFinished),
        };
      } else {
        nextState = EMPTY_STATE;
      }
    }
  } else if (authenticated && !options.accountCatalogPending && options.chartSymbols.length > 0) {
    // Capture a settled authenticated workspace (e.g. cold-start restored session)
    // so a subsequent same-broker logout or account switch preserves the chart.
    const panels = captureCommittedPanels(options);
    nextState = Object.keys(panels).length > 0
      ? {
          guest: { sessionScope: options.sessionScope, marketSource: options.marketSource, panels },
          authenticatedScope: options.sessionScope,
          finished: true,
        }
      : EMPTY_STATE;
  } else {
    nextState = EMPTY_STATE;
  }

  return { nextState, retainedCharts, preserveGuestLayout };
}

/**
 * Only a canvas already displayed to a guest may bridge the first login.
 * This records presentation, never an account catalogue or trading permission.
 */
export function useGuestChartLoginContinuity(options: Options) {
  const stateRef = useRef<ContinuityState>(EMPTY_STATE);
  // eslint-disable-next-line react-hooks/refs -- reads committed previous continuity snapshot synchronously during render so the first authenticated render retains the guest chart without an extra render cycle; stateRef mutates only on commit in useLayoutEffect
  const { nextState, retainedCharts, preserveGuestLayout } = computeGuestContinuityState(stateRef.current, options);

  // Capture only committed guest canvases; discarded React renders never gain
  // authority to retain a canvas during a future login.
  useLayoutEffect(() => { stateRef.current = nextState; });

  return { retainedCharts, preserveGuestLayout };
}
