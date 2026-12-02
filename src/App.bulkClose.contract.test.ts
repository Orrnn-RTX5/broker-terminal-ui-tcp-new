import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
const bottomDockSource = readFileSync(resolve(process.cwd(), 'src/components/BottomDock.tsx'), 'utf8');

const bulkStart = appSource.indexOf("const handleCloseBulk = async (type: 'ALL' | 'WINNERS' | 'LOSERS'");
const bulkEnd = appSource.indexOf('// Connect to WebSocket using centralized hook', bulkStart);
const bulkHandler = appSource.slice(bulkStart, bulkEnd);
const binaryBulkStart = bulkHandler.indexOf('if (isBinaryTcpOrderEnabled()) {');
const restBulkStart = bulkHandler.indexOf('const selectMatchingCandidates = (openPositions: readonly Position[]) =>');
const binaryBulk = bulkHandler.slice(binaryBulkStart, restBulkStart);
const restBulk = bulkHandler.slice(restBulkStart);

const startedStart = bulkHandler.indexOf('onCandidatesStarted: (candidates) => {');
const startedEnd = bulkHandler.indexOf('onTicketConfirmed: (ticketId) => {', startedStart);
const candidatesStartedHandler = bulkHandler.slice(startedStart, startedEnd);

const singleStart = appSource.indexOf('const handleClosePosition = async (');
const singleEnd = appSource.indexOf('// ── cTrader-style chart position actions', singleStart);
const singleHandler = appSource.slice(singleStart, singleEnd);

const lastSymbolPanelSource = readFileSync(resolve(process.cwd(), 'src/components/LastSymbolPanel.tsx'), 'utf8');
const tradePosStreamSource = readFileSync(resolve(process.cwd(), 'src/services/tradePositionStream.ts'), 'utf8');
const tradeStreamRuntimeSource = readFileSync(resolve(process.cwd(), 'src/app/trading/useTradeStreamRuntime.ts'), 'utf8');

const dockStart = bottomDockSource.indexOf("const handleTradeCloseBulk = useCallback((type: 'ALL' | 'WINNERS' | 'LOSERS'");
const dockEnd = bottomDockSource.indexOf('// Helpers', dockStart);
const dockHandler = bottomDockSource.slice(dockStart, dockEnd);

describe('Close All source contract', () => {
  it('delegates dock bulk actions to App execution without removing positions itself', () => {
    expect(dockStart).toBeGreaterThan(-1);
    expect(dockEnd).toBeGreaterThan(dockStart);
    expect(dockHandler).toContain('onCloseBulk?.(type, symbol)');
    expect(dockHandler).not.toContain('removePositionsByMode');
    expect(dockHandler).not.toContain('setTimeout');
    expect(dockHandler).not.toContain('toolboxTrade.refresh');
  });

  it('uses the current account and the working per-ticket close contract for every bulk mode', () => {
    expect(bulkStart).toBeGreaterThan(-1);
    expect(bulkEnd).toBeGreaterThan(bulkStart);
    expect(bulkHandler).toContain('const accId = getLiveTradingLogin();');
    expect(bulkHandler).toContain('.getPositions(accId, { limit: 500, offset: 0 })');
    expect(bulkHandler).toContain('await closePositionsLocalFirst({');
    expect(bulkHandler).toContain('localCandidates,');
    expect(bulkHandler).toContain('loadAuthoritativeCandidates: async () =>');
    expect(bulkHandler).toContain('onCandidatesStarted: (candidates) => {');
    expect(bulkHandler).toContain("(ticketId) => api.positions.closePosition(String(ticketId), { account_login: accId })");
    expect(bulkHandler).not.toContain('for (const position of candidates)');
    expect(bulkHandler).not.toContain('accountV2Api.closeAllPositions');
  });

  it('routes Close All, In-Profit, and In-Loss through the confirmation sheet (SUI-T4)', () => {
    const execution = bulkHandler.indexOf('bulkCloseInFlightScopesRef.current.add(closeSessionScope);');
    const closeRequest = bulkHandler.indexOf('await closePositionsLocalFirst({');
    const gate = bulkHandler.indexOf('await confirmBulkCloseForSession({');
    const beforeExecution = bulkHandler.slice(0, execution);

    expect(bulkStart).toBeGreaterThan(-1);
    expect(bulkHandler).toContain("type: 'ALL' | 'WINNERS' | 'LOSERS'");
    expect(bulkHandler).toContain('if (localCandidates.length === 0) return;');
    expect(appSource).toContain('confirmBulkCloseForSession');
    expect(appSource).toContain('useBulkCloseConfirmStore');
    expect(appSource).toContain('BulkCloseConfirmDialog');
    expect(execution).toBeGreaterThan(-1);
    expect(closeRequest).toBeGreaterThan(execution);
    // The confirm gate resolves before any close request; dismiss returns
    // before closePositionsLocalFirst with zero side effects.
    expect(gate).toBeGreaterThan(execution);
    expect(gate).toBeLessThan(closeRequest);
    expect(bulkHandler).toContain('if (!bulkCloseConfirmed) return;');
    expect(bulkHandler.indexOf('if (!bulkCloseConfirmed) return;')).toBeLessThan(closeRequest);
    expect(beforeExecution).not.toContain('getPositions(');
    expect(beforeExecution).not.toContain('setTimeout');
    expect(beforeExecution).not.toContain('requestAnimationFrame');
  });

  it('keeps every row visible until the backend confirms that ticket (MT5 behaviour)', () => {
    expect(startedStart).toBeGreaterThan(-1);
    expect(startedEnd).toBeGreaterThan(startedStart);
    expect(candidatesStartedHandler).not.toContain('setPositions');
    expect(candidatesStartedHandler).not.toContain('markLocalTradeMutation');
    expect(candidatesStartedHandler).not.toContain('dispatchTradeOverlayCloseState');
    // cfcdfec8: the binary fast-lane marks pending before closeBulk; REST still waits for confirmation.
    expect(binaryBulkStart).toBeGreaterThan(-1);
    expect(restBulkStart).toBeGreaterThan(binaryBulkStart);
    expect(binaryBulk.indexOf('markLocalTradeMutation(candidateIds);')).toBeLessThan(
      binaryBulk.indexOf('await api.positions.closeBulk('),
    );
    expect(binaryBulk.indexOf("dispatchTradeOverlayCloseState(candidateIds, 'pending', { snapshots });")).toBeLessThan(
      binaryBulk.indexOf('await api.positions.closeBulk('),
    );
    expect(binaryBulk.indexOf('await api.positions.closeBulk(')).toBeLessThan(
      binaryBulk.indexOf('useAppStore.getState().setPositions('),
    );
    expect(binaryBulk).toContain('return;');
    expect(restBulk).toContain('await closePositionsLocalFirst({');
    expect(restBulk).not.toContain("'pending'");

    expect(bulkHandler).toContain('onTicketConfirmed: (ticketId) => {');
    expect(bulkHandler).toContain('markLocalTradeMutation([ticketId]);');
    expect(bulkHandler).toContain('.positions.filter((position) => position.id !== ticketId)');
    expect(bulkHandler).toContain('{ closedTickets: [ticketId], removedTickets: [ticketId] }');
    expect(bulkHandler).toContain("dispatchTradeOverlayCloseState([ticketId], 'confirmed', {");
  });

  it('leaves failed tickets open and reports them', () => {
    const binaryCatch = binaryBulk.slice(binaryBulk.indexOf('} catch (err) {'));
    expect(binaryCatch).toContain('clearOptimisticClosedTickets(candidateIds, closeMarkerScope);');
    expect(binaryCatch).toContain("dispatchTradeOverlayCloseState(candidateIds, 'failed');");
    expect(binaryCatch).not.toContain('setPositions(');
    expect(restBulk).not.toContain('clearOptimisticClosedTickets');
    expect(restBulk).not.toContain("'failed'");
    expect(bulkHandler).toContain("feedbackLabel('closed')");
    expect(bulkHandler).toContain('${confirmedTicketIds.length}/${closeResult.attemptedTicketIds.length}');
    expect(bulkHandler).toContain('${failedTicketIds.length} — ${failureMessage}');
  });

  it('keeps successful bulk closes silent and failure feedback non-modal', () => {
    const failureStart = bulkHandler.indexOf('if (failedTicketIds.length > 0) {');
    const failureEnd = bulkHandler.indexOf('if (closeResult.authoritativeSnapshotError)', failureStart);
    const failureBranch = bulkHandler.slice(failureStart, failureEnd);

    expect(failureStart).toBeGreaterThan(-1);
    expect(failureEnd).toBeGreaterThan(failureStart);
    expect(bulkHandler).not.toContain('buildPositionCloseReport(');
    expect(bulkHandler).not.toContain('closeReportRows');
    expect(bulkHandler).not.toContain("'success',");
    expect(failureBranch).toContain('publishOrderFeedback(');
    expect(failureBranch).toContain("'error',");
    expect(failureBranch).not.toContain('closeReport');
  });

  it('guards duplicate submissions and stale broker-account results', () => {
    expect(bulkHandler).toContain('if (bulkCloseInFlightScopesRef.current.has(closeSessionScope)) return;');
    expect(bulkHandler).toContain('bulkCloseInFlightScopesRef.current.add(closeSessionScope);');
    expect(bulkHandler).toContain('bulkCloseInFlightScopesRef.current.delete(closeSessionScope);');
    expect(bulkHandler).toContain('const ticketKey = createSessionScopedTicketKey(closeSessionScope, ticketId);');
    expect(bulkHandler).toContain('closingTicketsRef.current.has(ticketKey)');
    expect(bulkHandler).toContain('closingTicketsRef.current.add(ticketKey)');
    expect(bulkHandler).toContain('createSessionScopedTicketKey(closeSessionScope, ticket)');
    expect(bulkHandler).toContain('const closeSessionScope = getCommittedBrokerAccountSessionScopeKey(');
    expect(bulkHandler).toContain('getCurrentSessionKey: getCurrentCloseSessionKey,');
    expect(bulkHandler).toContain('if (getCurrentCloseSessionKey() !== closeSessionScope) return;');
    expect(bulkHandler).toContain('if (!closeResult.sessionCurrent) return;');
  });
});

describe('single position close source contract', () => {
  it('removes the row only after the backend confirms the close', () => {
    expect(singleStart).toBeGreaterThan(-1);
    expect(singleEnd).toBeGreaterThan(singleStart);
    const closeRequest = singleHandler.indexOf("await api.positions.closePosition(String(id), { account_login: closeLogin });");
    expect(closeRequest).toBeGreaterThan(-1);
    for (const hideStep of [
      'markLocalTradeMutation([id]);',
      'useAppStore.getState().setPositions(',
      "dispatchTradeOverlayCloseState([id], 'confirmed'",
    ]) {
      expect(singleHandler.indexOf(hideStep)).toBeGreaterThan(closeRequest);
    }
    expect(singleHandler).not.toContain("'pending'");
    expect(singleHandler).not.toContain("'failed'");
    expect(singleHandler).not.toContain('clearOptimisticClosedTickets');
  });

  it('scopes close recovery and UI mutation to the initiating broker account', () => {
    expect(singleHandler).toContain('const closeLogin = getLiveTradingLogin();');
    expect(singleHandler).toContain('const closeSessionScope = getCommittedBrokerAccountSessionScopeKey(');
    expect(singleHandler).toContain('const isCurrentCloseSession = () => Boolean(');
    expect(singleHandler).toContain('{ account_login: closeLogin }');
    expect(singleHandler).toContain('if (!isCurrentCloseSession()) {');
  });

  it('keeps successful single closes silent and reports rejections without a modal receipt', () => {
    expect(singleHandler).not.toContain("scope: 'SINGLE'");
    expect(singleHandler).not.toContain('publishCloseReceipt');
    expect(singleHandler).toContain('publishSingleCloseFailure(formatOrderError(err));');
    expect(singleHandler).toContain("[feedbackLabel('Close position')");
    expect(singleHandler).toContain("'error',");
  });
});

describe('BUG-0076 partial-reject and WS bulk_closed contracts', () => {
  it('only removes/tombstones confirmed closedTickets and clears unclosedIds on partial failure', () => {
    expect(binaryBulk).toContain('const confirmedIds = result.closedTickets ?? (result.partial ? [] : candidateIds);');
    expect(binaryBulk).toContain('const unclosedIds = candidateIds.filter((id) => !confirmedSet.has(id));');
    expect(binaryBulk).toContain('{ removedTickets: confirmedIds, closedTickets: confirmedIds }');
    expect(binaryBulk).toContain('clearOptimisticClosedTickets(unclosedIds, closeMarkerScope);');
    expect(binaryBulk).toContain("dispatchTradeOverlayCloseState(unclosedIds, 'failed');");
    expect(binaryBulk).toContain('if (result.closed > 0)');
    expect(binaryBulk).toContain('postTradeRefresh.refreshPositions(accId, { allowWsCommit: true });');
  });

  it('keeps rejected positions open in LastSymbolPanel when binary closeBulk is partial', () => {
    const closeLastStart = lastSymbolPanelSource.indexOf('const closeLastPositions = useCallback(async () => {');
    const closeLastEnd = lastSymbolPanelSource.indexOf('// Only positions the backend confirmed closed', closeLastStart);
    const binaryLast = lastSymbolPanelSource.slice(closeLastStart, closeLastEnd);
    expect(closeLastStart).toBeGreaterThan(-1);
    expect(binaryLast).toContain('const confirmedIds = result.closedTickets ?? (result.partial ? [] : candidateIds);');
    expect(binaryLast).toContain('{ removedTickets: confirmedIds, closedTickets: confirmedIds }');
    expect(binaryLast).toContain('if (result.closed > 0)');
    expect(binaryLast).toContain("window.dispatchEvent(new Event('rtx:force-refresh-positions'));");
  });

  it('updates volume cleanly without tombstoning ticket on single partial close (BUG-0088)', () => {
    expect(singleHandler).toContain("resultObj?.status === 'partial_closed'");
    expect(singleHandler).toContain("window.dispatchEvent(new Event('rtx:force-refresh-positions'));");
    const partialIdx = singleHandler.indexOf("if (isPartialClosed && existingPosVolume > 0)");
    const markClosedIdx = singleHandler.indexOf("markLocalTradeMutation([id]);");
    expect(partialIdx).toBeGreaterThan(-1);
    expect(partialIdx).toBeLessThan(markClosedIdx);
    expect(singleHandler.slice(partialIdx, markClosedIdx)).not.toContain('closedTickets');
  });

  it('revalidates snapshot instead of wiping positions when WS bulk_closed omits closed_tickets', () => {
    expect(tradeStreamRuntimeSource).toContain('if (bulkClose.closed_tickets.length === 0)');
    expect(tradeStreamRuntimeSource).toContain('requestPositionSnapshotRevalidation();');
    expect(tradePosStreamSource).toContain('if (bulk.closed_tickets.length === 0)');
    expect(tradePosStreamSource).toContain('return [...current];');
  });
});
