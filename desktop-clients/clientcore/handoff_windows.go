//go:build windows

package clientcore

import (
	"errors"
	"fmt"
	"os"
	"syscall"
	"time"
)

// processProbeSupported reports whether processAlive can actually observe another process.
const processProbeSupported = true

const handoffWaitTimeoutStatus = 0x00000102 // WAIT_TIMEOUT

// processAlive reports whether pid still has a running process object. A process that
// cannot be opened (already gone, or access denied) is reported as not alive: the port
// bind that follows is the real guard against running alongside the old instance.
func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	handle, err := syscall.OpenProcess(syscall.SYNCHRONIZE|syscall.PROCESS_QUERY_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer syscall.CloseHandle(handle)
	event, err := syscall.WaitForSingleObject(handle, 0)
	return err == nil && event == handoffWaitTimeoutStatus
}

func processCreationTime(handle syscall.Handle) (uint64, error) {
	var created, exited, kernel, user syscall.Filetime
	if err := syscall.GetProcessTimes(handle, &created, &exited, &kernel, &user); err != nil {
		return 0, err
	}
	return uint64(created.HighDateTime)<<32 | uint64(created.LowDateTime), nil
}

func currentHandoffProcessCreation() (uint64, error) {
	handle, err := syscall.GetCurrentProcess()
	if err != nil {
		return 0, fmt.Errorf("open current instance: %w", err)
	}
	created, err := processCreationTime(handle)
	if err != nil {
		return 0, fmt.Errorf("read current instance creation time: %w", err)
	}
	return created, nil
}

// Verify the process identity on the same handle used for the wait.
func waitForHandoffProcess(pid int, created uint64, timeout time.Duration) error {
	if pid <= 0 || uint64(pid) > uint64(^uint32(0)) || pid == os.Getpid() {
		return errors.New("invalid handoff PID")
	}
	access := uint32(syscall.SYNCHRONIZE)
	if created != 0 {
		access |= syscall.PROCESS_QUERY_INFORMATION
	}
	handle, err := syscall.OpenProcess(access, false, uint32(pid))
	if errors.Is(err, syscall.Errno(87)) {
		return nil // The old process has already exited.
	}
	if err != nil {
		return fmt.Errorf("open previous instance: %w", err)
	}
	defer syscall.CloseHandle(handle)
	return waitForHandoffHandle(handle, created, timeout)
}

func waitForHandoffHandle(handle syscall.Handle, created uint64, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	if created != 0 {
		actual, err := processCreationTime(handle)
		if err != nil {
			return fmt.Errorf("read previous instance creation time: %w", err)
		}
		if actual != created {
			return nil // The original process exited and its PID was reused.
		}
	}
	event, err := syscall.WaitForSingleObject(handle, uint32(max(0, time.Until(deadline).Milliseconds())))
	if err != nil {
		return fmt.Errorf("wait for previous instance: %w", err)
	}
	if event != syscall.WAIT_OBJECT_0 {
		return errors.New("the previous instance did not exit before the handoff deadline")
	}
	return nil
}
