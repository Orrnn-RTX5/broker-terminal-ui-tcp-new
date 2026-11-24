package clientcore

import (
	"bytes"
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// MinTesterCacheMaxBytes is the minimum recommended production cache limit (20 GiB).
	MinTesterCacheMaxBytes int64 = 20 * 1024 * 1024 * 1024
	// MaxTesterCacheMaxBytes is the maximum recommended production cache limit (50 GiB).
	MaxTesterCacheMaxBytes int64 = 50 * 1024 * 1024 * 1024
	// DefaultTesterCacheMaxBytes defaults to 20 GiB when no limit is configured.
	DefaultTesterCacheMaxBytes int64 = MinTesterCacheMaxBytes
	// TesterCacheRoutePrefix is the loopback HTTP route prefix registered for Strategy Tester chunks.
	TesterCacheRoutePrefix = "/api/v2/tester-cache/"

	testerCacheChunksSubdir = "chunks"
	testerCacheTmpSubdir    = ".tmp"
	testerCacheIndexFile    = "_index.json"
	testerCacheCopyBufBytes = 64 * 1024
	testerCacheMaxKeyBytes  = 512
	testerCacheMaxSegments  = 16
)

var (
	ErrTesterCacheClosed           = errors.New("tester cache is closed")
	ErrTesterCacheKeyInvalid       = errors.New("invalid tester cache key")
	ErrTesterCacheNotFound         = errors.New("tester cache entry not found")
	ErrTesterCacheChecksumMismatch = errors.New("tester cache sha256 mismatch")
	ErrTesterCacheInvalidSHA256    = errors.New("invalid sha256 hex digest")
	ErrTesterCacheEntryTooLarge    = errors.New("tester cache entry exceeds max cache size")
	ErrTesterCacheRangeInvalid     = errors.New("tester cache byte range out of bounds")
)

// TesterCacheConfig configures the local disk LRU cache used by Strategy Tester
// for compiled daily RTXV4C4 tick chunks, M1 0xC3 blobs, and manifests.
type TesterCacheConfig struct {
	// Dir overrides the cache directory. When empty, DefaultTesterCacheDir()
	// resolves %LOCALAPPDATA%\RTX5\TesterCache (or OS cache dir fallback).
	Dir string
	// MaxBytes sets the maximum on-disk byte budget. Values <= 0 default to
	// DefaultTesterCacheMaxBytes (20 GiB). Positive values are honored directly
	// so tests and embedded setups can choose smaller budgets; user-facing GB
	// settings should pass through ClampTesterCacheLimitGB (20..50 GB).
	MaxBytes int64
}

// TesterCacheEntry records metadata for one cached binary chunk on disk.
type TesterCacheEntry struct {
	Key          string `json:"key"`
	RelPath      string `json:"rel_path"`
	Size         int64  `json:"size"`
	SHA256       string `json:"sha256"`
	CreatedAtMs  int64  `json:"created_at_ms"`
	LastAccessMs int64  `json:"last_access_ms"`
}

// TesterCacheStats summarizes current cache utilization and counters.
type TesterCacheStats struct {
	Dir               string             `json:"dir"`
	MaxBytes          int64              `json:"max_bytes"`
	UsedBytes         int64              `json:"used_bytes"`
	EntryCount        int                `json:"entry_count"`
	Hits              int64              `json:"hits"`
	Misses            int64              `json:"misses"`
	Evictions         int64              `json:"evictions"`
	CorruptionRejects int64              `json:"corruption_rejects"`
	Entries           []TesterCacheEntry `json:"entries,omitempty"`
}

type testerCacheNode struct {
	entry         TesterCacheEntry
	activeReaders int
	pendingDelete bool
	elem          *list.Element
}

type testerCacheIndexDisk struct {
	Version        int                `json:"version"`
	MaxBytes       int64              `json:"max_bytes"`
	GenSeq         uint64             `json:"gen_seq,omitempty"`
	UpdatedMs      int64              `json:"updated_ms"`
	Entries        []TesterCacheEntry `json:"entries"` // Ordered MRU -> LRU
	PendingDeletes []string           `json:"pending_deletes,omitempty"`
}

// TesterDiskCache manages an atomic, SHA-256-verified LRU disk cache at
// %LOCALAPPDATA%\RTX5\TesterCache with byte-range read support.
type TesterDiskCache struct {
	mu                sync.Mutex
	dir               string
	dataDir           string
	tmpDir            string
	indexPath         string
	maxBytes          int64
	usedBytes         int64
	genSeq            uint64
	lru               *list.List
	entries           map[string]*testerCacheNode
	pendingDeletes    map[*testerCacheNode]struct{}
	closed            bool
	hits              int64
	misses            int64
	evictions         int64
	corruptionRejects int64
}

// TesterCacheFile provides ref-counted io.ReadSeekCloser + io.ReaderAt access
// to a cached chunk while pinning the underlying disk generation against deletion.
type TesterCacheFile struct {
	cache     *TesterDiskCache
	node      *testerCacheNode
	entry     TesterCacheEntry
	file      *os.File
	closeOnce sync.Once
	closeErr  error
}

// DefaultTesterCacheDir resolves %LOCALAPPDATA%\RTX5\TesterCache on Windows,
// falling back to os.UserCacheDir() or os.TempDir() when LOCALAPPDATA is unset.
func DefaultTesterCacheDir() string {
	if localApp := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); localApp != "" {
		return filepath.Join(localApp, "RTX5", "TesterCache")
	}
	if userCache, err := os.UserCacheDir(); err == nil && strings.TrimSpace(userCache) != "" {
		return filepath.Join(userCache, "RTX5", "TesterCache")
	}
	return filepath.Join(os.TempDir(), "RTX5", "TesterCache")
}

// ClampTesterCacheLimitGB clamps a user-configured cache budget into [20, 50] GiB.
func ClampTesterCacheLimitGB(gb int) int64 {
	if gb <= 0 {
		return DefaultTesterCacheMaxBytes
	}
	if gb < 20 {
		gb = 20
	}
	if gb > 50 {
		gb = 50
	}
	return int64(gb) * 1024 * 1024 * 1024
}

// ClampTesterCacheLimitBytes clamps a byte budget into [20 GiB, 50 GiB].
func ClampTesterCacheLimitBytes(limit int64) int64 {
	if limit <= 0 {
		return DefaultTesterCacheMaxBytes
	}
	if limit < MinTesterCacheMaxBytes {
		return MinTesterCacheMaxBytes
	}
	if limit > MaxTesterCacheMaxBytes {
		return MaxTesterCacheMaxBytes
	}
	return limit
}

// DefaultTesterCacheConfig constructs a production config from environment
// overrides (RTX5_TESTER_CACHE_DIR, RTX5_TESTER_CACHE_LIMIT_GB).
func DefaultTesterCacheConfig() TesterCacheConfig {
	dir := strings.TrimSpace(os.Getenv("RTX5_TESTER_CACHE_DIR"))
	if dir == "" {
		dir = DefaultTesterCacheDir()
	}
	maxBytes := DefaultTesterCacheMaxBytes
	if rawGB := strings.TrimSpace(os.Getenv("RTX5_TESTER_CACHE_LIMIT_GB")); rawGB != "" {
		if gb, err := strconv.Atoi(rawGB); err == nil {
			maxBytes = ClampTesterCacheLimitGB(gb)
		}
	}
	return TesterCacheConfig{
		Dir:      dir,
		MaxBytes: maxBytes,
	}
}

// NewTesterDiskCache opens or initializes the local disk cache directory,
// cleans orphaned temp files, reconciles persisted LRU metadata, and enforces MaxBytes.
func NewTesterDiskCache(cfg TesterCacheConfig) (*TesterDiskCache, error) {
	dir := strings.TrimSpace(cfg.Dir)
	if dir == "" {
		dir = DefaultTesterCacheDir()
	}
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return nil, fmt.Errorf("resolve tester cache dir: %w", err)
	}
	maxBytes := cfg.MaxBytes
	if maxBytes <= 0 {
		maxBytes = DefaultTesterCacheMaxBytes
	}

	dataDir := filepath.Join(absDir, testerCacheChunksSubdir)
	tmpDir := filepath.Join(absDir, testerCacheTmpSubdir)
	if err := os.MkdirAll(dataDir, 0755); err != nil {
		return nil, fmt.Errorf("create tester cache data dir: %w", err)
	}
	if err := os.MkdirAll(tmpDir, 0755); err != nil {
		return nil, fmt.Errorf("create tester cache tmp dir: %w", err)
	}
	cleanupTempDir(tmpDir)

	c := &TesterDiskCache{
		dir:            absDir,
		dataDir:        dataDir,
		tmpDir:         tmpDir,
		indexPath:      filepath.Join(absDir, testerCacheIndexFile),
		maxBytes:       maxBytes,
		lru:            list.New(),
		entries:        make(map[string]*testerCacheNode),
		pendingDeletes: make(map[*testerCacheNode]struct{}),
	}
	if err := c.loadAndReconcile(); err != nil {
		return nil, err
	}
	return c, nil
}

func cleanupTempDir(tmpDir string) {
	entries, err := os.ReadDir(tmpDir)
	if err != nil {
		return
	}
	for _, ent := range entries {
		_ = os.RemoveAll(filepath.Join(tmpDir, ent.Name()))
	}
}

func isReservedWindowsBaseName(seg string) bool {
	base := seg
	if dot := strings.IndexByte(base, '.'); dot >= 0 {
		base = base[:dot]
	}
	switch strings.ToUpper(base) {
	case "CON", "PRN", "AUX", "NUL",
		"COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		return true
	default:
		return false
	}
}

// normalizeTesterCacheKey validates a chunk key (e.g. "EURUSD/2025/01.rtx4c")
// and prevents path traversal, absolute escapes, or invalid path characters.
func normalizeTesterCacheKey(raw string) (string, string, error) {
	return normalizeTesterCacheSegments(raw, testerCacheMaxKeyBytes)
}

func normalizeTesterCacheRelPath(raw string) (string, string, error) {
	return normalizeTesterCacheSegments(raw, testerCacheMaxKeyBytes+32)
}

func normalizeTesterCacheSegments(raw string, maxBytes int) (string, string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxBytes {
		return "", "", ErrTesterCacheKeyInvalid
	}
	if strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "\\") {
		return "", "", ErrTesterCacheKeyInvalid
	}
	slashKey := strings.ReplaceAll(trimmed, "\\", "/")
	parts := strings.Split(slashKey, "/")
	if len(parts) == 0 || len(parts) > testerCacheMaxSegments {
		return "", "", ErrTesterCacheKeyInvalid
	}
	for _, seg := range parts {
		if seg == "" || seg == "." || seg == ".." || isReservedWindowsBaseName(seg) {
			return "", "", ErrTesterCacheKeyInvalid
		}
		for i := 0; i < len(seg); i++ {
			b := seg[i]
			valid := (b >= 'a' && b <= 'z') ||
				(b >= 'A' && b <= 'Z') ||
				(b >= '0' && b <= '9') ||
				b == '.' || b == '_' || b == '-'
			if !valid {
				return "", "", ErrTesterCacheKeyInvalid
			}
		}
	}
	norm := strings.Join(parts, "/")
	rel := filepath.Join(parts...)
	return norm, rel, nil
}

func normalizeSHA256Hex(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) != 64 {
		return "", ErrTesterCacheInvalidSHA256
	}
	decoded, err := hex.DecodeString(trimmed)
	if err != nil || len(decoded) != sha256.Size {
		return "", ErrTesterCacheInvalidSHA256
	}
	return trimmed, nil
}

func (c *TesterDiskCache) resolveChunkPath(relPath string) (string, error) {
	full := filepath.Clean(filepath.Join(c.dataDir, relPath))
	rel, err := filepath.Rel(c.dataDir, full)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", ErrTesterCacheKeyInvalid
	}
	return full, nil
}

func hasGenerationSuffix(slashPath string) bool {
	base := slashPath
	if idx := strings.LastIndexByte(base, '/'); idx >= 0 {
		base = base[idx+1:]
	}
	dot := strings.LastIndex(base, ".g")
	if dot <= 0 || dot+2 >= len(base) {
		return false
	}
	for i := dot + 2; i < len(base); i++ {
		if base[i] < '0' || base[i] > '9' {
			return false
		}
	}
	return true
}

func (c *TesterDiskCache) loadAndReconcile() error {
	c.mu.Lock()
	defer c.mu.Unlock()

	indexLoaded := false
	seenKeys := make(map[string]struct{})
	trackedRelPaths := make(map[string]struct{})
	var pendingCleanup []string

	if raw, err := os.ReadFile(c.indexPath); err == nil && len(raw) > 0 {
		var diskIdx testerCacheIndexDisk
		if json.Unmarshal(raw, &diskIdx) == nil {
			indexLoaded = true
			if diskIdx.GenSeq > c.genSeq {
				c.genSeq = diskIdx.GenSeq
			}
			for _, ent := range diskIdx.Entries {
				normKey, defaultRel, kerr := normalizeTesterCacheKey(ent.Key)
				if kerr != nil {
					continue
				}
				if _, dup := seenKeys[normKey]; dup {
					continue
				}
				relSlash := strings.TrimSpace(ent.RelPath)
				relPath := defaultRel
				if relSlash != "" {
					normRelSlash, parsedRel, rerr := normalizeTesterCacheRelPath(relSlash)
					if rerr != nil {
						continue
					}
					relSlash = normRelSlash
					relPath = parsedRel
				} else {
					relSlash = normKey
				}
				fullPath, perr := c.resolveChunkPath(relPath)
				if perr != nil {
					continue
				}
				st, serr := os.Stat(fullPath)
				if serr != nil || st.IsDir() || st.Size() != ent.Size {
					if serr == nil && !st.IsDir() {
						_ = os.Remove(fullPath)
					}
					continue
				}
				shaHex, herr := normalizeSHA256Hex(ent.SHA256)
				if herr != nil || shaHex == "" {
					shaHex, herr = computeFileSHA256Hex(fullPath)
					if herr != nil {
						continue
					}
				}
				ent.Key = normKey
				ent.RelPath = relPath
				ent.SHA256 = shaHex
				node := &testerCacheNode{entry: ent}
				node.elem = c.lru.PushBack(node)
				c.entries[normKey] = node
				c.usedBytes += ent.Size
				seenKeys[normKey] = struct{}{}
				trackedRelPaths[relSlash] = struct{}{}
			}
			pendingCleanup = diskIdx.PendingDeletes
		}
	}

	// Delete any files that were pending deletion when the previous process exited.
	for _, pending := range pendingCleanup {
		normPendingSlash, relPending, perr := normalizeTesterCacheRelPath(pending)
		if perr != nil {
			continue
		}
		if _, active := trackedRelPaths[normPendingSlash]; active {
			continue
		}
		if fullPath, rerr := c.resolveChunkPath(relPending); rerr == nil {
			_ = os.Remove(fullPath)
			c.pruneEmptyParentsLocked(filepath.Dir(fullPath))
		}
	}

	// Reconcile any untracked files present under dataDir.
	_ = filepath.WalkDir(c.dataDir, func(p string, d os.DirEntry, walkErr error) error {
		if walkErr != nil || d == nil || d.IsDir() {
			return nil
		}
		relOS, err := filepath.Rel(c.dataDir, p)
		if err != nil {
			return nil
		}
		slashRel := filepath.ToSlash(relOS)
		if _, tracked := trackedRelPaths[slashRel]; tracked {
			return nil
		}
		if indexLoaded && hasGenerationSuffix(slashRel) {
			_ = os.Remove(p)
			c.pruneEmptyParentsLocked(filepath.Dir(p))
			return nil
		}
		normKey, relPath, kerr := normalizeTesterCacheKey(slashRel)
		if kerr != nil {
			_ = os.Remove(p)
			return nil
		}
		if _, exists := c.entries[normKey]; exists {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}
		shaHex, herr := computeFileSHA256Hex(p)
		if herr != nil {
			return nil
		}
		modMs := info.ModTime().UnixMilli()
		node := &testerCacheNode{
			entry: TesterCacheEntry{
				Key:          normKey,
				RelPath:      relPath,
				Size:         info.Size(),
				SHA256:       shaHex,
				CreatedAtMs:  modMs,
				LastAccessMs: modMs,
			},
		}
		node.elem = c.lru.PushBack(node)
		c.entries[normKey] = node
		c.usedBytes += info.Size()
		trackedRelPaths[slashRel] = struct{}{}
		return nil
	})

	c.evictToLimitLocked()
	return c.persistIndexLocked()
}

func computeFileSHA256Hex(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (c *TesterDiskCache) persistIndexLocked() error {
	entries := make([]TesterCacheEntry, 0, c.lru.Len())
	for el := c.lru.Front(); el != nil; el = el.Next() {
		node := el.Value.(*testerCacheNode)
		if node.pendingDelete {
			continue
		}
		entries = append(entries, node.entry)
	}
	var pending []string
	if len(c.pendingDeletes) > 0 {
		pending = make([]string, 0, len(c.pendingDeletes))
		for node := range c.pendingDeletes {
			pending = append(pending, filepath.ToSlash(node.entry.RelPath))
		}
	}
	payload := testerCacheIndexDisk{
		Version:        1,
		MaxBytes:       c.maxBytes,
		GenSeq:         c.genSeq,
		UpdatedMs:      time.Now().UnixMilli(),
		Entries:        entries,
		PendingDeletes: pending,
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(c.tmpDir, "index-*.json.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, werr := tmp.Write(raw); werr != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return werr
	}
	if cerr := tmp.Close(); cerr != nil {
		_ = os.Remove(tmpPath)
		return cerr
	}
	if rerr := os.Rename(tmpPath, c.indexPath); rerr != nil {
		_ = os.Remove(tmpPath)
		return rerr
	}
	return nil
}

// Dir returns the root cache directory on disk.
func (c *TesterDiskCache) Dir() string {
	return c.dir
}

// FilePath returns the resolved absolute disk path for the currently active generation of key.
func (c *TesterDiskCache) FilePath(key string) (string, error) {
	normKey, baseRelPath, err := normalizeTesterCacheKey(key)
	if err != nil {
		return "", err
	}
	c.mu.Lock()
	relPath := baseRelPath
	if node, ok := c.entries[normKey]; ok && !node.pendingDelete {
		relPath = node.entry.RelPath
	}
	c.mu.Unlock()
	return c.resolveChunkPath(relPath)
}

func (c *TesterDiskCache) isRelPathInUseLocked(relPath string) bool {
	for _, node := range c.entries {
		if node.entry.RelPath == relPath {
			return true
		}
	}
	for node := range c.pendingDeletes {
		if node.entry.RelPath == relPath {
			return true
		}
	}
	return false
}

func (c *TesterDiskCache) nextAvailableRelPathLocked(baseRelPath string) (string, string, error) {
	for {
		c.genSeq++
		cand := fmt.Sprintf("%s.g%d", baseRelPath, c.genSeq)
		if c.isRelPathInUseLocked(cand) {
			continue
		}
		targetPath, err := c.resolveChunkPath(cand)
		if err != nil {
			return "", "", err
		}
		if _, statErr := os.Stat(targetPath); errors.Is(statErr, os.ErrNotExist) {
			return cand, targetPath, nil
		}
	}
}

// PutBytes writes a byte slice atomically into the cache after verifying expectedSHA256 (if non-empty).
func (c *TesterDiskCache) PutBytes(ctx context.Context, key string, data []byte, expectedSHA256 string) (TesterCacheEntry, error) {
	return c.Put(ctx, key, bytes.NewReader(data), expectedSHA256)
}

// Put streams r to a temp file inside the cache directory while computing SHA-256,
// verifies expectedSHA256 (if non-empty) before atomically renaming into place,
// and evicts least-recently-used entries if needed to honor MaxBytes.
func (c *TesterDiskCache) Put(ctx context.Context, key string, r io.Reader, expectedSHA256 string) (TesterCacheEntry, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return TesterCacheEntry{}, err
	}
	normKey, baseRelPath, err := normalizeTesterCacheKey(key)
	if err != nil {
		return TesterCacheEntry{}, err
	}
	expectedHex, err := normalizeSHA256Hex(expectedSHA256)
	if err != nil {
		return TesterCacheEntry{}, err
	}
	if r == nil {
		return TesterCacheEntry{}, errors.New("nil chunk reader")
	}

	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return TesterCacheEntry{}, ErrTesterCacheClosed
	}
	maxBudget := c.maxBytes
	tmpDir := c.tmpDir
	c.mu.Unlock()

	if _, err := c.resolveChunkPath(baseRelPath); err != nil {
		return TesterCacheEntry{}, err
	}

	tmpFile, err := os.CreateTemp(tmpDir, "chunk-*.tmp")
	if err != nil {
		return TesterCacheEntry{}, fmt.Errorf("create temp chunk file: %w", err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	hasher := sha256.New()
	buf := make([]byte, testerCacheCopyBufBytes)
	var written int64
	for {
		if cerr := ctx.Err(); cerr != nil {
			_ = tmpFile.Close()
			return TesterCacheEntry{}, cerr
		}
		nr, rerr := r.Read(buf)
		if nr > 0 {
			written += int64(nr)
			if written > maxBudget {
				_ = tmpFile.Close()
				return TesterCacheEntry{}, ErrTesterCacheEntryTooLarge
			}
			if _, werr := tmpFile.Write(buf[:nr]); werr != nil {
				_ = tmpFile.Close()
				return TesterCacheEntry{}, fmt.Errorf("write temp chunk: %w", werr)
			}
			_, _ = hasher.Write(buf[:nr])
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			_ = tmpFile.Close()
			return TesterCacheEntry{}, fmt.Errorf("read chunk stream: %w", rerr)
		}
	}

	_ = tmpFile.Sync()
	if cerr := tmpFile.Close(); cerr != nil {
		return TesterCacheEntry{}, fmt.Errorf("close temp chunk: %w", cerr)
	}

	actualHex := hex.EncodeToString(hasher.Sum(nil))
	if expectedHex != "" && actualHex != expectedHex {
		c.mu.Lock()
		c.corruptionRejects++
		c.mu.Unlock()
		return TesterCacheEntry{}, fmt.Errorf("%w: expected %s got %s", ErrTesterCacheChecksumMismatch, expectedHex, actualHex)
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return TesterCacheEntry{}, ErrTesterCacheClosed
	}
	if written > c.maxBytes {
		return TesterCacheEntry{}, ErrTesterCacheEntryTooLarge
	}

	existing := c.entries[normKey]
	chosenRelPath := baseRelPath
	var targetPath string
	var pathErr error
	// Keep active reader handles isolated on Windows by allocating a fresh generational
	// backing file whenever baseRelPath is held by an existing or pending-delete reader.
	baseInUseByOther := false
	if existing != nil {
		if existing.activeReaders > 0 {
			baseInUseByOther = true
		} else {
			for pd := range c.pendingDeletes {
				if pd.entry.RelPath == baseRelPath {
					baseInUseByOther = true
					break
				}
			}
		}
	} else {
		baseInUseByOther = c.isRelPathInUseLocked(baseRelPath)
	}

	if baseInUseByOther {
		chosenRelPath, targetPath, pathErr = c.nextAvailableRelPathLocked(baseRelPath)
	} else {
		targetPath, pathErr = c.resolveChunkPath(chosenRelPath)
	}
	if pathErr != nil {
		return TesterCacheEntry{}, pathErr
	}

	if err := os.MkdirAll(filepath.Dir(targetPath), 0755); err != nil {
		return TesterCacheEntry{}, fmt.Errorf("create chunk parent dir: %w", err)
	}
	if err := os.Rename(tmpPath, targetPath); err != nil {
		return TesterCacheEntry{}, fmt.Errorf("atomic chunk rename: %w", err)
	}
	cleanupTmp = false

	if existing != nil {
		if existing.activeReaders == 0 && existing.entry.RelPath == chosenRelPath {
			// targetPath was atomically replaced in place; detach existing without deleting targetPath.
			c.detachNodeLocked(existing)
		} else {
			// Retire previous generation (removes immediately if activeReaders==0, else defers until final Close).
			c.removeNodeLocked(existing)
		}
	}

	nowMs := time.Now().UnixMilli()
	entry := TesterCacheEntry{
		Key:          normKey,
		RelPath:      chosenRelPath,
		Size:         written,
		SHA256:       actualHex,
		CreatedAtMs:  nowMs,
		LastAccessMs: nowMs,
	}
	node := &testerCacheNode{entry: entry}
	node.elem = c.lru.PushFront(node)
	c.entries[normKey] = node
	c.usedBytes += written
	c.evictToLimitExcludingLocked(node)
	_ = c.persistIndexLocked()
	return entry, nil
}

func (c *TesterDiskCache) evictToLimitLocked() {
	c.evictToLimitExcludingLocked(nil)
}

func (c *TesterDiskCache) evictToLimitExcludingLocked(protected *testerCacheNode) {
	if c.usedBytes <= c.maxBytes {
		return
	}
	for el := c.lru.Back(); el != nil && c.usedBytes > c.maxBytes; {
		prev := el.Prev()
		node := el.Value.(*testerCacheNode)
		if node == protected || node.activeReaders > 0 {
			el = prev
			continue
		}
		c.removeNodeLocked(node)
		c.evictions++
		el = prev
	}
}

func (c *TesterDiskCache) detachNodeLocked(node *testerCacheNode) {
	if node == nil {
		return
	}
	if node.elem != nil {
		c.lru.Remove(node.elem)
		node.elem = nil
	}
	if cur, ok := c.entries[node.entry.Key]; ok && cur == node {
		delete(c.entries, node.entry.Key)
		c.usedBytes -= node.entry.Size
		if c.usedBytes < 0 {
			c.usedBytes = 0
		}
	}
}

func (c *TesterDiskCache) removeNodeLocked(node *testerCacheNode) {
	if node == nil {
		return
	}
	c.detachNodeLocked(node)
	fullPath, err := c.resolveChunkPath(node.entry.RelPath)
	if err != nil {
		return
	}
	if node.activeReaders > 0 {
		node.pendingDelete = true
		c.pendingDeletes[node] = struct{}{}
		return
	}
	delete(c.pendingDeletes, node)
	node.pendingDelete = false
	if !c.isRelPathInUseLocked(node.entry.RelPath) {
		_ = os.Remove(fullPath)
		c.pruneEmptyParentsLocked(filepath.Dir(fullPath))
	}
}

func (c *TesterDiskCache) pruneEmptyParentsLocked(dir string) {
	for dir != "" && dir != c.dataDir && strings.HasPrefix(dir, c.dataDir+string(filepath.Separator)) {
		entries, err := os.ReadDir(dir)
		if err != nil || len(entries) > 0 {
			return
		}
		_ = os.Remove(dir)
		dir = filepath.Dir(dir)
	}
}

// Open opens a cached entry for reading/seeking, updating its LRU recency and
// pinning its backing generation until Close() is called.
func (c *TesterDiskCache) Open(key string) (*TesterCacheFile, error) {
	normKey, _, err := normalizeTesterCacheKey(key)
	if err != nil {
		return nil, err
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, ErrTesterCacheClosed
	}

	node, ok := c.entries[normKey]
	if !ok || node.pendingDelete {
		c.misses++
		return nil, ErrTesterCacheNotFound
	}
	fullPath, err := c.resolveChunkPath(node.entry.RelPath)
	if err != nil {
		c.misses++
		return nil, err
	}
	st, err := os.Stat(fullPath)
	if err != nil || st.IsDir() {
		c.removeNodeLocked(node)
		_ = c.persistIndexLocked()
		c.misses++
		return nil, ErrTesterCacheNotFound
	}
	if st.Size() != node.entry.Size {
		c.corruptionRejects++
		c.removeNodeLocked(node)
		_ = c.persistIndexLocked()
		return nil, fmt.Errorf("%w: size mismatch on disk (%d != %d)", ErrTesterCacheChecksumMismatch, st.Size(), node.entry.Size)
	}

	f, err := os.Open(fullPath)
	if err != nil {
		c.misses++
		return nil, err
	}

	node.activeReaders++
	node.entry.LastAccessMs = time.Now().UnixMilli()
	c.lru.MoveToFront(node.elem)
	c.hits++

	return &TesterCacheFile{
		cache: c,
		node:  node,
		entry: node.entry,
		file:  f,
	}, nil
}

// ReadRange reads up to length bytes starting at offset (or until EOF when length < 0).
func (c *TesterDiskCache) ReadRange(key string, offset, length int64) ([]byte, TesterCacheEntry, error) {
	if offset < 0 {
		return nil, TesterCacheEntry{}, ErrTesterCacheRangeInvalid
	}
	f, err := c.Open(key)
	if err != nil {
		return nil, TesterCacheEntry{}, err
	}
	defer f.Close()

	size := f.entry.Size
	if offset > size || (offset == size && size > 0 && length > 0) {
		return nil, f.entry, ErrTesterCacheRangeInvalid
	}
	toRead := size - offset
	if length >= 0 && length < toRead {
		toRead = length
	}
	if toRead <= 0 {
		return []byte{}, f.entry, nil
	}

	out := make([]byte, toRead)
	sr := io.NewSectionReader(f, offset, toRead)
	n, rerr := io.ReadFull(sr, out)
	if rerr != nil && !errors.Is(rerr, io.EOF) && !errors.Is(rerr, io.ErrUnexpectedEOF) {
		return nil, f.entry, rerr
	}
	return out[:n], f.entry, nil
}

// Verify recomputes the SHA-256 of the cached file on disk and compares it against
// the indexed SHA-256 (and expectedSHA256 if non-empty). Corrupted entries are
// automatically evicted from the cache.
func (c *TesterDiskCache) Verify(key string, expectedSHA256 string) (TesterCacheEntry, error) {
	normKey, _, err := normalizeTesterCacheKey(key)
	if err != nil {
		return TesterCacheEntry{}, err
	}
	expectedHex, err := normalizeSHA256Hex(expectedSHA256)
	if err != nil {
		return TesterCacheEntry{}, err
	}

	f, err := c.Open(normKey)
	if err != nil {
		return TesterCacheEntry{}, err
	}
	entry := f.entry
	if expectedHex != "" && entry.SHA256 != expectedHex {
		_ = f.Close()
		c.mu.Lock()
		c.corruptionRejects++
		c.mu.Unlock()
		return TesterCacheEntry{}, fmt.Errorf("%w: expected %s got %s", ErrTesterCacheChecksumMismatch, expectedHex, entry.SHA256)
	}

	h := sha256.New()
	_, copyErr := io.Copy(h, f)
	_ = f.Close()
	if copyErr != nil {
		return TesterCacheEntry{}, copyErr
	}
	actualHex := hex.EncodeToString(h.Sum(nil))
	if actualHex != entry.SHA256 || (expectedHex != "" && actualHex != expectedHex) {
		c.mu.Lock()
		c.corruptionRejects++
		if node, ok := c.entries[normKey]; ok && node == f.node {
			c.removeNodeLocked(node)
			_ = c.persistIndexLocked()
		}
		c.mu.Unlock()
		return TesterCacheEntry{}, fmt.Errorf("%w: disk checksum %s != %s", ErrTesterCacheChecksumMismatch, actualHex, entry.SHA256)
	}
	return entry, nil
}

// Stat returns metadata for key if present without mutating LRU recency.
func (c *TesterDiskCache) Stat(key string) (TesterCacheEntry, bool) {
	normKey, _, err := normalizeTesterCacheKey(key)
	if err != nil {
		return TesterCacheEntry{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	node, ok := c.entries[normKey]
	if !ok || node.pendingDelete {
		return TesterCacheEntry{}, false
	}
	return node.entry, true
}

// Has reports whether key is cached on disk with matching SHA-256 (if expectedSHA256 is non-empty).
func (c *TesterDiskCache) Has(key string, expectedSHA256 string) bool {
	expectedHex, err := normalizeSHA256Hex(expectedSHA256)
	if err != nil {
		return false
	}
	ent, ok := c.Stat(key)
	if !ok {
		return false
	}
	if expectedHex != "" && ent.SHA256 != expectedHex {
		return false
	}
	fullPath, err := c.resolveChunkPath(ent.RelPath)
	if err != nil {
		return false
	}
	st, err := os.Stat(fullPath)
	return err == nil && !st.IsDir() && st.Size() == ent.Size
}

// Delete removes key from the cache and disk.
func (c *TesterDiskCache) Delete(key string) (bool, error) {
	normKey, _, err := normalizeTesterCacheKey(key)
	if err != nil {
		return false, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return false, ErrTesterCacheClosed
	}
	node, ok := c.entries[normKey]
	if !ok {
		return false, nil
	}
	c.removeNodeLocked(node)
	_ = c.persistIndexLocked()
	return true, nil
}

// SetMaxBytes updates the cache byte budget and immediately runs LRU eviction if needed.
func (c *TesterDiskCache) SetMaxBytes(maxBytes int64) error {
	if maxBytes <= 0 {
		return errors.New("maxBytes must be > 0")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return ErrTesterCacheClosed
	}
	c.maxBytes = maxBytes
	c.evictToLimitLocked()
	return c.persistIndexLocked()
}

// Stats returns a snapshot of cache usage, counters, and optionally ordered MRU->LRU entries.
func (c *TesterDiskCache) Stats(includeEntries bool) TesterCacheStats {
	c.mu.Lock()
	defer c.mu.Unlock()
	st := TesterCacheStats{
		Dir:               c.dir,
		MaxBytes:          c.maxBytes,
		UsedBytes:         c.usedBytes,
		EntryCount:        len(c.entries),
		Hits:              c.hits,
		Misses:            c.misses,
		Evictions:         c.evictions,
		CorruptionRejects: c.corruptionRejects,
	}
	if includeEntries {
		st.Entries = make([]TesterCacheEntry, 0, c.lru.Len())
		for el := c.lru.Front(); el != nil; el = el.Next() {
			node := el.Value.(*testerCacheNode)
			if !node.pendingDelete {
				st.Entries = append(st.Entries, node.entry)
			}
		}
	}
	return st
}

// Close persists the LRU index and closes the cache instance.
func (c *TesterDiskCache) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil
	}
	err := c.persistIndexLocked()
	c.closed = true
	return err
}

func (c *TesterDiskCache) releaseReader(node *testerCacheNode) {
	if node == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if node.activeReaders > 0 {
		node.activeReaders--
	}
	changed := false
	if node.pendingDelete && node.activeReaders == 0 {
		delete(c.pendingDeletes, node)
		if !c.isRelPathInUseLocked(node.entry.RelPath) {
			if fullPath, err := c.resolveChunkPath(node.entry.RelPath); err == nil {
				_ = os.Remove(fullPath)
				c.pruneEmptyParentsLocked(filepath.Dir(fullPath))
			}
		}
		node.pendingDelete = false
		changed = true
	}
	prevEvictions := c.evictions
	if !c.closed {
		c.evictToLimitLocked()
	}
	if !c.closed && (changed || c.evictions != prevEvictions) {
		_ = c.persistIndexLocked()
	}
}

// Entry returns the metadata snapshot for this open cache file.
func (f *TesterCacheFile) Entry() TesterCacheEntry {
	return f.entry
}

func (f *TesterCacheFile) Read(p []byte) (int, error) {
	return f.file.Read(p)
}

func (f *TesterCacheFile) ReadAt(p []byte, off int64) (int, error) {
	return f.file.ReadAt(p, off)
}

func (f *TesterCacheFile) Seek(offset int64, whence int) (int64, error) {
	return f.file.Seek(offset, whence)
}

func (f *TesterCacheFile) Close() error {
	f.closeOnce.Do(func() {
		f.closeErr = f.file.Close()
		f.cache.releaseReader(f.node)
	})
	return f.closeErr
}

var (
	defaultTesterCacheOnce sync.Once
	defaultTesterCacheInst *TesterDiskCache
	defaultTesterCacheMux  *http.ServeMux
	defaultTesterCacheErr  error
)

// DefaultTesterCacheHandler returns a lazily initialized singleton http.ServeMux
// backed by DefaultTesterCacheConfig() (%LOCALAPPDATA%\RTX5\TesterCache), allowing
// client.go to route /api/v2/tester-cache/* in a single line.
func DefaultTesterCacheHandler() (http.Handler, error) {
	defaultTesterCacheOnce.Do(func() {
		cache, err := NewTesterDiskCache(DefaultTesterCacheConfig())
		if err != nil {
			defaultTesterCacheErr = err
			return
		}
		defaultTesterCacheInst = cache
		defaultTesterCacheMux = NewTesterCacheHandler(cache)
	})
	if defaultTesterCacheErr != nil {
		return nil, defaultTesterCacheErr
	}
	return defaultTesterCacheMux, nil
}

// NewTesterCacheHandler returns a standalone http.ServeMux wired with RegisterTesterCacheRoutes.
func NewTesterCacheHandler(cache *TesterDiskCache) *http.ServeMux {
	mux := http.NewServeMux()
	RegisterTesterCacheRoutes(mux, cache)
	return mux
}

// RegisterTesterCacheRoutes registers 127.0.0.1 loopback binary chunk and byte-range
// HTTP routes under /api/v2/tester-cache/* onto mux.
func RegisterTesterCacheRoutes(mux *http.ServeMux, cache *TesterDiskCache) {
	if mux == nil || cache == nil {
		return
	}

	mux.HandleFunc("/api/v2/tester-cache/stats", func(w http.ResponseWriter, r *http.Request) {
		if !handleTesterCORSAndPreflight(w, r) {
			return
		}
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		includeEntries := r.URL.Query().Get("include_entries") == "1" || strings.EqualFold(r.URL.Query().Get("include_entries"), "true")
		writeJSON(w, http.StatusOK, cache.Stats(includeEntries))
	})

	mux.HandleFunc("/api/v2/tester-cache/entries", func(w http.ResponseWriter, r *http.Request) {
		if !handleTesterCORSAndPreflight(w, r) {
			return
		}
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		writeJSON(w, http.StatusOK, cache.Stats(true))
	})

	mux.HandleFunc("/api/v2/tester-cache/config", func(w http.ResponseWriter, r *http.Request) {
		if !handleTesterCORSAndPreflight(w, r) {
			return
		}
		switch r.Method {
		case http.MethodGet:
			writeJSON(w, http.StatusOK, cache.Stats(false))
		case http.MethodPost, http.MethodPut:
			var req struct {
				LimitGB  int   `json:"limit_gb"`
				MaxBytes int64 `json:"max_bytes"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid json body"})
				return
			}
			targetLimit := req.MaxBytes
			if req.LimitGB > 0 {
				targetLimit = ClampTesterCacheLimitGB(req.LimitGB)
			}
			if targetLimit <= 0 {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "max_bytes or limit_gb must be positive"})
				return
			}
			if err := cache.SetMaxBytes(targetLimit); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "stats": cache.Stats(false)})
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})

	mux.HandleFunc("/api/v2/tester-cache/has", func(w http.ResponseWriter, r *http.Request) {
		if !handleTesterCORSAndPreflight(w, r) {
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			Keys []struct {
				Key    string `json:"key"`
				SHA256 string `json:"sha256"`
			} `json:"keys"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid json body"})
			return
		}
		present := make([]string, 0, len(req.Keys))
		missing := make([]string, 0, len(req.Keys))
		for _, item := range req.Keys {
			if cache.Has(item.Key, item.SHA256) {
				present = append(present, item.Key)
			} else {
				missing = append(missing, item.Key)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"present": present,
			"missing": missing,
		})
	})

	mux.HandleFunc("/api/v2/tester-cache/verify", func(w http.ResponseWriter, r *http.Request) {
		if !handleTesterCORSAndPreflight(w, r) {
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		key := strings.TrimSpace(r.URL.Query().Get("key"))
		expected := strings.TrimSpace(r.URL.Query().Get("sha256"))
		if r.Method == http.MethodPost && r.Body != nil {
			var body struct {
				Key    string `json:"key"`
				SHA256 string `json:"sha256"`
			}
			if json.NewDecoder(r.Body).Decode(&body) == nil {
				if key == "" {
					key = strings.TrimSpace(body.Key)
				}
				if expected == "" {
					expected = strings.TrimSpace(body.SHA256)
				}
			}
		}
		entry, err := cache.Verify(key, expected)
		if err != nil {
			status := http.StatusInternalServerError
			switch {
			case errors.Is(err, ErrTesterCacheKeyInvalid), errors.Is(err, ErrTesterCacheInvalidSHA256):
				status = http.StatusBadRequest
			case errors.Is(err, ErrTesterCacheNotFound):
				status = http.StatusNotFound
			case errors.Is(err, ErrTesterCacheChecksumMismatch):
				status = http.StatusUnprocessableEntity
			}
			writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "entry": entry})
	})

	chunkHandler := func(w http.ResponseWriter, r *http.Request) {
		handleTesterCacheChunkHTTP(w, r, cache)
	}
	mux.HandleFunc("/api/v2/tester-cache/chunks/", chunkHandler)
	mux.HandleFunc("/api/v2/tester-cache/chunks", chunkHandler)
}

// handleTesterCORSAndPreflight returns true if request processing should continue.
// It returns false when it has already sent a 403 Forbidden or 204 CORS preflight response.
func handleTesterCORSAndPreflight(w http.ResponseWriter, r *http.Request) bool {
	if !isLoopbackTesterOrigin(r) {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "forbidden non-loopback origin",
		})
		return false
	}
	if orig := strings.TrimSpace(r.Header.Get("Origin")); orig != "" {
		w.Header().Set("Access-Control-Allow-Origin", orig)
		w.Header().Set("Vary", "Origin")
		w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, PUT, POST, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Range, If-Range, X-RTX5-SHA256, X-Content-SHA256, X-SHA256")
		w.Header().Set("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length, ETag, X-RTX5-SHA256")
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return false
	}
	return true
}

func isLoopbackTesterOrigin(r *http.Request) bool {
	if r == nil {
		return false
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.User != nil || !strings.EqualFold(u.Scheme, "http") {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if host != "127.0.0.1" && host != "localhost" {
		return false
	}
	if port := u.Port(); port != "" {
		p, perr := strconv.Atoi(port)
		if perr != nil || p < 1 || p > 65535 {
			return false
		}
	}
	return true
}

func extractTesterCacheChunkKey(r *http.Request) string {
	p := r.URL.Path
	if strings.HasPrefix(p, "/api/v2/tester-cache/chunks/") {
		raw := strings.TrimPrefix(p, "/api/v2/tester-cache/chunks/")
		if raw != "" {
			return raw
		}
	}
	return r.URL.Query().Get("key")
}

func extractExpectedSHA256HeaderOrQuery(r *http.Request) string {
	for _, hdr := range []string{"X-RTX5-SHA256", "X-Content-SHA256", "X-SHA256"} {
		if v := strings.TrimSpace(r.Header.Get(hdr)); v != "" {
			return v
		}
	}
	return strings.TrimSpace(r.URL.Query().Get("sha256"))
}

func handleTesterCacheChunkHTTP(w http.ResponseWriter, r *http.Request, cache *TesterDiskCache) {
	if !handleTesterCORSAndPreflight(w, r) {
		return
	}

	key := extractTesterCacheChunkKey(r)
	switch r.Method {
	case http.MethodPut, http.MethodPost:
		expected := extractExpectedSHA256HeaderOrQuery(r)
		body := r.Body
		if body == nil {
			body = http.NoBody
		}
		entry, err := cache.Put(r.Context(), key, body, expected)
		if err != nil {
			status := http.StatusInternalServerError
			code := "CACHE_WRITE_FAILED"
			switch {
			case errors.Is(err, ErrTesterCacheKeyInvalid), errors.Is(err, ErrTesterCacheInvalidSHA256):
				status = http.StatusBadRequest
				code = "INVALID_REQUEST"
			case errors.Is(err, ErrTesterCacheChecksumMismatch):
				status = http.StatusUnprocessableEntity
				code = "SHA256_MISMATCH"
			case errors.Is(err, ErrTesterCacheEntryTooLarge):
				status = http.StatusRequestEntityTooLarge
				code = "ENTRY_TOO_LARGE"
			}
			writeJSON(w, status, map[string]any{"ok": false, "code": code, "error": err.Error()})
			return
		}
		st := cache.Stats(false)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"entry":      entry,
			"used_bytes": st.UsedBytes,
			"max_bytes":  st.MaxBytes,
		})

	case http.MethodGet, http.MethodHead:
		expected := extractExpectedSHA256HeaderOrQuery(r)
		verifyDisk := r.URL.Query().Get("verify") == "1" || strings.EqualFold(r.URL.Query().Get("verify"), "true")
		if verifyDisk || expected != "" {
			if _, err := cache.Verify(key, expected); err != nil {
				status := http.StatusInternalServerError
				switch {
				case errors.Is(err, ErrTesterCacheKeyInvalid), errors.Is(err, ErrTesterCacheInvalidSHA256):
					status = http.StatusBadRequest
				case errors.Is(err, ErrTesterCacheNotFound):
					status = http.StatusNotFound
				case errors.Is(err, ErrTesterCacheChecksumMismatch):
					status = http.StatusUnprocessableEntity
				}
				writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
				return
			}
		}

		f, err := cache.Open(key)
		if err != nil {
			status := http.StatusInternalServerError
			switch {
			case errors.Is(err, ErrTesterCacheKeyInvalid):
				status = http.StatusBadRequest
			case errors.Is(err, ErrTesterCacheNotFound):
				status = http.StatusNotFound
			case errors.Is(err, ErrTesterCacheChecksumMismatch):
				status = http.StatusUnprocessableEntity
			}
			writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		defer f.Close()

		entry := f.Entry()
		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Set("ETag", `"`+entry.SHA256+`"`)
		w.Header().Set("X-RTX5-SHA256", entry.SHA256)

		q := r.URL.Query()
		if r.Header.Get("Range") == "" && (q.Has("offset") || q.Has("length")) {
			serveExplicitQueryRange(w, r, f, entry)
			return
		}
		http.ServeContent(w, r, filepath.Base(entry.Key), time.UnixMilli(entry.CreatedAtMs), f)

	case http.MethodDelete:
		deleted, err := cache.Delete(key)
		if err != nil {
			status := http.StatusInternalServerError
			if errors.Is(err, ErrTesterCacheKeyInvalid) {
				status = http.StatusBadRequest
			}
			writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})

	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func serveExplicitQueryRange(w http.ResponseWriter, r *http.Request, f *TesterCacheFile, entry TesterCacheEntry) {
	q := r.URL.Query()
	var offset int64
	if rawOff := strings.TrimSpace(q.Get("offset")); rawOff != "" {
		parsed, err := strconv.ParseInt(rawOff, 10, 64)
		if err != nil || parsed < 0 {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", entry.Size))
			http.Error(w, "invalid offset", http.StatusRequestedRangeNotSatisfiable)
			return
		}
		offset = parsed
	}
	if offset > entry.Size || (offset == entry.Size && entry.Size > 0) {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", entry.Size))
		http.Error(w, "offset out of range", http.StatusRequestedRangeNotSatisfiable)
		return
	}
	length := entry.Size - offset
	if rawLen := strings.TrimSpace(q.Get("length")); rawLen != "" {
		parsed, err := strconv.ParseInt(rawLen, 10, 64)
		if err != nil || parsed < 0 {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", entry.Size))
			http.Error(w, "invalid length", http.StatusRequestedRangeNotSatisfiable)
			return
		}
		if parsed < length {
			length = parsed
		}
	}

	w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
	if length > 0 {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", offset, offset+length-1, entry.Size))
		w.WriteHeader(http.StatusPartialContent)
	} else {
		w.WriteHeader(http.StatusOK)
	}
	if r.Method == http.MethodHead || length == 0 {
		return
	}
	_, _ = io.Copy(w, io.NewSectionReader(f, offset, length))
}
