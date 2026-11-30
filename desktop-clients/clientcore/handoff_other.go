//go:build !windows && !unix

package clientcore

import "time"

// processProbeSupported is false here: the handoff wait cannot observe the old process,
// so it returns at once. The fixed-port bind with retry still refuses a busy port.
const processProbeSupported = false

func processAlive(pid int) bool {
	return false
}

func currentHandoffProcessCreation() (uint64, error) { return 0, nil }

func waitForHandoffProcess(int, uint64, time.Duration) error { return nil }
