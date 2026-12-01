package clientcore

// Legacy routing handles (lookup aliases, default route id, fallback directory handle).
//
// Precedence, identical in the desktop client and the web terminal server
// (highest first):
//
//	CLI flag > environment > config file > build-time -ldflags > built-in default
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
// The desktop client persists into client-config.json only the legacy keys that came from that
// file itself, written back verbatim (a wrong-type or invalid value is preserved unchanged);
// environment, flag and ldflags values are never written back.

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

// Environment variable names read by ResolveLegacyRouting.
const (
	EnvLegacyLookupAliases      = "BROKER_LEGACY_LOOKUP_ALIASES"
	EnvDefaultRouteID           = "BROKER_DEFAULT_ROUTE_ID"
	EnvFallbackDirectoryHandle  = "BROKER_FALLBACK_DIRECTORY_HANDLE"
	flagLegacyLookupAliases     = "lookup-aliases"
	flagDefaultRouteID          = "default-route-id"
	flagFallbackDirectoryHandle = "fallback-directory-handle"
)

// LegacyRouting carries the lookup-only handles that keep pre-existing installs working.
// An empty field means "not configured".
type LegacyRouting struct {
	// LookupAliases are launcher lookup aliases (matched case-insensitively, never displayed).
	LookupAliases []string
	// DefaultRouteID is the route id used when no broker id is known yet.
	DefaultRouteID string
	// FallbackDirectoryHandle is the raw directory handle used when no broker name is known yet.
	FallbackDirectoryHandle string

	// Derived by finalize (effective routing only): screening sets, built-ins always included.
	fallbackHandles []string // fallback handles that count as a lookup alias
	screenHandles   []string // every handle suppressed from captions, in legacy order
}

// builtinLegacyRouting holds the current in-code defaults.
var builtinLegacyRouting = newBuiltinLegacyRouting()

func newBuiltinLegacyRouting() *LegacyRouting {
	r := &LegacyRouting{
		LookupAliases:           []string{LegacyTerminalLookupAlias},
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
func (r *LegacyRouting) finalize() {
	r.fallbackHandles = dedupeFold(legacyBrokerLookupAlias, r.FallbackDirectoryHandle)
	handles := append([]string(nil), r.LookupAliases...)
	handles = append(handles, LegacyTerminalLookupAlias, legacyBrokerLookupAlias, r.FallbackDirectoryHandle, legacyBrokerLookupID, r.DefaultRouteID)
	r.screenHandles = dedupeFold(handles...)
}

// activeLegacyRouting is replaced once at startup and read lock-free afterwards.
var activeLegacyRouting atomic.Pointer[LegacyRouting]

func legacyRouting() *LegacyRouting {
	if r := activeLegacyRouting.Load(); r != nil {
		return r
	}
	return builtinLegacyRouting
}

// SetLegacyRouting installs the configured routing on top of the built-in defaults.
func SetLegacyRouting(configured LegacyRouting) {
	eff := MergeLegacyRouting(*builtinLegacyRouting, configured)
	eff.finalize()
	activeLegacyRouting.Store(&eff)
}

// ResetLegacyRouting restores the built-in defaults (tests).
func ResetLegacyRouting() { activeLegacyRouting.Store(nil) }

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

// CleanAliasList validates, de-duplicates (case-insensitive) and caps an alias list.
func CleanAliasList(in []string) []string {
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

// ParseAliasList splits a comma/semicolon separated list and validates it.
func ParseAliasList(csv string) []string {
	return CleanAliasList(strings.FieldsFunc(csv, func(r rune) bool { return r == ',' || r == ';' }))
}

// MergeLegacyRouting combines layers from lowest to highest precedence: aliases are added
// (first occurrence order, capped), single values come from the highest valid layer.
func MergeLegacyRouting(layers ...LegacyRouting) LegacyRouting {
	var out LegacyRouting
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
	out.LookupAliases = CleanAliasList(aliases)
	return out
}

func (r LegacyRouting) empty() bool {
	return len(CleanAliasList(r.LookupAliases)) == 0 && strings.TrimSpace(r.DefaultRouteID) == "" && strings.TrimSpace(r.FallbackDirectoryHandle) == ""
}

// ResolveLegacyRouting applies flag > env > file > ldflags. The result holds only configured
// values (no built-in defaults); pass it to SetLegacyRouting.
func ResolveLegacyRouting(ldflags, file, flags LegacyRouting, getenv func(string) string) LegacyRouting {
	env := LegacyRouting{
		LookupAliases:           ParseAliasList(getenv(EnvLegacyLookupAliases)),
		DefaultRouteID:          getenv(EnvDefaultRouteID),
		FallbackDirectoryHandle: getenv(EnvFallbackDirectoryHandle),
	}
	return MergeLegacyRouting(ldflags, file, env, flags)
}

// lookupAliasMatches reports whether trimmed equals a configured alias or the fallback handle.
func (r *LegacyRouting) lookupAliasMatches(trimmed string) bool {
	for _, f := range r.fallbackHandles {
		if strings.EqualFold(trimmed, f) {
			return true
		}
	}
	for _, a := range r.LookupAliases {
		if strings.EqualFold(trimmed, a) {
			return true
		}
	}
	return false
}

var legacyRoutingJSONKeys = []string{"legacy_lookup_aliases", "default_route_id", "fallback_directory_handle"}

// legacyRoutingRawKeys returns the legacy routing keys of client-config.json exactly as stored,
// so a rewrite of the file keeps them unchanged (including values ignored as invalid).
func legacyRoutingRawKeys(raw []byte) map[string]json.RawMessage {
	var doc map[string]json.RawMessage
	if json.Unmarshal(raw, &doc) != nil {
		return nil
	}
	var out map[string]json.RawMessage
	for _, k := range legacyRoutingJSONKeys {
		if v, ok := doc[k]; ok {
			if out == nil {
				out = make(map[string]json.RawMessage, 3)
			}
			out[k] = v
		}
	}
	return out
}

// parseLegacyRoutingJSON reads the optional legacy routing keys of client-config.json:
// legacy_lookup_aliases, default_route_id, fallback_directory_handle. A wrong type in one key
// ignores only that key (fixed log message, value never logged).
func parseLegacyRoutingJSON(raw []byte) LegacyRouting {
	var doc map[string]json.RawMessage
	if json.Unmarshal(raw, &doc) != nil {
		return LegacyRouting{}
	}
	var out LegacyRouting
	var aliases []string
	if v, ok := doc["legacy_lookup_aliases"]; ok {
		if json.Unmarshal(v, &aliases) != nil {
			log.Printf("client-config.json: ignoring legacy_lookup_aliases (invalid type)")
		} else {
			out.LookupAliases = CleanAliasList(aliases)
		}
	}
	readString := func(key string) string {
		v, ok := doc[key]
		if !ok {
			return ""
		}
		var s string
		if json.Unmarshal(v, &s) != nil {
			log.Printf("client-config.json: ignoring %s (invalid type)", key)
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
func (r *LegacyRouting) payloadExtras() map[string]any {
	out := map[string]any{}
	var aliases []string
	for _, a := range r.LookupAliases {
		if !strings.EqualFold(a, LegacyTerminalLookupAlias) {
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
