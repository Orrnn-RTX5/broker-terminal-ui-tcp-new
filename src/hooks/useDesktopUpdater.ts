import { useCallback, useEffect, useRef, useState } from 'react';
import type { UpdateStatusPayload } from '../types/trading';

export const DESKTOP_UPDATE_CHECK_STARTED_EVENT = 'rtx5:desktop-update-check-started';
const UP_TO_DATE_RESET_MS = 5000;

export function formatUpdateVersion(version?: string | null): string {
    const trimmed = String(version ?? '').trim();
    if (!trimmed) return '';
    return /^v/i.test(trimmed) ? `v${trimmed.slice(1)}` : `v${trimmed}`;
}

/** Shared desktop update action for the View menu and footer status chrome. */
export function useDesktopUpdater() {
    const hasUpdater = Boolean(window.electron?.updater?.isSupported);
    const [updatePhase, setUpdatePhase] = useState<UpdateStatusPayload['status'] | 'idle'>('idle');
    const [updateLabel, setUpdateLabel] = useState('Check updates');
    const [updateVersion, setUpdateVersion] = useState<string | null>(null);
    const [updateMessage, setUpdateMessage] = useState('');
    const [actionPending, setActionPending] = useState(false);
    const resetTimerRef = useRef<number | null>(null);

    const clearResetTimer = useCallback(() => {
        if (resetTimerRef.current !== null) {
            window.clearTimeout(resetTimerRef.current);
            resetTimerRef.current = null;
        }
    }, []);

    useEffect(() => {
        if (!window.electron?.updater?.isSupported) return;

        const cleanup = window.electron.updater.onStatus((data: UpdateStatusPayload) => {
            clearResetTimer();
            const formattedVersion = formatUpdateVersion(data.version);
            setUpdatePhase(data.status);
            setUpdateMessage(data.message || '');
            if (formattedVersion) {
                setUpdateVersion(formattedVersion);
            }

            switch (data.status) {
                case 'checking':
                    setUpdateLabel('Checking...');
                    break;
                case 'available':
                    setUpdateLabel('Download update');
                    setActionPending(false);
                    break;
                case 'downloading':
                    setUpdateLabel(`Downloading ${data.percent}%`);
                    break;
                case 'downloaded':
                    setUpdateLabel('Install update');
                    setActionPending(false);
                    break;
                case 'not-available':
                    setUpdateLabel('Up to date');
                    setActionPending(false);
                    resetTimerRef.current = window.setTimeout(() => {
                        resetTimerRef.current = null;
                        setUpdatePhase('idle');
                        setUpdateLabel('Check updates');
                    }, UP_TO_DATE_RESET_MS);
                    break;
                case 'error':
                    setUpdateLabel('Retry update');
                    setActionPending(false);
                    break;
                default:
                    break;
            }
        });

        return () => {
            clearResetTimer();
            cleanup();
        };
    }, [clearResetTimer]);

    const handleUpdateClick = useCallback(async () => {
        const updater = window.electron?.updater;
        if (!updater?.isSupported || actionPending) return;
        if (updatePhase === 'checking' || updatePhase === 'downloading') return;
        clearResetTimer();
        setActionPending(true);
        try {
            if (updatePhase === 'downloaded') {
                updater.installNow();
                return;
            }
            if (updatePhase !== 'available') {
                window.dispatchEvent(new CustomEvent(DESKTOP_UPDATE_CHECK_STARTED_EVENT));
            }
            const result = updatePhase === 'available'
                ? await updater.downloadNow()
                : await updater.checkForUpdates();
            if (!result.ok) throw new Error(result.error || 'Update action failed');
            const resultVersion = formatUpdateVersion(result.version);
            if (resultVersion) {
                setUpdateVersion(resultVersion);
            }
        } catch (err) {
            setUpdatePhase('error');
            setUpdateLabel('Retry update');
            setUpdateMessage(err instanceof Error ? err.message : 'Update check failed');
        } finally {
            setActionPending(false);
        }
    }, [actionPending, clearResetTimer, updatePhase]);

    const updateButtonDisabled = actionPending || updatePhase === 'checking' || updatePhase === 'downloading';
    return {
        hasUpdater,
        updatePhase,
        updateLabel,
        updateVersion,
        updateMessage,
        updateButtonDisabled: !hasUpdater || updateButtonDisabled,
        handleUpdateClick,
    };
}
