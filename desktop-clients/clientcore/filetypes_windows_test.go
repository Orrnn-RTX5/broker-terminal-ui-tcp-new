//go:build windows

package clientcore

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestLocalOrrnnStore_MetaDirHiddenOnWindows(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)
	body, _ := json.Marshal(map[string]any{"name": "HideMe", "folder": "Indicators", "sourceOrrnn": "//x\n"})
	rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("save status = %d body = %s", rec.Code, rec.Body.String())
	}
	p, _ := windows.UTF16PtrFromString(filepath.Join(baseDir, "Indicators", ".meta"))
	attrs, err := windows.GetFileAttributes(p)
	if err != nil {
		t.Fatalf("GetFileAttributes: %v", err)
	}
	if attrs&windows.FILE_ATTRIBUTE_HIDDEN == 0 {
		t.Fatalf(".meta dir not hidden: attrs=0x%x", attrs)
	}
}
