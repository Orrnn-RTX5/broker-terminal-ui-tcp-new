import { useSyncExternalStore } from 'react';
import { getBrokerRoutingHandleRevision, subscribeBrokerRoutingHandles } from '../services/brokerRoutingHandles';

export function useBrokerRoutingHandleRevision(): number {
  return useSyncExternalStore(subscribeBrokerRoutingHandles, getBrokerRoutingHandleRevision, () => 0);
}
