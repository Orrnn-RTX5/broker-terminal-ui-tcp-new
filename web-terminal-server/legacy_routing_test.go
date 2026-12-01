package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestLegacyRoutingAbsentConfigKeepsBuiltInBehavior(t *testing.T) {
	resetLegacyRouting()
	t.Cleanup(resetLegacyRouting)

	setLegacyRouting(legacyRoutingConfig{})
	if got := legacyRouting(); !reflect.DeepEqual(got, builtinLegacyRouting) {
		t.Fatalf("empty config changed routing: %+v want %+v", got, builtinLegacyRouting)
	}

	wantHandles := []string{legacyTerminalLookupAlias, legacyBrokerLookupAlias, legacyBrokerLookupID, "route-x", "alias-x"}
	if got := brokerLookupOnlyHandles("route-x", "alias-x"); !reflect.DeepEqual(got, wantHandles) {
		t.Fatalf("lookup handles changed: got %v want %v", got, wantHandles)
	}
	if brokerLookupAlias("x", legacyBrokerLookupAlias) != legacyBrokerLookupAlias || brokerLookupAlias("x", "Other") != "" {
		t.Fatal("fallback lookup alias changed")
	}
	// The web classifier never treated the launcher alias as a lookup alias; keep that.
	if brokerLookupAlias("x", legacyTerminalLookupAlias) != "" {
		t.Fatal("launcher alias must not become a lookup alias in the web server")
	}
}

func TestLegacyRoutingAliasesAreAdditiveAndSingleValuesReplace(t *testing.T) {
	t.Cleanup(resetLegacyRouting)
	setLegacyRouting(legacyRoutingConfig{
		LookupAliases:           []string{"Example-Alias", " example-alias ", "Second-Alias", strings.ToUpper(legacyTerminalLookupAlias)},
		DefaultRouteID:          "example-route",
		FallbackDirectoryHandle: "Example-Fallback",
	})

	want := []string{legacyTerminalLookupAlias, "Example-Alias", "Second-Alias", legacyBrokerLookupAlias, "Example-Fallback", legacyBrokerLookupID, "example-route", "route-x"}
	if got := brokerLookupOnlyHandles("route-x", ""); !reflect.DeepEqual(got, want) {
		t.Fatalf("lookup handles: got %v want %v", got, want)
	}
	// Built-in launcher alias is still screened.
	if h := brokerLookupOnlyHandles("route-x", ""); !isBrokerLookupHandle(legacyTerminalLookupAlias, h) {
		t.Fatal("built-in launcher alias must stay screened")
	}
	if brokerLookupAlias("x", "Example-Fallback") != "Example-Fallback" || brokerLookupAlias("x", legacyBrokerLookupAlias) != legacyBrokerLookupAlias {
		t.Fatal("configured and built-in fallback handles must both be lookup aliases")
	}
	if got := legacyRouting().DefaultRouteID; got != "example-route" {
		t.Fatalf("route id = %q", got)
	}
	// Config repeating the fallback handle or route id must not duplicate them.
	setLegacyRouting(legacyRoutingConfig{LookupAliases: []string{legacyBrokerLookupAlias, strings.ToUpper(legacyBrokerLookupID)}})
	if got := brokerLookupOnlyHandles("", ""); !reflect.DeepEqual(got, []string{legacyTerminalLookupAlias, legacyBrokerLookupAlias, strings.ToUpper(legacyBrokerLookupID)}) {
		t.Fatalf("duplicates in handles: %v", got)
	}
}

func TestResolveLegacyRoutingPrecedenceEachSource(t *testing.T) {
	none := legacyRoutingFromEnv(func(string) string { return "" })
	env := legacyRoutingFromEnv(func(k string) string {
		return map[string]string{
			envLegacyLookupAliases:     "env-a, env-b",
			envDefaultRouteID:          "env-route",
			envFallbackDirectoryHandle: "env-handle",
		}[k]
	})
	if !reflect.DeepEqual(env.LookupAliases, []string{"env-a", "env-b"}) || env.DefaultRouteID != "env-route" || env.FallbackDirectoryHandle != "env-handle" {
		t.Fatalf("env parse: %+v", env)
	}
	ld := legacyRoutingConfig{LookupAliases: []string{"ld-a"}, DefaultRouteID: "ld-route", FallbackDirectoryHandle: "ld-handle"}
	file := legacyRoutingConfig{LookupAliases: []string{"file-a"}, DefaultRouteID: "file-route", FallbackDirectoryHandle: "file-handle"}
	flags := legacyRoutingConfig{LookupAliases: parseAliasList("flag-a"), DefaultRouteID: "flag-route"}

	if got := resolveLegacyRouting(ld, legacyRoutingConfig{}, none, none); got.DefaultRouteID != "ld-route" {
		t.Fatalf("ldflags only: %+v", got)
	}
	if got := resolveLegacyRouting(ld, file, none, none); got.DefaultRouteID != "file-route" || got.FallbackDirectoryHandle != "file-handle" {
		t.Fatalf("file beats ldflags: %+v", got)
	}
	if got := resolveLegacyRouting(ld, file, env, none); got.DefaultRouteID != "env-route" || got.FallbackDirectoryHandle != "env-handle" {
		t.Fatalf("env beats file: %+v", got)
	}
	got := resolveLegacyRouting(ld, file, env, flags)
	if got.DefaultRouteID != "flag-route" || got.FallbackDirectoryHandle != "env-handle" {
		t.Fatalf("flag beats env: %+v", got)
	}
	if want := []string{"ld-a", "file-a", "env-a", "env-b", "flag-a"}; !reflect.DeepEqual(got.LookupAliases, want) {
		t.Fatalf("aliases must be additive: got %v want %v", got.LookupAliases, want)
	}
	empty := resolveLegacyRouting(legacyRoutingConfig{}, legacyRoutingConfig{}, none, legacyRoutingConfig{})
	if len(empty.LookupAliases) != 0 || empty.DefaultRouteID != "" || empty.FallbackDirectoryHandle != "" {
		t.Fatalf("nothing configured must stay empty: %+v", empty)
	}
	bad := legacyRoutingConfig{DefaultRouteID: "bad\x07route"}
	if got := resolveLegacyRouting(ld, file, none, bad); got.DefaultRouteID != "file-route" {
		t.Fatalf("invalid flag value must fall back: %+v", got)
	}
}

func TestLegacyRoutingLdflagsVars(t *testing.T) {
	prevA, prevR, prevF := defaultLegacyLookupAliases, defaultRouteID, defaultFallbackDirectoryHandle
	t.Cleanup(func() {
		defaultLegacyLookupAliases, defaultRouteID, defaultFallbackDirectoryHandle = prevA, prevR, prevF
	})
	defaultLegacyLookupAliases, defaultRouteID, defaultFallbackDirectoryHandle = "", "", ""
	if got := legacyRoutingFromLdflags(); len(got.LookupAliases) != 0 || got.DefaultRouteID != "" || got.FallbackDirectoryHandle != "" {
		t.Fatalf("unset ldflags must be empty: %+v", got)
	}
	defaultLegacyLookupAliases, defaultRouteID, defaultFallbackDirectoryHandle = "ld-a,ld-b", "ld-route", "ld-handle"
	want := legacyRoutingConfig{LookupAliases: []string{"ld-a", "ld-b"}, DefaultRouteID: "ld-route", FallbackDirectoryHandle: "ld-handle"}
	if got := legacyRoutingFromLdflags(); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
}

func TestLegacyRoutingValidation(t *testing.T) {
	long := strings.Repeat("a", maxLegacyValueLen+1)
	ok := strings.Repeat("b", maxLegacyValueLen)
	got := cleanAliasList([]string{"", "  ", "good", "GOOD", "bad\x00one", "tab\there", long, ok})
	if want := []string{"good", ok}; !reflect.DeepEqual(got, want) {
		t.Fatalf("cleanAliasList: got %v want %v", got, want)
	}
	many := make([]string, 0, 100)
	for i := 0; i < 100; i++ {
		many = append(many, fmt.Sprintf("alias-%d", i))
	}
	if got := cleanAliasList(many); len(got) != maxLegacyAliases {
		t.Fatalf("alias cap: got %d want %d", len(got), maxLegacyAliases)
	}
	if got := parseAliasList(" ; ,, "); got != nil {
		t.Fatalf("junk list must be empty: %v", got)
	}
	t.Cleanup(resetLegacyRouting)
	setLegacyRouting(legacyRoutingConfig{DefaultRouteID: long, FallbackDirectoryHandle: "x\ny"})
	if r := legacyRouting(); r.DefaultRouteID != legacyBrokerLookupID || r.FallbackDirectoryHandle != legacyBrokerLookupAlias {
		t.Fatalf("invalid single values must keep defaults: %+v", r)
	}
}

func TestParseLegacyRoutingFileJSONWrongTypeIsolatesKey(t *testing.T) {
	got := parseLegacyRoutingFileJSON([]byte(`{"listen":"x","lookup_aliases":"not-a-list","default_route_id":"keep-route","fallback_directory_handle":5}`))
	if want := (legacyRoutingConfig{DefaultRouteID: "keep-route"}); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
	got = parseLegacyRoutingFileJSON([]byte(`{"lookup_aliases":["a","b"],"default_route_id":["bad"],"fallback_directory_handle":"h"}`))
	if want := (legacyRoutingConfig{LookupAliases: []string{"a", "b"}, FallbackDirectoryHandle: "h"}); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
	if got := parseLegacyRoutingFileJSON([]byte(`not json`)); len(got.LookupAliases) != 0 || got.DefaultRouteID != "" {
		t.Fatalf("invalid document must parse empty: %+v", got)
	}
}

func TestLegacyRoutingOverrideKeepsBuiltInsScreenedAndMatched(t *testing.T) {
	t.Cleanup(resetLegacyRouting)
	for _, tc := range []struct {
		name string
		cfg  legacyRoutingConfig
	}{
		{"route id only", legacyRoutingConfig{DefaultRouteID: "example-route"}},
		{"fallback handle only", legacyRoutingConfig{FallbackDirectoryHandle: "Example-Fallback"}},
		{"alias only", legacyRoutingConfig{LookupAliases: []string{"Example-Alias"}}},
		{"all three", legacyRoutingConfig{LookupAliases: []string{"Example-Alias"}, DefaultRouteID: "example-route", FallbackDirectoryHandle: "Example-Fallback"}},
	} {
		setLegacyRouting(tc.cfg)
		handles := brokerLookupOnlyHandles("route-x", "")
		for _, builtin := range []string{legacyTerminalLookupAlias, legacyBrokerLookupAlias, legacyBrokerLookupID} {
			if !isBrokerLookupHandle(builtin, handles) {
				t.Errorf("%s: built-in %q not screened (%v)", tc.name, builtin, handles)
			}
		}
		if brokerLookupAlias("x", legacyBrokerLookupAlias) != legacyBrokerLookupAlias {
			t.Errorf("%s: built-in fallback handle no longer matched for lookup", tc.name)
		}
		if f := tc.cfg.FallbackDirectoryHandle; f != "" && brokerLookupAlias("x", f) != f {
			t.Errorf("%s: configured %q not matched", tc.name, f)
		}
		for _, cfgd := range append(append([]string(nil), tc.cfg.LookupAliases...), tc.cfg.DefaultRouteID, tc.cfg.FallbackDirectoryHandle) {
			if cfgd != "" && !isBrokerLookupHandle(cfgd, handles) {
				t.Errorf("%s: configured %q not screened", tc.name, cfgd)
			}
		}
		if tc.cfg.DefaultRouteID != "" && legacyRouting().DefaultRouteID != tc.cfg.DefaultRouteID {
			t.Errorf("%s: route id not used", tc.name)
		}
	}
}

func TestParseLegacyRoutingFileJSONAliasKeys(t *testing.T) {
	got := parseLegacyRoutingFileJSON([]byte(`{"legacy_lookup_aliases":["a","B"],"lookup_aliases":["b","c"]}`))
	if want := []string{"a", "B", "c"}; !reflect.DeepEqual(got.LookupAliases, want) {
		t.Fatalf("both alias keys must merge, primary first: got %v want %v", got.LookupAliases, want)
	}
	got = parseLegacyRoutingFileJSON([]byte(`{"legacy_lookup_aliases":"bad","lookup_aliases":["ok"]}`))
	if want := []string{"ok"}; !reflect.DeepEqual(got.LookupAliases, want) {
		t.Fatalf("wrong-type primary must not block the accepted alias key: %v", got.LookupAliases)
	}
}

func TestApplyDefaultRouteToIdentityExplicitIDWins(t *testing.T) {
	id, name := "initial-id", "initial-name"
	applyDefaultRouteToIdentity(&id, &name, "cfg-route", true, false)
	if id != "initial-id" || name != "initial-name" {
		t.Fatalf("explicit broker id must win: %q %q", id, name)
	}
	applyDefaultRouteToIdentity(&id, &name, "cfg-route", false, true)
	if id != "cfg-route" || name != "initial-name" {
		t.Fatalf("explicit name must stay: %q %q", id, name)
	}
	id, name = "x", "y"
	applyDefaultRouteToIdentity(&id, &name, "cfg-route", false, false)
	if id != "cfg-route" || name != "cfg-route" {
		t.Fatalf("nothing explicit: id and name follow the route: %q %q", id, name)
	}
}

func TestDirectoryRowsKeepPublishedAliases(t *testing.T) {
	t.Cleanup(resetLegacyRouting)
	setLegacyRouting(legacyRoutingConfig{LookupAliases: []string{"Example-Alias"}, FallbackDirectoryHandle: "Example-Fallback"})

	var published DiscoveredBroker
	if err := json.Unmarshal([]byte(`{"broker_id":"route-a","broker_name":"Public Desk","lookup_alias":"Hub-Alias","aliases":["Hub-Old"]}`), &published); err != nil {
		t.Fatal(err)
	}
	rows := brokerDirectoryLookupRows([]DiscoveredBroker{published, {BrokerID: "route-b", BrokerName: "Example-Fallback"}, {BrokerID: "route-c", BrokerName: "Third"}})
	raw, err := json.Marshal(rows)
	if err != nil {
		t.Fatal(err)
	}
	var decoded []map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded[0]["lookup_alias"] != "Hub-Alias" || !reflect.DeepEqual(decoded[0]["aliases"], []any{"Hub-Old"}) {
		t.Errorf("published aliases lost: %v", decoded[0])
	}
	if decoded[1]["lookup_alias"] != "Example-Fallback" {
		t.Errorf("computed lookup alias lost: %v", decoded[1])
	}
	if _, has := decoded[2]["lookup_alias"]; has {
		t.Errorf("unaliased row gained a lookup alias: %v", decoded[2])
	}
	if _, has := decoded[2]["aliases"]; has {
		t.Errorf("unaliased row gained aliases: %v", decoded[2])
	}
}

func webPayloadKeys(t *testing.T) map[string]any {
	t.Helper()
	server := &WebTerminalServer{defaultBrokerID: "fixture-routing"}
	response := httptest.NewRecorder()
	server.serveBrokerRuntimeConfigJS(response, httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil))
	body := response.Body.String()
	start := strings.Index(body, "var cfg=")
	end := strings.Index(body, ";window.__RTX5_RUNTIME_CONFIG__")
	if start < 0 || end < start {
		t.Fatal("cfg object not found")
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(body[start+len("var cfg="):end]), &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestRuntimePayloadHasNoLegacyKeysWithoutExplicitConfig(t *testing.T) {
	legacyKeys := []string{"BROKER_LEGACY_LOOKUP_ALIASES", "BROKER_DEFAULT_ROUTE_ID", "BROKER_FALLBACK_DIRECTORY_HANDLE"}
	resetLegacyRouting()
	t.Cleanup(resetLegacyRouting)
	if got := len(webPayloadKeys(t)); got != 27 {
		t.Fatalf("payload has %d keys, want the 27 of HEAD", got)
	}
	setLegacyRouting(legacyRoutingConfig{LookupAliases: []string{legacyTerminalLookupAlias}, DefaultRouteID: legacyBrokerLookupID, FallbackDirectoryHandle: legacyBrokerLookupAlias})
	cfg := webPayloadKeys(t)
	for _, key := range legacyKeys {
		if _, has := cfg[key]; has {
			t.Errorf("built-in default emitted as %s", key)
		}
	}
	if len(cfg) != 27 {
		t.Errorf("explicit built-in values changed the key count to %d", len(cfg))
	}
	setLegacyRouting(legacyRoutingConfig{LookupAliases: []string{"Example-Alias"}, DefaultRouteID: "example-route", FallbackDirectoryHandle: "Example-Fallback"})
	cfg = webPayloadKeys(t)
	for _, key := range legacyKeys {
		if _, has := cfg[key]; !has {
			t.Errorf("configured value missing as %s", key)
		}
	}
	if len(cfg) != 30 {
		t.Errorf("configured payload has %d keys, want 30", len(cfg))
	}
}
