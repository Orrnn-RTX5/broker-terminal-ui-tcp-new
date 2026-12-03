import {
  buildDrawingContextKey,
  buildDrawingStorageKey,
  type DrawingContextIdentity,
} from '../contextKey';
import type {
  Drawing,
  DrawingCollectionChangeReason,
  DrawingType,
} from '../model/drawing';
import {
  getCommittedBrokerAccountSessionScope,
  getCommittedBrokerAccountSessionScopeKey,
  onCommittedBrokerAccountSessionScopeChange,
  onSessionChange,
} from '../../services/brokerSession';
import { drawingApi, type ClientDrawing } from '../../services/drawingApi';
import type { DrawingDocumentStore } from './DrawingDocumentStore';

let globalSessionEpoch = 0;
const coordinatorRefs = new Set<WeakRef<DrawingPersistenceCoordinator>>();
let sessionListenersInstalled = false;

const notifySessionBoundary = (): void => {
  globalSessionEpoch += 1;
  for (const ref of coordinatorRefs) {
    const instance = ref.deref();
    if (!instance) {
      coordinatorRefs.delete(ref);
      continue;
    }
    instance.abortPendingOperations();
  }
};

const ensureSessionListeners = (): void => {
  if (sessionListenersInstalled) return;
  sessionListenersInstalled = true;
  if (typeof onCommittedBrokerAccountSessionScopeChange === 'function') {
    onCommittedBrokerAccountSessionScopeChange(() => {
      notifySessionBoundary();
    });
  }
  if (typeof onSessionChange === 'function') {
    onSessionChange((reason) => {
      if (reason === 'token_rotation') return;
      notifySessionBoundary();
    });
  }
};

export interface DrawingPersistenceCoordinatorOptions {
  documents: DrawingDocumentStore;
  getCurrentIdentity: () => DrawingContextIdentity | null;
  getCurrentTimeframe: () => string;
  getDrawings: (identity: DrawingContextIdentity) => Drawing[];
  resolveContextIdentity: (contextId: string) => DrawingContextIdentity | null;
  renderAll: () => void;
  dispatchChanged: (
    identity: DrawingContextIdentity,
    reason: DrawingCollectionChangeReason,
  ) => void;
  onVisibilityLoaded?: (
    identity: DrawingContextIdentity,
    drawingsHidden: boolean,
  ) => void;
  /** Returns true for session-ephemeral drawings (e.g. Bar Replay) that must never persist. */
  isEphemeralDrawing?: (
    identity: DrawingContextIdentity,
    drawingId: string,
  ) => boolean;
}

export const toDrawingModel = (drawing: ClientDrawing): Drawing => ({
  id: drawing.id,
  type: drawing.type as DrawingType,
  points: drawing.points,
  text: drawing.text,
  annotation: drawing.annotation,
  color: drawing.color,
  lineWidth: drawing.lineWidth,
  fillColor: drawing.fillColor,
  fillOpacity: drawing.fillOpacity,
  lineStyle: drawing.lineStyle,
  selected: false as const,
  locked: drawing.locked ?? false,
  subtype: drawing.subtype,
  channelOffset: drawing.channelOffset,
  rayLeft: drawing.rayLeft,
  rayRight: drawing.rayRight,
  channelMidpointRatio: drawing.channelMidpointRatio,
  regressionSource: drawing.regressionSource,
  regressionUpperDeviation: drawing.regressionUpperDeviation,
  regressionLowerDeviation: drawing.regressionLowerDeviation,
  showRegressionPearson: drawing.showRegressionPearson,
  pitchforkLevels: drawing.pitchforkLevels,
  positionTargetPrice: drawing.positionTargetPrice,
  positionStopPrice: drawing.positionStopPrice,
  positionEndTime: drawing.positionEndTime,
  positionEndLogicalIndex: drawing.positionEndLogicalIndex,
  positionSizing: drawing.positionSizing,
  seriesSnapshot: drawing.seriesSnapshot,
  serverId: drawing.serverId ?? undefined,
} as Drawing);

/**
 * Owns browser/backend serialization for drawing documents.
 *
 * The manager supplies live context resolution and rendering callbacks; this
 * coordinator contains no chart or interaction state, which keeps loading a
 * document independent from whichever chart panel was most recently active.
 */
export class DrawingPersistenceCoordinator {
  private localEpoch = 0;
  private lastObservedAccountScope: string | undefined;
  private readonly pendingOperations = new Set<AbortController>();

  constructor(private readonly options: DrawingPersistenceCoordinatorOptions) {
    ensureSessionListeners();
    coordinatorRefs.add(new WeakRef(this));
    this.lastObservedAccountScope = this.options.getCurrentIdentity()?.accountScope?.trim() || undefined;
  }

  abortPendingOperations(): void {
    this.localEpoch += 1;
    for (const controller of this.pendingOperations) {
      controller.abort();
    }
    this.pendingOperations.clear();
  }

  persistCurrent(): void {
    const identity = this.options.getCurrentIdentity();
    if (!identity) return;
    this.persistFor(identity, this.options.getDrawings(identity));
  }

  persistContext(targetContextId?: string): boolean {
    const identity = targetContextId
      ? this.options.resolveContextIdentity(targetContextId)
      : this.options.getCurrentIdentity();
    if (!identity) return false;
    this.persistFor(identity, this.options.getDrawings(identity));
    return true;
  }

  persistFor(identity: DrawingContextIdentity, drawings: Drawing[]): void {
    try {
      const storageIdentity = this.resolveStorageIdentity(identity);
      const key = buildDrawingStorageKey(storageIdentity);
      const persistable = this.options.isEphemeralDrawing
        ? drawings.filter(drawing => !this.options.isEphemeralDrawing!(identity, drawing.id))
        : drawings;
      localStorage.setItem(key, JSON.stringify(persistable));
    } catch {
      // Drawings remain in memory when browser storage is unavailable.
    }
  }

  async save(
    drawing: Drawing,
    identity: DrawingContextIdentity | null = this.options.getCurrentIdentity(),
  ): Promise<void> {
    if (!identity?.symbol) return;
    if (this.options.isEphemeralDrawing?.(identity, drawing.id)) return;
    const resolvedIdentity = this.resolveStorageIdentity(identity);
    const drawingContextKey = buildDrawingContextKey(identity);
    const operation = this.beginAsyncOperation(resolvedIdentity);
    if (this.isOperationStale(operation, resolvedIdentity)) {
      this.pendingOperations.delete(operation.controller);
      return;
    }

    try {
      if (typeof drawingApi.setNextDrawingTimeframe === 'function') {
        drawingApi.setNextDrawingTimeframe(resolvedIdentity.timeframe);
      }
      const serverId = await drawingApi.saveDrawing(
        drawing as unknown as ClientDrawing,
        resolvedIdentity.symbol,
      );
      if (!serverId || this.isOperationStale(operation, resolvedIdentity)) return;
      const targetDrawings = this.options.documents.peek(drawingContextKey) || [];
      const index = targetDrawings.findIndex(candidate => candidate.id === drawing.id);
      if (index !== -1) {
        targetDrawings[index].serverId = serverId;
        // The optimistic local write happens before the API response. Persist
        // again after the server id arrives so a reload can still delete it.
        this.persistFor(resolvedIdentity, targetDrawings);
      }
    } catch {
      // The local optimistic drawing remains usable when backend persistence fails.
    } finally {
      this.pendingOperations.delete(operation.controller);
    }
  }

  async load(identityOrSymbol: DrawingContextIdentity | string): Promise<void> {
    const identity = this.resolveIdentity(identityOrSymbol);
    const storageIdentity = this.resolveStorageIdentity(identity);
    const drawingContextKey = buildDrawingContextKey(identity);
    const operation = this.beginAsyncOperation(storageIdentity);
    if (this.isOperationStale(operation, storageIdentity)) {
      this.pendingOperations.delete(operation.controller);
      return;
    }

    try {
      const state = typeof drawingApi.loadDrawingState === 'function'
        ? await drawingApi.loadDrawingState(identity.symbol, identity.timeframe)
        : {
          drawings: await drawingApi.loadDrawings(identity.symbol),
          authoritative: false,
        };
      if (this.isOperationStale(operation, storageIdentity)) return;

      if (typeof state.drawingsHidden === 'boolean') {
        this.options.onVisibilityLoaded?.(identity, state.drawingsHidden);
      }

      const drawings = Array.isArray(state.drawings) ? state.drawings : [];
      if (!state.authoritative) {
        if (drawings.length === 0) {
          this.loadLocal(storageIdentity);
          return;
        }
        const existing = this.options.documents.peek(drawingContextKey) || [];
        if (existing.length > 0) return;
        const loadedDrawings = drawings.map(toDrawingModel);
        this.options.documents.replace(drawingContextKey, loadedDrawings);
        this.options.renderAll();
        this.persistFor(storageIdentity, loadedDrawings);
        this.options.dispatchChanged(identity, 'loaded');
        return;
      }

      // Authoritative live server state for this authenticated account:
      // synchronize with the server's drawings while preserving any still-unsaved
      // local optimistic drawings and currently selected drawing state.
      const existing = this.options.documents.peek(drawingContextKey) || [];
      const selectedIds = new Set(existing.filter(d => d.selected).map(d => d.id));
      const serverModels = drawings.map(raw => {
        const model = toDrawingModel(raw);
        if (selectedIds.has(model.id)) model.selected = true;
        return model;
      });
      const serverIds = new Set(serverModels.map(d => d.id));
      const unsavedOptimistic = existing.filter(d => !d.serverId && !serverIds.has(d.id));
      const merged = [...serverModels, ...unsavedOptimistic];

      this.options.documents.replace(drawingContextKey, merged);
      this.persistFor(storageIdentity, merged);
      this.options.renderAll();
      this.options.dispatchChanged(identity, 'loaded');
    } catch {
      if (!this.isOperationStale(operation, storageIdentity)) {
        this.loadLocal(storageIdentity);
      }
    } finally {
      this.pendingOperations.delete(operation.controller);
    }
  }

  loadLocal(identityOrSymbol: DrawingContextIdentity | string): void {
    const identity = this.resolveIdentity(identityOrSymbol);
    const storageIdentity = this.resolveStorageIdentity(identity);
    const drawingContextKey = buildDrawingContextKey(identity);

    try {
      const key = buildDrawingStorageKey(storageIdentity);
      // Never fall back to or migrate the unscoped global `drawings-${symbol}-${timeframe}`
      // key into an account-scoped or session-scoped context; doing so bleeds
      // unauthenticated or cross-account drawings across sessions.
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;

      const existing = this.options.documents.peek(drawingContextKey) || [];
      if (existing.length > 0) return;
      const loadedDrawings = parsed.filter(
        drawing => drawing
          && typeof drawing.id === 'string'
          && typeof drawing.type === 'string'
          && Array.isArray(drawing.points),
      ) as Drawing[];
      this.options.documents.replace(drawingContextKey, loadedDrawings);
      this.options.renderAll();
      this.options.dispatchChanged(identity, 'loaded');
    } catch {
      // Ignore malformed or unavailable local storage and keep the current document.
    }
  }

  async delete(
    serverId?: string,
    identity: DrawingContextIdentity | null = this.options.getCurrentIdentity(),
    clientDrawingId?: string,
  ): Promise<void> {
    if (identity && clientDrawingId && this.options.isEphemeralDrawing?.(identity, clientDrawingId)) {
      return;
    }
    const resolvedIdentity = identity ? this.resolveStorageIdentity(identity) : null;
    const operation = resolvedIdentity ? this.beginAsyncOperation(resolvedIdentity) : null;
    if (operation && resolvedIdentity && this.isOperationStale(operation, resolvedIdentity)) {
      this.pendingOperations.delete(operation.controller);
      return;
    }

    try {
      const targetId = serverId || clientDrawingId;
      if (targetId && typeof drawingApi.deleteDrawing === 'function') {
        await Promise.resolve(drawingApi.deleteDrawing(targetId)).catch(() => {});
      }
      if (operation && resolvedIdentity && this.isOperationStale(operation, resolvedIdentity)) return;
      if (resolvedIdentity && identity) {
        this.persistFor(resolvedIdentity, this.options.getDrawings(identity));
      }
    } finally {
      if (operation) this.pendingOperations.delete(operation.controller);
    }
  }

  async clear(
    identity: DrawingContextIdentity | null = this.options.getCurrentIdentity(),
    fallbackDeleteTargets: Array<{ id: string; serverId?: string }> = [],
  ): Promise<void> {
    if (!identity?.symbol) return;
    const resolvedIdentity = this.resolveStorageIdentity(identity);
    const operation = this.beginAsyncOperation(resolvedIdentity);
    if (this.isOperationStale(operation, resolvedIdentity)) {
      this.pendingOperations.delete(operation.controller);
      return;
    }

    try {
      if (typeof drawingApi.clearDrawings === 'function') {
        await Promise.resolve(drawingApi.clearDrawings(resolvedIdentity.symbol, resolvedIdentity.timeframe)).catch(() => {});
      } else {
        for (const target of fallbackDeleteTargets) {
          if (this.isOperationStale(operation, resolvedIdentity)) return;
          if (this.options.isEphemeralDrawing?.(identity, target.id)) continue;
          const id = target.serverId || target.id;
          if (id && typeof drawingApi.deleteDrawing === 'function') {
            await Promise.resolve(drawingApi.deleteDrawing(id)).catch(() => {});
          }
        }
      }
      if (this.isOperationStale(operation, resolvedIdentity)) return;
      this.persistFor(resolvedIdentity, this.options.getDrawings(identity));
    } finally {
      this.pendingOperations.delete(operation.controller);
    }
  }

  saveSymbol(symbol: string): void {
    const identity = this.options.getCurrentIdentity();
    if (!identity) return;
    const target = { ...identity, symbol };
    this.persistFor(target, this.options.getDrawings(target));
  }

  loadSymbol(symbol: string): void {
    const identity = this.options.getCurrentIdentity();
    this.loadLocal(identity ? { ...identity, symbol } : symbol);
  }

  private resolveIdentity(
    identityOrSymbol: DrawingContextIdentity | string,
  ): DrawingContextIdentity {
    if (typeof identityOrSymbol !== 'string') return { ...identityOrSymbol };
    const currentIdentity = this.options.getCurrentIdentity();
    const timeframe = currentIdentity?.timeframe || this.options.getCurrentTimeframe();
    return {
      contextId: currentIdentity?.contextId || `legacy:${identityOrSymbol}:${timeframe}`,
      symbol: identityOrSymbol,
      timeframe,
      accountScope: this.resolveStorageAccountScope({
        accountScope: currentIdentity?.accountScope,
      }),
    };
  }

  private resolveStorageAccountScope(
    identity: Pick<DrawingContextIdentity, 'accountScope'>,
  ): string | undefined {
    const explicit = identity.accountScope?.trim();
    if (explicit) return explicit;
    if (typeof getCommittedBrokerAccountSessionScope !== 'function') return undefined;
    const committedScope = getCommittedBrokerAccountSessionScope();
    if (
      committedScope
      && ((committedScope.authenticated && Boolean(committedScope.accountId))
        || Boolean(committedScope.brokerId)
        || Boolean(committedScope.serverUrl))
    ) {
      return typeof getCommittedBrokerAccountSessionScopeKey === 'function'
        ? getCommittedBrokerAccountSessionScopeKey(committedScope)
        : undefined;
    }
    return undefined;
  }

  private resolveStorageIdentity(identity: DrawingContextIdentity): DrawingContextIdentity {
    const accountScope = this.resolveStorageAccountScope(identity);
    return accountScope === identity.accountScope
      ? identity
      : { ...identity, accountScope };
  }

  private syncObservedAccountScope(): void {
    const activeScope = this.options.getCurrentIdentity()?.accountScope?.trim() || undefined;
    if (activeScope && this.lastObservedAccountScope && activeScope !== this.lastObservedAccountScope) {
      this.abortPendingOperations();
    }
    if (activeScope) {
      this.lastObservedAccountScope = activeScope;
    }
  }

  private beginAsyncOperation(identity: DrawingContextIdentity): {
    controller: AbortController;
    expectedGlobalEpoch: number;
    expectedLocalEpoch: number;
    expectedAccountScope: string | undefined;
  } {
    this.syncObservedAccountScope();
    const controller = new AbortController();
    this.pendingOperations.add(controller);
    return {
      controller,
      expectedGlobalEpoch: globalSessionEpoch,
      expectedLocalEpoch: this.localEpoch,
      expectedAccountScope: identity.accountScope?.trim() || undefined,
    };
  }

  private isOperationStale(
    operation: {
      controller: AbortController;
      expectedGlobalEpoch: number;
      expectedLocalEpoch: number;
      expectedAccountScope: string | undefined;
    },
    identity: DrawingContextIdentity,
  ): boolean {
    this.syncObservedAccountScope();
    if (
      operation.controller.signal.aborted
      || operation.expectedGlobalEpoch !== globalSessionEpoch
      || operation.expectedLocalEpoch !== this.localEpoch
    ) {
      return true;
    }

    const expectedScope = operation.expectedAccountScope ?? identity.accountScope?.trim();
    const currentIdentityScope = this.options.getCurrentIdentity()?.accountScope?.trim() || undefined;
    if (currentIdentityScope && expectedScope !== currentIdentityScope) {
      return true;
    }

    if (
      typeof getCommittedBrokerAccountSessionScope === 'function'
      && typeof getCommittedBrokerAccountSessionScopeKey === 'function'
    ) {
      const committedScope = getCommittedBrokerAccountSessionScope();
      const committedKey = getCommittedBrokerAccountSessionScopeKey(committedScope);
      if (committedScope.authenticated && committedScope.accountId) {
        if (!expectedScope) return true;
        if (
          (expectedScope.startsWith('authenticated|') || expectedScope.startsWith('anonymous|'))
          && expectedScope !== committedKey
        ) {
          return true;
        }
      } else if (expectedScope && expectedScope.startsWith('authenticated|')) {
        return true;
      }
    }

    return false;
  }
}
