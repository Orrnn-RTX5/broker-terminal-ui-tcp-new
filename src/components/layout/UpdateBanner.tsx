import { useUiTranslation } from '../../hooks/useUiTranslation';
/**
 * UpdateBanner renders the desktop OTA update notification card right above
 * the bottom-right status bar ("Check updates").
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { getAppVersion } from '../../config/appVersion';
import { DESKTOP_UPDATE_CHECK_STARTED_EVENT, formatUpdateVersion } from '../../hooks/useDesktopUpdater';
import type { UpdateStatusPayload } from '../../types/trading';

type BannerPhase = 'idle' | 'available' | 'downloading' | 'ready' | 'up-to-date' | 'error';

const UP_TO_DATE_AUTO_DISMISS_MS = 5000;
const ERROR_AUTO_DISMISS_MS = 8000;

const getVersionLabel = (data: UpdateStatusPayload): string =>
    formatUpdateVersion(data.version) || data.message || 'new version';

const getCurrentVersionLabel = (data: UpdateStatusPayload): string =>
    formatUpdateVersion(data.version) || formatUpdateVersion(getAppVersion());

export function UpdateBanner() {
    const tr = useUiTranslation();
    const [phase, setPhase] = useState<BannerPhase>('idle');
    const [percent, setPercent] = useState(0);
    const [message, setMessage] = useState('');
    const [versionLabel, setVersionLabel] = useState('');
    const [dismissed, setDismissed] = useState(false);
    const [actionPending, setActionPending] = useState(false);
    const userInitiatedCheckRef = useRef(false);
    const autoDismissTimerRef = useRef<number | null>(null);

    const clearAutoDismissTimer = useCallback(() => {
        if (autoDismissTimerRef.current !== null) {
            window.clearTimeout(autoDismissTimerRef.current);
            autoDismissTimerRef.current = null;
        }
    }, []);

    useEffect(() => {
        if (!window.electron?.updater?.isSupported) return;

        const onManualCheckStarted = () => {
            userInitiatedCheckRef.current = true;
        };
        window.addEventListener(DESKTOP_UPDATE_CHECK_STARTED_EVENT, onManualCheckStarted);

        const cleanup = window.electron.updater.onStatus((data: UpdateStatusPayload) => {
            clearAutoDismissTimer();

            switch (data.status) {
                case 'checking':
                    userInitiatedCheckRef.current = true;
                    break;

                case 'available':
                    userInitiatedCheckRef.current = false;
                    setPhase('available');
                    setPercent(0);
                    setMessage(data.message || 'A new update is available');
                    setVersionLabel(getVersionLabel(data));
                    setDismissed(false);
                    setActionPending(false);
                    break;

                case 'downloading':
                    userInitiatedCheckRef.current = false;
                    setPhase('downloading');
                    setPercent(data.percent);
                    setMessage(data.message || `${data.percent}%`);
                    if (data.version) {
                        setVersionLabel(getVersionLabel(data));
                    }
                    setDismissed(false);
                    break;

                case 'downloaded':
                    userInitiatedCheckRef.current = false;
                    setPhase('ready');
                    setPercent(100);
                    setMessage(data.message || 'Update ready to install');
                    setVersionLabel(getVersionLabel(data));
                    setDismissed(false);
                    setActionPending(false);
                    break;

                case 'not-available':
                    setActionPending(false);
                    if (userInitiatedCheckRef.current) {
                        userInitiatedCheckRef.current = false;
                        setPhase('up-to-date');
                        setMessage('Your application is up to date');
                        setVersionLabel(getCurrentVersionLabel(data));
                        setDismissed(false);
                        autoDismissTimerRef.current = window.setTimeout(() => {
                            autoDismissTimerRef.current = null;
                            setPhase('idle');
                        }, UP_TO_DATE_AUTO_DISMISS_MS);
                    } else {
                        setPhase('idle');
                    }
                    break;

                case 'error':
                    userInitiatedCheckRef.current = false;
                    setPhase('error');
                    setMessage(data.message || 'Update failed');
                    setDismissed(false);
                    setActionPending(false);
                    autoDismissTimerRef.current = window.setTimeout(() => {
                        autoDismissTimerRef.current = null;
                        setPhase('idle');
                    }, ERROR_AUTO_DISMISS_MS);
                    break;
            }
        });

        return () => {
            clearAutoDismissTimer();
            window.removeEventListener(DESKTOP_UPDATE_CHECK_STARTED_EVENT, onManualCheckStarted);
            cleanup();
        };
    }, [clearAutoDismissTimer]);

    const handleDownload = useCallback(async () => {
        if (!window.electron?.updater || actionPending) return;

        setActionPending(true);
        try {
            const result = await window.electron.updater.downloadNow();
            if (!result.ok) {
                setPhase('error');
                setMessage(result.error || 'Update download failed');
                setDismissed(false);
                setActionPending(false);
            }
        } catch (err) {
            setPhase('error');
            setMessage(err instanceof Error ? err.message : 'Update download failed');
            setDismissed(false);
            setActionPending(false);
        }
    }, [actionPending]);

    const handleRestart = useCallback(() => {
        if (window.electron?.updater) {
            window.electron.updater.installNow();
        }
    }, []);

    const handleDismiss = useCallback(() => {
        clearAutoDismissTimer();
        setDismissed(true);
    }, [clearAutoDismissTimer]);

    if (phase === 'idle' || dismissed || !window.electron?.updater?.isSupported) {
        return null;
    }

    return (
        <div className="fixed bottom-8 right-3 z-[9999] animate-fadeInSlide">
            {phase === 'available' && (
                <div
                    role="status"
                    aria-live="polite"
                    className="min-w-[300px] rounded-lg border border-sky-500/30 bg-[#1a1d23] px-4 py-3 shadow-2xl shadow-sky-500/10 [.rtx-advanced-view_&]:border-[#b9e6fe] [.rtx-advanced-view_&]:bg-white [.rtx-advanced-view_&]:shadow-lg"
                >
                    <div className="mb-3 flex items-start justify-between gap-4">
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <div className="h-2 w-2 rounded-full bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.5)] [.rtx-advanced-view_&]:bg-sky-600" />
                                <span className="text-[12px] font-semibold text-sky-200 [.rtx-advanced-view_&]:text-[#026aa2]">{tr("Update available")}</span>
                            </div>
                            <div className="mt-1 truncate text-[11px] text-zinc-400 [.rtx-advanced-view_&]:text-[#475467]" title={tr(message)}>
                                {tr(versionLabel)}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={handleDismiss}
                            className="text-[11px] text-zinc-500 transition-colors hover:text-zinc-300 [.rtx-advanced-view_&]:text-[#667085] [.rtx-advanced-view_&]:hover:text-[#101828]"
                        >
                            {tr("Later")}</button>
                    </div>
                    <button
                        type="button"
                        onClick={handleDownload}
                        disabled={actionPending}
                        className="rtx-update-banner__cta h-8 w-full rounded-md bg-sky-600 text-[12px] font-semibold text-white transition-colors hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {actionPending ? tr("Starting download...") : tr("Download update")}
                    </button>
                </div>
            )}

            {phase === 'downloading' && (
                <div
                    role="status"
                    aria-live="polite"
                    className="min-w-[300px] rounded-lg border border-blue-500/30 bg-[#1a1d23] px-4 py-3 shadow-2xl shadow-blue-500/10 [.rtx-advanced-view_&]:border-[#b2ddff] [.rtx-advanced-view_&]:bg-white [.rtx-advanced-view_&]:shadow-lg"
                >
                    <div className="mb-2 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                            <div className="h-2 w-2 animate-pulse rounded-full bg-blue-400 [.rtx-advanced-view_&]:bg-blue-600" />
                            <span className="text-[12px] font-medium text-blue-200 [.rtx-advanced-view_&]:text-[#175cd3]">
                                {versionLabel ? `${tr("Downloading update")} (${versionLabel})` : tr("Downloading update")}
                            </span>
                        </div>
                        <span className="font-mono text-[11px] text-blue-300 tabular-nums [.rtx-advanced-view_&]:text-[#175cd3]">{percent}%</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-blue-950/50 [.rtx-advanced-view_&]:bg-blue-100">
                        <div
                            className="h-full rounded-full bg-gradient-to-r from-blue-500 to-blue-400 transition-all duration-300 ease-out"
                            style={{ width: `${percent}%` }}
                        />
                    </div>
                </div>
            )}

            {phase === 'ready' && (
                <div
                    role="status"
                    aria-live="polite"
                    className="min-w-[300px] rounded-lg border border-emerald-500/30 bg-[#1a1d23] px-4 py-3 shadow-2xl shadow-emerald-500/10 [.rtx-advanced-view_&]:border-[#abefc6] [.rtx-advanced-view_&]:bg-white [.rtx-advanced-view_&]:shadow-lg"
                >
                    <div className="flex items-center justify-between gap-4">
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <div className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.5)] [.rtx-advanced-view_&]:bg-emerald-600" />
                                <span className="text-[12px] font-semibold text-emerald-300 [.rtx-advanced-view_&]:text-[#067647]">{tr("Update ready")}</span>
                            </div>
                            <div className="mt-1 truncate text-[11px] text-zinc-400 [.rtx-advanced-view_&]:text-[#475467]" title={tr(message)}>
                                {tr(versionLabel)}
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={handleDismiss}
                                className="px-1.5 text-[11px] text-zinc-500 transition-colors hover:text-zinc-300 [.rtx-advanced-view_&]:text-[#667085] [.rtx-advanced-view_&]:hover:text-[#101828]"
                            >
                                {tr("Later")}</button>
                            <button
                                type="button"
                                onClick={handleRestart}
                                className="rtx-update-banner__cta rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white shadow-[0_0_12px_rgba(52,211,153,0.3)] transition-all duration-200 hover:bg-emerald-500 hover:shadow-[0_0_20px_rgba(52,211,153,0.5)]"
                            >
                                {tr("Install")}</button>
                        </div>
                    </div>
                </div>
            )}

            {phase === 'up-to-date' && (
                <div
                    role="status"
                    aria-live="polite"
                    className="min-w-[280px] rounded-lg border border-emerald-500/30 bg-[#1a1d23] px-4 py-3 shadow-2xl shadow-emerald-500/10 [.rtx-advanced-view_&]:border-[#abefc6] [.rtx-advanced-view_&]:bg-white [.rtx-advanced-view_&]:shadow-lg"
                >
                    <div className="flex items-center justify-between gap-4">
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <div className="h-2 w-2 rounded-full bg-emerald-400 [.rtx-advanced-view_&]:bg-emerald-600" />
                                <span className="text-[12px] font-semibold text-emerald-300 [.rtx-advanced-view_&]:text-[#067647]">
                                    {tr("Your application is up to date")}
                                </span>
                            </div>
                            {versionLabel && (
                                <div className="mt-1 truncate text-[11px] text-zinc-400 [.rtx-advanced-view_&]:text-[#475467]">
                                    {versionLabel}
                                </div>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={handleDismiss}
                            className="px-1.5 text-[11px] text-zinc-500 transition-colors hover:text-zinc-300 [.rtx-advanced-view_&]:text-[#667085] [.rtx-advanced-view_&]:hover:text-[#101828]"
                        >
                            {tr("OK")}
                        </button>
                    </div>
                </div>
            )}

            {phase === 'error' && (
                <div
                    role="alert"
                    className="min-w-[300px] rounded-lg border border-red-500/30 bg-[#1a1d23] px-4 py-3 shadow-2xl shadow-red-500/10 [.rtx-advanced-view_&]:border-[#fecdca] [.rtx-advanced-view_&]:bg-white [.rtx-advanced-view_&]:shadow-lg"
                >
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <div className="h-2 w-2 rounded-full bg-red-400 [.rtx-advanced-view_&]:bg-red-600" />
                                <span className="text-[12px] font-medium text-red-300 [.rtx-advanced-view_&]:text-[#b42318]">{tr("Update failed")}</span>
                            </div>
                            {message && (
                                <div className="mt-1 max-w-[240px] truncate text-[11px] text-red-400/90 [.rtx-advanced-view_&]:text-[#b42318]" title={tr(message)}>
                                    {tr(message)}
                                </div>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={handleDismiss}
                            className="px-1.5 text-[11px] text-zinc-500 transition-colors hover:text-zinc-300 [.rtx-advanced-view_&]:text-[#667085] [.rtx-advanced-view_&]:hover:text-[#101828]"
                        >
                            {tr("Dismiss")}
                        </button>
                    </div>
                </div>
            )}

            <style>{`
        @keyframes fadeInSlide {
          from {
            opacity: 0;
            transform: translateY(10px) translateX(8px);
          }
          to {
            opacity: 1;
            transform: translateY(0) translateX(0);
          }
        }
        .animate-fadeInSlide {
          animation: fadeInSlide 0.25s ease-out;
        }
      `}</style>
        </div>
    );
}
