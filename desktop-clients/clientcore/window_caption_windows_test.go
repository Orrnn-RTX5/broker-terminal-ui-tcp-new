//go:build windows

package clientcore

import (
	"runtime"
	"syscall"
	"testing"
	"unsafe"
)

func TestNativeWindowCaptionBinding(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	// A hidden native window exercises the real caption without starting a browser or a broker connection.
	const platformTitle = "RTX5 Terminal 64-Bit"
	class, _ := syscall.UTF16PtrFromString("STATIC")
	initialTitle, _ := syscall.UTF16PtrFromString(platformTitle)
	hwnd, _, err := user32DpiDLL.NewProc("CreateWindowExW").Call(
		0, uintptr(unsafe.Pointer(class)), uintptr(unsafe.Pointer(initialTitle)), 0,
		0, 0, 100, 100, 0, 0, 0, 0,
	)
	if hwnd == 0 {
		t.Fatalf("create hidden Win32 window: %v", err)
	}
	defer user32DpiDLL.NewProc("DestroyWindow").Call(hwnd)

	client := DesktopClient{
		cfg:            AppConfig{Kind: KindTerminal, WindowTitle: platformTitle, DefaultBrokerName: "Fixture-Packaged-Live"},
		activeBrokerID: "fixture-primary",
		targetTCPAddr:  "127.0.0.1:4443",
		cachedBrokers:  []DiscoveredBroker{{BrokerID: "fixture-second", BrokerName: "FIXTURE-SECOND"}},
	}
	var setTitle func(string) error
	if err := bindNativeWindowCaption(func(name string, callback any) error {
		if name != "rtx5SetDesktopTitle" {
			t.Fatalf("caption binding name = %q", name)
		}
		setTitle = callback.(func(string) error)
		return nil
	}, hwnd, client.nativeWindowCaption); err != nil {
		t.Fatal(err)
	}

	getWindowText := user32DpiDLL.NewProc("GetWindowTextW")
	assertCaption := func(phase, want string) {
		t.Helper()
		var buffer [128]uint16
		getWindowText.Call(hwnd, uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
		if got := syscall.UTF16ToString(buffer[:]); got != want {
			t.Errorf("%s caption = %q, want %q", phase, got, want)
		}
	}
	assertCaption("boot", platformTitle)
	for _, step := range []struct {
		phase string
		title string
		want  string
	}{
		{"sign-in", platformTitle, platformTitle},
		{"authenticated", platformTitle + " - Fixture Märkte", platformTitle + " - Fixture Märkte"},
		{"authenticated without a name", platformTitle + " - Broker", platformTitle + " - Broker"},
		{"qualified public name", platformTitle + " - Broker (UK)", platformTitle + " - Broker (UK)"},
		{"configured packaged alias", platformTitle + " - " + "Fixture-Packaged-Live", platformTitle + " - Broker"},
		{"discovered broker ID", platformTitle + " - fixture-second", platformTitle + " - Broker"},
		{"retained fallback alias", platformTitle + " - " + legacyDefaultBrokerName, platformTitle + " - Broker"},
		{"retained fallback ID", platformTitle + " - " + legacyDefaultBrokerID, platformTitle + " - Broker"},
		{"decorated active broker ID", platformTitle + " - FIXTURE-PRIMARY (Binary TCP)", platformTitle + " - Broker"},
		{"active TCP endpoint", platformTitle + " - 127.0.0.1:4443", platformTitle + " - Broker"},
		{"logout", platformTitle, platformTitle},
	} {
		if err := setTitle(step.title); err != nil {
			t.Fatalf("set %s caption: %v", step.phase, err)
		}
		assertCaption(step.phase, step.want)
	}
}
