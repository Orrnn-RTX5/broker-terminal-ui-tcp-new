package main

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

// Targets that refuse at once, so no test dials a real access server on this machine.
const (
	testLocalTarget  = "127.0.0.1:1" // the broker on this host (loopback)
	testRemoteTarget = "127.0.0.2:1" // another broker (not the 127.0.0.1 loopback prefix)
)

func newPerSessionTestServer(t *testing.T) *WebTerminalServer {
	t.Helper()
	srv := &WebTerminalServer{
		localBrokerID: "yo4x",
		localTarget:   testLocalTarget,
		sessionTokens: make(map[string]string),
	}
	if srv.setDefaultBroker("yo4x", "yo4x", testLocalTarget) == nil {
		t.Fatal("default broker link was not created")
	}
	return srv
}

func doJSON(t *testing.T, srv *WebTerminalServer, method, path, sid, body string) (int, map[string]any) {
	t.Helper()
	targetURL := path
	if strings.HasPrefix(targetURL, "/") {
		targetURL = "http://127.0.0.1:8443" + targetURL
	}
	var req *http.Request
	if body != "" {
		req = httptest.NewRequest(method, targetURL, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
	} else {
		req = httptest.NewRequest(method, targetURL, nil)
	}
	if sid != "" {
		req.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: sid})
	}
	rec := httptest.NewRecorder()
	srv.serveHTTP(rec, req)
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func statusBroker(t *testing.T, srv *WebTerminalServer, sid string) (string, string) {
	t.Helper()
	code, st := doJSON(t, srv, http.MethodGet, "/api/tcp-client/status", sid, "")
	if code != http.StatusOK {
		t.Fatalf("status for session %q: HTTP %d", sid, code)
	}
	id, _ := st["broker_id"].(string)
	target, _ := st["target_tcp"].(string)
	return id, target
}

// The incident of 2026-11-14: a Tradex login on the yo4x web server moved every page,
// including the yo4x Admin, to Tradex. A switch must move only the session that asked.
func TestSwitchBrokerMovesOnlyTheCallingSession(t *testing.T) {
	srv := newPerSessionTestServer(t)

	code, resp := doJSON(t, srv, http.MethodPost, "/api/tcp-client/switch-broker", "session-terminal",
		`{"broker_id":"tradex","broker_name":"Tradex","tcp_addr":"`+testRemoteTarget+`"}`)
	if code != http.StatusOK || resp["broker_id"] != "tradex" || resp["target_tcp"] != testRemoteTarget {
		t.Fatalf("switch answer = HTTP %d %v, want tradex at %s", code, resp, testRemoteTarget)
	}

	if id, target := statusBroker(t, srv, "session-terminal"); id != "tradex" || target != testRemoteTarget {
		t.Fatalf("switched session sees %s at %s, want tradex at %s", id, target, testRemoteTarget)
	}
	if id, target := statusBroker(t, srv, "session-admin"); id != "yo4x" || target != testLocalTarget {
		t.Fatalf("other session sees %s at %s, want yo4x at %s (it must not follow the switch)", id, target, testLocalTarget)
	}
	if id, _ := statusBroker(t, srv, ""); id != "yo4x" {
		t.Fatalf("a new page sees %s, want the server's own broker yo4x", id)
	}

	// The runtime config each page loads names its own broker too.
	for sid, want := range map[string]string{"session-terminal": `"BROKER_ID":"tradex"`, "session-admin": `"BROKER_ID":"yo4x"`} {
		req := httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil)
		req.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: sid})
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, req)
		if !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("runtime config for %s lacks %s: %s", sid, want, rec.Body.String())
		}
	}
}

func TestSwitchBackToTheLocalBrokerUsesTheLoopbackTarget(t *testing.T) {
	srv := newPerSessionTestServer(t)
	doJSON(t, srv, http.MethodPost, "/api/tcp-client/switch-broker", "s1",
		`{"broker_id":"tradex","tcp_addr":"`+testRemoteTarget+`"}`)
	// The directory lists this host's broker by its public address; the session must still use loopback.
	code, resp := doJSON(t, srv, http.MethodPost, "/api/tcp-client/switch-broker", "s1",
		`{"broker_id":"YO4X","tcp_addr":"185.126.217.108:4443"}`)
	if code != http.StatusOK || resp["target_tcp"] != testLocalTarget {
		t.Fatalf("switch back = HTTP %d %v, want target %s", code, resp, testLocalTarget)
	}
	if l := srv.linkForSession("s1"); l == nil || !l.local || l != srv.defaultLink() {
		t.Fatalf("session s1 link = %+v, want the local default link", l)
	}
}

func TestSwitchToUnknownBrokerFailsAndKeepsTheSession(t *testing.T) {
	srv := newPerSessionTestServer(t)
	code, resp := doJSON(t, srv, http.MethodPost, "/api/tcp-client/switch-broker", "s1", `{"broker_id":"nobody"}`)
	if code != http.StatusBadRequest || resp["ok"] != false {
		t.Fatalf("unknown broker switch = HTTP %d %v, want 400 ok=false", code, resp)
	}
	if id, _ := statusBroker(t, srv, "s1"); id != "yo4x" {
		t.Fatalf("session after failed switch sees %s, want yo4x", id)
	}
}

func TestEachBrokerHasItsOwnMarketHub(t *testing.T) {
	srv := newPerSessionTestServer(t)
	doJSON(t, srv, http.MethodPost, "/api/tcp-client/switch-broker", "tradex-page",
		`{"broker_id":"tradex","tcp_addr":"`+testRemoteTarget+`"}`)
	tradexLink, yo4xLink := srv.linkForSession("tradex-page"), srv.linkForSession("yo4x-page")
	if tradexLink == nil || yo4xLink == nil || tradexLink == yo4xLink || tradexLink.binHub == yo4xLink.binHub {
		t.Fatalf("pages share a link or hub: tradex=%p yo4x=%p", tradexLink, yo4xLink)
	}

	depth := rtx5tcp.EncodeBinaryDepthBatch([]rtx5tcp.BinaryDepth{{
		Symbol:      "BTCUSD",
		TimestampMs: time.Now().UnixMilli(),
		Bids:        []rtx5tcp.BinaryDepthLevel{{Price: 100000, Volume: 1}},
		Asks:        []rtx5tcp.BinaryDepthLevel{{Price: 100001, Volume: 1}},
	}})
	tradexLink.binHub.handleControlFrame(rtx5tcp.FrameBinaryDepthBatch, depth)

	for sid, want := range map[string]bool{"tradex-page": true, "yo4x-page": false} {
		req := httptest.NewRequest(http.MethodGet, "/api/v2/depth/BTCUSD", nil)
		req.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: sid})
		if got := srv.tryServeCachedDepthSnapshot(httptest.NewRecorder(), req); got != want {
			t.Fatalf("%s sees Tradex depth = %v, want %v", sid, got, want)
		}
	}
}

func TestOrdersOfARemoteBrokerNeverUseTheLocalGatewayPool(t *testing.T) {
	prevGW := rtx5tcp.GetDefaultBinaryOrderGatewayAddr()
	t.Cleanup(func() { rtx5tcp.SetDefaultBinaryOrderGatewayAddr(prevGW) })
	gwAddr, lastPayload, _, closeGW := startCapturingRTOGateway(t)
	defer closeGW()
	rtx5tcp.SetDefaultBinaryOrderGatewayAddr(gwAddr)

	srv := newPerSessionTestServer(t)
	remote := srv.switchSessionBroker("tradex-page", "tradex", "Tradex", testRemoteTarget)
	if remote == nil || remote.local {
		t.Fatalf("remote link = %+v, want a non-local link", remote)
	}
	payload := rtx5tcp.EncodeBinaryOrderFastReq(rtx5tcp.BinaryOrderFastReq{
		Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
		Side:          rtx5tcp.BinaryOrderSideBuy,
		AccountLogin:  9001,
		Volume:        0.01,
		Symbol:        rtx5tcp.PackBinarySymbol("BTCUSD"),
		ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-remote-1"),
		AuthToken:     "tradex-token",
	})
	if _, err := srv.executeBinaryOrderPayload(remote, payload, time.Second); err == nil {
		t.Fatal("order for an unreachable remote broker succeeded")
	}
	if got := lastPayload(); len(got) != 0 {
		t.Fatalf("a Tradex order reached this host's gateway pool: %x", got)
	}
	if _, err := srv.executeBinaryOrderPayload(nil, payload, time.Second); err != errNoBrokerTarget {
		t.Fatalf("order without a broker: err = %v, want errNoBrokerTarget", err)
	}
}

func TestPruneIdleKeepsDefaultAndSessionChoices(t *testing.T) {
	srv := newPerSessionTestServer(t)
	chosen := srv.switchSessionBroker("s1", "tradex", "Tradex", testRemoteTarget)
	unused := srv.ensureLink("other", "Other", "127.0.0.3:1")
	if chosen == nil || unused == nil {
		t.Fatal("links were not created")
	}
	later := time.Now().Add(linkIdleTimeout + time.Minute)
	srv.pruneIdle(later)

	srv.linksMu.RLock()
	_, hasChosen := srv.links["tradex"]
	_, hasUnused := srv.links["other"]
	_, hasDefault := srv.links[srv.defaultLinkKey]
	srv.linksMu.RUnlock()
	if !hasDefault || !hasChosen || hasUnused {
		t.Fatalf("after prune: default=%v chosen=%v unused=%v, want true true false", hasDefault, hasChosen, hasUnused)
	}
	if l := srv.linkForSession("s1"); l != chosen {
		t.Fatalf("session s1 lost its broker after prune: %+v", l)
	}

	srv.pruneIdle(time.Now().Add(sessionBindingTTL + time.Hour))
	if l := srv.linkForSession("s1"); l != srv.defaultLink() {
		t.Fatalf("expired session choice still used: %+v", l)
	}
}

func TestSessionKeyIsStableWithinOneRequest(t *testing.T) {
	srv := newPerSessionTestServer(t)
	req := httptest.NewRequest(http.MethodPost, "/api/tcp-client/switch-broker",
		strings.NewReader(`{"broker_id":"tradex","tcp_addr":"`+testRemoteTarget+`"}`))
	rec := httptest.NewRecorder()
	srv.serveHTTP(rec, req) // no cookie: the server issues one
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != "rtx5_wt_sid" {
		t.Fatalf("want exactly one session cookie, got %v", cookies)
	}
	if id, _ := statusBroker(t, srv, cookies[0].Value); id != "tradex" {
		t.Fatalf("the issued cookie's session sees %s, want tradex", id)
	}
}

func TestCookielessXBrokerIDRoutingAndCanonicalID(t *testing.T) {
	srv := &WebTerminalServer{
		sessionTokens: make(map[string]string),
		cachedBrokers: []DiscoveredBroker{
			{BrokerID: "9010", BrokerName: "Delta", TCPAddr: "194.110.169.111:4443", Online: true},
			{BrokerID: "orrnn", BrokerName: "Orrnn", TCPAddr: "51.195.188.172:4443", Online: true},
		},
	}
	def := srv.setDefaultBroker("legacy-alias", "Legacy", "51.195.188.172:4443")
	if got := srv.canonicalBrokerIDForLink(def); got != "orrnn" {
		t.Fatalf("canonicalBrokerIDForLink(def) = %q, want %q", got, "orrnn")
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v2/instruments", nil)
	req.Header.Set("X-Broker-ID", "9010")
	chosen := srv.linkForRequest(req)
	if chosen == nil || chosen == def || chosen.id != "9010" || chosen.target != "194.110.169.111:4443" {
		t.Fatalf("cookieless request with X-Broker-ID: 9010 resolved to %+v, want 9010 at 194.110.169.111:4443", chosen)
	}
}

func TestTerminalProxyRejectsCredentialsBoundToThePreviousBroker(t *testing.T) {
	srv := &WebTerminalServer{}
	srv.setDefaultBroker("broker-one", "First broker", testLocalTarget)
	if srv.switchSessionBroker("terminal-page", "broker-two", "Second broker", testRemoteTarget) == nil {
		t.Fatal("could not move the browser session to the second broker")
	}
	for _, path := range []string{"/api/v2/auth/login", "/api/v2/auth/refresh", "/api/v2/orders"} {
		t.Run(path, func(t *testing.T) {
			body := strings.NewReader(`{"fixture":"should stay unread"}`)
			initialLength := body.Len()
			req := httptest.NewRequest(http.MethodPost, path, body)
			req.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: "terminal-page"})
			req.Header.Set("Authorization", "Bearer fixture")
			req.Header.Set(expectedBrokerHeader, "broker-one")
			req.Header.Set(expectedTCPHeader, testLocalTarget)
			rec := httptest.NewRecorder()
			srv.serveHTTP(rec, req)
			if rec.Code != http.StatusConflict || body.Len() != initialLength {
				t.Fatalf("stale request status = %d, read %d bytes", rec.Code, initialLength-body.Len())
			}
		})
	}
}

func TestTerminalRouteBindingRequiresAnExactCompletePair(t *testing.T) {
	srv := &WebTerminalServer{cachedBrokers: []DiscoveredBroker{{BrokerID: "broker-one", TCPAddr: testRemoteTarget}}}
	link := srv.setDefaultBroker("legacy-alias", "First broker", testRemoteTarget)
	for _, test := range []struct {
		name           string
		brokers, addrs []string
		want           bool
	}{
		{name: "older client", want: true},
		{name: "linked broker ID", brokers: []string{"legacy-alias"}, addrs: []string{testRemoteTarget}, want: true},
		{name: "canonical broker ID", brokers: []string{"broker-one"}, addrs: []string{testRemoteTarget}, want: true},
		{name: "wrong case", brokers: []string{"BROKER-ONE"}, addrs: []string{testRemoteTarget}},
		{name: "old address", brokers: []string{"broker-one"}, addrs: []string{testLocalTarget}},
		{name: "missing address", brokers: []string{"broker-one"}},
		{name: "missing broker ID", addrs: []string{testRemoteTarget}},
		{name: "empty pair", brokers: []string{""}, addrs: []string{""}},
		{name: "ambiguous broker ID", brokers: []string{"broker-one", "legacy-alias"}, addrs: []string{testRemoteTarget}},
	} {
		t.Run(test.name, func(t *testing.T) {
			headers := make(http.Header)
			for _, broker := range test.brokers {
				headers.Add(expectedBrokerHeader, broker)
			}
			for _, addr := range test.addrs {
				headers.Add(expectedTCPHeader, addr)
			}
			if got := srv.matchesTerminalRoute(headers, link); got != test.want {
				t.Fatalf("binding match = %t, want %t", got, test.want)
			}
		})
	}
}

func TestCookielessRoutingRefreshesMovedBrokerTargetAndPreservesSharedTargetBrokerID(t *testing.T) {
	srv := &WebTerminalServer{
		sessionTokens: make(map[string]string),
		cachedBrokers: []DiscoveredBroker{
			{BrokerID: "alpha", BrokerName: "Alpha", TCPAddr: "185.126.217.108:4443", Online: true},
			{BrokerID: "Orrnn", BrokerName: "Orrnn", TCPAddr: "185.126.217.108:4443", Online: true},
		},
	}
	// Startup default had an older TCP address and lowercase broker ID.
	srv.setDefaultBroker("orrnn", "Orrnn", "51.195.188.172:4443")

	req := httptest.NewRequest(http.MethodPost, "/api/v2/auth/login", nil)
	req.Header.Set("X-Broker-ID", "Orrnn")
	req.Header.Set(expectedBrokerHeader, "Orrnn")
	req.Header.Set(expectedTCPHeader, "185.126.217.108:4443")

	chosen := srv.linkForRequest(req)
	if chosen == nil || chosen.target != "185.126.217.108:4443" {
		t.Fatalf("cookieless request resolved to %+v, want target 185.126.217.108:4443", chosen)
	}
	if !srv.matchesTerminalRoute(req.Header, chosen) {
		t.Fatalf("matchesTerminalRoute returned false for refreshed link %+v", chosen)
	}
	if got := srv.canonicalBrokerIDForLink(chosen); got != "Orrnn" {
		t.Fatalf("canonicalBrokerIDForLink(chosen) = %q, want %q (must not be hijacked by alpha on shared TCP target)", got, "Orrnn")
	}
}

func TestSwitchBrokerReturnsCanonicalBrokerIDCasing(t *testing.T) {
	srv := &WebTerminalServer{
		sessionTokens: make(map[string]string),
		cachedBrokers: []DiscoveredBroker{
			{BrokerID: "Orrnn", BrokerName: "Orrnn", TCPAddr: testRemoteTarget, Online: true},
		},
	}
	srv.setDefaultBroker("orrnn", "Orrnn", testRemoteTarget)

	req := httptest.NewRequest(http.MethodPost, "/api/tcp-client/switch-broker",
		strings.NewReader(`{"broker_id":"Orrnn","broker_name":"Orrnn","tcp_addr":"`+testRemoteTarget+`"}`))
	rec := httptest.NewRecorder()
	srv.serveHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("switch-broker status = %d, want 200", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"broker_id":"Orrnn"`) {
		t.Fatalf("switch-broker body = %s, want canonical broker_id Orrnn", rec.Body.String())
	}
}

func TestIsLoopbackTargetAndHost(t *testing.T) {
	for _, tc := range []struct {
		target string
		want   bool
	}{
		{target: "127.0.0.1:4443", want: true},
		{target: "[::1]:4443", want: true},
		{target: "LOCALHOST:4443", want: true},
		{target: "localhost:1", want: true},
		{target: "127.0.0.2:1", want: false},
		{target: "127.0.0.1", want: false},
		{target: "127.0.0.1:", want: false},
		{target: "example.com:4443", want: false},
	} {
		if got := isLoopbackTarget(tc.target); got != tc.want {
			t.Fatalf("isLoopbackTarget(%q) = %t, want %t", tc.target, got, tc.want)
		}
	}

	for _, tc := range []struct {
		host string
		want bool
	}{
		{host: "localhost", want: true},
		{host: "LOCALHOST", want: true},
		{host: "app.localhost", want: true},
		{host: "127.0.0.1", want: true},
		{host: "::1", want: true},
		{host: "[::1]", want: true},
		{host: "127.0.0.2", want: false},
		{host: ".localhost", want: false},
		{host: "evil.example", want: false},
	} {
		if got := isLoopbackHost(tc.host); got != tc.want {
			t.Fatalf("isLoopbackHost(%q) = %t, want %t", tc.host, got, tc.want)
		}
	}
}

func TestCanonicalBrokerIDForLocalLoopbackLink(t *testing.T) {
	cachedBrokers := []DiscoveredBroker{
		{BrokerID: "alpha", BrokerName: "Alpha", TCPAddr: "185.126.217.108:4443", Online: true},
		{BrokerID: "Broker-One", BrokerName: "BrokerOne", TCPAddr: "185.126.217.108:4443", Online: true},
	}
	srv := &WebTerminalServer{
		localBrokerID: "broker-one",
		localTarget:   "127.0.0.1:4443",
		cachedBrokers: cachedBrokers,
	}
	link := srv.setDefaultBroker("broker-one", "BrokerOne", "127.0.0.1:4443")
	if got := srv.canonicalBrokerIDForLink(link); got != "Broker-One" {
		t.Fatalf("canonicalBrokerIDForLink(local) = %q, want %q", got, "Broker-One")
	}
}

func TestMatchesTerminalRouteForRequest(t *testing.T) {
	newReq := func(host, expBroker, expTCP string) *http.Request {
		req := httptest.NewRequest(http.MethodPost, "https://"+host+"/api/v2/auth/login", nil)
		if expBroker != "" {
			req.Header.Set(expectedBrokerHeader, expBroker)
		}
		if expTCP != "" {
			req.Header.Set(expectedTCPHeader, expTCP)
		}
		return req
	}

	t.Run("local link accepts loopback, cachedBrokers, publicTCP, and trusted cold-start host", func(t *testing.T) {
		srv := &WebTerminalServer{
			defaultPort:   8443,
			localBrokerID: "broker-one",
			localTarget:   "127.0.0.1:4443",
			cachedBrokers: []DiscoveredBroker{
				{BrokerID: "Broker-One", BrokerName: "BrokerOne", TCPAddr: "185.126.217.108:4443", Online: true},
				{BrokerID: "other", BrokerName: "Other", TCPAddr: "198.51.100.50:4443", Online: true},
			},
			publicTCP: "203.0.113.10:4443",
		}
		localLink := srv.setDefaultBroker("broker-one", "BrokerOne", "127.0.0.1:4443")

		// Legacy client without binding headers.
		if !srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "", ""), localLink) {
			t.Fatal("expected legacy request without expected headers to match")
		}
		// Exact loopback target.
		if !srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", "127.0.0.1:4443"), localLink) {
			t.Fatal("expected exact loopback target to match local link")
		}
		// Advertised cachedBrokers TCPAddr with canonical broker ID casing.
		if !srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "Broker-One", "185.126.217.108:4443"), localLink) {
			t.Fatal("expected advertised cachedBrokers TCPAddr to match local link")
		}
		// Another broker's cached TCPAddr must be rejected.
		if srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", "198.51.100.50:4443"), localLink) {
			t.Fatal("must reject another broker's cached TCPAddr")
		}
		// publicTCP accepted on local link.
		if !srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", "203.0.113.10:4443"), localLink) {
			t.Fatal("expected publicTCP to match local link")
		}
		// Wrong port rejected even for advertised IP / loopback / request host.
		for _, badTCP := range []string{"127.0.0.1:5555", "185.126.217.108:5555", "203.0.113.10:5555", "trade.broker-one.test:5555"} {
			if srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", badTCP), localLink) {
				t.Fatalf("expected wrong-port target %q to be rejected", badTCP)
			}
		}
		// Wrong broker ID or wrong case rejected.
		for _, badID := range []string{"other", "BROKER-ONE"} {
			if srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", badID, "185.126.217.108:4443"), localLink) {
				t.Fatalf("expected broker ID %q to be rejected", badID)
			}
		}
		// Missing pair rejected.
		if srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", ""), localLink) {
			t.Fatal("expected missing expectedTCP header to be rejected")
		}
		if srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "", "185.126.217.108:4443"), localLink) {
			t.Fatal("expected missing expectedBroker header to be rejected")
		}
		// Forged host rejected even when request Host differs.
		if srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", "evil.example:4443"), localLink) {
			t.Fatal("expected forged host evil.example:4443 to be rejected")
		}
	})

	t.Run("cold-start trusted reqHost:port and origin policy enforcement", func(t *testing.T) {
		srv := &WebTerminalServer{
			defaultPort:   8443,
			localBrokerID: "broker-one",
			localTarget:   "127.0.0.1:4443",
		}
		localLink := srv.setDefaultBroker("broker-one", "BrokerOne", "127.0.0.1:4443")

		// Without explicit web origin policy, matching request host + link port is accepted.
		if !srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", "trade.broker-one.test:4443"), localLink) {
			t.Fatal("expected cold-start matching reqHost:port to be accepted when origin policy is unconfigured")
		}
		// Mismatched reqHost vs expectedTCP is rejected.
		if srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", "evil.example:4443"), localLink) {
			t.Fatal("expected cold-start mismatched host to be rejected")
		}

		restore, invalid, okPub := setWebOriginPolicyForTest("*.broker-one.test", "terminal.broker-one.test")
		if len(invalid) != 0 || !okPub {
			t.Fatalf("unexpected origin policy parse result: invalid=%v okPub=%t", invalid, okPub)
		}
		defer restore()

		if !srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "broker-one", "trade.broker-one.test:4443"), localLink) {
			t.Fatal("expected allowed origin host to match on cold-start")
		}
		if !srv.matchesTerminalRouteForRequest(newReq("terminal.broker-one.test:8443", "broker-one", "terminal.broker-one.test:4443"), localLink) {
			t.Fatal("expected publicHost to match on cold-start")
		}
		if !srv.matchesTerminalRouteForRequest(newReq("localhost:8443", "broker-one", "localhost:4443"), localLink) {
			t.Fatal("expected loopback localhost to match on cold-start even with policy configured")
		}
		if !srv.matchesTerminalRouteForRequest(newReq("[::1]:8443", "broker-one", "[::1]:4443"), localLink) {
			t.Fatal("expected IPv6 loopback [::1] to match on cold-start even with policy configured")
		}
		if srv.matchesTerminalRouteForRequest(newReq("evil.example:8443", "broker-one", "evil.example:4443"), localLink) {
			t.Fatal("expected untrusted Host evil.example to be rejected when web origin policy is configured")
		}
	})

	t.Run("remote link never allows loopback, advertised, publicTCP, or request host fallback", func(t *testing.T) {
		srv := &WebTerminalServer{
			defaultPort:   8443,
			localBrokerID: "broker-one",
			localTarget:   "127.0.0.1:4443",
			cachedBrokers: []DiscoveredBroker{
				{BrokerID: "tradex", BrokerName: "Tradex", TCPAddr: "198.51.100.20:4443", Online: true},
				{BrokerID: "broker-one", BrokerName: "BrokerOne", TCPAddr: "185.126.217.108:4443", Online: true},
			},
			publicTCP: "203.0.113.10:4443",
		}
		remoteLink := srv.ensureLink("tradex", "Tradex", testRemoteTarget)
		if remoteLink == nil || remoteLink.local {
			t.Fatalf("expected non-local remoteLink, got %+v", remoteLink)
		}

		if !srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "tradex", testRemoteTarget), remoteLink) {
			t.Fatal("expected exact remote target to match")
		}
		for _, disallowed := range []string{
			"127.0.0.1:1",
			"127.0.0.1:4443",
			"198.51.100.20:4443",
			"185.126.217.108:4443",
			"203.0.113.10:4443",
			"trade.broker-one.test:1",
			"trade.broker-one.test:4443",
		} {
			if srv.matchesTerminalRouteForRequest(newReq("trade.broker-one.test:8443", "tradex", disallowed), remoteLink) {
				t.Fatalf("remote link must never accept %q", disallowed)
			}
		}
	})
}

func TestLinkForRequestPortalRestartRecovery(t *testing.T) {
	newRestartedServer := func() (*WebTerminalServer, *brokerLink) {
		srv := &WebTerminalServer{
			defaultPort:   8443,
			localBrokerID: "broker-one",
			localTarget:   testLocalTarget,
			sessionTokens: make(map[string]string),
			cachedBrokers: []DiscoveredBroker{
				{BrokerID: "broker-one", BrokerName: "Alpha_Prime", TCPAddr: testLocalTarget, Online: true},
				{BrokerID: "broker-two", BrokerName: "Delta_Markets", TCPAddr: testRemoteTarget, Online: true},
			},
		}
		def := srv.setDefaultBroker("broker-one", "Alpha_Prime", testLocalTarget)
		if def == nil {
			t.Fatal("default broker link was not created")
		}
		return srv, def
	}

	t.Run("recovers and re-binds secondary discovered broker when sessionBrokers is empty", func(t *testing.T) {
		srv, def := newRestartedServer()

		// Cookie present, sessionBrokers empty (as after portal restart), targeting secondary broker.
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8443/api/v2/auth/login", strings.NewReader(`{"login":1001}`))
		req.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: "restarted-sess"})
		req.Header.Set(expectedBrokerHeader, "broker-two")
		req.Header.Set(expectedTCPHeader, testRemoteTarget)

		resolved := srv.linkForRequest(req)
		if resolved == nil || resolved == def || resolved.id != "broker-two" || resolved.target != testRemoteTarget {
			t.Fatalf("linkForRequest resolved to %+v, want secondary broker-two at %s", resolved, testRemoteTarget)
		}

		// Session must now be re-bound so subsequent requests without X-RTX5-Expected-* stay on broker-two.
		followUp := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8443/api/tcp-client/status", nil)
		followUp.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: "restarted-sess"})
		if got := srv.linkForRequest(followUp); got != resolved {
			t.Fatalf("follow-up request resolved to %+v, want re-bound secondary link %+v", got, resolved)
		}
		if got := srv.linkForSession("restarted-sess"); got != resolved {
			t.Fatalf("linkForSession(restarted-sess) = %+v, want %+v", got, resolved)
		}

		// End-to-end serveHTTP on a terminal route must not fall back to defaultLink or return 409.
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, req)
		if rec.Code == http.StatusConflict {
			t.Fatalf("portal-restart recovery returned 409 Conflict: %s", rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), testRemoteTarget) {
			t.Fatalf("expected request to target %s (not defaultLink %s), got HTTP %d %s", testRemoteTarget, testLocalTarget, rec.Code, rec.Body.String())
		}
	})

	t.Run("anti-SSRF untrusted external IP in X-RTX5-Expected-TCP never dials or creates link", func(t *testing.T) {
		srv, _ := newRestartedServer()

		unlistedLn, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatalf("listen unlisted: %v", err)
		}
		defer unlistedLn.Close()

		var dialCount atomic.Int32
		go func() {
			for {
				conn, aerr := unlistedLn.Accept()
				if aerr != nil {
					return
				}
				dialCount.Add(1)
				_ = conn.Close()
			}
		}()

		unlistedAddr := unlistedLn.Addr().String()
		externalUnlisted := "203.0.113.99:4443"

		cases := []struct {
			name      string
			expBroker string
			expTCP    string
		}{
			{name: "known_broker_external_unlisted_ip", expBroker: "broker-two", expTCP: externalUnlisted},
			{name: "unknown_broker_external_unlisted_ip", expBroker: "unlisted-broker", expTCP: externalUnlisted},
			{name: "known_broker_local_unlisted_port", expBroker: "broker-two", expTCP: unlistedAddr},
			{name: "unknown_broker_local_unlisted_port", expBroker: "unlisted-broker", expTCP: unlistedAddr},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				body := strings.NewReader(`{"login":9001}`)
				initialLen := body.Len()
				req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8443/api/v2/auth/login", body)
				req.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: "ssrf-sess-" + tc.name})
				req.Header.Set(expectedBrokerHeader, tc.expBroker)
				req.Header.Set(expectedTCPHeader, tc.expTCP)

				rec := httptest.NewRecorder()
				srv.serveHTTP(rec, req)
				if rec.Code != http.StatusConflict {
					t.Fatalf("status = %d, want 409 Conflict (body=%s)", rec.Code, rec.Body.String())
				}
				if body.Len() != initialLen {
					t.Fatalf("request body was read (%d bytes) despite SSRF target rejection", initialLen-body.Len())
				}
			})
		}

		if got := dialCount.Load(); got != 0 {
			t.Fatalf("unlisted listener received %d dial(s), want 0", got)
		}
		srv.linksMu.RLock()
		for k, l := range srv.links {
			if l != nil && (l.target == externalUnlisted || l.target == unlistedAddr || strings.EqualFold(l.id, "unlisted-broker")) {
				srv.linksMu.RUnlock()
				t.Fatalf("unexpected link created for unlisted target: key=%q link=%+v", k, l)
			}
		}
		for sid := range srv.sessionBrokers {
			if strings.HasPrefix(sid, "ssrf-sess-") {
				srv.linksMu.RUnlock()
				t.Fatalf("untrusted session %q must not be bound in sessionBrokers", sid)
			}
		}
		srv.linksMu.RUnlock()
	})

	t.Run("already-bound session in sessionBrokers still rejects stale X-RTX5-Expected-* with 409", func(t *testing.T) {
		srv, _ := newRestartedServer()

		// Bind session via portal-restart recovery to broker-two.
		bindReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8443/api/v2/instruments", nil)
		bindReq.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: "bound-sess"})
		bindReq.Header.Set(expectedBrokerHeader, "broker-two")
		bindReq.Header.Set(expectedTCPHeader, testRemoteTarget)
		boundLink := srv.linkForRequest(bindReq)
		if boundLink == nil || boundLink.id != "broker-two" {
			t.Fatalf("failed to bind session to broker-two: %+v", boundLink)
		}

		// Subsequent request carrying stale broker-one headers must still resolve to boundLink and return 409.
		for _, p := range []string{"/api/v2/auth/login", "/api/v2/orders"} {
			body := strings.NewReader(`{"stale":"must-not-read"}`)
			initialLen := body.Len()
			staleReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8443"+p, body)
			staleReq.AddCookie(&http.Cookie{Name: "rtx5_wt_sid", Value: "bound-sess"})
			staleReq.Header.Set(expectedBrokerHeader, "broker-one")
			staleReq.Header.Set(expectedTCPHeader, testLocalTarget)

			if got := srv.linkForRequest(staleReq); got != boundLink {
				t.Fatalf("%s: linkForRequest switched bound session to %+v, want %+v", p, got, boundLink)
			}
			rec := httptest.NewRecorder()
			srv.serveHTTP(rec, staleReq)
			if rec.Code != http.StatusConflict || body.Len() != initialLen {
				t.Fatalf("%s: status=%d (want 409), read=%d bytes (want 0)", p, rec.Code, initialLen-body.Len())
			}
		}
	})
}

func TestEnsureLink_RLockFastPathAndConcurrentReads(t *testing.T) {
	srv := newPerSessionTestServer(t)
	want := srv.ensureLink("tradex", "Tradex", testRemoteTarget)
	if want == nil {
		t.Fatal("expected tradex link")
	}

	var wg sync.WaitGroup
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 200; i++ {
				name := "Tradex"
				if (i+id)%2 == 0 {
					name = ""
				}
				got := srv.ensureLink("tradex", name, testRemoteTarget)
				if got != want {
					t.Errorf("ensureLink returned %p, want %p", got, want)
					return
				}
			}
		}(g)
	}
	wg.Wait()

	// Updating display name still applies cleanly when changed.
	updated := srv.ensureLink("tradex", "Tradex Pro", testRemoteTarget)
	if updated != want || updated.displayName() != "Tradex Pro" {
		t.Fatalf("updated displayName = %q (samePtr=%v), want Tradex Pro", updated.displayName(), updated == want)
	}
}

func TestSetSessionOrderToken_RLockFastPathAndPruneIdle(t *testing.T) {
	srv := newPerSessionTestServer(t)
	srv.setSessionOrderToken("sess-1", "jwt-abc")
	srv.setSessionOrderToken("sess-2", "jwt-def")

	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 100; i++ {
				srv.setSessionOrderToken("sess-1", "jwt-abc")
				if got := srv.getSessionOrderToken("sess-1"); got != "jwt-abc" {
					t.Errorf("getSessionOrderToken = %q, want jwt-abc", got)
					return
				}
			}
		}()
	}
	wg.Wait()

	// Clearing a non-existent session token hits RLock fast-path without error.
	srv.setSessionOrderToken("non-existent", "")
	srv.setSessionOrderToken("sess-2", "")
	if got := srv.getSessionOrderToken("sess-2"); got != "" {
		t.Fatalf("expected sess-2 cleared, got %q", got)
	}

	// Still kept before sessionBindingTTL.
	srv.pruneIdle(time.Now().Add(linkIdleTimeout + time.Minute))
	if got := srv.getSessionOrderToken("sess-1"); got != "jwt-abc" {
		t.Fatalf("sess-1 token pruned prematurely: got %q", got)
	}

	// Pruned after sessionBindingTTL.
	srv.pruneIdle(time.Now().Add(sessionBindingTTL + time.Hour))
	if got := srv.getSessionOrderToken("sess-1"); got != "" {
		t.Fatalf("expired sess-1 token not pruned: got %q", got)
	}
}

func TestWithSessionKey_ReusesRequestWhenAlreadyPresent(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8443/api/tcp-client/status", nil)
	pinned := withSessionKey(req, "sid-123")
	if pinned == req {
		t.Fatal("expected initial withSessionKey to attach context")
	}
	if again := withSessionKey(pinned, "sid-123"); again != pinned {
		t.Fatal("expected withSessionKey to return same *http.Request when session key is already pinned")
	}
	if changed := withSessionKey(pinned, "sid-456"); changed == pinned || requestSessionKey(changed) != "sid-456" {
		t.Fatalf("expected updated session key sid-456, got %q", requestSessionKey(changed))
	}
}
