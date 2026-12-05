import { useUiTranslation } from '../hooks/useUiTranslation';
import { useDraggableSheet } from '../hooks/useDraggableSheet';
/**
 * MT5-style Modify Position Dialog
 * Opens from position Modify actions and S/L or T/P controls
 * Matches the MT5 "Order" dialog visual style
 */

import { useState, useEffect, useReducer, useRef, useCallback, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
    Activity,
    ChevronDown,
    ChevronUp,
    Crosshair,
    Grid3X3,
    RotateCcw,
    X,
} from 'lucide-react';
import '../styles/modify-position-dialog.css';
import { commitPartialPositionClose, useAppStore, useTick } from '../store/useAppStore';
import api from '../services/api';
import { captureTradeOrderIntent } from '../services/orderLatencyTelemetry';
import { describeProtectionRefusal, formatOrderError } from '../utils/orderError';
import { handleStalePositionRefusal, requestPositionsRefresh } from '../utils/stalePositionRefusal';
import { refreshHistoryAfterFill } from '../app/trading/tradeHistoryFreshness';
import {
    defaultProtectionLevel,
    isOnTickGrid,
    pendingOrderPriceViolation,
    protectionLevelViolation,
    readKnownPriceDigits,
    roundProtectionLevelToGrid,
} from '../utils/tradeLevelDrag';
import { readTradeValidationQuote } from '../services/tradeValidationQuote';
import {
    readRegisteredSymbolContractSpec,
    readRegisteredSymbolPriceSpec,
    readRegisteredSymbolStopsLevel,
    readRegisteredSymbolVolumeSpec,
} from '../services/dailyChangePriceModeRegistry';
import { normalizeTradeVolume, resolveTradeVolumeConstraints } from '../utils/tradeVolume';
import { getFallbackSymbolDescription } from '../utils/symbolDescription';
import {
    getCommittedBrokerAccountSessionScope,
    getCommittedBrokerAccountSessionScopeKey,
    onCommittedBrokerAccountSessionScopeChange,
} from '../services/brokerSession';

interface ModifyPositionDialogProps {
    isOpen: boolean;
    onClose: (modifiedSl?: number, modifiedTp?: number, modifiedComment?: string) => void;
    /** Shared App close coordinator; keeps every single-close entry point consistent. */
    onClosePosition?: (id: number, volume?: number) => Promise<boolean> | boolean | void;
    initialMode?: 'modify' | 'close';
    kind?: 'position' | 'pending-order';
    position: {
        id: number;
        symbol: string;
        side: 'BUY' | 'SELL';
        orderType?: string;
        volume: number;
        openPrice: number;
        limitPrice?: number | null;
        sl: number;
        tp: number;
        expiry?: number | null;
        timeInForce?: 'GTC' | 'DAY' | 'GTD';
        stateVersion?: number;
        comment?: string;
    } | null;
}

type ModifyDialogKind = NonNullable<ModifyPositionDialogProps['kind']>;
type ModifyPosition = NonNullable<ModifyPositionDialogProps['position']>;

type ModifyDialogSessionContext = {
    dialogKey: string;
    sessionScope: string;
    accountId: unknown;
    isAuthenticated: unknown;
};

const getCurrentBrokerAccountSessionScopeKey = (): string => (
    getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope())
);

const readStoreSessionSnapshot = (): { accountId: unknown; isAuthenticated: unknown } => {
    const storeApi = useAppStore as unknown as {
        getState?: () => { accountId?: unknown; isAuthenticated?: unknown };
    };
    const state = typeof storeApi?.getState === 'function' ? storeApi.getState() : undefined;
    return {
        accountId: state?.accountId,
        isAuthenticated: state?.isAuthenticated,
    };
};

const getModifyDialogKey = (position: ModifyPosition, kind: ModifyDialogKind): string => (
    `${kind}:${position.id}:${String(position.symbol).trim().toUpperCase()}`
);

const STALE_MODIFY_DIALOG_ERROR = 'Trading session changed. Reopen the position and try again.';

interface MiniChartSample {
    bid: number;
    ask: number;
    timestamp: number;
}

interface MiniChartState {
    key: string | null;
    samples: MiniChartSample[];
}

interface MiniMarketDepthLevel {
    side: 'ASK' | 'BID';
    price: number;
    volume: number;
    intensity: number;
    isBest: boolean;
}

type MiniChartAction =
    | { type: 'reset'; key: string }
    | { type: 'clear' }
    | { type: 'append'; key: string; sample: MiniChartSample };

const MAX_MINI_CHART_SAMPLES = 60;
const initialMiniChartState: MiniChartState = { key: null, samples: [] };

const getMiniChartKey = (position: ModifyPosition, kind: ModifyDialogKind) => {
    return `${kind}:${position.id}:${position.symbol}`;
};

const isSameMiniChartSample = (left: MiniChartSample, right: MiniChartSample) => {
    return left.bid === right.bid && left.ask === right.ask && left.timestamp === right.timestamp;
};

const appendMiniChartSample = (samples: MiniChartSample[], sample: MiniChartSample) => {
    const lastSample = samples[samples.length - 1];
    if (lastSample && isSameMiniChartSample(lastSample, sample)) {
        return samples;
    }

    return [...samples, sample].slice(-MAX_MINI_CHART_SAMPLES);
};

const miniChartReducer = (state: MiniChartState, action: MiniChartAction): MiniChartState => {
    switch (action.type) {
        case 'clear':
            if (state.key === null && state.samples.length === 0) return state;
            return initialMiniChartState;
        case 'reset':
            if (state.key === action.key && state.samples.length === 0) return state;
            return { key: action.key, samples: [] };
        case 'append': {
            const baseSamples = state.key === action.key ? state.samples : [];
            const nextSamples = appendMiniChartSample(baseSamples, action.sample);
            if (state.key === action.key && nextSamples === state.samples) return state;
            return { key: action.key, samples: nextSamples };
        }
        default:
            return state;
    }
};

const getSymbolFullName = (symbol: string) => {
    const desc = getFallbackSymbolDescription(symbol);
    return desc ? `${symbol}, ${desc}` : symbol;
};

const readPositiveContractNumber = (value: unknown): number | null => {
    const parsed = typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const readContractUnitText = (value: unknown): string | null => (
    typeof value === 'string' && value.trim() ? value.trim() : null
);

// TERM-DIGITS-WL: contract size/unit come only from broker data (the scoped
// instrument catalog, then the position row). Unknown stays null and the
// volume description renders an honest unknown; never a symbol-name table.
const resolvePositionContractSpec = (position: ModifyPosition): { contractSize: number | null; contractUnit: string | null } => {
    const registered = readRegisteredSymbolContractSpec(position.symbol);
    const row = position as {
        contractSize?: unknown;
        contract_size?: unknown;
        contractSizeUnit?: unknown;
        contract_size_unit?: unknown;
        contractUnit?: unknown;
        contract_unit?: unknown;
    };
    return {
        contractSize: registered.contractSize
            ?? readPositiveContractNumber(row.contractSize)
            ?? readPositiveContractNumber(row.contract_size),
        contractUnit: registered.contractUnit
            ?? readContractUnitText(row.contractSizeUnit)
            ?? readContractUnitText(row.contract_size_unit)
            ?? readContractUnitText(row.contractUnit)
            ?? readContractUnitText(row.contract_unit),
    };
};

const formatPositionVolumeDescription = (
    volume: number,
    contractSize: number | null,
    contractUnit: string | null,
): string => {
    if (contractSize === null) return '—';
    const contractAmount = volume * contractSize;
    const amountText = Number.isInteger(contractAmount) ? contractAmount.toFixed(0) : contractAmount.toFixed(2);
    return contractUnit ? `${amountText} ${contractUnit}` : amountText;
};

const getErrorMessage = (err: unknown) => formatOrderError(err);

const clamp = (value: number, min: number, max: number) => {
    return Math.min(Math.max(value, min), max);
};

const formatChartTime = (timestamp: number) => {
    const date = new Date(timestamp);
    const hours = date.getHours().toString().padStart(2, '0');
    const minutes = date.getMinutes().toString().padStart(2, '0');
    const seconds = date.getSeconds().toString().padStart(2, '0');
    return `${hours}:${minutes}:${seconds}`;
};

const normalizeChartTimestamp = (timestamp: number | undefined, fallbackTimestamp?: number) => {
    const rawTimestamp = typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0
        ? timestamp
        : fallbackTimestamp ?? Date.now();

    return rawTimestamp > 1_000_000_000_000 ? rawTimestamp : rawTimestamp * 1000;
};

const isFutureEpochMs = (timestampMs: number) => Number.isFinite(timestampMs) && timestampMs > Date.now();

const buildMiniMarketDepthLevels = (
    bid: number,
    ask: number,
    volume: number,
    digits: number | null
) => {
    // Illustrative ladder only. Unknown broker precision collapses it onto
    // the live best quotes instead of spacing it by a guessed point.
    const point = digits === null ? 0 : Math.pow(10, -digits);
    const baseVolume = Math.max(volume, 0.01);
    const largeVolume = Math.max(2, baseVolume * 17_000);
    const smallVolume = Math.max(0.01, baseVolume * 200);
    const volumes = [largeVolume, smallVolume, smallVolume, largeVolume];
    const maxVolume = Math.max(...volumes);

    const createLevel = (
        side: MiniMarketDepthLevel['side'],
        price: number,
        levelVolume: number,
        index: number
    ): MiniMarketDepthLevel => ({
        side,
        price,
        volume: levelVolume,
        intensity: Math.max(8, (levelVolume / maxVolume) * 100),
        isBest: index === 0,
    });

    const asks = volumes.map((levelVolume, index) => (
        createLevel('ASK', ask + (volumes.length - 1 - index) * point, levelVolume, index)
    ));
    const bids = volumes.map((levelVolume, index) => (
        createLevel('BID', bid - index * point, levelVolume, index)
    ));

    return { asks, bids };
};

const MarketDepthIcon = () => (
    <svg
        width="13"
        height="13"
        viewBox="0 0 14 14"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
    >
        <path
            d="M2 3.25H6.2M2 7H4.8M2 10.75H6.8M12 3.25H8.8M12 7H7.4M12 10.75H9.4"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
        />
    </svg>
);

const focusableSelector = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

const getFocusableElements = (container: HTMLElement) => {
    return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter((element) => {
        if (element.getAttribute('aria-disabled') === 'true') return false;
        if (element.closest('[aria-hidden="true"], [inert]')) return false;
        return element.tabIndex >= 0 && element.getClientRects().length > 0;
    });
};

export function ModifyPositionDialog(props: ModifyPositionDialogProps) {
    if (!props.isOpen || !props.position) return null;
    // A new opening or position identity owns a fresh draft before its first
    // commit. Quote/position refreshes for the same identity preserve edits.
    return <ModifyPositionDialogContent
        key={`${getModifyDialogKey(props.position, props.kind ?? 'position')}:${props.initialMode ?? 'modify'}`}
        {...props}
        position={props.position}
    />;
}

function ModifyPositionDialogContent({ isOpen, onClose, onClosePosition, initialMode = 'modify', position, kind = 'position' }: Omit<ModifyPositionDialogProps, 'position'> & { position: ModifyPosition }) {
    const tr = useUiTranslation();
    // Same tick Market Watch rows display (app store, tick lookup). The fresh
    // quote (null when stale or missing) drives seeding and red marking; submit
    // re-reads it and, without a fresh quote, sends the changed levels for the
    // server to decide.
    const tick = useTick(position.symbol);
    // Render-time read of the shared quote (same key and stamp as submit). Store changes re-render via useTick.
    const liveQuote = readTradeValidationQuote(position.symbol);
    // Price geometry from the symbol's own broker data only: the loaded
    // instrument catalog (scoped registry), then the position row. Never
    // the symbol-name table nor quote digits (the tick normalizer may fill
    // those from the name table): when precision is unknown every path below
    // shows and sends the value exactly as typed (no rounding).
    const registeredPriceSpec = readRegisteredSymbolPriceSpec(position.symbol);
    const specDigits = registeredPriceSpec.digits
        ?? readKnownPriceDigits((position as { digits?: unknown })?.digits);
    const specTickSize = (registeredPriceSpec.digits === null ? null : registeredPriceSpec.tickSize)
        ?? readPositiveContractNumber((position as { tickSize?: unknown; tick_size?: unknown })?.tickSize ?? (position as { tick_size?: unknown })?.tick_size);
    const [dialogMode, setDialogMode] = useState<'modify' | 'close'>(() => (
      kind === 'position' && initialMode === 'close' ? 'close' : 'modify'
    ));
    const isCloseMode = kind === 'position' && dialogMode === 'close';
    const registeredVolumeSpec = readRegisteredSymbolVolumeSpec(position.symbol);
    const resolvedVolumeStep = readPositiveContractNumber(
        (position as { volumeStep?: unknown; volume_step?: unknown; stepVolume?: unknown }).volumeStep
        ?? (position as { volume_step?: unknown }).volume_step
        ?? (position as { stepVolume?: unknown }).stepVolume,
    ) ?? registeredVolumeSpec?.volumeStep ?? 0.01;
    const dialogVolumeConstraints = resolveTradeVolumeConstraints({
        minVolume: registeredVolumeSpec?.minVolume ?? resolvedVolumeStep,
        maxVolume: isCloseMode ? position.volume : registeredVolumeSpec?.maxVolume,
        volumeStep: resolvedVolumeStep,
    });
    const formatPositionVolume = (value: number): string => value.toFixed(dialogVolumeConstraints.precision);
    const resolvedStopsLevelTicks = Number(
        (position as { stopsLevel?: unknown })?.stopsLevel
        ?? (position as { stops_level?: unknown })?.stops_level
        ?? (tick as { stopsLevel?: unknown } | null)?.stopsLevel
        ?? (tick as { stops_level?: unknown } | null)?.stops_level
        ?? readRegisteredSymbolStopsLevel(position.symbol),
    ) || 0;
    // Seed an empty SL/TP on the VALID side (never '0.00'), from the FRESH live quote
    // only. Without a fresh quote the field stays blank: the open price is an entry,
    // not a close, and is never used as one. Inputs are disabled only when there is
    // neither a raw store tick nor an open price, shown with a visible reason.
    const tickBid = liveQuote?.bid ?? 0;
    const tickAsk = liveQuote?.ask ?? 0;
    const rawTickHasSide = (Number((tick as { bid?: unknown } | null)?.bid) || 0) > 0
        || (Number((tick as { ask?: unknown } | null)?.ask) || 0) > 0;
    const hasProtectionReference = rawTickHasSide || position.openPrice > 0;
    const seedProtectionLevel = (role: 'SL' | 'TP'): string => {
      // Pending orders keep blank SL/TP unset unless the trader enters one;
      // seeding from the live quote would place SL/TP relative to market
      // rather than the pending trigger price.
      if (kind === 'pending-order') return '';
      // No spec digits: cannot round or step, so seed nothing (blank). The
      // submit path sends UNROUNDED and the server validates the grid.
      if (specDigits === null) return '';
      if (!liveQuote) return '';
      const seeded = defaultProtectionLevel({
        side: String(position.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        role,
        bid: tickBid,
        ask: tickAsk,
        digits: specDigits,
        tickSize: specTickSize,
        distancePoints: (position as { stopsLevel?: unknown })?.stopsLevel
          ?? (position as { stops_level?: unknown })?.stops_level
          ?? (tick as { stopsLevel?: unknown } | null)?.stopsLevel
          ?? readRegisteredSymbolStopsLevel(position.symbol),
      });
      return seeded !== null ? roundProtectionLevelToGrid(seeded, specDigits, specTickSize).toFixed(specDigits) : '';
    };
    const fmtExisting = (value: number): string => (specDigits === null ? String(value) : value.toFixed(specDigits));
    const existingSlStr = position.sl > 0 ? fmtExisting(position.sl) : '';
    const existingTpStr = position.tp > 0 ? fmtExisting(position.tp) : '';
    const [slDraft, setSlDraft] = useState<string | null>(() => (position.sl > 0 ? existingSlStr : null));
    const [tpDraft, setTpDraft] = useState<string | null>(() => (position.tp > 0 ? existingTpStr : null));
    const [slAutoSeed] = useState<string>(() => (position.sl > 0 ? '' : seedProtectionLevel('SL')));
    const [tpAutoSeed] = useState<string>(() => (position.tp > 0 ? '' : seedProtectionLevel('TP')));
    const dialogSideInitial: 'BUY' | 'SELL' = String(position.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
    const resolveEffectiveAutoSeed = (role: 'SL' | 'TP', initialSeed: string): string => {
        if (!initialSeed) return '';
        if (kind !== 'position' || isCloseMode || !liveQuote || specDigits === null) return initialSeed;
        const parsedSeed = Number.parseFloat(initialSeed) || 0;
        if (!(parsedSeed > 0)) return initialSeed;
        const staleViolation = protectionLevelViolation({
            side: dialogSideInitial,
            role,
            price: parsedSeed,
            bid: liveQuote.bid,
            ask: liveQuote.ask,
            digits: specDigits,
            tickSize: specTickSize,
        });
        if (!staleViolation) return initialSeed;
        return seedProtectionLevel(role) || initialSeed;
    };
    const sl = slDraft !== null ? slDraft : resolveEffectiveAutoSeed('SL', slAutoSeed);
    const tp = tpDraft !== null ? tpDraft : resolveEffectiveAutoSeed('TP', tpAutoSeed);
    // Pending-order entry price + expiry (pending kind only; positions keep
    // their fill price and have no expiry).
    const [priceStr, setPriceStr] = useState(() => position.openPrice > 0 ? fmtExisting(position.openPrice) : '');
    const [limitPriceStr, setLimitPriceStr] = useState(() => (
      typeof position.limitPrice === 'number' && position.limitPrice > 0
        ? fmtExisting(position.limitPrice)
        : ''
    ));
    const [pendingExpiryMode, setPendingExpiryMode] = useState<'GTC' | 'TODAY' | 'SPECIFIED'>(() => {
      if (position.timeInForce === 'DAY') return 'TODAY';
      if (position.timeInForce === 'GTD' || (typeof position.expiry === 'number' && position.expiry > 0)) return 'SPECIFIED';
      return 'GTC';
    });
    const [expiryStr, setExpiryStr] = useState(() => {
      if (typeof position.expiry === 'number' && position.expiry > 0) {
        const d = new Date(position.expiry * 1000);
        if (!Number.isNaN(d.getTime())) {
          const pad = (n: number) => String(n).padStart(2, '0');
          return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
        }
      }
      return '';
    });
    const [volumeStr, setVolumeStr] = useState(() => formatPositionVolume(position.volume));
    const [comment, setComment] = useState(() => (position.comment ?? '').slice(0, 31));
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [successMessage, setSuccessMessage] = useState<string | null>(null);
    const clearTransientError = () => {
        setError((prev) => (prev && prev !== STALE_MODIFY_DIALOG_ERROR ? null : prev));
    };
    const setSl = (nextValue: string) => {
        setSlDraft(nextValue);
        clearTransientError();
    };
    const setTp = (nextValue: string) => {
        setTpDraft(nextValue);
        clearTransientError();
    };
    const [showMiniChart, setShowMiniChart] = useState(true);
    const [showMiniMarketDepth, setShowMiniMarketDepth] = useState(false);
    const [showMiniChartGrid, setShowMiniChartGrid] = useState(true);
    const [showMiniChartPriceLines, setShowMiniChartPriceLines] = useState(true);
    const dialogRef = useRef<HTMLDivElement>(null);
    const { dragStyle, dragHandleProps } = useDraggableSheet({ isOpen, elementRef: dialogRef });
    const onCloseRef = useRef(onClose);
    const existingSlNum = position.sl > 0
        ? roundProtectionLevelToGrid(Number.parseFloat(existingSlStr) || position.sl, specDigits, specTickSize)
        : 0;
    const existingTpNum = position.tp > 0
        ? roundProtectionLevelToGrid(Number.parseFloat(existingTpStr) || position.tp, specDigits, specTickSize)
        : 0;
    const initialLevelsRef = useRef({
        sl: existingSlNum,
        tp: existingTpNum,
        comment: (position.comment ?? '').trim().slice(0, 31),
    });
    const committedProtectionInDialogRef = useRef(false);
    const [initialDialogState] = useState(() => ({
        sl: existingSlStr,
        tp: existingTpStr,
        slNum: existingSlNum,
        tpNum: existingTpNum,
        slLevel: position.sl > 0 ? (specDigits !== null ? roundProtectionLevelToGrid(position.sl, specDigits, specTickSize) : position.sl) : 0,
        tpLevel: position.tp > 0 ? (specDigits !== null ? roundProtectionLevelToGrid(position.tp, specDigits, specTickSize) : position.tp) : 0,
        priceStr,
        limitPriceStr,
        pendingExpiryMode,
        expiryStr,
        comment: (position.comment ?? '').trim().slice(0, 31),
    }));
    const isDialogVisible = isOpen && position !== null;
    const dialogKey = isDialogVisible && position ? getModifyDialogKey(position, kind) : null;
    const dialogSessionContextRef = useRef<ModifyDialogSessionContext | null>(null);
    const scheduledCloseTimerRef = useRef<number | null>(null);

    const clearScheduledClose = useCallback(() => {
        if (scheduledCloseTimerRef.current === null) return;
        window.clearTimeout(scheduledCloseTimerRef.current);
        scheduledCloseTimerRef.current = null;
    }, []);

    const isCurrentDialogSession = useCallback((context: ModifyDialogSessionContext | null): context is ModifyDialogSessionContext => {
        if (context === null || dialogSessionContextRef.current !== context) return false;
        if (getCurrentBrokerAccountSessionScopeKey() !== context.sessionScope) return false;
        const currentStore = readStoreSessionSnapshot();
        if (context.accountId !== undefined && currentStore.accountId !== context.accountId) return false;
        if (context.isAuthenticated === true && currentStore.isAuthenticated === false) return false;
        return true;
    }, []);

    const getCurrentMutationContext = useCallback((): ModifyDialogSessionContext | null => {
        const context = dialogSessionContextRef.current;
        if (isCurrentDialogSession(context)) return context;
        setSuccessMessage(null);
        setError(STALE_MODIFY_DIALOG_ERROR);
        return null;
    }, [isCurrentDialogSession]);

    const scheduleClose = useCallback((
        context: ModifyDialogSessionContext,
        close: () => void,
    ) => {
        clearScheduledClose();
        const timerId = window.setTimeout(() => {
            if (scheduledCloseTimerRef.current === timerId) {
                scheduledCloseTimerRef.current = null;
            }
            if (!isCurrentDialogSession(context)) return;
            close();
        }, 600);
        scheduledCloseTimerRef.current = timerId;
    }, [clearScheduledClose, isCurrentDialogSession]);

    const miniChartKey = isOpen && position ? getMiniChartKey(position, kind) : null;
    const [miniChartState, dispatchMiniChart] = useReducer(miniChartReducer, initialMiniChartState);

    const chartContainerRef = useRef<HTMLDivElement | null>(null);
    const [chartDimensions, setChartDimensions] = useState({ width: 310, height: 260 });

    useEffect(() => {
        clearScheduledClose();
        if (!dialogKey) {
            dialogSessionContextRef.current = null;
            return;
        }

        const storeSnapshot = readStoreSessionSnapshot();
        const context: ModifyDialogSessionContext = {
            dialogKey,
            sessionScope: getCurrentBrokerAccountSessionScopeKey(),
            accountId: storeSnapshot.accountId,
            isAuthenticated: storeSnapshot.isAuthenticated,
        };
        dialogSessionContextRef.current = context;

        return () => {
            clearScheduledClose();
            if (dialogSessionContextRef.current === context) {
                dialogSessionContextRef.current = null;
            }
        };
    }, [clearScheduledClose, dialogKey]);

    useEffect(() => {
        const invalidateForSessionTransition = () => {
            clearScheduledClose();
            dialogSessionContextRef.current = null;
            setIsSubmitting(false);
            setSuccessMessage(null);
            setError(null);
        };

        const unsubScope = onCommittedBrokerAccountSessionScopeChange(invalidateForSessionTransition);
        const storeApi = useAppStore as unknown as {
            getState?: () => { accountId?: unknown; isAuthenticated?: unknown };
            subscribe?: (listener: (state: { accountId?: unknown; isAuthenticated?: unknown }) => void) => () => void;
        };
        if (typeof storeApi?.subscribe !== 'function' || typeof storeApi?.getState !== 'function') {
            return unsubScope;
        }
        let prevAccountId = storeApi.getState().accountId;
        let prevIsAuthenticated = storeApi.getState().isAuthenticated;
        const unsubStore = storeApi.subscribe((state) => {
            if (state.accountId === prevAccountId && state.isAuthenticated === prevIsAuthenticated) return;
            prevAccountId = state.accountId;
            prevIsAuthenticated = state.isAuthenticated;
            invalidateForSessionTransition();
        });
        return () => {
            unsubScope();
            unsubStore();
        };
    }, [clearScheduledClose]);

    useEffect(() => {
        const container = chartContainerRef.current;
        if (!container) return;
        const measure = (width: number, height: number) => {
            const nextWidth = Math.round(width);
            const nextHeight = Math.round(height);
            if (nextWidth > 50 && nextHeight > 50) {
                setChartDimensions((prev) => (
                    prev.width === nextWidth && prev.height === nextHeight
                        ? prev
                        : { width: nextWidth, height: nextHeight }
                ));
            }
        };
        const rect = container.getBoundingClientRect();
        measure(rect.width, rect.height);
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver((entries) => {
            for (const entry of entries) {
                measure(entry.contentRect.width, entry.contentRect.height);
            }
        });
        observer.observe(container);
        return () => observer.disconnect();
    }, [isDialogVisible, showMiniChart, showMiniMarketDepth]);

    useEffect(() => {
        if (!miniChartKey) {
            dispatchMiniChart({ type: 'clear' });
            return;
        }

        dispatchMiniChart({ type: 'reset', key: miniChartKey });
    }, [miniChartKey]);

    useEffect(() => {
        if (!miniChartKey || !tick || !Number.isFinite(tick.bid) || !Number.isFinite(tick.ask)) {
            return;
        }

        dispatchMiniChart({
            type: 'append',
            key: miniChartKey,
            sample: {
                bid: tick.bid,
                ask: tick.ask,
                timestamp: normalizeChartTimestamp(tick.timestamp),
            },
        });
    }, [miniChartKey, tick]);

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        if (!isDialogVisible) return;

        const previousFocusedElement = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;

        const focusDialog = () => {
            const dialog = dialogRef.current;
            if (!dialog) return;
            if (document.activeElement && dialog.contains(document.activeElement)) return;
            dialog.focus({ preventScroll: true });
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (shouldIgnoreShortcutEvent(event) || !isShortcutOwnedBy(event, dialogRef.current)) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onCloseRef.current();
                return;
            }

            if (event.key !== 'Tab') {
                return;
            }

            const dialog = dialogRef.current;
            if (!dialog) return;

            const focusableElements = getFocusableElements(dialog);
            if (focusableElements.length === 0) {
                event.preventDefault();
                dialog.focus({ preventScroll: true });
                return;
            }

            const activeElement = document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
            const activeIndex = activeElement ? focusableElements.indexOf(activeElement) : -1;
            const firstElement = focusableElements[0];
            const lastElement = focusableElements[focusableElements.length - 1];

            if (event.shiftKey && activeIndex <= 0) {
                event.preventDefault();
                lastElement.focus({ preventScroll: true });
                return;
            }

            if (!event.shiftKey && activeIndex === focusableElements.length - 1) {
                event.preventDefault();
                firstElement.focus({ preventScroll: true });
                return;
            }

            if (!event.shiftKey && activeIndex === -1) {
                event.preventDefault();
                firstElement.focus({ preventScroll: true });
            }
        };

        const animationFrameId = window.requestAnimationFrame(focusDialog);
        document.addEventListener('keydown', handleKeyDown, true);

        return () => {
            window.cancelAnimationFrame(animationFrameId);
            document.removeEventListener('keydown', handleKeyDown, true);
            if (
                previousFocusedElement
                && previousFocusedElement !== document.body
                && document.contains(previousFocusedElement)
            ) {
                previousFocusedElement.focus({ preventScroll: true });
            }
        };
    }, [isDialogVisible]);

    if (!isOpen || !position) return null;

    // Render-path digits: the same broker spec digits, nullable. Display
    // helpers below render raw values when precision is unknown.
    const digits = specDigits;
    // No minimum-distance notice: the gateway checks side + grid only
    // (rules_modify.go), so the dialog does not advertise a points distance.
    const fmtPrice = (value: number): string => (digits === null ? String(value) : value.toFixed(digits));
    const priceStepAttr = digits === null ? 'any' : Math.pow(10, -digits).toString();
    const previousMiniChartSample = miniChartKey && miniChartState.key === miniChartKey
        ? miniChartState.samples[miniChartState.samples.length - 1]
        : undefined;
    const currentMiniChartSample: MiniChartSample = tick && Number.isFinite(tick.bid) && Number.isFinite(tick.ask)
        ? {
            bid: tick.bid,
            ask: tick.ask,
            timestamp: normalizeChartTimestamp(tick.timestamp, previousMiniChartSample?.timestamp),
        }
        : previousMiniChartSample ?? {
            bid: position.openPrice,
            ask: position.openPrice,
            // eslint-disable-next-line react-hooks/purity -- fallback timestamp for initial synthetic mini-chart point before first tick arrives
            timestamp: Date.now(),
        };
    const miniChartSamples = miniChartKey
        ? appendMiniChartSample(
            miniChartState.key === miniChartKey ? miniChartState.samples : [],
            currentMiniChartSample
        )
        : [currentMiniChartSample];
    const latestMiniChartSample = miniChartSamples[miniChartSamples.length - 1] ?? currentMiniChartSample;
    const bid = latestMiniChartSample.bid;
    const ask = latestMiniChartSample.ask;
    // Spread in points needs the broker point; unknown precision shows a dash.
    const spreadPointsLabel = digits === null
        ? '—'
        : String(Math.max(0, Math.round((ask - bid) * Math.pow(10, digits))));
    // Live red marking while typing: a level on the broker-invalid side or
    // off the price grid is marked with the reason before submit.
    const dialogSide = String(position.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
    const isStopLimitOrder = kind === 'pending-order'
        && String(position.orderType ?? '').toLowerCase().includes('stop_limit');
    const parseFiniteInput = (raw: string): number | null => {
        if (raw.trim() === '') return null;
        const parsed = Number.parseFloat(raw);
        return Number.isFinite(parsed) ? parsed : null;
    };
    const parsedSlInput = parseFiniteInput(sl);
    const parsedTpInput = parseFiniteInput(tp);
    const slNegativeError = parsedSlInput !== null && parsedSlInput < 0 ? 'Stop Loss cannot be negative' : null;
    const tpNegativeError = parsedTpInput !== null && parsedTpInput < 0 ? 'Take Profit cannot be negative' : null;
    const parsedPendingPrice = Number.parseFloat(priceStr) || 0;
    const parsedPendingLimitPrice = isStopLimitOrder ? (Number.parseFloat(limitPriceStr) || 0) : 0;
    const pendingValidationRef = (isStopLimitOrder && parsedPendingLimitPrice > 0)
        ? parsedPendingLimitPrice
        : (parsedPendingPrice > 0 ? parsedPendingPrice : position.openPrice);
    const validatePendingProtectionField = (role: 'SL' | 'TP', rawValue: string): string | null => {
        const level = parseFiniteInput(rawValue);
        if (level === null) return null;
        if (level < 0) return `${role === 'SL' ? 'Stop Loss' : 'Take Profit'} cannot be negative`;
        if (level === 0) return null;
        if (specDigits !== null && !isOnTickGrid(level, specDigits, specTickSize)) {
            return `${role} ${level.toFixed(specDigits)} must be on the ${specDigits}-digit price grid`;
        }
        return pendingOrderPriceViolation({
            orderType: '',
            side: dialogSide,
            price: pendingValidationRef,
            sl: role === 'SL' ? level : undefined,
            tp: role === 'TP' ? level : undefined,
            bid: 0,
            ask: 0,
            digits: specDigits,
            tickSize: specTickSize,
            stopsLevelTicks: resolvedStopsLevelTicks,
        });
    };
    const pendingPriceViolation = kind === 'pending-order' && parsedPendingPrice > 0
        ? (
            specDigits !== null && !isOnTickGrid(parsedPendingPrice, specDigits, specTickSize)
                ? `Price ${parsedPendingPrice.toFixed(specDigits)} must be on the ${specDigits}-digit price grid`
                : pendingOrderPriceViolation({
                    orderType: String(position.orderType ?? ''),
                    side: dialogSide,
                    price: parsedPendingPrice,
                    limitPrice: isStopLimitOrder ? parsedPendingLimitPrice : undefined,
                    bid: liveQuote?.bid ?? 0,
                    ask: liveQuote?.ask ?? 0,
                    digits: specDigits,
                    tickSize: specTickSize,
                    stopsLevelTicks: resolvedStopsLevelTicks,
                })
        )
        : null;
    // Marking uses the fresh quote only; without one nothing is marked here and
    // submit sends the changed levels for the server to decide.
    const slViolation = slNegativeError ?? (kind === 'pending-order'
        ? validatePendingProtectionField('SL', sl)
        : (kind === 'position' && liveQuote ? protectionLevelViolation({
            side: dialogSide, role: 'SL', price: parseFloat(sl) || 0,
            bid: liveQuote.bid, ask: liveQuote.ask, digits: specDigits, tickSize: specTickSize,
        }) : null));
    const tpViolation = tpNegativeError ?? (kind === 'pending-order'
        ? validatePendingProtectionField('TP', tp)
        : (kind === 'position' && liveQuote ? protectionLevelViolation({
            side: dialogSide, role: 'TP', price: parseFloat(tp) || 0,
            bid: liveQuote.bid, ask: liveQuote.ask, digits: specDigits, tickSize: specTickSize,
        }) : null));
    // Shared grid rounding for every submit path (modify + hedge market
    // order): spec digits only. Unknown precision sends UNROUNDED — the
    // server validates the grid; the client never guesses by symbol name.
    const roundProtectionLevel = (value: number): number => (
        value > 0 ? roundProtectionLevelToGrid(value, specDigits, specTickSize) : 0
    );
    const normalizeProtectionInputLevel = (raw: string): number | null => {
        const trimmed = raw.trim();
        if (!trimmed) return 0;
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed) || parsed < 0) return null;
        return roundProtectionLevel(parsed);
    };
    const isVolumeReadOnly = kind === 'pending-order';
    const displayedVolumeStr = isVolumeReadOnly ? formatPositionVolume(position.volume) : volumeStr;
    const parsedVolume = Number.parseFloat(displayedVolumeStr);
    const actionVolume = Number.isFinite(parsedVolume) && parsedVolume > 0 ? parsedVolume : 0;
    const contractSpec = resolvePositionContractSpec(position);
    const volumeDescription = formatPositionVolumeDescription(actionVolume, contractSpec.contractSize, contractSpec.contractUnit);
    const volumeStep = resolvedVolumeStep;
    const roundVolumeValue = (value: number): number => Math.round(value * 1e8) / 1e8;
    const modifyVolumeConstraints = dialogVolumeConstraints.max !== undefined
        ? { ...dialogVolumeConstraints, max: roundVolumeValue(position.volume + dialogVolumeConstraints.max) }
        : dialogVolumeConstraints;
    const positionVolumeDelta = kind === 'position' && !isCloseMode && Number.isFinite(parsedVolume) && parsedVolume > 0
        ? roundVolumeValue(parsedVolume - position.volume)
        : 0;
    const isPositionVolumeDecrease = positionVolumeDelta < -1e-8;
    const isPositionVolumeIncrease = positionVolumeDelta > 1e-8;
    const positionCloseDelta = isPositionVolumeDecrease ? roundVolumeValue(position.volume - parsedVolume) : 0;
    const positionAddDelta = isPositionVolumeIncrease ? roundVolumeValue(parsedVolume - position.volume) : 0;
    const hasPositionVolumeChange = isPositionVolumeDecrease || isPositionVolumeIncrease;

    const modifyVolumeError = (() => {
        if (kind !== 'position' || isCloseMode) return null;
        if (!Number.isFinite(parsedVolume) || parsedVolume <= 0) {
            return 'Volume must be greater than zero';
        }
        if (Math.abs(parsedVolume - position.volume) <= 1e-8) {
            return null;
        }
        if (dialogVolumeConstraints.min > 0 && parsedVolume < dialogVolumeConstraints.min - 1e-8) {
            return `Volume must be at least ${formatPositionVolume(dialogVolumeConstraints.min)}`;
        }
        if (volumeStep > 0) {
            const nearest = normalizeTradeVolume(parsedVolume, { ...dialogVolumeConstraints, max: undefined });
            const tolerance = 1 / (10 ** (dialogVolumeConstraints.precision + 2));
            if (Math.abs(nearest - parsedVolume) > tolerance) {
                return `Volume must be a multiple of ${volumeStep}`;
            }
        }
        const absDelta = roundVolumeValue(Math.abs(parsedVolume - position.volume));
        if (dialogVolumeConstraints.min > 0 && absDelta < dialogVolumeConstraints.min - 1e-8) {
            return parsedVolume < position.volume
                ? `Volume reduction must be at least ${formatPositionVolume(dialogVolumeConstraints.min)}`
                : `Volume increase must be at least ${formatPositionVolume(dialogVolumeConstraints.min)}`;
        }
        if (
            parsedVolume > position.volume
            && dialogVolumeConstraints.max !== undefined
            && dialogVolumeConstraints.max > 0
            && absDelta > dialogVolumeConstraints.max + 1e-8
        ) {
            return `Volume increase cannot exceed ${formatPositionVolume(dialogVolumeConstraints.max)}`;
        }
        if (volumeStep > 0) {
            const nearestDelta = normalizeTradeVolume(absDelta, { ...dialogVolumeConstraints, max: undefined });
            const tolerance = 1 / (10 ** (dialogVolumeConstraints.precision + 2));
            if (Math.abs(nearestDelta - absDelta) > tolerance) {
                return `Volume change must be a multiple of ${volumeStep}`;
            }
        }
        return null;
    })();

    const closeVolumeError = (() => {
      if (!isCloseMode) return null;
      if (!Number.isFinite(parsedVolume) || parsedVolume <= 0) {
        return 'Close volume must be greater than zero';
      }
      if (parsedVolume > position.volume + 1e-8) {
        return `Close volume cannot exceed position volume (${formatPositionVolume(position.volume)})`;
      }
      const isExactFull = Math.abs(parsedVolume - position.volume) <= 1e-8;
      if (!isExactFull && dialogVolumeConstraints.min > 0 && parsedVolume < dialogVolumeConstraints.min - 1e-8) {
        return `Close volume must be at least ${formatPositionVolume(dialogVolumeConstraints.min)}`;
      }
      if (!isExactFull && volumeStep > 0) {
        const nearest = normalizeTradeVolume(parsedVolume, dialogVolumeConstraints);
        const tolerance = 1 / (10 ** (dialogVolumeConstraints.precision + 2));
        if (Math.abs(nearest - parsedVolume) > tolerance) {
          return `Close volume must be a multiple of ${volumeStep}`;
        }
      }
      return null;
    })();
    const activeVolumeError = isCloseMode ? closeVolumeError : modifyVolumeError;

    const refreshPositionsAfterTrade = () => {
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('rtx:force-refresh-positions'));
            window.dispatchEvent(new CustomEvent('rtx:new-trade-placed'));
        }
    };

    const normalizedSlLevel = normalizeProtectionInputLevel(sl);
    const normalizedTpLevel = normalizeProtectionInputLevel(tp);
    const slDirty = normalizedSlLevel === null
        ? sl !== initialDialogState.sl
        : normalizedSlLevel !== initialDialogState.slLevel;
    const tpDirty = normalizedTpLevel === null
        ? tp !== initialDialogState.tp
        : normalizedTpLevel !== initialDialogState.tpLevel;
    const hasPositionSlChange = slNegativeError !== null
        || (sl !== initialDialogState.sl && roundProtectionLevel(parseFloat(sl) || 0) !== initialDialogState.slNum);
    const hasPositionTpChange = tpNegativeError !== null
        || (tp !== initialDialogState.tp && roundProtectionLevel(parseFloat(tp) || 0) !== initialDialogState.tpNum);
    const isDirty = kind === 'pending-order'
        ? (
            slDirty
            || tpDirty
            || priceStr !== initialDialogState.priceStr
            || limitPriceStr !== initialDialogState.limitPriceStr
            || pendingExpiryMode !== initialDialogState.pendingExpiryMode
            || (pendingExpiryMode === 'SPECIFIED' && expiryStr !== initialDialogState.expiryStr)
        )
        : (
            slDirty
            || tpDirty
            || hasPositionSlChange
            || hasPositionTpChange
            || hasPositionVolumeChange
            || comment.trim() !== initialDialogState.comment
        );
    const dialogTitleId = `modify-position-${position.id}-title`;
    const symbolFieldId = `modify-position-${position.id}-symbol`;
    const typeLabelId = `modify-position-${position.id}-type-label`;
    const typeValueId = `modify-position-${position.id}-type-value`;
    const volumeFieldId = `modify-position-${position.id}-volume`;
    const slFieldId = `modify-position-${position.id}-sl`;
    const slPointsFieldId = `modify-position-${position.id}-sl-points`;
    const tpFieldId = `modify-position-${position.id}-tp`;
    const tpPointsFieldId = `modify-position-${position.id}-tp-points`;
    const priceFieldId = `modify-position-${position.id}-price`;
    const expiryFieldId = `modify-position-${position.id}-expiry`;
    const commentFieldId = `modify-position-${position.id}-comment`;

    const handleSubmit = async () => {
        const mutationContext = getCurrentMutationContext();
        if (!mutationContext) return;

        // No reference price: SL/TP inputs are disabled, and submitting is
        // blocked (fail-closed — never send a blind zero).
        if (!hasProtectionReference) {
            setError(tr("No live price is available to place Stop Loss or Take Profit levels"));
            return;
        }
        if (slNegativeError || tpNegativeError) {
            setError(slNegativeError ?? tpNegativeError);
            return;
        }
        if (kind === 'position' && modifyVolumeError) {
            setError(modifyVolumeError);
            return;
        }
        // Re-validate every changed level (and any active level forwarded on a
        // volume increase) against the latest fresh quote at send time.
        // Local refusal only with a fresh quote: without one the levels are sent
        // and the server decides. Removing a level (0) needs no quote.
        if (kind === 'position') {
            const checkSl = roundProtectionLevel(parseFloat(sl) || 0);
            const checkTp = roundProtectionLevel(parseFloat(tp) || 0);
            const levelsToValidate = [
                {
                    role: 'SL' as const,
                    price: checkSl,
                    shouldCheck: checkSl > 0 && (checkSl !== initialLevelsRef.current.sl || isPositionVolumeIncrease),
                },
                {
                    role: 'TP' as const,
                    price: checkTp,
                    shouldCheck: checkTp > 0 && (checkTp !== initialLevelsRef.current.tp || isPositionVolumeIncrease),
                },
            ].filter(level => level.shouldCheck);
            if (levelsToValidate.length > 0) {
                // Only a fresh quote validates locally. Without one the levels are sent
                // and the server decides (no local refusal, no local price in the text).
                const sendQuote = readTradeValidationQuote(position.symbol);
                const refusal = sendQuote
                    ? levelsToValidate
                        .map(level => protectionLevelViolation({
                            side: dialogSide,
                            role: level.role,
                            price: level.price,
                            bid: sendQuote.bid,
                            ask: sendQuote.ask,
                            digits: specDigits,
                            tickSize: specTickSize,
                        }))
                        .find((reason): reason is string => reason !== null)
                    : undefined;
                if (refusal) {
                    setError(refusal);
                    return;
                }
            }
        }
        setIsSubmitting(true);
        setError(null);
        setSuccessMessage(null);

        // Round free-typed levels to the symbol grid before sending
        // (same normalization the drag path applies; the backend
        // requires on-grid values). Declared outside try so the catch can
        // name the offending level. Shared with handleMarketOrder below.
        const roundLevel = roundProtectionLevel;
        const slVal = roundLevel(parseFloat(sl) || 0);
        const tpVal = roundLevel(parseFloat(tp) || 0);
        let appliedProtectionModify = false;
        try {
            const nextComment = comment.trim().slice(0, 31);
            const levelChanges = {
                ...(slVal !== initialLevelsRef.current.sl ? { price_sl: slVal } : {}),
                ...(tpVal !== initialLevelsRef.current.tp ? { price_tp: tpVal } : {}),
            };
            const hasLevelOrCommentChanges =
                levelChanges.price_sl !== undefined
                || levelChanges.price_tp !== undefined
                || nextComment !== initialLevelsRef.current.comment;

            if (kind === 'pending-order') {
                const priceVal = parseFloat(priceStr) || 0;
                if (!(priceVal > 0)) {
                    setError('Enter a valid order price');
                    setIsSubmitting(false);
                    return;
                }
                const isStopLimit = String(position.orderType ?? '').toLowerCase().includes('stop_limit');
                const limitPriceVal = isStopLimit ? (parseFloat(limitPriceStr) || 0) : undefined;
                if (isStopLimit && !(limitPriceVal && limitPriceVal > 0)) {
                    setError('Enter a valid stop-limit price');
                    setIsSubmitting(false);
                    return;
                }
                if (isStopLimit && limitPriceVal && (
                    (dialogSide === 'BUY' && limitPriceVal >= priceVal)
                    || (dialogSide === 'SELL' && limitPriceVal <= priceVal)
                )) {
                    setError(dialogSide === 'BUY'
                        ? 'Stop-limit execution price must be below trigger price'
                        : 'Stop-limit execution price must be above trigger price');
                    setIsSubmitting(false);
                    return;
                }
                const rawSlInput = Number.parseFloat(sl) || 0;
                const rawTpInput = Number.parseFloat(tp) || 0;
                if (specDigits !== null) {
                    if (!isOnTickGrid(priceVal, specDigits, specTickSize)) {
                        setError(`Price ${priceVal.toFixed(specDigits)} must be on the ${specDigits}-digit price grid`);
                        setIsSubmitting(false);
                        return;
                    }
                    if (isStopLimit && limitPriceVal && !isOnTickGrid(limitPriceVal, specDigits, specTickSize)) {
                        setError(`Limit price ${limitPriceVal.toFixed(specDigits)} must be on the ${specDigits}-digit price grid`);
                        setIsSubmitting(false);
                        return;
                    }
                    if (rawSlInput > 0 && !isOnTickGrid(rawSlInput, specDigits, specTickSize)) {
                        setError(`SL ${rawSlInput.toFixed(specDigits)} must be on the ${specDigits}-digit price grid`);
                        setIsSubmitting(false);
                        return;
                    }
                    if (rawTpInput > 0 && !isOnTickGrid(rawTpInput, specDigits, specTickSize)) {
                        setError(`TP ${rawTpInput.toFixed(specDigits)} must be on the ${specDigits}-digit price grid`);
                        setIsSubmitting(false);
                        return;
                    }
                }
                const sendQuote = readTradeValidationQuote(position.symbol);
                const pendingViolation = pendingOrderPriceViolation({
                    orderType: String(position.orderType ?? ''),
                    side: dialogSide,
                    price: priceVal,
                    limitPrice: limitPriceVal,
                    sl: rawSlInput > 0 ? slVal : 0,
                    tp: rawTpInput > 0 ? tpVal : 0,
                    bid: sendQuote?.bid ?? 0,
                    ask: sendQuote?.ask ?? 0,
                    digits: specDigits,
                    tickSize: specTickSize,
                    stopsLevelTicks: resolvedStopsLevelTicks,
                });
                if (pendingViolation) {
                    setError(pendingViolation);
                    setIsSubmitting(false);
                    return;
                }
                let modifyExpiryPayload: { time_in_force?: 'GTC' | 'DAY' | 'GTD'; expiry?: number | null } = {};
                const trimmedExpiry = expiryStr.trim();
                if (pendingExpiryMode === 'GTC') {
                    if ((position.expiry && position.expiry > 0) || initialDialogState.pendingExpiryMode !== 'GTC') {
                        modifyExpiryPayload = { time_in_force: 'GTC', expiry: 0 };
                    }
                } else if (pendingExpiryMode === 'TODAY') {
                    const end = new Date();
                    end.setUTCHours(23, 59, 59, 0);
                    modifyExpiryPayload = { time_in_force: 'DAY', expiry: Math.floor(end.getTime() / 1000) };
                } else if (pendingExpiryMode === 'SPECIFIED' && trimmedExpiry) {
                    const numeric = /^\d+$/.test(trimmedExpiry) ? Number.parseInt(trimmedExpiry, 10) : Number.NaN;
                    const parsedMs = Number.isFinite(numeric) ? numeric * 1000 : Date.parse(trimmedExpiry);
                    if (!isFutureEpochMs(parsedMs)) {
                        setError('Expiration must be in the future');
                        setIsSubmitting(false);
                        return;
                    }
                    modifyExpiryPayload = { time_in_force: 'GTD', expiry: Math.floor(parsedMs / 1000) };
                }
                await api.orders.modifyPendingOrder(position.id, {
                    price: priceVal,
                    ...(limitPriceVal ? { price_limit: limitPriceVal } : {}),
                    price_sl: slVal,
                    price_tp: tpVal,
                    ...modifyExpiryPayload,
                });
                // Refresh the pending list from the backend (the positions
                // patch below does not apply to pending rows).
                try {
                    const loginId = Number.parseInt(String(useAppStore.getState().accountId ?? ''), 10);
                    if (Number.isFinite(loginId) && loginId > 0) {
                        const latest = await api.orders.getPendingOrders(loginId);
                        if (!isCurrentDialogSession(mutationContext)) return;
                        useAppStore.getState().setOrders(latest as unknown as Parameters<ReturnType<typeof useAppStore.getState>['setOrders']>[0]);
                    }
                } catch {
                    // The success message stands; the next poll refreshes.
                }
                if (!isCurrentDialogSession(mutationContext)) return;
                setSuccessMessage('Pending order modified successfully');
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new Event('rtx:force-refresh-positions'));
                }
                const latest = useAppStore.getState().positions.find(p => p.id === position.id);
                const savedSl = levelChanges.price_sl ?? latest?.sl ?? position.sl;
                const savedTp = levelChanges.price_tp ?? latest?.tp ?? position.tp;
                scheduleClose(mutationContext, () => onCloseRef.current(savedSl, savedTp, nextComment));
                return;
            }

            if (!hasLevelOrCommentChanges && !isPositionVolumeDecrease && !isPositionVolumeIncrease) {
                return;
            }

            // Apply SL/TP/comment first so a rejected protection level never
            // triggers an irreversible partial close or volume addition.
            if (hasLevelOrCommentChanges) {
                await api.positions.modifyPosition(position.id, { ...levelChanges, comment: nextComment });
                if (!isCurrentDialogSession(mutationContext)) return;
                appliedProtectionModify = true;
                committedProtectionInDialogRef.current = true;
                initialLevelsRef.current = { sl: slVal, tp: tpVal, comment: nextComment };
                const store = useAppStore.getState();
                store.setPositions(store.positions.map(p =>
                    p.id === position.id ? {
                        ...p,
                        ...(levelChanges.price_sl !== undefined
                            ? { sl: slVal, price_sl: slVal, stopLoss: slVal, stop_loss: slVal } : {}),
                        ...(levelChanges.price_tp !== undefined
                            ? { tp: tpVal, price_tp: tpVal, takeProfit: tpVal, take_profit: tpVal } : {}),
                        comment: nextComment,
                    } : p
                ));
            }

            if (isPositionVolumeDecrease) {
                if (onClosePosition) {
                    const ok = await onClosePosition(position.id, positionCloseDelta);
                    if (!isCurrentDialogSession(mutationContext)) return;
                    if (ok === false) {
                        setError(
                            appliedProtectionModify
                                ? tr('SL/TP updated, but failed to reduce position volume')
                                : tr('Failed to reduce position volume'),
                        );
                        return;
                    }
                } else {
                    const closeResult = await api.positions.closePosition(position.id, positionCloseDelta);
                    if (!isCurrentDialogSession(mutationContext)) return;
                    const resultObj = closeResult && typeof closeResult === 'object'
                        ? (closeResult as { status?: string; closed_volume?: number; volume?: number })
                        : undefined;
                    const closedVol = Number(resultObj?.closed_volume ?? resultObj?.volume ?? positionCloseDelta ?? 0);
                    const existingVol = Number(position.volume ?? (position as { quantity?: number }).quantity ?? 0);
                    const appliedCloseVol = closedVol > 0 && closedVol < existingVol ? closedVol : positionCloseDelta;
                    const remainingVol = Math.max(0, Math.round((existingVol - appliedCloseVol) * 1e8) / 1e8);
                    if (remainingVol > 1e-8 && typeof commitPartialPositionClose === 'function') {
                        commitPartialPositionClose(position.id, remainingVol);
                    }
                    refreshHistoryAfterFill(Number(useAppStore.getState().accountId));
                }
            } else if (isPositionVolumeIncrease) {
                const intentAtMs = captureTradeOrderIntent();
                await api.orders.placeMarketOrder({
                    symbol: position.symbol,
                    side: dialogSide,
                    volume: positionAddDelta,
                    price_sl: slVal > 0 ? slVal : undefined,
                    price_tp: tpVal > 0 ? tpVal : undefined,
                    comment: nextComment || undefined,
                }, { intentAtMs });
                if (!isCurrentDialogSession(mutationContext)) return;
                import('../utils/audio').then((m) => m.playSystemSound(dialogSide === 'SELL' ? 'sell' : 'buy')).catch(() => undefined);
                refreshHistoryAfterFill(Number(useAppStore.getState().accountId));
                refreshPositionsAfterTrade();
            }

            if (!isCurrentDialogSession(mutationContext)) return;
            setSuccessMessage('Position modified successfully');
            if (!isPositionVolumeIncrease && typeof window !== 'undefined') {
                window.dispatchEvent(new Event('rtx:force-refresh-positions'));
            }
            const latest = useAppStore.getState().positions.find(p => p.id === position.id);
            const savedSl = levelChanges.price_sl ?? latest?.sl ?? position.sl;
            const savedTp = levelChanges.price_tp ?? latest?.tp ?? position.tp;
            scheduleClose(
                mutationContext,
                () => (hasLevelOrCommentChanges || committedProtectionInDialogRef.current
                    ? onCloseRef.current(savedSl, savedTp, nextComment)
                    : onCloseRef.current()),
            );
        } catch (err: unknown) {
            if (!isCurrentDialogSession(mutationContext)) return;
            console.error('[Modify] Error:', err);
            // Already closed on the broker: plain message instead of a raw refusal.
            const staleMessage = kind === 'position'
                ? handleStalePositionRefusal(err, position.id, { refresh: requestPositionsRefresh, tr })
                : null;
            if (staleMessage) {
                setError(staleMessage);
                return;
            }
            // Name the offending level against the live quote when the
            // server refused the geometry (never a bare failure message).
            const refusal = kind === 'position' && !appliedProtectionModify ? describeProtectionRefusal(err, {
                side: String(position.side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
                sl: slVal,
                tp: tpVal,
                bid: readTradeValidationQuote(position.symbol)?.bid ?? 0,
                ask: readTradeValidationQuote(position.symbol)?.ask ?? 0,
                digits: specDigits,
            }) : null;
            const baseMessage = refusal ?? getErrorMessage(err);
            if (appliedProtectionModify && (isPositionVolumeDecrease || isPositionVolumeIncrease)) {
                const actionText = isPositionVolumeDecrease
                    ? tr('SL/TP updated, but failed to reduce position volume')
                    : tr('SL/TP updated, but failed to increase position volume');
                setError(baseMessage ? `${actionText}: ${baseMessage}` : actionText);
            } else {
                setError(baseMessage);
            }
        } finally {
            if (isCurrentDialogSession(mutationContext)) {
                setIsSubmitting(false);
            }
        }
    };

    const normalizeVolume = (value: string) => {
        const parsed = Number.parseFloat(value);
        if (!Number.isFinite(parsed) || parsed <= 0) {
            return formatPositionVolume(position.volume);
        }
        if (isCloseMode && parsed >= position.volume - 1e-8) {
            return formatPositionVolume(position.volume);
        }
        const constraints = isCloseMode ? dialogVolumeConstraints : modifyVolumeConstraints;
        const stepped = normalizeTradeVolume(parsed, constraints);
        const bounded = isCloseMode ? Math.min(position.volume, stepped) : stepped;
        return formatPositionVolume(bounded);
    };

    const adjustVolume = (delta: number) => {
        if (isVolumeReadOnly) return;
        const parsed = Number.parseFloat(volumeStr);
        const hasPositiveCurrent = Number.isFinite(parsed) && parsed > 0;
        const base = hasPositiveCurrent
            ? parsed
            : (isCloseMode ? position.volume : dialogVolumeConstraints.min);
        const signedDelta = delta >= 0 ? volumeStep : -volumeStep;
        const candidate = hasPositiveCurrent ? base + signedDelta : base;
        const constraints = isCloseMode ? dialogVolumeConstraints : modifyVolumeConstraints;
        const stepped = normalizeTradeVolume(candidate, constraints);
        const next = isCloseMode ? Math.min(position.volume, stepped) : stepped;
        setVolumeStr(formatPositionVolume(next));
        setError((prev) => (prev && prev !== STALE_MODIFY_DIALOG_ERROR ? null : prev));
    };

    const switchDialogMode = (nextMode: 'modify' | 'close') => {
        setDialogMode(nextMode);
        const parsed = Number.parseFloat(volumeStr);
        if (!Number.isFinite(parsed) || parsed <= 0) {
            setVolumeStr(formatPositionVolume(position.volume));
        } else if (nextMode === 'close' && parsed > position.volume + 1e-8) {
            setVolumeStr(formatPositionVolume(position.volume));
        }
        setError(null);
        setSuccessMessage(null);
    };

    const handleCloseSubmit = async () => {
        if (isSubmitting) return;
        const mutationContext = getCurrentMutationContext();
        if (!mutationContext) return;
        if (closeVolumeError) {
            setError(closeVolumeError);
            return;
        }
        setIsSubmitting(true);
        setError(null);
        setSuccessMessage(null);
        const partialVolume = actionVolume < position.volume - 1e-8 ? actionVolume : undefined;
        try {
            if (onClosePosition) {
                const ok = await onClosePosition(position.id, partialVolume);
                if (!isCurrentDialogSession(mutationContext)) return;
                if (ok === false) {
                    setIsSubmitting(false);
                    return;
                }
            } else {
                const closeResult = await api.positions.closePosition(position.id, partialVolume);
                if (!isCurrentDialogSession(mutationContext)) return;
                const resultObj = closeResult && typeof closeResult === 'object'
                  ? (closeResult as { status?: string; closed_volume?: number; volume?: number })
                  : undefined;
                const closedVol = Number(resultObj?.closed_volume ?? resultObj?.volume ?? partialVolume ?? 0);
                const existingVol = Number(position.volume ?? (position as { quantity?: number }).quantity ?? 0);
                const isPartialClosed = resultObj?.status === 'partial_closed'
                  || (partialVolume !== undefined && existingVol > 0 && existingVol - (closedVol > 0 ? closedVol : partialVolume) > 1e-8);
                if (isPartialClosed && existingVol > 0) {
                  const appliedCloseVol = closedVol > 0 && closedVol < existingVol ? closedVol : (partialVolume ?? 0);
                  const remainingVol = Math.max(0, Math.round((existingVol - appliedCloseVol) * 1e8) / 1e8);
                  if (remainingVol > 1e-8 && typeof commitPartialPositionClose === 'function') {
                    commitPartialPositionClose(position.id, remainingVol);
                  }
                }
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new Event('rtx:force-refresh-positions'));
                }
            }
            onCloseRef.current();
        } catch (err: unknown) {
            if (!isCurrentDialogSession(mutationContext)) return;
            setError(getErrorMessage(err));
            setIsSubmitting(false);
        }
    };

    const handleMarketOrder = async (side: 'BUY' | 'SELL') => {
        if (isSubmitting) return;
        const mutationContext = getCurrentMutationContext();
        if (!mutationContext) return;
        const intentAtMs = captureTradeOrderIntent();
        if (actionVolume <= 0) {
            setError('Volume must be greater than zero');
            return;
        }
        if (dialogVolumeConstraints.min > 0 && actionVolume < dialogVolumeConstraints.min - 1e-8) {
            setError(`Volume must be at least ${formatPositionVolume(dialogVolumeConstraints.min)}`);
            return;
        }
        if (dialogVolumeConstraints.max !== undefined && dialogVolumeConstraints.max > 0 && actionVolume > dialogVolumeConstraints.max + 1e-8) {
            setError(`Volume cannot exceed ${formatPositionVolume(dialogVolumeConstraints.max)}`);
            return;
        }
        if (volumeStep > 0) {
            const nearest = normalizeTradeVolume(actionVolume, dialogVolumeConstraints);
            const tolerance = 1 / (10 ** (dialogVolumeConstraints.precision + 2));
            if (Math.abs(nearest - actionVolume) > tolerance) {
                setError(`Volume must be a multiple of ${volumeStep}`);
                return;
            }
        }
        if (slNegativeError || tpNegativeError) {
            setError(slNegativeError ?? tpNegativeError);
            return;
        }
        // Hedge SL/TP: the same local side check as a modify, against the fresh
        // quote only (order side BUY: Bid, SELL: Ask). Without a fresh quote the
        // levels are sent and the server decides. Out of scope here: new-order
        // placement in useOrderExecution / LastSymbolPanel (follow-up).
        const hedgeSl = roundProtectionLevel(Number.parseFloat(sl) || 0);
        const hedgeTp = roundProtectionLevel(Number.parseFloat(tp) || 0);
        const hedgeQuote = hedgeSl > 0 || hedgeTp > 0 ? readTradeValidationQuote(position.symbol) : null;
        if (hedgeQuote) {
            const hedgeRefusal = [
                { role: 'SL' as const, price: hedgeSl },
                { role: 'TP' as const, price: hedgeTp },
            ]
                .filter(level => level.price > 0)
                .map(level => protectionLevelViolation({
                    side,
                    role: level.role,
                    price: level.price,
                    bid: hedgeQuote.bid,
                    ask: hedgeQuote.ask,
                    digits: specDigits,
                    tickSize: specTickSize,
                }))
                .find((reason): reason is string => reason !== null);
            if (hedgeRefusal) {
                setError(hedgeRefusal);
                return;
            }
        }

        setIsSubmitting(true);
        setError(null);
        setSuccessMessage(null);

        try {
            const slVal = roundProtectionLevel(Number.parseFloat(sl) || 0);
            const tpVal = roundProtectionLevel(Number.parseFloat(tp) || 0);
            await api.orders.placeMarketOrder({
                symbol: position.symbol,
                side,
                volume: actionVolume,
                price_sl: slVal > 0 ? slVal : undefined,
                price_tp: tpVal > 0 ? tpVal : undefined,
                comment: comment.trim().slice(0, 31) || undefined,
            }, { intentAtMs });
            if (!isCurrentDialogSession(mutationContext)) return;
            import('../utils/audio').then((m) => m.playSystemSound(side === 'SELL' ? 'sell' : 'buy')).catch(() => undefined);
            refreshHistoryAfterFill(Number(useAppStore.getState().accountId));
            setSuccessMessage(`${side === 'BUY' ? 'Buy' : 'Sell'} market order placed successfully`);
            refreshPositionsAfterTrade();
            scheduleClose(mutationContext, () => onCloseRef.current());
        } catch (err: unknown) {
            if (!isCurrentDialogSession(mutationContext)) return;
            console.error('[Market Order] Error:', err);
            setError(getErrorMessage(err));
        } finally {
            if (isCurrentDialogSession(mutationContext)) {
                setIsSubmitting(false);
            }
        }
    };

    const resetMiniChartView = () => {
        setShowMiniChart(true);
        setShowMiniChartGrid(true);
        setShowMiniChartPriceLines(true);
    };

    const renderChartToolButton = (
        label: string,
        icon: ReactNode,
        onClick?: () => void,
        options?: { active?: boolean; disabled?: boolean }
    ) => {
        const active = options?.active ?? false;
        const disabled = options?.disabled ?? false;

        return (
            <button
                key={label}
                type="button"
                onClick={onClick}
                disabled={disabled}
                title={tr(label)}
                aria-label={tr(label)}
                aria-pressed={active}
                className="rtx-modify-tool-btn"
            >
                {icon}
            </button>
        );
    };

    const renderMiniChartToolbar = () => (
        <div className="rtx-modify-chart-toolbar">
            <div className="rtx-modify-chart-toolbar__left">
                {renderChartToolButton(
                    showMiniMarketDepth ? 'Hide market depth' : 'Show market depth',
                    <MarketDepthIcon />,
                    () => setShowMiniMarketDepth(value => !value),
                    { active: showMiniMarketDepth }
                )}
                {renderChartToolButton(
                    showMiniChart ? 'Hide chart' : 'Show chart',
                    <Activity size={13} strokeWidth={1.75} />,
                    () => setShowMiniChart(value => !value),
                    { active: showMiniChart }
                )}
                {renderChartToolButton(
                    showMiniChartGrid ? 'Hide grid' : 'Show grid',
                    <Grid3X3 size={13} strokeWidth={1.75} />,
                    () => setShowMiniChartGrid(value => !value),
                    { active: showMiniChartGrid, disabled: !showMiniChart }
                )}
                {renderChartToolButton(
                    showMiniChartPriceLines ? 'Hide price lines' : 'Show price lines',
                    <Crosshair size={13} strokeWidth={1.75} />,
                    () => setShowMiniChartPriceLines(value => !value),
                    { active: showMiniChartPriceLines, disabled: !showMiniChart }
                )}
            </div>
            <div className="rtx-modify-chart-toolbar__right">
                {renderChartToolButton(
                    'Fit chart',
                    <RotateCcw size={12.5} strokeWidth={1.75} />,
                    resetMiniChartView
                )}
            </div>
        </div>
    );

    const renderMiniMarketDepth = () => {
        const { asks, bids } = buildMiniMarketDepthLevels(bid, ask, actionVolume || position.volume, digits);
        const spreadPoints = spreadPointsLabel;

        const renderDepthLevel = (level: MiniMarketDepthLevel) => {
            const isAsk = level.side === 'ASK';
            const barColor = isAsk ? 'rgba(255,77,87,0.32)' : 'rgba(47,140,255,0.32)';
            const rowBackground = isAsk
                ? level.isBest ? 'bg-[#351821]' : 'bg-[#201721]'
                : level.isBest ? 'bg-[#14243f]' : 'bg-[#111c2c]';
            const textColor = isAsk ? 'text-[#ff6a72]' : 'text-[#66a8ff]';
            const tradeBorder = isAsk ? 'border-[#6b3239]' : 'border-[#2e527f]';
            const tradeColor = isAsk ? 'border-t-[#ff7b82]' : 'border-t-[#79b3ff]';

            return (
                <div
                    key={`${level.side}-${level.price}`}
                    className={`rtx-modify-depth-row rtx-modify-depth-row--${isAsk ? 'ask' : 'bid'}${level.isBest ? ' rtx-modify-depth-row--best' : ''} grid h-[19px] grid-cols-[58px_minmax(0,1fr)_28px] border-b border-[#29344a] text-[14px] font-normal ${rowBackground}`}
                >
                    <div className="rtx-modify-depth-volume relative flex min-w-0 items-center justify-end overflow-hidden border-r border-[#29344a] pr-1 font-mono text-[#d7e2f2]">
                        <div
                            className="rtx-modify-depth-bar absolute inset-y-0 left-0"
                            style={{ width: `${level.intensity}%`, backgroundColor: barColor }}
                        />
                        <span className="relative z-10">{level.volume.toFixed(2)}</span>
                    </div>
                    <div className={`rtx-modify-depth-price flex min-w-0 items-center justify-end border-r border-[#29344a] pr-1.5 font-mono ${textColor}`}>
                        {fmtPrice(level.price)}
                    </div>
                    <div className="flex items-center justify-center">
                        <button
                            type="button"
                            className={`rtx-modify-depth-action flex h-[16px] w-[18px] items-center justify-center border bg-[#162030] ${tradeBorder}`}
                            title={tr("Use the Sell or Buy by Market buttons to trade")}
                            aria-label={tr("{{value0}} depth level {{value1}}", { value0: level.side === 'ASK' ? 'Ask' : 'Bid', value1: fmtPrice(level.price) })}
                            onClick={() => setError('Use the Sell by Market or Buy by Market buttons to trade from this dialog.')}
                        >
                            <span className={`h-0 w-0 border-x-[4px] border-t-[5px] border-x-transparent ${tradeColor}`} />
                        </button>
                    </div>
                </div>
            );
        };

        return (
            <div
                role="region"
                aria-label={tr("{{value0}} market depth", { value0: position.symbol })}
                className="rtx-modify-depth flex h-full min-h-0 flex-col overflow-hidden border border-[#334057] bg-[#0d1420]"
            >
                <div className="rtx-modify-depth-header grid h-[24px] shrink-0 grid-cols-[58px_minmax(0,1fr)_28px] border-b border-[#334057] bg-[#121b2a] text-[12px] font-normal text-[#b8c4d6]">
                    <div className="flex items-center justify-center border-r border-[#334057]">{tr("Volume")}</div>
                    <div className="flex items-center justify-center border-r border-[#334057]">{tr("Price")}</div>
                    <div className="flex items-center justify-center">{tr("Trade")}</div>
                </div>
                <div className="flex-1 overflow-hidden">
                    <div className="rtx-modify-depth-empty h-[18px] border-b border-[#29344a] bg-[#0d1420]" />
                    {asks.map(renderDepthLevel)}
                    <div className="rtx-modify-depth-spread flex h-[22px] items-center justify-center border-y border-[#3d4b64] bg-[#111827] font-mono text-[12px] font-normal text-[#8fa2bd]">
                        {tr("Spread ")}{spreadPoints}
                    </div>
                    {bids.map(renderDepthLevel)}
                    <div className="rtx-modify-depth-empty h-[18px] border-b border-[#29344a] bg-[#0d1420]" />
                    <div className="rtx-modify-depth-empty h-[18px] border-b border-[#29344a] bg-[#0d1420]" />
                    <div className="rtx-modify-depth-empty h-[18px] border-b border-[#29344a] bg-[#0d1420]" />
                </div>
            </div>
        );
    };

    // Mini chart renderer
    const renderMiniChart = () => {
        const visibleMiniChartSamples = miniChartSamples;
        const bidData = visibleMiniChartSamples.map(sample => sample.bid);
        const askData = visibleMiniChartSamples.map(sample => sample.ask);
        const timeData = visibleMiniChartSamples.map(sample => sample.timestamp);
        const hasHistory = visibleMiniChartSamples.length >= 2;
        const effectiveBidData = hasHistory ? bidData : [bid, bid];
        const effectiveAskData = hasHistory ? askData : [ask, ask];
        const effectiveTimeData = hasHistory
            ? timeData
            : [latestMiniChartSample.timestamp - 60_000, latestMiniChartSample.timestamp];

        const allPrices = [...effectiveBidData, ...effectiveAskData, bid, ask];
        let rawMin = Math.min(...allPrices);
        let rawMax = Math.max(...allPrices);
        // Display scaling only: broker step when known; unknown precision
        // scales by the live spread / quote magnitude (never a guessed digit).
        const priceStep = digits !== null
            ? Math.pow(10, -digits)
            : Math.max(ask - bid, Math.abs(ask || bid) * 1e-6, Number.EPSILON);
        const observedRange = rawMax - rawMin;
        const currentSpread = Math.max(priceStep, ask - bid);
        const minimumRange = Math.max(priceStep * 10, currentSpread * 3.2);
        if (observedRange < minimumRange) {
            const midpoint = (rawMax + rawMin) / 2;
            rawMin = midpoint - minimumRange / 2;
            rawMax = midpoint + minimumRange / 2;
        }
        const rangePadding = Math.max((rawMax - rawMin) * 0.12, priceStep * 4);
        const min = rawMin - rangePadding;
        const max = rawMax + rangePadding;
        const range = max - min || 1;

        const w = Math.max(220, chartDimensions.width);
        const h = Math.max(180, chartDimensions.height);
        const plotLeft = 0;
        const plotTop = 6;
        const samplePriceStr = fmtPrice(max);
        const tagWidth = Math.max(60, Math.round(samplePriceStr.length * 6.3) + 12);
        const plotRight = Math.max(plotLeft + 80, w - tagWidth - 8);
        const plotBottom = Math.max(plotTop + 60, h - 22);
        const plotWidth = plotRight - plotLeft;
        const plotHeight = plotBottom - plotTop;
        const timeAxisY = h - 7;
        const tagX = plotRight + 4;
        const tagHeight = 17;
        const minTagY = plotTop + 1;
        const maxTagY = plotBottom - tagHeight - 1;
        const gridFractions = [0.1, 0.3, 0.5, 0.7, 0.9];
        const verticalGridFractions = [0.25, 0.5, 0.75];
        const timeFractions = [0, 0.5, 1];
        const chartBackground = 'var(--modify-chart-background, #0f1115)';
        const plotBackground = 'var(--modify-chart-plot, #0f1115)';
        const gridColor = 'var(--modify-chart-grid, rgba(255, 255, 255, 0.055))';
        const axisColor = 'var(--modify-chart-text, #848d9b)';
        const axisBg = 'var(--modify-chart-axis, #14171d)';
        const borderColor = 'var(--modify-chart-border, #252932)';
        const tickColor = 'var(--modify-chart-tick, #2e333f)';
        const askColor = 'var(--modify-chart-ask, #ff5858)';
        const bidColor = 'var(--modify-chart-bid, #4597ff)';

        const toPath = (data: number[]) => {
            return data.map((v, i) => {
                const x = plotLeft + (i / (data.length - 1)) * plotWidth;
                const y = plotBottom - ((v - min) / range) * plotHeight;
                return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
            }).join(' ');
        };

        const toSpreadBandPath = (asks: number[], bids: number[]) => {
            if (asks.length === 0 || bids.length === 0) return '';
            const n = Math.min(asks.length, bids.length);
            const askPoints = asks.slice(0, n).map((v, i) => {
                const x = plotLeft + (i / (n - 1)) * plotWidth;
                const y = plotBottom - ((v - min) / range) * plotHeight;
                return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
            }).join(' ');
            const bidReversePoints = bids.slice(0, n).reverse().map((v, i) => {
                const origIndex = n - 1 - i;
                const x = plotLeft + (origIndex / (n - 1)) * plotWidth;
                const y = plotBottom - ((v - min) / range) * plotHeight;
                return `L${x.toFixed(1)},${y.toFixed(1)}`;
            }).join(' ');
            return `${askPoints} ${bidReversePoints} Z`;
        };

        const toY = (price: number) => plotBottom - ((price - min) / range) * plotHeight;
        const bidY = clamp(toY(bid), plotTop, plotBottom);
        const askY = clamp(toY(ask), plotTop, plotBottom);
        const askTagY = clamp(askY - tagHeight / 2, minTagY, maxTagY);
        const preferredBidTagY = clamp(bidY - tagHeight / 2, minTagY, maxTagY);
        const minTagGap = tagHeight + 2;
        const bidTagY = Math.abs(preferredBidTagY - askTagY) < minTagGap
            ? clamp(
                askTagY + minTagGap <= maxTagY ? askTagY + minTagGap : askTagY - minTagGap,
                minTagY,
                maxTagY
            )
            : preferredBidTagY;

        const getAxisTime = (fraction: number) => {
            const index = Math.round(fraction * (effectiveTimeData.length - 1));
            return formatChartTime(effectiveTimeData[index]);
        };

        const renderPriceTag = (
            label: string,
            y: number,
            tagY: number,
            fill: string,
            textColor = '#ffffff'
        ) => {
            const centerY = tagY + tagHeight / 2;
            const arrowTipX = plotRight;
            const arrowBaseX = tagX;
            return (
                <g key={fill}>
                    {Math.abs(centerY - y) > 3 && (
                        <line x1={plotRight} y1={y} x2={arrowBaseX} y2={centerY} stroke={fill} strokeWidth="1" strokeOpacity="0.6" strokeDasharray="2 2" />
                    )}
                    <polygon
                        points={`${arrowTipX},${y} ${arrowBaseX},${clamp(y - 3, tagY + 1, tagY + tagHeight - 1)} ${arrowBaseX},${clamp(y + 3, tagY + 1, tagY + tagHeight - 1)}`}
                        fill={fill}
                    />
                    <rect x={tagX} y={tagY} width={tagWidth} height={tagHeight} rx={2.5} fill={fill} />
                    <text
                        x={tagX + tagWidth / 2}
                        y={tagY + 11.8}
                        fill={textColor}
                        fontSize="10"
                        fontWeight="600"
                        fontFamily="var(--font-mono), Consolas, monospace"
                        textAnchor="middle"
                    >
                        {tr(label)}
                    </text>
                </g>
            );
        };

        const askTagCenterY = askTagY + tagHeight / 2;
        const bidTagCenterY = bidTagY + tagHeight / 2;

        return (
            <svg
                width={w}
                height={h}
                viewBox={`0 0 ${w} ${h}`}
                className="absolute inset-0 block h-full w-full"
                role="img"
                aria-label={tr("{{value0}} bid and ask tick chart", { value0: position.symbol })}
            >
                <defs>
                    <linearGradient id="rtx-spread-corridor-grad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={askColor} stopOpacity="0.13" />
                        <stop offset="100%" stopColor={bidColor} stopOpacity="0.08" />
                    </linearGradient>
                    <clipPath id="rtx-plot-clip">
                        <rect x={plotLeft} y={plotTop} width={plotWidth} height={plotHeight} />
                    </clipPath>
                </defs>

                <rect x={0} y={0} width={w} height={h} fill={chartBackground} />
                <rect x={plotLeft} y={plotTop} width={plotWidth} height={plotHeight} fill={plotBackground} />

                {/* Right Price Scale & Bottom Time Scale Surfaces */}
                <rect x={plotRight} y={0} width={Math.max(0, w - plotRight)} height={h} fill={axisBg} />
                <rect x={0} y={plotBottom} width={w} height={Math.max(0, h - plotBottom)} fill={axisBg} />

                {/* Grid Lines & Non-Colliding Right Axis Price Labels */}
                {gridFractions.map(f => {
                    const y = plotTop + f * plotHeight;
                    const price = max - f * range;
                    const collidesWithLiveTag = showMiniChartPriceLines && (
                        Math.abs(y - askTagCenterY) < 13 || Math.abs(y - bidTagCenterY) < 13
                    );
                    return (
                        <g key={`price-${f}`}>
                            {showMiniChartGrid && (
                                <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke={gridColor} strokeWidth="1" strokeDasharray="2 3" />
                            )}
                            {!collidesWithLiveTag && (
                                <>
                                    <line x1={plotRight} y1={y} x2={plotRight + 3} y2={y} stroke={tickColor} strokeWidth="1" />
                                    <text
                                        x={plotRight + 6}
                                        y={clamp(y + 3.2, plotTop + 10, plotBottom - 4)}
                                        fill={axisColor}
                                        fontSize="10"
                                        fontWeight="500"
                                        fontFamily="var(--font-mono), Consolas, monospace"
                                    >
                                        {fmtPrice(price)}
                                    </text>
                                </>
                            )}
                        </g>
                    );
                })}

                {showMiniChartGrid && verticalGridFractions.map(f => {
                    const x = plotLeft + f * plotWidth;
                    return (
                        <line
                            key={`time-grid-${f}`}
                            x1={x}
                            y1={plotTop}
                            x2={x}
                            y2={plotBottom}
                            stroke={gridColor}
                            strokeWidth="1"
                            strokeDasharray="2 3"
                        />
                    );
                })}

                {/* Clipped curves & area fills */}
                <g clipPath="url(#rtx-plot-clip)">
                    {/* Subtle Spread Corridor Band between Ask & Bid */}
                    <path d={toSpreadBandPath(effectiveAskData, effectiveBidData)} fill="url(#rtx-spread-corridor-grad)" />

                    {/* Reference Price Horizontal Dashed Lines */}
                    {showMiniChartPriceLines && (
                        <>
                            <line x1={plotLeft} y1={askY} x2={plotRight} y2={askY} stroke={askColor} strokeWidth="1" strokeDasharray="2 3" opacity="0.58" />
                            <line x1={plotLeft} y1={bidY} x2={plotRight} y2={bidY} stroke={bidColor} strokeWidth="1" strokeDasharray="2 3" opacity="0.58" />
                        </>
                    )}

                    {/* Price Curves */}
                    <path d={toPath(effectiveAskData)} fill="none" stroke={askColor} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    <path d={toPath(effectiveBidData)} fill="none" stroke={bidColor} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />

                    {/* Live Current Tick Dots */}
                    <circle cx={plotRight - 2} cy={askY} r="2.2" fill={askColor} />
                    <circle cx={plotRight - 2} cy={askY} r="5" fill={askColor} fillOpacity="0.2" />
                    <circle cx={plotRight - 2} cy={bidY} r="2.2" fill={bidColor} />
                    <circle cx={plotRight - 2} cy={bidY} r="5" fill={bidColor} fillOpacity="0.2" />
                </g>

                {/* Crisp Institutional Scale Dividers */}
                <line x1={plotRight} y1={0} x2={plotRight} y2={plotBottom} stroke={borderColor} strokeWidth="1" />
                <line x1={0} y1={plotBottom} x2={w} y2={plotBottom} stroke={borderColor} strokeWidth="1" />

                {/* Price Tags on Right Axis */}
                {showMiniChartPriceLines && (
                    <>
                        {renderPriceTag(fmtPrice(ask), askY, askTagY, askColor)}
                        {renderPriceTag(fmtPrice(bid), bidY, bidTagY, bidColor)}
                    </>
                )}

                {/* Time Axis */}
                {timeFractions.map(f => {
                    const x = plotLeft + f * plotWidth;
                    const textX = f === 0 ? plotLeft + 6 : f === 1 ? plotRight - 4 : x;
                    const anchor = f === 0 ? 'start' : f === 1 ? 'end' : 'middle';
                    return (
                        <g key={`time-${f}`}>
                            {f > 0 && f < 1 && (
                                <line x1={x} y1={plotBottom} x2={x} y2={plotBottom + 3} stroke={tickColor} strokeWidth="1" />
                            )}
                            <text
                                x={textX}
                                y={timeAxisY}
                                fill={axisColor}
                                fontSize="10"
                                fontWeight="500"
                                fontFamily="var(--font-mono), Consolas, monospace"
                                textAnchor={anchor}
                            >
                                {getAxisTime(f)}
                            </text>
                        </g>
                    );
                })}
            </svg>
        );
    };

    // Format the big price with last digits emphasized
    const formatBigPrice = (price: number, colorClass = '') => {
        const str = fmtPrice(price);
        const splitIdx = digits !== null && digits >= 2 ? str.length - 2 : Math.max(0, str.length - 1);
        const main = str.slice(0, splitIdx);
        const pips = str.slice(splitIdx);
        return (
            <span className={`font-mono ${colorClass}`}>
                <span>{main}</span>
                <strong>{pips}</strong>
            </span>
        );
    };

    // Calculate SL/TP in points from current price (or pending price for pending orders).
    // BUY positions close on Bid (both SL and TP); SELL positions close on Ask.
    // Points math needs real digits; unknown precision shows 0 and disables
    // the points inputs (the price inputs stay usable; submit sends raw).
    const pointsDigitsKnown = digits !== null;
    const protectionPointsRef = kind === 'pending-order'
        ? (parsedPendingPrice > 0 ? parsedPendingPrice : position.openPrice)
        : (dialogSide === 'BUY' ? bid : ask);
    const slPoints = pointsDigitsKnown && sl && parseFloat(sl) > 0 && protectionPointsRef > 0
        ? Math.abs(Math.round((parseFloat(sl) - protectionPointsRef) * Math.pow(10, digits as number)))
        : 0;
    const tpPoints = pointsDigitsKnown && tp && parseFloat(tp) > 0 && protectionPointsRef > 0
        ? Math.abs(Math.round((parseFloat(tp) - protectionPointsRef) * Math.pow(10, digits as number)))
        : 0;

    // Update SL/TP from points input
    const handleSlPointsChange = (points: number) => {
        if (!Number.isFinite(points) || points <= 0) { setSl(''); return; }
        if (digits === null || !(protectionPointsRef > 0)) return;
        const step = Math.pow(10, -digits);
        const val = dialogSide === 'BUY' ? protectionPointsRef - points * step : protectionPointsRef + points * step;
        if (val <= 0) {
            setSl(protectionPointsRef > step ? fmtPrice(step) : '');
            return;
        }
        setSl(fmtPrice(val));
    };

    const handleTpPointsChange = (points: number) => {
        if (!Number.isFinite(points) || points <= 0) { setTp(''); return; }
        if (digits === null || !(protectionPointsRef > 0)) return;
        const step = Math.pow(10, -digits);
        const val = dialogSide === 'BUY' ? protectionPointsRef + points * step : protectionPointsRef - points * step;
        if (val <= 0) {
            setTp(protectionPointsRef > step ? fmtPrice(step) : '');
            return;
        }
        setTp(fmtPrice(val));
    };

    if (typeof document === 'undefined') return null;

    const dialogWidthClass = showMiniMarketDepth ? 'w-[800px]' : 'w-[700px]';
    const chartPanelWidthClass = showMiniMarketDepth ? 'w-[400px]' : 'w-[310px]';

    return createPortal(
        <div className="rtx-modify-overlay sm:p-4">
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={dialogTitleId}
                tabIndex={-1}
                style={dragStyle}
                className={`rtx-modify-dialog ${dialogWidthClass}`}
            >
                {/* Title Bar */}
                <div className="rtx-modify-header" {...dragHandleProps}>
                    <div className="rtx-modify-title-group">
                        <span id={dialogTitleId} className="rtx-modify-title text-[14px] font-normal">
                            {tr("Position: #")}{position.id}
                        </span>
                        <span className={`rtx-modify-badge-side ${position.side === 'SELL' ? 'rtx-modify-badge-side--sell' : 'rtx-modify-badge-side--buy'}`}>
                            {position.side}
                        </span>
                        <span className="rtx-modify-meta-detail">
                            {formatPositionVolume(position.volume)}
                        </span>
                    </div>
                    <button
                        type="button"
                        onClick={() => onClose()}
                        className="rtx-modify-close-btn"
                        aria-label={tr("Close modify position dialog")}
                    >
                        <X size={16} strokeWidth={2} />
                    </button>
                </div>

                {/* Content */}
                <div className="rtx-modify-body">
                    {/* Left: Mini Chart */}
                    <div className={`rtx-modify-chart-panel ${chartPanelWidthClass}`}>
                        {renderMiniChartToolbar()}
                        <div className="rtx-modify-chart-canvas min-h-0 flex-1 bg-[#0f1115] p-0 flex flex-col items-stretch overflow-hidden">
                            {showMiniMarketDepth ? (
                                <div className={showMiniChart ? 'grid h-full min-h-0 grid-cols-[minmax(0,1fr)_154px] gap-1.5' : 'h-full'}>
                                    {showMiniChart && (
                                        <div ref={chartContainerRef} className="relative h-full min-h-[210px] w-full overflow-hidden">
                                            {renderMiniChart()}
                                        </div>
                                    )}
                                    {renderMiniMarketDepth()}
                                </div>
                            ) : (
                                showMiniChart ? (
                                    <div ref={chartContainerRef} className="relative h-full min-h-[210px] w-full overflow-hidden">
                                        {renderMiniChart()}
                                    </div>
                                ) : null
                            )}
                        </div>
                    </div>

                    {/* Right: Form */}
                    <div className="rtx-modify-form-panel">
                        {/* Symbol */}
                        <div className="rtx-modify-field-row">
                            <label htmlFor={symbolFieldId} className="rtx-modify-label text-[14px] font-normal">{tr("Symbol:")}</label>
                            <select
                                id={symbolFieldId}
                                value={position.symbol}
                                onChange={() => undefined}
                                className="rtx-modify-input"
                            >
                                <option value={position.symbol}>{getSymbolFullName(position.symbol)}</option>
                            </select>
                        </div>

                        {/* Type */}
                        <div className="rtx-modify-field-row">
                            <span id={typeLabelId} className="rtx-modify-label text-[14px] font-normal">{tr("Type:")}</span>
                            {kind === 'pending-order' ? (
                                <div id={typeValueId} aria-labelledby={`${typeLabelId} ${typeValueId}`} className="rtx-modify-input rtx-modify-input--static">
                                    {tr("Modify Pending Order")}
                                </div>
                            ) : (
                                <select
                                    id={typeValueId}
                                    aria-labelledby={typeLabelId}
                                    value={dialogMode}
                                    onChange={(e) => {
                                        const nextMode = e.target.value === 'close' ? 'close' : 'modify';
                                        switchDialogMode(nextMode);
                                    }}
                                    className="rtx-modify-input"
                                >
                                    <option value="modify">{tr("Modify Position")}</option>
                                    <option value="close">{tr("Close Position")}</option>
                                </select>
                            )}
                        </div>

                        {/* Volume */}
                        <div className="rtx-modify-field-row">
                            <label htmlFor={volumeFieldId} className="rtx-modify-label text-[14px] font-normal">{tr("Volume:")}</label>
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                                <div className={`rtx-modify-volume-compound${isVolumeReadOnly ? ' rtx-modify-volume-compound--locked' : ''}${activeVolumeError ? ' rtx-modify-volume-compound--invalid' : ''}`}>
                                    <input
                                        id={volumeFieldId}
                                        type="text"
                                        inputMode="decimal"
                                        value={displayedVolumeStr}
                                        readOnly={isVolumeReadOnly}
                                        aria-readonly={isVolumeReadOnly ? true : undefined}
                                        aria-invalid={activeVolumeError ? true : undefined}
                                        title={activeVolumeError ?? undefined}
                                        onChange={(e) => {
                                            if (isVolumeReadOnly) return;
                                            const value = e.target.value;
                                            if (value === '' || /^\d*\.?\d*$/.test(value)) {
                                                setVolumeStr(value);
                                                setError((prev) => (prev && prev !== STALE_MODIFY_DIALOG_ERROR ? null : prev));
                                            }
                                        }}
                                        onBlur={() => {
                                            if (isVolumeReadOnly) return;
                                            setVolumeStr(normalizeVolume(volumeStr));
                                        }}
                                        className="rtx-modify-volume-input"
                                    />
                                    <div className="rtx-modify-volume-stepper">
                                        <button
                                            type="button"
                                            disabled={isVolumeReadOnly}
                                            onClick={() => adjustVolume(0.01)}
                                            className="rtx-modify-stepper-btn"
                                            aria-label={tr("Increase volume")}
                                        >
                                            <ChevronUp size={11} strokeWidth={2.5} />
                                        </button>
                                        <button
                                            type="button"
                                            disabled={isVolumeReadOnly}
                                            onClick={() => adjustVolume(-0.01)}
                                            className="rtx-modify-stepper-btn"
                                            aria-label={tr("Decrease volume")}
                                        >
                                            <ChevronDown size={11} strokeWidth={2.5} />
                                        </button>
                                    </div>
                                </div>
                                <span className="rtx-modify-volume-desc text-[12px] font-normal">{volumeDescription}</span>
                                {kind === 'position' && !isCloseMode && hasPositionVolumeChange && !modifyVolumeError && (
                                    <span
                                        className={`rtx-modify-volume-delta text-[12px] font-normal ${isPositionVolumeIncrease ? 'rtx-modify-volume-delta--increase' : 'rtx-modify-volume-delta--decrease'}`}
                                        title={
                                            isPositionVolumeIncrease
                                                ? tr("Adds {{value0}} lots at market", { value0: formatPositionVolume(positionAddDelta) })
                                                : tr("Partially closes {{value0}} lots", { value0: formatPositionVolume(positionCloseDelta) })
                                        }
                                    >
                                        {isPositionVolumeIncrease
                                            ? `+${formatPositionVolume(positionAddDelta)}`
                                            : `-${formatPositionVolume(positionCloseDelta)}`}
                                    </span>
                                )}
                                {kind === 'position' && !isCloseMode && (
                                    <button
                                        type="button"
                                        onClick={() => switchDialogMode('close')}
                                        className="rtx-modify-partial-close-btn"
                                    >
                                        {tr("Switch to Partial Close")}
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* Stop Loss & Take Profit (modify mode or pending order) */}
                        {!isCloseMode && (
                            <>
                                {/* Stop Loss with Points */}
                                <div className="rtx-modify-field-row">
                                    <label htmlFor={slFieldId} className="rtx-modify-label rtx-modify-label--sl text-[13px] font-normal">
                                        {tr("Stop Loss:")}
                                    </label>
                                    <div className="rtx-modify-points-group">
                                        <input
                                            id={slFieldId}
                                            type="number"
                                            min={0}
                                            step={priceStepAttr}
                                            value={sl}
                                            onChange={(e) => setSl(e.target.value)}
                                            disabled={!hasProtectionReference}
                                            title={slViolation ?? (!hasProtectionReference ? tr("No live price is available to place this level") : undefined)}
                                            aria-invalid={slViolation ? true : undefined}
                                            className={`rtx-modify-input rtx-modify-input--mono rtx-modify-input--price${slViolation ? ' rtx-modify-input--invalid' : ''}`}
                                        />
                                        <input
                                            id={slPointsFieldId}
                                            aria-label={tr("Stop Loss points")}
                                            type="number"
                                            min={0}
                                            value={slPoints}
                                            onChange={(e) => handleSlPointsChange(parseInt(e.target.value, 10) || 0)}
                                            disabled={!hasProtectionReference || !pointsDigitsKnown}
                                            title={!pointsDigitsKnown ? tr("Points need known symbol precision") : undefined}
                                            className="rtx-modify-input rtx-modify-input--mono rtx-modify-input--points"
                                        />
                                        <span className="rtx-modify-points-label text-[12px] font-normal">{tr("points")}</span>
                                    </div>
                                </div>
                                {!hasProtectionReference && (
                                    <div className="rtx-modify-alert rtx-modify-alert--error">
                                        {tr("No live price is available to place Stop Loss or Take Profit levels")}
                                    </div>
                                )}

                                {/* Take Profit with Points */}
                                <div className="rtx-modify-field-row">
                                    <label htmlFor={tpFieldId} className="rtx-modify-label rtx-modify-label--tp text-[13px] font-normal">
                                        {tr("Take Profit:")}
                                    </label>
                                    <div className="rtx-modify-points-group">
                                        <input
                                            id={tpFieldId}
                                            type="number"
                                            min={0}
                                            step={priceStepAttr}
                                            value={tp}
                                            onChange={(e) => setTp(e.target.value)}
                                            disabled={!hasProtectionReference}
                                            title={tpViolation ?? (!hasProtectionReference ? tr("No live price is available to place this level") : undefined)}
                                            aria-invalid={tpViolation ? true : undefined}
                                            className={`rtx-modify-input rtx-modify-input--mono rtx-modify-input--price${tpViolation ? ' rtx-modify-input--invalid' : ''}`}
                                        />
                                        <input
                                            id={tpPointsFieldId}
                                            aria-label={tr("Take Profit points")}
                                            type="number"
                                            min={0}
                                            value={tpPoints}
                                            onChange={(e) => handleTpPointsChange(parseInt(e.target.value, 10) || 0)}
                                            disabled={!hasProtectionReference || !pointsDigitsKnown}
                                            title={!pointsDigitsKnown ? tr("Points need known symbol precision") : undefined}
                                            className="rtx-modify-input rtx-modify-input--mono rtx-modify-input--points"
                                        />
                                        <span className="rtx-modify-points-label text-[12px] font-normal">{tr("points")}</span>
                                    </div>
                                </div>
                            </>
                        )}
                        {isCloseMode && closeVolumeError && (
                            <div className="rtx-modify-alert rtx-modify-alert--error">
                                {closeVolumeError}
                            </div>
                        )}

                        {kind === 'pending-order' && (
                            <>
                                {/* Entry Price (pending orders only) */}
                                <div className="rtx-modify-field-row">
                                    <label htmlFor={priceFieldId} className="rtx-modify-label text-[14px] font-normal">{tr("Price:")}</label>
                                    <input
                                        id={priceFieldId}
                                        type="number"
                                        min={0}
                                        step={priceStepAttr}
                                        value={priceStr}
                                        onChange={(e) => setPriceStr(e.target.value)}
                                        title={pendingPriceViolation ?? undefined}
                                        aria-invalid={pendingPriceViolation ? true : undefined}
                                        className={`rtx-modify-input rtx-modify-input--mono rtx-modify-input--price${pendingPriceViolation ? ' rtx-modify-input--invalid' : ''}`}
                                    />
                                </div>

                                {/* Expiry mode + date-time picker (pending orders only) */}
                                {String(position.orderType ?? '').toLowerCase().includes('stop_limit') && (
                                    <div className="rtx-modify-field-row">
                                        <label htmlFor={`${priceFieldId}-limit`} className="rtx-modify-label text-[14px] font-normal">{tr("Limit Price:")}</label>
                                        <input
                                            id={`${priceFieldId}-limit`}
                                            type="number"
                                            min={0}
                                            step={priceStepAttr}
                                            value={limitPriceStr}
                                            onChange={(e) => setLimitPriceStr(e.target.value)}
                                            className="rtx-modify-input rtx-modify-input--mono rtx-modify-input--price"
                                        />
                                    </div>
                                )}
                                <div className="rtx-modify-field-row">
                                    <label htmlFor={expiryFieldId} className="rtx-modify-label text-[14px] font-normal">{tr("Expiry:")}</label>
                                    <div className="flex items-center gap-1.5 flex-1">
                                        <select
                                            aria-label={tr("Expiration mode")}
                                            value={pendingExpiryMode}
                                            onChange={(e) => setPendingExpiryMode(e.target.value as 'GTC' | 'TODAY' | 'SPECIFIED')}
                                            className="rtx-modify-input w-28"
                                        >
                                            <option value="GTC">{tr("GTC")}</option>
                                            <option value="TODAY">{tr("Today")}</option>
                                            <option value="SPECIFIED">{tr("Specified")}</option>
                                        </select>
                                        <input
                                            id={expiryFieldId}
                                            data-testid="modify-pending-expiry-picker"
                                            type="datetime-local"
                                            disabled={pendingExpiryMode !== 'SPECIFIED'}
                                            value={expiryStr}
                                            placeholder="YYYY-MM-DDTHH:mm"
                                            onChange={(e) => {
                                                setPendingExpiryMode('SPECIFIED');
                                                setExpiryStr(e.target.value);
                                            }}
                                            className="rtx-modify-input rtx-modify-input--mono rtx-modify-input--price flex-1"
                                        />
                                    </div>
                                </div>
                            </>
                        )}

                        {/* Comment */}
                        <div className="rtx-modify-field-row">
                            <label htmlFor={commentFieldId} className="rtx-modify-label text-[14px] font-normal">{tr("Comment:")}</label>
                            <input
                                id={commentFieldId}
                                type="text"
                                maxLength={31}
                                value={comment}
                                placeholder="Optional comment"
                                onChange={(e) => {
                                    setComment(e.target.value.slice(0, 31));
                                    setError((prev) => (prev && prev !== STALE_MODIFY_DIALOG_ERROR ? null : prev));
                                }}
                                className="rtx-modify-input"
                            />
                        </div>

                        {/* Live Quote Strip */}
                        <div className="rtx-modify-quote-strip">
                            <div className="rtx-modify-quote-side">
                                <span className="rtx-modify-quote-tag rtx-modify-quote-tag--bid">SELL / BID</span>
                                <div className="rtx-modify-quote-price rtx-modify-quote-price--bid">
                                    {formatBigPrice(bid)}
                                </div>
                            </div>
                            <div className="rtx-modify-quote-spread">
                                {tr("Spread ")}{spreadPointsLabel} pts
                            </div>
                            <div className="rtx-modify-quote-side rtx-modify-quote-side--ask">
                                <span className="rtx-modify-quote-tag rtx-modify-quote-tag--ask">BUY / ASK</span>
                                <div className="rtx-modify-quote-price rtx-modify-quote-price--ask">
                                    {formatBigPrice(ask)}
                                </div>
                            </div>
                        </div>

                        {/* Action Buttons */}
                        <div className="rtx-modify-actions-stack">
                            {isCloseMode ? (
                                <button
                                    type="button"
                                    onClick={handleCloseSubmit}
                                    disabled={isSubmitting || Boolean(closeVolumeError)}
                                    className="rtx-modify-btn--close"
                                >
                                    {isSubmitting
                                        ? tr("Processing...")
                                        : `${tr("Close")} #${position.id} ${position.side.toLowerCase()} ${formatPositionVolume(actionVolume > 0 ? actionVolume : position.volume)} ${position.symbol}`}
                                </button>
                            ) : (
                                <>
                                    <button
                                        type="button"
                                        onClick={handleSubmit}
                                        disabled={
                                            isSubmitting
                                            || !isDirty
                                            || (kind === 'position' && !hasProtectionReference)
                                            || (kind === 'position' && Boolean(modifyVolumeError))
                                            || Boolean(slViolation || tpViolation)
                                            || (kind === 'pending-order' && Boolean(pendingPriceViolation))
                                        }
                                        className="rtx-modify-btn--submit"
                                    >
                                        {isSubmitting
                                            ? tr("Processing...")
                                            : tr("Modify #{{value0}} {{value1}} {{value2}} {{value3}} {{value4}}", { value0: position.id, value1: position.side.toLowerCase(), value2: formatPositionVolume(actionVolume > 0 ? actionVolume : position.volume), value3: position.symbol, value4: fmtPrice(position.openPrice) })}
                                    </button>
                                    {kind === 'position' && (
                                        <div className="rtx-modify-market-grid">
                                            <button
                                                type="button"
                                                onClick={() => handleMarketOrder('SELL')}
                                                disabled={isSubmitting || bid <= 0}
                                                className="rtx-modify-btn--market rtx-modify-btn--sell"
                                            >
                                                {tr("Sell by Market")}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleMarketOrder('BUY')}
                                                disabled={isSubmitting || ask <= 0}
                                                className="rtx-modify-btn--market rtx-modify-btn--buy"
                                            >
                                                {tr("Buy by Market")}
                                            </button>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        {/* Error / Success */}
                        {(error ?? (isCloseMode ? null : modifyVolumeError) ?? (kind === 'pending-order' ? pendingPriceViolation : null) ?? (isCloseMode ? null : slViolation) ?? (isCloseMode ? null : tpViolation)) && (
                            <div className="rtx-modify-alert rtx-modify-alert--error" role="alert">
                                {error ?? (isCloseMode ? null : modifyVolumeError) ?? (kind === 'pending-order' ? pendingPriceViolation : null) ?? (isCloseMode ? null : slViolation) ?? (isCloseMode ? null : tpViolation)}
                            </div>
                        )}
                        {successMessage && (
                            <div className="rtx-modify-alert rtx-modify-alert--success">
                                {successMessage}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
}
import { isShortcutOwnedBy, shouldIgnoreShortcutEvent } from '../services/keyboardShortcutManager';
