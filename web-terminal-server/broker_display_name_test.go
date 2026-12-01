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
		{legacyDefaultBrokerName, legacyDefaultBrokerName, legacyDefaultBrokerName, "Broker"},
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
			!strings.Contains(body, `"DISPLAY_SERVER":"`+tc.label+` (`+target+`)"`) {
			t.Errorf("runtime configuration did not preserve the route and display label %q for %q", tc.label, tc.name)
		}
	}
}

func TestRuntimeWithoutActiveLinkKeepsRuntimeRoutingHandles(t *testing.T) {
	const id = "fixture-routing"
	server := &WebTerminalServer{defaultBrokerID: id}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil)
	server.serveBrokerRuntimeConfigJS(response, request)
	body := response.Body.String()
	if !strings.Contains(body, `"BROKER_ID":"`+id+`"`) ||
		!strings.Contains(body, `"BROKER_NAME":"`+legacyDefaultBrokerName+`"`) ||
		!strings.Contains(body, `"DEFAULT_MT5_SERVER":"`+legacyDefaultBrokerName+`"`) ||
		!strings.Contains(body, `"BROKER_LOOKUP_ALIAS":"`+legacyDefaultBrokerName+`"`) ||
		!strings.Contains(body, `"DISPLAY_SERVER":"Broker"`) {
		t.Fatal("runtime without an active link should keep the route and legacy lookup with a neutral display")
	}
	directory := httptest.NewRecorder()
	server.serveBrokerDirectoryPayload(directory, request, nil, true)
	if !strings.Contains(directory.Body.String(), `"server":"`+legacyDefaultBrokerName+`"`) ||
		!strings.Contains(directory.Body.String(), `"lookup_alias":"`+legacyDefaultBrokerName+`"`) ||
		!strings.Contains(directory.Body.String(), `"display_server":"`+legacyDefaultBrokerName+`"`) {
		t.Fatal("directory did not preserve the original legacy lookup")
	}
	rows := server.getCachedBrokerDirectory(nil)
	if len(rows) != 1 || rows[0].BrokerID != id || rows[0].BrokerName != legacyDefaultBrokerName {
		t.Fatalf("fallback row lost the legacy lookup or route: %+v", rows)
	}
}

func TestLookupOnlyHandlesComeFromInjectedRuntimeRouting(t *testing.T) {
	const id, other, third = "inject-config", "inject-other", "inject-third"
	link := &brokerLink{id: id, name: "INJECT-CONFIG", target: "127.0.0.1:4443"}
	server := &WebTerminalServer{
		defaultLinkKey: id,
		links:          map[string]*brokerLink{id: link},
		cachedBrokers: []DiscoveredBroker{
			{BrokerID: other, BrokerName: "INJECT-OTHER"},
			{BrokerID: third, BrokerName: "Third Markets"},
		},
	}
	want := []string{id, other, third}
	got := server.brokerLookupOnlyHandles(id, brokerLookupAlias(id, link.name))
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("lookup-only handles = %q, want %q", got, want)
	}

	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil)
	server.serveBrokerRuntimeConfigJS(response, request)
	body := response.Body.String()
	if !strings.Contains(body, `"lookupOnlyHandles":["`+strings.Join(want, `","`)+`"]`) ||
		!strings.Contains(body, `"DISPLAY_SERVER":"Broker (127.0.0.1:4443)"`) {
		t.Fatalf("runtime config did not screen the injected handles: %s", body)
	}

	status := httptest.NewRecorder()
	server.serveHTTP(status, httptest.NewRequest(http.MethodGet, "/api/tcp-client/status", nil))
	if !strings.Contains(status.Body.String(), `"lookupOnlyHandles":["`+strings.Join(want, `","`)+`"]`) ||
		!strings.Contains(status.Body.String(), `"lookup_alias":"INJECT-CONFIG"`) {
		t.Fatalf("status payload did not screen the injected handles: %s", status.Body.String())
	}

	directory := httptest.NewRecorder()
	server.serveBrokerDirectoryPayload(directory, request, nil, true)
	if !strings.Contains(directory.Body.String(), `"lookup_alias":"INJECT-OTHER"`) ||
		strings.Contains(directory.Body.String(), `"lookup_alias":"Third Markets"`) {
		t.Fatalf("directory aliases wrong: %s", directory.Body.String())
	}
}
