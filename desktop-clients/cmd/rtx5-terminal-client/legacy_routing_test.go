package main

import (
	"reflect"
	"testing"

	"rtx5-desktop-clients/clientcore"
)

func TestTerminalAppConfigLegacyRoutingFromLdflagsVars(t *testing.T) {
	prevA, prevR, prevF := defaultLegacyLookupAliases, defaultRouteID, defaultFallbackDirectoryHandle
	t.Cleanup(func() {
		defaultLegacyLookupAliases, defaultRouteID, defaultFallbackDirectoryHandle = prevA, prevR, prevF
	})

	defaultLegacyLookupAliases, defaultRouteID, defaultFallbackDirectoryHandle = "", "", ""
	if got := terminalAppConfig().LegacyRouting; !reflect.DeepEqual(got, clientcore.LegacyRouting{}) {
		t.Fatalf("unconfigured build must carry no overrides, got %+v", got)
	}

	defaultLegacyLookupAliases, defaultRouteID, defaultFallbackDirectoryHandle = "Example-A,Example-B", "example-route", "Example-Fallback"
	want := clientcore.LegacyRouting{LookupAliases: []string{"Example-A", "Example-B"}, DefaultRouteID: "example-route", FallbackDirectoryHandle: "Example-Fallback"}
	if got := terminalAppConfig().LegacyRouting; !reflect.DeepEqual(got, want) {
		t.Fatalf("ldflags vars not applied: got %+v want %+v", got, want)
	}
}
