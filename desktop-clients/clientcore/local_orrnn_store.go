package clientcore

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	localOrrnnRoutePrefix  = "/__rtx5_local_orrnn/"
	localOrrnnMaxSaveBytes = 16 << 20 // 16 MiB
	localOrrnnMaxOpenBytes = 1 << 20  // 1 MiB
)

const (
	// localOrrnnAlgosFolder is the on-disk folder that holds automated bots (Algos).
	localOrrnnAlgosFolder = "Algos"
	// localOrrnnLegacyAlgosFolder is the pre-rename on-disk name of the bot folder.
	// It is only used to migrate old installs and as a backwards-compatible wire
	// alias for the folder query/body parameter; it is never created.
	localOrrnnLegacyAlgosFolder = "Experts"
)

var allowedFolders = map[string]bool{
	"Indicators":          true,
	localOrrnnAlgosFolder: true,
	"Strategies":          true,
}

var localOrrnnFolderOrder = []string{"Indicators", localOrrnnAlgosFolder, "Strategies"}

type localOrrnnMeta struct {
	ScriptID  string `json:"scriptId"`
	Mode      string `json:"mode"`
	Title     string `json:"title"`
	Rx5Sha256 string `json:"rx5Sha256"`
}

type localOrrnnScriptItem struct {
	ID          string    `json:"id"`
	ScriptID    string    `json:"scriptId"`
	Name        string    `json:"name"`
	Folder      string    `json:"folder"`
	Mode        string    `json:"mode"`
	HasSource   bool      `json:"hasSource"`
	HasRx5      bool      `json:"hasRx5"`
	SourceOrrnn string    `json:"sourceOrrnn"`
	Rx5Sha256   string    `json:"rx5Sha256"`
	Rx5Size     int64     `json:"rx5Size"`
	UpdatedAt   string    `json:"updatedAt"`
	OrrnnPath   string    `json:"orrnnPath"`
	Rx5Path     string    `json:"rx5Path"`
	sortTime    time.Time `json:"-"`
}

type localOrrnnSaveRequest struct {
	ScriptID    string  `json:"scriptId"`
	Name        string  `json:"name"`
	Title       string  `json:"title"`
	Folder      string  `json:"folder"`
	Mode        string  `json:"mode"`
	SourceOrrnn *string `json:"sourceOrrnn"`
	Rx5Base64   string  `json:"rx5Base64"`
	Rx5Sha256   string  `json:"rx5Sha256"`
}

func defaultLocalOrrnnMode(folder string) string {
	switch folder {
	case "Indicators":
		return "indicator"
	case localOrrnnAlgosFolder:
		return "algo"
	case "Strategies":
		return "strategy"
	default:
		return "indicator"
	}
}

func (c *DesktopClient) resolveLocalOrrnnBaseDir() (string, error) {
	if c != nil && strings.TrimSpace(c.localOrrnnDirOverride) != "" {
		return filepath.Clean(strings.TrimSpace(c.localOrrnnDirOverride)), nil
	}
	cfgDir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("resolve user config dir: %w", err)
	}
	if strings.TrimSpace(cfgDir) == "" {
		return "", errors.New("user config dir is empty")
	}
	return filepath.Join(cfgDir, "RTX5-Terminal", "Orrnn"), nil
}

func (c *DesktopClient) ensureLocalOrrnnDirs() (string, error) {
	baseDir, err := c.resolveLocalOrrnnBaseDir()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(baseDir, 0o755); err != nil {
		return "", fmt.Errorf("create local orrnn base dir: %w", err)
	}
	// One-time (per process, per base dir) migration of the legacy bot folder
	// into Algos. Must run before Algos is created so a legacy-only install is a
	// cheap directory rename rather than a per-file merge.
	ensureLocalOrrnnLegacyAlgosMigrated(baseDir)
	for _, folder := range localOrrnnFolderOrder {
		subDir := filepath.Join(baseDir, folder)
		if err := os.MkdirAll(subDir, 0o755); err != nil {
			return "", fmt.Errorf("create local orrnn %s dir: %w", folder, err)
		}
	}
	return baseDir, nil
}

func validateLocalOrrnnFolder(folder string) (string, error) {
	f := strings.TrimSpace(folder)
	if f == localOrrnnLegacyAlgosFolder {
		// Backwards-compatible wire alias: older UI builds still send the legacy
		// folder name. It always resolves to the Algos folder on disk.
		f = localOrrnnAlgosFolder
	}
	if !allowedFolders[f] {
		return "", fmt.Errorf("invalid folder %q: allowed folders are Indicators, Algos, Strategies", folder)
	}
	return f, nil
}

// localOrrnnLegacyAlgosMigration reports what migrateLocalOrrnnLegacyAlgosDir did.
// Paths are relative to the legacy / Algos folder (e.g. "Bot.orrnn", ".meta/Bot.json").
type localOrrnnLegacyAlgosMigration struct {
	Renamed       bool     // legacy folder was renamed to Algos in one step
	Moved         []string // entries moved into Algos during a merge
	Conflicts     []string // entries left in the legacy folder (name already taken in Algos)
	LegacyRemoved bool     // legacy folder no longer exists
}

var (
	localOrrnnMigrateMu   sync.Mutex
	localOrrnnMigratedDir = map[string]bool{}
)

// ensureLocalOrrnnLegacyAlgosMigrated runs the legacy bot folder migration at
// most once per process for baseDir (retried on the next call if it errored).
func ensureLocalOrrnnLegacyAlgosMigrated(baseDir string) {
	key := filepath.Clean(baseDir)
	localOrrnnMigrateMu.Lock()
	defer localOrrnnMigrateMu.Unlock()
	if localOrrnnMigratedDir[key] {
		return
	}
	rep, err := migrateLocalOrrnnLegacyAlgosDir(key)
	algosDir := filepath.Join(key, localOrrnnAlgosFolder)
	legacyDir := filepath.Join(key, localOrrnnLegacyAlgosFolder)
	if err != nil {
		log.Printf("local orrnn: Algos folder migration failed (%s -> %s): %v", legacyDir, algosDir, err)
		return
	}
	localOrrnnMigratedDir[key] = true
	switch {
	case rep.Renamed:
		log.Printf("local orrnn: renamed legacy bot folder %s -> %s", legacyDir, algosDir)
	case len(rep.Moved) > 0 || len(rep.Conflicts) > 0:
		log.Printf("local orrnn: merged legacy bot folder into %s (%d moved, %d kept)", algosDir, len(rep.Moved), len(rep.Conflicts))
	}
	for _, rel := range rep.Conflicts {
		log.Printf("local orrnn: kept %q in %s because a file with that name already exists in %s (not overwritten)", rel, legacyDir, algosDir)
	}
}

// migrateLocalOrrnnLegacyAlgosDir moves <baseDir>/<legacy> into <baseDir>/Algos
// without ever overwriting or deleting user data:
//   - legacy missing                → no-op (idempotent).
//   - legacy present, Algos missing → rename legacy → Algos (hidden .meta goes along).
//   - both present                  → merge: each script (Name.orrnn, Name.rx5,
//     Name.meta.json, .meta/Name.json) moves as a unit only if none of those names
//     exist in Algos, so metadata stays paired with its source/binary. Other files
//     move only when the destination name is free. Conflicts stay in legacy.
//   - legacy (and its .meta) are removed only if they end up empty.
func migrateLocalOrrnnLegacyAlgosDir(baseDir string) (localOrrnnLegacyAlgosMigration, error) {
	var rep localOrrnnLegacyAlgosMigration
	legacyDir := filepath.Join(baseDir, localOrrnnLegacyAlgosFolder)
	algosDir := filepath.Join(baseDir, localOrrnnAlgosFolder)

	lst, err := os.Lstat(legacyDir)
	if err != nil {
		if os.IsNotExist(err) {
			rep.LegacyRemoved = true
			return rep, nil
		}
		return rep, err
	}
	if !lst.IsDir() {
		return rep, fmt.Errorf("legacy bot path %s is not a directory; left untouched", legacyDir)
	}

	ast, aerr := os.Lstat(algosDir)
	switch {
	case aerr != nil && os.IsNotExist(aerr):
		if rerr := os.Rename(legacyDir, algosDir); rerr == nil {
			rep.Renamed = true
			rep.LegacyRemoved = true
			return rep, nil
		}
		// Rename can fail if a file inside is open; fall back to a per-file merge.
		if merr := os.MkdirAll(algosDir, 0o755); merr != nil {
			return rep, merr
		}
	case aerr != nil:
		return rep, aerr
	case !ast.IsDir():
		return rep, fmt.Errorf("%s exists and is not a directory", algosDir)
	}

	if err := mergeLocalOrrnnLegacyAlgosDir(legacyDir, algosDir, &rep); err != nil {
		return rep, err
	}
	// os.Remove refuses to delete non-empty directories, so nothing is lost.
	_ = os.Remove(filepath.Join(legacyDir, localOrrnnMetaDirName))
	if rerr := os.Remove(legacyDir); rerr == nil {
		rep.LegacyRemoved = true
	}
	return rep, nil
}

// localOrrnnScriptBaseFromFile returns the script base name for a script-related
// file in a folder root (Name.orrnn, Name.rx5, Name.meta.json).
func localOrrnnScriptBaseFromFile(name string) (string, bool) {
	lower := strings.ToLower(name)
	for _, suffix := range []string{localOrrnnLegacyMetaSuffix, ".orrnn", ".rx5"} {
		if strings.HasSuffix(lower, suffix) && len(name) > len(suffix) {
			return name[:len(name)-len(suffix)], true
		}
	}
	return "", false
}

func localOrrnnPathExists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

// moveLocalOrrnnFileNoOverwrite moves a regular file only if dst does not exist.
// It prefers hard-link + remove (atomic no-clobber); falls back to a checked rename.
func moveLocalOrrnnFileNoOverwrite(src, dst string) (moved bool, err error) {
	if localOrrnnPathExists(dst) {
		return false, nil
	}
	if lerr := os.Link(src, dst); lerr == nil {
		if rerr := os.Remove(src); rerr != nil {
			// Both names now point at the same data; drop the new link so the
			// original stays authoritative.
			_ = os.Remove(dst)
			return false, rerr
		}
		return true, nil
	} else if os.IsExist(lerr) {
		return false, nil
	}
	if localOrrnnPathExists(dst) {
		return false, nil
	}
	if err := os.Rename(src, dst); err != nil {
		return false, err
	}
	return true, nil
}

// moveLocalOrrnnEntryNoOverwrite moves a file or directory from src to dst
// without overwriting. Directories that already exist at dst are merged
// recursively; anything that collides is recorded as a conflict.
func moveLocalOrrnnEntryNoOverwrite(src, dst, rel string, rep *localOrrnnLegacyAlgosMigration) error {
	sst, err := os.Lstat(src)
	if err != nil {
		return err
	}
	dst2, derr := os.Lstat(dst)
	if derr != nil && !os.IsNotExist(derr) {
		return derr
	}
	if derr == nil {
		if sst.IsDir() && dst2.IsDir() {
			entries, rerr := os.ReadDir(src)
			if rerr != nil {
				return rerr
			}
			for _, e := range entries {
				if err := moveLocalOrrnnEntryNoOverwrite(filepath.Join(src, e.Name()), filepath.Join(dst, e.Name()), filepath.ToSlash(filepath.Join(rel, e.Name())), rep); err != nil {
					return err
				}
			}
			_ = os.Remove(src) // only succeeds when empty
			return nil
		}
		rep.Conflicts = append(rep.Conflicts, rel)
		return nil
	}
	if sst.IsDir() {
		if err := os.Rename(src, dst); err != nil {
			return err
		}
		rep.Moved = append(rep.Moved, rel)
		return nil
	}
	moved, err := moveLocalOrrnnFileNoOverwrite(src, dst)
	if err != nil {
		return err
	}
	if moved {
		rep.Moved = append(rep.Moved, rel)
	} else {
		rep.Conflicts = append(rep.Conflicts, rel)
	}
	return nil
}

func mergeLocalOrrnnLegacyAlgosDir(srcDir, dstDir string, rep *localOrrnnLegacyAlgosMigration) error {
	entries, err := os.ReadDir(srcDir)
	if err != nil {
		return err
	}
	srcMeta := filepath.Join(srcDir, localOrrnnMetaDirName)
	dstMeta := filepath.Join(dstDir, localOrrnnMetaDirName)

	// Group script-related files (root Name.orrnn / Name.rx5 / Name.meta.json and
	// .meta/Name.json) by case-folded base name, using the real on-disk names.
	type scriptGroup struct {
		bases map[string]bool // distinct real-case base names
		rels  []string        // real relative paths in srcDir
	}
	groups := make(map[string]*scriptGroup)
	addToGroup := func(base, rel string) {
		key := strings.ToLower(base)
		g := groups[key]
		if g == nil {
			g = &scriptGroup{bases: make(map[string]bool)}
			groups[key] = g
		}
		g.bases[base] = true
		g.rels = append(g.rels, rel)
	}

	others := make([]string, 0)
	for _, e := range entries {
		name := e.Name()
		if name == localOrrnnMetaDirName && e.IsDir() {
			continue
		}
		if !e.IsDir() {
			if base, ok := localOrrnnScriptBaseFromFile(name); ok {
				addToGroup(base, name)
				continue
			}
		}
		others = append(others, name)
	}
	metaOthers := make([]string, 0)
	if metaEntries, merr := os.ReadDir(srcMeta); merr == nil {
		for _, e := range metaEntries {
			name := e.Name()
			if !e.IsDir() && strings.HasSuffix(strings.ToLower(name), ".json") && len(name) > len(".json") {
				addToGroup(name[:len(name)-len(".json")], filepath.Join(localOrrnnMetaDirName, name))
				continue
			}
			metaOthers = append(metaOthers, name)
		}
	} else if !os.IsNotExist(merr) {
		return merr
	}

	keys := make([]string, 0, len(groups))
	for k := range groups {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	for _, key := range keys {
		g := groups[key]
		sort.Strings(g.rels)
		// A script moves as a unit only if none of its names (any extension,
		// including metadata) are already taken in Algos; otherwise metadata
		// could end up paired with a different script.
		conflict := false
		for _, rel := range g.rels {
			if localOrrnnPathExists(filepath.Join(dstDir, rel)) {
				conflict = true
			}
		}
		for base := range g.bases {
			for _, rel := range []string{
				base + ".orrnn",
				base + ".rx5",
				base + localOrrnnLegacyMetaSuffix,
				filepath.Join(localOrrnnMetaDirName, base+".json"),
			} {
				if localOrrnnPathExists(filepath.Join(dstDir, rel)) {
					conflict = true
				}
			}
		}
		if conflict {
			for _, rel := range g.rels {
				rep.Conflicts = append(rep.Conflicts, filepath.ToSlash(rel))
			}
			continue
		}
		for _, rel := range g.rels {
			if strings.HasPrefix(rel, localOrrnnMetaDirName+string(filepath.Separator)) {
				if err := ensureLocalOrrnnMetaDir(dstMeta); err != nil {
					return err
				}
			}
			if err := moveLocalOrrnnEntryNoOverwrite(filepath.Join(srcDir, rel), filepath.Join(dstDir, rel), filepath.ToSlash(rel), rep); err != nil {
				return err
			}
		}
	}

	for _, name := range metaOthers {
		if err := ensureLocalOrrnnMetaDir(dstMeta); err != nil {
			return err
		}
		rel := filepath.Join(localOrrnnMetaDirName, name)
		if err := moveLocalOrrnnEntryNoOverwrite(filepath.Join(srcDir, rel), filepath.Join(dstDir, rel), filepath.ToSlash(rel), rep); err != nil {
			return err
		}
	}
	for _, name := range others {
		if err := moveLocalOrrnnEntryNoOverwrite(filepath.Join(srcDir, name), filepath.Join(dstDir, name), name, rep); err != nil {
			return err
		}
	}
	return nil
}

func validateLocalOrrnnNameChars(s string) error {
	if s == "." || s == ".." || strings.Contains(s, "..") {
		return errors.New("script name contains forbidden dot sequence")
	}
	for i := 0; i < len(s); i++ {
		b := s[i]
		if b < 0x20 || b == 0x7f {
			return errors.New("script name contains control or NUL character")
		}
		switch b {
		case '/', '\\', '<', '>', ':', '"', '|', '?', '*':
			return fmt.Errorf("script name contains invalid character %q", b)
		}
	}
	return nil
}

func sanitizeLocalOrrnnBaseName(name string) (string, error) {
	s := strings.TrimSpace(name)
	if s == "" {
		return "", errors.New("script name is required")
	}
	if err := validateLocalOrrnnNameChars(s); err != nil {
		return "", err
	}

	lower := strings.ToLower(s)
	switch {
	case strings.HasSuffix(lower, ".orrnn"):
		s = s[:len(s)-len(".orrnn")]
	case strings.HasSuffix(lower, ".rx5"):
		s = s[:len(s)-len(".rx5")]
	}

	s = strings.TrimSpace(s)
	if s == "" || s == "." || s == ".." {
		return "", errors.New("invalid script name")
	}
	if strings.HasSuffix(s, ".") {
		return "", errors.New("script name cannot end with a dot")
	}
	if err := validateLocalOrrnnNameChars(s); err != nil {
		return "", err
	}
	return s, nil
}

func resolveLocalOrrnnTargetPath(folderDir, fileName string) (string, error) {
	absDir, err := filepath.Abs(folderDir)
	if err != nil {
		return "", err
	}
	absTarget, err := filepath.Abs(filepath.Join(absDir, fileName))
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(absDir, absTarget)
	if err != nil {
		return "", err
	}
	if rel == "" || rel == "." || rel == ".." || filepath.IsAbs(rel) || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || strings.HasPrefix(rel, "..") {
		return "", errors.New("resolved path escapes folder directory")
	}
	return absTarget, nil
}

func writeLocalOrrnnFileAtomic(dir, targetPath string, data []byte, perm os.FileMode) error {
	tmp, err := os.CreateTemp(dir, ".orrnn-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if len(data) > 0 {
		if _, err := tmp.Write(data); err != nil {
			_ = tmp.Close()
			return err
		}
	}
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, targetPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// localOrrnnMetaDirName is the hidden per-folder subdirectory that holds
// script metadata so Explorer only shows <Name>.orrnn / <Name>.rx5.
const localOrrnnMetaDirName = ".meta"

// localOrrnnLegacyMetaSuffix is the old visible sidecar suffix (<Name>.meta.json).
const localOrrnnLegacyMetaSuffix = ".meta.json"

// localOrrnnMetaPaths returns the hidden meta dir, the new meta path
// (<folder>/.meta/<Name>.json) and the legacy sidecar path (<folder>/<Name>.meta.json).
func localOrrnnMetaPaths(folderDir, safeName string) (metaDir, metaPath, legacyPath string, err error) {
	metaDir, err = resolveLocalOrrnnTargetPath(folderDir, localOrrnnMetaDirName)
	if err != nil {
		return "", "", "", err
	}
	metaPath, err = resolveLocalOrrnnTargetPath(folderDir, filepath.Join(localOrrnnMetaDirName, safeName+".json"))
	if err != nil {
		return "", "", "", err
	}
	legacyPath, err = resolveLocalOrrnnTargetPath(folderDir, safeName+localOrrnnLegacyMetaSuffix)
	if err != nil {
		return "", "", "", err
	}
	return metaDir, metaPath, legacyPath, nil
}

// ensureLocalOrrnnMetaDir creates the hidden .meta directory and marks it hidden on Windows.
func ensureLocalOrrnnMetaDir(metaDir string) error {
	if err := os.MkdirAll(metaDir, 0o755); err != nil {
		return err
	}
	setLocalOrrnnPathHidden(metaDir)
	return nil
}

// migrateLocalOrrnnLegacyMeta moves a legacy <Name>.meta.json sidecar into
// <folder>/.meta/<Name>.json. If the new file already exists it wins and the
// legacy sidecar is removed. Errors are non-fatal (best effort).
func migrateLocalOrrnnLegacyMeta(folderDir, safeName string) {
	metaDir, metaPath, legacyPath, err := localOrrnnMetaPaths(folderDir, safeName)
	if err != nil {
		return
	}
	st, serr := os.Stat(legacyPath)
	if serr != nil || st.IsDir() {
		return
	}
	if err := ensureLocalOrrnnMetaDir(metaDir); err != nil {
		return
	}
	if _, nerr := os.Stat(metaPath); nerr == nil {
		_ = os.Remove(legacyPath)
		return
	}
	if rerr := os.Rename(legacyPath, metaPath); rerr != nil {
		// Fallback: copy + remove.
		if raw, rderr := os.ReadFile(legacyPath); rderr == nil {
			if werr := writeLocalOrrnnFileAtomic(metaDir, metaPath, raw, 0o644); werr == nil {
				_ = os.Remove(legacyPath)
			}
		}
	}
}

func readLocalOrrnnMeta(metaPath string) (localOrrnnMeta, bool) {
	raw, err := os.ReadFile(metaPath)
	if err != nil || len(raw) == 0 {
		return localOrrnnMeta{}, false
	}
	var meta localOrrnnMeta
	if err := json.Unmarshal(raw, &meta); err != nil {
		return localOrrnnMeta{}, false
	}
	return meta, true
}

func (c *DesktopClient) readLocalOrrnnScriptItemLocked(baseDir, folder, safeName string) (localOrrnnScriptItem, error) {
	folderDir, err := resolveLocalOrrnnTargetPath(baseDir, folder)
	if err != nil {
		return localOrrnnScriptItem{}, err
	}
	orrnnTarget, err := resolveLocalOrrnnTargetPath(folderDir, safeName+".orrnn")
	if err != nil {
		return localOrrnnScriptItem{}, err
	}
	rx5Target, err := resolveLocalOrrnnTargetPath(folderDir, safeName+".rx5")
	if err != nil {
		return localOrrnnScriptItem{}, err
	}
	migrateLocalOrrnnLegacyMeta(folderDir, safeName)
	_, metaTarget, _, err := localOrrnnMetaPaths(folderDir, safeName)
	if err != nil {
		return localOrrnnScriptItem{}, err
	}

	var (
		hasSource   bool
		sourceOrrnn string
		orrnnPath   string
		hasRx5      bool
		rx5Path     string
		rx5Size     int64
		rx5Sha      string
		rx5Bytes    []byte
		latestMod   time.Time
	)

	if st, serr := os.Stat(orrnnTarget); serr == nil && !st.IsDir() {
		data, rerr := os.ReadFile(orrnnTarget)
		if rerr != nil {
			return localOrrnnScriptItem{}, rerr
		}
		hasSource = true
		sourceOrrnn = string(data)
		orrnnPath = orrnnTarget
		if mt := st.ModTime().UTC(); mt.After(latestMod) {
			latestMod = mt
		}
	}

	if st, serr := os.Stat(rx5Target); serr == nil && !st.IsDir() {
		data, rerr := os.ReadFile(rx5Target)
		if rerr != nil {
			return localOrrnnScriptItem{}, rerr
		}
		hasRx5 = true
		rx5Bytes = data
		rx5Size = st.Size()
		rx5Path = rx5Target
		if mt := st.ModTime().UTC(); mt.After(latestMod) {
			latestMod = mt
		}
	}

	meta, hasMeta := readLocalOrrnnMeta(metaTarget)
	if hasMeta {
		if st, serr := os.Stat(metaTarget); serr == nil && !st.IsDir() {
			if mt := st.ModTime().UTC(); mt.After(latestMod) {
				latestMod = mt
			}
		}
	}

	scriptID := strings.TrimSpace(meta.ScriptID)
	if scriptID == "" {
		scriptID = "local:" + folder + "/" + safeName
	}
	mode := strings.TrimSpace(meta.Mode)
	if mode == "" {
		mode = defaultLocalOrrnnMode(folder)
	}
	if hasRx5 {
		rx5Sha = strings.ToLower(strings.TrimSpace(meta.Rx5Sha256))
		if rx5Sha == "" {
			sum := sha256.Sum256(rx5Bytes)
			rx5Sha = hex.EncodeToString(sum[:])
		}
	}

	if latestMod.IsZero() {
		latestMod = time.Now().UTC()
	}

	return localOrrnnScriptItem{
		ID:          "local:" + folder + "/" + safeName,
		ScriptID:    scriptID,
		Name:        safeName,
		Folder:      folder,
		Mode:        mode,
		HasSource:   hasSource,
		HasRx5:      hasRx5,
		SourceOrrnn: sourceOrrnn,
		Rx5Sha256:   rx5Sha,
		Rx5Size:     rx5Size,
		UpdatedAt:   latestMod.UTC().Format(time.RFC3339),
		OrrnnPath:   orrnnPath,
		Rx5Path:     rx5Path,
		sortTime:    latestMod.UTC(),
	}, nil
}

func (c *DesktopClient) serveLocalOrrnn(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Accept, Cache-Control, Authorization")

	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	sub := strings.TrimPrefix(r.URL.Path, localOrrnnRoutePrefix)
	switch sub {
	case "info":
		c.handleLocalOrrnnInfo(w, r)
	case "list":
		c.handleLocalOrrnnList(w, r)
	case "save":
		c.handleLocalOrrnnSave(w, r)
	case "rx5":
		c.handleLocalOrrnnRx5(w, r)
	case "delete":
		c.handleLocalOrrnnDelete(w, r)
	case "open-folder":
		c.handleLocalOrrnnOpenFolder(w, r)
	default:
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "unknown local orrnn endpoint"})
	}
}

func (c *DesktopClient) handleLocalOrrnnInfo(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	baseDir, err := c.ensureLocalOrrnnDirs()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	algosDir := filepath.Join(baseDir, localOrrnnAlgosFolder)
	writeJSON(w, http.StatusOK, map[string]any{
		"desktop":       true,
		"dataDir":       baseDir,
		"indicatorsDir": filepath.Join(baseDir, "Indicators"),
		"algosDir":      algosDir,
		// expertsDir: legacy key kept for older UI builds; points at Algos.
		"expertsDir":    algosDir,
		"strategiesDir": filepath.Join(baseDir, "Strategies"),
	})
}

func (c *DesktopClient) handleLocalOrrnnList(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	c.localOrrnnMu.Lock()
	defer c.localOrrnnMu.Unlock()

	baseDir, err := c.ensureLocalOrrnnDirs()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	scripts := make([]localOrrnnScriptItem, 0)
	for _, folder := range localOrrnnFolderOrder {
		folderDir, ferr := resolveLocalOrrnnTargetPath(baseDir, folder)
		if ferr != nil {
			continue
		}
		entries, rerr := os.ReadDir(folderDir)
		if rerr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": rerr.Error()})
			return
		}
		seen := make(map[string]bool)
		names := make([]string, 0)
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			fname := entry.Name()
			ext := strings.ToLower(filepath.Ext(fname))
			if ext != ".orrnn" && ext != ".rx5" {
				continue
			}
			rawBase := fname[:len(fname)-len(ext)]
			safeName, serr := sanitizeLocalOrrnnBaseName(rawBase)
			if serr != nil {
				continue
			}
			if !seen[safeName] {
				seen[safeName] = true
				names = append(names, safeName)
			}
		}
		for _, safeName := range names {
			item, ierr := c.readLocalOrrnnScriptItemLocked(baseDir, folder, safeName)
			if ierr != nil {
				continue
			}
			if !item.HasSource && !item.HasRx5 {
				continue
			}
			scripts = append(scripts, item)
		}
	}

	sort.Slice(scripts, func(i, j int) bool {
		if !scripts[i].sortTime.Equal(scripts[j].sortTime) {
			return scripts[i].sortTime.After(scripts[j].sortTime)
		}
		li := strings.ToLower(scripts[i].Name)
		lj := strings.ToLower(scripts[j].Name)
		if li != lj {
			return li < lj
		}
		if scripts[i].Name != scripts[j].Name {
			return scripts[i].Name < scripts[j].Name
		}
		return scripts[i].Folder < scripts[j].Folder
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"dataDir": baseDir,
		"scripts": scripts,
	})
}

func (c *DesktopClient) handleLocalOrrnnSave(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, localOrrnnMaxSaveBytes)

	var req localOrrnnSaveRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "request body exceeds 16 MiB limit"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json body"})
		return
	}

	folder, err := validateLocalOrrnnFolder(req.Folder)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	safeName, err := sanitizeLocalOrrnnBaseName(req.Name)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	rx5B64 := strings.TrimSpace(req.Rx5Base64)
	var rx5Bytes []byte
	hasRx5Write := false
	if rx5B64 != "" {
		rx5Bytes, err = base64.StdEncoding.DecodeString(rx5B64)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid rx5Base64"})
			return
		}
		hasRx5Write = true
	}

	c.localOrrnnMu.Lock()
	defer c.localOrrnnMu.Unlock()

	baseDir, err := c.ensureLocalOrrnnDirs()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	folderDir, err := resolveLocalOrrnnTargetPath(baseDir, folder)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	orrnnTarget, err := resolveLocalOrrnnTargetPath(folderDir, safeName+".orrnn")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	rx5Target, err := resolveLocalOrrnnTargetPath(folderDir, safeName+".rx5")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	migrateLocalOrrnnLegacyMeta(folderDir, safeName)
	metaDir, metaTarget, _, err := localOrrnnMetaPaths(folderDir, safeName)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	existingMeta, _ := readLocalOrrnnMeta(metaTarget)

	if req.SourceOrrnn == nil && !hasRx5Write {
		_, err1 := os.Stat(orrnnTarget)
		_, err2 := os.Stat(rx5Target)
		if err1 != nil && err2 != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "sourceOrrnn or rx5Base64 is required"})
			return
		}
	}

	if req.SourceOrrnn != nil {
		if err := writeLocalOrrnnFileAtomic(folderDir, orrnnTarget, []byte(*req.SourceOrrnn), 0o644); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
	}
	if hasRx5Write {
		if err := writeLocalOrrnnFileAtomic(folderDir, rx5Target, rx5Bytes, 0o644); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		sha := strings.ToLower(strings.TrimSpace(req.Rx5Sha256))
		if sha == "" {
			sum := sha256.Sum256(rx5Bytes)
			sha = hex.EncodeToString(sum[:])
		}
		existingMeta.Rx5Sha256 = sha
	} else {
		if rx5Disk, rerr := os.ReadFile(rx5Target); rerr == nil {
			if strings.TrimSpace(existingMeta.Rx5Sha256) == "" {
				sum := sha256.Sum256(rx5Disk)
				existingMeta.Rx5Sha256 = hex.EncodeToString(sum[:])
			}
		} else if os.IsNotExist(rerr) {
			existingMeta.Rx5Sha256 = ""
		}
	}

	if sid := strings.TrimSpace(req.ScriptID); sid != "" {
		existingMeta.ScriptID = sid
	} else if strings.TrimSpace(existingMeta.ScriptID) == "" {
		existingMeta.ScriptID = "local:" + folder + "/" + safeName
	}

	if mode := strings.TrimSpace(req.Mode); mode != "" {
		existingMeta.Mode = mode
	} else if strings.TrimSpace(existingMeta.Mode) == "" {
		existingMeta.Mode = defaultLocalOrrnnMode(folder)
	}

	if title := strings.TrimSpace(req.Title); title != "" {
		existingMeta.Title = title
	} else if strings.TrimSpace(existingMeta.Title) == "" {
		existingMeta.Title = safeName
	}

	metaJSON, err := json.MarshalIndent(existingMeta, "", "  ")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	metaJSON = append(metaJSON, '\n')
	if err := ensureLocalOrrnnMetaDir(metaDir); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	if err := writeLocalOrrnnFileAtomic(metaDir, metaTarget, metaJSON, 0o644); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	saved, err := c.readLocalOrrnnScriptItemLocked(baseDir, folder, safeName)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (c *DesktopClient) handleLocalOrrnnRx5(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}

	folder, err := validateLocalOrrnnFolder(r.URL.Query().Get("folder"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	safeName, err := sanitizeLocalOrrnnBaseName(r.URL.Query().Get("name"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	c.localOrrnnMu.Lock()
	defer c.localOrrnnMu.Unlock()

	baseDir, err := c.ensureLocalOrrnnDirs()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	folderDir, err := resolveLocalOrrnnTargetPath(baseDir, folder)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	rx5Target, err := resolveLocalOrrnnTargetPath(folderDir, safeName+".rx5")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	data, err := os.ReadFile(rx5Target)
	if err != nil {
		if os.IsNotExist(err) {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "rx5 file not found"})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (c *DesktopClient) handleLocalOrrnnDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}

	folder, err := validateLocalOrrnnFolder(r.URL.Query().Get("folder"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	safeName, err := sanitizeLocalOrrnnBaseName(r.URL.Query().Get("name"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	c.localOrrnnMu.Lock()
	defer c.localOrrnnMu.Unlock()

	baseDir, err := c.ensureLocalOrrnnDirs()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	folderDir, err := resolveLocalOrrnnTargetPath(baseDir, folder)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	_, metaTarget, legacyMetaTarget, merr := localOrrnnMetaPaths(folderDir, safeName)
	if merr != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": merr.Error()})
		return
	}
	targets := []string{metaTarget, legacyMetaTarget}
	for _, ext := range []string{".orrnn", ".rx5"} {
		target, perr := resolveLocalOrrnnTargetPath(folderDir, safeName+ext)
		if perr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": perr.Error()})
			return
		}
		targets = append(targets, target)
	}
	for _, target := range targets {
		if rerr := os.Remove(target); rerr != nil && !os.IsNotExist(rerr) {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": rerr.Error()})
			return
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

func (c *DesktopClient) handleLocalOrrnnOpenFolder(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}

	var req struct {
		Folder string `json:"folder"`
	}
	if r.Body != nil {
		r.Body = http.MaxBytesReader(w, r.Body, localOrrnnMaxOpenBytes)
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "request body too large"})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "failed to read request body"})
			return
		}
		if len(bytes.TrimSpace(raw)) > 0 {
			if err := json.Unmarshal(raw, &req); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json body"})
				return
			}
		}
	}

	baseDir, err := c.ensureLocalOrrnnDirs()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	targetDir := baseDir
	if strings.TrimSpace(req.Folder) != "" {
		folder, ferr := validateLocalOrrnnFolder(req.Folder)
		if ferr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": ferr.Error()})
			return
		}
		targetDir, ferr = resolveLocalOrrnnTargetPath(baseDir, folder)
		if ferr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": ferr.Error()})
			return
		}
		if merr := os.MkdirAll(targetDir, 0o755); merr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": merr.Error()})
			return
		}
	}

	if os.Getenv("RTX5_SKIP_OPEN_FOLDER") != "1" && (c == nil || !c.localOrrnnSkipOpenFolder) {
		var cmd *exec.Cmd
		switch runtime.GOOS {
		case "windows":
			cmd = exec.Command("explorer.exe", targetDir)
		case "darwin":
			cmd = exec.Command("open", targetDir)
		default:
			cmd = exec.Command("xdg-open", targetDir)
		}
		if err := cmd.Start(); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		go func() { _ = cmd.Wait() }()
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"opened": true,
		"path":   targetDir,
	})
}
