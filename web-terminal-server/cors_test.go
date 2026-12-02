package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestIsLoopbackBrowserOrigin(t *testing.T) {
	allowed := []string{
		"http://127.0.0.1:5173",
		"http://localhost:5173",
		"https://localhost:4173",
		"http://[::1]:5173",
		"http://[::1]",
		"http://app.localhost:5173",
		"HTTP://localhost",
	}
	for _, orig := range allowed {
		if !isLoopbackBrowserOrigin(orig) {
			t.Fatalf("expected loopback origin %q to be allowed", orig)
		}
	}
	// url.Parse extracts Hostname()="localhost" even when userinfo is present;
	// isLoopbackBrowserOrigin does not currently reject parsed.User != nil.
	if !isLoopbackBrowserOrigin("http://user@localhost:5173") {
		t.Fatalf("expected current parser to treat userinfo loopback origin %q as localhost", "http://user@localhost:5173")
	}
	rejected := []string{
		"",
		"https://evil.example",
		"http://192.168.1.50:5173",
		"file://localhost",
	}
	for _, orig := range rejected {
		if isLoopbackBrowserOrigin(orig) {
			t.Fatalf("expected non-loopback origin %q to be rejected", orig)
		}
	}
}

func TestCORSProtectedResponseWriterPreservesSingleOriginAndCredentials(t *testing.T) {
	rec := httptest.NewRecorder()
	cw := &corsProtectedResponseWriter{
		ResponseWriter: rec,
		origin:         "http://127.0.0.1:5173",
		reqHeaders:     "content-type,x-broker-id",
	}
	// Simulate upstream ProxyHTTP overwriting/duplicating CORS headers
	cw.Header().Set("Access-Control-Allow-Origin", "http://127.0.0.1:18403")
	cw.Header().Add("Access-Control-Allow-Credentials", "true")
	cw.Header().Add("Access-Control-Allow-Credentials", "true")
	cw.WriteHeader(http.StatusUnauthorized)

	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://127.0.0.1:5173" {
		t.Fatalf("expected Access-Control-Allow-Origin http://127.0.0.1:5173, got %q", got)
	}
	creds := rec.Header().Values("Access-Control-Allow-Credentials")
	if len(creds) != 1 || creds[0] != "true" {
		t.Fatalf("expected single Access-Control-Allow-Credentials=true, got %v", creds)
	}
}

func TestServeHTTPHandlesLoopbackOptionsPreflight(t *testing.T) {
	srv := newPerSessionTestServer(t)
	req := httptest.NewRequest(http.MethodOptions, "/api/tcp-client/switch-broker", nil)
	req.Header.Set("Origin", "http://127.0.0.1:5173")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "content-type")
	rec := httptest.NewRecorder()

	srv.serveHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 for OPTIONS preflight, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://127.0.0.1:5173" {
		t.Fatalf("expected ACAO http://127.0.0.1:5173, got %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
		t.Fatalf("expected ACAC true, got %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Methods"); got != "GET, POST, PUT, PATCH, DELETE, OPTIONS" {
		t.Fatalf("expected ACAM %q, got %q", "GET, POST, PUT, PATCH, DELETE, OPTIONS", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Headers"); got != "content-type" {
		t.Fatalf("expected ACAH content-type, got %q", got)
	}
	if got := rec.Header().Get("Access-Control-Max-Age"); got != "86400" {
		t.Fatalf("expected ACMA 86400, got %q", got)
	}
	if got := rec.Header().Get("Vary"); got != "Origin" {
		t.Fatalf("expected Vary Origin, got %q", got)
	}
}

func TestServeHTTPHandlesLoopbackOptionsPreflightWithoutRequestHeaders(t *testing.T) {
	srv := newPerSessionTestServer(t)
	req := httptest.NewRequest(http.MethodOptions, "/api/tcp-client/switch-broker", nil)
	req.Header.Set("Origin", "http://[::1]")
	req.Header.Set("Access-Control-Request-Method", "POST")
	rec := httptest.NewRecorder()

	srv.serveHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 for OPTIONS preflight without Access-Control-Request-Headers, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://[::1]" {
		t.Fatalf("expected ACAO http://[::1], got %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
		t.Fatalf("expected ACAC true, got %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Methods"); got != "GET, POST, PUT, PATCH, DELETE, OPTIONS" {
		t.Fatalf("expected ACAM %q, got %q", "GET, POST, PUT, PATCH, DELETE, OPTIONS", got)
	}
	wantDefaultHeaders := "Authorization, Content-Type, Accept, X-Requested-With, Origin, X-API-Key, X-Broker-ID, X-Request-ID, X-Client-ID"
	if got := rec.Header().Get("Access-Control-Allow-Headers"); got != wantDefaultHeaders {
		t.Fatalf("expected default ACAH %q, got %q", wantDefaultHeaders, got)
	}
	if got := rec.Header().Get("Vary"); got != "Origin" {
		t.Fatalf("expected Vary Origin, got %q", got)
	}
}

func TestServeHTTPNonLoopbackOptionsFallthrough(t *testing.T) {
	srv := newPerSessionTestServer(t)
	req := httptest.NewRequest(http.MethodOptions, "/api/tcp-client/switch-broker", nil)
	req.Header.Set("Origin", "https://evil.example")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "content-type")
	rec := httptest.NewRecorder()

	srv.serveHTTP(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected non-loopback OPTIONS to fall through to 405 Method Not Allowed, got %d", rec.Code)
	}
	for _, hdr := range []string{
		"Access-Control-Allow-Origin",
		"Access-Control-Allow-Credentials",
		"Access-Control-Allow-Methods",
		"Access-Control-Allow-Headers",
		"Access-Control-Max-Age",
		"Vary",
	} {
		if got := rec.Header().Get(hdr); got != "" {
			t.Fatalf("expected no %s header on non-loopback OPTIONS fallthrough, got %q", hdr, got)
		}
	}
}
