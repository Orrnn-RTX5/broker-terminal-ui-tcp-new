import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import './replay-trading-tab.css';

export interface ReplayExitConfirmModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: (saveReplay: boolean) => void;
}

const ReplayExitConfirmDialogContent: React.FC<{
  onCancel: () => void;
  onConfirm: (saveReplay: boolean) => void;
}> = ({ onCancel, onConfirm }) => {
  const tr = useUiTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const checkboxId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [saveReplay, setSaveReplay] = useState(false);

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onCancel]);

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  const dialog = (
    <div
      className="rtx-replay-modal-backdrop"
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        data-testid="bar-replay-exit-confirm-modal"
        className="rtx-replay-exit-sheet"
        onClick={stopPropagation}
        onPointerDown={stopPropagation}
        onMouseDown={stopPropagation}
      >
        <div className="rtx-replay-exit-sheet__body">
          <button
            type="button"
            data-testid="bar-replay-exit-close"
            aria-label={tr('Close')}
            title={tr('Close')}
            onClick={onCancel}
            className="rtx-replay-exit-sheet__close"
          >
            <X size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>

          <h2 id={titleId} className="rtx-replay-exit-sheet__title">
            {tr('Log out of this replay?')}
          </h2>

          <p id={descriptionId} className="rtx-replay-exit-sheet__desc">
            {tr('Save the replay to continue it later. Otherwise, your progress will be lost.')}
          </p>

          <label htmlFor={checkboxId} className="rtx-replay-exit-sheet__checkbox-row">
            <input
              id={checkboxId}
              type="checkbox"
              data-testid="bar-replay-exit-save-checkbox"
              checked={saveReplay}
              onChange={(event) => setSaveReplay(event.currentTarget.checked)}
              className="rtx-replay-exit-sheet__checkbox-input"
            />
            <span
              className="rtx-replay-exit-sheet__checkbox-box"
              data-checked={saveReplay ? 'true' : 'false'}
              aria-hidden="true"
            >
              {saveReplay && <Check size={11} strokeWidth={2.7} />}
            </span>
            <span className="rtx-replay-exit-sheet__checkbox-label">
              {tr('Save this replay')}
            </span>
          </label>
        </div>

        <div className="rtx-replay-exit-sheet__actions">
          <button
            type="button"
            data-testid="bar-replay-exit-cancel"
            onClick={onCancel}
            className="rtx-replay-exit-sheet__cancel-btn"
          >
            {tr('Cancel')}
          </button>
          <button
            type="button"
            data-testid="bar-replay-exit-confirm"
            onClick={() => onConfirm(saveReplay)}
            className="rtx-replay-exit-sheet__confirm-btn"
          >
            {tr('Log out')}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(dialog, document.body);
  }
  return dialog;
};

export const ReplayExitConfirmModal: React.FC<ReplayExitConfirmModalProps> = ({
  open,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;
  return (
    <ReplayExitConfirmDialogContent
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
};
