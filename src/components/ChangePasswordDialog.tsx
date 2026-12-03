import { useUiTranslation } from '../hooks/useUiTranslation';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Eye, EyeOff } from 'lucide-react';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { useDialogFocusScope } from '../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../hooks/useDraggableSheet';
import { tradeApi } from '../api/trade';
import {
    extractPasswordIssueFromError,
    getLiveConfirmPasswordMismatch,
    PASSWORD_MISMATCH_ISSUE,
    validatePasswordChangeInput,
    type PasswordChangeType,
    type PasswordFieldKey,
    type PasswordValidationIssue,
} from '../utils/passwordValidation';

interface ChangePasswordDialogProps {
    isOpen: boolean;
    onClose: () => void;
    accountLogin?: string;
}

interface ChangePasswordDialogContentProps {
    onClose: () => void;
    accountLogin: string;
}

interface PasswordFieldProps {
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    onBlur?: () => void;
    placeholder: string;
    inputRef?: Ref<HTMLInputElement>;
    invalid?: boolean;
    errorId?: string;
}

function PasswordField({
    id,
    label,
    value,
    onChange,
    onBlur,
    placeholder,
    inputRef,
    invalid = false,
    errorId,
}: PasswordFieldProps) {
    const tr = useUiTranslation();
    const [visible, setVisible] = useState(false);
    const { copied, copy, reset } = useCopyFeedback();
    const toggleLabel = `${visible ? tr('Hide password') : tr('Show password')}: ${label}`;
    const copyLabel = `${copied ? tr('Copied') : tr('Copy')}: ${label}`;

    useEffect(() => {
        if (!value) reset();
    }, [value, reset]);

    return (
        <div className="space-y-1">
            <label htmlFor={id} className="text-xs text-zinc-400">{label}</label>
            <div className="relative">
                <input
                    id={id}
                    ref={inputRef}
                    type={visible ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    autoCorrect="off"
                    autoCapitalize="none"
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid && errorId ? errorId : undefined}
                    value={value}
                    onChange={event => onChange(event.target.value)}
                    onBlur={onBlur}
                    className={`${visible ? '' : 'rtx-secret-input '}w-full bg-[#0d0d11] border ${invalid ? 'border-red-500 focus:border-red-500' : 'border-zinc-700 focus:border-zinc-600'} rounded pl-3 pr-[4.5rem] py-2 text-sm text-zinc-200 focus:outline-none`}
                    placeholder={placeholder}
                />
                <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
                    <button
                        type="button"
                        aria-label={toggleLabel}
                        aria-controls={id}
                        aria-pressed={visible}
                        title={toggleLabel}
                        className="flex h-7 w-7 items-center justify-center rounded text-zinc-400 hover:text-zinc-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500"
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => setVisible(current => !current)}
                    >
                        {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                    </button>
                    <button
                        type="button"
                        aria-label={copyLabel}
                        aria-controls={id}
                        title={copied ? tr('Copied') : tr('Copy')}
                        disabled={!value}
                        className={`flex h-7 w-7 items-center justify-center rounded transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-40 disabled:cursor-not-allowed ${copied ? 'text-emerald-400' : 'text-zinc-400 hover:text-zinc-200'}`}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => { void copy(value); }}
                    >
                        {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                    </button>
                </div>
            </div>
        </div>
    );
}

function ChangePasswordDialogContent({ onClose, accountLogin }: ChangePasswordDialogContentProps) {
    const tr = useUiTranslation();
    const [oldPassword, setOldPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [type, setType] = useState<PasswordChangeType>('master');
    const [confirmTouched, setConfirmTouched] = useState(false);

    const [isLoading, setIsLoading] = useState(false);
    const [validationError, setValidationError] = useState<PasswordValidationIssue | null>(null);
    const [success, setSuccess] = useState('');
    const dialogId = useId();
    const errorId = `${dialogId}-error`;
    const dialogRef = useRef<HTMLDivElement>(null);
    const initialFocusRef = useRef<HTMLInputElement>(null);
    const currentPasswordRef = useRef<HTMLInputElement>(null);
    const newPasswordRef = useRef<HTMLInputElement>(null);
    const confirmPasswordRef = useRef<HTMLInputElement>(null);
    const isMountedRef = useRef(true);
    const requestIdRef = useRef(0);

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    useDialogFocusScope({ isOpen: true, dialogRef, onClose, initialFocusRef });
    const { dragStyle, dragHandleProps } = useDraggableSheet({ isOpen: true, elementRef: dialogRef });

    const setCurrentPasswordInput = useCallback((node: HTMLInputElement | null) => {
        currentPasswordRef.current = node;
        if (type === 'master') initialFocusRef.current = node;
    }, [type]);

    const setNewPasswordInput = useCallback((node: HTMLInputElement | null) => {
        newPasswordRef.current = node;
        if (type === 'investor') initialFocusRef.current = node;
    }, [type]);

    const focusField = (field?: PasswordFieldKey) => {
        if (field === 'current') currentPasswordRef.current?.focus();
        else if (field === 'new') newPasswordRef.current?.focus();
        else if (field === 'confirm') confirmPasswordRef.current?.focus();
    };

    const handleOldPasswordChange = (value: string) => {
        setOldPassword(value);
        setSuccess('');
        setValidationError(getLiveConfirmPasswordMismatch(newPassword, confirmPassword, confirmTouched));
    };

    const handleNewPasswordChange = (value: string) => {
        setNewPassword(value);
        setSuccess('');
        setValidationError(getLiveConfirmPasswordMismatch(value, confirmPassword, confirmTouched));
    };

    const handleConfirmPasswordChange = (value: string) => {
        setConfirmPassword(value);
        setSuccess('');
        const nextTouched = Boolean(value) && confirmTouched;
        if (!value) setConfirmTouched(false);
        setValidationError(getLiveConfirmPasswordMismatch(newPassword, value, nextTouched));
    };

    const handleConfirmPasswordBlur = () => {
        if (!confirmPassword) return;
        setConfirmTouched(true);
        if (newPassword && newPassword !== confirmPassword) {
            setValidationError(PASSWORD_MISMATCH_ISSUE);
        }
    };

    const handleTypeChange = (nextType: PasswordChangeType) => {
        requestIdRef.current += 1;
        setType(nextType);
        setOldPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setConfirmTouched(false);
        setIsLoading(false);
        setValidationError(null);
        setSuccess('');
    };

    const handleSubmit = async (e: FormEvent) => {
        e.preventDefault();
        if (isLoading) return;
        setSuccess('');

        const issue = validatePasswordChangeInput({
            type,
            currentPassword: oldPassword,
            newPassword,
            confirmPassword,
        });
        if (issue) {
            if (issue.code === 'PASSWORD_MISMATCH') setConfirmTouched(true);
            setValidationError(issue);
            focusField(issue.field);
            return;
        }

        const requestId = ++requestIdRef.current;
        setIsLoading(true);
        setValidationError(null);

        try {
            const response = type === 'master'
                ? await tradeApi.auth.changePassword({
                    current_password: oldPassword,
                    new_password: newPassword,
                })
                : await tradeApi.account.setInvestorPassword(accountLogin, {
                    password: newPassword,
                });

            if (!isMountedRef.current || requestId !== requestIdRef.current) return;

            setOldPassword('');
            setNewPassword('');
            setConfirmPassword('');
            setConfirmTouched(false);
            setSuccess(
                response.message
                || (type === 'master' ? 'Password changed successfully' : 'Investor password changed successfully'),
            );
        } catch (err) {
            if (!isMountedRef.current || requestId !== requestIdRef.current) return;
            const resolved = extractPasswordIssueFromError(err, type);
            setValidationError(resolved);
            focusField(resolved.field);
        } finally {
            if (isMountedRef.current && requestId === requestIdRef.current) {
                setIsLoading(false);
            }
        }
    };

    return createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-transparent p-4" onClick={onClose}>
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${dialogId}-title`}
                tabIndex={-1}
                style={dragStyle}
                className="rtx-action-sheet bg-[#131316] border border-zinc-700 rounded-lg shadow-2xl flex flex-col w-[400px] max-w-full max-h-[calc(100dvh-32px)] overflow-hidden"
                onClick={e => e.stopPropagation()}
            >
                <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-2.5 border-b border-zinc-800 bg-[#191a1e]" {...dragHandleProps}>
                    <h2 id={`${dialogId}-title`} className="min-w-0 break-words text-zinc-200 font-medium">{tr("Change Password - ")}{accountLogin}</h2>
                    <button type="button" onClick={onClose} aria-label={tr("Close")} className="shrink-0 text-zinc-400 hover:text-white transition-colors">
                        ✕
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="min-h-0 overflow-y-auto p-3.5 space-y-2.5">
                    <div className="space-y-1">
                        <label htmlFor={`${dialogId}-type`} className="text-xs text-zinc-400">{tr("Password Type")}</label>
                        <select
                            id={`${dialogId}-type`}
                            value={type}
                            onChange={(e) => handleTypeChange(e.target.value as PasswordChangeType)}
                            className="w-full bg-[#0d0d11] border border-zinc-700 rounded px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:border-zinc-600"
                        >
                            <option value="master">{tr("Master Password")}</option>
                            <option value="investor">{tr("Investor Password (Read-only)")}</option>
                        </select>
                    </div>

                    {type === 'master' && (
                        <PasswordField
                            key={`${accountLogin}:${type}:current`}
                            id={`${dialogId}-current`}
                            inputRef={setCurrentPasswordInput}
                            label={tr("Current Password")}
                            value={oldPassword}
                            onChange={handleOldPasswordChange}
                            placeholder={tr("Enter current password")}
                            invalid={validationError?.field === 'current'}
                            errorId={errorId}
                        />
                    )}

                    <PasswordField
                        key={`${accountLogin}:${type}:new`}
                        id={`${dialogId}-new`}
                        inputRef={setNewPasswordInput}
                        label={tr("New Password")}
                        value={newPassword}
                        onChange={handleNewPasswordChange}
                        placeholder={tr("Enter new password")}
                        invalid={validationError?.field === 'new'}
                        errorId={errorId}
                    />

                    <PasswordField
                        key={`${accountLogin}:${type}:confirm`}
                        id={`${dialogId}-confirm`}
                        inputRef={confirmPasswordRef}
                        label={tr("Confirm New Password")}
                        value={confirmPassword}
                        onChange={handleConfirmPasswordChange}
                        onBlur={handleConfirmPasswordBlur}
                        placeholder={tr("Confirm new password")}
                        invalid={validationError?.field === 'confirm'}
                        errorId={errorId}
                    />

                    {validationError && (
                        <div id={errorId} role="alert" className="p-2 bg-red-500/10 border border-red-500/20 text-red-500 text-xs rounded">
                            {tr(validationError.message)}
                        </div>
                    )}

                    {success && (
                        <div role="status" className="p-2 bg-green-500/10 border border-green-500/20 text-green-500 text-xs rounded">
                            {tr(success)}
                        </div>
                    )}

                    <div className="pt-2">
                        <button
                            type="submit"
                            disabled={isLoading}
                            className="w-full bg-zinc-700 hover:bg-zinc-600 text-white font-medium py-2 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isLoading ? tr("Changing...") : tr("Change Password")}
                        </button>
                    </div>
                </form>
            </div>
        </div>,
        document.body
    );
}

export function ChangePasswordDialog({ isOpen, onClose, accountLogin }: ChangePasswordDialogProps) {
    if (!isOpen || !accountLogin || typeof document === 'undefined') return null;

    return (
        <ChangePasswordDialogContent
            key={accountLogin}
            onClose={onClose}
            accountLogin={accountLogin}
        />
    );
}
