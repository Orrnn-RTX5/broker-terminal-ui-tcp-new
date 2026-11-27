//go:build windows

package clientcore

import (
	"bytes"
	_ "embed"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

//go:embed fileicons/orrnn.ico
var rtx5OrrnnIconBytes []byte

//go:embed fileicons/rx5.ico
var rtx5Rx5IconBytes []byte

const (
	shcneAssocChanged = 0x08000000
	shcnfIDList       = 0x0000
)

var procSHChangeNotify = windows.NewLazySystemDLL("shell32.dll").NewProc("SHChangeNotify")

// setLocalOrrnnPathHidden marks a path FILE_ATTRIBUTE_HIDDEN (best effort).
func setLocalOrrnnPathHidden(path string) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return
	}
	attrs, err := windows.GetFileAttributes(p)
	if err != nil {
		return
	}
	if attrs&windows.FILE_ATTRIBUTE_HIDDEN != 0 {
		return
	}
	_ = windows.SetFileAttributes(p, attrs|windows.FILE_ATTRIBUTE_HIDDEN)
}

// registerRTX5FileTypes writes embedded shield icons (orrnn-v2.ico / rx5-v2.ico) to
// %APPDATA%\RTX5-Terminal\icons and registers .orrnn/.rx5 per-user (HKCU, no admin).
// Never panics; logs failures.
func registerRTX5FileTypes() {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[filetypes] registration panic recovered: %v", r)
		}
	}()
	cfgDir, err := os.UserConfigDir()
	if err != nil || cfgDir == "" {
		log.Printf("[filetypes] resolve user config dir failed: %v", err)
		return
	}
	iconsDir := rtx5IconsDir(cfgDir)
	iconsChanged, err := writeRTX5FileIcons(iconsDir)
	if err != nil {
		log.Printf("[filetypes] write icons failed: %v", err)
		return
	}
	regChanged, err := applyFileTypeRegistrationPlan(buildFileTypeRegistrationPlan(iconsDir))
	if err != nil {
		log.Printf("[filetypes] registry update failed: %v", err)
	}
	if iconsChanged || regChanged {
		procSHChangeNotify.Call(uintptr(shcneAssocChanged), uintptr(shcnfIDList), 0, 0)
		log.Printf("[filetypes] .orrnn/.rx5 associations refreshed (icons=%v registry=%v)", iconsChanged, regChanged)
	}
}

func writeRTX5FileIcons(iconsDir string) (bool, error) {
	if err := os.MkdirAll(iconsDir, 0o755); err != nil {
		return false, err
	}
	changed := false
	for name, data := range map[string][]byte{
		rtx5OrrnnIconFile: rtx5OrrnnIconBytes,
		rtx5Rx5IconFile:   rtx5Rx5IconBytes,
	} {
		if len(data) == 0 {
			return changed, fmt.Errorf("embedded icon %s is empty", name)
		}
		target := filepath.Join(iconsDir, name)
		if existing, err := os.ReadFile(target); err == nil && bytes.Equal(existing, data) {
			continue
		}
		if err := writeLocalOrrnnFileAtomic(iconsDir, target, data, 0o644); err != nil {
			return changed, fmt.Errorf("write %s: %w", name, err)
		}
		changed = true
	}
	// Best-effort cleanup of legacy v1 icon filenames so iconsDir stays tidy.
	for _, legacy := range []string{"orrnn.ico", "rx5.ico"} {
		_ = os.Remove(filepath.Join(iconsDir, legacy))
	}
	return changed, nil
}

func applyFileTypeRegistrationPlan(plan []fileTypeRegValue) (bool, error) {
	changed := false
	var errs []error
	for _, v := range plan {
		k, _, err := registry.CreateKey(registry.CURRENT_USER, v.Key, registry.QUERY_VALUE|registry.SET_VALUE)
		if err != nil {
			errs = append(errs, fmt.Errorf("create %s: %w", v.Key, err))
			continue
		}
		cur, _, gerr := k.GetStringValue(v.Name)
		if gerr != nil || cur != v.Value {
			if serr := k.SetStringValue(v.Name, v.Value); serr != nil {
				errs = append(errs, fmt.Errorf("set %s\\%s: %w", v.Key, v.Name, serr))
			} else {
				changed = true
			}
		}
		_ = k.Close()
	}
	return changed, errors.Join(errs...)
}
