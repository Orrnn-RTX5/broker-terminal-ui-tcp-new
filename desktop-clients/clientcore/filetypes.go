package clientcore

import (
	"path/filepath"
)

// File-type registration plan (OS-agnostic, pure). The Windows implementation in
// filetypes_windows.go applies this plan under HKCU\Software\Classes so Explorer
// shows proper icons/type names for RTX5 script files (like MT5's .mq5/.ex5).

const (
	rtx5OrrnnProgID = "RTX5.OrrnnSource"
	rtx5Rx5ProgID   = "RTX5.Rx5Program"

	rtx5OrrnnTypeName = "RTX5 Source"
	rtx5Rx5TypeName   = "RTX5 Program"

	// Versioned filenames bust the Windows Explorer icon cache whenever the
	// embedded shield artwork changes so SHChangeNotify refreshes immediately.
	rtx5OrrnnIconFile = "orrnn-v2.ico"
	rtx5Rx5IconFile   = "rx5-v2.ico"
)

// fileTypeRegValue is a single string value to write under HKCU\<Key>.
// Name == "" denotes the key's default value.
type fileTypeRegValue struct {
	Key   string
	Name  string
	Value string
}

// rtx5IconsDir returns <userConfigDir>\RTX5-Terminal\icons.
func rtx5IconsDir(userConfigDir string) string {
	return filepath.Join(userConfigDir, "RTX5-Terminal", "icons")
}

// buildFileTypeRegistrationPlan returns the ordered list of HKCU registry string
// values required to associate .orrnn / .rx5 with RTX5 ProgIDs + icons.
// iconsDir is the directory holding orrnn-v2.ico and rx5-v2.ico.
func buildFileTypeRegistrationPlan(iconsDir string) []fileTypeRegValue {
	const classes = `Software\Classes\`
	orrnnIcon := filepath.Join(iconsDir, rtx5OrrnnIconFile)
	rx5Icon := filepath.Join(iconsDir, rtx5Rx5IconFile)
	return []fileTypeRegValue{
		// .orrnn extension → ProgID
		{Key: classes + `.orrnn`, Name: "", Value: rtx5OrrnnProgID},
		{Key: classes + `.orrnn`, Name: "Content Type", Value: "text/plain"},
		{Key: classes + `.orrnn`, Name: "PerceivedType", Value: "text"},
		{Key: classes + rtx5OrrnnProgID, Name: "", Value: rtx5OrrnnTypeName},
		{Key: classes + rtx5OrrnnProgID, Name: "FriendlyTypeName", Value: rtx5OrrnnTypeName},
		{Key: classes + rtx5OrrnnProgID + `\DefaultIcon`, Name: "", Value: orrnnIcon + ",0"},

		// .rx5 extension → ProgID
		{Key: classes + `.rx5`, Name: "", Value: rtx5Rx5ProgID},
		{Key: classes + `.rx5`, Name: "Content Type", Value: "application/octet-stream"},
		{Key: classes + rtx5Rx5ProgID, Name: "", Value: rtx5Rx5TypeName},
		{Key: classes + rtx5Rx5ProgID, Name: "FriendlyTypeName", Value: rtx5Rx5TypeName},
		{Key: classes + rtx5Rx5ProgID + `\DefaultIcon`, Name: "", Value: rx5Icon + ",0"},
	}
}
