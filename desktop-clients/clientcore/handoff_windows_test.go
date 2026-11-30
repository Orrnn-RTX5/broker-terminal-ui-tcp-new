//go:build windows

package clientcore

import (
	"os"
	"syscall"
	"testing"
)

func TestHandoffWaitSkipsReusedPID(t *testing.T) {
	created, err := currentHandoffProcessCreation()
	if err != nil || created == 0 {
		t.Fatalf("current process creation time = %d, error %v", created, err)
	}
	handle, err := syscall.OpenProcess(syscall.SYNCHRONIZE|syscall.PROCESS_QUERY_INFORMATION, false, uint32(os.Getpid()))
	if err != nil {
		t.Fatal(err)
	}
	defer syscall.CloseHandle(handle)

	if err := waitForHandoffHandle(handle, created, 0); err == nil {
		t.Fatal("the matching live process did not reach the wait deadline")
	}
	if err := waitForHandoffHandle(handle, created+1, 0); err != nil {
		t.Fatalf("a process with a reused PID should be skipped: %v", err)
	}
}
