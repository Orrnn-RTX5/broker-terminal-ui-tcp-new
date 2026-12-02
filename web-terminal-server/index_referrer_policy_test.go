package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

// The one-time SSO token lives in the URL fragment of this page, so the page must never send a Referer.
func TestServeIndexHTMLSetsNoReferrerPolicy(t *testing.T) {
	srv := &WebTerminalServer{
		exeDir:      t.TempDir(),
		localUIOnly: true,
		distRoot:    fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><body></body></html>")}},
	}
	rec := httptest.NewRecorder()
	srv.serveIndexHTML(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := rec.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
		t.Fatalf("Content-Type = %q, want text/html; charset=utf-8", got)
	}
	if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("Referrer-Policy = %q, want no-referrer", got)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
	}
}

func TestServeIndexHTMLInjectsAppSpecificScriptAndSecurityHeaders(t *testing.T) {
	srv := &WebTerminalServer{
		exeDir:      t.TempDir(),
		localUIOnly: true,
		distRoot:    fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><body><div>app</div></body></html>")}},
	}

	cases := []struct {
		name           string
		appKindHeader  string
		wantScript     string
		forbidScript   string
	}{
		{
			name:          "terminal",
			appKindHeader: "terminal",
			wantScript:    `<script src="/rtx5-tcp-toolbar.js"></script>`,
			forbidScript:  `/tcp-security-drawer.js`,
		},
		{
			name:          "superadmin",
			appKindHeader: "superadmin",
			wantScript:    `<script src="/tcp-security-drawer.js"></script>`,
			forbidScript:  `/rtx5-tcp-toolbar.js`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			req.Header.Set("X-RTX5-Web-App", tc.appKindHeader)
			rec := httptest.NewRecorder()
			srv.serveIndexHTML(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", rec.Code)
			}
			if got := rec.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
			if got := rec.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
				t.Fatalf("Content-Type = %q, want text/html; charset=utf-8", got)
			}
			if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
				t.Fatalf("Referrer-Policy = %q, want no-referrer", got)
			}
			if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("X-Content-Type-Options = %q, want nosniff", got)
			}
			body := rec.Body.String()
			if !strings.Contains(body, tc.wantScript+"</body>") {
				t.Fatalf("body missing injected script %q before </body>: %s", tc.wantScript, body)
			}
			if strings.Contains(body, tc.forbidScript) {
				t.Fatalf("body unexpectedly contained %q for appKind=%s: %s", tc.forbidScript, tc.name, body)
			}
		})
	}
}
