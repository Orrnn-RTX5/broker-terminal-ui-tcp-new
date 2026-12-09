import { getRuntimeBrokerConfiguration, isDesktopBackendTarget } from '../config/backendTarget.js';
import * as brokerSession from '../services/brokerSession';

export interface ChartLoginPresentation {
  sessionScope: string;
  marketSource: string;
  symbol: string;
  timeframe: string;
}

/** Token-free identity of the explicitly configured public web market. */
export const getChartMarketSourceIdentity = (): string => {
  if (isDesktopBackendTarget()) return '';
  const configuration = getRuntimeBrokerConfiguration();
  if (!configuration.valid) return '';
  return JSON.stringify([
    configuration.brokerId, configuration.apiHost, configuration.apiHostExt,
    configuration.wsHost, configuration.feedBrokerId,
    configuration.publicCandleBridge, configuration.publicMarketApi,
  ]);
};

/**
 * Token-free identity of the active broker market source across both web and
 * desktop/web-tcp deployments. Returns empty when no broker market is bound.
 */
export const getActiveChartMarketSourceIdentity = (): string => {
  if (!isDesktopBackendTarget()) return getChartMarketSourceIdentity();
  return typeof brokerSession.getCommittedBrokerMarketScopeKey === 'function'
    ? brokerSession.getCommittedBrokerMarketScopeKey()
    : '';
};

/** Keep only the public guest presentation while this same chart authenticates. */
export const canRetainPublicChartOnLogin = (
  previous: ChartLoginPresentation,
  next: ChartLoginPresentation,
): boolean => (
  previous.sessionScope.startsWith('anonymous|')
  && next.sessionScope.startsWith('authenticated|')
  && Boolean(previous.marketSource)
  && previous.marketSource === next.marketSource
  && Boolean(previous.symbol.trim())
  && previous.symbol.trim().toUpperCase() === next.symbol.trim().toUpperCase()
  && previous.timeframe === next.timeframe
);

/**
 * Keep an already rendered chart continuous across same-broker login, logout,
 * and account switches when the market source, symbol, and timeframe match.
 */
export const canRetainChartAcrossAuthTransition = (
  previous: ChartLoginPresentation,
  next: ChartLoginPresentation,
): boolean => (
  previous.sessionScope !== next.sessionScope
  && Boolean(previous.marketSource)
  && previous.marketSource === next.marketSource
  && Boolean(previous.symbol.trim())
  && previous.symbol.trim().toUpperCase() === next.symbol.trim().toUpperCase()
  && previous.timeframe === next.timeframe
);
