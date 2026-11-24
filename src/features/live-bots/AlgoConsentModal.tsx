import React, { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Lock, ShieldAlert, X } from 'lucide-react';
import { useDialogFocusScope } from '../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../hooks/useDraggableSheet';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import type { TradingAccountType } from '../../services/tradingAccountType';
import {
  ALGO_RISK_WAIVER_CLAUSES,
  DEFAULT_ALGO_WAIVER_VERSION,
  liveBotsService,
  type AlgoConsentResponse,
  type AlgoConsentSubmitPayload,
} from './liveBotsService';

export interface AlgoConsentModalProps {
  isOpen: boolean;
  waiverVersion?: string;
  botName?: string;
  accountMode?: TradingAccountType;
  accountLogin?: string | number | null;
  brokerId?: string;
  algoLiveAccountsEnabled?: boolean;
  onSubmitConsent?: (payload: AlgoConsentSubmitPayload) => Promise<AlgoConsentResponse | void>;
  onSuccess?: (result: AlgoConsentResponse) => void;
  onCancel: () => void;
}

/**
 * Mandatory Trader Automated Trading Risk Waiver and e-Consent dialog.
 * Persists explicit acknowledgement to POST /api/v2/algo/consent before a bot can be started.
 */
export const AlgoConsentModal: React.FC<AlgoConsentModalProps> = ({
  isOpen,
  waiverVersion = DEFAULT_ALGO_WAIVER_VERSION,
  botName,
  accountMode = 'demo',
  accountLogin,
  brokerId,
  algoLiveAccountsEnabled = false,
  onSubmitConsent,
  onSuccess,
  onCancel,
}) => {
  const tr = useUiTranslation();
  const [acknowledged, setAcknowledged] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(isOpen);
  const [prevWaiverVersion, setPrevWaiverVersion] = useState(waiverVersion);

  if (prevOpen !== isOpen || prevWaiverVersion !== waiverVersion) {
    setPrevOpen(isOpen);
    setPrevWaiverVersion(waiverVersion);
    if (isOpen) {
      setAcknowledged(false);
      setIsSubmitting(false);
      setError(null);
    }
  }

  const dialogRef = useRef<HTMLDivElement>(null);
  const checkboxRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const checkboxId = useId();

  useDialogFocusScope({
    isOpen,
    dialogRef,
    onClose: onCancel,
    initialFocusRef: checkboxRef,
    closeOnEscape: !isSubmitting,
  });

  const { dragStyle, dragHandleProps } = useDraggableSheet({
    isOpen,
    elementRef: dialogRef,
  });

  if (!isOpen) return null;

  const parsedLogin =
    accountLogin !== null && accountLogin !== undefined && String(accountLogin).trim() !== ''
      ? Number(accountLogin)
      : undefined;
  const numericLogin = parsedLogin !== undefined && Number.isFinite(parsedLogin) && parsedLogin > 0
    ? parsedLogin
    : undefined;

  const handleConfirm = async () => {
    if (!acknowledged || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      const payload: AlgoConsentSubmitPayload = {
        waiver_version: waiverVersion,
        acknowledged: true,
        ...(brokerId ? { broker_id: brokerId } : {}),
        ...(numericLogin ? { account_login: numericLogin } : {}),
        account_mode: accountMode,
      };
      const submitFn = onSubmitConsent ?? ((req: AlgoConsentSubmitPayload) => liveBotsService.submitConsent(req));
      const response = await submitFn(payload);
      const resolved: AlgoConsentResponse = typeof response === 'object' && response !== null
        ? response
        : {
          consented: true,
          waiver_version: waiverVersion,
          accepted_at: new Date().toISOString(),
        };
      onSuccess?.(resolved);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Failed to record automated trading consent.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="rtx-confirm-dialog-backdrop fixed inset-0 flex items-center justify-center p-4"
      data-testid="algo-consent-backdrop"
      style={{
        zIndex: 'var(--z-modal)',
        backgroundColor: 'transparent',
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && !isSubmitting) {
          onCancel();
        }
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-shortcut-scope="local"
        data-testid="algo-consent-modal"
        tabIndex={-1}
        className="rtx-action-sheet rtx-legacy-sheet rtx-confirm-dialog flex w-full max-w-[540px] flex-col overflow-hidden"
        style={{
          ...dragStyle,
          maxHeight: 'calc(100dvh - 32px)',
          backgroundColor: 'var(--bg-secondary)',
          color: 'var(--text-primary)',
          borderWidth: '1px',
          borderStyle: 'solid',
          borderColor: 'var(--border-secondary)',
          borderRadius: 'var(--radius-md)',
          boxShadow: 'var(--shadow-xl)',
          fontFamily: 'var(--font-sans)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="rtx-legacy-sheet__header rtx-confirm-dialog__header flex shrink-0 items-center justify-between gap-2 px-4 py-2.5"
          style={{
            backgroundColor: 'var(--bg-tertiary)',
            borderBottomWidth: '1px',
            borderBottomStyle: 'solid',
            borderBottomColor: 'var(--border-primary)',
          }}
          {...dragHandleProps}
        >
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert size={16} style={{ color: 'var(--color-warning)', flexShrink: 0 }} aria-hidden="true" />
            <h2
              id={titleId}
              className="truncate text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {tr('Automated Trading Risk Waiver & e-Consent')}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span
              className="badge badge-neutral font-mono"
              data-testid="algo-consent-version"
              style={{
                backgroundColor: 'var(--bg-quaternary)',
                color: 'var(--text-secondary)',
                borderWidth: '1px',
                borderStyle: 'solid',
                borderColor: 'var(--border-primary)',
              }}
            >
              {waiverVersion}
            </span>
            <button
              type="button"
              onClick={onCancel}
              disabled={isSubmitting}
              aria-label={tr('Close consent dialog')}
              className="inline-flex h-7 w-7 items-center justify-center rounded-sm transition-colors"
              style={{
                color: 'var(--text-secondary)',
                backgroundColor: 'transparent',
              }}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div
          id={bodyId}
          className="rtx-legacy-sheet__body rtx-confirm-dialog__content min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs"
          style={{
            backgroundColor: 'var(--bg-secondary)',
            color: 'var(--text-primary)',
          }}
        >
          <div
            className="flex items-start gap-2.5 rounded p-2.5"
            style={{
              backgroundColor: 'var(--color-warning-dim)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--color-warning)',
            }}
          >
            <AlertTriangle size={16} style={{ color: 'var(--color-warning)', flexShrink: 0, marginTop: '2px' }} aria-hidden="true" />
            <div className="space-y-1">
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {botName
                  ? tr('Authorization required before starting {{botName}}', { botName })
                  : tr('Mandatory automated trading risk acknowledgement')}
              </div>
              <div style={{ color: 'var(--text-secondary)' }}>
                {numericLogin
                  ? tr('Account {{login}} ({{mode}}) · ', { login: String(numericLogin), mode: accountMode.toUpperCase() })
                  : ''}
                {algoLiveAccountsEnabled
                  ? tr('Server-side execution enabled per broker policy.')
                  : tr('Demo-only safety mode active: live real-money bot execution is disabled by broker configuration.')}
              </div>
            </div>
          </div>

          <div
            className="space-y-2 rounded p-3"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--border-primary)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                {tr('Risk Disclosure Terms')}
              </span>
              {!algoLiveAccountsEnabled && (
                <span
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--color-warning)',
                    borderWidth: '1px',
                    borderStyle: 'solid',
                    borderColor: 'var(--border-secondary)',
                  }}
                >
                  <Lock size={11} aria-hidden="true" />
                  {tr('Demo Only')}
                </span>
              )}
            </div>
            <ol className="list-decimal space-y-1.5 pl-4" style={{ color: 'var(--text-primary)' }}>
              {ALGO_RISK_WAIVER_CLAUSES.map((clause, idx) => (
                <li key={idx} className="leading-relaxed">
                  {tr(clause)}
                </li>
              ))}
            </ol>
          </div>

          {error && (
            <div
              role="alert"
              data-testid="algo-consent-error"
              className="flex items-start gap-2 rounded p-2.5 text-xs"
              style={{
                backgroundColor: 'var(--color-loss-dimmer)',
                borderWidth: '1px',
                borderStyle: 'solid',
                borderColor: 'var(--color-loss)',
                color: 'var(--color-loss)',
              }}
            >
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <label
            htmlFor={checkboxId}
            className="flex cursor-pointer items-start gap-2.5 rounded p-2.5"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: acknowledged ? 'var(--color-profit)' : 'var(--border-secondary)',
            }}
          >
            <input
              ref={checkboxRef}
              id={checkboxId}
              data-testid="algo-consent-checkbox"
              type="checkbox"
              checked={acknowledged}
              disabled={isSubmitting}
              onChange={(event) => setAcknowledged(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer"
            />
            <span className="leading-snug" style={{ color: 'var(--text-primary)' }}>
              {tr('I have read and accept Automated Trading Risk Waiver {{version}}, and I authorize server-side execution of my selected algo bots on this account.', {
                version: waiverVersion,
              })}
            </span>
          </label>
        </div>

        <div
          className="rtx-legacy-sheet__footer rtx-confirm-dialog__footer flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 py-2.5"
          style={{
            backgroundColor: 'var(--bg-tertiary)',
            borderTopWidth: '1px',
            borderTopStyle: 'solid',
            borderTopColor: 'var(--border-primary)',
          }}
        >
          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            className="rtx-confirm-dialog__cancel inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-quaternary)',
              color: 'var(--text-primary)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: 'var(--border-secondary)',
            }}
          >
            {tr('Cancel')}
          </button>
          <button
            type="button"
            data-testid="algo-consent-confirm"
            onClick={() => void handleConfirm()}
            disabled={!acknowledged || isSubmitting}
            className="rtx-legacy-sheet__primary rtx-confirm-dialog__confirm inline-flex items-center gap-1.5 rounded px-4 py-1.5 text-xs font-semibold"
            style={{
              backgroundColor: acknowledged && !isSubmitting ? 'var(--color-profit)' : 'var(--bg-quaternary)',
              color: acknowledged && !isSubmitting ? 'var(--text-inverse)' : 'var(--text-quaternary)',
              borderWidth: '1px',
              borderStyle: 'solid',
              borderColor: acknowledged && !isSubmitting ? 'var(--color-profit)' : 'var(--border-primary)',
              cursor: !acknowledged || isSubmitting ? 'not-allowed' : 'pointer',
            }}
          >
            <CheckCircle2 size={14} aria-hidden="true" />
            {isSubmitting ? tr('Submitting Consent...') : tr('Confirm & Enable Automated Trading')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
