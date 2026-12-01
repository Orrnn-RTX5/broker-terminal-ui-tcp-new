package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestBrokerOnlyLogoUsesNotFoundForMissingBrokerArt(t *testing.T) {
	server := &WebTerminalServer{}
	server.setCachedBrokerLogoEntry("fixture", &cachedBrokerLogo{fetchedAt: time.Now()})
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/v1/brokers/fixture/logo?fallback=none", nil)
	server.serveDynamicBrokerLogo(response, request, nil, "fixture")
	if response.Code != http.StatusNotFound {
		t.Fatalf("missing requested broker logo status = %d, want %d", response.Code, http.StatusNotFound)
	}
}

func TestRuntimeServerLabelDoesNotDisplayRoutingID(t *testing.T) {
	const id, target = "fixture-routing", "127.0.0.1:4443"
	for _, tc := range []struct{ name, payloadName, defaultServer, label string }{
		{"", id, id, "Broker"},
		{"  ", "  ", "  ", "Broker"},
		{"FIXTURE-ROUTING", "FIXTURE-ROUTING", "FIXTURE-ROUTING", "Broker"},
		{"AnimeshFX-Live", "AnimeshFX-Live", "AnimeshFX-Live", "Broker"},
		{"Fixture Markets", "Fixture Markets", "Fixture Markets", "Fixture Markets"},
	} {
		link := &brokerLink{id: id, name: tc.name, target: target}
		server := &WebTerminalServer{defaultLinkKey: id, links: map[string]*brokerLink{id: link}}
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil)
		server.serveBrokerRuntimeConfigJS(response, request)
		body := response.Body.String()
		if !strings.Contains(body, `"BROKER_ID":"`+id+`"`) ||
			!strings.Contains(body, `"TCP_SERVER_ADDR":"`+target+`"`) ||
			!strings.Contains(body, `"BROKER_NAME":"`+tc.payloadName+`"`) ||
			!strings.Contains(body, `"DEFAULT_MT5_SERVER":"`+tc.defaultServer+`"`) ||
			!strings.Contains(body, `"lookupOnlyHandles":["AnimeshFX-Live","FXTrust-TCP-Live","fxtrust-tcp","fixture-routing"]`) ||
			!strings.Contains(body, `"DISPLAY_SERVER":"`+tc.label+` (`+target+`)"`) {
			t.Errorf("runtime configuration did not preserve the route and display label %q for %q", tc.label, tc.name)
		}
	}
}

func TestRuntimeWithoutActiveLinkPreservesLegacyLookup(t *testing.T) {
	const id = "fixture-routing"
	server := &WebTerminalServer{defaultBrokerID: id}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil)
	server.serveBrokerRuntimeConfigJS(response, request)
	body := response.Body.String()
	if !strings.Contains(body, `"BROKER_ID":"`+id+`"`) ||
		!strings.Contains(body, `"BROKER_NAME":"FXTrust-TCP-Live"`) ||
		!strings.Contains(body, `"DEFAULT_MT5_SERVER":"FXTrust-TCP-Live"`) ||
		!strings.Contains(body, `"BROKER_LOOKUP_ALIAS":"FXTrust-TCP-Live"`) ||
		!strings.Contains(body, `"DISPLAY_SERVER":"Broker"`) {
		t.Fatal("runtime without an active link should keep the route and legacy lookup with a neutral display")
	}
	directory := httptest.NewRecorder()
	server.serveBrokerDirectoryPayload(directory, request, nil, true)
	if !strings.Contains(directory.Body.String(), `"server":"FXTrust-TCP-Live"`) ||
		!strings.Contains(directory.Body.String(), `"lookup_alias":"FXTrust-TCP-Live"`) ||
		!strings.Contains(directory.Body.String(), `"display_server":"FXTrust-TCP-Live"`) {
		t.Fatal("directory did not preserve the original legacy lookup")
	}
	rows := server.getCachedBrokerDirectory(nil)
	if len(rows) != 1 || rows[0].BrokerID != id || rows[0].BrokerName != "FXTrust-TCP-Live" {
		t.Fatalf("fallback row lost the legacy lookup or route: %+v", rows)
	}
}
