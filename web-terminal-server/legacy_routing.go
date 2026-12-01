package main

// Legacy routing handles (lookup aliases, default route id, fallback directory handle).
//
// Precedence, identical in the desktop client and the web terminal server
// (highest first):
//
//	CLI flag > environment > config file (web-terminal-config.json) > build-time -ldflags > built-in default
//
// Lookup aliases are ADDITIVE: the built-in alias plus every configured layer, de-duplicated
// case-insensitively, so existing installs keep screening the built-in handle. The route id and
// the fallback directory handle are single values: the highest layer that sets a valid value
// replaces the default.
//
// Validation (all layers): values are trimmed; empty entries are dropped; entries with control
// characters or more than maxLegacyValueLen characters are dropped; at most maxLegacyAliases
// aliases are kept. An invalid single value is ignored, so the next layer or the default applies.
//
// Screening: the set of handles that are screened and matched for lookup ALWAYS contains every
// built-in literal (alias, fallback handle, route id) plus the configured values. Overriding the
// route id or fallback handle only changes which value is USED as the default route / fallback
// row, never what is screened.
//
// web-terminal-config.json keys: "legacy_lookup_aliases" (primary, same name as the desktop
// client-config.json and installer), "lookup_aliases" (accepted alias; both are merged),
// "default_route_id", "fallback_directory_handle". A wrong JSON type in one key ignores only that key.

import (
	"encoding/json"
	"log"
	"strings"
	"sync/atomic"
	"unicode"
	"unicode/utf8"
)

const (
	maxLegacyAliases  = 32
	maxLegacyValueLen = 128
)

// Environment variable names for the legacy routing handles.
const (
	envLegacyLookupAliases     = "BROKER_LEGACY_LOOKUP_ALIASES"
	envDefaultRouteID          = "BROKER_DEFAULT_ROUTE_ID"
	envFallbackDirectoryHandle = "BROKER_FALLBACK_DIRECTORY_HANDLE"
)

// Optional build-time overrides (go build -ldflags "-X main.defaultLegacyLookupAliases=a,b").
// Empty keeps the built-in defaults.
var (
	defaultLegacyLookupAliases     string
	defaultRouteID                 string
	defaultFallbackDirectoryHandle string
)

// legacyRoutingConfig carries the lookup-only handles that keep pre-existing installs working.
// An empty field means "not configured".
type legacyRoutingConfig struct {
	LookupAliases           []string
	DefaultRouteID          string
	FallbackDirectoryHandle string

	// Derived by finalize (effective routing only): screening sets, built-ins always included.
	fallbackHandles []string // fallback handles that count as a lookup alias
	screenHandles   []string // every handle suppressed from captions, in legacy order
}

var builtinLegacyRouting = newBuiltinLegacyRouting()

func newBuiltinLegacyRouting() *legacyRoutingConfig {
	r := &legacyRoutingConfig{
		LookupAliases:           []string{legacyTerminalLookupAlias},
		DefaultRouteID:          legacyBrokerLookupID,
		FallbackDirectoryHandle: legacyBrokerLookupAlias,
	}
	r.finalize()
	return r
}

func dedupeFold(in ...string) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, v := range in {
		key := strings.ToLower(v)
		if v == "" || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, v)
	}
	return out
}

// finalize derives the screening sets: built-in literals plus configured values.
func (r *legacyRoutingConfig) finalize() {
	r.fallbackHandles = dedupeFold(legacyBrokerLookupAlias, r.FallbackDirectoryHandle)
	handles := append([]string(nil), r.LookupAliases...)
	handles = append(handles, legacyTerminalLookupAlias, legacyBrokerLookupAlias, r.FallbackDirectoryHandle, legacyBrokerLookupID, r.DefaultRouteID)
	r.screenHandles = dedupeFold(handles...)
}

// applyDefaultRouteToIdentity makes the configured default route id the initial broker id (and
// the name, which follows the id) only when nothing explicit chose them.
func applyDefaultRouteToIdentity(brokerID, brokerName *string, routeID string, idExplicit, nameExplicit bool) {
	if idExplicit {
		return
	}
	*brokerID = routeID
	if !nameExplicit {
		*brokerName = routeID
	}
}

// activeLegacyRouting is replaced once at startup and read lock-free afterwards.
var activeLegacyRouting atomic.Pointer[legacyRoutingConfig]

func legacyRouting() *legacyRoutingConfig {
	if r := activeLegacyRouting.Load(); r != nil {
		return r
	}
	return builtinLegacyRouting
}

// setLegacyRouting installs the configured routing on top of the built-in defaults.
func setLegacyRouting(configured legacyRoutingConfig) {
	eff := mergeLegacyRouting(*builtinLegacyRouting, configured)
	eff.finalize()
	activeLegacyRouting.Store(&eff)
}

func resetLegacyRouting() { activeLegacyRouting.Store(nil) }

func validLegacyValue(v string) (string, bool) {
	v = strings.TrimSpace(v)
	if v == "" || utf8.RuneCountInString(v) > maxLegacyValueLen {
		return "", false
	}
	for _, r := range v {
		if unicode.IsControl(r) {
			return "", false
		}
	}
	return v, true
}

func cleanAliasList(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, raw := range in {
		v, ok := validLegacyValue(raw)
		key := strings.ToLower(v)
		if !ok || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, v)
		if len(out) == maxLegacyAliases {
			break
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func parseAliasList(csv string) []string {
	return cleanAliasList(strings.FieldsFunc(csv, func(r rune) bool { return r == ',' || r == ';' }))
}

// mergeLegacyRouting combines layers from lowest to highest precedence: aliases are added,
// single values come from the highest valid layer.
func mergeLegacyRouting(layers ...legacyRoutingConfig) legacyRoutingConfig {
	var out legacyRoutingConfig
	var aliases []string
	for _, l := range layers {
		aliases = append(aliases, l.LookupAliases...)
		if v, ok := validLegacyValue(l.DefaultRouteID); ok {
			out.DefaultRouteID = v
		}
		if v, ok := validLegacyValue(l.FallbackDirectoryHandle); ok {
			out.FallbackDirectoryHandle = v
		}
	}
	out.LookupAliases = cleanAliasList(aliases)
	return out
}

func legacyRoutingFromEnv(getenv func(string) string) legacyRoutingConfig {
	return legacyRoutingConfig{
		LookupAliases:           parseAliasList(getenv(envLegacyLookupAliases)),
		DefaultRouteID:          getenv(envDefaultRouteID),
		FallbackDirectoryHandle: getenv(envFallbackDirectoryHandle),
	}
}

func legacyRoutingFromLdflags() legacyRoutingConfig {
	return legacyRoutingConfig{
		LookupAliases:           parseAliasList(defaultLegacyLookupAliases),
		DefaultRouteID:          defaultRouteID,
		FallbackDirectoryHandle: defaultFallbackDirectoryHandle,
	}
}

// resolveLegacyRouting applies flag > env > file > ldflags. Only configured values are
// returned; built-in defaults are applied by setLegacyRouting.
func resolveLegacyRouting(ldflags, file, env, flags legacyRoutingConfig) legacyRoutingConfig {
	return mergeLegacyRouting(ldflags, file, env, flags)
}

// parseLegacyRoutingFileJSON reads lookup_aliases, default_route_id and
// fallback_directory_handle (also the alias key lookup_aliases) from web-terminal-config.json. A wrong type in one key ignores
// only that key (fixed log message, value never logged).
func parseLegacyRoutingFileJSON(raw []byte) legacyRoutingConfig {
	var doc map[string]json.RawMessage
	if json.Unmarshal(raw, &doc) != nil {
		return legacyRoutingConfig{}
	}
	var out legacyRoutingConfig
	var aliases []string
	for _, key := range []string{"legacy_lookup_aliases", "lookup_aliases"} {
		v, ok := doc[key]
		if !ok {
			continue
		}
		var list []string
		if json.Unmarshal(v, &list) != nil {
			log.Printf("web-terminal-config.json: ignoring %s (invalid type)", key)
			continue
		}
		aliases = append(aliases, list...)
	}
	out.LookupAliases = cleanAliasList(aliases)
	readString := func(key string) string {
		v, ok := doc[key]
		if !ok {
			return ""
		}
		var s string
		if json.Unmarshal(v, &s) != nil {
			log.Printf("web-terminal-config.json: ignoring %s (invalid type)", key)
			return ""
		}
		s, _ = validLegacyValue(s)
		return s
	}
	out.DefaultRouteID = readString("default_route_id")
	out.FallbackDirectoryHandle = readString("fallback_directory_handle")
	return out
}

// payloadExtras returns the runtime-config keys for values that were explicitly configured.
// Built-in defaults are never emitted, so an unconfigured host serves the payload it always did.
func (r *legacyRoutingConfig) payloadExtras() map[string]any {
	out := map[string]any{}
	var aliases []string
	for _, a := range r.LookupAliases {
		if !strings.EqualFold(a, legacyTerminalLookupAlias) {
			aliases = append(aliases, a)
		}
	}
	if len(aliases) > 0 {
		out["BROKER_LEGACY_LOOKUP_ALIASES"] = aliases
	}
	if r.DefaultRouteID != "" && !strings.EqualFold(r.DefaultRouteID, legacyBrokerLookupID) {
		out["BROKER_DEFAULT_ROUTE_ID"] = r.DefaultRouteID
	}
	if r.FallbackDirectoryHandle != "" && !strings.EqualFold(r.FallbackDirectoryHandle, legacyBrokerLookupAlias) {
		out["BROKER_FALLBACK_DIRECTORY_HANDLE"] = r.FallbackDirectoryHandle
	}
	return out
}
