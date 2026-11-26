package clientcore

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalOrrnnStore_LegacyMetaMigratesToHiddenDir(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)
	expDir := filepath.Join(baseDir, "Experts")
	if err := os.MkdirAll(expDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(expDir, "trading bot.orrnn"), []byte("//@version=1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	legacy, _ := json.Marshal(localOrrnnMeta{ScriptID: "scr-legacy-1", Mode: "algo", Title: "trading bot"})
	legacyPath := filepath.Join(expDir, "trading bot.meta.json")
	if err := os.WriteFile(legacyPath, legacy, 0o644); err != nil {
		t.Fatal(err)
	}

	listRec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/list", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /list status = %d, body = %s", listRec.Code, listRec.Body.String())
	}
	var payload struct {
		Scripts []localOrrnnScriptItem `json:"scripts"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Scripts) != 1 || payload.Scripts[0].ScriptID != "scr-legacy-1" || payload.Scripts[0].Name != "trading bot" {
		t.Fatalf("unexpected /list after legacy migration: %+v", payload.Scripts)
	}
	if _, err := os.Stat(legacyPath); !os.IsNotExist(err) {
		t.Fatalf("legacy sidecar should be moved away, stat err = %v", err)
	}
	newPath := filepath.Join(expDir, ".meta", "trading bot.json")
	meta, ok := readLocalOrrnnMeta(newPath)
	if !ok || meta.ScriptID != "scr-legacy-1" || meta.Mode != "algo" {
		t.Fatalf("migrated meta mismatch: ok=%v meta=%+v", ok, meta)
	}

	// Save with a fresh legacy sidecar present: new location wins, legacy removed.
	if err := os.WriteFile(legacyPath, legacy, 0o644); err != nil {
		t.Fatal(err)
	}
	saveBody, _ := json.Marshal(map[string]any{
		"name": "trading bot", "folder": "Experts", "sourceOrrnn": "//@version=1\n// v2\n", "scriptId": "scr-new-2",
	})
	saveRec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", saveBody)
	if saveRec.Code != http.StatusOK {
		t.Fatalf("POST /save status = %d, body = %s", saveRec.Code, saveRec.Body.String())
	}
	if _, err := os.Stat(legacyPath); !os.IsNotExist(err) {
		t.Fatalf("legacy sidecar should be removed on save, stat err = %v", err)
	}
	if meta, ok := readLocalOrrnnMeta(newPath); !ok || meta.ScriptID != "scr-new-2" {
		t.Fatalf("saved meta mismatch: ok=%v meta=%+v", ok, meta)
	}

	// Explorer-visible entries are only .orrnn/.rx5 plus the hidden .meta dir.
	entries, _ := os.ReadDir(expDir)
	for _, e := range entries {
		if e.IsDir() {
			if e.Name() != ".meta" {
				t.Fatalf("unexpected dir %q", e.Name())
			}
			continue
		}
		if strings.HasSuffix(e.Name(), ".json") {
			t.Fatalf("visible json sidecar left behind: %q", e.Name())
		}
	}

	// Delete removes the new location.
	delRec := doLocalOrrnnReq(t, dc, http.MethodDelete, "/__rtx5_local_orrnn/delete?folder=Experts&name=trading%20bot", nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE status = %d, body = %s", delRec.Code, delRec.Body.String())
	}
	if _, err := os.Stat(newPath); !os.IsNotExist(err) {
		t.Fatalf("expected .meta/trading bot.json deleted, stat err = %v", err)
	}
}

func TestFileTypeRegistrationPlan(t *testing.T) {
	iconsDir := filepath.Join("C:", "Users", "x", "AppData", "Roaming", "RTX5-Terminal", "icons")
	plan := buildFileTypeRegistrationPlan(iconsDir)
	got := map[string]string{}
	for _, v := range plan {
		if !strings.HasPrefix(v.Key, `Software\Classes\`) {
			t.Fatalf("key %q must live under HKCU Software\\Classes", v.Key)
		}
		got[v.Key+"|"+v.Name] = v.Value
	}
	want := map[string]string{
		`Software\Classes\.orrnn|`:                           "RTX5.OrrnnSource",
		`Software\Classes\.orrnn|PerceivedType`:              "text",
		`Software\Classes\.orrnn|Content Type`:               "text/plain",
		`Software\Classes\RTX5.OrrnnSource|`:                 "RTX5 Orrnn Source",
		`Software\Classes\RTX5.OrrnnSource|FriendlyTypeName`: "RTX5 Orrnn Source",
		`Software\Classes\RTX5.OrrnnSource\DefaultIcon|`:     filepath.Join(iconsDir, "orrnn.ico") + ",0",
		`Software\Classes\.rx5|`:                             "RTX5.Rx5Program",
		`Software\Classes\RTX5.Rx5Program|`:                  "RTX5 Compiled Program (.rx5)",
		`Software\Classes\RTX5.Rx5Program|FriendlyTypeName`:  "RTX5 Compiled Program (.rx5)",
		`Software\Classes\RTX5.Rx5Program\DefaultIcon|`:      filepath.Join(iconsDir, "rx5.ico") + ",0",
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("plan[%s] = %q, want %q", k, got[k], v)
		}
	}
	if d := rtx5IconsDir("CFG"); d != filepath.Join("CFG", "RTX5-Terminal", "icons") {
		t.Fatalf("rtx5IconsDir = %q", d)
	}
}
