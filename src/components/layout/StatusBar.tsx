import { useMemo } from 'react';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import { useBrokerStorageEpoch } from '../../hooks/useBrokerStorageEpoch';
import { ConnectionStatus } from '../ConnectionStatus';
import { APP_FALLBACK_LOGO_SRC, BrokerLogoImage } from '../BrokerLogoImage';
import { useActiveBrokerBrand } from '../../hooks/useActiveBrokerBrand';
import { useDesktopUpdater } from '../../hooks/useDesktopUpdater';
import { useTerminalBarsStore } from '../../store/useTerminalBarsStore';
import {
    formatTerminalTitle,
    getWebTerminalTitle,
    isSameTerminalLabel,
} from '../../hooks/useTerminalTitle';
import type { NormalizedMarketStatus } from '../../utils/marketStatus';
import './StatusBar.css';

interface StatusBarProps {
    wsRef?: React.RefObject<WebSocket | null>;
    reconnectCallback?: () => void;
    symbol?: string;
    timeframe?: string;
    marketStatus?: NormalizedMarketStatus & { loading?: boolean };
}

export function StatusBar({ wsRef, reconnectCallback, symbol, timeframe, marketStatus }: StatusBarProps) {
    const tr = useUiTranslation();
    const visible = useTerminalBarsStore(state => state.statusBarVisible);
    const activeBrand = useActiveBrokerBrand({ symbol: symbol ?? '' });
    const brokerInfo = activeBrand.brokerInfo;
    const resolvedBrokerLogoUrl = activeBrand.logoUrl;
    const activeBrokerId = activeBrand.brokerId;
    const brokerName = activeBrand.brokerName;
    // The title helpers read browser storage: compute them once per input or storage-epoch change.
    const storageEpoch = useBrokerStorageEpoch();
    const { captionRoutingIds, verifiedBrokerName } = activeBrand;
    const tradeBlocked = marketStatus?.isTradeBlocked;
    const marketStatusKind = marketStatus?.status;
    const marketStatusLabel = marketStatus?.label;
    const marketStatusLoading = marketStatus?.loading;
    const terminalTitle = useMemo(() => {
        const webTerminalTitle = symbol && timeframe ? '' : getWebTerminalTitle(...captionRoutingIds);
        return symbol && timeframe
            ? formatTerminalTitle({ ...brokerInfo, brokerName, explicitBrokerName: verifiedBrokerName }, symbol, timeframe,
                marketStatus, captionRoutingIds)
            : (brokerInfo.accountId && brokerInfo.accountId !== '---'
                ? `${webTerminalTitle} - ${brokerInfo.accountId}`
                    + (!brokerName || isSameTerminalLabel(brokerName, webTerminalTitle) ? '' : ` - ${brokerName}`)
                    + ` - ${brokerInfo.marginMode}`
                : webTerminalTitle);
    // marketStatus is read through its fields so a new object with the same values does not recompute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [symbol, timeframe, brokerInfo, brokerName, verifiedBrokerName, captionRoutingIds, tradeBlocked, marketStatusKind,
        marketStatusLabel, marketStatusLoading, storageEpoch]);

    const hasUpdater = Boolean(window.electron?.updater?.isSupported);
    const { updatePhase, updateLabel, updateButtonDisabled, handleUpdateClick } = useDesktopUpdater();

    return (
        // Keep ConnectionStatus mounted: it also handles login requests outside the bar.
        <div style={{ display: visible ? undefined : 'none' }} className="rtx-status-bar h-6 flex items-center justify-between text-[13px] leading-[19.5px] font-normal font-sans select-none z-50">
            <div className="rtx-status-bar__identity flex min-w-0 flex-1 items-center">
                <div
                    className="rtx-status-bar__metric flex min-w-0 max-w-full items-center gap-2 overflow-hidden whitespace-nowrap font-normal"
                >
                    <BrokerLogoImage
                        broker={resolvedBrokerLogoUrl || activeBrokerId ? {
                            broker_id: activeBrokerId,
                            broker_name: brokerName,
                            logo_url: resolvedBrokerLogoUrl,
                            server_url: activeBrand.serverUrl || brokerInfo.logoBaseCandidates?.[0],
                        } : null}
                        alt={`${brokerName} Logo`}
                        className="rtx-status-bar__logo h-4 w-4 shrink-0 rounded-sm object-contain"
                        // Broker slot: no platform art, the initial renders instead. No broker: the RTX5 app icon.
                        appFallbackUrl={resolvedBrokerLogoUrl || activeBrokerId ? '' : APP_FALLBACK_LOGO_SRC}
                        fallback={(
                            <span aria-hidden="true">
                                {String(brokerName || '').trim().slice(0, 1).toUpperCase()}
                            </span>
                        )}
                    />
                    <div className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
                        <span className="rtx-status-bar__metric rtx-status-bar__title truncate whitespace-nowrap font-normal" title={tr(terminalTitle)}>{tr(terminalTitle)}</span>
                        {brokerInfo.accountTypeLabel && (
                            <>
                                <span className="rtx-status-bar__account-type-sep shrink-0" aria-hidden="true">-</span>
                                <span
                                    className="rtx-status-bar__account-type shrink-0 whitespace-nowrap"
                                    data-account-type={brokerInfo.accountType}
                                    title={tr(brokerInfo.accountTypeLabel)}
                                >
                                    {tr(brokerInfo.accountTypeLabel)}
                                </span>
                            </>
                        )}
                    </div>
                </div>
            </div>
            <div className="rtx-status-bar__utilities flex shrink-0 items-center gap-3">
                {/* Connection Status Indicator (Live) */}
                {wsRef && (
                    <ConnectionStatus wsRef={wsRef} reconnectCallback={reconnectCallback} />
                )}
                {/* Version & Update Status */}
                <div className="rtx-status-bar__version-group flex items-center gap-2 border-l pl-3">
                    {hasUpdater && updateLabel && (
                        <button
                            type="button"
                            onClick={handleUpdateClick}
                            disabled={updateButtonDisabled}
                            className="rtx-status-bar__action h-[18px] rounded border px-1.5 text-[12px] font-normal leading-none transition-colors disabled:cursor-default disabled:opacity-70"
                            data-update-phase={updatePhase}
                            title={tr("Check for desktop app updates")}
                        >
                            {tr(updateLabel)}
                        </button>
                    )}
                    {/* The RTX5 version badge docks here (UI + backend build), so it never covers status bar text. */}
                    <span data-rtx5-version-slot className="rtx-status-bar__metric rtx-status-bar__version whitespace-nowrap font-normal" />
                </div>
            </div>
        </div>
    );
}
