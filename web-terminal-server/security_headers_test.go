package main

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func newSecurityHeadersTestServer(t *testing.T) *WebTerminalServer {
	t.Helper()
	modTime := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	return &WebTerminalServer{
		exeDir:        t.TempDir(),
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
		distRoot: fstest.MapFS{
			"index.html":              &fstest.MapFile{Data: []byte("<!doctype html><html><body>app</body></html>"), ModTime: modTime},
			"assets/app-abc123.js":    &fstest.MapFile{Data: []byte("console.log('ok');"), ModTime: modTime},
			"brand/terminal-icon.png": &fstest.MapFile{Data: append([]byte{0x89, 'P', 'N', 'G'}, []byte("icon")...), ModTime: modTime},
		},
	}
}

func assertSingleHeader(t *testing.T, h http.Header, key, want string) {
	t.Helper()
	vals := h.Values(key)
	if len(vals) != 1 || vals[0] != want {
		t.Fatalf("%s = %q (len=%d), want single value %q", key, vals, len(vals), want)
	}
}

func TestWebSecurityHeadersHTMLRoutesHTTPSAndHTTP(t *testing.T) {
	srv := newSecurityHeadersTestServer(t)

	cases := []struct {
		name         string
		host         string
		path         string
		appKind      string
		xfp          string
		withTLS      bool
		wantHSTS     bool
	}{
		{
			name:     "manager-login over Caddy HTTPS",
			host:     "buldakmanager.orrnn.com",
			path:     "/manager-login",
			appKind:  "manager",
			xfp:      "https",
			wantHSTS: true,
		},
		{
			name:     "admin-dashboard over Caddy HTTPS",
			host:     "buldakadmin.orrnn.com",
			path:     "/admin-dashboard",
			appKind:  "admin",
			xfp:      "https",
			wantHSTS: true,
		},
		{
			name:     "terminal root over direct TLS",
			host:     "buldakwebterminal.orrnn.com",
			path:     "/",
			appKind:  "terminal",
			withTLS:  true,
			wantHSTS: true,
		},
		{
			name:     "loopback HTTP omits HSTS",
			host:     "127.0.0.1:8444",
			path:     "/manager-login",
			appKind:  "manager",
			wantHSTS: false,
		},
	}

	requiredCSPDirectives := []string{
		"default-src 'self'",
		"script-src 'self' 'unsafe-inline'",
		"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
		"font-src 'self' data: https://fonts.gstatic.com",
		"img-src 'self' data: blob: https:",
		"media-src 'self' data: blob:",
		"connect-src 'self' ws: wss: https://api.github.com",
		"worker-src 'self' blob:",
		"frame-src 'self' blob: https://orrnn.com https://*.orrnn.com",
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://"+tc.host+tc.path, nil)
			req.Header.Set("X-RTX5-Web-App", tc.appKind)
			if tc.xfp != "" {
				req.Header.Set("X-Forwarded-Proto", tc.xfp)
			}
			if tc.withTLS {
				req.TLS = &tls.ConnectionState{}
			}
			rec := httptest.NewRecorder()
			srv.serveHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", rec.Code)
			}
			assertSingleHeader(t, rec.Header(), "X-Content-Type-Options", "nosniff")
			assertSingleHeader(t, rec.Header(), "X-Frame-Options", "DENY")
			assertSingleHeader(t, rec.Header(), "Referrer-Policy", "no-referrer")
			assertSingleHeader(t, rec.Header(), "Content-Security-Policy", webPortalHTMLContentSecurityPolicy)

			csp := rec.Header().Get("Content-Security-Policy")
			for _, directive := range requiredCSPDirectives {
				if !strings.Contains(csp, directive) {
					t.Fatalf("CSP missing directive %q: %q", directive, csp)
				}
			}
			if strings.Contains(csp, "'unsafe-eval'") {
				t.Fatalf("CSP must not contain 'unsafe-eval': %q", csp)
			}

			if tc.wantHSTS {
				assertSingleHeader(t, rec.Header(), "Strict-Transport-Security", webPortalHSTSHeaderValue)
			} else if got := rec.Header().Get("Strict-Transport-Security"); got != "" {
				t.Fatalf("plain HTTP unexpectedly set Strict-Transport-Security = %q", got)
			}
		})
	}
}

func TestWebSecurityHeadersNonHTMLRoutesAvoidHTMLCSP(t *testing.T) {
	srv := newSecurityHeadersTestServer(t)

	for _, path := range []string{
		"/assets/app-abc123.js",
		"/runtime-config.js",
		"/rtx5-tcp-toolbar.js",
		"/brand/terminal-icon.png",
		"/missing-asset.js",
	} {
		t.Run(path, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://buldakmanager.orrnn.com"+path, nil)
			req.Header.Set("X-Forwarded-Proto", "https")
			rec := httptest.NewRecorder()
			srv.serveHTTP(rec, req)

			assertSingleHeader(t, rec.Header(), "X-Content-Type-Options", "nosniff")
			assertSingleHeader(t, rec.Header(), "X-Frame-Options", "DENY")
			assertSingleHeader(t, rec.Header(), "Referrer-Policy", "no-referrer")
			assertSingleHeader(t, rec.Header(), "Strict-Transport-Security", webPortalHSTSHeaderValue)
			if got := rec.Header().Get("Content-Security-Policy"); got != "" {
				t.Fatalf("GET %s unexpectedly set Content-Security-Policy = %q", path, got)
			}
		})
	}
}

func TestServeIndexHTMLDirectCallSetsSecurityHeaders(t *testing.T) {
	srv := newSecurityHeadersTestServer(t)

	req := httptest.NewRequest(http.MethodGet, "http://buldakmanager.orrnn.com/", nil)
	req.Header.Set("X-Forwarded-Proto", "https")
	rec := httptest.NewRecorder()
	srv.serveIndexHTML(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	assertSingleHeader(t, rec.Header(), "X-Content-Type-Options", "nosniff")
	assertSingleHeader(t, rec.Header(), "X-Frame-Options", "DENY")
	assertSingleHeader(t, rec.Header(), "Referrer-Policy", "no-referrer")
	assertSingleHeader(t, rec.Header(), "Strict-Transport-Security", webPortalHSTSHeaderValue)
	assertSingleHeader(t, rec.Header(), "Content-Security-Policy", webPortalHTMLContentSecurityPolicy)
}

func TestSecurityHeadersResponseWriterDeduplicatesUpstreamHeadersAndSkips101(t *testing.T) {
	t.Run("deduplicates upstream Add headers", func(t *testing.T) {
		rec := httptest.NewRecorder()
		sw := &securityHeadersResponseWriter{ResponseWriter: rec, isHTTPS: true}
		// Simulate ProxyHTTP copying upstream headers with Header().Add().
		sw.Header().Add("X-Content-Type-Options", "nosniff")
		sw.Header().Add("X-Frame-Options", "SAMEORIGIN")
		sw.Header().Add("Referrer-Policy", "strict-origin")
		sw.Header().Add("Strict-Transport-Security", "max-age=31536000")
		sw.Header().Add("Content-Security-Policy", "default-src 'none'; sandbox")

		sw.WriteHeader(http.StatusOK)
		_, _ = sw.Write([]byte("ok"))

		assertSingleHeader(t, rec.Header(), "X-Content-Type-Options", "nosniff")
		assertSingleHeader(t, rec.Header(), "X-Frame-Options", "DENY")
		assertSingleHeader(t, rec.Header(), "Referrer-Policy", "no-referrer")
		assertSingleHeader(t, rec.Header(), "Strict-Transport-Security", webPortalHSTSHeaderValue)
		assertSingleHeader(t, rec.Header(), "Content-Security-Policy", "default-src 'none'; sandbox")
	})

	t.Run("does not inject headers on 101 Switching Protocols", func(t *testing.T) {
		rec := httptest.NewRecorder()
		sw := &securityHeadersResponseWriter{ResponseWriter: rec, isHTTPS: true}
		sw.WriteHeader(http.StatusSwitchingProtocols)

		if rec.Code != http.StatusSwitchingProtocols {
			t.Fatalf("status = %d, want 101", rec.Code)
		}
		if got := rec.Header().Get("X-Frame-Options"); got != "" {
			t.Fatalf("101 unexpectedly set X-Frame-Options = %q", got)
		}
		if got := rec.Header().Get("Strict-Transport-Security"); got != "" {
			t.Fatalf("101 unexpectedly set Strict-Transport-Security = %q", got)
		}
	})
}
