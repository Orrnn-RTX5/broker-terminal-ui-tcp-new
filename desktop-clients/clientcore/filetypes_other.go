//go:build !windows

package clientcore

// registerRTX5FileTypes is a no-op on non-Windows platforms.
func registerRTX5FileTypes() {}

// setLocalOrrnnPathHidden is a no-op on non-Windows platforms (dot-prefixed
// directories such as .meta are already hidden by convention).
func setLocalOrrnnPathHidden(path string) {}
