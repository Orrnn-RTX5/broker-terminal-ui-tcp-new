//go:build windows

package clientcore

import (
	"io"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

var (
	win32DpiAwarenessOnce sync.Once
	win32SubclassOnce     sync.Once
	win32SubclassProcPtr  uintptr
	win32OrigWndProcs     sync.Map
	user32DpiDLL          = syscall.NewLazyDLL("user32.dll")
	procCallWindowProcW   = user32DpiDLL.NewProc("CallWindowProcW")
	procDefWindowProcW    = user32DpiDLL.NewProc("DefWindowProcW")
	procSetWindowPos      = user32DpiDLL.NewProc("SetWindowPos")
	procSetWindowLongPtr  = user32DpiDLL.NewProc("SetWindowLongPtrW")
	procSetWindowTextW    = user32DpiDLL.NewProc("SetWindowTextW")
)

func init() {
	EnableProcessDPIAwareness()
}

func win32DpiWndProc(hwnd, msg, wParam, lParam uintptr) uintptr {
	const (
		wmNcDestroy   = 0x0082
		wmDpiChanged  = 0x02E0
		swpNoZOrder   = 0x0004
		swpNoActivate = 0x0010
	)
	if orig, ok := win32OrigWndProcs.Load(hwnd); ok {
		origProc := orig.(uintptr)
		if msg == wmDpiChanged && lParam != 0 {
			rectPtr := *(*unsafe.Pointer)(unsafe.Pointer(&lParam))
			suggested := (*[4]int32)(rectPtr)
			width := suggested[2] - suggested[0]
			height := suggested[3] - suggested[1]
			if width > 0 && height > 0 {
				_, _, _ = procSetWindowPos.Call(
					hwnd,
					0,
					uintptr(suggested[0]),
					uintptr(suggested[1]),
					uintptr(width),
					uintptr(height),
					uintptr(swpNoZOrder|swpNoActivate),
				)
			}
			_, _, _ = procCallWindowProcW.Call(origProc, hwnd, msg, wParam, lParam)
			return 0
		}
		if msg == wmNcDestroy {
			win32OrigWndProcs.Delete(hwnd)
		}
		ret, _, _ := procCallWindowProcW.Call(origProc, hwnd, msg, wParam, lParam)
		return ret
	}
	ret, _, _ := procDefWindowProcW.Call(hwnd, msg, wParam, lParam)
	return ret
}

func installWin32DpiHandler(hwnd uintptr) {
	if hwnd == 0 {
		return
	}
	if _, exists := win32OrigWndProcs.Load(hwnd); exists {
		return
	}
	win32SubclassOnce.Do(func() {
		win32SubclassProcPtr = syscall.NewCallback(win32DpiWndProc)
	})
	if win32SubclassProcPtr == 0 {
		return
	}
	const gwlpWndProc = ^uintptr(3) // -4
	prev, _, _ := procSetWindowLongPtr.Call(hwnd, gwlpWndProc, win32SubclassProcPtr)
	if prev != 0 && prev != win32SubclassProcPtr {
		win32OrigWndProcs.Store(hwnd, prev)
	}
}

// EnableProcessDPIAwareness opts the Windows process into Per-Monitor V2 DPI
// awareness before any HWND or WebView2 controller is created so Windows and
// high-resolution external monitors render text crisply at native physical DPI
// without DWM bitmap scaling blur.
func EnableProcessDPIAwareness() {
	win32DpiAwarenessOnce.Do(func() {
		user32 := syscall.NewLazyDLL("user32.dll")
		// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)(-4)
		if proc := user32.NewProc("SetProcessDpiAwarenessContext"); proc.Find() == nil {
			const dpiAwarenessContextPerMonitorAwareV2 = ^uintptr(3)
			if r, _, _ := proc.Call(dpiAwarenessContextPerMonitorAwareV2); r != 0 {
				return
			}
		}
		shcore := syscall.NewLazyDLL("shcore.dll")
		if proc := shcore.NewProc("SetProcessDpiAwareness"); proc.Find() == nil {
			const processPerMonitorDPIAware = 2
			if hr, _, _ := proc.Call(processPerMonitorDPIAware); hr == 0 {
				return
			}
		}
		if proc := user32.NewProc("SetProcessDPIAware"); proc.Find() == nil {
			_, _, _ = proc.Call()
		}
	})
}

// SetProcessAppUserModelID sets a dedicated Windows AppUserModelID via shell32.dll
// so the Windows 10/11 Taskbar never groups RTX5 under a generic host icon.
func SetProcessAppUserModelID(appID string) {
	if strings.TrimSpace(appID) == "" {
		appID = "RTX5.Desktop.NativeClient"
	}
	shell32 := syscall.NewLazyDLL("shell32.dll")
	procSetAppID := shell32.NewProc("SetCurrentProcessExplicitAppUserModelID")
	if ptr, err := syscall.UTF16PtrFromString(appID); err == nil {
		_, _, _ = procSetAppID.Call(uintptr(unsafe.Pointer(ptr)))
	}
}

// ApplyDarkTitlebarAndIcon applies Windows 10/11 dark immersive titlebar attributes
// and sets the window & window-class icons (both BIG and SMALL) from embedded PE
// resource ID 1 (with fallback to rtx5.ico next to the executable).
func ApplyDarkTitlebarAndIcon(hwnd uintptr) {
	if hwnd == 0 {
		return
	}

	// 1. Enable Windows 10/11 Immersive Dark Titlebar (DWMWA_USE_IMMERSIVE_DARK_MODE = 20, fallback 19)
	dwmapi := syscall.NewLazyDLL("dwmapi.dll")
	procDwmSetWindowAttribute := dwmapi.NewProc("DwmSetWindowAttribute")
	darkMode := int32(1)
	_, _, _ = procDwmSetWindowAttribute.Call(hwnd, 20, uintptr(unsafe.Pointer(&darkMode)), unsafe.Sizeof(darkMode))
	_, _, _ = procDwmSetWindowAttribute.Call(hwnd, 19, uintptr(unsafe.Pointer(&darkMode)), unsafe.Sizeof(darkMode))

	// Paint a matching dark (#0a0c10) Win32 window background brush so WebView2
	// never flashes a white frame before the logo splash paints on Windows.
	gdi32 := syscall.NewLazyDLL("gdi32.dll")
	procCreateSolidBrush := gdi32.NewProc("CreateSolidBrush")
	if darkBrush, _, _ := procCreateSolidBrush.Call(uintptr(0x00100c0a)); darkBrush != 0 {
		user32Bg := syscall.NewLazyDLL("user32.dll")
		procSetClassBg := user32Bg.NewProc("SetClassLongPtrW")
		procInvalidateRect := user32Bg.NewProc("InvalidateRect")
		gclpHbrBackground := ^uintptr(9) // -10 in two's complement uintptr
		_, _, _ = procSetClassBg.Call(hwnd, gclpHbrBackground, darkBrush)
		_, _, _ = procInvalidateRect.Call(hwnd, 0, 1)
	}

	// 2. Load Icon ID 1 from embedded PE .rsrc (RT_GROUP_ICON ID 1) via LoadImageW
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	user32 := syscall.NewLazyDLL("user32.dll")
	procGetModuleHandleW := kernel32.NewProc("GetModuleHandleW")
	procLoadImageW := user32.NewProc("LoadImageW")
	procSendMessageW := user32.NewProc("SendMessageW")
	procSetClassLongPtrW := user32.NewProc("SetClassLongPtrW")

	const (
		imageIcon      = 1
		lrDefaultColor = 0x00000000
		lrLoadFromFile = 0x00000010
		wmSetIcon      = 0x0080
		iconSmall      = 0
		iconBig        = 1
	)

	hInst, _, _ := procGetModuleHandleW.Call(0)
	var hBig, hSmall uintptr
	if hInst != 0 {
		hBig, _, _ = procLoadImageW.Call(hInst, uintptr(1), imageIcon, 32, 32, lrDefaultColor)
		hSmall, _, _ = procLoadImageW.Call(hInst, uintptr(1), imageIcon, 16, 16, lrDefaultColor)
	}

	// 3. Fallback to rtx5.ico next to the executable if hBig or hSmall was not loaded
	if hBig == 0 || hSmall == 0 {
		if exePath, err := os.Executable(); err == nil {
			icoPath := filepath.Join(filepath.Dir(exePath), "rtx5.ico")
			if icoPtr, err := syscall.UTF16PtrFromString(icoPath); err == nil {
				if hBig == 0 {
					hBig, _, _ = procLoadImageW.Call(0, uintptr(unsafe.Pointer(icoPtr)), imageIcon, 32, 32, lrLoadFromFile)
				}
				if hSmall == 0 {
					hSmall, _, _ = procLoadImageW.Call(0, uintptr(unsafe.Pointer(icoPtr)), imageIcon, 16, 16, lrLoadFromFile)
				}
			}
		}
	}

	// 4. Apply both WM_SETICON and SetClassLongPtrW (GCLP_HICON = -14, GCLP_HICONSM = -34)
	gclpHIcon := ^uintptr(13)   // -14 in two's complement uintptr
	gclpHIconSm := ^uintptr(33) // -34 in two's complement uintptr
	if hBig != 0 {
		_, _, _ = procSendMessageW.Call(hwnd, wmSetIcon, iconBig, hBig)
		_, _, _ = procSetClassLongPtrW.Call(hwnd, gclpHIcon, hBig)
	}
	if hSmall != 0 {
		_, _, _ = procSendMessageW.Call(hwnd, wmSetIcon, iconSmall, hSmall)
		_, _, _ = procSetClassLongPtrW.Call(hwnd, gclpHIconSm, hSmall)
	}
	installWin32DpiHandler(hwnd)
}

// Bind before navigation so the shared caption writer can also run at boot.
func bindNativeWindowCaption(bind func(string, any) error, hwnd uintptr, cleanCaption func(string) string) error {
	return bind("rtx5SetDesktopTitle", func(title string) error {
		title = cleanCaption(title)
		text, err := syscall.UTF16PtrFromString(title)
		if err != nil {
			return err
		}
		if result, _, winErr := procSetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(text))); result == 0 {
			return winErr
		}
		return nil
	})
}

func (c *DesktopClient) nativeWindowCaption(title string) string {
	if c.cfg.Kind != KindTerminal {
		return title
	}
	platform := c.cfg.WindowTitle
	suffix, found := strings.CutPrefix(title, platform+" - ")
	if !found {
		return platform
	}
	c.mu.RLock()
	handles := c.brokerLookupOnlyHandlesLocked(c.activeBrokerID, c.activeBrokerName)
	c.mu.RUnlock()
	return platform + " - " + brokerCaption(suffix, handles)
}

func (s *desktopShutdown) armWebViewStartupWatchdog(budget time.Duration, show func()) func() bool {
	return armWebViewWatchdog(budget, func() { s.reportWebViewStartupFailure(show) })
}

func (c *DesktopClient) runNativeWin32Window(urlStr string, profileName string, exeDir string, sigCh <-chan os.Signal) bool {
	deadline := time.Now().Add(webView2CreateTimeout)
	completeStartup := c.shutdown.armWebViewStartupWatchdog(webView2CreateTimeout+time.Second, func() {
		fatalStartupError("The terminal could not start WebView2. Close any previous terminal and try again.")
	})
	defer completeStartup()

	stopGUI, done, started := make(chan struct{}), make(chan struct{}), make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-sigCh:
			close(stopGUI)
			select {
			case <-started:
				stopShutdownWatchdog := armWebViewWatchdog(webView2CloseTimeout, exitStalledWebView)
				defer stopShutdownWatchdog()
				<-done
			case <-done:
			}
		case <-done:
		}
	}()

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	EnableProcessDPIAwareness()

	appID := "RTX5.Desktop.NativeClient"
	if kindStr := strings.TrimSpace(string(c.cfg.Kind)); kindStr != "" {
		appID = "RTX5.Desktop.NativeClient." + kindStr
	}
	SetProcessAppUserModelID(appID)

	baseProfileDir := strings.TrimSpace(os.Getenv("LOCALAPPDATA"))
	if baseProfileDir == "" {
		baseProfileDir = os.TempDir()
	}
	profileDir := filepath.Join(baseProfileDir, "RTX5-Native-WebView2", profileName)
	_ = os.MkdirAll(profileDir, 0700)

	// Ensure WebView2 never loads browser extensions or Edge UI features
	_ = os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
		"--disable-extensions --disable-component-extensions-with-background-pages --disable-default-apps --disable-sync --no-first-run --no-default-browser-check --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-ipc-flooding-protection --disable-features=Translate,msEdgeSidebarV2,CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,ExtensionsToolbarMenu")

	for {
		err := c.openWebView2(urlStr, profileDir, stopGUI, deadline, func() bool {
			if !completeStartup() {
				return false
			}
			close(started)
			return true
		})
		if err == nil {
			return true
		}
		// A profile can briefly remain locked while the previous browser
		// process exits. Retry initialization failures within the same deadline.
		if time.Until(deadline) < 250*time.Millisecond {
			if !completeStartup() {
				// The watchdog already owns the startup error dialog and exit.
				select {}
			}
			log.Printf("[webview2] Unable to open native profile: %v", err)
			return false
		}
		select {
		case <-stopGUI:
			return true
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func (c *DesktopClient) applyWin32WindowIconAndMaximize(hwnd uintptr) {
	user32 := syscall.NewLazyDLL("user32.dll")
	procShowWindow := user32.NewProc("ShowWindow")
	procCreateIconFromResourceEx := user32.NewProc("CreateIconFromResourceEx")
	procSendMessageW := user32.NewProc("SendMessageW")
	procSetClassLongPtrW := user32.NewProc("SetClassLongPtrW")
	procGetClassLongPtrW := user32.NewProc("GetClassLongPtrW")

	// Apply PE RT_GROUP_ICON ID 1 + rtx5.ico fallback + dark titlebar
	ApplyDarkTitlebarAndIcon(hwnd)
	installWin32DpiHandler(hwnd)

	// Maximize window (SW_MAXIMIZE = 3)
	_, _, _ = procShowWindow.Call(hwnd, 3)

	// If neither PE resource ID 1 nor rtx5.ico yielded a class icon, fallback to embedded PNG via CreateIconFromResourceEx
	gclpHIcon := ^uintptr(13)
	existingBig, _, _ := procGetClassLongPtrW.Call(hwnd, gclpHIcon)
	if existingBig != 0 {
		return
	}

	activeFS := c.getActiveDistFS()
	candidates := []string{
		"brand/rtx5-app-icon.png",
		"titlebar-icon.png",
		"rtx5-logo.png",
		"admin-symbol.png",
		"favicon.png",
	}
	for _, cand := range candidates {
		f, err := activeFS.Open(cand)
		if err != nil {
			continue
		}
		pngBytes, rerr := io.ReadAll(f)
		_ = f.Close()
		if rerr == nil && len(pngBytes) > 8 {
			const lrDefaultColor = 0x00000000
			const wmSetIcon = 0x0080
			const iconSmall = 0
			const iconBig = 1

			hIconBig, _, _ := procCreateIconFromResourceEx.Call(
				uintptr(unsafe.Pointer(&pngBytes[0])),
				uintptr(len(pngBytes)),
				1,
				0x00030000,
				64,
				64,
				lrDefaultColor,
			)
			hIconSmall, _, _ := procCreateIconFromResourceEx.Call(
				uintptr(unsafe.Pointer(&pngBytes[0])),
				uintptr(len(pngBytes)),
				1,
				0x00030000,
				32,
				32,
				lrDefaultColor,
			)
			gclpHIconSm := ^uintptr(33)
			if hIconBig != 0 {
				_, _, _ = procSendMessageW.Call(hwnd, wmSetIcon, iconBig, hIconBig)
				_, _, _ = procSetClassLongPtrW.Call(hwnd, gclpHIcon, hIconBig)
			}
			if hIconSmall != 0 {
				_, _, _ = procSendMessageW.Call(hwnd, wmSetIcon, iconSmall, hIconSmall)
				_, _, _ = procSetClassLongPtrW.Call(hwnd, gclpHIconSm, hIconSmall)
			}
			break
		}
	}
}
