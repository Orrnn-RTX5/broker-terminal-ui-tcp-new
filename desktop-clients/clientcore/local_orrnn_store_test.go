package clientcore

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newTestLocalOrrnnClient(t *testing.T) (*DesktopClient, string) {
	t.Helper()
	baseDir := t.TempDir()
	dc := &DesktopClient{
		localOrrnnDirOverride:    baseDir,
		localOrrnnSkipOpenFolder: true,
	}
	return dc, baseDir
}

func doLocalOrrnnReq(t *testing.T, dc *DesktopClient, method, path string, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	var req *http.Request
	if body != nil {
		req = httptest.NewRequest(method, path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	} else {
		req = httptest.NewRequest(method, path, nil)
	}
	rec := httptest.NewRecorder()
	dc.serveHTTP(rec, req)
	return rec
}

func TestLocalOrrnnStore_ResolveBaseDirDefault(t *testing.T) {
	dc := &DesktopClient{}
	got, err := dc.resolveLocalOrrnnBaseDir()
	if err != nil {
		t.Fatalf("resolveLocalOrrnnBaseDir() error = %v", err)
	}
	cfgDir, err := os.UserConfigDir()
	if err != nil {
		t.Fatalf("os.UserConfigDir() error = %v", err)
	}
	want := filepath.Join(cfgDir, "RTX5-Terminal", "Orrnn")
	if got != want {
		t.Fatalf("resolveLocalOrrnnBaseDir() = %q, want %q", got, want)
	}
}

func TestLocalOrrnnStore_InfoCreatesSubdirsAndOptions(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)

	optRec := doLocalOrrnnReq(t, dc, http.MethodOptions, "/__rtx5_local_orrnn/info", nil)
	if optRec.Code != http.StatusNoContent {
		t.Fatalf("OPTIONS /info status = %d, want 204", optRec.Code)
	}
	if cc := optRec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}

	rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/info", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /info status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("GET /info Cache-Control = %q, want no-store", cc)
	}

	var payload struct {
		Desktop       bool   `json:"desktop"`
		DataDir       string `json:"dataDir"`
		IndicatorsDir string `json:"indicatorsDir"`
		AlgosDir      string `json:"algosDir"`
		LegacyBotDir  string `json:"expertsDir"`
		StrategiesDir string `json:"strategiesDir"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("unmarshal /info: %v", err)
	}
	if !payload.Desktop {
		t.Fatalf("desktop = false, want true")
	}
	if payload.DataDir != baseDir {
		t.Fatalf("dataDir = %q, want %q", payload.DataDir, baseDir)
	}
	if want := filepath.Join(baseDir, "Algos"); payload.LegacyBotDir != want {
		t.Fatalf("legacy expertsDir key = %q, want Algos path %q", payload.LegacyBotDir, want)
	}
	if _, err := os.Stat(filepath.Join(baseDir, localOrrnnLegacyAlgosFolder)); !os.IsNotExist(err) {
		t.Fatalf("legacy bot folder must not be created on fresh install, stat err = %v", err)
	}

	for _, pair := range []struct {
		name string
		dir  string
	}{
		{"Indicators", payload.IndicatorsDir},
		{"Algos", payload.AlgosDir},
		{"Strategies", payload.StrategiesDir},
	} {
		wantDir := filepath.Join(baseDir, pair.name)
		if pair.dir != wantDir {
			t.Fatalf("%s dir = %q, want %q", pair.name, pair.dir, wantDir)
		}
		st, err := os.Stat(wantDir)
		if err != nil || !st.IsDir() {
			t.Fatalf("expected directory %q to exist (err=%v)", wantDir, err)
		}
	}
}

func TestLocalOrrnnStore_SaveListRx5AndDelete(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)

	// Initial list is empty array, never null.
	emptyRec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/list", nil)
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("GET /list status = %d, body = %s", emptyRec.Code, emptyRec.Body.String())
	}
	if !strings.Contains(emptyRec.Body.String(), `"scripts":[]`) {
		t.Fatalf("expected empty scripts array, got %s", emptyRec.Body.String())
	}

	sourceText := "//@version=5\nindicator(\"TrendEMA\", overlay=true)\nplot(ema(close, 21))\n"
	rx5Bytes := []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0xDE, 0xAD, 0xBE, 0xEF}
	rx5Sum := sha256.Sum256(rx5Bytes)
	wantSha := hex.EncodeToString(rx5Sum[:])

	saveBody, err := json.Marshal(map[string]any{
		"scriptId":    "scr-trend-ema-1",
		"name":        "TrendEMA.orrnn",
		"folder":      "Indicators",
		"mode":        "indicator",
		"sourceOrrnn": sourceText,
		"rx5Base64":   base64.StdEncoding.EncodeToString(rx5Bytes),
	})
	if err != nil {
		t.Fatalf("marshal save request: %v", err)
	}

	saveRec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", saveBody)
	if saveRec.Code != http.StatusOK {
		t.Fatalf("POST /save status = %d, body = %s", saveRec.Code, saveRec.Body.String())
	}

	var saved localOrrnnScriptItem
	if err := json.Unmarshal(saveRec.Body.Bytes(), &saved); err != nil {
		t.Fatalf("unmarshal /save response: %v", err)
	}
	if saved.ID != "local:Indicators/TrendEMA" {
		t.Fatalf("saved.ID = %q, want %q", saved.ID, "local:Indicators/TrendEMA")
	}
	if saved.ScriptID != "scr-trend-ema-1" || saved.Name != "TrendEMA" || saved.Folder != "Indicators" || saved.Mode != "indicator" {
		t.Fatalf("unexpected saved metadata: %+v", saved)
	}
	if !saved.HasSource || !saved.HasRx5 {
		t.Fatalf("expected HasSource=true and HasRx5=true, got %+v", saved)
	}
	if saved.SourceOrrnn != sourceText {
		t.Fatalf("saved.SourceOrrnn = %q, want %q", saved.SourceOrrnn, sourceText)
	}
	if saved.Rx5Sha256 != wantSha {
		t.Fatalf("saved.Rx5Sha256 = %q, want %q", saved.Rx5Sha256, wantSha)
	}
	if saved.Rx5Size != int64(len(rx5Bytes)) {
		t.Fatalf("saved.Rx5Size = %d, want %d", saved.Rx5Size, len(rx5Bytes))
	}
	if _, err := time.Parse(time.RFC3339, saved.UpdatedAt); err != nil {
		t.Fatalf("saved.UpdatedAt = %q not valid RFC3339: %v", saved.UpdatedAt, err)
	}

	// Verify .orrnn, .rx5 files on disk and metadata in hidden .meta/<Name>.json.
	indDir := filepath.Join(baseDir, "Indicators")
	if gotOrrnn, err := os.ReadFile(filepath.Join(indDir, "TrendEMA.orrnn")); err != nil || string(gotOrrnn) != sourceText {
		t.Fatalf("disk .orrnn mismatch: err=%v got=%q", err, string(gotOrrnn))
	}
	if gotRx5, err := os.ReadFile(filepath.Join(indDir, "TrendEMA.rx5")); err != nil || !bytes.Equal(gotRx5, rx5Bytes) {
		t.Fatalf("disk .rx5 mismatch: err=%v got=%x", err, gotRx5)
	}
	meta, ok := readLocalOrrnnMeta(filepath.Join(indDir, ".meta", "TrendEMA.json"))
	if !ok || meta.ScriptID != "scr-trend-ema-1" || meta.Mode != "indicator" || meta.Rx5Sha256 != wantSha {
		t.Fatalf("disk .meta/TrendEMA.json mismatch: ok=%v meta=%+v", ok, meta)
	}
	if _, err := os.Stat(filepath.Join(indDir, "TrendEMA.meta.json")); !os.IsNotExist(err) {
		t.Fatalf("legacy visible sidecar TrendEMA.meta.json must not be created, stat err = %v", err)
	}

	// Partial source update preserves existing .rx5 and scriptId.
	updatedSource := sourceText + "// updated\n"
	updBody, _ := json.Marshal(map[string]any{
		"name":        "TrendEMA",
		"folder":      "Indicators",
		"sourceOrrnn": updatedSource,
	})
	updRec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", updBody)
	if updRec.Code != http.StatusOK {
		t.Fatalf("partial POST /save status = %d, body = %s", updRec.Code, updRec.Body.String())
	}

	// /list returns exact updated sourceOrrnn and preserved rx5Sha256.
	listRec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/list", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /list status = %d, body = %s", listRec.Code, listRec.Body.String())
	}
	var listPayload struct {
		DataDir string                 `json:"dataDir"`
		Scripts []localOrrnnScriptItem `json:"scripts"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listPayload); err != nil {
		t.Fatalf("unmarshal /list: %v", err)
	}
	if listPayload.DataDir != baseDir || len(listPayload.Scripts) != 1 {
		t.Fatalf("unexpected /list payload: %+v", listPayload)
	}
	listed := listPayload.Scripts[0]
	if listed.SourceOrrnn != updatedSource || listed.Rx5Sha256 != wantSha || listed.ScriptID != "scr-trend-ema-1" {
		t.Fatalf("listed script mismatch: %+v", listed)
	}

	// /rx5 streams exact binary bytes.
	rx5Rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/rx5?folder=Indicators&name=TrendEMA", nil)
	if rx5Rec.Code != http.StatusOK {
		t.Fatalf("GET /rx5 status = %d, body = %s", rx5Rec.Code, rx5Rec.Body.String())
	}
	if ct := rx5Rec.Header().Get("Content-Type"); ct != "application/octet-stream" {
		t.Fatalf("GET /rx5 Content-Type = %q, want application/octet-stream", ct)
	}
	if !bytes.Equal(rx5Rec.Body.Bytes(), rx5Bytes) {
		t.Fatalf("GET /rx5 bytes = %x, want %x", rx5Rec.Body.Bytes(), rx5Bytes)
	}

	// /delete cleans up .orrnn, .rx5, and .meta/<Name>.json.
	delRec := doLocalOrrnnReq(t, dc, http.MethodDelete, "/__rtx5_local_orrnn/delete?folder=Indicators&name=TrendEMA", nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE /delete status = %d, body = %s", delRec.Code, delRec.Body.String())
	}
	if !strings.Contains(delRec.Body.String(), `"deleted":true`) {
		t.Fatalf("expected deleted:true, got %s", delRec.Body.String())
	}
	for _, rel := range []string{"TrendEMA.orrnn", "TrendEMA.rx5", "TrendEMA.meta.json", filepath.Join(".meta", "TrendEMA.json")} {
		if _, err := os.Stat(filepath.Join(indDir, rel)); !os.IsNotExist(err) {
			t.Fatalf("expected %s to be deleted, stat err = %v", rel, err)
		}
	}

	// /rx5 after delete returns 404.
	rx5Missing := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/rx5?folder=Indicators&name=TrendEMA", nil)
	if rx5Missing.Code != http.StatusNotFound {
		t.Fatalf("GET /rx5 after delete status = %d, want 404", rx5Missing.Code)
	}
}

func TestLocalOrrnnStore_ManualDropInfersModeAndSha256AndSortOrder(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)

	expertsDir := filepath.Join(baseDir, "Algos")
	strategiesDir := filepath.Join(baseDir, "Strategies")
	if err := os.MkdirAll(expertsDir, 0o755); err != nil {
		t.Fatalf("mkdir Algos: %v", err)
	}
	if err := os.MkdirAll(strategiesDir, 0o755); err != nil {
		t.Fatalf("mkdir Strategies: %v", err)
	}

	manualRx5 := []byte("RX5-BINARY-EXPERT-V1")
	manualSum := sha256.Sum256(manualRx5)
	wantManualSha := hex.EncodeToString(manualSum[:])
	expertFile := filepath.Join(expertsDir, "AlphaGridBot.rx5")
	if err := os.WriteFile(expertFile, manualRx5, 0o644); err != nil {
		t.Fatalf("write manual .rx5: %v", err)
	}
	older := time.Now().UTC().Add(-2 * time.Hour)
	_ = os.Chtimes(expertFile, older, older)

	stratFile := filepath.Join(strategiesDir, "BreakoutStrat.orrnn")
	if err := os.WriteFile(stratFile, []byte("strategy(\"Breakout\")\n"), 0o644); err != nil {
		t.Fatalf("write manual .orrnn: %v", err)
	}
	newer := time.Now().UTC().Add(-5 * time.Minute)
	_ = os.Chtimes(stratFile, newer, newer)

	rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/list", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /list status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var payload struct {
		Scripts []localOrrnnScriptItem `json:"scripts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("unmarshal /list: %v", err)
	}
	if len(payload.Scripts) != 2 {
		t.Fatalf("len(scripts) = %d, want 2", len(payload.Scripts))
	}

	// Newest updatedAt first.
	if payload.Scripts[0].Name != "BreakoutStrat" || payload.Scripts[0].Mode != "strategy" {
		t.Fatalf("first script = %+v, want BreakoutStrat with mode=strategy", payload.Scripts[0])
	}
	expertItem := payload.Scripts[1]
	if expertItem.Name != "AlphaGridBot" || expertItem.Folder != "Algos" {
		t.Fatalf("second script = %+v, want AlphaGridBot in Algos", expertItem)
	}
	if expertItem.Mode != "algo" {
		t.Fatalf("inferred mode = %q, want %q", expertItem.Mode, "algo")
	}
	if expertItem.ScriptID != "local:Algos/AlphaGridBot" {
		t.Fatalf("inferred scriptId = %q, want %q", expertItem.ScriptID, "local:Algos/AlphaGridBot")
	}
	if expertItem.Rx5Sha256 != wantManualSha {
		t.Fatalf("computed rx5Sha256 = %q, want %q", expertItem.Rx5Sha256, wantManualSha)
	}
	if expertItem.HasSource || !expertItem.HasRx5 {
		t.Fatalf("expected HasSource=false and HasRx5=true, got %+v", expertItem)
	}
}

func TestLocalOrrnnStore_PathSafetyAndValidation(t *testing.T) {
	dc, _ := newTestLocalOrrnnClient(t)

	badNames := []string{
		"",
		"   ",
		".",
		"..",
		".orrnn",
		"..orrnn",
		"../evil",
		`..\evil`,
		"a/b",
		`a\b`,
		"bad..name",
		"bad\x00name",
		"bad<name",
		"bad>name",
		"bad:name",
		`bad"name`,
		"bad|name",
		"bad?name",
		"bad*name",
		"trailing.",
	}

	for _, name := range badNames {
		if _, err := sanitizeLocalOrrnnBaseName(name); err == nil {
			t.Fatalf("sanitizeLocalOrrnnBaseName(%q) unexpectedly succeeded", name)
		}

		saveBody, _ := json.Marshal(map[string]any{
			"name":        name,
			"folder":      "Indicators",
			"sourceOrrnn": "plot(close)",
		})
		if rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", saveBody); rec.Code != http.StatusBadRequest {
			t.Fatalf("POST /save name=%q status = %d, want 400 (body=%s)", name, rec.Code, rec.Body.String())
		}

		q := "folder=Indicators&name=" + url.QueryEscape(name)
		if rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/rx5?"+q, nil); rec.Code != http.StatusBadRequest {
			t.Fatalf("GET /rx5 name=%q status = %d, want 400", name, rec.Code)
		}
		if rec := doLocalOrrnnReq(t, dc, http.MethodDelete, "/__rtx5_local_orrnn/delete?"+q, nil); rec.Code != http.StatusBadRequest {
			t.Fatalf("DELETE /delete name=%q status = %d, want 400", name, rec.Code)
		}
	}

	badFolders := []string{"", "indicators", "Scripts", "../Experts", "Experts/Sub", `Indicators\Sub`}
	for _, folder := range badFolders {
		saveBody, _ := json.Marshal(map[string]any{
			"name":        "SafeName",
			"folder":      folder,
			"sourceOrrnn": "plot(close)",
		})
		if rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", saveBody); rec.Code != http.StatusBadRequest {
			t.Fatalf("POST /save folder=%q status = %d, want 400", folder, rec.Code)
		}
		q := "folder=" + url.QueryEscape(folder) + "&name=SafeName"
		if rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/rx5?"+q, nil); rec.Code != http.StatusBadRequest {
			t.Fatalf("GET /rx5 folder=%q status = %d, want 400", folder, rec.Code)
		}
		if rec := doLocalOrrnnReq(t, dc, http.MethodDelete, "/__rtx5_local_orrnn/delete?"+q, nil); rec.Code != http.StatusBadRequest {
			t.Fatalf("DELETE /delete folder=%q status = %d, want 400", folder, rec.Code)
		}
	}
}

func TestLocalOrrnnStore_OpenFolder(t *testing.T) {
	baseDir := t.TempDir()
	t.Setenv("RTX5_SKIP_OPEN_FOLDER", "1")
	dc := &DesktopClient{
		localOrrnnDirOverride: baseDir,
	}

	// Optional empty body opens root baseDir.
	recRoot := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/open-folder", nil)
	if recRoot.Code != http.StatusOK {
		t.Fatalf("POST /open-folder empty body status = %d, body = %s", recRoot.Code, recRoot.Body.String())
	}
	var rootResp struct {
		Opened bool   `json:"opened"`
		Path   string `json:"path"`
	}
	if err := json.Unmarshal(recRoot.Body.Bytes(), &rootResp); err != nil {
		t.Fatalf("unmarshal /open-folder: %v", err)
	}
	if !rootResp.Opened || rootResp.Path != baseDir {
		t.Fatalf("unexpected root open-folder resp: %+v", rootResp)
	}

	// Specific folder opens subfolder.
	subBody, _ := json.Marshal(map[string]string{"folder": "Strategies"})
	recSub := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/open-folder", subBody)
	if recSub.Code != http.StatusOK {
		t.Fatalf("POST /open-folder Strategies status = %d, body = %s", recSub.Code, recSub.Body.String())
	}
	var subResp struct {
		Opened bool   `json:"opened"`
		Path   string `json:"path"`
	}
	if err := json.Unmarshal(recSub.Body.Bytes(), &subResp); err != nil {
		t.Fatalf("unmarshal /open-folder sub: %v", err)
	}
	wantSub := filepath.Join(baseDir, "Strategies")
	if !subResp.Opened || subResp.Path != wantSub {
		t.Fatalf("unexpected sub open-folder resp: %+v (want %q)", subResp, wantSub)
	}

	// Invalid folder returns 400.
	badBody, _ := json.Marshal(map[string]string{"folder": "../Secrets"})
	recBad := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/open-folder", badBody)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("POST /open-folder invalid folder status = %d, want 400", recBad.Code)
	}
}

func TestLocalOrrnnStore_EdgeCases(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)

	// Case-insensitive suffix stripping and binary-only save.
	rx5 := []byte{1, 2, 3, 4}
	binBody, _ := json.Marshal(map[string]any{
		"name":      "CaseBot.RX5",
		"folder":    "Algos",
		"rx5Base64": base64.StdEncoding.EncodeToString(rx5),
	})
	recBin := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", binBody)
	if recBin.Code != http.StatusOK {
		t.Fatalf("binary-only save status = %d, body = %s", recBin.Code, recBin.Body.String())
	}
	var binItem localOrrnnScriptItem
	if err := json.Unmarshal(recBin.Body.Bytes(), &binItem); err != nil {
		t.Fatalf("unmarshal binary-only save: %v", err)
	}
	if binItem.Name != "CaseBot" || binItem.Mode != "algo" || binItem.HasSource || !binItem.HasRx5 || binItem.OrrnnPath != "" {
		t.Fatalf("unexpected binary-only item: %+v", binItem)
	}

	if got, err := sanitizeLocalOrrnnBaseName("MyInd.OrRnN"); err != nil || got != "MyInd" {
		t.Fatalf("sanitizeLocalOrrnnBaseName(MyInd.OrRnN) = (%q, %v), want (%q, nil)", got, err, "MyInd")
	}

	// Direct target path containment check.
	if _, err := resolveLocalOrrnnTargetPath(filepath.Join(baseDir, "Algos"), "../escape.rx5"); err == nil {
		t.Fatalf("expected resolveLocalOrrnnTargetPath to reject traversal")
	}

	// Invalid base64 -> 400.
	badB64, _ := json.Marshal(map[string]any{
		"name":      "BadB64",
		"folder":    "Indicators",
		"rx5Base64": "%%%not-base64%%%",
	})
	if rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", badB64); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid base64 status = %d, want 400", rec.Code)
	}

	// Empty payload (neither sourceOrrnn nor rx5Base64) for non-existent script -> 400.
	emptySave, _ := json.Marshal(map[string]any{
		"name":   "Nothing",
		"folder": "Indicators",
	})
	if rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", emptySave); rec.Code != http.StatusBadRequest {
		t.Fatalf("empty save status = %d, want 400", rec.Code)
	}

	// Unknown endpoint -> 404; wrong HTTP methods -> 405.
	if rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/unknown", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown endpoint status = %d, want 404", rec.Code)
	}
	if rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/info", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /info status = %d, want 405", rec.Code)
	}
	if rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/save", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET /save status = %d, want 405", rec.Code)
	}
	if rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/delete?folder=Indicators&name=X", nil); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /delete status = %d, want 405", rec.Code)
	}

	// Oversized body (> 16 MiB) -> 413.
	oversize := make([]byte, localOrrnnMaxSaveBytes+128)
	for i := range oversize {
		oversize[i] = 'a'
	}
	bigPayload := append([]byte(`{"name":"Big","folder":"Indicators","sourceOrrnn":"`), oversize...)
	bigPayload = append(bigPayload, []byte(`"}`)...)
	if rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", bigPayload); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized save status = %d, want 413", rec.Code)
	}
}
