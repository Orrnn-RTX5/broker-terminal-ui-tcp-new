package clientcore

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"
)

// writeMigrationFile writes content to baseDir/rel, creating parent dirs.
func writeMigrationFile(t *testing.T, baseDir, rel, content string) {
	t.Helper()
	p := filepath.Join(baseDir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(p), err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", p, err)
	}
}

func readMigrationFile(t *testing.T, baseDir, rel string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(baseDir, filepath.FromSlash(rel)))
	if err != nil {
		t.Fatalf("read %s: %v", rel, err)
	}
	return string(raw)
}

func assertMigrationMissing(t *testing.T, baseDir, rel string) {
	t.Helper()
	if _, err := os.Lstat(filepath.Join(baseDir, filepath.FromSlash(rel))); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be absent, stat err = %v", rel, err)
	}
}

// snapshotMigrationTree returns rel-path -> content ("<dir>" for directories).
func snapshotMigrationTree(t *testing.T, root string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			out[rel] = "<dir>"
			return nil
		}
		raw, rerr := os.ReadFile(p)
		if rerr != nil {
			return rerr
		}
		out[rel] = string(raw)
		return nil
	})
	if err != nil {
		t.Fatalf("walk %s: %v", root, err)
	}
	return out
}

func sortedCopy(in []string) []string {
	out := append([]string(nil), in...)
	sort.Strings(out)
	return out
}

func TestLocalOrrnnAlgosMigration_FreshInstallCreatesAlgos(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)

	rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/list", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /list status = %d, body = %s", rec.Code, rec.Body.String())
	}
	for _, name := range []string{"Indicators", "Algos", "Strategies"} {
		st, err := os.Stat(filepath.Join(baseDir, name))
		if err != nil || !st.IsDir() {
			t.Fatalf("expected %s dir on fresh install (err=%v)", name, err)
		}
	}
	assertMigrationMissing(t, baseDir, localOrrnnLegacyAlgosFolder)

	// Direct migration on a fresh tree is a no-op.
	rep, err := migrateLocalOrrnnLegacyAlgosDir(baseDir)
	if err != nil {
		t.Fatalf("migrate on fresh tree: %v", err)
	}
	if rep.Renamed || len(rep.Moved) != 0 || len(rep.Conflicts) != 0 || !rep.LegacyRemoved {
		t.Fatalf("unexpected report on fresh tree: %+v", rep)
	}
}

func TestLocalOrrnnAlgosMigration_LegacyOnlyRenamesWithMetaIntact(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)
	legacy := localOrrnnLegacyAlgosFolder

	metaJSON, _ := json.Marshal(localOrrnnMeta{ScriptID: "scr-grid-7", Mode: "algo", Title: "Grid Bot", Rx5Sha256: "abc123"})
	writeMigrationFile(t, baseDir, legacy+"/GridBot.orrnn", "//@version=1\nalgo(\"Grid\")\n")
	writeMigrationFile(t, baseDir, legacy+"/GridBot.rx5", "RX5-GRID")
	writeMigrationFile(t, baseDir, legacy+"/.meta/GridBot.json", string(metaJSON))
	writeMigrationFile(t, baseDir, legacy+"/notes.txt", "user notes")
	writeMigrationFile(t, baseDir, legacy+"/sub/deep.orrnn", "deep")

	// Store initialisation (any endpoint) performs the migration.
	rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/list", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /list status = %d, body = %s", rec.Code, rec.Body.String())
	}

	assertMigrationMissing(t, baseDir, legacy)
	if got := readMigrationFile(t, baseDir, "Algos/GridBot.orrnn"); got != "//@version=1\nalgo(\"Grid\")\n" {
		t.Fatalf("Algos/GridBot.orrnn = %q", got)
	}
	if got := readMigrationFile(t, baseDir, "Algos/GridBot.rx5"); got != "RX5-GRID" {
		t.Fatalf("Algos/GridBot.rx5 = %q", got)
	}
	if got := readMigrationFile(t, baseDir, "Algos/.meta/GridBot.json"); got != string(metaJSON) {
		t.Fatalf("Algos/.meta/GridBot.json = %q, want %q", got, string(metaJSON))
	}
	if got := readMigrationFile(t, baseDir, "Algos/notes.txt"); got != "user notes" {
		t.Fatalf("Algos/notes.txt = %q", got)
	}
	if got := readMigrationFile(t, baseDir, "Algos/sub/deep.orrnn"); got != "deep" {
		t.Fatalf("Algos/sub/deep.orrnn = %q", got)
	}

	var payload struct {
		Scripts []localOrrnnScriptItem `json:"scripts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("unmarshal /list: %v", err)
	}
	if len(payload.Scripts) != 1 {
		t.Fatalf("len(scripts) = %d, want 1: %+v", len(payload.Scripts), payload.Scripts)
	}
	item := payload.Scripts[0]
	if item.Folder != "Algos" || item.ScriptID != "scr-grid-7" || item.Mode != "algo" || item.Rx5Sha256 != "abc123" {
		t.Fatalf("migrated item lost metadata pairing: %+v", item)
	}
	wantOrrnn := filepath.Join(baseDir, "Algos", "GridBot.orrnn")
	if item.OrrnnPath != wantOrrnn {
		t.Fatalf("orrnnPath = %q, want %q", item.OrrnnPath, wantOrrnn)
	}

	// Second run: no-op.
	before := snapshotMigrationTree(t, baseDir)
	rep, err := migrateLocalOrrnnLegacyAlgosDir(baseDir)
	if err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	if rep.Renamed || len(rep.Moved) != 0 || len(rep.Conflicts) != 0 {
		t.Fatalf("second run should be a no-op, got %+v", rep)
	}
	if after := snapshotMigrationTree(t, baseDir); !reflect.DeepEqual(before, after) {
		t.Fatalf("second run changed the tree:\nbefore=%v\nafter=%v", before, after)
	}
}

func TestLocalOrrnnAlgosMigration_BothPresentMergesWithoutOverwrite(t *testing.T) {
	baseDir := t.TempDir()
	legacy := localOrrnnLegacyAlgosFolder

	// Already in Algos (must never be overwritten).
	writeMigrationFile(t, baseDir, "Algos/Shared.orrnn", "NEW shared")
	writeMigrationFile(t, baseDir, "Algos/Half.orrnn", "NEW half source")
	writeMigrationFile(t, baseDir, "Algos/Ghost.rx5", "NEW ghost bin")
	writeMigrationFile(t, baseDir, "Algos/readme.txt", "NEW readme")

	// Legacy folder.
	writeMigrationFile(t, baseDir, legacy+"/Shared.orrnn", "OLD shared")
	writeMigrationFile(t, baseDir, legacy+"/.meta/Shared.json", `{"scriptId":"old-shared"}`)
	writeMigrationFile(t, baseDir, legacy+"/Unique.orrnn", "unique src")
	writeMigrationFile(t, baseDir, legacy+"/Unique.rx5", "unique bin")
	writeMigrationFile(t, baseDir, legacy+"/.meta/Unique.json", `{"scriptId":"unique-1"}`)
	writeMigrationFile(t, baseDir, legacy+"/Legacy Side.orrnn", "side src")
	writeMigrationFile(t, baseDir, legacy+"/Legacy Side.meta.json", `{"scriptId":"side-1"}`)
	// Half.rx5 is free in Algos, but Half.orrnn is taken: moving it would pair
	// an old binary with a different source, so the whole script stays.
	writeMigrationFile(t, baseDir, legacy+"/Half.rx5", "OLD half bin")
	// Orphan meta whose script name is taken in Algos stays put.
	writeMigrationFile(t, baseDir, legacy+"/.meta/Ghost.json", `{"scriptId":"ghost-old"}`)
	writeMigrationFile(t, baseDir, legacy+"/readme.txt", "OLD readme")
	writeMigrationFile(t, baseDir, legacy+"/extra.txt", "extra")

	rep, err := migrateLocalOrrnnLegacyAlgosDir(baseDir)
	if err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if rep.Renamed {
		t.Fatalf("must merge, not rename, when Algos exists: %+v", rep)
	}

	// Existing Algos content untouched.
	for rel, want := range map[string]string{
		"Algos/Shared.orrnn": "NEW shared",
		"Algos/Half.orrnn":   "NEW half source",
		"Algos/Ghost.rx5":    "NEW ghost bin",
		"Algos/readme.txt":   "NEW readme",
	} {
		if got := readMigrationFile(t, baseDir, rel); got != want {
			t.Fatalf("%s overwritten: got %q want %q", rel, got, want)
		}
	}
	assertMigrationMissing(t, baseDir, "Algos/.meta/Shared.json")
	assertMigrationMissing(t, baseDir, "Algos/Half.rx5")
	assertMigrationMissing(t, baseDir, "Algos/.meta/Ghost.json")

	// Free scripts moved as a unit with their metadata.
	for rel, want := range map[string]string{
		"Algos/Unique.orrnn":          "unique src",
		"Algos/Unique.rx5":            "unique bin",
		"Algos/.meta/Unique.json":     `{"scriptId":"unique-1"}`,
		"Algos/Legacy Side.orrnn":     "side src",
		"Algos/Legacy Side.meta.json": `{"scriptId":"side-1"}`,
		"Algos/extra.txt":             "extra",
	} {
		if got := readMigrationFile(t, baseDir, rel); got != want {
			t.Fatalf("%s = %q, want %q", rel, got, want)
		}
	}

	// Conflicts left in the legacy folder, untouched.
	for rel, want := range map[string]string{
		legacy + "/Shared.orrnn":      "OLD shared",
		legacy + "/.meta/Shared.json": `{"scriptId":"old-shared"}`,
		legacy + "/Half.rx5":          "OLD half bin",
		legacy + "/.meta/Ghost.json":  `{"scriptId":"ghost-old"}`,
		legacy + "/readme.txt":        "OLD readme",
	} {
		if got := readMigrationFile(t, baseDir, rel); got != want {
			t.Fatalf("conflict %s = %q, want %q", rel, got, want)
		}
	}
	for _, rel := range []string{"Unique.orrnn", "Unique.rx5", ".meta/Unique.json", "Legacy Side.orrnn", "Legacy Side.meta.json", "extra.txt"} {
		assertMigrationMissing(t, baseDir, legacy+"/"+rel)
	}
	if rep.LegacyRemoved {
		t.Fatalf("legacy folder must remain while it still holds conflicting files")
	}

	wantConflicts := []string{".meta/Ghost.json", ".meta/Shared.json", "Half.rx5", "Shared.orrnn", "readme.txt"}
	if got := sortedCopy(rep.Conflicts); !reflect.DeepEqual(got, wantConflicts) {
		t.Fatalf("conflicts = %v, want %v", got, wantConflicts)
	}
	wantMoved := []string{".meta/Unique.json", "Legacy Side.meta.json", "Legacy Side.orrnn", "Unique.orrnn", "Unique.rx5", "extra.txt"}
	if got := sortedCopy(rep.Moved); !reflect.DeepEqual(got, wantMoved) {
		t.Fatalf("moved = %v, want %v", got, wantMoved)
	}

	// Second run changes nothing and reports the same conflicts.
	before := snapshotMigrationTree(t, baseDir)
	rep2, err := migrateLocalOrrnnLegacyAlgosDir(baseDir)
	if err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	if len(rep2.Moved) != 0 || rep2.Renamed {
		t.Fatalf("second run moved files: %+v", rep2)
	}
	if got := sortedCopy(rep2.Conflicts); !reflect.DeepEqual(got, wantConflicts) {
		t.Fatalf("second run conflicts = %v, want %v", got, wantConflicts)
	}
	if after := snapshotMigrationTree(t, baseDir); !reflect.DeepEqual(before, after) {
		t.Fatalf("second run changed the tree:\nbefore=%v\nafter=%v", before, after)
	}
}

func TestLocalOrrnnAlgosMigration_BothPresentNoConflictsRemovesLegacy(t *testing.T) {
	baseDir := t.TempDir()
	legacy := localOrrnnLegacyAlgosFolder
	writeMigrationFile(t, baseDir, "Algos/Existing.orrnn", "existing")
	writeMigrationFile(t, baseDir, "Algos/.meta/Existing.json", `{"scriptId":"e"}`)
	writeMigrationFile(t, baseDir, legacy+"/Moved.orrnn", "moved")
	writeMigrationFile(t, baseDir, legacy+"/.meta/Moved.json", `{"scriptId":"m"}`)

	rep, err := migrateLocalOrrnnLegacyAlgosDir(baseDir)
	if err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if !rep.LegacyRemoved || len(rep.Conflicts) != 0 {
		t.Fatalf("expected empty legacy folder to be removed, got %+v", rep)
	}
	assertMigrationMissing(t, baseDir, legacy)
	if got := readMigrationFile(t, baseDir, "Algos/.meta/Moved.json"); got != `{"scriptId":"m"}` {
		t.Fatalf("moved meta = %q", got)
	}
	if got := readMigrationFile(t, baseDir, "Algos/.meta/Existing.json"); got != `{"scriptId":"e"}` {
		t.Fatalf("existing meta = %q", got)
	}
}

func TestLocalOrrnnAlgosMigration_InfoAndOpenFolderReportAlgos(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)
	writeMigrationFile(t, baseDir, localOrrnnLegacyAlgosFolder+"/Old.orrnn", "old")
	wantAlgos := filepath.Join(baseDir, "Algos")

	rec := doLocalOrrnnReq(t, dc, http.MethodGet, "/__rtx5_local_orrnn/info", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /info status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var info map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &info); err != nil {
		t.Fatalf("unmarshal /info: %v", err)
	}
	if info["algosDir"] != wantAlgos {
		t.Fatalf("algosDir = %v, want %q", info["algosDir"], wantAlgos)
	}
	if info["expertsDir"] != wantAlgos {
		t.Fatalf("legacy expertsDir key = %v, want Algos path %q", info["expertsDir"], wantAlgos)
	}
	assertMigrationMissing(t, baseDir, localOrrnnLegacyAlgosFolder)
	if got := readMigrationFile(t, baseDir, "Algos/Old.orrnn"); got != "old" {
		t.Fatalf("Algos/Old.orrnn = %q", got)
	}

	// open-folder for Algos and for the legacy wire alias both resolve to Algos.
	for _, folder := range []string{"Algos", localOrrnnLegacyAlgosFolder} {
		body, _ := json.Marshal(map[string]string{"folder": folder})
		orec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/open-folder", body)
		if orec.Code != http.StatusOK {
			t.Fatalf("open-folder %s status = %d, body = %s", folder, orec.Code, orec.Body.String())
		}
		var resp struct {
			Path string `json:"path"`
		}
		_ = json.Unmarshal(orec.Body.Bytes(), &resp)
		if resp.Path != wantAlgos {
			t.Fatalf("open-folder %s path = %q, want %q", folder, resp.Path, wantAlgos)
		}
	}
	assertMigrationMissing(t, baseDir, localOrrnnLegacyAlgosFolder)
}

func TestLocalOrrnnAlgosMigration_LegacyFolderAliasSavesIntoAlgos(t *testing.T) {
	dc, baseDir := newTestLocalOrrnnClient(t)
	body, _ := json.Marshal(map[string]any{
		"name":        "AliasBot",
		"folder":      localOrrnnLegacyAlgosFolder,
		"sourceOrrnn": "//@version=1\n",
	})
	rec := doLocalOrrnnReq(t, dc, http.MethodPost, "/__rtx5_local_orrnn/save", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /save status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var item localOrrnnScriptItem
	if err := json.Unmarshal(rec.Body.Bytes(), &item); err != nil {
		t.Fatalf("unmarshal save: %v", err)
	}
	if item.Folder != "Algos" || item.Mode != "algo" || item.ID != "local:Algos/AliasBot" {
		t.Fatalf("unexpected alias save item: %+v", item)
	}
	if got := readMigrationFile(t, baseDir, "Algos/AliasBot.orrnn"); got != "//@version=1\n" {
		t.Fatalf("Algos/AliasBot.orrnn = %q", got)
	}
	assertMigrationMissing(t, baseDir, localOrrnnLegacyAlgosFolder)

	rx5Rec := doLocalOrrnnReq(t, dc, http.MethodDelete, "/__rtx5_local_orrnn/delete?folder="+localOrrnnLegacyAlgosFolder+"&name=AliasBot", nil)
	if rx5Rec.Code != http.StatusOK {
		t.Fatalf("DELETE via alias status = %d, body = %s", rx5Rec.Code, rx5Rec.Body.String())
	}
	assertMigrationMissing(t, baseDir, "Algos/AliasBot.orrnn")
}
