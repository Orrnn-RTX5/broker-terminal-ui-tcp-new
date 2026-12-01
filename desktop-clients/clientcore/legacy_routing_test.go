package clientcore

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func runtimeConfigBody(t *testing.T, client *DesktopClient) string {
	t.Helper()
	response := httptest.NewRecorder()
	client.serveHTTP(response, httptest.NewRequest(http.MethodGet, "/runtime-config.js", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("runtime-config.js status = %d", response.Code)
	}
	return response.Body.String()
}

func TestLegacyRoutingAbsentConfigKeepsBuiltInBehavior(t *testing.T) {
	ResetLegacyRouting()
	t.Cleanup(ResetLegacyRouting)

	// SetLegacyRouting with nothing configured must equal the built-in defaults.
	SetLegacyRouting(LegacyRouting{})
	if got := legacyRouting(); !reflect.DeepEqual(got, builtinLegacyRouting) {
		t.Fatalf("empty config changed routing: %+v want %+v", got, builtinLegacyRouting)
	}

	client := &DesktopClient{targetTCPAddr: "127.0.0.1:4443"}
	body := runtimeConfigBody(t, client)
	for _, want := range []string{
		`"BROKER_ID":"` + legacyBrokerLookupID + `"`,
		`"BROKER_NAME":"` + legacyBrokerLookupAlias + `"`,
		`"DEFAULT_MT5_SERVER":"` + legacyBrokerLookupAlias + `"`,
		`"lookupOnlyHandles":["` + LegacyTerminalLookupAlias + `","` + legacyBrokerLookupAlias + `","` + legacyBrokerLookupID + `","127.0.0.1:4443"]`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("runtime payload lost %s", want)
		}
	}

	rows := client.getCachedBrokerDirectory()
	if len(rows) != 1 || rows[0].BrokerID != legacyBrokerLookupID || rows[0].BrokerName != legacyBrokerLookupAlias {
		t.Fatalf("fallback directory row changed: %+v", rows)
	}
	if brokerLookupAlias("x", LegacyTerminalLookupAlias) != LegacyTerminalLookupAlias ||
		brokerLookupAlias("x", legacyBrokerLookupAlias) != legacyBrokerLookupAlias ||
		brokerLookupAlias("x", "Other") != "" {
		t.Fatal("built-in lookup aliases changed")
	}
}

func TestLegacyRoutingAliasesAreAdditiveAndSingleValuesReplace(t *testing.T) {
	t.Cleanup(ResetLegacyRouting)
	SetLegacyRouting(LegacyRouting{
		LookupAliases:           []string{" Example-Alias ", "example-alias", "Second-Alias", " " + strings.ToUpper(LegacyTerminalLookupAlias)},
		DefaultRouteID:          "example-route",
		FallbackDirectoryHandle: "Example-Fallback",
	})

	client := &DesktopClient{targetTCPAddr: "127.0.0.1:4443"}
	body := runtimeConfigBody(t, client)
	for _, want := range []string{
		`"BROKER_ID":"example-route"`,
		`"BROKER_NAME":"Example-Fallback"`,
		`"DEFAULT_MT5_SERVER":"Example-Fallback"`,
		`"lookupOnlyHandles":["` + LegacyTerminalLookupAlias + `","Example-Alias","Second-Alias","` + legacyBrokerLookupAlias + `","Example-Fallback","` + legacyBrokerLookupID + `","example-route","127.0.0.1:4443"]`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("runtime payload missing %s", want)
		}
	}
	// The override changes the USED values only; the built-ins are still screened.
	if strings.Contains(body, `"BROKER_ID":"`+legacyBrokerLookupID+`"`) || strings.Contains(body, `"BROKER_NAME":"`+legacyBrokerLookupAlias+`"`) {
		t.Error("built-in route id / fallback handle still used as the default after override")
	}

	rows := client.getCachedBrokerDirectory()
	if len(rows) != 1 || rows[0].BrokerID != "example-route" || rows[0].BrokerName != "Example-Fallback" {
		t.Fatalf("fallback directory row ignored config: %+v", rows)
	}
	for _, name := range []string{"Second-Alias", "Example-Fallback", LegacyTerminalLookupAlias, legacyBrokerLookupAlias} {
		if brokerLookupAlias("x", name) != name {
			t.Fatalf("%q must be screened as a lookup alias", name)
		}
	}
}

func TestLegacyRoutingOverrideKeepsBuiltInsScreenedAndMatched(t *testing.T) {
	t.Cleanup(ResetLegacyRouting)
	for _, tc := range []struct {
		name string
		cfg  LegacyRouting
	}{
		{"route id only", LegacyRouting{DefaultRouteID: "example-route"}},
		{"fallback handle only", LegacyRouting{FallbackDirectoryHandle: "Example-Fallback"}},
		{"alias only", LegacyRouting{LookupAliases: []string{"Example-Alias"}}},
		{"all three", LegacyRouting{LookupAliases: []string{"Example-Alias"}, DefaultRouteID: "example-route", FallbackDirectoryHandle: "Example-Fallback"}},
	} {
		SetLegacyRouting(tc.cfg)
		r := legacyRouting()
		for _, builtin := range []string{LegacyTerminalLookupAlias, legacyBrokerLookupAlias, legacyBrokerLookupID} {
			found := false
			for _, h := range r.screenHandles {
				found = found || strings.EqualFold(h, builtin)
			}
			if !found {
				t.Errorf("%s: built-in %q missing from screening set %v", tc.name, builtin, r.screenHandles)
			}
			// brokerCaption must hide a stored legacy name.
			if got := brokerCaption(builtin, r.screenHandles); got != placeholderBrokerName {
				t.Errorf("%s: stored %q would be visible as %q", tc.name, builtin, got)
			}
		}
		// Lookup matching keeps the built-in alias and the built-in fallback handle.
		for _, builtin := range []string{LegacyTerminalLookupAlias, legacyBrokerLookupAlias} {
			if brokerLookupAlias("x", builtin) != builtin {
				t.Errorf("%s: %q no longer matched for lookup", tc.name, builtin)
			}
		}
		// The configured values are screened and matched too.
		for _, cfgd := range append(append([]string(nil), tc.cfg.LookupAliases...), tc.cfg.FallbackDirectoryHandle) {
			if cfgd != "" && brokerLookupAlias("x", cfgd) != cfgd {
				t.Errorf("%s: configured %q not matched", tc.name, cfgd)
			}
		}
		if tc.cfg.DefaultRouteID != "" {
			if r.DefaultRouteID != tc.cfg.DefaultRouteID {
				t.Errorf("%s: route id not used", tc.name)
			}
			if brokerCaption(tc.cfg.DefaultRouteID, r.screenHandles) != placeholderBrokerName {
				t.Errorf("%s: configured route id not screened", tc.name)
			}
		}
	}
}

func TestResolveLegacyRoutingPrecedenceEachSource(t *testing.T) {
	none := func(string) string { return "" }
	envOf := func(route string) func(string) string {
		return func(k string) string {
			switch k {
			case EnvDefaultRouteID:
				return route
			case EnvLegacyLookupAliases:
				return "env-a;env-b"
			case EnvFallbackDirectoryHandle:
				return "env-handle"
			}
			return ""
		}
	}
	ld := LegacyRouting{LookupAliases: []string{"ld-a"}, DefaultRouteID: "ld-route", FallbackDirectoryHandle: "ld-handle"}
	file := LegacyRouting{LookupAliases: []string{"file-a"}, DefaultRouteID: "file-route", FallbackDirectoryHandle: "file-handle"}
	flags := LegacyRouting{LookupAliases: []string{"flag-a"}, DefaultRouteID: "flag-route"}

	if got := ResolveLegacyRouting(ld, LegacyRouting{}, LegacyRouting{}, none); got.DefaultRouteID != "ld-route" {
		t.Fatalf("ldflags only: %+v", got)
	}
	if got := ResolveLegacyRouting(ld, file, LegacyRouting{}, none); got.DefaultRouteID != "file-route" || got.FallbackDirectoryHandle != "file-handle" {
		t.Fatalf("file beats ldflags: %+v", got)
	}
	if got := ResolveLegacyRouting(ld, file, LegacyRouting{}, envOf("env-route")); got.DefaultRouteID != "env-route" || got.FallbackDirectoryHandle != "env-handle" {
		t.Fatalf("env beats file: %+v", got)
	}
	got := ResolveLegacyRouting(ld, file, flags, envOf("env-route"))
	if got.DefaultRouteID != "flag-route" || got.FallbackDirectoryHandle != "env-handle" {
		t.Fatalf("flag beats env: %+v", got)
	}
	if want := []string{"ld-a", "file-a", "env-a", "env-b", "flag-a"}; !reflect.DeepEqual(got.LookupAliases, want) {
		t.Fatalf("aliases must be additive: got %v want %v", got.LookupAliases, want)
	}
	if got := ResolveLegacyRouting(LegacyRouting{}, LegacyRouting{}, LegacyRouting{}, none); !got.empty() {
		t.Fatalf("nothing configured must resolve empty, got %+v", got)
	}
	// An invalid higher-layer value falls back to the next layer.
	bad := LegacyRouting{DefaultRouteID: "bad\x07route"}
	if got := ResolveLegacyRouting(ld, file, bad, none); got.DefaultRouteID != "file-route" {
		t.Fatalf("invalid flag value must fall back: %+v", got)
	}
}

func TestLegacyRoutingValidation(t *testing.T) {
	long := strings.Repeat("a", maxLegacyValueLen+1)
	ok := strings.Repeat("b", maxLegacyValueLen)
	got := CleanAliasList([]string{"", "  ", "good", "GOOD", "bad\x00one", "tab\there", long, ok})
	if want := []string{"good", ok}; !reflect.DeepEqual(got, want) {
		t.Fatalf("CleanAliasList: got %v want %v", got, want)
	}
	many := make([]string, 0, 100)
	for i := 0; i < 100; i++ {
		many = append(many, fmt.Sprintf("alias-%d", i))
	}
	if got := CleanAliasList(many); len(got) != maxLegacyAliases {
		t.Fatalf("alias cap: got %d want %d", len(got), maxLegacyAliases)
	}
	if got := ParseAliasList(" ; ,, "); got != nil {
		t.Fatalf("junk list must be empty: %v", got)
	}
	t.Cleanup(ResetLegacyRouting)
	SetLegacyRouting(LegacyRouting{DefaultRouteID: long, FallbackDirectoryHandle: "x\ny"})
	if r := legacyRouting(); r.DefaultRouteID != legacyBrokerLookupID || r.FallbackDirectoryHandle != legacyBrokerLookupAlias {
		t.Fatalf("invalid single values must keep defaults: %+v", r)
	}
}

func TestParseLegacyRoutingJSONWrongTypeIsolatesKey(t *testing.T) {
	got := parseLegacyRoutingJSON([]byte(`{"legacy_lookup_aliases":"not-a-list","default_route_id":"keep-route","fallback_directory_handle":5}`))
	if want := (LegacyRouting{DefaultRouteID: "keep-route"}); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v want %+v", got, want)
	}
	got = parseLegacyRoutingJSON([]byte(`{"legacy_lookup_aliases":["a",7],"default_route_id":null}`))
	if got.LookupAliases != nil || got.DefaultRouteID != "" {
		t.Fatalf("bad alias list must be ignored as a whole key: %+v", got)
	}
}

func TestPersistWritesOnlyFileSourcedLegacyRouting(t *testing.T) {
	// Env, flag and ldflags values resolve into the active routing but are never part of what
	// the client persists: Run hands only the client-config.json values to the DesktopClient.
	t.Cleanup(ResetLegacyRouting)
	file := LegacyRouting{DefaultRouteID: "file-route"}
	SetLegacyRouting(ResolveLegacyRouting(
		LegacyRouting{LookupAliases: []string{"ld-a"}, FallbackDirectoryHandle: "ld-handle"}, file,
		LegacyRouting{LookupAliases: []string{"flag-a"}},
		func(k string) string {
			if k == EnvLegacyLookupAliases {
				return "env-a"
			}
			return ""
		}))
	dir := t.TempDir()
	(&DesktopClient{dataDir: dir, legacyRoutingRaw: legacyRoutingRawKeys([]byte(`{"default_route_id":"file-route"}`))}).persistClientConfig()
	persisted, err := os.ReadFile(filepath.Join(dir, "client-config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if got := parseLegacyRoutingJSON(persisted); !reflect.DeepEqual(got, file) {
		t.Fatalf("persisted %+v, want only file values %+v", got, file)
	}
	for _, leak := range []string{"ld-a", "ld-handle", "flag-a", "env-a"} {
		if strings.Contains(string(persisted), leak) {
			t.Fatalf("non-file value %q persisted", leak)
		}
	}
}

func TestParseLegacyRoutingJSONAndPersistRoundTrip(t *testing.T) {
	raw := []byte(`{"server_tcp":"127.0.0.1:1","legacy_lookup_aliases":["Example-Alias"],"default_route_id":"example-route","fallback_directory_handle":"Example-Fallback"}`)
	got := parseLegacyRoutingJSON(raw)
	want := LegacyRouting{LookupAliases: []string{"Example-Alias"}, DefaultRouteID: "example-route", FallbackDirectoryHandle: "Example-Fallback"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("parse: got %+v want %+v", got, want)
	}
	if !parseLegacyRoutingJSON([]byte(`{"server_tcp":"127.0.0.1:1"}`)).empty() || !parseLegacyRoutingJSON([]byte(`not json`)).empty() {
		t.Fatal("absent or invalid keys must parse empty")
	}

	dir := t.TempDir()
	client := &DesktopClient{dataDir: dir, legacyRoutingRaw: legacyRoutingRawKeys(raw)}
	client.persistClientConfig()
	persisted, err := os.ReadFile(filepath.Join(dir, "client-config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(parseLegacyRoutingJSON(persisted), want) {
		t.Fatalf("persist dropped configured keys: %s", persisted)
	}

	// Unconfigured: the persisted document keeps exactly the pre-existing keys.
	bare := t.TempDir()
	(&DesktopClient{dataDir: bare}).persistClientConfig()
	persisted, err = os.ReadFile(filepath.Join(bare, "client-config.json"))
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(persisted, &doc); err != nil {
		t.Fatal(err)
	}
	keys := make([]string, 0, len(doc))
	for k := range doc {
		keys = append(keys, k)
	}
	wantKeys := map[string]bool{"server_tcp": true, "superadmin_tcp": true, "broker_id": true, "broker_name": true, "ota_channel": true, "protocol": true, "magic_hex": true}
	if len(keys) != len(wantKeys) {
		t.Fatalf("unconfigured persist keys changed: %v", keys)
	}
	for _, k := range keys {
		if !wantKeys[k] {
			t.Fatalf("unexpected persisted key %q", k)
		}
	}
}

func TestPersistPreservesInvalidLegacyValuesVerbatim(t *testing.T) {
	src := []byte(`{"server_tcp":"127.0.0.1:1","legacy_lookup_aliases":"not-a-list","default_route_id":7,"fallback_directory_handle":"bad\u0001handle"}`)
	if !parseLegacyRoutingJSON(src).empty() {
		t.Fatal("invalid values must not be applied")
	}
	dir := t.TempDir()
	(&DesktopClient{dataDir: dir, legacyRoutingRaw: legacyRoutingRawKeys(src)}).persistClientConfig()
	persisted, err := os.ReadFile(filepath.Join(dir, "client-config.json"))
	if err != nil {
		t.Fatal(err)
	}
	var got, want map[string]json.RawMessage
	if err := json.Unmarshal(persisted, &got); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(src, &want); err != nil {
		t.Fatal(err)
	}
	for _, k := range legacyRoutingJSONKeys {
		if !bytes.Equal(compactJSON(t, got[k]), compactJSON(t, want[k])) {
			t.Errorf("key %s rewritten: got %s want %s", k, got[k], want[k])
		}
	}
}

func compactJSON(t *testing.T, raw json.RawMessage) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := json.Compact(&buf, raw); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestRuntimePayloadForwardsLegacyHandlesAndDirectoryAliases(t *testing.T) {
	t.Cleanup(ResetLegacyRouting)
	SetLegacyRouting(LegacyRouting{
		LookupAliases:           []string{"Example-Alias"},
		DefaultRouteID:          "example-route",
		FallbackDirectoryHandle: "Example-Fallback",
	})
	client := &DesktopClient{targetTCPAddr: "127.0.0.1:4443"}
	body := runtimeConfigBody(t, client)
	for _, want := range []string{
		`"BROKER_LEGACY_LOOKUP_ALIASES":["Example-Alias"]`,
		`"BROKER_DEFAULT_ROUTE_ID":"example-route"`,
		`"BROKER_FALLBACK_DIRECTORY_HANDLE":"Example-Fallback"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("runtime payload lost %s", want)
		}
	}

	// A directory row keeps the aliases the hub published; a computed lookup alias wins.
	var published DiscoveredBroker
	if err := json.Unmarshal([]byte(`{"broker_id":"route-a","broker_name":"Public Desk","lookup_alias":"Hub-Alias","aliases":["Hub-Old"]}`), &published); err != nil {
		t.Fatal(err)
	}
	rows := brokerDirectoryLookupRows([]DiscoveredBroker{published, {BrokerID: "route-b", BrokerName: "Example-Alias"}, {BrokerID: "route-c", BrokerName: "Third"}})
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
	if decoded[1]["lookup_alias"] != "Example-Alias" {
		t.Errorf("computed lookup alias lost: %v", decoded[1])
	}
	if _, has := decoded[2]["lookup_alias"]; has {
		t.Errorf("unaliased row gained a lookup alias: %v", decoded[2])
	}
	if _, has := decoded[2]["aliases"]; has {
		t.Errorf("unaliased row gained aliases: %v", decoded[2])
	}
}

// payloadKeys decodes the cfg object served in runtime-config.js.
func payloadKeys(t *testing.T, body string) map[string]any {
	t.Helper()
	start := strings.Index(body, "var cfg=")
	end := strings.Index(body, ";window.__RTX5_RUNTIME_CONFIG__")
	if start < 0 || end < start {
		t.Fatalf("cfg object not found")
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(body[start+len("var cfg="):end]), &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestRuntimePayloadHasNoLegacyKeysWithoutExplicitConfig(t *testing.T) {
	legacyKeys := []string{"BROKER_LEGACY_LOOKUP_ALIASES", "BROKER_DEFAULT_ROUTE_ID", "BROKER_FALLBACK_DIRECTORY_HANDLE"}
	ResetLegacyRouting()
	t.Cleanup(ResetLegacyRouting)
	client := &DesktopClient{targetTCPAddr: "127.0.0.1:4443"}
	base := payloadKeys(t, runtimeConfigBody(t, client))
	SetLegacyRouting(LegacyRouting{}) // nothing configured: built-in defaults only
	if got := payloadKeys(t, runtimeConfigBody(t, client)); len(got) != len(base) {
		t.Fatalf("empty config changed the payload key set: %d vs %d", len(got), len(base))
	}
	// Configuring the built-in values explicitly is still not an extra key.
	SetLegacyRouting(LegacyRouting{LookupAliases: []string{LegacyTerminalLookupAlias}, DefaultRouteID: legacyBrokerLookupID, FallbackDirectoryHandle: legacyBrokerLookupAlias})
	for _, key := range legacyKeys {
		if _, has := payloadKeys(t, runtimeConfigBody(t, client))[key]; has {
			t.Errorf("built-in default emitted as %s", key)
		}
	}
	SetLegacyRouting(LegacyRouting{LookupAliases: []string{"Example-Alias"}, DefaultRouteID: "example-route", FallbackDirectoryHandle: "Example-Fallback"})
	cfg := payloadKeys(t, runtimeConfigBody(t, client))
	for _, key := range legacyKeys {
		if _, has := cfg[key]; !has {
			t.Errorf("configured value missing as %s", key)
		}
	}
	if len(cfg) != len(base)+3 {
		t.Errorf("configured payload has %d keys, want %d", len(cfg), len(base)+3)
	}
}
