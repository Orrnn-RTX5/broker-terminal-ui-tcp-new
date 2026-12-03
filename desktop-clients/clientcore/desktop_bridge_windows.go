//go:build windows

package clientcore

import (
	"errors"
	"fmt"
	"syscall"
	"unsafe"
)

var (
	bridgeUser32          = syscall.NewLazyDLL("user32.dll")
	procShowWindowAsync   = bridgeUser32.NewProc("ShowWindowAsync")
	procIsZoomed          = bridgeUser32.NewProc("IsZoomed")
	procBridgePostMessage = bridgeUser32.NewProc("PostMessageW")

	bridgeShell32     = syscall.NewLazyDLL("shell32.dll")
	procShellExecuteW = bridgeShell32.NewProc("ShellExecuteW")
)

func nativeWindowControl(action string, arg string) (bool, error) {
	hwnd := activeWindowHWND.Load()
	if hwnd == 0 {
		return windowMaximized.Load(), nil
	}

	const (
		swMinimize = 6
		swRestore  = 9
		swMaximize = 3
	)

	switch action {
	case "minimize":
		_, _, _ = procShowWindowAsync.Call(hwnd, swMinimize)
		return false, nil
	case "maximize":
		zoomed, _, _ := procIsZoomed.Call(hwnd)
		if zoomed != 0 {
			_, _, _ = procShowWindowAsync.Call(hwnd, swRestore)
			windowMaximized.Store(false)
			return false, nil
		}
		_, _, _ = procShowWindowAsync.Call(hwnd, swMaximize)
		windowMaximized.Store(true)
		return true, nil
	case "state":
		zoomed, _, _ := procIsZoomed.Call(hwnd)
		maximized := zoomed != 0
		windowMaximized.Store(maximized)
		return maximized, nil
	case "close":
		_, _, _ = procBridgePostMessage.Call(hwnd, wmClose, 0, 0)
		return false, nil
	case "set_title":
		pendingWindowTitleMu.Lock()
		pendingWindowTitle = sanitizeWindowTitle(arg)
		pendingWindowTitleMu.Unlock()
		_, _, _ = procBridgePostMessage.Call(hwnd, wmAppSetTitle, 0, 0)
		return windowMaximized.Load(), nil
	default:
		return windowMaximized.Load(), fmt.Errorf("unsupported window action: %s", action)
	}
}

func shellExecuteOpen(target string) error {
	verbPtr, err := syscall.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	targetPtr, err := syscall.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	const swShowNormal = 1
	ret, _, callErr := procShellExecuteW.Call(
		0,
		uintptr(unsafe.Pointer(verbPtr)),
		uintptr(unsafe.Pointer(targetPtr)),
		0,
		0,
		swShowNormal,
	)
	if ret <= 32 {
		if callErr != nil && !errors.Is(callErr, syscall.Errno(0)) {
			return fmt.Errorf("ShellExecuteW failed (code %d): %w", ret, callErr)
		}
		return fmt.Errorf("ShellExecuteW failed (code %d)", ret)
	}
	return nil
}

func nativeOpenPath(targetPath string) error {
	return shellExecuteOpen(targetPath)
}

func nativeOpenExternalURL(rawURL string) error {
	return shellExecuteOpen(rawURL)
}
