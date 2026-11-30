//go:build unix

package clientcore

import (
	"errors"
	"syscall"
	"time"
)

// processProbeSupported reports whether processAlive can actually observe another process.
const processProbeSupported = true

// processAlive reports whether pid exists. Signal 0 sends nothing. EPERM means the
// process exists but belongs to someone else, so it is still alive.
func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func currentHandoffProcessCreation() (uint64, error) { return 0, nil }

func waitForHandoffProcess(pid int, _ uint64, timeout time.Duration) error {
	if !awaitProcessExit(pid, timeout, handoffPollInterval, processAlive) {
		return errors.New("the previous instance did not exit before the handoff deadline")
	}
	return nil
}
