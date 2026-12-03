import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, LoaderCircle, ShieldCheck, ShieldOff } from 'lucide-react';
import { authV2Api } from '../../api/trade';
import { useCopyFeedback } from '../../hooks/useCopyFeedback';
import { useDialogFocusScope } from '../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../hooks/useDraggableSheet';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import { useIsReadOnlySession } from '../../services/readOnlySession';
import type { TwoFactorEnrollResponse } from '../../types/api';

interface TwoFactorAuthDialogProps {
    isOpen: boolean;
    onClose: () => void;
    accountLogin?: string;
}

const getApiErrorMessage = (err: unknown, fallback: string): string => {
    if (err instanceof Error && err.message.trim()) return err.message;
    return fallback;
};

export function TwoFactorAuthDialog({
    isOpen,
    onClose,
    accountLogin = '',
}: TwoFactorAuthDialogProps) {
    if (!isOpen) return null;
    return <TwoFactorAuthDialogContent onClose={onClose} accountLogin={accountLogin} />;
}

function TwoFactorAuthDialogContent({
    onClose,
    accountLogin = '',
}: {
    onClose: () => void;
    accountLogin?: string;
}) {
    const tr = useUiTranslation();
    const isReadOnly = useIsReadOnlySession();
    const dialogId = useId();
    const dialogRef = useRef<HTMLDivElement>(null);
    const verifyInputRef = useRef<HTMLInputElement>(null);
    const isMountedRef = useRef(true);

    const [enrollment, setEnrollment] = useState<TwoFactorEnrollResponse | null>(null);
    const [verifyCode, setVerifyCode] = useState('');
    const [disableCode, setDisableCode] = useState('');
    const [busyAction, setBusyAction] = useState<'enroll' | 'verify' | 'disable' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);
    const [isEnabled, setIsEnabled] = useState<boolean | null>(null);

    const { copied: secretCopied, copy: copySecret } = useCopyFeedback();
    const { copied: recoveryCopied, copy: copyRecovery } = useCopyFeedback();

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    useDialogFocusScope({
        isOpen: true,
        dialogRef,
        onClose,
        initialFocusRef: verifyInputRef,
    });

    const { dragStyle, dragHandleProps } = useDraggableSheet({
        isOpen: true,
        elementRef: dialogRef,
    });

    const handleEnroll = useCallback(async () => {
        if (busyAction || isReadOnly) return;
        setBusyAction('enroll');
        setError(null);
        setStatusMessage(null);
        try {
            const response = await authV2Api.enrollTwoFactor({
                ...(accountLogin.trim() ? { account_name: accountLogin.trim() } : {}),
            });
            if (!isMountedRef.current) return;
            setEnrollment(response);
            if (typeof response.enabled === 'boolean') {
                setIsEnabled(response.enabled);
            }
            setStatusMessage(
                tr('Authenticator secret generated. Add it to your authenticator app and enter the 6-digit code below to verify.'),
            );
            setTimeout(() => verifyInputRef.current?.focus(), 0);
        } catch (err) {
            if (!isMountedRef.current) return;
            setError(getApiErrorMessage(err, tr('Failed to start 2FA enrollment.')));
        } finally {
            if (isMountedRef.current) setBusyAction(null);
        }
    }, [accountLogin, busyAction, isReadOnly, tr]);

    const handleVerify = useCallback(async (e: FormEvent) => {
        e.preventDefault();
        if (busyAction || isReadOnly) return;
        const code = verifyCode.trim();
        if (!code) {
            setError(tr('Enter the 6-digit code from your authenticator app.'));
            verifyInputRef.current?.focus();
            return;
        }
        setBusyAction('verify');
        setError(null);
        setStatusMessage(null);
        try {
            const response = await authV2Api.verifyTwoFactor(code);
            if (!isMountedRef.current) return;
            const verified = response.verified !== false;
            setIsEnabled(response.enabled ?? verified);
            setVerifyCode('');
            setStatusMessage(tr('Two-factor authentication is verified and enabled.'));
        } catch (err) {
            if (!isMountedRef.current) return;
            setError(getApiErrorMessage(err, tr('Verification code was rejected. Check the code and try again.')));
        } finally {
            if (isMountedRef.current) setBusyAction(null);
        }
    }, [busyAction, isReadOnly, tr, verifyCode]);

    const handleDisable = useCallback(async (e: FormEvent) => {
        e.preventDefault();
        if (busyAction || isReadOnly) return;
        setBusyAction('disable');
        setError(null);
        setStatusMessage(null);
        try {
            const code = disableCode.trim();
            await authV2Api.disableTwoFactor(code || undefined);
            if (!isMountedRef.current) return;
            setIsEnabled(false);
            setEnrollment(null);
            setDisableCode('');
            setVerifyCode('');
            setStatusMessage(tr('Two-factor authentication has been disabled.'));
        } catch (err) {
            if (!isMountedRef.current) return;
            setError(getApiErrorMessage(err, tr('Failed to disable two-factor authentication.')));
        } finally {
            if (isMountedRef.current) setBusyAction(null);
        }
    }, [busyAction, disableCode, isReadOnly, tr]);

    const secret = enrollment?.secret?.trim() ?? '';
    const otpauthUri = enrollment?.otpauth_uri?.trim() ?? '';
    const recoveryCodes = Array.isArray(enrollment?.recovery_codes)
        ? enrollment.recovery_codes.filter((code) => typeof code === 'string' && code.trim().length > 0)
        : [];

    return createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${dialogId}-title`}
                data-shortcut-scope="local"
                tabIndex={-1}
                style={dragStyle}
                className="rtx-action-sheet bg-[#131316] border border-zinc-700 rounded-lg shadow-2xl flex flex-col w-[440px] max-w-full max-h-[calc(100dvh-32px)] overflow-hidden"
                onClick={(event) => event.stopPropagation()}
            >
                <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-2.5 border-b border-zinc-800 bg-[#191a1e]" {...dragHandleProps}>
                    <div className="flex min-w-0 items-center gap-2">
                        <ShieldCheck size={16} className="shrink-0 text-sky-400" aria-hidden="true" />
                        <h2 id={`${dialogId}-title`} className="min-w-0 truncate text-sm font-medium text-zinc-200">
                            {accountLogin ? `${tr('Two-Factor Authentication')} - ${accountLogin}` : tr('Two-Factor Authentication')}
                        </h2>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label={tr('Close')}
                        className="shrink-0 text-zinc-400 hover:text-white transition-colors"
                    >
                        ✕
                    </button>
                </div>

                <div className="min-h-0 overflow-y-auto p-4 space-y-4 text-sm text-zinc-200">
                    {isReadOnly && (
                        <div role="status" className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                            {tr('Two-factor authentication settings are disabled during an Investor read-only session.')}
                        </div>
                    )}

                    <div className="flex items-center justify-between rounded border border-zinc-800 bg-[#0d0d11] px-3 py-2">
                        <span className="text-xs text-zinc-400">{tr('Status')}</span>
                        <span className={`text-xs font-medium ${isEnabled ? 'text-emerald-400' : 'text-zinc-300'}`}>
                            {isEnabled === true
                                ? tr('Enabled')
                                : isEnabled === false
                                    ? tr('Not Enabled / Disabled')
                                    : tr('Ready to Configure')}
                        </span>
                    </div>

                    {/* Step 1: Enroll */}
                    <section className="space-y-2 rounded border border-zinc-800 bg-[#0d0d11]/70 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-300">
                                {tr('1. Setup Authenticator App')}
                            </h3>
                            <button
                                type="button"
                                onClick={() => { void handleEnroll(); }}
                                disabled={Boolean(busyAction) || isReadOnly}
                                className="inline-flex items-center gap-1.5 rounded bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                                {busyAction === 'enroll' && <LoaderCircle size={12} className="animate-spin" aria-hidden="true" />}
                                <span>{secret ? tr('Regenerate Secret') : tr('Generate Secret')}</span>
                            </button>
                        </div>

                        {secret && (
                            <div className="space-y-2 pt-1">
                                <div>
                                    <span className="block text-[11px] text-zinc-400 mb-1">{tr('Setup Key')}</span>
                                    <div className="flex items-center gap-1.5">
                                        <code className="flex-1 break-all rounded border border-zinc-700 bg-[#131316] px-2.5 py-1.5 font-mono text-xs text-emerald-300">
                                            {secret}
                                        </code>
                                        <button
                                            type="button"
                                            onClick={() => { void copySecret(secret); }}
                                            aria-label={tr('Copy secret')}
                                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-zinc-700 bg-[#191a1e] text-zinc-300 hover:text-white"
                                        >
                                            {secretCopied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                                        </button>
                                    </div>
                                </div>

                                {otpauthUri && (
                                    <div>
                                        <span className="block text-[11px] text-zinc-400 mb-1">{tr('OTPAuth URI')}</span>
                                        <div className="rounded border border-zinc-800 bg-[#131316] px-2.5 py-1.5 font-mono text-[11px] text-zinc-400 break-all">
                                            {otpauthUri}
                                        </div>
                                    </div>
                                )}

                                {recoveryCodes.length > 0 && (
                                    <div>
                                        <div className="flex items-center justify-between mb-1">
                                            <span className="text-[11px] text-zinc-400">{tr('Recovery Codes (save offline)')}</span>
                                            <button
                                                type="button"
                                                onClick={() => { void copyRecovery(recoveryCodes.join('\n')); }}
                                                className="text-[11px] text-sky-400 hover:underline"
                                            >
                                                {recoveryCopied ? tr('Copied') : tr('Copy all')}
                                            </button>
                                        </div>
                                        <div className="grid grid-cols-2 gap-1 rounded border border-zinc-800 bg-[#131316] p-2 font-mono text-xs text-zinc-200">
                                            {recoveryCodes.map((code) => (
                                                <span key={code} className="truncate">{code}</span>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </section>

                    {/* Step 2: Verify */}
                    <form onSubmit={(e) => { void handleVerify(e); }} className="space-y-2 rounded border border-zinc-800 bg-[#0d0d11]/70 p-3">
                        <label htmlFor={`${dialogId}-verify-code`} className="block text-xs font-semibold uppercase tracking-wide text-zinc-300">
                            {tr('2. Verify Authenticator Code')}
                        </label>
                        <div className="flex items-center gap-2">
                            <input
                                id={`${dialogId}-verify-code`}
                                ref={verifyInputRef}
                                type="text"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                maxLength={12}
                                disabled={Boolean(busyAction) || isReadOnly}
                                value={verifyCode}
                                onChange={(e) => setVerifyCode(e.target.value)}
                                placeholder={tr('6-digit code')}
                                className="flex-1 rounded border border-zinc-700 bg-[#0d0d11] px-3 py-1.5 text-sm text-zinc-100 tracking-widest focus:border-sky-500 focus:outline-none disabled:opacity-50"
                            />
                            <button
                                type="submit"
                                disabled={Boolean(busyAction) || isReadOnly || !verifyCode.trim()}
                                className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                                {busyAction === 'verify' && <LoaderCircle size={12} className="animate-spin" aria-hidden="true" />}
                                <span>{tr('Verify & Enable')}</span>
                            </button>
                        </div>
                    </form>

                    {/* Step 3: Disable */}
                    <form onSubmit={(e) => { void handleDisable(e); }} className="space-y-2 rounded border border-zinc-800 bg-[#0d0d11]/70 p-3">
                        <label htmlFor={`${dialogId}-disable-code`} className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-300">
                            <ShieldOff size={13} className="text-red-400" aria-hidden="true" />
                            <span>{tr('Disable 2FA')}</span>
                        </label>
                        <div className="flex items-center gap-2">
                            <input
                                id={`${dialogId}-disable-code`}
                                type="text"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                maxLength={16}
                                disabled={Boolean(busyAction) || isReadOnly}
                                value={disableCode}
                                onChange={(e) => setDisableCode(e.target.value)}
                                placeholder={tr('Current 2FA or recovery code')}
                                className="flex-1 rounded border border-zinc-700 bg-[#0d0d11] px-3 py-1.5 text-xs text-zinc-100 focus:border-red-500 focus:outline-none disabled:opacity-50"
                            />
                            <button
                                type="submit"
                                disabled={Boolean(busyAction) || isReadOnly}
                                className="inline-flex items-center gap-1.5 rounded border border-red-500/50 bg-red-600/20 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-600 hover:text-white disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                                {busyAction === 'disable' && <LoaderCircle size={12} className="animate-spin" aria-hidden="true" />}
                                <span>{tr('Disable')}</span>
                            </button>
                        </div>
                    </form>

                    {error && (
                        <div role="alert" className="rounded border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs text-red-300">
                            {error}
                        </div>
                    )}

                    {statusMessage && (
                        <div role="status" className="rounded border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-300">
                            {statusMessage}
                        </div>
                    )}
                </div>
            </div>
        </div>,
        document.body,
    );
}
