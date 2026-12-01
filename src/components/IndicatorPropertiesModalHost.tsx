/* Copyright (c) 2026 Orrnn */

import React from 'react';
import {
  IndicatorInputsDialog,
  type IndicatorInputsApplyPayload,
} from '../features/orrnn-editor/IndicatorInputsDialog';
import type { IndicatorPropertiesModalState } from '../hooks/useIndicatorPropertiesEditor';

export interface IndicatorPropertiesModalHostProps {
  modalState: IndicatorPropertiesModalState | null;
  onApply: (payload: IndicatorInputsApplyPayload) => Promise<void> | void;
  onClose: () => void;
}

export const IndicatorPropertiesModalHost: React.FC<IndicatorPropertiesModalHostProps> = ({
  modalState,
  onApply,
  onClose,
}) => {
  return (
    <IndicatorInputsDialog
      isOpen={Boolean(modalState)}
      manifest={modalState?.manifest ?? null}
      visualSchema={modalState?.visualSchema ?? null}
      initialValues={modalState?.initialValues}
      initialVisible={modalState && 'initialVisible' in modalState ? (modalState.initialVisible ?? true) : true}
      initialScopeMode={
        modalState && 'initialScopeMode' in modalState
          ? (modalState.initialScopeMode ?? 'symbol_all_tf')
          : 'symbol_all_tf'
      }
      initialStyleOverrides={modalState?.initialStyleOverrides}
      initialVisibleTimeframes={
        modalState && 'initialVisibleTimeframes' in modalState
          ? modalState.initialVisibleTimeframes
          : undefined
      }
      onApply={(payload) => {
        void onApply(payload);
      }}
      onClose={onClose}
    />
  );
};

export default IndicatorPropertiesModalHost;
