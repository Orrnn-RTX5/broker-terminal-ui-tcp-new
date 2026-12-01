package main

import "testing"

func TestTerminalLaunchPreservesLegacyLookup(t *testing.T) {
	if terminalAppConfig().DefaultBrokerName != "AnimeshFX-Live" {
		t.Fatal("terminal launch should retain the raw legacy lookup alias")
	}
}
