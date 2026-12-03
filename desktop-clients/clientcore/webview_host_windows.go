//go:build windows

package clientcore

import (
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

// WebView2 must be opened and closed on a Win32 STA. The convenience constructor
// in go-webview2 waits without a deadline and its completion handlers call
// log.Fatal. Use the same loader and profile with explicit completion handlers.
type webViewCOM struct {
	methods *[64]uintptr
}

//go:uintptrescapes
func (obj *webViewCOM) call(slot int, args ...uintptr) uintptr {
	value, _, _ := syscall.SyscallN(obj.methods[slot], append([]uintptr{uintptr(unsafe.Pointer(obj))}, args...)...)
	runtime.KeepAlive(obj)
	return value
}

// Slots are from the base Win32 IUnknown, ICoreWebView2Environment,
// ICoreWebView2Controller and ICoreWebView2 interfaces.
const (
	comAddRef                        = 1
	comRelease                       = 2
	envCreateController              = 3
	controllerShow                   = 4
	controllerBounds                 = 6
	controllerFocus                  = 12
	controllerParentMoved            = 23
	controllerClose                  = 24
	controllerGetWebView             = 25
	webViewNavigate                  = 5
	webViewAddNavigationStarting     = 7
	webViewRemoveNavigationStarting  = 8
	webViewAddPermissionRequested    = 23
	webViewRemovePermissionRequested = 24
	webViewAddNewWindowRequested     = 44
	webViewRemoveNewWindowRequested  = 45
	navStartingGetURI                = 3
	navStartingPutCancel             = 8
	newWindowGetURI                  = 3
	newWindowPutHandled              = 6
	permissionGetURI                 = 3
	permissionGetKind                = 4
	permissionPutState               = 7
	permissionClipboardRead          = 6
	permissionAllow                  = 1
	permissionDeny                   = 2

	wmDestroy  = 0x0002
	wmMove     = 0x0003
	wmSize     = 0x0005
	wmActivate = 0x0006
	wmClose    = 0x0010
	wmQuit     = 0x0012
	wmMoving   = 0x0216

	wmAppSetTitle = 0x8001
)

type webViewInitError struct {
	stage  string
	result uint32
	cause  error
}

func (e webViewInitError) Error() string {
	if e.cause != nil {
		return fmt.Sprintf("%s failed: %v", e.stage, e.cause)
	}
	return fmt.Sprintf("%s failed (HRESULT 0x%08x)", e.stage, e.result)
}

func failedWebViewCall(stage string, result uintptr) error {
	if int32(result) < 0 {
		return webViewInitError{stage: stage, result: uint32(result)}
	}
	return nil
}

type webViewCallback struct {
	methods *[4]uintptr
	host    *webViewHost
	iid     *windows.GUID
	refs    atomic.Uint32
	pin     runtime.Pinner
}

type webViewHost struct {
	hwnd               uintptr
	controller         *webViewCOM
	controllerCallback *webViewCallback
	err                error
	closed             bool
	trustedOrigin      *url.URL
}

var (
	wvUser32           = syscall.NewLazyDLL("user32.dll")
	wvOle32            = syscall.NewLazyDLL("ole32.dll")
	wvGetModule        = syscall.NewLazyDLL("kernel32.dll").NewProc("GetModuleHandleW")
	wvRegisterClass    = wvUser32.NewProc("RegisterClassExW")
	wvCreateWindow     = wvUser32.NewProc("CreateWindowExW")
	wvDestroyWindow    = wvUser32.NewProc("DestroyWindow")
	wvPostMessage      = wvUser32.NewProc("PostMessageW")
	wvSetWindowText    = wvUser32.NewProc("SetWindowTextW")
	wvGetClientRect    = wvUser32.NewProc("GetClientRect")
	wvPeekMessage      = wvUser32.NewProc("PeekMessageW")
	wvTranslateMessage = wvUser32.NewProc("TranslateMessage")
	wvDispatchMessage  = wvUser32.NewProc("DispatchMessageW")
	wvWaitForMessage   = wvUser32.NewProc("MsgWaitForMultipleObjectsEx")
	wvInitCOM          = wvOle32.NewProc("CoInitializeEx")
	wvUninitCOM        = wvOle32.NewProc("CoUninitialize")
	wvTaskMemFree      = wvOle32.NewProc("CoTaskMemFree")

	wvIIDUnknown            = windows.GUID{Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
	wvIIDEnvironment        = windows.GUID{Data1: 0x4e8a3389, Data2: 0xc9d8, Data3: 0x4bd2, Data4: [8]byte{0xb6, 0xb5, 0x12, 0x4f, 0xee, 0x6c, 0xc1, 0x4d}}
	wvIIDController         = windows.GUID{Data1: 0x6c4819f3, Data2: 0xc9b7, Data3: 0x4260, Data4: [8]byte{0x81, 0x27, 0xc9, 0xf5, 0xbd, 0xe7, 0xf6, 0x8c}}
	wvIIDPermission         = windows.GUID{Data1: 0x15e1c6a3, Data2: 0xc72a, Data3: 0x4df3, Data4: [8]byte{0x91, 0xd7, 0xd0, 0x97, 0xfb, 0xec, 0x6b, 0xfd}}
	wvIIDNavigationStarting = windows.GUID{Data1: 0x9adbe429, Data2: 0xf36d, Data3: 0x432b, Data4: [8]byte{0x9d, 0xdc, 0xf8, 0x88, 0x1f, 0xbd, 0x76, 0xe3}}
	wvIIDNewWindowRequested = windows.GUID{Data1: 0xd4c185fe, Data2: 0xc81c, Data3: 0x4989, Data4: [8]byte{0x97, 0xaf, 0x2d, 0x3f, 0xa7, 0xab, 0x56, 0x51}}
	wvPermissionCallbacks   = [4]uintptr{syscall.NewCallback(wvQueryInterface), syscall.NewCallback(wvAddRef),
		syscall.NewCallback(wvRelease), syscall.NewCallback(wvPermissionRequested)}
	wvNavigationStartingCallbacks = [4]uintptr{syscall.NewCallback(wvQueryInterface), syscall.NewCallback(wvAddRef),
		syscall.NewCallback(wvRelease), syscall.NewCallback(wvNavigationStarting)}
	wvNewWindowRequestedCallbacks = [4]uintptr{syscall.NewCallback(wvQueryInterface), syscall.NewCallback(wvAddRef),
		syscall.NewCallback(wvRelease), syscall.NewCallback(wvNewWindowRequested)}
	wvEnvironmentCallbacks = [4]uintptr{syscall.NewCallback(wvQueryInterface), syscall.NewCallback(wvAddRef),
		syscall.NewCallback(wvRelease), syscall.NewCallback(wvEnvironmentCompleted)}
	wvControllerCallbacks = [4]uintptr{syscall.NewCallback(wvQueryInterface), syscall.NewCallback(wvAddRef),
		syscall.NewCallback(wvRelease), syscall.NewCallback(wvControllerCompleted)}

	// Go roots each pinned callback until its last COM Release, including
	// callbacks that outlive an abandoned startup attempt.
	liveWebViewCallbacks sync.Map

	// Run owns a single native window on its locked OS thread.
	activeWebViewHost *webViewHost
	wvWindowProc      = syscall.NewCallback(webViewWndProc)

	activeWindowHWND     atomic.Uintptr
	windowMaximized      atomic.Bool
	pendingWindowTitleMu sync.Mutex
	pendingWindowTitle   string
)

func wvQueryInterface(callback *webViewCallback, iid *windows.GUID, out **webViewCallback) uintptr {
	const eNoInterface = 0x80004002
	if *iid != wvIIDUnknown && *iid != *callback.iid {
		*out = nil
		return eNoInterface
	}
	*out = callback
	wvAddRef(callback)
	return 0
}

func newWebViewCallback(host *webViewHost, methods *[4]uintptr, iid *windows.GUID) *webViewCallback {
	callback := &webViewCallback{methods: methods, host: host, iid: iid}
	callback.refs.Store(1)
	callback.pin.Pin(callback)
	liveWebViewCallbacks.Store(callback, struct{}{})
	return callback
}

func wvAddRef(callback *webViewCallback) uintptr {
	return uintptr(callback.refs.Add(1))
}

func wvRelease(callback *webViewCallback) uintptr {
	if callback == nil {
		return 0
	}
	remaining := callback.refs.Add(^uint32(0))
	if remaining == 0 {
		liveWebViewCallbacks.Delete(callback)
		callback.pin.Unpin()
	}
	return uintptr(remaining)
}

func trustedWebViewPermissionOrigin(trusted *url.URL, uri string) bool {
	origin, err := url.Parse(uri)
	return trusted != nil && err == nil && origin.User == nil &&
		origin.Scheme == trusted.Scheme && origin.Host == trusted.Host
}

func wvPermissionRequested(callback *webViewCallback, _ *webViewCOM, args *webViewCOM) uintptr {
	if callback == nil || callback.host == nil || callback.host.closed || args == nil {
		return 0
	}
	state := uintptr(permissionDeny)
	var permission uint32
	if err := failedWebViewCall("get permission kind", args.call(permissionGetKind, uintptr(unsafe.Pointer(&permission)))); err == nil &&
		permission == permissionClipboardRead {
		var uri *uint16
		if uerr := failedWebViewCall("get clipboard origin", args.call(permissionGetURI, uintptr(unsafe.Pointer(&uri)))); uerr == nil && uri != nil {
			if trustedWebViewPermissionOrigin(callback.host.trustedOrigin, windows.UTF16PtrToString(uri)) {
				state = permissionAllow
			}
		}
		if uri != nil {
			wvTaskMemFree.Call(uintptr(unsafe.Pointer(uri)))
		}
	}
	args.call(permissionPutState, state)
	return 0
}

func wvNavigationStarting(callback *webViewCallback, _ *webViewCOM, args *webViewCOM) uintptr {
	if callback == nil || callback.host == nil || callback.host.closed || args == nil {
		return 0
	}
	var uri *uint16
	err := failedWebViewCall("get navigation URI", args.call(navStartingGetURI, uintptr(unsafe.Pointer(&uri))))
	trusted := err == nil && uri != nil && trustedWebViewPermissionOrigin(callback.host.trustedOrigin, windows.UTF16PtrToString(uri))
	if uri != nil {
		wvTaskMemFree.Call(uintptr(unsafe.Pointer(uri)))
	}
	if !trusted {
		args.call(navStartingPutCancel, 1)
	}
	return 0
}

func wvNewWindowRequested(callback *webViewCallback, _ *webViewCOM, args *webViewCOM) uintptr {
	if callback == nil || callback.host == nil || callback.host.closed || args == nil {
		return 0
	}
	args.call(newWindowPutHandled, 1)
	return 0
}

func wvEnvironmentCompleted(callback *webViewCallback, result uintptr, environment *webViewCOM) uintptr {
	host := callback.host
	if host.closed {
		return 0
	}
	host.err = failedWebViewCall("WebView2 environment", result)
	if host.err == nil {
		if environment == nil {
			host.err = errors.New("WebView2 environment is unavailable")
		} else {
			host.err = failedWebViewCall("WebView2 controller request", environment.call(envCreateController,
				host.hwnd, uintptr(unsafe.Pointer(host.controllerCallback))))
		}
	}
	return 0
}

func wvControllerCompleted(callback *webViewCallback, result uintptr, controller *webViewCOM) uintptr {
	host := callback.host
	if host.closed {
		// The late controller is still owned by the callback caller.
		return 0
	}
	host.err = failedWebViewCall("WebView2 controller", result)
	if host.err == nil {
		if controller == nil {
			host.err = errors.New("WebView2 controller is unavailable")
		} else {
			controller.call(comAddRef)
			host.controller = controller
		}
	}
	return 0
}

type webViewRect struct{ left, top, right, bottom int32 }

func (host *webViewHost) resize() {
	var bounds webViewRect
	if ok, _, _ := wvGetClientRect.Call(host.hwnd, uintptr(unsafe.Pointer(&bounds))); ok != 0 {
		host.controller.call(controllerBounds, uintptr(unsafe.Pointer(&bounds)))
	}
}

func webViewWndProc(hwnd, message, wParam, lParam uintptr) uintptr {
	if host := activeWebViewHost; host != nil && host.hwnd == hwnd {
		switch message {
		case wmClose:
			// Leave destruction to the STA cleanup after the controller closes.
			host.closed = true
			return 0
		case wmDestroy:
			host.closed = true
		case wmSize:
			windowMaximized.Store(wParam == 2)
			if host.controller != nil {
				host.resize()
			}
		case wmAppSetTitle:
			pendingWindowTitleMu.Lock()
			title := pendingWindowTitle
			pendingWindowTitleMu.Unlock()
			if title != "" {
				if ptr, err := syscall.UTF16PtrFromString(title); err == nil {
					_, _, _ = wvSetWindowText.Call(hwnd, uintptr(unsafe.Pointer(ptr)))
				}
			}
			return 0
		case wmMove, wmMoving:
			if host.controller != nil {
				host.controller.call(controllerParentMoved)
			}
		case wmActivate:
			if wParam&0xffff != 0 && host.controller != nil {
				host.controller.call(controllerFocus, 0)
			}
		}
	}
	value, _, _ := procDefWindowProcW.Call(hwnd, message, wParam, lParam)
	return value
}

type webViewWindowClass struct {
	size, style                        uint32
	windowProc                         uintptr
	classExtra, windowExtra            int32
	instance, icon, cursor, background uintptr
	menu, name                         *uint16
	smallIcon                          uintptr
}

func newWebViewWindow(title string) (uintptr, error) {
	instance, _, _ := wvGetModule.Call(0)
	name := syscall.StringToUTF16Ptr("RTX5TerminalWebView")
	windowTitle, err := syscall.UTF16PtrFromString(title)
	if err != nil {
		return 0, err
	}
	class := webViewWindowClass{windowProc: wvWindowProc, instance: instance, name: name}
	class.size = uint32(unsafe.Sizeof(class))
	if atom, _, registerErr := wvRegisterClass.Call(uintptr(unsafe.Pointer(&class))); atom == 0 &&
		!errors.Is(registerErr, windows.ERROR_CLASS_ALREADY_EXISTS) {
		return 0, registerErr
	}
	const positionDefault = 0x80000000
	const overlappingWindow = 0x00cf0000
	hwnd, _, createErr := wvCreateWindow.Call(0, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(windowTitle)),
		overlappingWindow, positionDefault, positionDefault, 1480, 920, 0, 0, instance, 0)
	if hwnd == 0 {
		return 0, createErr
	}
	return hwnd, nil
}

type webViewMessage struct {
	hwnd           uintptr
	message        uint32
	wParam, lParam uintptr
	time           uint32
	x, y           int32
	private        uint32
}

func (host *webViewHost) pump(wait time.Duration) {
	const qsAllInput, mwmoInputAvailable = 0x04ff, 4
	_, _, _ = wvWaitForMessage.Call(0, 0, uintptr(wait.Milliseconds()), qsAllInput, mwmoInputAvailable)
	var message webViewMessage
	if available, _, _ := wvPeekMessage.Call(uintptr(unsafe.Pointer(&message)), 0, 0, 0, 1); available != 0 {
		if message.message == wmQuit {
			host.closed = true
			return
		}
		_, _, _ = wvTranslateMessage.Call(uintptr(unsafe.Pointer(&message)))
		_, _, _ = wvDispatchMessage.Call(uintptr(unsafe.Pointer(&message)))
	}
	runtime.KeepAlive(&message)
}

func (c *DesktopClient) openWebView2(urlStr, profile string, stopGUI <-chan struct{}, deadline time.Time, ready func() bool) error {
	const apartmentThreaded = 2
	hr, _, _ := wvInitCOM.Call(0, apartmentThreaded)
	if err := failedWebViewCall("WebView2 COM initialization", hr); err != nil {
		return err
	}

	var host *webViewHost
	var webView *webViewCOM
	var environment, controller, permission, navigation, newWindow *webViewCallback
	var permissionToken, navigationToken, newWindowToken int64
	var permissionRegistered, navigationRegistered, newWindowRegistered bool
	var started bool
	defer func() {
		stopWatchdog := armWebViewShutdownWatchdog(started, webView2CloseTimeout, exitStalledWebView)
		defer stopWatchdog()
		if host != nil {
			host.closed = true
			if permissionRegistered {
				webView.call(webViewRemovePermissionRequested, uintptr(permissionToken))
			}
			if navigationRegistered {
				webView.call(webViewRemoveNavigationStarting, uintptr(navigationToken))
			}
			if newWindowRegistered {
				webView.call(webViewRemoveNewWindowRequested, uintptr(newWindowToken))
			}
			if webView != nil {
				webView.call(comRelease)
			}
			if ctrl := host.controller; ctrl != nil {
				host.controller = nil
				ctrl.call(controllerClose)
				ctrl.call(comRelease)
			}
			activeWindowHWND.Store(0)
			windowMaximized.Store(false)
			_, _, _ = wvDestroyWindow.Call(host.hwnd)
			activeWebViewHost = nil
			wvRelease(environment)
			wvRelease(controller)
			wvRelease(permission)
			wvRelease(navigation)
			wvRelease(newWindow)
		}
		wvUninitCOM.Call()
	}()

	hwnd, err := newWebViewWindow(c.cfg.WindowTitle)
	if err != nil {
		return err
	}
	activeWindowHWND.Store(hwnd)
	origin, err := url.Parse(urlStr)
	if err != nil {
		activeWindowHWND.Store(0)
		windowMaximized.Store(false)
		_, _, _ = wvDestroyWindow.Call(hwnd)
		return err
	}
	host = &webViewHost{hwnd: hwnd, trustedOrigin: origin}
	activeWebViewHost = host
	environment = newWebViewCallback(host, &wvEnvironmentCallbacks, &wvIIDEnvironment)
	controller = newWebViewCallback(host, &wvControllerCallbacks, &wvIIDController)
	permission = newWebViewCallback(host, &wvPermissionCallbacks, &wvIIDPermission)
	navigation = newWebViewCallback(host, &wvNavigationStartingCallbacks, &wvIIDNavigationStarting)
	newWindow = newWebViewCallback(host, &wvNewWindowRequestedCallbacks, &wvIIDNewWindowRequested)
	host.controllerCallback = controller

	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-stopGUI:
			_, _, _ = wvPostMessage.Call(hwnd, wmClose, 0, 0)
		case <-done:
		}
	}()

	profilePtr, err := syscall.UTF16PtrFromString(profile)
	if err != nil {
		return err
	}
	hr, err = webviewloader.CreateCoreWebView2EnvironmentWithOptions(nil, profilePtr, 0, uintptr(unsafe.Pointer(environment)))
	if err != nil {
		return webViewInitError{stage: "WebView2 loader", cause: err}
	}
	if err := failedWebViewCall("WebView2 environment request", hr); err != nil {
		return err
	}
	err = awaitWebViewInitialization(deadline, host.pump, func() (bool, error) {
		return host.closed || host.controller != nil, host.err
	})
	if err != nil || host.closed {
		return err
	}

	hr = host.controller.call(controllerGetWebView, uintptr(unsafe.Pointer(&webView)))
	if err := failedWebViewCall("WebView2 access", hr); err != nil {
		return err
	}
	if webView == nil {
		return errors.New("WebView2 instance is unavailable")
	}
	hr = webView.call(webViewAddPermissionRequested, uintptr(unsafe.Pointer(permission)), uintptr(unsafe.Pointer(&permissionToken)))
	if err := failedWebViewCall("WebView2 clipboard permissions", hr); err != nil {
		return err
	}
	permissionRegistered = true
	hr = webView.call(webViewAddNavigationStarting, uintptr(unsafe.Pointer(navigation)), uintptr(unsafe.Pointer(&navigationToken)))
	if err := failedWebViewCall("WebView2 navigation guard", hr); err != nil {
		return err
	}
	navigationRegistered = true
	hr = webView.call(webViewAddNewWindowRequested, uintptr(unsafe.Pointer(newWindow)), uintptr(unsafe.Pointer(&newWindowToken)))
	if err := failedWebViewCall("WebView2 popup guard", hr); err != nil {
		return err
	}
	newWindowRegistered = true
	urlPtr, err := syscall.UTF16PtrFromString(urlStr)
	if err != nil {
		return err
	}
	if err := failedWebViewCall("WebView2 navigation", webView.call(webViewNavigate, uintptr(unsafe.Pointer(urlPtr)))); err != nil {
		return err
	}
	c.applyWin32WindowIconAndMaximize(hwnd)
	host.resize()
	host.controller.call(controllerShow, 1)
	host.controller.call(controllerFocus, 0)
	started = ready()
	if !started {
		// The watchdog owns the startup error dialog and process exit.
		select {}
	}
	for !host.closed {
		host.pump(time.Second)
	}
	return nil
}

func armWebViewShutdownWatchdog(started bool, budget time.Duration, expire func()) func() bool {
	if started {
		return armWebViewWatchdog(budget, expire)
	}
	return func() bool { return false }
}

func exitStalledWebView() {
	log.Print("[webview2] Native WebView2 shutdown exceeded its deadline")
	os.Exit(1)
}
