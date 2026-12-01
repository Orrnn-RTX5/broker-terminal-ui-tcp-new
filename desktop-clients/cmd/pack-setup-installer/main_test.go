package main

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestBuildClientConfigWithoutLegacyRoutingIsUnchanged(t *testing.T) {
	raw, err := json.Marshal(buildClientConfig("192.0.2.1:4443", "192.0.2.1:9100", "", "", ""))
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"server_tcp":"192.0.2.1:4443","superadmin_tcp":"192.0.2.1:9100","protocol":"RTX5-BINARY-TCP-V2","magic_hex":"52545805"}`
	if string(raw) != want {
		t.Fatalf("default client-config changed:\n got %s\nwant %s", raw, want)
	}
}

func TestBuildClientConfigEmitsLegacyRouting(t *testing.T) {
	cfg := buildClientConfig("192.0.2.1:4443", "192.0.2.1:9100", " Example-Alias; Second ,example-alias", " example-route ", "Example-Fallback")
	if !reflect.DeepEqual(cfg.LegacyLookupAliases, []string{"Example-Alias", "Second"}) ||
		cfg.DefaultRouteID != "example-route" || cfg.FallbackDirectoryHandle != "Example-Fallback" {
		t.Fatalf("legacy routing not emitted: %+v", cfg)
	}
	raw, _ := json.Marshal(cfg)
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"legacy_lookup_aliases", "default_route_id", "fallback_directory_handle"} {
		if _, ok := doc[k]; !ok {
			t.Errorf("missing key %s in %s", k, raw)
		}
	}
}

func TestBuildClientConfigValidatesLegacyRouting(t *testing.T) {
	long := strings.Repeat("a", 129)
	cfg := buildClientConfig("s", "a", "ok,badone,"+long+", ,OK", "bad", long)
	if !reflect.DeepEqual(cfg.LegacyLookupAliases, []string{"ok"}) || cfg.DefaultRouteID != "" || cfg.FallbackDirectoryHandle != "" {
		t.Fatalf("invalid values must be dropped: %+v", cfg)
	}
	many := make([]string, 0, 60)
	for i := 0; i < 60; i++ {
		many = append(many, fmt.Sprintf("alias-%d", i))
	}
	if got := buildClientConfig("s", "a", strings.Join(many, ","), "", "").LegacyLookupAliases; len(got) != 32 {
		t.Fatalf("alias cap: got %d", len(got))
	}
}
