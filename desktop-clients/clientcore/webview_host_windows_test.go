//go:build windows

package clientcore

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"runtime"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

func TestWebViewDelayedNativeCallbackRetainsPinnedOwnership(t *testing.T) {
	callback := newWebViewCallback(&webViewHost{}, &wvEnvironmentCallbacks, &wvIIDEnvironment)
	addr := uintptr(unsafe.Pointer(callback))
	nativeRef, _, _ := syscall.SyscallN(callback.methods[1], addr)
	if nativeRef != 2 {
		t.Fatalf("native AddRef = %d, want 2", nativeRef)
	}
	callback.host.closed = true
	wvRelease(callback)
	runtime.GC()
	if _, rooted := liveWebViewCallbacks.Load(callback); !rooted {
		t.Fatal("callback was released while the native operation still owned it")
	}
	result, _, _ := syscall.SyscallN(wvEnvironmentCallbacks[3], addr, 0, 0)
	if result != 0 {
		t.Fatalf("late completion returned 0x%x", result)
	}
	nativeRef, _, _ = syscall.SyscallN(wvEnvironmentCallbacks[2], addr)
	if _, rooted := liveWebViewCallbacks.Load(callback); nativeRef != 0 || rooted {
		t.Fatal("last COM Release did not clear callback ownership")
	}
	runtime.KeepAlive(callback)
}

func TestWebViewWatchdogRunsWhileNativeSTAIsBlocked(t *testing.T) {
	for _, phase := range []string{"loader", "controller close"} {
		t.Run(phase, func(t *testing.T) {
			runtime.LockOSThread()
			defer runtime.UnlockOSThread()
			expired := make(chan struct{})
			stop := armWebViewWatchdog(10*time.Millisecond, func() { close(expired) })
			defer stop()
			blockingNativeCallback := syscall.NewCallback(func(_ uintptr) uintptr {
				select {
				case <-expired:
					return 1
				case <-time.After(time.Second):
					return 0
				}
			})
			result, _, _ := syscall.SyscallN(blockingNativeCallback, 0)
			if result != 1 {
				t.Fatal("watchdog did not fire while the native STA was blocked")
			}
		})
	}
}

func TestWebViewFailedStartupCleanupWatchdogReleasesBothPortsBeforeDialog(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	var bridges []desktopBridge
	for range 2 {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		server := &http.Server{}
		defer server.Close()
		go server.Serve(listener)
		bridges = append(bridges, desktopBridge{server, listener})
	}
	shutdown := newDesktopShutdown(bridges...)
	visible, silent := make(chan struct{}), make(chan struct{})
	dismissDialog := make(chan struct{})
	defer close(dismissDialog)
	defer shutdown.armWebViewStartupWatchdog(40*time.Millisecond, func() {
		close(visible)
		<-dismissDialog
	})()
	defer armWebViewShutdownWatchdog(false, 5*time.Millisecond, func() { close(silent) })()

	stalledCleanup := syscall.NewCallback(func(_ uintptr) uintptr {
		select {
		case <-visible:
			return 1
		case <-silent:
			return 2
		case <-time.After(time.Second):
			return 0
		}
	})
	result, _, _ := syscall.SyscallN(stalledCleanup, 0)
	if result != 1 {
		t.Fatalf("failed startup cleanup returned %d, want visible watchdog (1)", result)
	}
	for _, bridge := range bridges {
		listener, err := net.Listen("tcp", bridge.listener.Addr().String())
		if err != nil {
			t.Fatalf("could not bind %s while the watchdog dialog was open: %v", bridge.listener.Addr(), err)
		}
		listener.Close()
	}
}

func TestWebViewInitErrorNearDeadlineReleasesBothPortsBeforeDialog(t *testing.T) {
	var bridges []desktopBridge
	for range 2 {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		server := &http.Server{}
		defer server.Close()
		go server.Serve(listener)
		bridges = append(bridges, desktopBridge{server, listener})
	}
	shutdown := newDesktopShutdown(bridges...)
	initErr := errors.New("WebView2 initialization failed")
	deadline := time.Now().Add(200 * time.Millisecond)
	err := awaitWebViewInitialization(deadline, func(time.Duration) {}, func() (bool, error) {
		return false, initErr
	})
	if !errors.Is(err, initErr) {
		t.Fatalf("initialization returned %v, want the reported controller error", err)
	}

	dialogOpened := make(chan struct{})
	dismissDialog := make(chan struct{})
	done := make(chan struct{})
	defer func() {
		close(dismissDialog)
		<-done
	}()
	go func() {
		defer close(done)
		shutdown.reportWebViewStartupFailure(func() {
			close(dialogOpened)
			<-dismissDialog
		})
	}()
	select {
	case <-dialogOpened:
	case <-time.After(time.Second):
		t.Fatal("startup error did not reach the dialog")
	}
	for _, bridge := range bridges {
		listener, err := net.Listen("tcp", bridge.listener.Addr().String())
		if err != nil {
			t.Fatalf("could not bind %s while the error dialog was open: %v", bridge.listener.Addr(), err)
		}
		listener.Close()
	}
}

func TestWebViewClipboardReadRequiresTheTrustedTerminalOrigin(t *testing.T) {
	origin, err := url.Parse("http://127.0.0.1:18403")
	if err != nil {
		t.Fatal(err)
	}
	if !trustedWebViewPermissionOrigin(origin, origin.String()+"/terminal") {
		t.Fatal("terminal clipboard read was denied")
	}
	for _, untrusted := range []string{"http://127.0.0.1:18404", "https://127.0.0.1:18403", "http://example.invalid", "http://name@127.0.0.1:18403"} {
		if trustedWebViewPermissionOrigin(origin, untrusted) {
			t.Errorf("granted clipboard permission to %s", untrusted)
		}
	}
}
