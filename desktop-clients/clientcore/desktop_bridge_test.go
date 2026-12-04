package clientcore

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	rtx5tcp "rtx5-tcp-protocol"
)

func TestServeBrokerRuntimeConfigJS_FullElectronBridgeAndNoAngleBrackets(t *testing.T) {
	dc := &DesktopClient{
		cfg: AppConfig{
			Kind:     KindTerminal,
			PeerRole: rtx5tcp.RoleTraderTerminalClient,
		},
		localOrigin:      "http://127.0.0.1:18403",
		fastOrderOrigin:  "http://127.0.0.1:18413",
		activeBrokerID:   `hostile</script><script>alert(1)</script>`,
		activeBrokerName: `Broker <img src=x onerror=alert(1)>`,
		targetTCPAddr:    "127.0.0.1:4443",
		binHub:           newClientBinaryMarketHub(),
	}

	req := httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil)
	rec := httptest.NewRecorder()
	dc.serveHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/javascript") {
		t.Fatalf("Content-Type = %q, want application/javascript", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	if corp := rec.Header().Get("Cross-Origin-Resource-Policy"); corp != "same-origin" {
		t.Fatalf("Cross-Origin-Resource-Policy = %q, want same-origin", corp)
	}
	for _, scriptPath := range []string{"/tcp-security-drawer.js", "/rtx5-tcp-toolbar.js"} {
		sReq := httptest.NewRequest(http.MethodGet, scriptPath, nil)
		sRec := httptest.NewRecorder()
		dc.serveHTTP(sRec, sReq)
		if sRec.Code != http.StatusOK || sRec.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" {
			t.Fatalf("GET %s = (%d, CORP=%q), want (200, same-origin)", scriptPath, sRec.Code, sRec.Header().Get("Cross-Origin-Resource-Policy"))
		}
	}

	body := rec.Body.String()
	if strings.Contains(body, "<") {
		t.Fatalf("runtime-config.js contains raw '<': %s", body)
	}
	if !strings.Contains(body, `\u003c/script\u003e`) {
		t.Fatalf("expected HTML-escaped </script> in runtime-config.js")
	}

	requiredSnippets := []string{
		"window.electron",
		"appVersion:",
		"isPackaged:",
		"startupReady:",
		"window:{",
		"nativeFrame:true",
		"minimize:",
		"maximize:",
		"close:",
		"isMaximized:",
		"setTitle:",
		"onMaximizeChange:",
		"shell:{",
		"openDataFolder:",
		"openPath:",
		"openExternal:",
		"ipcRenderer:{",
		"send:",
		"on:",
		"removeListener:",
		"updater:{",
		"isSupported:",
		"onStatus:",
		"checkForUpdates:",
		"downloadNow:",
		"installNow:",
		"up_to_date===false",
		"Your application is up to date",
		"X-RTX5-Bridge-Token",
		"'Content-Type':'application/json'",
		"body:'{}'",
	}
	for _, needle := range requiredSnippets {
		if !strings.Contains(body, needle) {
			t.Errorf("runtime-config.js missing window.electron bridge key %q", needle)
		}
	}

	tok := dc.ensureBridgeCSRFToken()
	if len(tok) != 64 {
		t.Fatalf("bridge CSRF token length = %d, want 64 hex chars", len(tok))
	}
	if !strings.Contains(body, `tok="`+tok+`"`) {
		t.Fatalf("runtime-config.js missing closure-local tok assignment")
	}
	if strings.Contains(body, "window.bridgeToken") || strings.Contains(body, `"bridgeToken"`) || strings.Contains(body, "RUNTIME_CONFIG.tok") {
		t.Fatalf("runtime-config.js unexpectedly exposes bridge token on window")
	}
}

func newAuthorizedBridgeReq(dc *DesktopClient, method, target string, body []byte) *http.Request {
	fullURL := "http://127.0.0.1:18403" + target
	if dc.localOrigin != "" {
		fullURL = dc.localOrigin + target
	}
	var req *http.Request
	if body != nil {
		req = httptest.NewRequest(method, fullURL, bytes.NewReader(body))
	} else {
		req = httptest.NewRequest(method, fullURL, nil)
	}
	req.Header.Set(bridgeCSRFHeader, dc.ensureBridgeCSRFToken())
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

func TestDesktopBridge_WindowAndStartupReadyEndpoints(t *testing.T) {
	var actions []string
	var lastTitleArg string
	maximized := false

	dc := &DesktopClient{
		cfg: AppConfig{
			Kind:        KindTerminal,
			WindowTitle: "RTX5 Terminal",
			PeerRole:    rtx5tcp.RoleTraderTerminalClient,
		},
		localHost:   "127.0.0.1",
		localPort:   18403,
		localOrigin: "http://127.0.0.1:18403",
		binHub:      newClientBinaryMarketHub(),
		windowControlFn: func(action string, arg string) (bool, error) {
			actions = append(actions, action)
			switch strings.ToLower(action) {
			case "maximize", "toggle_maximize", "togglemaximize":
				maximized = !maximized
			case "title", "set_title", "settitle":
				lastTitleArg = arg
			}
			return maximized, nil
		},
	}

	// 1. GET /api/tcp-client/window/minimize -> 405 Method Not Allowed
	{
		req := newAuthorizedBridgeReq(dc, http.MethodGet, "/api/tcp-client/window/minimize", nil)
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("GET /window/minimize status = %d, want 405", rec.Code)
		}
		if len(actions) != 0 {
			t.Fatalf("GET /window/minimize unexpectedly invoked windowControlFn: %v", actions)
		}
	}

	// 2. POST /api/tcp-client/window/minimize -> 200 OK
	{
		req := newAuthorizedBridgeReq(dc, http.MethodPost, "/api/tcp-client/window/minimize", []byte(`{}`))
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /window/minimize status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}
		var resp map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode minimize response: %v", err)
		}
		if ok, _ := resp["ok"].(bool); !ok {
			t.Fatalf("minimize ok = %v, want true (body=%s)", resp["ok"], rec.Body.String())
		}
		if len(actions) == 0 {
			t.Fatalf("expected windowControlFn call on minimize")
		}
	}

	// 3. POST /api/tcp-client/window/maximize toggles state
	for i, wantMax := range []bool{true, false} {
		req := newAuthorizedBridgeReq(dc, http.MethodPost, "/api/tcp-client/window/maximize", []byte(`{}`))
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("maximize[%d] status = %d, want 200", i, rec.Code)
		}
		var resp struct {
			OK        bool `json:"ok"`
			Maximized bool `json:"maximized"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode maximize[%d] response: %v", i, err)
		}
		if !resp.OK || resp.Maximized != wantMax {
			t.Fatalf("maximize[%d] = (ok=%v, maximized=%v), want (true, %v)", i, resp.OK, resp.Maximized, wantMax)
		}
	}

	// 4. GET /api/tcp-client/window/state before startup-ready
	{
		req := newAuthorizedBridgeReq(dc, http.MethodGet, "/api/tcp-client/window/state", nil)
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /window/state status = %d, want 200", rec.Code)
		}
		var state struct {
			OK           bool   `json:"ok"`
			Maximized    bool   `json:"maximized"`
			Title        string `json:"title"`
			StartupReady bool   `json:"startup_ready"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil {
			t.Fatalf("decode window/state: %v", err)
		}
		if !state.OK || state.Maximized || state.StartupReady {
			t.Fatalf("initial window/state = %+v, want ok=true maximized=false startup_ready=false", state)
		}
	}

	// 5. POST /api/tcp-client/window/title sanitizes control chars and caps length
	{
		rawTitle := "RTX5\x00\x07 \r\n\t" + strings.Repeat("X", 400)
		payload, _ := json.Marshal(map[string]string{"title": rawTitle})
		req := newAuthorizedBridgeReq(dc, http.MethodPost, "/api/tcp-client/window/title", payload)
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /window/title status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}

		stateReq := newAuthorizedBridgeReq(dc, http.MethodGet, "/api/tcp-client/window/state", nil)
		stateRec := httptest.NewRecorder()
		dc.serveHTTP(stateRec, stateReq)
		if stateRec.Code != http.StatusOK {
			t.Fatalf("GET /window/state after title status = %d, want 200", stateRec.Code)
		}
		var state struct {
			OK    bool   `json:"ok"`
			Title string `json:"title"`
		}
		if err := json.Unmarshal(stateRec.Body.Bytes(), &state); err != nil {
			t.Fatalf("decode window/state after title: %v", err)
		}
		if !state.OK || state.Title == "" {
			t.Fatalf("expected non-empty sanitized title, got %+v", state)
		}
		for _, r := range state.Title {
			if r < 0x20 || r == 0x7f {
				t.Fatalf("sanitized title contains control char %U: %q", r, state.Title)
			}
		}
		if len([]rune(state.Title)) > 256 {
			t.Fatalf("sanitized title rune length = %d, want <= 256", len([]rune(state.Title)))
		}
		if lastTitleArg != "" && lastTitleArg != state.Title {
			t.Fatalf("windowControlFn title arg = %q, want %q", lastTitleArg, state.Title)
		}
	}

	// 6. POST /api/tcp-client/startup-ready flips startup_ready to true
	{
		req := newAuthorizedBridgeReq(dc, http.MethodPost, "/api/tcp-client/startup-ready", []byte(`{}`))
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /startup-ready status = %d, want 200", rec.Code)
		}

		stateReq := newAuthorizedBridgeReq(dc, http.MethodGet, "/api/tcp-client/window/state", nil)
		stateRec := httptest.NewRecorder()
		dc.serveHTTP(stateRec, stateReq)
		var state struct {
			OK           bool `json:"ok"`
			StartupReady bool `json:"startup_ready"`
		}
		if err := json.Unmarshal(stateRec.Body.Bytes(), &state); err != nil {
			t.Fatalf("decode window/state after startup-ready: %v", err)
		}
		if !state.OK || !state.StartupReady {
			t.Fatalf("startup_ready = %v (ok=%v), want true", state.StartupReady, state.OK)
		}
	}

	// 7. POST /api/tcp-client/window/close invokes windowControlFn
	{
		prevCount := len(actions)
		req := newAuthorizedBridgeReq(dc, http.MethodPost, "/api/tcp-client/window/close", []byte(`{}`))
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /window/close status = %d, want 200", rec.Code)
		}
		if len(actions) <= prevCount {
			t.Fatalf("expected windowControlFn call on close")
		}
	}
}

func TestDesktopBridge_ShellEndpointsSecurity(t *testing.T) {
	baseTmp := t.TempDir()
	dataDir := filepath.Join(baseTmp, "client-data")
	if err := os.MkdirAll(filepath.Join(dataDir, "profiles"), 0o755); err != nil {
		t.Fatal(err)
	}
	safeFile := filepath.Join(dataDir, "profiles", "default.json")
	if err := os.WriteFile(safeFile, []byte(`{"ok":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, exeName := range []string{"payload.exe", "run.bat", "script.ps1"} {
		if err := os.WriteFile(filepath.Join(dataDir, exeName), []byte("stub"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "outside.txt")
	if err := os.WriteFile(outsideFile, []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}

	var openedFolders []string
	var openedExternals []string

	dc := &DesktopClient{
		cfg: AppConfig{
			Kind:     KindTerminal,
			PeerRole: rtx5tcp.RoleTraderTerminalClient,
		},
		dataDir:     dataDir,
		localHost:   "127.0.0.1",
		localPort:   18403,
		localOrigin: "http://127.0.0.1:18403",
		binHub:      newClientBinaryMarketHub(),
		openFolderFn: func(dir string) error {
			openedFolders = append(openedFolders, dir)
			return nil
		},
		openExternalFn: func(rawURL string) error {
			openedExternals = append(openedExternals, rawURL)
			return nil
		},
	}

	postJSON := func(endpoint string, body any) *httptest.ResponseRecorder {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := newAuthorizedBridgeReq(dc, http.MethodPost, endpoint, raw)
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		return rec
	}

	// ── open-external ──
	t.Run("open-external allows http and https", func(t *testing.T) {
		allowed := []string{
			"https://example.com/docs",
			"http://127.0.0.1:8080",
		}
		for _, u := range allowed {
			before := len(openedExternals)
			rec := postJSON("/api/tcp-client/shell/open-external", map[string]string{"url": u})
			if rec.Code != http.StatusOK {
				t.Fatalf("open-external(%q) status = %d, want 200 (body=%s)", u, rec.Code, rec.Body.String())
			}
			if len(openedExternals) != before+1 || openedExternals[before] != u {
				t.Fatalf("openExternalFn called with %v, want %q", openedExternals[before:], u)
			}
		}
	})

	t.Run("open-external rejects unsafe schemes, userinfo, and malformed inputs", func(t *testing.T) {
		rejected := []string{
			"file:///C:/Windows/win.ini",
			"javascript:alert(1)",
			"cmd://calc",
			"ms-msdt:/id",
			"https://user:pass@example.com/login",
			"http://admin@127.0.0.1:8080/",
			"",
			"   ",
			"https://example.com/\nnewline",
			"https://example.com/\x00nul",
		}
		before := len(openedExternals)
		for _, u := range rejected {
			rec := postJSON("/api/tcp-client/shell/open-external", map[string]string{"url": u})
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("open-external(%q) status = %d, want 400 (body=%s)", u, rec.Code, rec.Body.String())
			}
		}
		if len(openedExternals) != before {
			t.Fatalf("openExternalFn was called on rejected URLs: %v", openedExternals[before:])
		}
	})

	// ── open-path ──
	t.Run("open-path allows safe file inside dataDir", func(t *testing.T) {
		before := len(openedFolders)
		rec := postJSON("/api/tcp-client/shell/open-path", map[string]string{"path": "profiles/default.json"})
		if rec.Code != http.StatusOK {
			t.Fatalf("open-path(safe) status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}
		if len(openedFolders) != before+1 {
			t.Fatalf("expected openFolderFn call for safe path, got %d calls", len(openedFolders)-before)
		}
	})

	t.Run("open-path rejects traversal, outside paths, ADS, and executables", func(t *testing.T) {
		rejectedPaths := []string{
			"../outside.txt",
			`..\outside.txt`,
			outsideFile,
			"payload.exe",
			"run.bat",
			"script.ps1",
			"foo.txt::$DATA",
			"sub/file.txt:stream",
			":stream",
			filepath.Join(dataDir, "profiles", "default.json:hidden"),
			"C:drive-relative.txt",
			"evil.hta",
			"tool.jar",
			"policy.msc",
			"keys.reg",
			"link.url",
			"mod.psm1",
			"run.py",
			"disk.iso",
			"disk.vhdx",
		}
		before := len(openedFolders)
		for _, p := range rejectedPaths {
			rec := postJSON("/api/tcp-client/shell/open-path", map[string]string{"path": p})
			if rec.Code != http.StatusForbidden {
				t.Fatalf("open-path(%q) status = %d, want 403 (body=%s)", p, rec.Code, rec.Body.String())
			}
		}
		if len(openedFolders) != before {
			t.Fatalf("openFolderFn was called on rejected paths: %v", openedFolders[before:])
		}
	})

	t.Run("open-path rejects symlink escaping dataDir", func(t *testing.T) {
		symlinkPath := filepath.Join(dataDir, "escape.txt")
		if err := os.Symlink(outsideFile, symlinkPath); err != nil {
			t.Skipf("os.Symlink unavailable in current environment: %v", err)
		}
		before := len(openedFolders)
		rec := postJSON("/api/tcp-client/shell/open-path", map[string]string{"path": "escape.txt"})
		if rec.Code != http.StatusForbidden {
			t.Fatalf("open-path(symlink) status = %d, want 403 (body=%s)", rec.Code, rec.Body.String())
		}
		if len(openedFolders) != before {
			t.Fatalf("openFolderFn was called on escaping symlink: %v", openedFolders[before:])
		}
	})

	// ── open-data-folder ──
	t.Run("open-data-folder creates missing dir and invokes openFolderFn", func(t *testing.T) {
		freshDataDir := filepath.Join(t.TempDir(), "nested", "rtx5-data")
		var calledWith string
		freshDC := &DesktopClient{
			cfg: AppConfig{
				Kind:     KindTerminal,
				PeerRole: rtx5tcp.RoleTraderTerminalClient,
			},
			dataDir:     freshDataDir,
			localHost:   "127.0.0.1",
			localPort:   18403,
			localOrigin: "http://127.0.0.1:18403",
			binHub:      newClientBinaryMarketHub(),
			openFolderFn: func(dir string) error {
				calledWith = dir
				return nil
			},
		}

		req := newAuthorizedBridgeReq(freshDC, http.MethodPost, "/api/tcp-client/shell/open-data-folder", []byte(`{}`))
		rec := httptest.NewRecorder()
		freshDC.serveHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("POST /shell/open-data-folder status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}
		info, err := os.Stat(freshDataDir)
		if err != nil || !info.IsDir() {
			t.Fatalf("expected dataDir %q to be created as directory, err=%v", freshDataDir, err)
		}
		if calledWith != freshDataDir {
			t.Fatalf("openFolderFn called with %q, want %q", calledWith, freshDataDir)
		}
		var resp struct {
			OK    bool   `json:"ok"`
			Path  string `json:"path"`
			Error string `json:"error"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode open-data-folder response: %v", err)
		}
		if !resp.OK || resp.Path != freshDataDir || resp.Error != "" {
			t.Fatalf("open-data-folder response = %+v, want ok=true path=%q error=\"\"", resp, freshDataDir)
		}
	})
}

func TestClassifyBrokerRoute_Wave3ParityUpdates(t *testing.T) {
	cases := []struct {
		name        string
		kind        AppKind
		method      string
		path        string
		wantService string
		wantRewPath string
	}{
		{
			name:        "admin subscriptions root routes to manager",
			kind:        KindAdmin,
			method:      http.MethodGet,
			path:        "/api/v2/admin/subscriptions",
			wantService: "manager",
			wantRewPath: "/api/v2/admin/subscriptions",
		},
		{
			name:        "admin subscriptions plan routes to manager",
			kind:        KindAdmin,
			method:      http.MethodPut,
			path:        "/api/v2/admin/subscriptions/plans/1",
			wantService: "manager",
			wantRewPath: "/api/v2/admin/subscriptions/plans/1",
		},
		{
			name:        "market-data candles routes to gateway",
			kind:        KindTerminal,
			method:      http.MethodGet,
			path:        "/api/v2/market-data/candles/EURUSD",
			wantService: "gateway",
			wantRewPath: "/api/v2/market-data/candles/EURUSD",
		},
		{
			name:        "v1 candles root routes to bridge",
			kind:        KindTerminal,
			method:      http.MethodGet,
			path:        "/api/v1/candles",
			wantService: "bridge",
			wantRewPath: "/api/v1/candles",
		},
		{
			name:        "v1 candles symbols routes to bridge",
			kind:        KindTerminal,
			method:      http.MethodGet,
			path:        "/api/v1/candles/symbols",
			wantService: "bridge",
			wantRewPath: "/api/v1/candles/symbols",
		},
		{
			name:        "history single-segment symbol candles routes to binary-candles",
			kind:        KindTerminal,
			method:      http.MethodGet,
			path:        "/history/candles/EURUSD",
			wantService: "binary-candles",
			wantRewPath: "/history/candles/EURUSD",
		},
		{
			name:        "history candles batch routes to history",
			kind:        KindTerminal,
			method:      http.MethodPost,
			path:        "/history/candles/batch",
			wantService: "history",
			wantRewPath: "/history/candles/batch",
		},
		{
			name:        "history candles latest routes to history",
			kind:        KindTerminal,
			method:      http.MethodGet,
			path:        "/history/candles/EURUSD/latest",
			wantService: "history",
			wantRewPath: "/history/candles/EURUSD/latest",
		},
		{
			name:        "history candles bars routes to history",
			kind:        KindTerminal,
			method:      http.MethodGet,
			path:        "/history/candles/EURUSD/bars",
			wantService: "history",
			wantRewPath: "/history/candles/EURUSD/bars",
		},
		{
			name:        "history candles split routes to history",
			kind:        KindTerminal,
			method:      http.MethodPost,
			path:        "/history/candles/EURUSD/split",
			wantService: "history",
			wantRewPath: "/history/candles/EURUSD/split",
		},
		{
			name:        "api v1 standard routes to reports",
			kind:        KindManager,
			method:      http.MethodGet,
			path:        "/api/v1/standard",
			wantService: "reports",
			wantRewPath: "/api/v1/standard",
		},
		{
			name:        "api v1 standard accounts_summary routes to reports",
			kind:        KindManager,
			method:      http.MethodGet,
			path:        "/api/v1/standard/accounts_summary",
			wantService: "reports",
			wantRewPath: "/api/v1/standard/accounts_summary",
		},
		{
			name:        "reports v1 health routes to reports",
			kind:        KindManager,
			method:      http.MethodGet,
			path:        "/reports/v1/health",
			wantService: "reports",
			wantRewPath: "/reports/v1/health",
		},
		{
			name:        "reports v1 summary routes to manager",
			kind:        KindManager,
			method:      http.MethodGet,
			path:        "/reports/v1/summary",
			wantService: "manager",
			wantRewPath: "/reports/v1/summary",
		},
		{
			name:        "reports v1 standard routes to manager",
			kind:        KindManager,
			method:      http.MethodGet,
			path:        "/reports/v1/standard",
			wantService: "manager",
			wantRewPath: "/reports/v1/standard",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "http://127.0.0.1:18403"+tc.path, nil)
			gotSvc, gotPath, gotMatched := classifyBrokerRoute(tc.kind, req)
			if !gotMatched {
				t.Fatalf("classifyBrokerRoute(%s, %s %s) matched = false, want true",
					tc.kind, tc.method, tc.path)
			}
			if gotSvc != tc.wantService {
				t.Errorf("classifyBrokerRoute(%s, %s %s) service = %q, want %q",
					tc.kind, tc.method, tc.path, gotSvc, tc.wantService)
			}
			if gotPath != tc.wantRewPath {
				t.Errorf("classifyBrokerRoute(%s, %s %s) rewrittenPath = %q, want %q",
					tc.kind, tc.method, tc.path, gotPath, tc.wantRewPath)
			}
		})
	}
}

func TestDesktopBridge_AuthGuardAllNineEndpoints(t *testing.T) {
	dataDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dataDir, "ok.txt"), []byte("ok"), 0o644); err != nil {
		t.Fatal(err)
	}
	newClient := func(kind AppKind) *DesktopClient {
		return &DesktopClient{
			cfg: AppConfig{
				Kind:        kind,
				WindowTitle: "RTX5 Test",
				PeerRole:    rtx5tcp.RoleTraderTerminalClient,
			},
			dataDir:        dataDir,
			localHost:      "127.0.0.1",
			localPort:      18403,
			localOrigin:    "http://127.0.0.1:18403",
			binHub:         newClientBinaryMarketHub(),
			windowControlFn: func(string, string) (bool, error) { return false, nil },
			openFolderFn:   func(string) error { return nil },
			openExternalFn: func(string) error { return nil },
		}
	}

	endpoints := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/tcp-client/window/minimize", `{}`},
		{http.MethodPost, "/api/tcp-client/window/maximize", `{}`},
		{http.MethodPost, "/api/tcp-client/window/close", `{}`},
		{http.MethodGet, "/api/tcp-client/window/state", ``},
		{http.MethodPost, "/api/tcp-client/window/title", `{"title":"Hello"}`},
		{http.MethodPost, "/api/tcp-client/startup-ready", `{}`},
		{http.MethodPost, "/api/tcp-client/shell/open-data-folder", `{}`},
		{http.MethodPost, "/api/tcp-client/shell/open-path", `{"path":"ok.txt"}`},
		{http.MethodPost, "/api/tcp-client/shell/open-external", `{"url":"https://example.com"}`},
	}

	for _, ep := range endpoints {
		t.Run(ep.path, func(t *testing.T) {
			dc := newClient(KindTerminal)

			// Baseline authorized request succeeds (both same-origin and none Sec-Fetch-Site, localhost and 127.0.0.1)
			for _, sfs := range []string{"same-origin", "none"} {
				req := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
				req.Header.Set("Sec-Fetch-Site", sfs)
				rec := httptest.NewRecorder()
				dc.serveHTTP(rec, req)
				if rec.Code != http.StatusOK {
					t.Fatalf("authorized (%s) status = %d, want 200 (body=%s)", sfs, rec.Code, rec.Body.String())
				}
			}

			// Missing token -> 403
			{
				req := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
				req.Header.Del(bridgeCSRFHeader)
				rec := httptest.NewRecorder()
				dc.serveHTTP(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("missing token status = %d, want 403", rec.Code)
				}
			}

			// Wrong token -> 403
			{
				req := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
				req.Header.Set(bridgeCSRFHeader, "deadbeef")
				rec := httptest.NewRecorder()
				dc.serveHTTP(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("wrong token status = %d, want 403", rec.Code)
				}
			}

			// SuperAdmin rejected -> 403
			{
				sa := newClient(KindSuperAdmin)
				req := newAuthorizedBridgeReq(sa, ep.method, ep.path, []byte(ep.body))
				rec := httptest.NewRecorder()
				sa.serveHTTP(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("superadmin status = %d, want 403", rec.Code)
				}
			}

			// Untrusted Host -> 403
			for _, badHost := range []string{"evil.com:18403", "127.0.0.1:9999", "127.0.0.1", "localhost"} {
				req := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
				req.Host = badHost
				rec := httptest.NewRecorder()
				dc.serveHTTP(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("bad Host %q status = %d, want 403", badHost, rec.Code)
				}
			}

			// Untrusted Origin -> 403
			for _, badOrigin := range []string{"https://evil.com", "http://127.0.0.1:9999", "http://user@127.0.0.1:18403", "null"} {
				req := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
				req.Header.Set("Origin", badOrigin)
				rec := httptest.NewRecorder()
				dc.serveHTTP(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("bad Origin %q status = %d, want 403", badOrigin, rec.Code)
				}
			}

			// Untrusted Referer -> 403
			for _, badRef := range []string{"https://evil.com/p", "http://127.0.0.1:9999/p", "http://user@127.0.0.1:18403/p"} {
				req := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
				req.Header.Set("Referer", badRef)
				rec := httptest.NewRecorder()
				dc.serveHTTP(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("bad Referer %q status = %d, want 403", badRef, rec.Code)
				}
			}

			// Disallowed Sec-Fetch-Site -> 403
			for _, badSFS := range []string{"cross-site", "same-site"} {
				req := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
				req.Header.Set("Sec-Fetch-Site", badSFS)
				rec := httptest.NewRecorder()
				dc.serveHTTP(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("bad Sec-Fetch-Site %q status = %d, want 403", badSFS, rec.Code)
				}
			}

			// POST missing or non-JSON Content-Type -> 415
			if ep.method == http.MethodPost {
				for _, badCT := range []string{"", "text/plain"} {
					req := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
					if badCT == "" {
						req.Header.Del("Content-Type")
					} else {
						req.Header.Set("Content-Type", badCT)
					}
					rec := httptest.NewRecorder()
					dc.serveHTTP(rec, req)
					if rec.Code != http.StatusUnsupportedMediaType {
						t.Fatalf("bad Content-Type %q status = %d, want 415", badCT, rec.Code)
					}
				}
			}
		})
	}
}

func TestServeHTTP_UnknownTcpClientEndpointReturns404(t *testing.T) {
	dc := &DesktopClient{
		cfg:         AppConfig{Kind: KindTerminal, PeerRole: rtx5tcp.RoleTraderTerminalClient},
		localHost:   "127.0.0.1",
		localPort:   18403,
		localOrigin: "http://127.0.0.1:18403",
		binHub:      newClientBinaryMarketHub(),
	}
	for _, p := range []string{"/api/tcp-client/nonexistent", "/api/tcp-client/window/unknown", "/api/tcp-client/shell/unknown"} {
		req := newAuthorizedBridgeReq(dc, http.MethodPost, p, []byte(`{}`))
		rec := httptest.NewRecorder()
		dc.serveHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s status = %d, want 404 (body=%s)", p, rec.Code, rec.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s decode JSON: %v", p, err)
		}
		if ok, _ := out["ok"].(bool); ok || out["error"] != "unknown desktop bridge endpoint" {
			t.Fatalf("%s unexpected JSON body: %+v", p, out)
		}
	}
}

func TestResolveDefaultDataDir_SeparatedFromExeDir(t *testing.T) {
	t.Setenv("RTX5_MOBILE_DATA_DIR", "")
	exeDir := filepath.Join("C:", "Program Files", "RTX5")
	cfgDir := filepath.Join("C:", "Users", "Test", "AppData", "Roaming")

	got := resolveDefaultDataDir(KindTerminal, "", exeDir, func() (string, error) {
		return cfgDir, nil
	})
	want := filepath.Join(cfgDir, "RTX5", string(KindTerminal))
	if got != want {
		t.Fatalf("resolveDefaultDataDir = %q, want %q", got, want)
	}
	if got == exeDir {
		t.Fatalf("dataDir must be separate from exeDir %q", exeDir)
	}

	fallback := resolveDefaultDataDir(KindTerminal, "", exeDir, func() (string, error) {
		return "", os.ErrNotExist
	})
	wantFallback := filepath.Join(exeDir, "data")
	if fallback != wantFallback {
		t.Fatalf("fallback dataDir = %q, want %q", fallback, wantFallback)
	}
}

func TestClassifyBrokerRoute_HardeningAndPascalCase(t *testing.T) {
	t.Run("normalizeDesktopRoutePath rejects malformed paths and strips repeated ext-api", func(t *testing.T) {
		for _, bad := range []string{
			"",
			"api/v2/orders",
			"/api/v2/\x00evil",
			"/api/v2/\x7fevil",
			`/api/v2\evil`,
			"//evil.example.com/api/v2/orders",
			"/api/v2/%zz",
			"/../secret",
			"/api/../../secret",
			"/ext-api/../secret",
			"/api/v2/%2e%2e/secret",
		} {
			if got, ok := normalizeDesktopRoutePath(bad); ok {
				t.Errorf("normalizeDesktopRoutePath(%q) = (%q, true), want false", bad, got)
			}
			req := &http.Request{Method: http.MethodGet, URL: &url.URL{Path: bad}}
			if svc, rew, ok := classifyBrokerRoute(KindManager, req); ok {
				t.Errorf("classifyBrokerRoute(%q) = (%q, %q, true), want false", bad, svc, rew)
			}
		}

		for _, tc := range []struct {
			in   string
			want string
		}{
			{"/ext-api/api/v2/orders", "/api/v2/orders"},
			{"/EXT-API/ext-api/Ext-Api/api/v2/orders", "/api/v2/orders"},
			{"/ext-api/IBAgentSet", "/IBAgentSet"},
		} {
			got, ok := normalizeDesktopRoutePath(tc.in)
			if !ok || got != tc.want {
				t.Errorf("normalizeDesktopRoutePath(%q) = (%q, %v), want (%q, true)", tc.in, got, ok, tc.want)
			}
		}
	})

	t.Run("v2 auth split for Admin/Manager vs Gateway", func(t *testing.T) {
		for _, p := range []string{"/api/v2/auth/login", "/api/v2/auth/refresh", "/api/v2/auth/me"} {
			for _, kind := range []AppKind{KindAdmin, KindManager} {
				req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18403"+p, nil)
				svc, _, ok := classifyBrokerRoute(kind, req)
				if !ok || svc != "manager" {
					t.Errorf("(%s, %s) = (%q, %v), want manager", kind, p, svc, ok)
				}
			}
			req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18403"+p, nil)
			svc, _, ok := classifyBrokerRoute(KindTerminal, req)
			if !ok || svc != "gateway" {
				t.Errorf("(KindTerminal, %s) = (%q, %v), want gateway", p, svc, ok)
			}
		}

		for _, p := range []string{"/api/v2/auth/register", "/api/v2/auth/logout", "/api/v2/auth/change-password", "/api/v2/auth/sso/exchange"} {
			for _, kind := range []AppKind{KindAdmin, KindManager, KindTerminal} {
				req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:18403"+p, nil)
				svc, _, ok := classifyBrokerRoute(kind, req)
				if !ok || svc != "gateway" {
					t.Errorf("(%s, %s) = (%q, %v), want gateway", kind, p, svc, ok)
				}
			}
		}
	})

	t.Run("pending orders login query strictly positive ASCII digits", func(t *testing.T) {
		reqOK := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18403/api/v2/orders/pending?account_login=10001", nil)
		svc, rew, ok := classifyBrokerRoute(KindManager, reqOK)
		if !ok || svc != "gateway" || rew != "/api/v2/orders/pending/10001" {
			t.Fatalf("valid login = (%q, %q, %v), want gateway /api/v2/orders/pending/10001", svc, rew, ok)
		}

		for _, badLogin := range []string{"0", "000", "-1", "10001a", "abc", "10001..2"} {
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18403/api/v2/orders/pending?account_login="+badLogin, nil)
			svc, rew, ok := classifyBrokerRoute(KindManager, req)
			if !ok || svc != "gateway" || rew != "/api/v2/orders/pending" {
				t.Errorf("bad login %q = (%q, %q, %v), want unmodified /api/v2/orders/pending", badLogin, svc, rew, ok)
			}
		}
	})

	t.Run("PascalCase fallback blocks SPA paths, document navigations, and KindTerminal", func(t *testing.T) {
		spaPaths := []string{"/Dashboard", "/Settings", "/Login", "/Trading", "/Terminal", "/Portfolio", "/Profile", "/Reports", "/Watchlist", "/Markets"}
		for _, p := range spaPaths {
			for _, kind := range []AppKind{KindAdmin, KindManager, KindTerminal} {
				req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18403"+p, nil)
				if svc, rew, ok := classifyBrokerRoute(kind, req); ok {
					t.Errorf("SPA path (%s, %s) matched (%q, %q), want false", kind, p, svc, rew)
				}
			}
		}

		// Real compound & verified single-word Manager RPCs route to manager for Admin/Manager (API calls)
		managerRPCs := []string{
			"/IBAgentSet", "/IBAgentCommissions", "/AccountCreate", "/GroupDelete",
			"/ReadMe", "/SessionInfo", "/StartTimeUtc", "/ServerTimezone",
			"/OnAccountUpdate", "/DashboardSummary", "/PAMMFeeHistoryList",
			"/Accounts", "/Connect", "/Deposit", "/Disconnect", "/Guarded",
			"/Health", "/Holidays", "/News", "/Orders", "/Ping",
			"/Positions", "/Segregated", "/Subscribe", "/Unsubscribe", "/Withdraw",
		}
		for _, p := range managerRPCs {
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18403"+p, nil)
			svc, rew, ok := classifyBrokerRoute(KindManager, req)
			if !ok || svc != "manager" || rew != p {
				t.Errorf("Manager RPC %s = (%q, %q, %v), want (manager, %s, true)", p, svc, rew, ok, p)
			}

			// Terminal NEVER uses PascalCase Manager RPCs
			reqTerm := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18403"+p, nil)
			if svc, rew, ok := classifyBrokerRoute(KindTerminal, reqTerm); ok {
				t.Errorf("KindTerminal %s = (%q, %q, true), want false", p, svc, rew)
			}

			// Browser document navigation NEVER proxies via PascalCase fallback
			for _, navHdr := range []struct{ k, v string }{
				{"Sec-Fetch-Mode", "navigate"},
				{"Sec-Fetch-Dest", "document"},
				{"Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"},
			} {
				reqNav := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:18403"+p, nil)
				reqNav.Header.Set(navHdr.k, navHdr.v)
				if svc, rew, ok := classifyBrokerRoute(KindManager, reqNav); ok {
					t.Errorf("document navigation (%s=%s) %s = (%q, %q, true), want false", navHdr.k, navHdr.v, p, svc, rew)
				}
			}
		}
	})
}

func TestDesktopBridge_SiblingEndpointsRequireAuthAndCORP(t *testing.T) {
	siblingMutators := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/tcp-client/ota-check", `{}`},
		{http.MethodPost, "/api/tcp-client/ota-channel", `{"channel":"stable"}`},
		{http.MethodGet, "/api/tcp-client/ota-channel", ``},
		{http.MethodPost, "/api/tcp-client/ota-ack-ui", `{}`},
		{http.MethodPost, "/api/tcp-client/save-file", `{"filename":"good.lic","content":"abc"}`},
		{http.MethodPost, "/api/tcp-client/ota-restart", `{}`},
		{http.MethodPost, "/api/tcp-client/switch-broker", `{}`},
		{http.MethodPost, "/api/tcp-client/quit", `{}`},
	}

	dc := &DesktopClient{
		cfg:         AppConfig{Kind: KindTerminal, PeerRole: rtx5tcp.RoleTraderTerminalClient},
		localOrigin: "http://127.0.0.1:18403",
		localPort:   18403,
		binHub:      newClientBinaryMarketHub(),
	}
	sa := &DesktopClient{
		cfg:         AppConfig{Kind: KindSuperAdmin, PeerRole: rtx5tcp.RoleSuperAdminClient},
		localOrigin: "http://127.0.0.1:18533",
		localPort:   18533,
		binHub:      newClientBinaryMarketHub(),
	}

	for _, ep := range siblingMutators {
		t.Run(ep.method+" "+ep.path, func(t *testing.T) {
			noTok := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
			noTok.Header.Del(bridgeCSRFHeader)
			rec := httptest.NewRecorder()
			dc.serveHTTP(rec, noTok)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("missing CSRF token = %d, want 403", rec.Code)
			}

			badOrigin := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
			badOrigin.Header.Set("Origin", "https://evil.example")
			recOrig := httptest.NewRecorder()
			dc.serveHTTP(recOrig, badOrigin)
			if recOrig.Code != http.StatusForbidden {
				t.Fatalf("bad Origin = %d, want 403", recOrig.Code)
			}

			saReq := newAuthorizedBridgeReq(sa, ep.method, ep.path, []byte(ep.body))
			recSA := httptest.NewRecorder()
			sa.serveHTTP(recSA, saReq)
			if recSA.Code != http.StatusForbidden {
				t.Fatalf("KindSuperAdmin = %d, want 403", recSA.Code)
			}

			if ep.method == http.MethodPost {
				badCT := newAuthorizedBridgeReq(dc, ep.method, ep.path, []byte(ep.body))
				badCT.Header.Set("Content-Type", "text/plain")
				recCT := httptest.NewRecorder()
				dc.serveHTTP(recCT, badCT)
				if recCT.Code != http.StatusUnsupportedMediaType {
					t.Fatalf("bad Content-Type = %d, want 415", recCT.Code)
				}
			}
		})
	}
}
