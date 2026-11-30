import { useEffect } from 'react';
import {
  isShortcutInput,
  isShortcutLocalScope,
  isShortcutOverlay,
} from '../../services/keyboardShortcutManager';
import { isBarReplayEnabled } from './flags';
import { useReplayStore } from './useReplayStore';

/**
 * Keyboard shortcuts active strictly while Bar Replay is open:
 * - `Shift+ArrowDown`: toggle Play / Pause
 * - `Shift+ArrowRight`: step forward one update interval
 * - `Escape`: cancel bar-selection mode (falls through to modals/drawings otherwise)
 *
 * Zero listeners attached when `isBarReplayEnabled()` is false or replay is idle.
 */
export const useReplayShortcuts = (enabled: boolean): void => {
  useEffect(() => {
    if (!enabled || !isBarReplayEnabled()) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isShortcutInput(event) || isShortcutLocalScope(event)) return;

      const state = useReplayStore.getState();
      if (state.status === 'idle') return;

      if (event.key === 'Escape') {
        if (state.datePickerOpen) {
          event.preventDefault();
          state.setDatePickerOpen(false);
          return;
        }
        if (state.resumePromptSession) {
          event.preventDefault();
          state.exitReplay({ saveSession: false, showSummary: false });
          return;
        }
        if (state.status === 'selecting') {
          event.preventDefault();
          if (state.cursorSec !== null) {
            state.pause();
          } else {
            state.exitReplay({ saveSession: false, showSummary: false });
          }
          return;
        }
        return;
      }

      if (isShortcutOverlay(event)) return;

      if (event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        if (event.key === 'ArrowDown') {
          if (state.status === 'playing' || state.status === 'paused' || state.status === 'ready') {
            event.preventDefault();
            state.togglePlayPause();
          }
          return;
        }
        if (event.key === 'ArrowRight') {
          if (state.status === 'playing' || state.status === 'paused' || state.status === 'ready') {
            event.preventDefault();
            void state.stepForward();
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enabled]);
};
