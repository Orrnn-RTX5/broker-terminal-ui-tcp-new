package main

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

func newTestLiveMuxSession(t *testing.T) *rtx5tcp.MuxSession {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	srvDone := make(chan *rtx5tcp.MuxSession, 1)
	go func() {
		conn, aerr := ln.Accept()
		if aerr != nil {
			srvDone <- nil
			return
		}
		tc, terr := rtx5tcp.AcceptTunnel(conn, 3*time.Second)
		if terr != nil {
			_ = conn.Close()
			srvDone <- nil
			return
		}
		sess := rtx5tcp.NewMuxSession(tc, true, nil, nil)
		srvDone <- sess
		_ = sess.ServeLoop()
	}()

	cliTC, err := rtx5tcp.DialTunnel(ln.Addr().String(), rtx5tcp.RoleTraderTerminalClient, 3*time.Second)
	if err != nil {
		_ = ln.Close()
		t.Fatalf("dial test mux: %v", err)
	}
	cliSess := rtx5tcp.NewMuxSession(cliTC, false, nil, nil)
	go func() { _ = cliSess.ServeLoop() }()

	srvSess := <-srvDone
	t.Cleanup(func() {
		_ = cliSess.Close()
		if srvSess != nil {
			_ = srvSess.Close()
		}
		_ = ln.Close()
	})
	return cliSess
}

func extractRuntimeConfigJSON(t *testing.T, body string) map[string]any {
	t.Helper()
	const prefix = "(function(){var cfg="
	const suffix = ";window.__RTX5_RUNTIME_CONFIG__=cfg;"
	start := strings.Index(body, prefix)
	end := strings.Index(body, suffix)
	if start < 0 || end <= start+len(prefix) {
		t.Fatalf("unexpected /runtime-config.js envelope: %q", body)
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(body[start+len(prefix):end]), &cfg); err != nil {
		t.Fatalf("unmarshal /runtime-config.js JSON: %v", err)
	}
	return cfg
}

func newPublicTCPTestRequest(method, path, host, xfp, sid, body string) *http.Request {
	var req *http.Request
	if body != "" {
		req = httptest.NewRequest(method, "http://127.0.0.1:8444"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	} else {
		req = httptest.NewRequest(method, "http://127.0.0.1:8444"+path, nil)
	}
	req.Host = host
	if xfp != "" {
		req.Header.Set("X-Forwarded-Proto", xfp)
	}
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: sid})
	}
	return req
}

func TestPublicTCPAddrAcrossHostsAndModes(t *testing.T) {
	liveMux := newTestLiveMuxSession(t)

	modes := []struct {
		name          string
		cachedBrokers []DiscoveredBroker
		publicTCP     string
	}{
		{
			name: "cachedBrokers",
			cachedBrokers: []DiscoveredBroker{
				{BrokerID: "acme-broker", BrokerName: "AcmeBroker", TCPAddr: "198.175.124.202:4443", Plan: "Enterprise", Online: true},
			},
		},
		{
			name:      "publicTCP_flag",
			publicTCP: "198.175.124.202:4443",
		},
		{
			name: "cold_start_fallback",
		},
	}

	hosts := []struct {
		name       string
		host       string
		xfp        string
		isExternal bool
		wantByMode map[string]string
	}{
		{
			name: "loopback_ipv4",
			host: "127.0.0.1:8444",
			wantByMode: map[string]string{
				"cachedBrokers":       "127.0.0.1:4443",
				"publicTCP_flag":      "127.0.0.1:4443",
				"cold_start_fallback": "127.0.0.1:4443",
			},
		},
		{
			name: "loopback_localhost",
			host: "localhost:3000",
			wantByMode: map[string]string{
				"cachedBrokers":       "127.0.0.1:4443",
				"publicTCP_flag":      "127.0.0.1:4443",
				"cold_start_fallback": "127.0.0.1:4443",
			},
		},
		{
			name: "loopback_ipv6",
			host: "[::1]:8444",
			wantByMode: map[string]string{
				"cachedBrokers":       "127.0.0.1:4443",
				"publicTCP_flag":      "127.0.0.1:4443",
				"cold_start_fallback": "127.0.0.1:4443",
			},
		},
		{
			name:       "external_domain",
			host:       "terminal.acme-broker.test",
			xfp:        "https",
			isExternal: true,
			wantByMode: map[string]string{
				"cachedBrokers":       "198.175.124.202:4443",
				"publicTCP_flag":      "198.175.124.202:4443",
				"cold_start_fallback": "terminal.acme-broker.test:4443",
			},
		},
		{
			name:       "lan_ip",
			host:       "192.168.1.25:8444",
			isExternal: true,
			wantByMode: map[string]string{
				"cachedBrokers":       "198.175.124.202:4443",
				"publicTCP_flag":      "198.175.124.202:4443",
				"cold_start_fallback": "192.168.1.25:4443",
			},
		},
	}

	for _, mode := range modes {
		t.Run(mode.name, func(t *testing.T) {
			srv := &WebTerminalServer{
				defaultPort:   8444,
				localBrokerID: "acme-broker",
				localTarget:   "127.0.0.1:4443",
				publicTCP:     mode.publicTCP,
				cachedBrokers: mode.cachedBrokers,
				sessionTokens: make(map[string]string),
			}
			link := srv.setDefaultBroker("acme-broker", "AcmeBroker", "127.0.0.1:4443")
			if link == nil {
				t.Fatal("default broker link not created")
			}
			link.mu.Lock()
			link.activeMux = liveMux
			link.orderMux = liveMux
			link.mu.Unlock()

			for _, h := range hosts {
				t.Run(h.name, func(t *testing.T) {
					wantTCP := h.wantByMode[mode.name]
					sid := "sess-" + mode.name + "-" + h.name

					// 1. /runtime-config.js
					rcRec := httptest.NewRecorder()
					srv.serveHTTP(rcRec, newPublicTCPTestRequest(http.MethodGet, "/runtime-config.js", h.host, h.xfp, sid, ""))
					if rcRec.Code != http.StatusOK {
						t.Fatalf("GET /runtime-config.js status = %d, want 200", rcRec.Code)
					}
					if got := rcRec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
						t.Fatalf("/runtime-config.js X-Content-Type-Options = %q, want nosniff", got)
					}
					if h.isExternal && strings.Contains(rcRec.Body.String(), "127.0.0.1:4443") {
						t.Fatalf("/runtime-config.js leaked 127.0.0.1:4443 externally: %s", rcRec.Body.String())
					}
					cfg := extractRuntimeConfigJSON(t, rcRec.Body.String())
					tcpServerAddr, _ := cfg["TCP_SERVER_ADDR"].(string)
					if tcpServerAddr != wantTCP {
						t.Fatalf("TCP_SERVER_ADDR = %q, want %q", tcpServerAddr, wantTCP)
					}
					wantDisplay := "AcmeBroker (" + wantTCP + ")"
					if gotDisplay, _ := cfg["DISPLAY_SERVER"].(string); gotDisplay != wantDisplay {
						t.Fatalf("DISPLAY_SERVER = %q, want %q", gotDisplay, wantDisplay)
					}

					// 2. /api/tcp-client/status
					stRec := httptest.NewRecorder()
					srv.serveHTTP(stRec, newPublicTCPTestRequest(http.MethodGet, "/api/tcp-client/status", h.host, h.xfp, sid, ""))
					if stRec.Code != http.StatusOK {
						t.Fatalf("GET /api/tcp-client/status status = %d, want 200", stRec.Code)
					}
					if h.isExternal && strings.Contains(stRec.Body.String(), "127.0.0.1:4443") {
						t.Fatalf("/api/tcp-client/status leaked 127.0.0.1:4443 externally: %s", stRec.Body.String())
					}
					var stResp map[string]any
					if err := json.Unmarshal(stRec.Body.Bytes(), &stResp); err != nil {
						t.Fatalf("unmarshal status: %v", err)
					}
					statusTargetTCP, _ := stResp["target_tcp"].(string)
					if statusTargetTCP != wantTCP {
						t.Fatalf("status.target_tcp = %q, want %q", statusTargetTCP, wantTCP)
					}
					if tcpServerAddr != statusTargetTCP {
						t.Fatalf("TCP_SERVER_ADDR (%q) != status.target_tcp (%q)", tcpServerAddr, statusTargetTCP)
					}

					// 3. /api/tcp-client/switch-broker
					swBody := `{"broker_id":"acme-broker","broker_name":"AcmeBroker","tcp_addr":"198.175.124.202:4443"}`
					swRec := httptest.NewRecorder()
					srv.serveHTTP(swRec, newPublicTCPTestRequest(http.MethodPost, "/api/tcp-client/switch-broker", h.host, h.xfp, sid, swBody))
					if swRec.Code != http.StatusOK {
						t.Fatalf("POST /api/tcp-client/switch-broker status = %d, want 200", swRec.Code)
					}
					if h.isExternal && strings.Contains(swRec.Body.String(), "127.0.0.1:4443") {
						t.Fatalf("/api/tcp-client/switch-broker leaked 127.0.0.1:4443 externally: %s", swRec.Body.String())
					}
					var swResp map[string]any
					if err := json.Unmarshal(swRec.Body.Bytes(), &swResp); err != nil {
						t.Fatalf("unmarshal switch-broker: %v", err)
					}
					if got, _ := swResp["target_tcp"].(string); got != wantTCP {
						t.Fatalf("switch-broker target_tcp = %q, want %q", got, wantTCP)
					}
					if got, _ := swResp["tcp_addr"].(string); got != wantTCP {
						t.Fatalf("switch-broker tcp_addr = %q, want %q", got, wantTCP)
					}

					// 4. /health
					hlRec := httptest.NewRecorder()
					srv.serveHTTP(hlRec, newPublicTCPTestRequest(http.MethodGet, "/health", h.host, h.xfp, sid, ""))
					if hlRec.Code != http.StatusOK {
						t.Fatalf("GET /health status = %d, want 200", hlRec.Code)
					}
					if h.isExternal && strings.Contains(hlRec.Body.String(), "127.0.0.1:4443") {
						t.Fatalf("/health leaked 127.0.0.1:4443 externally: %s", hlRec.Body.String())
					}
					var hlResp map[string]any
					if err := json.Unmarshal(hlRec.Body.Bytes(), &hlResp); err != nil {
						t.Fatalf("unmarshal /health: %v", err)
					}
					if got, _ := hlResp["target_tcp"].(string); got != wantTCP {
						t.Fatalf("/health target_tcp = %q, want %q", got, wantTCP)
					}

					// 5. /api/v2/broker/servers
					bsRec := httptest.NewRecorder()
					srv.serveHTTP(bsRec, newPublicTCPTestRequest(http.MethodGet, "/api/v2/broker/servers", h.host, h.xfp, sid, ""))
					if bsRec.Code != http.StatusOK {
						t.Fatalf("GET /api/v2/broker/servers status = %d, want 200", bsRec.Code)
					}
					if h.isExternal && strings.Contains(bsRec.Body.String(), "127.0.0.1:4443") {
						t.Fatalf("/api/v2/broker/servers leaked 127.0.0.1:4443 externally: %s", bsRec.Body.String())
					}
					var servers []map[string]any
					if err := json.Unmarshal(bsRec.Body.Bytes(), &servers); err != nil || len(servers) == 0 {
						t.Fatalf("unmarshal /api/v2/broker/servers: err=%v body=%s", err, bsRec.Body.String())
					}
					wantServerTCP := wantTCP
					if mode.name == "cachedBrokers" {
						// SuperAdmin cachedBrokers already advertises the broker's public TCP address.
						wantServerTCP = "198.175.124.202:4443"
					}
					if got, _ := servers[0]["tcp_addr"].(string); got != wantServerTCP {
						t.Fatalf("/api/v2/broker/servers[0].tcp_addr = %q, want %q", got, wantServerTCP)
					}

					// Internal dial target on the link must stay loopback.
					if link.target != "127.0.0.1:4443" {
						t.Fatalf("link.target mutated to %q, must stay 127.0.0.1:4443", link.target)
					}
				})
			}
		})
	}
}

func TestPublicTCP_502ErrorSanitizesExternalLoopback(t *testing.T) {
	srv := &WebTerminalServer{
		defaultPort:   8444,
		localBrokerID: "acme-broker",
		localTarget:   "127.0.0.1:1",
		publicTCP:     "198.175.124.202:4443",
		sessionTokens: make(map[string]string),
	}
	link := srv.setDefaultBroker("acme-broker", "AcmeBroker", "127.0.0.1:1")

	extReq := newPublicTCPTestRequest(http.MethodGet, "/api/v2/instruments", "terminal.acme-broker.test", "https", "s-ext", "")
	extRec := httptest.NewRecorder()
	srv.proxyOverBinaryTCPForApp(extRec, extReq, link, "terminal", "gateway", "/api/v2/instruments")
	if extRec.Code != http.StatusBadGateway {
		t.Fatalf("external 502 status = %d, want 502", extRec.Code)
	}
	if strings.Contains(extRec.Body.String(), "127.0.0.1") {
		t.Fatalf("external 502 error leaked loopback IP: %s", extRec.Body.String())
	}
	if !strings.Contains(extRec.Body.String(), "198.175.124.202:4443") {
		t.Fatalf("external 502 error missing advertised public TCP: %s", extRec.Body.String())
	}

	locReq := newPublicTCPTestRequest(http.MethodGet, "/api/v2/instruments", "127.0.0.1:8444", "", "s-loc", "")
	locRec := httptest.NewRecorder()
	srv.proxyOverBinaryTCPForApp(locRec, locReq, link, "terminal", "gateway", "/api/v2/instruments")
	if locRec.Code != http.StatusBadGateway {
		t.Fatalf("loopback 502 status = %d, want 502", locRec.Code)
	}
	if !strings.Contains(locRec.Body.String(), "127.0.0.1:1") {
		t.Fatalf("loopback 502 error missing local target: %s", locRec.Body.String())
	}
}

func TestGetSessionOrderToken_CrossSessionIsolation(t *testing.T) {
	srv := &WebTerminalServer{
		sessionTokens: make(map[string]string),
	}
	// Even if cachedOrderAuthToken were populated, other sessions must never inherit it.
	srv.cachedOrderAuthToken.Store("stale-global-jwt")
	srv.setSessionOrderToken("session-A", "jwt-token-A")

	if got := srv.getSessionOrderToken("session-A"); got != "jwt-token-A" {
		t.Fatalf("session-A token = %q, want %q", got, "jwt-token-A")
	}
	if got := srv.getSessionOrderToken("session-B"); got != "" {
		t.Fatalf("session-B leaked token %q, want empty", got)
	}
	if got := srv.getSessionOrderToken(""); got != "" {
		t.Fatalf("empty session leaked token %q, want empty", got)
	}

	// Clearing session-A (logout) must return empty for session-A and keep session-B empty.
	srv.setSessionOrderToken("session-A", "")
	if got := srv.getSessionOrderToken("session-A"); got != "" {
		t.Fatalf("logged-out session-A returned %q, want empty", got)
	}
	if got := srv.getSessionOrderToken("session-B"); got != "" {
		t.Fatalf("session-B after logout returned %q, want empty", got)
	}
}

func TestSecurityHeaders_NosniffOnConfigScriptsAndLogos(t *testing.T) {
	srv := &WebTerminalServer{
		exeDir:        t.TempDir(),
		localUIOnly:   true,
		defaultPort:   8444,
		sessionTokens: make(map[string]string),
		distRoot: fstest.MapFS{
			"index.html":              &fstest.MapFile{Data: []byte("<!doctype html><html><body>app</body></html>")},
			"brand/terminal-icon.png": &fstest.MapFile{Data: append(append([]byte(nil), pngMagicBytes...), []byte("png")...)},
		},
	}

	paths := []string{
		"/rtx5-tcp-toolbar.js",
		"/tcp-security-drawer.js",
		"/runtime-config-validator.js",
		"/runtime-config.js",
		"/brand/terminal-icon.png",
		"/api/v1/brokers/acme-broker/logo",
	}
	for _, p := range paths {
		rec := httptest.NewRecorder()
		req := newPublicTCPTestRequest(http.MethodGet, p, "terminal.acme-broker.test", "https", "s-hdr", "")
		srv.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s status = %d, want 200", p, rec.Code)
		}
		if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Fatalf("GET %s X-Content-Type-Options = %q, want nosniff", p, got)
		}
	}
}

func TestStatusDynamicManagerVaultLoginAndServerHandle(t *testing.T) {
	liveMux := newTestLiveMuxSession(t)

	brokers := []struct {
		name           string
		brokerID       string
		cachedID       string
		cachedName     string
		publicTCP      string
		linkName       string
		wantHandle     string
		wantBrokerID   string
	}{
		{
			name:         "Alpha_Prime",
			brokerID:     "alpha-prime",
			cachedID:     "alpha-prime",
			cachedName:   "Alpha_Prime",
			publicTCP:    "198.51.100.11:4443",
			linkName:     "Alpha_Prime",
			wantHandle:   "Alpha_Prime",
			wantBrokerID: "alpha-prime",
		},
		{
			name:         "Delta_Markets_dynamic_metadata",
			brokerID:     "delta-markets",
			cachedID:     "Delta-Markets",
			cachedName:   "Delta_Markets",
			publicTCP:    "203.0.113.22:4443",
			linkName:     "Old_Fallback_Name",
			wantHandle:   "Delta_Markets",
			wantBrokerID: "Delta-Markets",
		},
	}

	for _, tc := range brokers {
		t.Run(tc.name, func(t *testing.T) {
			srv := &WebTerminalServer{
				defaultPort:   8444,
				localBrokerID: tc.brokerID,
				localTarget:   "127.0.0.1:4443",
				cachedBrokers: []DiscoveredBroker{
					{
						BrokerID:   tc.cachedID,
						BrokerName: tc.cachedName,
						TCPAddr:    tc.publicTCP,
						Online:     true,
					},
				},
				sessionTokens: make(map[string]string),
			}
			link := srv.setDefaultBroker(tc.brokerID, tc.linkName, "127.0.0.1:4443")
			if link == nil {
				t.Fatal("default broker link not created")
			}
			link.mu.Lock()
			link.activeMux = liveMux
			link.managerMux = liveMux
			link.mu.Unlock()

			// Manager/terminal status emits dynamic vault_server_handle and manager_vault_login=true.
			rec := httptest.NewRecorder()
			req := newPublicTCPTestRequest(http.MethodGet, "/api/tcp-client/status", "manager.portal.test", "https", "s-mgr-"+tc.name, "")
			srv.serveHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("GET /api/tcp-client/status status = %d, want 200", rec.Code)
			}
			var st map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
				t.Fatalf("unmarshal status: %v", err)
			}
			if got, _ := st["manager_vault_login"].(bool); !got {
				t.Fatalf("manager_vault_login = %v, want true (status=%v)", st["manager_vault_login"], st)
			}
			if got, _ := st["vault_server_handle"].(string); got != tc.wantHandle {
				t.Fatalf("vault_server_handle = %q, want %q", got, tc.wantHandle)
			}
			if got, _ := st["broker_id"].(string); got != tc.wantBrokerID {
				t.Fatalf("broker_id = %q, want %q", got, tc.wantBrokerID)
			}
			if got, _ := st["target_tcp"].(string); got != tc.publicTCP {
				t.Fatalf("target_tcp = %q, want %q", got, tc.publicTCP)
			}

			// SuperAdmin appKind must emit manager_vault_login=false and vault_server_handle="".
			saRec := httptest.NewRecorder()
			saReq := newPublicTCPTestRequest(http.MethodGet, "/api/tcp-client/status", "superadmin.portal.test", "https", "s-sa-"+tc.name, "")
			srv.serveHTTP(saRec, saReq)
			if saRec.Code != http.StatusOK {
				t.Fatalf("superadmin GET /api/tcp-client/status status = %d, want 200", saRec.Code)
			}
			var saSt map[string]any
			if err := json.Unmarshal(saRec.Body.Bytes(), &saSt); err != nil {
				t.Fatalf("unmarshal superadmin status: %v", err)
			}
			if got, ok := saSt["manager_vault_login"].(bool); !ok || got {
				t.Fatalf("superadmin manager_vault_login = %v (ok=%v), want false", saSt["manager_vault_login"], ok)
			}
			if got, ok := saSt["vault_server_handle"].(string); !ok || got != "" {
				t.Fatalf("superadmin vault_server_handle = %q (ok=%v), want empty string", got, ok)
			}
		})
	}
}

type capturedUpstreamReq struct {
	method string
	path   string
	header http.Header
	body   []byte
}

func startMockManagerMuxListener(t *testing.T, upstreamHandler http.Handler) (
	muxAddr string,
	upstreamHits func() []capturedUpstreamReq,
	peerRoles func() []uint8,
	resolvedTargets func() [][2]string,
) {
	t.Helper()

	var (
		mu       sync.Mutex
		hits     []capturedUpstreamReq
		roles    []uint8
		targets  [][2]string
		sessions []*rtx5tcp.MuxSession
	)

	upstreamTS := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		hits = append(hits, capturedUpstreamReq{
			method: r.Method,
			path:   r.URL.Path,
			header: r.Header.Clone(),
			body:   body,
		})
		mu.Unlock()
		r.Body = io.NopCloser(bytes.NewReader(body))
		upstreamHandler.ServeHTTP(w, r)
	}))

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		upstreamTS.Close()
		t.Fatalf("listen mock rtx5tcp mux: %v", err)
	}

	go func() {
		for {
			conn, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			go func(c net.Conn) {
				tc, terr := rtx5tcp.AcceptTunnel(c, 3*time.Second)
				if terr != nil {
					_ = c.Close()
					return
				}
				mu.Lock()
				roles = append(roles, tc.PeerRole())
				mu.Unlock()
				sess := rtx5tcp.NewMuxSession(tc, true, func(svc, pq string) (string, string, error) {
					mu.Lock()
					targets = append(targets, [2]string{svc, pq})
					mu.Unlock()
					return upstreamTS.URL, upstreamTS.URL, nil
				}, nil)
				mu.Lock()
				sessions = append(sessions, sess)
				mu.Unlock()
				_ = sess.ServeLoop()
			}(conn)
		}
	}()

	t.Cleanup(func() {
		_ = ln.Close()
		mu.Lock()
		cp := append([]*rtx5tcp.MuxSession(nil), sessions...)
		mu.Unlock()
		for _, s := range cp {
			_ = s.Close()
		}
		upstreamTS.Close()
	})

	return ln.Addr().String(),
		func() []capturedUpstreamReq {
			mu.Lock()
			defer mu.Unlock()
			out := make([]capturedUpstreamReq, len(hits))
			copy(out, hits)
			return out
		},
		func() []uint8 {
			mu.Lock()
			defer mu.Unlock()
			out := make([]uint8, len(roles))
			copy(out, roles)
			return out
		},
		func() [][2]string {
			mu.Lock()
			defer mu.Unlock()
			out := make([][2]string, len(targets))
			copy(out, targets)
			return out
		}
}

func TestManagerVaultLoginRouteAndTypedHeaderVerification(t *testing.T) {
	var upstreamStatus atomic.Int32
	upstreamStatus.Store(http.StatusOK)

	muxAddr, upstreamHits, peerRoles, resolvedTargets := startMockManagerMuxListener(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		code := int(upstreamStatus.Load())
		w.Header().Set("Content-Type", "application/json")
		// Even if an upstream sets X-RTX5-Login-Target on non-2xx, the proxy must not leak "verified".
		w.Header().Set("X-RTX5-Login-Target", "upstream-spoof")
		w.WriteHeader(code)
		if code >= 200 && code < 300 {
			_, _ = w.Write([]byte(`{"token":"mgr-jwt-ok"}`))
		} else {
			_, _ = w.Write([]byte(`{"error":"invalid credentials"}`))
		}
	}))

	const (
		brokerID    = "Alpha-Prime"
		vaultHandle = "Alpha_Prime"
		publicTCP   = "198.51.100.11:4443"
	)

	srv := &WebTerminalServer{
		defaultPort:   8444,
		localBrokerID: "alpha-prime",
		localTarget:   muxAddr,
		cachedBrokers: []DiscoveredBroker{
			{
				BrokerID:   brokerID,
				BrokerName: vaultHandle,
				TCPAddr:    publicTCP,
				Online:     true,
			},
		},
		sessionTokens: make(map[string]string),
	}
	defLink := srv.setDefaultBroker("alpha-prime", vaultHandle, muxAddr)
	if defLink == nil {
		t.Fatal("default broker link not created")
	}
	t.Cleanup(func() {
		defLink.closeAll()
	})

	encodeTuple := func(parts ...string) string {
		b, _ := json.Marshal(parts)
		return url.PathEscape(string(b))
	}
	validTuple := encodeTuple(brokerID, vaultHandle, publicTCP)
	validBody := `{"login":9003,"password":"secret-value","server":"` + vaultHandle + `"}`

	t.Run("405 on non-POST", func(t *testing.T) {
		for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
			req := newPublicTCPTestRequest(method, "/__rtx5_manager_vault_login", "manager.alpha.test:8444", "https", "s-405", "")
			req.Header.Set("X-RTX5-Login-Target", validTuple)
			rec := httptest.NewRecorder()
			srv.serveHTTP(rec, req)
			if rec.Code != http.StatusMethodNotAllowed {
				t.Fatalf("%s /__rtx5_manager_vault_login status = %d, want 405", method, rec.Code)
			}
		}
		if len(upstreamHits()) != 0 {
			t.Fatalf("non-POST hit upstream %d times, want 0", len(upstreamHits()))
		}
	})

	t.Run("412 cases do not forward body upstream", func(t *testing.T) {
		oversizedBody := `{"login":9003,"server":"` + vaultHandle + `","pad":"` + strings.Repeat("a", 64<<10) + `"}`
		cases := []struct {
			name    string
			host    string
			headers []string
			omitHdr bool
			body    string
		}{
			{name: "missing_header", host: "manager.alpha.test:8444", omitHdr: true, body: validBody},
			{name: "multi_value_header", host: "manager.alpha.test:8444", headers: []string{validTuple, validTuple}, body: validBody},
			{name: "invalid_url_escape", host: "manager.alpha.test:8444", headers: []string{"%ZZ"}, body: validBody},
			{name: "invalid_json", host: "manager.alpha.test:8444", headers: []string{url.PathEscape("not-json")}, body: validBody},
			{name: "wrong_tuple_len", host: "manager.alpha.test:8444", headers: []string{encodeTuple(brokerID, vaultHandle)}, body: validBody},
			{name: "wrong_broker_id", host: "manager.alpha.test:8444", headers: []string{encodeTuple("wrong-broker", vaultHandle, publicTCP)}, body: validBody},
			{name: "wrong_server_handle", host: "manager.alpha.test:8444", headers: []string{encodeTuple(brokerID, "Wrong_Handle", publicTCP)}, body: validBody},
			{name: "wrong_target_tcp", host: "manager.alpha.test:8444", headers: []string{encodeTuple(brokerID, vaultHandle, "198.51.100.99:4443")}, body: validBody},
			{name: "mismatched_body_server", host: "manager.alpha.test:8444", headers: []string{validTuple}, body: `{"login":9003,"password":"p","server":"Other_Server"}`},
			{name: "oversized_body", host: "manager.alpha.test:8444", headers: []string{validTuple}, body: oversizedBody},
			{name: "superadmin_appkind", host: "superadmin.alpha.test:8444", headers: []string{validTuple}, body: validBody},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				req := newPublicTCPTestRequest(http.MethodPost, "/__rtx5_manager_vault_login", tc.host, "https", "s-412-"+tc.name, tc.body)
				if !tc.omitHdr {
					for _, hv := range tc.headers {
						req.Header.Add("X-RTX5-Login-Target", hv)
					}
				}
				rec := httptest.NewRecorder()
				srv.serveHTTP(rec, req)
				if rec.Code != http.StatusPreconditionFailed {
					t.Fatalf("status = %d, want 412 (body=%s)", rec.Code, rec.Body.String())
				}
				if got := rec.Header().Get("X-RTX5-Login-Target"); got != "" {
					t.Fatalf("412 response unexpectedly had X-RTX5-Login-Target=%q", got)
				}
			})
		}
		if len(upstreamHits()) != 0 {
			t.Fatalf("412 requests leaked %d request(s) upstream", len(upstreamHits()))
		}
	})

	t.Run("200 valid match over real in-process mock rtx5tcp mux listener", func(t *testing.T) {
		upstreamStatus.Store(http.StatusOK)
		beforeHits := len(upstreamHits())

		// Use a non-manager Host ("terminal.alpha.test:8444") to prove appKind is normalized to "manager".
		req := newPublicTCPTestRequest(http.MethodPost, "/__rtx5_manager_vault_login", "terminal.alpha.test:8444", "https", "s-200", validBody)
		req.Header.Set("X-RTX5-Login-Target", validTuple)
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("X-RTX5-Login-Target"); got != "verified" {
			t.Fatalf("X-RTX5-Login-Target = %q, want verified", got)
		}

		hits := upstreamHits()
		if len(hits) != beforeHits+1 {
			t.Fatalf("upstream hit count = %d, want %d", len(hits), beforeHits+1)
		}
		last := hits[len(hits)-1]
		if last.method != http.MethodPost {
			t.Fatalf("upstream method = %q, want POST", last.method)
		}
		if last.path != "/api/v1/manager/auth/login" {
			t.Fatalf("upstream path = %q, want /api/v1/manager/auth/login", last.path)
		}
		if string(last.body) != validBody {
			t.Fatalf("upstream body = %q, want %q", string(last.body), validBody)
		}
		if vals := last.header.Values("X-RTX5-Login-Target"); len(vals) != 0 {
			t.Fatalf("X-RTX5-Login-Target leaked upstream: %v", vals)
		}

		targets := resolvedTargets()
		if len(targets) == 0 || targets[len(targets)-1] != [2]string{"manager", "/api/v1/manager/auth/login"} {
			t.Fatalf("resolved mux target = %v, want [manager /api/v1/manager/auth/login]", targets)
		}
		roles := peerRoles()
		if len(roles) == 0 || roles[len(roles)-1] != rtx5tcp.RoleBrokerManagerClient {
			t.Fatalf("dialed tunnel peer role = %v, want RoleBrokerManagerClient (%d)", roles, rtx5tcp.RoleBrokerManagerClient)
		}
	})

	t.Run("non-2xx upstream response (401) does not return X-RTX5-Login-Target verified", func(t *testing.T) {
		upstreamStatus.Store(http.StatusUnauthorized)
		beforeHits := len(upstreamHits())

		req := newPublicTCPTestRequest(http.MethodPost, "/__rtx5_manager_vault_login", "manager.alpha.test:8444", "https", "s-401", validBody)
		req.Header.Set("X-RTX5-Login-Target", validTuple)
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, req)

		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("status = %d, want 401 (body=%s)", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("X-RTX5-Login-Target"); got != "" {
			t.Fatalf("401 response returned X-RTX5-Login-Target=%q, must be stripped", got)
		}
		if len(upstreamHits()) != beforeHits+1 {
			t.Fatalf("expected 1 upstream hit for valid 401 request, got %d", len(upstreamHits())-beforeHits)
		}
	})

	t.Run("typed POST /api/v1/manager/auth/login verifies X-RTX5-Login-Target", func(t *testing.T) {
		upstreamStatus.Store(http.StatusOK)
		beforeHits := len(upstreamHits())

		// Mismatched header returns 412 without hitting upstream.
		badReq := newPublicTCPTestRequest(http.MethodPost, "/api/v1/manager/auth/login", "manager.alpha.test:8444", "https", "s-typed-bad", validBody)
		badReq.Header.Set("X-RTX5-Login-Target", encodeTuple(brokerID, vaultHandle, "198.51.100.99:4443"))
		badRec := httptest.NewRecorder()
		srv.serveHTTP(badRec, badReq)
		if badRec.Code != http.StatusPreconditionFailed {
			t.Fatalf("typed mismatch status = %d, want 412", badRec.Code)
		}
		if got := badRec.Header().Get("X-RTX5-Login-Target"); got != "" {
			t.Fatalf("typed mismatch returned X-RTX5-Login-Target=%q", got)
		}
		if len(upstreamHits()) != beforeHits {
			t.Fatalf("typed mismatch hit upstream (%d hits)", len(upstreamHits())-beforeHits)
		}

		// Valid header echoes X-RTX5-Login-Target: verified on 200 and strips header upstream.
		okReq := newPublicTCPTestRequest(http.MethodPost, "/api/v1/manager/auth/login", "manager.alpha.test:8444", "https", "s-typed-ok", validBody)
		okReq.Header.Set("X-RTX5-Login-Target", validTuple)
		okRec := httptest.NewRecorder()
		srv.serveHTTP(okRec, okReq)
		if okRec.Code != http.StatusOK {
			t.Fatalf("typed valid status = %d, want 200 (body=%s)", okRec.Code, okRec.Body.String())
		}
		if got := okRec.Header().Get("X-RTX5-Login-Target"); got != "verified" {
			t.Fatalf("typed valid X-RTX5-Login-Target = %q, want verified", got)
		}
		hits := upstreamHits()
		if len(hits) != beforeHits+1 {
			t.Fatalf("typed valid upstream hits = %d, want 1", len(hits)-beforeHits)
		}
		if vals := hits[len(hits)-1].header.Values("X-RTX5-Login-Target"); len(vals) != 0 {
			t.Fatalf("typed valid leaked X-RTX5-Login-Target upstream: %v", vals)
		}
	})
}

func TestSessionCookieSecureFlagByTransport(t *testing.T) {
	liveMux := newTestLiveMuxSession(t)
	srv := &WebTerminalServer{
		defaultPort:   8444,
		localBrokerID: "alpha-prime",
		localTarget:   "127.0.0.1:4443",
		sessionTokens: make(map[string]string),
	}
	link := srv.setDefaultBroker("alpha-prime", "Alpha_Prime", "127.0.0.1:4443")
	link.mu.Lock()
	link.activeMux = liveMux
	link.mu.Unlock()

	cases := []struct {
		name       string
		useTLS     bool
		hdrName    string
		hdrVal     string
		wantSecure bool
	}{
		{name: "direct_tls", useTLS: true, wantSecure: true},
		{name: "x_forwarded_proto_https", hdrName: "X-Forwarded-Proto", hdrVal: "https", wantSecure: true},
		{name: "forwarded_proto_https", hdrName: "Forwarded", hdrVal: "for=198.51.100.1;proto=https;host=terminal.alpha.test", wantSecure: true},
		{name: "x_forwarded_ssl_on", hdrName: "X-Forwarded-Ssl", hdrVal: "on", wantSecure: true},
		{name: "plain_http", wantSecure: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://terminal.alpha.test:8444/api/tcp-client/status", nil)
			if tc.useTLS {
				req.TLS = &tls.ConnectionState{}
			}
			if tc.hdrName != "" {
				req.Header.Set(tc.hdrName, tc.hdrVal)
			}
			rec := httptest.NewRecorder()
			srv.serveHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", rec.Code)
			}
			var sidCookie *http.Cookie
			for _, ck := range rec.Result().Cookies() {
				if ck.Name == "rtx5_wt_sid" {
					sidCookie = ck
					break
				}
			}
			if sidCookie == nil {
				t.Fatal("missing rtx5_wt_sid cookie")
			}
			if sidCookie.Secure != tc.wantSecure {
				t.Fatalf("rtx5_wt_sid Secure = %t, want %t", sidCookie.Secure, tc.wantSecure)
			}
			if !sidCookie.HttpOnly || sidCookie.SameSite != http.SameSiteLaxMode {
				t.Fatalf("unexpected cookie attributes: HttpOnly=%t SameSite=%v", sidCookie.HttpOnly, sidCookie.SameSite)
			}
		})
	}
}
