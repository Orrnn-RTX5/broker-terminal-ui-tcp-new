package main

import (
	"embed"

	"rtx5-desktop-clients/clientcore"
	rtx5tcp "rtx5-tcp-protocol"
)

//go:embed all:dist
var embeddedDist embed.FS

// Optional build-time overrides (go build -ldflags "-X main.defaultLegacyLookupAliases=a,b").
// Empty keeps the built-in defaults, so an unconfigured build behaves exactly as before.
var (
	defaultLegacyLookupAliases     string
	defaultRouteID                 string
	defaultFallbackDirectoryHandle string
)

func main() {
	clientcore.Run(terminalAppConfig())
}

func terminalAppConfig() clientcore.AppConfig {
	return clientcore.AppConfig{
		Kind:                 clientcore.KindTerminal,
		WindowTitle:          "RTX5 Terminal 64-Bit",
		PeerRole:             rtx5tcp.RoleTraderTerminalClient,
		DefaultTargetTCP:     "51.195.188.172:4443",
		DefaultSuperAdminTCP: "51.195.188.172:9100",
		DefaultLocalAddr:     "127.0.0.1:18403",
		DefaultBrokerID:      "animeshfx",
		DefaultBrokerName:    clientcore.LegacyTerminalLookupAlias,
		LegacyRouting: clientcore.LegacyRouting{
			LookupAliases:           clientcore.ParseAliasList(defaultLegacyLookupAliases),
			DefaultRouteID:          defaultRouteID,
			FallbackDirectoryHandle: defaultFallbackDirectoryHandle,
		},
		EmbeddedDist: embeddedDist,
	}
}
