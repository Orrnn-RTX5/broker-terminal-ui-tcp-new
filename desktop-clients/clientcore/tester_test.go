package clientcore

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func sha256HexBytes(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func TestTesterCacheConfigAndDefaultDir(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("LOCALAPPDATA", tmp)
	t.Setenv("RTX5_TESTER_CACHE_DIR", "")
	t.Setenv("RTX5_TESTER_CACHE_LIMIT_GB", "35")

	gotDir := DefaultTesterCacheDir()
	wantDir := filepath.Join(tmp, "RTX5", "TesterCache")
	if gotDir != wantDir {
		t.Fatalf("DefaultTesterCacheDir() = %q, want %q", gotDir, wantDir)
	}

	if got := ClampTesterCacheLimitGB(5); got != 20*1024*1024*1024 {
		t.Fatalf("ClampTesterCacheLimitGB(5) = %d, want 20 GiB", got)
	}
	if got := ClampTesterCacheLimitGB(35); got != 35*1024*1024*1024 {
		t.Fatalf("ClampTesterCacheLimitGB(35) = %d, want 35 GiB", got)
	}
	if got := ClampTesterCacheLimitGB(90); got != 50*1024*1024*1024 {
		t.Fatalf("ClampTesterCacheLimitGB(90) = %d, want 50 GiB", got)
	}

	cfg := DefaultTesterCacheConfig()
	if cfg.Dir != wantDir {
		t.Fatalf("DefaultTesterCacheConfig().Dir = %q, want %q", cfg.Dir, wantDir)
	}
	if cfg.MaxBytes != 35*1024*1024*1024 {
		t.Fatalf("DefaultTesterCacheConfig().MaxBytes = %d, want 35 GiB", cfg.MaxBytes)
	}
}

func TestTesterDiskCache_AtomicPutAndLRUEviction(t *testing.T) {
	dir := t.TempDir()
	// Place an orphaned temp file to verify startup cleanup.
	tmpSub := filepath.Join(dir, testerCacheTmpSubdir)
	if err := os.MkdirAll(tmpSub, 0755); err != nil {
		t.Fatal(err)
	}
	orphan := filepath.Join(tmpSub, "orphan.tmp")
	if err := os.WriteFile(orphan, []byte("stale"), 0644); err != nil {
		t.Fatal(err)
	}

	cache, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 100,
	})
	if err != nil {
		t.Fatalf("NewTesterDiskCache: %v", err)
	}
	if _, statErr := os.Stat(orphan); !os.IsNotExist(statErr) {
		t.Fatalf("expected orphan temp file to be removed on init, statErr=%v", statErr)
	}

	ctx := context.Background()
	p1 := bytes.Repeat([]byte("A"), 40)
	p2 := bytes.Repeat([]byte("B"), 40)
	p3 := bytes.Repeat([]byte("C"), 40)

	if _, err := cache.PutBytes(ctx, "EURUSD/2025/day01.rtx4c", p1, sha256HexBytes(p1)); err != nil {
		t.Fatalf("PutBytes day01: %v", err)
	}
	if _, err := cache.PutBytes(ctx, "EURUSD/2025/day02.rtx4c", p2, sha256HexBytes(p2)); err != nil {
		t.Fatalf("PutBytes day02: %v", err)
	}

	// Touch day01 via ReadRange so day02 becomes the LRU item.
	gotSlice, _, err := cache.ReadRange("EURUSD/2025/day01.rtx4c", 5, 10)
	if err != nil {
		t.Fatalf("ReadRange day01: %v", err)
	}
	if !bytes.Equal(gotSlice, p1[5:15]) {
		t.Fatalf("ReadRange mismatch: got %q", gotSlice)
	}

	// Inserting day03 (40B) pushes total to 120B > 100B, evicting day02.
	if _, err := cache.PutBytes(ctx, "EURUSD/2025/day03.rtx4c", p3, sha256HexBytes(p3)); err != nil {
		t.Fatalf("PutBytes day03: %v", err)
	}

	if cache.Has("EURUSD/2025/day02.rtx4c", "") {
		t.Fatal("expected LRU entry day02 to be evicted")
	}
	day02Path, err := cache.FilePath("EURUSD/2025/day02.rtx4c")
	if err != nil {
		t.Fatal(err)
	}
	if _, statErr := os.Stat(day02Path); !os.IsNotExist(statErr) {
		t.Fatalf("expected evicted file %q to be deleted from disk", day02Path)
	}
	if !cache.Has("EURUSD/2025/day01.rtx4c", sha256HexBytes(p1)) {
		t.Fatal("expected MRU entry day01 to remain cached")
	}
	if !cache.Has("EURUSD/2025/day03.rtx4c", sha256HexBytes(p3)) {
		t.Fatal("expected newly inserted entry day03 to remain cached")
	}

	st := cache.Stats(true)
	if st.UsedBytes != 80 || st.EntryCount != 2 || st.Evictions != 1 {
		t.Fatalf("unexpected stats after eviction: %+v", st)
	}

	// Entry larger than MaxBytes must be rejected without evicting existing entries.
	tooBig := bytes.Repeat([]byte("Z"), 101)
	if _, err := cache.PutBytes(ctx, "EURUSD/2025/huge.rtx4c", tooBig, ""); !errors.Is(err, ErrTesterCacheEntryTooLarge) {
		t.Fatalf("expected ErrTesterCacheEntryTooLarge, got %v", err)
	}
	if cache.Stats(false).EntryCount != 2 {
		t.Fatal("oversized write must not evict existing valid entries")
	}

	if err := cache.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	// Reopen from disk and confirm LRU index + files persist cleanly.
	reopened, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 100,
	})
	if err != nil {
		t.Fatalf("reopen NewTesterDiskCache: %v", err)
	}
	defer reopened.Close()
	if !reopened.Has("EURUSD/2025/day01.rtx4c", sha256HexBytes(p1)) ||
		!reopened.Has("EURUSD/2025/day03.rtx4c", sha256HexBytes(p3)) ||
		reopened.Has("EURUSD/2025/day02.rtx4c", "") {
		t.Fatalf("reopened cache state mismatch: %+v", reopened.Stats(true))
	}
}

func TestTesterDiskCache_SHA256IntegrityAndKeyValidation(t *testing.T) {
	dir := t.TempDir()
	cache, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 1024 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer cache.Close()

	ctx := context.Background()
	payload := []byte("RTXV4C4-valid-tick-chunk-payload-0123456789")
	wrongHash := strings.Repeat("0", 64)

	if _, err := cache.PutBytes(ctx, "GBPUSD/2025/bad.rtx4c", payload, wrongHash); !errors.Is(err, ErrTesterCacheChecksumMismatch) {
		t.Fatalf("expected ErrTesterCacheChecksumMismatch on bad put, got %v", err)
	}
	if cache.Has("GBPUSD/2025/bad.rtx4c", "") {
		t.Fatal("rejected chunk must not exist in cache")
	}
	badPath, _ := cache.FilePath("GBPUSD/2025/bad.rtx4c")
	if _, statErr := os.Stat(badPath); !os.IsNotExist(statErr) {
		t.Fatal("rejected chunk must not remain on disk")
	}
	if _, err := cache.PutBytes(ctx, "GBPUSD/2025/bad2.rtx4c", payload, "not-hex"); !errors.Is(err, ErrTesterCacheInvalidSHA256) {
		t.Fatalf("expected ErrTesterCacheInvalidSHA256, got %v", err)
	}

	// Write a valid entry, then corrupt its bytes on disk with identical byte length.
	validKey := "GBPUSD/2025/corrupt.rtx4c"
	ent, err := cache.PutBytes(ctx, validKey, payload, sha256HexBytes(payload))
	if err != nil {
		t.Fatalf("PutBytes valid: %v", err)
	}
	fullPath, err := cache.FilePath(validKey)
	if err != nil {
		t.Fatal(err)
	}
	tampered := append([]byte(nil), payload...)
	tampered[0] ^= 0xff
	if err := os.WriteFile(fullPath, tampered, 0644); err != nil {
		t.Fatal(err)
	}

	if _, err := cache.Verify(validKey, ent.SHA256); !errors.Is(err, ErrTesterCacheChecksumMismatch) {
		t.Fatalf("expected ErrTesterCacheChecksumMismatch after disk tampering, got %v", err)
	}
	if cache.Has(validKey, "") {
		t.Fatal("corrupted chunk must be evicted after failed Verify")
	}
	if _, statErr := os.Stat(fullPath); !os.IsNotExist(statErr) {
		t.Fatal("corrupted chunk file must be removed from disk")
	}

	// Reject path traversal & invalid keys.
	badKeys := []string{
		"",
		"../secret.bin",
		"EURUSD/../../secret.bin",
		"/etc/passwd",
		`..\windows\win.ini`,
		"EURUSD/CON/day.rtx4c",
		"EURUSD/bad:name.rtx4c",
	}
	for _, k := range badKeys {
		if _, err := cache.PutBytes(ctx, k, payload, ""); !errors.Is(err, ErrTesterCacheKeyInvalid) {
			t.Fatalf("expected ErrTesterCacheKeyInvalid for %q, got %v", k, err)
		}
	}
}

func TestTesterDiskCache_HTTPRoutesAndByteRangeServing(t *testing.T) {
	cache, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      t.TempDir(),
		MaxBytes: 1024 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer cache.Close()

	srv := httptest.NewServer(NewTesterCacheHandler(cache))
	defer srv.Close()
	client := srv.Client()

	// Reject non-loopback Origin header.
	evilReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/v2/tester-cache/stats", nil)
	evilReq.Header.Set("Origin", "https://attacker.example.com")
	evilResp, err := client.Do(evilReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = evilResp.Body.Close()
	if evilResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for non-loopback origin, got %d", evilResp.StatusCode)
	}

	chunkData := []byte("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz")
	chunkSHA := sha256HexBytes(chunkData)
	chunkURL := srv.URL + "/api/v2/tester-cache/chunks/USDJPY/2025/2025-02-01.rtx4c"

	// PUT with mismatched SHA-256 must fail with 422.
	badPut, _ := http.NewRequest(http.MethodPut, chunkURL, bytes.NewReader(chunkData))
	badPut.Header.Set("X-RTX5-SHA256", strings.Repeat("a", 64))
	badResp, err := client.Do(badPut)
	if err != nil {
		t.Fatal(err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for SHA mismatch PUT, got %d", badResp.StatusCode)
	}

	// PUT with valid SHA-256 and loopback Origin succeeds.
	goodPut, _ := http.NewRequest(http.MethodPut, chunkURL, bytes.NewReader(chunkData))
	goodPut.Header.Set("Origin", "http://127.0.0.1:18400")
	goodPut.Header.Set("X-RTX5-SHA256", chunkSHA)
	goodResp, err := client.Do(goodPut)
	if err != nil {
		t.Fatal(err)
	}
	_ = goodResp.Body.Close()
	if goodResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for valid PUT, got %d", goodResp.StatusCode)
	}
	if gotCORS := goodResp.Header.Get("Access-Control-Allow-Origin"); gotCORS != "http://127.0.0.1:18400" {
		t.Fatalf("unexpected CORS header: %q", gotCORS)
	}

	// Batch /has check.
	hasBody := fmt.Sprintf(`{"keys":[{"key":"USDJPY/2025/2025-02-01.rtx4c","sha256":%q},{"key":"USDJPY/2025/missing.rtx4c","sha256":""}]}`, chunkSHA)
	hasResp, err := client.Post(srv.URL+"/api/v2/tester-cache/has", "application/json", strings.NewReader(hasBody))
	if err != nil {
		t.Fatal(err)
	}
	var hasDoc struct {
		OK      bool     `json:"ok"`
		Present []string `json:"present"`
		Missing []string `json:"missing"`
	}
	if err := json.NewDecoder(hasResp.Body).Decode(&hasDoc); err != nil {
		t.Fatal(err)
	}
	_ = hasResp.Body.Close()
	if !hasDoc.OK || len(hasDoc.Present) != 1 || hasDoc.Present[0] != "USDJPY/2025/2025-02-01.rtx4c" || len(hasDoc.Missing) != 1 {
		t.Fatalf("unexpected /has response: %+v", hasDoc)
	}

	// RFC Range: bytes=10-25
	rangeReq, _ := http.NewRequest(http.MethodGet, chunkURL, nil)
	rangeReq.Header.Set("Range", "bytes=10-25")
	rangeResp, err := client.Do(rangeReq)
	if err != nil {
		t.Fatal(err)
	}
	rangeBytes, _ := io.ReadAll(rangeResp.Body)
	_ = rangeResp.Body.Close()
	if rangeResp.StatusCode != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d", rangeResp.StatusCode)
	}
	if !bytes.Equal(rangeBytes, chunkData[10:26]) {
		t.Fatalf("range bytes mismatch: got %q want %q", rangeBytes, chunkData[10:26])
	}
	wantCR := fmt.Sprintf("bytes 10-25/%d", len(chunkData))
	if gotCR := rangeResp.Header.Get("Content-Range"); gotCR != wantCR {
		t.Fatalf("Content-Range = %q, want %q", gotCR, wantCR)
	}

	// Suffix Range: bytes=-8
	sufReq, _ := http.NewRequest(http.MethodGet, chunkURL, nil)
	sufReq.Header.Set("Range", "bytes=-8")
	sufResp, err := client.Do(sufReq)
	if err != nil {
		t.Fatal(err)
	}
	sufBytes, _ := io.ReadAll(sufResp.Body)
	_ = sufResp.Body.Close()
	if sufResp.StatusCode != http.StatusPartialContent || !bytes.Equal(sufBytes, chunkData[len(chunkData)-8:]) {
		t.Fatalf("suffix range failed: status=%d got=%q", sufResp.StatusCode, sufBytes)
	}

	// Query offset/length range serving.
	qReq, _ := http.NewRequest(http.MethodGet, chunkURL+"?offset=4&length=12", nil)
	qResp, err := client.Do(qReq)
	if err != nil {
		t.Fatal(err)
	}
	qBytes, _ := io.ReadAll(qResp.Body)
	_ = qResp.Body.Close()
	if qResp.StatusCode != http.StatusPartialContent || !bytes.Equal(qBytes, chunkData[4:16]) {
		t.Fatalf("query range failed: status=%d got=%q", qResp.StatusCode, qBytes)
	}

	// Invalid out-of-bounds range -> 416.
	oobReq, _ := http.NewRequest(http.MethodGet, chunkURL, nil)
	oobReq.Header.Set("Range", "bytes=99999-100010")
	oobResp, err := client.Do(oobReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = oobResp.Body.Close()
	if oobResp.StatusCode != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("expected 416 for OOB range, got %d", oobResp.StatusCode)
	}

	// Verify + Delete.
	delReq, _ := http.NewRequest(http.MethodDelete, chunkURL, nil)
	delResp, err := client.Do(delReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = delResp.Body.Close()
	if delResp.StatusCode != http.StatusOK || cache.Has("USDJPY/2025/2025-02-01.rtx4c", "") {
		t.Fatalf("expected DELETE to remove entry, status=%d", delResp.StatusCode)
	}
}

func TestTesterNativePool_ConcurrentExecutionAndChunkStreamProgress(t *testing.T) {
	cache, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      t.TempDir(),
		MaxBytes: 4 * 1024 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer cache.Close()

	ctx := context.Background()
	chunkA := bytes.Repeat([]byte{0x42}, 1500)
	chunkB := bytes.Repeat([]byte{0x7A}, 2500)
	if _, err := cache.PutBytes(ctx, "EURUSD/2025/a.rtx4c", chunkA, sha256HexBytes(chunkA)); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.PutBytes(ctx, "EURUSD/2025/b.rtx4c", chunkB, sha256HexBytes(chunkB)); err != nil {
		t.Fatal(err)
	}

	defaultPool := NewTesterNativePool(TesterRunnerConfig{Cache: cache})
	if defaultPool.Workers() != max(1, runtime.NumCPU()) {
		t.Fatalf("default Workers() = %d, want runtime.NumCPU()=%d", defaultPool.Workers(), max(1, runtime.NumCPU()))
	}

	// Use 4 explicit workers to deterministically test parallel concurrency even on 1-vCPU runners.
	pool := NewTesterNativePool(TesterRunnerConfig{
		Workers: 4,
		Cache:   cache,
	})

	const taskCount = 12
	tasks := make([]TesterPassTask, taskCount)
	for i := 0; i < taskCount; i++ {
		tasks[i] = TesterPassTask{
			PassID:    fmt.Sprintf("opt-%02d", i),
			Index:     i,
			Symbol:    "EURUSD",
			Timeframe: "M1",
			ChunkKeys: []string{"EURUSD/2025/a.rtx4c", "EURUSD/2025/b.rtx4c"},
			Params:    map[string]float64{"fast": float64(i + 5)},
		}
	}

	var curConcurrent atomic.Int32
	var maxConcurrent atomic.Int32
	var mu sync.Mutex
	var phases []TesterProgressPhase
	var maxCompleted int
	var finalEv TesterProgressEvent

	execFn := func(ctx context.Context, task TesterPassTask, reportChunk TesterChunkProgressFunc) (TesterPassResult, error) {
		c := curConcurrent.Add(1)
		for {
			prev := maxConcurrent.Load()
			if c <= prev || maxConcurrent.CompareAndSwap(prev, c) {
				break
			}
		}
		defer curConcurrent.Add(-1)

		time.Sleep(15 * time.Millisecond)
		var totalBytes int64
		buf := make([]byte, 512)
		for _, ck := range task.ChunkKeys {
			n, err := StreamChunkWithBuffer(ctx, cache, ck, buf, func(bytesRead int64) {
				reportChunk(ck, bytesRead, 100)
			})
			if err != nil {
				return TesterPassResult{PassID: task.PassID, Index: task.Index}, err
			}
			totalBytes += n
		}
		return TesterPassResult{
			PassID:         task.PassID,
			Index:          task.Index,
			Symbol:         task.Symbol,
			NetProfitCents: int64(task.Index+1) * 1000,
			BytesStreamed:  totalBytes,
			BarsProcessed:  200,
		}, nil
	}

	results, err := pool.Run(ctx, tasks, execFn, func(ev TesterProgressEvent) {
		mu.Lock()
		defer mu.Unlock()
		phases = append(phases, ev.Phase)
		if ev.CompletedTasks > maxCompleted {
			maxCompleted = ev.CompletedTasks
		}
		finalEv = ev
	})
	if err != nil {
		t.Fatalf("pool.Run error: %v", err)
	}
	if len(results) != taskCount {
		t.Fatalf("len(results) = %d, want %d", len(results), taskCount)
	}
	if maxConcurrent.Load() < 2 {
		t.Fatalf("expected concurrent worker execution >= 2, observed maxConcurrent=%d", maxConcurrent.Load())
	}

	wantBytesPerTask := int64(len(chunkA) + len(chunkB))
	for i, r := range results {
		if r.Err != nil {
			t.Fatalf("task %d err: %v", i, r.Err)
		}
		if r.Index != i || r.PassID != fmt.Sprintf("opt-%02d", i) {
			t.Fatalf("result ordering mismatch at %d: %+v", i, r)
		}
		if r.NetProfitCents != int64(i+1)*1000 || r.BytesStreamed != wantBytesPerTask {
			t.Fatalf("unexpected task %d metrics: %+v", i, r)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if len(phases) == 0 || phases[0] != TesterPhaseQueued || finalEv.Phase != TesterPhaseCompleted {
		t.Fatalf("unexpected progress lifecycle: first=%v final=%v", phases, finalEv)
	}
	if finalEv.CompletedTasks != taskCount || finalEv.BytesStreamed != int64(taskCount)*wantBytesPerTask {
		t.Fatalf("unexpected final progress counters: %+v", finalEv)
	}
	if finalEv.ChunksCompleted != int64(taskCount*2) {
		t.Fatalf("ChunksCompleted = %d, want %d", finalEv.ChunksCompleted, taskCount*2)
	}

	// Verify built-in default chunk streaming executor when fn == nil.
	defResults, err := pool.Run(ctx, tasks[:2], nil, nil)
	if err != nil {
		t.Fatalf("default executor Run: %v", err)
	}
	if defResults[0].BytesStreamed != wantBytesPerTask || defResults[1].BytesStreamed != wantBytesPerTask {
		t.Fatalf("default executor streamed mismatch: %+v", defResults)
	}
}

func TestTesterNativePool_Cancellation(t *testing.T) {
	pool := NewTesterNativePool(TesterRunnerConfig{Workers: 4})
	ctx, cancel := context.WithCancel(context.Background())

	const totalTasks = 40
	tasks := make([]TesterPassTask, totalTasks)
	for i := 0; i < totalTasks; i++ {
		tasks[i] = TesterPassTask{PassID: fmt.Sprintf("p-%d", i), Index: i, Symbol: "XAUUSD"}
	}

	var started atomic.Int32
	var cancelOnce sync.Once
	var finalEv TesterProgressEvent

	results, err := pool.Run(ctx, tasks, func(runCtx context.Context, task TesterPassTask, reportChunk TesterChunkProgressFunc) (TesterPassResult, error) {
		if started.Add(1) >= 4 {
			cancelOnce.Do(cancel)
		}
		select {
		case <-runCtx.Done():
			return TesterPassResult{PassID: task.PassID, Index: task.Index}, runCtx.Err()
		case <-time.After(2 * time.Second):
			return TesterPassResult{PassID: task.PassID, Index: task.Index}, nil
		}
	}, func(ev TesterProgressEvent) {
		finalEv = ev
	})

	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
	if len(results) != totalTasks {
		t.Fatalf("expected %d result slots, got %d", totalTasks, len(results))
	}
	if started.Load() >= totalTasks {
		t.Fatalf("expected cancellation to stop before starting all %d tasks, started=%d", totalTasks, started.Load())
	}
	if finalEv.Phase != TesterPhaseCancelled {
		t.Fatalf("expected final progress phase %q, got %q", TesterPhaseCancelled, finalEv.Phase)
	}

	// Also verify StartRun + CancelRun asynchronous lifecycle.
	handle, err := pool.StartRun(context.Background(), "async-cancel-test", tasks, func(runCtx context.Context, task TesterPassTask, _ TesterChunkProgressFunc) (TesterPassResult, error) {
		<-runCtx.Done()
		return TesterPassResult{PassID: task.PassID, Index: task.Index}, runCtx.Err()
	}, nil)
	if err != nil {
		t.Fatalf("StartRun: %v", err)
	}
	if !pool.CancelRun("async-cancel-test") {
		t.Fatal("CancelRun returned false for active run")
	}
	_, waitErr := handle.Wait()
	if !errors.Is(waitErr, context.Canceled) {
		t.Fatalf("expected async run context.Canceled, got %v", waitErr)
	}
}

func TestTesterDiskCache_DeferredDeleteAndNoResurrection(t *testing.T) {
	dir := t.TempDir()
	cache, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 1024 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	key := "EURUSD/2025/pinned-del.rtx4c"
	data := []byte("pinned-open-reader-chunk-payload-v1")
	if _, err := cache.PutBytes(ctx, key, data, sha256HexBytes(data)); err != nil {
		t.Fatal(err)
	}
	diskPath, err := cache.FilePath(key)
	if err != nil {
		t.Fatal(err)
	}

	f, err := cache.Open(key)
	if err != nil {
		t.Fatal(err)
	}

	// Delete while reader is still open.
	deleted, err := cache.Delete(key)
	if err != nil || !deleted {
		t.Fatalf("Delete while open: deleted=%v err=%v", deleted, err)
	}

	st := cache.Stats(true)
	if st.EntryCount != 0 || st.UsedBytes != 0 || len(st.Entries) != 0 {
		t.Fatalf("expected stats to exclude pending-delete entry, got %+v", st)
	}
	if cache.Has(key, "") {
		t.Fatal("Has must return false after Delete")
	}
	if _, oerr := cache.Open(key); !errors.Is(oerr, ErrTesterCacheNotFound) {
		t.Fatalf("expected ErrTesterCacheNotFound after Delete, got %v", oerr)
	}

	// Open handle must still read cleanly and file stays on disk until Close.
	got, rerr := io.ReadAll(f)
	if rerr != nil || !bytes.Equal(got, data) {
		t.Fatalf("open reader read failed after Delete: err=%v got=%q", rerr, got)
	}
	if _, serr := os.Stat(diskPath); serr != nil {
		t.Fatalf("expected disk file to remain until final Close, stat=%v", serr)
	}

	if cerr := f.Close(); cerr != nil {
		t.Fatalf("f.Close: %v", cerr)
	}
	if _, serr := os.Stat(diskPath); !os.IsNotExist(serr) {
		t.Fatalf("expected deferred delete to remove %q after Close, statErr=%v", diskPath, serr)
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}

	// Simulate an interrupted process that exited while pending_deletes had an entry on disk:
	// verify reopen removes the stale file rather than resurrecting it via WalkDir.
	staleRel := "EURUSD/2025/crashed-pending.rtx4c"
	stalePath := filepath.Join(dir, testerCacheChunksSubdir, filepath.FromSlash(staleRel))
	if err := os.MkdirAll(filepath.Dir(stalePath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(stalePath, []byte("stale-pending"), 0644); err != nil {
		t.Fatal(err)
	}
	idxPayload, _ := json.Marshal(testerCacheIndexDisk{
		Version:        1,
		MaxBytes:       1024 * 1024,
		Entries:        []TesterCacheEntry{},
		PendingDeletes: []string{staleRel},
	})
	if err := os.WriteFile(filepath.Join(dir, testerCacheIndexFile), idxPayload, 0644); err != nil {
		t.Fatal(err)
	}

	reopened, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 1024 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if reopened.Has(key, "") || reopened.Has(staleRel, "") || reopened.Stats(false).EntryCount != 0 {
		t.Fatalf("expected zero resurrected entries on reopen, stats=%+v", reopened.Stats(true))
	}
	if _, serr := os.Stat(stalePath); !os.IsNotExist(serr) {
		t.Fatalf("expected crashed pending-delete file %q to be removed on reopen, statErr=%v", stalePath, serr)
	}
}

func TestTesterDiskCache_PutWhileOpenReadersActive(t *testing.T) {
	dir := t.TempDir()
	cache, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 1024 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	key := "EURUSD/2025/gen.rtx4c"
	v1 := []byte("generation-1-payload-bytes")
	v2 := []byte("generation-2-longer-payload-bytes-with-different-sha256")
	v1SHA := sha256HexBytes(v1)
	v2SHA := sha256HexBytes(v2)

	if _, err := cache.PutBytes(ctx, key, v1, v1SHA); err != nil {
		t.Fatal(err)
	}
	v1Path, err := cache.FilePath(key)
	if err != nil {
		t.Fatal(err)
	}

	f1, err := cache.Open(key)
	if err != nil {
		t.Fatal(err)
	}
	f2, err := cache.Open(key)
	if err != nil {
		_ = f1.Close()
		t.Fatal(err)
	}

	// Overwrite same key while f1 and f2 are open on v1.
	ent2, err := cache.PutBytes(ctx, key, v2, v2SHA)
	if err != nil {
		_ = f1.Close()
		_ = f2.Close()
		t.Fatalf("PutBytes while open readers active failed: %v", err)
	}
	if ent2.SHA256 != v2SHA || ent2.Size != int64(len(v2)) {
		t.Fatalf("unexpected v2 entry: %+v", ent2)
	}
	v2Path, err := cache.FilePath(key)
	if err != nil {
		t.Fatal(err)
	}
	if v2Path == v1Path {
		t.Fatalf("expected generational backing path to isolate v2 (%q) from open v1 (%q)", v2Path, v1Path)
	}

	// Both open v1 handles must retain v1 metadata and v1 content.
	if f1.Entry().SHA256 != v1SHA || f1.Entry().Size != int64(len(v1)) {
		t.Fatalf("f1 metadata mutated by concurrent Put: %+v", f1.Entry())
	}
	b1, err := io.ReadAll(f1)
	if err != nil || !bytes.Equal(b1, v1) {
		t.Fatalf("f1 read mismatch: err=%v got=%q", err, b1)
	}
	if err := f1.Close(); err != nil {
		t.Fatal(err)
	}
	// v1 file must remain while f2 is still open.
	if _, serr := os.Stat(v1Path); serr != nil {
		t.Fatalf("v1 file removed prematurely while f2 still open: %v", serr)
	}

	b2, err := io.ReadAll(f2)
	if err != nil || !bytes.Equal(b2, v1) {
		t.Fatalf("f2 read mismatch: err=%v got=%q", err, b2)
	}
	if err := f2.Close(); err != nil {
		t.Fatal(err)
	}
	// After final v1 reader closes, v1 backing file must be cleaned up while v2 remains intact.
	if _, serr := os.Stat(v1Path); !os.IsNotExist(serr) {
		t.Fatalf("expected v1 file %q to be deleted after final reader close, statErr=%v", v1Path, serr)
	}

	f3, err := cache.Open(key)
	if err != nil {
		t.Fatal(err)
	}
	b3, err := io.ReadAll(f3)
	_ = f3.Close()
	if err != nil || !bytes.Equal(b3, v2) {
		t.Fatalf("v2 read mismatch: err=%v got=%q", err, b3)
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen and confirm only v2 is active and v1 is not resurrected.
	reopened, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 1024 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if !reopened.Has(key, v2SHA) || reopened.Stats(false).EntryCount != 1 {
		t.Fatalf("expected only v2 after reopen, stats=%+v", reopened.Stats(true))
	}
}

func TestTesterDiskCache_ReaderPinningDuringEviction(t *testing.T) {
	dir := t.TempDir()
	cache, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer cache.Close()

	ctx := context.Background()
	a := bytes.Repeat([]byte("A"), 40)
	b := bytes.Repeat([]byte("B"), 40)
	c := bytes.Repeat([]byte("C"), 40)

	if _, err := cache.PutBytes(ctx, "k/a.rtx4c", a, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.PutBytes(ctx, "k/b.rtx4c", b, ""); err != nil {
		t.Fatal(err)
	}
	// Pin a while keeping a as LRU (touch b after opening a).
	fA, err := cache.Open("k/a.rtx4c")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := cache.ReadRange("k/b.rtx4c", 0, 4); err != nil {
		_ = fA.Close()
		t.Fatal(err)
	}

	// Put c (total 120 > 100): eviction must skip pinned LRU k/a and evict k/b instead.
	if _, err := cache.PutBytes(ctx, "k/c.rtx4c", c, ""); err != nil {
		_ = fA.Close()
		t.Fatal(err)
	}
	if !cache.Has("k/a.rtx4c", "") {
		_ = fA.Close()
		t.Fatal("pinned reader entry k/a must not be evicted while open")
	}
	if cache.Has("k/b.rtx4c", "") {
		_ = fA.Close()
		t.Fatal("unpinned k/b should have been evicted when LRU k/a was pinned")
	}

	// Now pin both k/a and k/c, and insert k/d (40B): total 120 > 100 temporarily while both pinned,
	// then once fA closes, releaseReader must run deferred LRU eviction down to <= 100B!
	fC, err := cache.Open("k/c.rtx4c")
	if err != nil {
		_ = fA.Close()
		t.Fatal(err)
	}
	d := bytes.Repeat([]byte("D"), 40)
	if _, err := cache.PutBytes(ctx, "k/d.rtx4c", d, ""); err != nil {
		_ = fA.Close()
		_ = fC.Close()
		t.Fatal(err)
	}
	if cache.Stats(false).UsedBytes != 120 {
		_ = fA.Close()
		_ = fC.Close()
		t.Fatalf("expected temporary pinned UsedBytes=120, got %d", cache.Stats(false).UsedBytes)
	}

	// Closing fA unpins k/a (now LRU), triggering eviction back within MaxBytes=100.
	if err := fA.Close(); err != nil {
		_ = fC.Close()
		t.Fatal(err)
	}
	if err := fC.Close(); err != nil {
		t.Fatal(err)
	}
	st := cache.Stats(false)
	if st.UsedBytes > 100 || st.EntryCount != 2 {
		t.Fatalf("expected deferred LRU eviction after reader close to enforce <=100B, got %+v", st)
	}
	if cache.Has("k/a.rtx4c", "") {
		t.Fatal("expected unpinned LRU k/a to be evicted after reader close")
	}
}

func TestTesterDiskCache_ConcurrentOpenPutDelete(t *testing.T) {
	dir := t.TempDir()
	cache, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 512 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	keys := []string{"SYM0/2025/01.rtx4c", "SYM1/2025/01.rtx4c"}
	for _, k := range keys {
		initBytes := []byte("init-" + k)
		if _, err := cache.PutBytes(ctx, k, initBytes, sha256HexBytes(initBytes)); err != nil {
			t.Fatal(err)
		}
	}

	var errMu sync.Mutex
	var firstErr error
	recordErr := func(e error) {
		if e == nil {
			return
		}
		errMu.Lock()
		if firstErr == nil {
			firstErr = e
		}
		errMu.Unlock()
	}

	var wg sync.WaitGroup
	// 4 concurrent readers calling Open + ReadAll + Close + ReadRange
	for r := 0; r < 4; r++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				k := keys[(id+i)%len(keys)]
				f, oerr := cache.Open(k)
				if oerr != nil {
					if !errors.Is(oerr, ErrTesterCacheNotFound) {
						recordErr(fmt.Errorf("reader %d Open(%s): %w", id, k, oerr))
						return
					}
					continue
				}
				ent := f.Entry()
				body, rerr := io.ReadAll(f)
				cerr := f.Close()
				if rerr != nil {
					recordErr(fmt.Errorf("reader %d ReadAll(%s): %w", id, k, rerr))
					return
				}
				if cerr != nil {
					recordErr(fmt.Errorf("reader %d Close(%s): %w", id, k, cerr))
					return
				}
				if sha256HexBytes(body) != ent.SHA256 {
					recordErr(fmt.Errorf("reader %d sha mismatch: got %s want %s", id, sha256HexBytes(body), ent.SHA256))
					return
				}
			}
		}(r)
	}

	// 2 concurrent writers rotating versions on the same keys
	for w := 0; w < 2; w++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 30; i++ {
				k := keys[(id+i)%len(keys)]
				payload := bytes.Repeat([]byte{byte('A' + (i % 26))}, 128+(i%5)*37)
				if _, perr := cache.PutBytes(ctx, k, payload, sha256HexBytes(payload)); perr != nil {
					recordErr(fmt.Errorf("writer %d PutBytes(%s): %w", id, k, perr))
					return
				}
			}
		}(w)
	}

	// 2 concurrent deleters
	for d := 0; d < 2; d++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				k := keys[(id+i)%len(keys)]
				if _, derr := cache.Delete(k); derr != nil {
					recordErr(fmt.Errorf("deleter %d Delete(%s): %w", id, k, derr))
					return
				}
				time.Sleep(time.Millisecond)
			}
		}(d)
	}

	wg.Wait()
	if firstErr != nil {
		_ = cache.Close()
		t.Fatalf("concurrent cache failure: %v", firstErr)
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}

	// Confirm zero orphaned pending deletes remain and reopen succeeds cleanly.
	reopened, err := NewTesterDiskCache(TesterCacheConfig{
		Dir:      dir,
		MaxBytes: 512 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	for _, ent := range reopened.Stats(true).Entries {
		if _, verr := reopened.Verify(ent.Key, ent.SHA256); verr != nil {
			t.Fatalf("post-concurrency Verify(%s) failed: %v", ent.Key, verr)
		}
	}
}
