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

	"golang.org/x/sys/windows"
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

var (
	wvTaskMemAlloc  = wvOle32.NewProc("CoTaskMemAlloc")
	wvRtlMoveMemory = syscall.NewLazyDLL("kernel32.dll").NewProc("RtlMoveMemory")
)

func allocCoTaskUTF16(t *testing.T, s string) uintptr {
	t.Helper()
	u16, err := syscall.UTF16FromString(s)
	if err != nil {
		t.Fatal(err)
	}
	bytesLen := uintptr(len(u16) * 2)
	ptr, _, _ := wvTaskMemAlloc.Call(bytesLen)
	if ptr == 0 {
		t.Fatal("CoTaskMemAlloc returned nil")
	}
	_, _, _ = wvRtlMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&u16[0])), bytesLen)
	runtime.KeepAlive(u16)
	return ptr
}

func TestWebViewCOMVtableSlotsFit64(t *testing.T) {
	if webViewAddNavigationStarting >= 64 || webViewRemoveNavigationStarting >= 64 ||
		webViewAddNewWindowRequested >= 64 || webViewRemoveNewWindowRequested >= 64 {
		t.Fatalf("WebView2 COM slot exceeds 64-entry vtable")
	}
	var com webViewCOM
	if unsafe.Sizeof(*com.methods) != 64*unsafe.Sizeof(uintptr(0)) {
		t.Fatalf("unexpected vtable size")
	}
}

func TestWebViewPermissionRequested_ExplicitDenyAndTrustedClipboardOnly(t *testing.T) {
	origin, err := url.Parse("http://127.0.0.1:18403")
	if err != nil {
		t.Fatal(err)
	}
	host := &webViewHost{trustedOrigin: origin}
	cb := newWebViewCallback(host, &wvPermissionCallbacks, &wvIIDPermission)
	defer wvRelease(cb)

	var currentKind uint32
	var currentURI string
	var uriErr uintptr
	var stateCalls []uintptr

	var vtable [64]uintptr
	vtable[permissionGetKind] = syscall.NewCallback(func(_ uintptr, outKind *uint32) uintptr {
		*outKind = currentKind
		return 0
	})
	vtable[permissionGetURI] = syscall.NewCallback(func(_ uintptr, outURI *uintptr) uintptr {
		if uriErr != 0 {
			*outURI = 0
			return uriErr
		}
		*outURI = allocCoTaskUTF16(t, currentURI)
		return 0
	})
	vtable[permissionPutState] = syscall.NewCallback(func(_ uintptr, state uintptr) uintptr {
		stateCalls = append(stateCalls, state)
		return 0
	})
	args := &webViewCOM{methods: &vtable}

	// 1. Non-clipboard permission on trusted origin -> explicit permissionDeny
	currentKind = 2 // e.g. camera
	currentURI = "http://127.0.0.1:18403/terminal"
	uriErr = 0
	stateCalls = nil
	wvPermissionRequested(cb, nil, args)
	if len(stateCalls) != 1 || stateCalls[0] != permissionDeny {
		t.Fatalf("non-clipboard stateCalls = %v, want [%d]", stateCalls, permissionDeny)
	}

	// 2. Clipboard permission on untrusted origin -> explicit permissionDeny
	currentKind = permissionClipboardRead
	currentURI = "http://127.0.0.1:18404/evil"
	stateCalls = nil
	wvPermissionRequested(cb, nil, args)
	if len(stateCalls) != 1 || stateCalls[0] != permissionDeny {
		t.Fatalf("untrusted clipboard stateCalls = %v, want [%d]", stateCalls, permissionDeny)
	}

	// 3. Clipboard permission when getURI fails -> explicit permissionDeny
	uriErr = 0x80004005 // E_FAIL
	stateCalls = nil
	wvPermissionRequested(cb, nil, args)
	if len(stateCalls) != 1 || stateCalls[0] != permissionDeny {
		t.Fatalf("failed getURI stateCalls = %v, want [%d]", stateCalls, permissionDeny)
	}

	// 4. Clipboard permission on trusted origin -> permissionAllow
	uriErr = 0
	currentURI = "http://127.0.0.1:18403/terminal"
	stateCalls = nil
	wvPermissionRequested(cb, nil, args)
	if len(stateCalls) != 1 || stateCalls[0] != permissionAllow {
		t.Fatalf("trusted clipboard stateCalls = %v, want [%d]", stateCalls, permissionAllow)
	}
	_ = windows.GUID{}
}

func TestWebViewNavigationStarting_OriginLockdown(t *testing.T) {
	origin, err := url.Parse("http://127.0.0.1:18403")
	if err != nil {
		t.Fatal(err)
	}
	host := &webViewHost{trustedOrigin: origin}
	cb := newWebViewCallback(host, &wvNavigationStartingCallbacks, &wvIIDNavigationStarting)
	defer wvRelease(cb)

	var currentURI string
	var uriErr uintptr
	var nilURI bool
	var cancelCalls []uintptr

	var vtable [64]uintptr
	vtable[navStartingGetURI] = syscall.NewCallback(func(_ uintptr, outURI *uintptr) uintptr {
		if uriErr != 0 {
			*outURI = 0
			return uriErr
		}
		if nilURI {
			*outURI = 0
			return 0
		}
		*outURI = allocCoTaskUTF16(t, currentURI)
		return 0
	})
	vtable[navStartingPutCancel] = syscall.NewCallback(func(_ uintptr, cancel uintptr) uintptr {
		cancelCalls = append(cancelCalls, cancel)
		return 0
	})
	args := &webViewCOM{methods: &vtable}

	// Trusted navigation -> not canceled
	currentURI = "http://127.0.0.1:18403/dashboard"
	uriErr = 0
	nilURI = false
	cancelCalls = nil
	wvNavigationStarting(cb, nil, args)
	if len(cancelCalls) != 0 {
		t.Fatalf("trusted navigation unexpectedly canceled: %v", cancelCalls)
	}

	// Untrusted URIs -> canceled
	for _, bad := range []string{
		"http://127.0.0.1:18404/",
		"https://127.0.0.1:18403/",
		"https://evil.invalid/",
		"http://user@127.0.0.1:18403/",
		"javascript:alert(1)",
		"file:///C:/Windows/win.ini",
		"about:blank",
	} {
		currentURI = bad
		uriErr = 0
		nilURI = false
		cancelCalls = nil
		wvNavigationStarting(cb, nil, args)
		if len(cancelCalls) != 1 || cancelCalls[0] != 1 {
			t.Fatalf("navigation to %q cancelCalls = %v, want [1]", bad, cancelCalls)
		}
	}

	// Error or nil URI -> canceled
	uriErr = 0x80004005
	cancelCalls = nil
	wvNavigationStarting(cb, nil, args)
	if len(cancelCalls) != 1 || cancelCalls[0] != 1 {
		t.Fatalf("error getURI cancelCalls = %v, want [1]", cancelCalls)
	}

	uriErr = 0
	nilURI = true
	cancelCalls = nil
	wvNavigationStarting(cb, nil, args)
	if len(cancelCalls) != 1 || cancelCalls[0] != 1 {
		t.Fatalf("nil getURI cancelCalls = %v, want [1]", cancelCalls)
	}
}

func TestWebViewNewWindowRequested_BlocksPopups(t *testing.T) {
	origin, err := url.Parse("http://127.0.0.1:18403")
	if err != nil {
		t.Fatal(err)
	}
	host := &webViewHost{trustedOrigin: origin}
	cb := newWebViewCallback(host, &wvNewWindowRequestedCallbacks, &wvIIDNewWindowRequested)
	defer wvRelease(cb)

	var handledCalls []uintptr
	var vtable [64]uintptr
	vtable[newWindowPutHandled] = syscall.NewCallback(func(_ uintptr, handled uintptr) uintptr {
		handledCalls = append(handledCalls, handled)
		return 0
	})
	args := &webViewCOM{methods: &vtable}

	wvNewWindowRequested(cb, nil, args)
	if len(handledCalls) != 1 || handledCalls[0] != 1 {
		t.Fatalf("newWindow handledCalls = %v, want [1]", handledCalls)
	}
}

func TestWebViewWndProc_NilControllerAfterCloseIsSafe(t *testing.T) {
	prev := activeWebViewHost
	defer func() { activeWebViewHost = prev }()

	const testHWND uintptr = 0x12345
	host := &webViewHost{hwnd: testHWND, closed: true, controller: nil}
	activeWebViewHost = host

	webViewWndProc(testHWND, wmSize, 0, 0)
	webViewWndProc(testHWND, wmMove, 0, 0)
	webViewWndProc(testHWND, wmActivate, 1, 0)
	webViewWndProc(testHWND, wmDestroy, 0, 0)
}
