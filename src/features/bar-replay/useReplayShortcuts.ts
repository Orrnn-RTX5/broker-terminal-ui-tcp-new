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
 * - `Shift+ArrowDown` or `Space`: toggle Play / Pause
 * - `Shift+ArrowRight`: step forward one update interval
 * - `Shift+ArrowLeft`: step back one update interval
 * - `Escape`: cancel bar-selection mode (falls through to modals/drawings otherwise)
 *
 * Zero listeners attached when `isBarReplayEnabled()` is false or replay is idle.
 */
const isInteractiveButtonOrMenuTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest(
      'button, a[href], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"], [role="slider"]',
    ),
  );
};

export const useReplayShortcuts = (enabled: boolean): void => {
  useEffect(() => {
    if (!enabled || !isBarReplayEnabled()) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isShortcutInput(event) || isShortcutLocalScope(event)) return;

      const state = useReplayStore.getState();
      if (state.status === 'idle') return;

      if (event.key === 'Escape') {
        if (state.exitConfirmOpen) {
          event.preventDefault();
          state.cancelExitReplay();
          return;
        }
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

      // Spacebar toggles Play/Pause when focus is not on an interactive button/menu/input
      if (
        (event.key === ' ' || event.code === 'Space')
        && !event.shiftKey
        && !event.ctrlKey
        && !event.altKey
        && !event.metaKey
        && !isInteractiveButtonOrMenuTarget(event.target)
      ) {
        if (state.status === 'playing' || state.status === 'paused' || state.status === 'ready') {
          event.preventDefault();
          state.togglePlayPause();
        }
        return;
      }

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
          return;
        }
        if (event.key === 'ArrowLeft') {
          if (
            (state.status === 'playing' || state.status === 'paused' || state.status === 'ready' || state.status === 'ended')
            && state.canStepBack
          ) {
            event.preventDefault();
            void state.stepBack();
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
