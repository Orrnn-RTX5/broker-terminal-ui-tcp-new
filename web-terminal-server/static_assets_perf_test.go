package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"
)

func TestServeEmbeddedSPA_GzipAndBrotliNegotiation(t *testing.T) {
	jsPayload := bytes.Repeat([]byte("export const quoteTick=function(s,p){return s+':'+p.toFixed(5)};"), 120)
	brSidecar := []byte("fake-brotli-compressed-bytes")
	modTime := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	srv := &WebTerminalServer{
		exeDir:        t.TempDir(),
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
		distRoot: fstest.MapFS{
			"index.html":          &fstest.MapFile{Data: []byte("<!doctype html><html><body>" + strings.Repeat("x", 512) + "</body></html>"), ModTime: modTime},
			"assets/app-123.js":   &fstest.MapFile{Data: jsPayload, ModTime: modTime},
			"assets/br-asset.js":  &fstest.MapFile{Data: jsPayload, ModTime: modTime},
			"assets/br-asset.js.br": &fstest.MapFile{Data: brSidecar, ModTime: modTime},
			"login/hero.webp":     &fstest.MapFile{Data: bytes.Repeat([]byte("RIFFwebp"), 80), ModTime: modTime},
		},
	}

	// 1. Gzip negotiation on compressible JS asset
	reqGz := httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil)
	reqGz.Header.Set("Accept-Encoding", "gzip, br")
	recGz := httptest.NewRecorder()
	srv.serveEmbeddedSPA(recGz, reqGz)
	if recGz.Code != http.StatusOK {
		t.Fatalf("gzip status = %d", recGz.Code)
	}
	if got := recGz.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", got)
	}
	if !strings.Contains(recGz.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("Vary = %q, want Accept-Encoding", recGz.Header().Get("Vary"))
	}
	if recGz.Body.Len() >= len(jsPayload) {
		t.Fatalf("gzip body %d >= raw %d", recGz.Body.Len(), len(jsPayload))
	}
	zr, err := gzip.NewReader(recGz.Body)
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	decoded, err := io.ReadAll(zr)
	_ = zr.Close()
	if err != nil || !bytes.Equal(decoded, jsPayload) {
		t.Fatalf("decoded gzip payload mismatch (err=%v len=%d)", err, len(decoded))
	}

	// 2. Brotli sidecar preferred when Accept-Encoding includes br
	reqBr := httptest.NewRequest(http.MethodGet, "/assets/br-asset.js", nil)
	reqBr.Header.Set("Accept-Encoding", "gzip, br")
	recBr := httptest.NewRecorder()
	srv.serveEmbeddedSPA(recBr, reqBr)
	if got := recBr.Header().Get("Content-Encoding"); got != "br" {
		t.Fatalf("Content-Encoding = %q, want br", got)
	}
	if !bytes.Equal(recBr.Body.Bytes(), brSidecar) {
		t.Fatalf("br body = %q, want %q", recBr.Body.Bytes(), brSidecar)
	}

	// 3. Explicit q=0 disables gzip
	reqQ0 := httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil)
	reqQ0.Header.Set("Accept-Encoding", "gzip;q=0")
	recQ0 := httptest.NewRecorder()
	srv.serveEmbeddedSPA(recQ0, reqQ0)
	if got := recQ0.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("q=0 Content-Encoding = %q, want empty", got)
	}
	if !bytes.Equal(recQ0.Body.Bytes(), jsPayload) {
		t.Fatalf("q=0 raw payload mismatch")
	}

	// 4. Precompressed binary formats (.webp) never gzipped
	reqImg := httptest.NewRequest(http.MethodGet, "/login/hero.webp", nil)
	reqImg.Header.Set("Accept-Encoding", "gzip")
	recImg := httptest.NewRecorder()
	srv.serveEmbeddedSPA(recImg, reqImg)
	if got := recImg.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("webp Content-Encoding = %q, want empty", got)
	}
}

func TestServeEmbeddedSPA_ETagAndCacheControlTuning(t *testing.T) {
	jsPayload := bytes.Repeat([]byte("console.log('cache');"), 40)
	manifestPayload := []byte(`{"name":"RTX5","short_name":"RTX5","display":"standalone","icons":[]}` + strings.Repeat(" ", 240))
	modTime := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	srv := &WebTerminalServer{
		exeDir:        t.TempDir(),
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
		distRoot: fstest.MapFS{
			"index.html":              &fstest.MapFile{Data: []byte("<!doctype html><html><body>" + strings.Repeat("a", 512) + "</body></html>"), ModTime: modTime},
			"assets/app-123.js":       &fstest.MapFile{Data: jsPayload, ModTime: modTime},
			"manifest.webmanifest":    &fstest.MapFile{Data: manifestPayload, ModTime: modTime},
			"brand/terminal-icon.png": &fstest.MapFile{Data: append([]byte{0x89, 'P', 'N', 'G'}, []byte("logo-bytes")...), ModTime: modTime},
		},
	}

	// Immutable hashed asset + variant ETag + 304
	req1 := httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil)
	req1.Header.Set("Accept-Encoding", "gzip")
	rec1 := httptest.NewRecorder()
	srv.serveHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("status=%d, want 200", rec1.Code)
	}
	etagGz := rec1.Header().Get("ETag")
	if etagGz == "" || !strings.Contains(etagGz, "-gzip") {
		t.Fatalf("expected gzip variant ETag, got %q", etagGz)
	}
	req304 := httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil)
	req304.Header.Set("Accept-Encoding", "gzip")
	req304.Header.Set("If-None-Match", etagGz)
	rec304 := httptest.NewRecorder()
	srv.serveHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified || rec304.Body.Len() != 0 {
		t.Fatalf("expected 304 empty body, got status=%d len=%d", rec304.Code, rec304.Body.Len())
	}

	// Non-assets static asset gets max-age=300, must-revalidate + ETag
	reqM := httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil)
	reqM.Header.Set("Accept-Encoding", "gzip")
	recM := httptest.NewRecorder()
	srv.serveHTTP(recM, reqM)
	if got := recM.Header().Get("Cache-Control"); got != "public, max-age=300, must-revalidate" {
		t.Fatalf("manifest Cache-Control = %q, want public, max-age=300, must-revalidate", got)
	}
	if recM.Header().Get("ETag") == "" || recM.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected ETag+gzip on manifest, got etag=%q enc=%q", recM.Header().Get("ETag"), recM.Header().Get("Content-Encoding"))
	}

	// Embedded broker logo gets ETag + 304 + no-cache, must-revalidate
	reqLogo := httptest.NewRequest(http.MethodGet, "/brand/terminal-icon.png", nil)
	recLogo := httptest.NewRecorder()
	srv.serveHTTP(recLogo, reqLogo)
	logoTag := recLogo.Header().Get("ETag")
	if logoTag == "" || recLogo.Header().Get("Cache-Control") != "no-cache, must-revalidate" {
		t.Fatalf("logo headers unexpected: etag=%q cc=%q", logoTag, recLogo.Header().Get("Cache-Control"))
	}
	reqLogo304 := httptest.NewRequest(http.MethodGet, "/brand/terminal-icon.png", nil)
	reqLogo304.Header.Set("If-None-Match", logoTag)
	recLogo304 := httptest.NewRecorder()
	srv.serveHTTP(recLogo304, reqLogo304)
	if recLogo304.Code != http.StatusNotModified {
		t.Fatalf("logo 304 status = %d", recLogo304.Code)
	}

	// Inline toolbar JS and index HTML keep no-store and support gzip compression
	reqTB := httptest.NewRequest(http.MethodGet, "/rtx5-tcp-toolbar.js", nil)
	reqTB.Header.Set("Accept-Encoding", "gzip")
	recTB := httptest.NewRecorder()
	srv.serveHTTP(recTB, reqTB)
	if recTB.Header().Get("Cache-Control") != "no-store" || recTB.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("toolbar cc=%q enc=%q", recTB.Header().Get("Cache-Control"), recTB.Header().Get("Content-Encoding"))
	}

	reqIdx := httptest.NewRequest(http.MethodGet, "/", nil)
	reqIdx.Header.Set("Accept-Encoding", "gzip")
	recIdx := httptest.NewRecorder()
	srv.serveHTTP(recIdx, reqIdx)
	if recIdx.Header().Get("Cache-Control") != "no-store" ||
		recIdx.Header().Get("Referrer-Policy") != "no-referrer" ||
		recIdx.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("index cc=%q ref=%q enc=%q", recIdx.Header().Get("Cache-Control"), recIdx.Header().Get("Referrer-Policy"), recIdx.Header().Get("Content-Encoding"))
	}
}

type flushTrackingRW struct {
	*httptest.ResponseRecorder
	flushes int
}

func (f *flushTrackingRW) Flush() {
	f.flushes++
	f.ResponseRecorder.Flush()
}

func TestUnbufferedProxyAndResponseControllerUnwrap(t *testing.T) {
	inner := &flushTrackingRW{ResponseRecorder: httptest.NewRecorder()}
	cw := &corsProtectedResponseWriter{
		ResponseWriter: inner,
		origin:         "http://127.0.0.1:5173",
	}
	if err := http.NewResponseController(cw).Flush(); err != nil {
		t.Fatalf("corsProtectedResponseWriter ResponseController.Flush: %v", err)
	}
	if inner.flushes != 1 {
		t.Fatalf("expected 1 flush via Unwrap, got %d", inner.flushes)
	}

	vw := &loginTargetVerifiedResponseWriter{ResponseWriter: inner}
	if err := http.NewResponseController(vw).Flush(); err != nil {
		t.Fatalf("loginTargetVerifiedResponseWriter ResponseController.Flush: %v", err)
	}
	if inner.flushes != 2 {
		t.Fatalf("expected 2 flushes via Unwrap, got %d", inner.flushes)
	}

	for _, p := range []string{"/ws/v2", "/ws/feed", "/__rtx5_binary_stream", "/__rtx5_binary_order_ws", "/api/v2/stream"} {
		if !isStreamingOrBinaryProxyPath(p) {
			t.Fatalf("expected %q to be treated as unbuffered streaming/binary path", p)
		}
	}
	if isStreamingOrBinaryProxyPath("/assets/app-123.js") {
		t.Fatal("static asset must not match streaming proxy path")
	}
}

func TestServeEmbeddedSPA_RangeIfRangeAndHEAD(t *testing.T) {
	jsPayload := bytes.Repeat([]byte("0123456789abcdef"), 32) // 512 bytes
	modTime := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	srv := &WebTerminalServer{
		exeDir:        t.TempDir(),
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
		distRoot: fstest.MapFS{
			"index.html":        &fstest.MapFile{Data: []byte("<!doctype html><html><body>app</body></html>"), ModTime: modTime},
			"assets/range.js":   &fstest.MapFile{Data: jsPayload, ModTime: modTime},
		},
	}

	// Obtain raw identity ETag
	rawRec := httptest.NewRecorder()
	srv.serveEmbeddedSPA(rawRec, httptest.NewRequest(http.MethodGet, "/assets/range.js", nil))
	rawETag := rawRec.Header().Get("ETag")
	if rawETag == "" {
		t.Fatal("missing ETag on raw asset")
	}

	// Range + matching If-Range returns 206 Partial Content with Vary and raw ETag
	reqRange := httptest.NewRequest(http.MethodGet, "/assets/range.js", nil)
	reqRange.Header.Set("Range", "bytes=0-15")
	reqRange.Header.Set("If-Range", rawETag)
	reqRange.Header.Set("Accept-Encoding", "gzip")
	recRange := httptest.NewRecorder()
	srv.serveEmbeddedSPA(recRange, reqRange)
	if recRange.Code != http.StatusPartialContent {
		t.Fatalf("matching If-Range status = %d, want 206", recRange.Code)
	}
	if recRange.Body.String() != "0123456789abcdef" {
		t.Fatalf("partial body = %q", recRange.Body.String())
	}
	if recRange.Header().Get("ETag") != rawETag {
		t.Fatalf("Range ETag = %q, want %q", recRange.Header().Get("ETag"), rawETag)
	}
	if !strings.Contains(recRange.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("Range Vary = %q, want Accept-Encoding", recRange.Header().Get("Vary"))
	}

	// Range + mismatched If-Range returns full 200 raw asset
	reqMiss := httptest.NewRequest(http.MethodGet, "/assets/range.js", nil)
	reqMiss.Header.Set("Range", "bytes=0-15")
	reqMiss.Header.Set("If-Range", `"stale-etag"`)
	recMiss := httptest.NewRecorder()
	srv.serveEmbeddedSPA(recMiss, reqMiss)
	if recMiss.Code != http.StatusOK || !bytes.Equal(recMiss.Body.Bytes(), jsPayload) {
		t.Fatalf("mismatched If-Range got status=%d len=%d", recMiss.Code, recMiss.Body.Len())
	}

	// HEAD returns headers and Content-Length without writing body
	reqHead := httptest.NewRequest(http.MethodHead, "/assets/range.js", nil)
	reqHead.Header.Set("Accept-Encoding", "gzip")
	recHead := httptest.NewRecorder()
	srv.serveEmbeddedSPA(recHead, reqHead)
	if recHead.Code != http.StatusOK || recHead.Body.Len() != 0 || recHead.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("HEAD got status=%d bodyLen=%d enc=%q", recHead.Code, recHead.Body.Len(), recHead.Header().Get("Content-Encoding"))
	}
}

func TestStaticAssetCache_BoundedEvictionNoFullWipe(t *testing.T) {
	srv := &WebTerminalServer{}
	inlineKey := staticAssetKey{appKind: "_inline", cleanPath: "rtx5-tcp-toolbar.js"}
	srv.assetCacheMu.Lock()
	srv.putStaticAssetLocked(inlineKey, &cachedStaticAsset{raw: []byte("toolbar")})
	for i := 0; i < staticAssetCacheLimit+50; i++ {
		k := staticAssetKey{appKind: "terminal", cleanPath: "assets/chunk-" + strconv.Itoa(i) + ".js"}
		srv.putStaticAssetLocked(k, &cachedStaticAsset{raw: []byte("x")})
	}
	gotLen := len(srv.assetCache)
	_, hasInline := srv.assetCache[inlineKey]
	_, hasOldest := srv.assetCache[staticAssetKey{appKind: "terminal", cleanPath: "assets/chunk-0.js"}]
	_, hasNewest := srv.assetCache[staticAssetKey{appKind: "terminal", cleanPath: "assets/chunk-" + strconv.Itoa(staticAssetCacheLimit+49) + ".js"}]
	srv.assetCacheMu.Unlock()

	if gotLen > staticAssetCacheLimit {
		t.Fatalf("cache size %d exceeded limit %d", gotLen, staticAssetCacheLimit)
	}
	if gotLen < staticAssetCacheLimit-staticAssetEvictBatch {
		t.Fatalf("cache was cliff-wiped: size=%d, want >= %d", gotLen, staticAssetCacheLimit-staticAssetEvictBatch)
	}
	if !hasInline {
		t.Fatal("expected _inline asset to be preserved across eviction")
	}
	if hasOldest {
		t.Fatal("expected oldest asset chunk-0.js to be evicted")
	}
	if !hasNewest {
		t.Fatal("expected newest asset to remain cached")
	}
}

type countingFS struct {
	inner     fs.FS
	mu        sync.Mutex
	opens     map[string]int
	readDelay time.Duration
	reads     atomic.Int32
}

type countingFile struct {
	fs.File
	parent *countingFS
	readed bool
}

func (f *countingFile) Read(p []byte) (int, error) {
	if !f.readed {
		f.readed = true
		f.parent.reads.Add(1)
		if f.parent.readDelay > 0 {
			time.Sleep(f.parent.readDelay)
		}
	}
	return f.File.Read(p)
}

func (c *countingFS) Open(name string) (fs.File, error) {
	c.mu.Lock()
	if c.opens == nil {
		c.opens = make(map[string]int)
	}
	c.opens[name]++
	c.mu.Unlock()
	f, err := c.inner.Open(name)
	if err != nil {
		return nil, err
	}
	return &countingFile{File: f, parent: c}, nil
}

func (c *countingFS) openCount(name string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.opens[name]
}

func TestLoadStaticAssetCached_SingleflightTrimmedGzipAndNoBrForPNG(t *testing.T) {
	jsPayload := bytes.Repeat([]byte("export const quoteTick=function(s,p){return s+':'+p.toFixed(5)};"), 400)
	pngPayload := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, bytes.Repeat([]byte{0x42}, 512)...)
	modTime := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)

	cfs := &countingFS{
		readDelay: 25 * time.Millisecond,
		inner: fstest.MapFS{
			"assets/sf.js":   &fstest.MapFile{Data: jsPayload, ModTime: modTime},
			"assets/pic.png": &fstest.MapFile{Data: pngPayload, ModTime: modTime},
		},
	}
	srv := &WebTerminalServer{
		exeDir:      t.TempDir(),
		localUIOnly: true,
		distRoot:    cfs,
	}

	const workers = 16
	start := make(chan struct{})
	var wg sync.WaitGroup
	entries := make([]*cachedStaticAsset, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			f, err := cfs.Open("assets/sf.js")
			if err != nil {
				t.Errorf("open sf.js: %v", err)
				return
			}
			defer f.Close()
			st, err := f.Stat()
			if err != nil {
				t.Errorf("stat sf.js: %v", err)
				return
			}
			<-start
			e, err := srv.loadStaticAssetCached(cfs, "terminal", "assets/sf.js", "text/javascript; charset=utf-8", st, f)
			if err != nil {
				t.Errorf("loadStaticAssetCached: %v", err)
				return
			}
			entries[idx] = e
		}(i)
	}
	close(start)
	wg.Wait()

	if gotReads := cfs.reads.Load(); gotReads != 1 {
		t.Fatalf("singleflight failed: expected 1 Read on concurrent misses, got %d", gotReads)
	}
	for i, e := range entries {
		if e == nil || e != entries[0] {
			t.Fatalf("worker %d got distinct/nil entry %p vs %p", i, e, entries[0])
		}
	}
	if len(entries[0].gz) == 0 || cap(entries[0].gz) != len(entries[0].gz) {
		t.Fatalf("expected trimmed gzip slice cap==len, got len=%d cap=%d", len(entries[0].gz), cap(entries[0].gz))
	}

	// Non-compressible PNG must not probe .br sidecar.
	pf, err := cfs.Open("assets/pic.png")
	if err != nil {
		t.Fatalf("open pic.png: %v", err)
	}
	defer pf.Close()
	pst, _ := pf.Stat()
	if _, err := srv.loadStaticAssetCached(cfs, "terminal", "assets/pic.png", "image/png", pst, pf); err != nil {
		t.Fatalf("load png: %v", err)
	}
	if got := cfs.openCount("assets/pic.png.br"); got != 0 {
		t.Fatalf("non-compressible PNG probed .br sidecar %d times, want 0", got)
	}
}

func TestServeEmbeddedSPA_CachesIndexLogoAndSkipsOpenForImmutableAssets(t *testing.T) {
	modTime := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	cfs := &countingFS{
		inner: fstest.MapFS{
			"index.html":              &fstest.MapFile{Data: []byte("<!doctype html><html><body>" + strings.Repeat("h", 512) + "</body></html>"), ModTime: modTime},
			"assets/chunk-hit.js":     &fstest.MapFile{Data: bytes.Repeat([]byte("console.log('hit');"), 50), ModTime: modTime},
			"brand/terminal-icon.png": &fstest.MapFile{Data: append([]byte{0x89, 'P', 'N', 'G'}, []byte("logo-cache")...), ModTime: modTime},
		},
	}
	srv := &WebTerminalServer{
		exeDir:        t.TempDir(),
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
		distRoot:      cfs,
	}

	for i := 0; i < 6; i++ {
		req := httptest.NewRequest(http.MethodGet, "/assets/chunk-hit.js", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, req)
		if rec.Code != http.StatusOK || rec.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("asset iter %d: status=%d enc=%q", i, rec.Code, rec.Header().Get("Content-Encoding"))
		}

		idxReq := httptest.NewRequest(http.MethodGet, "/", nil)
		idxReq.Header.Set("Accept-Encoding", "gzip")
		idxRec := httptest.NewRecorder()
		srv.serveHTTP(idxRec, idxReq)
		if idxRec.Code != http.StatusOK || idxRec.Header().Get("Content-Encoding") != "gzip" {
			t.Fatalf("index iter %d: status=%d enc=%q", i, idxRec.Code, idxRec.Header().Get("Content-Encoding"))
		}

		logoReq := httptest.NewRequest(http.MethodGet, "/brand/terminal-icon.png", nil)
		logoRec := httptest.NewRecorder()
		srv.serveHTTP(logoRec, logoReq)
		if logoRec.Code != http.StatusOK || logoRec.Header().Get("ETag") == "" {
			t.Fatalf("logo iter %d: status=%d etag=%q", i, logoRec.Code, logoRec.Header().Get("ETag"))
		}
	}

	if got := cfs.openCount("assets/chunk-hit.js"); got != 1 {
		t.Fatalf("immutable asset opened %d times across 6 requests, want 1", got)
	}
	if got := cfs.openCount("index.html"); got != 1 {
		t.Fatalf("index.html opened %d times across 6 requests, want 1", got)
	}
	if got := cfs.openCount("brand/terminal-icon.png"); got != 1 {
		t.Fatalf("embedded broker logo opened %d times across 6 requests, want 1", got)
	}
}

func TestServeEmbeddedSPA_ProdLiveDiskOverrideEditDeleteAndKeyIsolation(t *testing.T) {
	baseRoot := t.TempDir()
	exeDir := filepath.Join(baseRoot, "bin")
	uiDistDir := filepath.Join(baseRoot, "ui-dist", "terminal")
	uiCacheDir := filepath.Join(baseRoot, "runtime-data", "ui-cache", "terminal")
	if err := os.MkdirAll(exeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(uiDistDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(uiDistDir, "brand"), 0o755); err != nil {
		t.Fatal(err)
	}

	writeFileWithTime := func(p string, data []byte, mt time.Time) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, data, 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, mt, mt); err != nil {
			t.Fatal(err)
		}
	}

	t1 := time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)
	t2 := t1.Add(10 * time.Second)
	t3 := t2.Add(10 * time.Second)

	embeddedIndex := []byte("<!doctype html><html><body>EMBEDDED-INDEX-" + strings.Repeat("e", 300) + "</body></html>")
	embeddedAsset := bytes.Repeat([]byte("console.log('EMBEDDED-ASSET');"), 20)
	embeddedLogo := append([]byte{0x89, 'P', 'N', 'G'}, []byte("EMBEDDED-LOGO-BYTES")...)

	diskIndexV1 := []byte("<!doctype html><html><body>DISK-INDEX-V1--" + strings.Repeat("1", 300) + "</body></html>")
	diskIndexV2 := []byte("<!doctype html><html><body>DISK-INDEX-V2--" + strings.Repeat("2", 300) + "</body></html>")
	diskAssetV1 := bytes.Repeat([]byte("console.log('DISK-ASSET-V1');"), 20)
	diskAssetV2 := bytes.Repeat([]byte("console.log('DISK-ASSET-V2');"), 22)
	diskLogoV1 := append([]byte{0x89, 'P', 'N', 'G'}, []byte("DISK-LOGO-V1-BYTES")...)
	diskLogoV2 := append([]byte{0x89, 'P', 'N', 'G'}, []byte("DISK-LOGO-V2-UPDATED")...)

	// Same size & modTime as embedded to specifically test cache-key isolation across roots!
	writeFileWithTime(filepath.Join(uiDistDir, "index.html"), diskIndexV1, t1)
	writeFileWithTime(filepath.Join(uiDistDir, "assets", "bundle.js"), diskAssetV1, t1)

	srv := &WebTerminalServer{
		exeDir:        exeDir,
		localUIOnly:   false, // Production live BULLDAK ui-dist mirror mode (!localUIOnly)
		sessionTokens: make(map[string]string),
		appUISources:  map[string]string{"terminal": "ui-dist"},
		appTreeSHAs:   map[string]string{},
		distRoot: fstest.MapFS{
			"index.html":              &fstest.MapFile{Data: embeddedIndex, ModTime: t1},
			"assets/bundle.js":        &fstest.MapFile{Data: embeddedAsset, ModTime: t1},
			"brand/terminal-icon.png": &fstest.MapFile{Data: embeddedLogo, ModTime: t1},
		},
	}

	get := func(target string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, req)
		return rec
	}

	// 1. Live index.html initial serve, edit, and delete (fallback to embedded).
	if rec := get("/"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "DISK-INDEX-V1") {
		t.Fatalf("index v1: status=%d body=%q", rec.Code, rec.Body.String())
	}
	writeFileWithTime(filepath.Join(uiDistDir, "index.html"), diskIndexV2, t2)
	if rec := get("/"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "DISK-INDEX-V2") {
		t.Fatalf("index v2 after live edit: status=%d body=%q", rec.Code, rec.Body.String())
	}

	// 2. Live assets/*.js initial serve, edit, and delete (immediate 404).
	if rec := get("/assets/bundle.js"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), diskAssetV1) {
		t.Fatalf("asset v1: status=%d len=%d", rec.Code, rec.Body.Len())
	}
	// Repeat request unchanged (serves cached pre-compressed entry after Stat).
	if rec := get("/assets/bundle.js"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), diskAssetV1) {
		t.Fatalf("asset v1 cached hit: status=%d len=%d", rec.Code, rec.Body.Len())
	}
	writeFileWithTime(filepath.Join(uiDistDir, "assets", "bundle.js"), diskAssetV2, t2)
	if rec := get("/assets/bundle.js"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), diskAssetV2) {
		t.Fatalf("asset v2 after live edit: status=%d body=%q", rec.Code, rec.Body.String())
	}
	if err := os.Remove(filepath.Join(uiDistDir, "assets", "bundle.js")); err != nil {
		t.Fatal(err)
	}
	if rec := get("/assets/bundle.js"); rec.Code != http.StatusNotFound {
		t.Fatalf("deleted disk asset status=%d, want 404", rec.Code)
	}

	// 3. Live logo add (no negative caching on disk), edit, and delete (immediate 404).
	if rec := get("/brand/terminal-icon.png"); rec.Code != http.StatusNotFound {
		t.Fatalf("absent disk logo status=%d, want 404", rec.Code)
	}
	writeFileWithTime(filepath.Join(uiDistDir, "brand", "terminal-icon.png"), diskLogoV1, t1)
	if rec := get("/brand/terminal-icon.png"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), diskLogoV1) {
		t.Fatalf("added disk logo v1: status=%d body=%q", rec.Code, rec.Body.String())
	}
	writeFileWithTime(filepath.Join(uiDistDir, "brand", "terminal-icon.png"), diskLogoV2, t2)
	if rec := get("/brand/terminal-icon.png"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), diskLogoV2) {
		t.Fatalf("edited disk logo v2: status=%d body=%q", rec.Code, rec.Body.String())
	}
	if err := os.Remove(filepath.Join(uiDistDir, "brand", "terminal-icon.png")); err != nil {
		t.Fatal(err)
	}
	if rec := get("/brand/terminal-icon.png"); rec.Code != http.StatusNotFound {
		t.Fatalf("deleted disk logo status=%d, want 404", rec.Code)
	}

	// 4. Delete disk index.html -> immediately invalidates indexCache + distFSCache and falls back to embedded!
	if err := os.Remove(filepath.Join(uiDistDir, "index.html")); err != nil {
		t.Fatal(err)
	}
	if rec := get("/"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "EMBEDDED-INDEX") {
		t.Fatalf("deleted disk index.html fallback: status=%d body=%q", rec.Code, rec.Body.String())
	}
	// Embedded asset and logo now resolve cleanly under distinct embedded cache keys.
	if rec := get("/assets/bundle.js"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), embeddedAsset) {
		t.Fatalf("embedded asset after disk removal: status=%d body=%q", rec.Code, rec.Body.String())
	}
	if rec := get("/brand/terminal-icon.png"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), embeddedLogo) {
		t.Fatalf("embedded logo after disk removal: status=%d body=%q", rec.Code, rec.Body.String())
	}

	// 5. Embedded-vs-disk and diskA-vs-diskB cache key isolation (identical size/modTime, same epoch).
	cacheIndex := []byte("<!doctype html><html><body>CACHE-INDEX-B--" + strings.Repeat("c", 300) + "</body></html>")
	cacheAsset := bytes.Repeat([]byte("console.log('CACHE-ASSET-B!');"), 20)
	cacheLogo := append([]byte{0x89, 'P', 'N', 'G'}, []byte("CACHE-LOGO-B-BYTES!")...)
	writeFileWithTime(filepath.Join(uiCacheDir, "index.html"), cacheIndex, t1)
	writeFileWithTime(filepath.Join(uiCacheDir, "assets", "bundle.js"), cacheAsset, t1)
	writeFileWithTime(filepath.Join(uiCacheDir, "brand", "terminal-icon.png"), cacheLogo, t1)

	// Expire distFSCache TTL (>5s) to simulate live discovery of newly added ui-cache root in !localUIOnly mode.
	srv.distFSMu.Lock()
	if cur, ok := srv.distFSCache["terminal"]; ok {
		cur.resolvedAt = time.Now().Add(-10 * time.Second).UnixNano()
		srv.distFSCache["terminal"] = cur
	}
	srv.distFSMu.Unlock()

	if rec := get("/"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "CACHE-INDEX-B") {
		t.Fatalf("ui-cache index isolation: status=%d body=%q", rec.Code, rec.Body.String())
	}
	if rec := get("/assets/bundle.js"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), cacheAsset) {
		t.Fatalf("ui-cache asset isolation: status=%d body=%q", rec.Code, rec.Body.String())
	}
	if rec := get("/brand/terminal-icon.png"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), cacheLogo) {
		t.Fatalf("ui-cache logo isolation: status=%d body=%q", rec.Code, rec.Body.String())
	}

	// Verify live edit in ui-cache works immediately too.
	cacheAssetV2 := bytes.Repeat([]byte("console.log('CACHE-ASSET-V2');"), 21)
	writeFileWithTime(filepath.Join(uiCacheDir, "assets", "bundle.js"), cacheAssetV2, t3)
	if rec := get("/assets/bundle.js"); rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), cacheAssetV2) {
		t.Fatalf("ui-cache live edit: status=%d body=%q", rec.Code, rec.Body.String())
	}
}

