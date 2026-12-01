package clientcore

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

func TestBrokerOnlyLogoUsesNotFoundForMissingBrokerArt(t *testing.T) {
	client := &DesktopClient{}
	client.setCachedBrokerLogoEntry("fixture", &cachedBrokerLogo{fetchedAt: time.Now()})
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/v1/brokers/fixture/logo?fallback=none", nil)
	client.serveDynamicBrokerLogo(response, request, "fixture")
	if response.Code != http.StatusNotFound {
		t.Fatalf("missing requested broker logo status = %d, want %d", response.Code, http.StatusNotFound)
	}
}

func TestRuntimeBrokerNameRequiresConfiguredOrDiscoveredName(t *testing.T) {
	const id, target, packaged = "fixture-routing", "127.0.0.1:4443", "Fixture-Packaged-Live"
	for _, tc := range []struct{ activeName, payloadName, defaultServer, displayName string }{
		{"", legacyDefaultBrokerName, legacyDefaultBrokerName, "Broker"},
		{"  ", "  ", "  ", "Broker"},
		{"FIXTURE-ROUTING", "FIXTURE-ROUTING", "FIXTURE-ROUTING", "Broker"},
		{"Fixture Markets", "Fixture Markets", "Fixture Markets", "Fixture Markets"},
	} {
		client := &DesktopClient{
			cfg:              AppConfig{DefaultBrokerName: packaged},
			activeBrokerID:   id,
			activeBrokerName: tc.activeName,
			targetTCPAddr:    target,
			cachedBrokers:    []DiscoveredBroker{{BrokerID: "other-route", BrokerName: "Another Broker"}},
		}
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil)
		client.serveHTTP(response, request)
		body := response.Body.String()
		if !strings.Contains(body, `"BROKER_ID":"`+id+`"`) ||
			!strings.Contains(body, `"TCP_SERVER_ADDR":"`+target+`"`) ||
			!strings.Contains(body, `"BROKER_NAME":"`+tc.payloadName+`"`) ||
			!strings.Contains(body, `"DEFAULT_MT5_SERVER":"`+tc.defaultServer+`"`) ||
			!strings.Contains(body, `"DISPLAY_SERVER":"`+tc.displayName+` (`+target+`)"`) ||
			!strings.Contains(body, `"lookupOnlyHandles":["`+packaged+`","`+legacyDefaultBrokerName+
				`","`+legacyDefaultBrokerID+`","`+id+`","`+target+`","other-route"]`) {
			t.Errorf("runtime did not preserve the route and use display name %q for active name %q", tc.displayName, tc.activeName)
		}
	}
}

func TestUnnamedBrokerDirectoryFallbackPreservesLegacyLookup(t *testing.T) {
	const id, target, alias = "fixture-routing", "127.0.0.1:4443", "Fixture-Packaged-Live"
	client := &DesktopClient{
		cfg:              AppConfig{DefaultBrokerName: alias},
		activeBrokerName: alias,
		activeBrokerID:   id,
		targetTCPAddr:    target,
	}
	rows := client.getCachedBrokerDirectory()
	if len(rows) != 1 || rows[0].BrokerID != id || rows[0].TCPAddr != target ||
		rows[0].BrokerName != alias {
		t.Fatalf("fallback row lost the legacy lookup or route: %+v", rows)
	}
	response := httptest.NewRecorder()
	client.serveBrokerRuntimeConfigJS(response)
	body := response.Body.String()
	if !strings.Contains(body, `"DEFAULT_MT5_SERVER":"`+alias+`"`) ||
		!strings.Contains(body, `"BROKER_LOOKUP_ALIAS":"`+alias+`"`) ||
		!strings.Contains(body, `"BROKER_NAME":"`+alias+`"`) ||
		!strings.Contains(body, `"DISPLAY_SERVER":"Broker (`+target+`)"`) {
		t.Fatal("runtime did not preserve the legacy lookup with a neutral display")
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v2/broker/servers", nil)
	response = httptest.NewRecorder()
	client.serveBrokerDirectoryPayload(response, request, true)
	body = response.Body.String()
	if !strings.Contains(body, `"server":"`+alias+`"`) ||
		!strings.Contains(body, `"lookup_alias":"`+alias+`"`) ||
		!strings.Contains(body, `"display_server":"`+alias+` (`+target+`)"`) {
		t.Fatal("directory did not preserve the original alias-plus-endpoint lookup")
	}
}

func TestOnDemandBrokerDirectoryRefreshAndSwitchBroker(t *testing.T) {
	var dirMu sync.Mutex
	serverBrokers := []DiscoveredBroker{
		{
			BrokerID:   legacyDefaultBrokerID,
			BrokerName: legacyDefaultBrokerName,
			TCPAddr:    "127.0.0.1:1",
			Plan:       "Enterprise-TCP",
			Online:     true,
		},
	}

	hubLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock hub: %v", err)
	}
	defer hubLn.Close()

	go func() {
		for {
			raw, aerr := hubLn.Accept()
			if aerr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				tc, terr := rtx5tcp.AcceptTunnel(c, 2*time.Second)
				if terr != nil {
					return
				}
				defer tc.Close()
				ft, sid, _, _, rerr := tc.ReadMuxFrame()
				if rerr != nil || ft != rtx5tcp.FrameBrokerDirectoryReq {
					return
				}
				dirMu.Lock()
				snap := make([]DiscoveredBroker, len(serverBrokers))
				copy(snap, serverBrokers)
				dirMu.Unlock()
				b, _ := json.Marshal(snap)
				_ = tc.WriteMuxFrame(rtx5tcp.FrameBrokerDirectoryResp, sid, rtx5tcp.FlagFIN, b)
			}(raw)
		}
	}()

	dc := &DesktopClient{
		cfg: AppConfig{
			Kind:        KindTerminal,
			WindowTitle: "RTX5 Terminal Test",
			PeerRole:    rtx5tcp.RoleTraderTerminalClient,
		},
		localOrigin:      "http://127.0.0.1:18430",
		localHost:        "127.0.0.1",
		localPort:        18430,
		fastOrderOrigin:  "http://127.0.0.1:18440",
		fastOrderPort:    18440,
		superAdminTCP:    hubLn.Addr().String(),
		targetTCPAddr:    "127.0.0.1:1",
		activeBrokerID:   legacyDefaultBrokerID,
		activeBrokerName: legacyDefaultBrokerName,
		cachedBrokers:    append([]DiscoveredBroker(nil), serverBrokers...),
		cachedBrokersAt:  time.Now().Add(-2500 * time.Millisecond),
		binHub:           newClientBinaryMarketHub(),
	}

	// Register a second broker on the mock SuperAdmin hub
	dirMu.Lock()
	serverBrokers = append(serverBrokers, DiscoveredBroker{
		BrokerID:   "friendfx",
		BrokerName: "Friend FX",
		TCPAddr:    "127.0.0.1:2",
		Plan:       "Professional-TCP",
		Online:     true,
	})
	dirMu.Unlock()

	// 1. Request GET /api/v2/broker/servers when len(cachedBrokers) == 1 and age > 2s -> should refresh within 400ms
	req1 := httptest.NewRequest(http.MethodGet, "/api/v2/broker/servers", nil)
	rec1 := httptest.NewRecorder()
	dc.serveHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200 from /api/v2/broker/servers, got %d", rec1.Code)
	}
	var serversResp []map[string]any
	if err := json.Unmarshal(rec1.Body.Bytes(), &serversResp); err != nil {
		t.Fatalf("unmarshal /api/v2/broker/servers: %v", err)
	}
	if len(serversResp) != 2 {
		t.Fatalf("expected 2 brokers after fast refresh, got %d: %+v", len(serversResp), serversResp)
	}

	// 2. Commit the selected directory route with the current generation.
	switchBody, _ := json.Marshal(map[string]string{
		"broker_id":   "friendfx",
		"broker_name": "Friend FX",
		"tcp_addr":    "127.0.0.1:2",
	})
	withoutGeneration := httptest.NewRecorder()
	dc.serveHTTP(withoutGeneration, httptest.NewRequest(http.MethodPost, "/api/tcp-client/switch-broker", bytes.NewReader(switchBody)))
	if withoutGeneration.Code != http.StatusForbidden {
		t.Fatalf("expected generation-less switch to be rejected, got %d", withoutGeneration.Code)
	}
	req2 := httptest.NewRequest(http.MethodPost, "/api/tcp-client/switch-broker", bytes.NewReader(switchBody))
	req2.Header.Set(brokerRouteGenerationHeader, fmt.Sprint(dc.brokerRouteGeneration))
	rec2 := httptest.NewRecorder()
	dc.serveHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 from /api/tcp-client/switch-broker, got %d", rec2.Code)
	}

	// 3. Verify /api/tcp-client/status immediately reflects the switched broker
	req3 := httptest.NewRequest(http.MethodGet, "/api/tcp-client/status", nil)
	rec3 := httptest.NewRecorder()
	dc.serveHTTP(rec3, req3)
	var statusResp map[string]any
	if err := json.Unmarshal(rec3.Body.Bytes(), &statusResp); err != nil {
		t.Fatalf("unmarshal /api/tcp-client/status: %v", err)
	}
	if statusResp["broker_id"] != "friendfx" || statusResp["broker_name"] != "Friend FX" || statusResp["target_tcp"] != "127.0.0.1:2" {
		t.Fatalf("unexpected /api/tcp-client/status after switch: %+v", statusResp)
	}

	// 4. Verify /runtime-config.js immediately reflects the switched broker
	req4 := httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil)
	rec4 := httptest.NewRecorder()
	dc.serveHTTP(rec4, req4)
	jsBody := rec4.Body.String()
	if !strings.Contains(jsBody, `"BROKER_ID":"friendfx"`) ||
		!strings.Contains(jsBody, `"BROKER_NAME":"Friend FX"`) ||
		!strings.Contains(jsBody, `"TCP_SERVER_ADDR":"127.0.0.1:2"`) {
		t.Fatalf("unexpected /runtime-config.js after switch: %s", jsBody)
	}
}

func TestLookupOnlyHandlesComeFromInjectedRuntimeRouting(t *testing.T) {
	const id, packaged, second, target = "inject-config", "Inject-Packaged-Live", "inject-second", "127.0.0.1:4443"
	client := &DesktopClient{
		cfg:              AppConfig{DefaultBrokerID: "inject-default", DefaultBrokerName: packaged},
		activeBrokerID:   id,
		activeBrokerName: "INJECT-CONFIG",
		targetTCPAddr:    target,
		cachedBrokers: []DiscoveredBroker{
			{BrokerID: second, BrokerName: "INJECT-SECOND"},
			{BrokerID: "inject-third", BrokerName: "Third Markets"},
		},
	}
	want := []string{packaged, legacyDefaultBrokerName, legacyDefaultBrokerID, "inject-default", id, target, second, "inject-third"}
	got := client.brokerLookupOnlyHandlesLocked(id, "INJECT-CONFIG")
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("lookup-only handles = %q, want %q", got, want)
	}
	if alias := client.brokerLookupAlias("x", packaged); alias != packaged {
		t.Fatalf("configured packaged name must be a lookup alias, got %q", alias)
	}
	if alias := client.brokerLookupAlias("x", "Third Markets"); alias != "" {
		t.Fatalf("verified public name must not be a lookup alias, got %q", alias)
	}
	handles := `"lookupOnlyHandles":["` + strings.Join(want, `","`) + `"]`

	runtimeConfig := httptest.NewRecorder()
	client.serveBrokerRuntimeConfigJS(runtimeConfig)
	if body := runtimeConfig.Body.String(); !strings.Contains(body, handles) ||
		!strings.Contains(body, `"BROKER_LOOKUP_ALIAS":"INJECT-CONFIG"`) ||
		!strings.Contains(body, `"DISPLAY_SERVER":"Broker (`+target+`)"`) {
		t.Fatalf("runtime config did not screen the injected handles: %s", body)
	}

	rows := httptest.NewRecorder()
	client.serveBrokerDirectoryPayload(rows, httptest.NewRequest(http.MethodGet, "/api/v2/broker/servers", nil), true)
	if body := rows.Body.String(); !strings.Contains(body, `"lookup_alias":"INJECT-SECOND"`) ||
		strings.Contains(body, `"lookup_alias":"Third Markets"`) {
		t.Fatalf("directory aliases wrong: %s", body)
	}

	status := httptest.NewRecorder()
	client.serveHTTP(status, httptest.NewRequest(http.MethodGet, "/api/tcp-client/status", nil))
	if body := status.Body.String(); !strings.Contains(body, handles) || !strings.Contains(body, `"lookup_alias":"INJECT-CONFIG"`) {
		t.Fatalf("status payload did not screen the injected handles: %s", body)
	}
}
