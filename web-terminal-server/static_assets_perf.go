package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	staticCompressMinBytes = 256
	staticAssetCacheLimit  = 4096
	staticAssetEvictBatch  = 128
)

var (
	staticFallbackModTime    = time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	staticFallbackModTimeStr = staticFallbackModTime.Format(http.TimeFormat)
	gzipBestSpeedPool        = sync.Pool{
		New: func() any {
			zw, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
			return zw
		},
	}
	gzipBufPool = sync.Pool{
		New: func() any {
			return &bytes.Buffer{}
		},
	}
)

type staticAssetKey struct {
	appKind   string
	uiSource  string
	treeSHA   string
	isDiskDir bool
	dirTag    string
	cleanPath string
}

type cachedStaticAsset struct {
	raw           []byte
	gz            []byte
	br            []byte
	etagBase      string
	etagRaw       string
	etagGz        string
	etagBr        string
	contentType   string
	size          int64
	modUnixNano   int64
	lastModified  time.Time
	lastModHeader string
	lenRawStr     string
	lenGzStr      string
	lenBrStr      string
}

type assetFlight struct {
	done  chan struct{}
	entry *cachedStaticAsset
	err   error
}

func cleanStaticRequestPath(rawPath string) string {
	if len(rawPath) > 1 && rawPath[0] == '/' && rawPath[len(rawPath)-1] != '/' &&
		!strings.Contains(rawPath, "//") && !strings.Contains(rawPath, "/.") {
		return rawPath[1:]
	}
	return strings.TrimPrefix(path.Clean("/"+rawPath), "/")
}

func isCompressibleStaticType(ctype, assetPath string) bool {
	ext := strings.ToLower(path.Ext(assetPath))
	switch ext {
	case ".js", ".mjs", ".css", ".html", ".htm", ".svg", ".json", ".webmanifest", ".txt", ".xml", ".wasm", ".map":
		return true
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".woff", ".woff2", ".ico", ".zip", ".gz", ".br":
		return false
	}
	lc := strings.ToLower(ctype)
	return strings.HasPrefix(lc, "text/") ||
		strings.Contains(lc, "javascript") ||
		strings.Contains(lc, "json") ||
		strings.Contains(lc, "svg+xml") ||
		strings.Contains(lc, "wasm")
}

func compressGzipPooled(raw []byte) []byte {
	if len(raw) < staticCompressMinBytes {
		return nil
	}
	buf := gzipBufPool.Get().(*bytes.Buffer)
	buf.Reset()
	zw := gzipBestSpeedPool.Get().(*gzip.Writer)
	zw.Reset(buf)
	_, werr := zw.Write(raw)
	cerr := zw.Close()
	zw.Reset(io.Discard)
	gzipBestSpeedPool.Put(zw)
	if werr != nil || cerr != nil || buf.Len() >= len(raw) {
		if buf.Cap() <= 256*1024 {
			buf.Reset()
			gzipBufPool.Put(buf)
		}
		return nil
	}
	// Trim cached gzip slice to exact length so pooled/grown buffer slack is never pinned in RAM.
	out := make([]byte, buf.Len())
	copy(out, buf.Bytes())
	if buf.Cap() <= 256*1024 {
		buf.Reset()
		gzipBufPool.Put(buf)
	}
	return out
}

func computeStrongETagBase(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:16])
}

func formatETag(base, encoding string) string {
	if base == "" {
		return ""
	}
	if encoding == "" {
		return `"` + base + `"`
	}
	return `"` + base + "-" + encoding + `"`
}

func addVaryHeader(h http.Header, token string) {
	vals := h.Values("Vary")
	for _, existing := range vals {
		rem := existing
		for {
			part, after, found := strings.Cut(rem, ",")
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return
			}
			if !found {
				break
			}
			rem = after
		}
	}
	if len(vals) == 0 || vals[0] == "" {
		h.Set("Vary", token)
		return
	}
	h.Set("Vary", vals[0]+", "+token)
}

func acceptsContentEncoding(acceptHeader, target string) bool {
	if acceptHeader == "" {
		return false
	}
	rem := acceptHeader
	for {
		item, after, found := strings.Cut(rem, ",")
		part := strings.TrimSpace(item)
		if part != "" {
			if semi := strings.IndexByte(part, ';'); semi >= 0 {
				enc := strings.TrimSpace(part[:semi])
				if strings.EqualFold(enc, target) {
					qZero := false
					params := strings.TrimSpace(part[semi+1:])
					for {
						p, pAfter, pFound := strings.Cut(params, ";")
						if k, v, hasEq := strings.Cut(strings.TrimSpace(p), "="); hasEq &&
							strings.EqualFold(strings.TrimSpace(k), "q") {
							if q, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil && q <= 0 {
								qZero = true
							}
						}
						if !pFound {
							break
						}
						params = pAfter
					}
					return !qZero
				}
			} else if strings.EqualFold(part, target) {
				return true
			}
		}
		if !found {
			break
		}
		rem = after
	}
	return false
}

func selectAssetEncoding(r *http.Request, hasBr, hasGzip bool) string {
	if r == nil || r.Header.Get("Range") != "" {
		return ""
	}
	ae := r.Header.Get("Accept-Encoding")
	if hasBr && acceptsContentEncoding(ae, "br") {
		return "br"
	}
	if hasGzip && acceptsContentEncoding(ae, "gzip") {
		return "gzip"
	}
	return ""
}

func headerMatchesETag(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" || etag == "" {
		return false
	}
	if ifNoneMatch == etag || ifNoneMatch == "*" {
		return true
	}
	cleanTarget := strings.TrimPrefix(strings.TrimSpace(etag), "W/")
	rem := ifNoneMatch
	for {
		cand, after, found := strings.Cut(rem, ",")
		c := strings.TrimSpace(cand)
		if c == "*" || c == etag || strings.TrimPrefix(c, "W/") == cleanTarget {
			return true
		}
		if !found {
			break
		}
		rem = after
	}
	return false
}

func (c *WebTerminalServer) assetCacheKeyForApp(appKind, cleanPath string) staticAssetKey {
	if appKind == "" {
		appKind = "terminal"
	}
	ep := c.otaEpochForApp(appKind)
	return c.assetCacheKeyForAppRoot(appKind, ep, false, "embedded", cleanPath)
}

func (c *WebTerminalServer) assetCacheKeyForAppRoot(appKind string, ep otaAppEpoch, isDiskDir bool, dirTag, cleanPath string) staticAssetKey {
	if appKind == "" {
		appKind = "terminal"
	}
	return staticAssetKey{
		appKind:   appKind,
		uiSource:  ep.uiSource,
		treeSHA:   ep.treeSHA,
		isDiskDir: isDiskDir,
		dirTag:    dirTag,
		cleanPath: cleanPath,
	}
}

// putStaticAssetLocked inserts key->entry while enforcing staticAssetCacheLimit via
// bounded oldest-first batch eviction (never wiping the entire cache).
// Caller must hold c.assetCacheMu.Lock().
func (c *WebTerminalServer) putStaticAssetLocked(key staticAssetKey, entry *cachedStaticAsset) {
	if c.assetCache == nil {
		c.assetCache = make(map[staticAssetKey]*cachedStaticAsset, 64)
	}
	if _, exists := c.assetCache[key]; exists {
		c.assetCache[key] = entry
		return
	}
	if len(c.assetCache) >= staticAssetCacheLimit {
		evicted := 0
		keepIdx := 0
		for i, k := range c.assetCacheOrder {
			if evicted < staticAssetEvictBatch && k.appKind != "_inline" {
				if _, ok := c.assetCache[k]; ok {
					delete(c.assetCache, k)
					evicted++
				}
				continue
			}
			if _, ok := c.assetCache[k]; ok {
				c.assetCacheOrder[keepIdx] = c.assetCacheOrder[i]
				keepIdx++
			}
		}
		var zero staticAssetKey
		for i := keepIdx; i < len(c.assetCacheOrder); i++ {
			c.assetCacheOrder[i] = zero
		}
		c.assetCacheOrder = c.assetCacheOrder[:keepIdx]
		// Safety fallback if entries existed outside assetCacheOrder.
		for k := range c.assetCache {
			if len(c.assetCache) < staticAssetCacheLimit || evicted >= staticAssetEvictBatch {
				break
			}
			if k.appKind == "_inline" {
				continue
			}
			delete(c.assetCache, k)
			evicted++
		}
	}
	c.assetCache[key] = entry
	c.assetCacheOrder = append(c.assetCacheOrder, key)
}

func (c *WebTerminalServer) loadStaticAssetCached(activeFS fs.FS, appKind, cleanPath, contentType string, st fs.FileInfo, f fs.File) (*cachedStaticAsset, error) {
	return c.loadStaticAssetCachedWithKey(activeFS, c.assetCacheKeyForApp(appKind, cleanPath), cleanPath, contentType, st, f)
}

func (c *WebTerminalServer) loadStaticAssetCachedWithKey(activeFS fs.FS, key staticAssetKey, cleanPath, contentType string, st fs.FileInfo, f fs.File) (*cachedStaticAsset, error) {
	stSize := st.Size()
	stModNano := st.ModTime().UnixNano()

	c.assetCacheMu.RLock()
	entry := c.assetCache[key]
	c.assetCacheMu.RUnlock()
	if entry != nil && entry.size == stSize && entry.modUnixNano == stModNano {
		return entry, nil
	}

	// Per-key singleflight: prevent concurrent misses from stampeding io.ReadAll + gzip + SHA-256.
	c.assetFlightMu.Lock()
	if c.assetFlights == nil {
		c.assetFlights = make(map[staticAssetKey]*assetFlight, 16)
	}
	if fl, inFlight := c.assetFlights[key]; inFlight {
		c.assetFlightMu.Unlock()
		<-fl.done
		if fl.err == nil && fl.entry != nil && fl.entry.size == stSize && fl.entry.modUnixNano == stModNano {
			return fl.entry, nil
		}
		if fl.err != nil {
			return nil, fl.err
		}
	} else {
		// Re-check cache after acquiring flight lock in case a previous leader just finished.
		c.assetCacheMu.RLock()
		entry = c.assetCache[key]
		c.assetCacheMu.RUnlock()
		if entry != nil && entry.size == stSize && entry.modUnixNano == stModNano {
			c.assetFlightMu.Unlock()
			return entry, nil
		}
		fl := &assetFlight{done: make(chan struct{})}
		c.assetFlights[key] = fl
		c.assetFlightMu.Unlock()

		var loaded *cachedStaticAsset
		var lerr error
		func() {
			defer func() {
				fl.entry = loaded
				fl.err = lerr
				c.assetFlightMu.Lock()
				delete(c.assetFlights, key)
				c.assetFlightMu.Unlock()
				close(fl.done)
			}()
			loaded, lerr = c.buildAndCacheStaticAsset(activeFS, key, cleanPath, contentType, st, f, stSize, stModNano)
		}()
		return loaded, lerr
	}

	return c.buildAndCacheStaticAsset(activeFS, key, cleanPath, contentType, st, f, stSize, stModNano)
}

func (c *WebTerminalServer) buildAndCacheStaticAsset(activeFS fs.FS, key staticAssetKey, cleanPath, contentType string, st fs.FileInfo, f fs.File, stSize, stModNano int64) (*cachedStaticAsset, error) {
	raw, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	var brData []byte
	var gzData []byte
	if isCompressibleStaticType(contentType, cleanPath) {
		if bf, berr := activeFS.Open(cleanPath + ".br"); berr == nil {
			if bRaw, rerr := io.ReadAll(bf); rerr == nil && len(bRaw) > 0 && len(bRaw) < len(raw) {
				brData = bRaw
			}
			_ = bf.Close()
		}
		gzData = compressGzipPooled(raw)
	}

	modTime := st.ModTime().UTC()
	if modTime.IsZero() {
		modTime = staticFallbackModTime
	}

	etagBase := computeStrongETagBase(raw)
	entry := &cachedStaticAsset{
		raw:           raw,
		gz:            gzData,
		br:            brData,
		etagBase:      etagBase,
		etagRaw:       formatETag(etagBase, ""),
		etagGz:        formatETag(etagBase, "gzip"),
		etagBr:        formatETag(etagBase, "br"),
		contentType:   contentType,
		size:          stSize,
		modUnixNano:   stModNano,
		lastModified:  modTime,
		lastModHeader: modTime.UTC().Format(http.TimeFormat),
		lenRawStr:     strconv.Itoa(len(raw)),
		lenGzStr:      strconv.Itoa(len(gzData)),
		lenBrStr:      strconv.Itoa(len(brData)),
	}

	c.assetCacheMu.Lock()
	c.putStaticAssetLocked(key, entry)
	c.assetCacheMu.Unlock()
	return entry, nil
}

func writeStaticAssetResponse(w http.ResponseWriter, r *http.Request, entry *cachedStaticAsset) {
	if entry == nil {
		return
	}
	hdr := w.Header()
	hasBr := len(entry.br) > 0
	hasGz := len(entry.gz) > 0
	if hasBr || hasGz {
		addVaryHeader(hdr, "Accept-Encoding")
	}
	if r != nil && r.Header.Get("Range") != "" && len(entry.raw) > 0 {
		etag := entry.etagRaw
		if etag == "" {
			etag = formatETag(entry.etagBase, "")
		}
		if etag != "" {
			hdr.Set("ETag", etag)
		}
		http.ServeContent(w, r, "", entry.lastModified, bytes.NewReader(entry.raw))
		return
	}

	enc := selectAssetEncoding(r, hasBr, hasGz)
	body := entry.raw
	etag := entry.etagRaw
	lenStr := entry.lenRawStr
	switch enc {
	case "br":
		body = entry.br
		etag = entry.etagBr
		lenStr = entry.lenBrStr
		hdr.Set("Content-Encoding", "br")
	case "gzip":
		body = entry.gz
		etag = entry.etagGz
		lenStr = entry.lenGzStr
		hdr.Set("Content-Encoding", "gzip")
	}
	if etag == "" && entry.etagBase != "" {
		etag = formatETag(entry.etagBase, enc)
	}
	if etag != "" {
		hdr.Set("ETag", etag)
	}
	if entry.lastModHeader != "" {
		hdr.Set("Last-Modified", entry.lastModHeader)
	} else if !entry.lastModified.IsZero() {
		hdr.Set("Last-Modified", entry.lastModified.UTC().Format(http.TimeFormat))
	}

	if r != nil && etag != "" {
		inm := r.Header.Get("If-None-Match")
		if inm != "" {
			if headerMatchesETag(inm, etag) {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		} else if ims := r.Header.Get("If-Modified-Since"); ims != "" {
			if t, perr := http.ParseTime(ims); perr == nil && !entry.lastModified.Truncate(time.Second).After(t) {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}

	if lenStr == "" {
		lenStr = strconv.Itoa(len(body))
	}
	hdr.Set("Content-Length", lenStr)
	w.WriteHeader(http.StatusOK)
	if r != nil && r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(body)
}

func (c *WebTerminalServer) serveInlineCompressedJS(w http.ResponseWriter, r *http.Request, assetKey string, raw []byte) {
	key := staticAssetKey{appKind: "_inline", cleanPath: assetKey}
	c.assetCacheMu.RLock()
	entry := c.assetCache[key]
	c.assetCacheMu.RUnlock()
	if entry == nil || entry.size != int64(len(raw)) {
		gz := compressGzipPooled(raw)
		entry = &cachedStaticAsset{
			raw:         raw,
			gz:          gz,
			contentType: "application/javascript; charset=utf-8",
			size:        int64(len(raw)),
			lenRawStr:   strconv.Itoa(len(raw)),
			lenGzStr:    strconv.Itoa(len(gz)),
		}
		c.assetCacheMu.Lock()
		c.putStaticAssetLocked(key, entry)
		c.assetCacheMu.Unlock()
	}

	hdr := w.Header()
	addVaryHeader(hdr, "Accept-Encoding")
	enc := selectAssetEncoding(r, false, len(entry.gz) > 0)
	body := entry.raw
	lenStr := entry.lenRawStr
	if enc == "gzip" {
		body = entry.gz
		lenStr = entry.lenGzStr
		hdr.Set("Content-Encoding", "gzip")
	}
	if lenStr == "" {
		lenStr = strconv.Itoa(len(body))
	}
	hdr.Set("Content-Length", lenStr)
	w.WriteHeader(http.StatusOK)
	if r != nil && r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(body)
}

func (c *WebTerminalServer) serveCompressedBytes(w http.ResponseWriter, r *http.Request, raw []byte) {
	if r != nil && len(raw) >= staticCompressMinBytes && acceptsContentEncoding(r.Header.Get("Accept-Encoding"), "gzip") {
		addVaryHeader(w.Header(), "Accept-Encoding")
		if gz := compressGzipPooled(raw); len(gz) > 0 {
			w.Header().Set("Content-Encoding", "gzip")
			w.Header().Set("Content-Length", strconv.Itoa(len(gz)))
			_, _ = w.Write(gz)
			return
		}
	}
	_, _ = w.Write(raw)
}

func isStreamingOrBinaryProxyPath(p string) bool {
	return strings.HasPrefix(p, "/ws/") ||
		strings.HasPrefix(p, "/__rtx5_binary") ||
		strings.Contains(p, "/stream") ||
		p == "/fix-ws" || strings.HasPrefix(p, "/fix-ws/")
}

func setUnbufferedProxyHeaders(h http.Header) {
	if h == nil {
		return
	}
	h.Set("X-Accel-Buffering", "no")
}

func formatStrongByteETag(data []byte) string {
	return fmt.Sprintf(`"%s"`, computeStrongETagBase(data))
}
