package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gorilla/websocket"
	rtx5tcp "rtx5-tcp-protocol"
)

type step08NonSeekerFile struct {
	r    *bytes.Reader
	info fs.FileInfo
}

func (f *step08NonSeekerFile) Stat() (fs.FileInfo, error) { return f.info, nil }
func (f *step08NonSeekerFile) Read(p []byte) (int, error)  { return f.r.Read(p) }
func (f *step08NonSeekerFile) Close() error                { return nil }

// step08NonSeekerFS wraps an fs.FS so Open returns an fs.File without io.ReadSeeker,
// exercising the fallback write branch in serveEmbeddedSPA.
type step08NonSeekerFS struct {
	inner fs.FS
}

func (w step08NonSeekerFS) Open(name string) (fs.File, error) {
	f, err := w.inner.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.IsDir() {
		return w.inner.Open(name)
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	return &step08NonSeekerFile{r: bytes.NewReader(data), info: st}, nil
}

func TestServeEmbeddedSPA_WasmContentType(t *testing.T) {
	origWasmMIME := mime.TypeByExtension(".wasm")
	if origWasmMIME != "" {
		// Simulate a broken Windows Registry entry mapping .wasm to text/plain.
		if err := mime.AddExtensionType(".wasm", "text/plain"); err == nil {
			t.Cleanup(func() {
				_ = mime.AddExtensionType(".wasm", origWasmMIME)
			})
		}
	}

	dist := fstest.MapFS{
		"index.html":            &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")},
		"assets/app.js":         &fstest.MapFile{Data: []byte("console.log('ok');")},
		"assets/orrnn-vm.wasm":  &fstest.MapFile{Data: []byte("not-magic-bytes-proves-ext-mime")},
		"assets/UPPER.WASM":     &fstest.MapFile{Data: []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00}},
	}

	srv := &WebTerminalServer{
		defaultPort:   18403,
		exeDir:        t.TempDir(),
		distRoot:      dist,
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
	}
	srv.setDefaultBroker("orrnn", "Orrnn", "127.0.0.1:1")

	cases := []struct {
		name       string
		method     string
		path       string
		wantStatus int
		wantCT     string
	}{
		{name: "lowercase wasm GET", method: http.MethodGet, path: "/assets/orrnn-vm.wasm", wantStatus: http.StatusOK, wantCT: "application/wasm"},
		{name: "lowercase wasm HEAD", method: http.MethodHead, path: "/assets/orrnn-vm.wasm", wantStatus: http.StatusOK, wantCT: "application/wasm"},
		{name: "uppercase WASM GET", method: http.MethodGet, path: "/assets/UPPER.WASM", wantStatus: http.StatusOK, wantCT: "application/wasm"},
		{name: "missing wasm returns 404", method: http.MethodGet, path: "/assets/missing.wasm", wantStatus: http.StatusNotFound},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			rec := httptest.NewRecorder()
			srv.serveHTTP(rec, req)
			if rec.Code != tc.wantStatus {
				t.Fatalf("%s %s status = %d, want %d", tc.method, tc.path, rec.Code, tc.wantStatus)
			}
			if tc.wantCT != "" && rec.Header().Get("Content-Type") != tc.wantCT {
				t.Fatalf("%s %s Content-Type = %q, want %q", tc.method, tc.path, rec.Header().Get("Content-Type"), tc.wantCT)
			}
		})
	}

	t.Run("non-ReadSeeker fallback preserves application/wasm", func(t *testing.T) {
		nonSeekerSrv := &WebTerminalServer{
			defaultPort:   18403,
			exeDir:        t.TempDir(),
			distRoot:      step08NonSeekerFS{inner: dist},
			localUIOnly:   true,
			sessionTokens: make(map[string]string),
		}
		nonSeekerSrv.setDefaultBroker("orrnn", "Orrnn", "127.0.0.1:1")
		req := httptest.NewRequest(http.MethodGet, "/assets/orrnn-vm.wasm", nil)
		rec := httptest.NewRecorder()
		nonSeekerSrv.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if got := rec.Header().Get("Content-Type"); got != "application/wasm" {
			t.Fatalf("Content-Type = %q, want %q", got, "application/wasm")
		}
	})
}

type step08RecordedCall struct {
	service string
	method  string
	path    string
	query   string
}

func TestServeHTTP_WorkspaceAndAlgoProxyToGatewayWithoutDiskShim(t *testing.T) {
	var mu sync.Mutex
	var calls []step08RecordedCall

	recordHandler := func(svc string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			calls = append(calls, step08RecordedCall{
				service: svc,
				method:  r.Method,
				path:    r.URL.Path,
				query:   r.URL.RawQuery,
			})
			mu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{"service": svc, "path": r.URL.Path})
		}
	}

	gatewaySrv := httptest.NewServer(recordHandler("gateway"))
	defer gatewaySrv.Close()
	managerSrv := httptest.NewServer(recordHandler("manager"))
	defer managerSrv.Close()

	resolver := func(targetService, _ string) (string, string, error) {
		if targetService == "gateway" {
			return gatewaySrv.URL, gatewaySrv.URL, nil
		}
		return managerSrv.URL, managerSrv.URL, nil
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	go func() {
		for {
			raw, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			go func(c net.Conn) {
				tc, herr := rtx5tcp.AcceptTunnel(c, 5*time.Second)
				if herr != nil {
					_ = c.Close()
					return
				}
				sess := rtx5tcp.NewMuxSession(tc, true, resolver, nil)
				_ = sess.ServeLoop()
			}(raw)
		}
	}()

	tmpRoot := t.TempDir()
	binDir := filepath.Join(tmpRoot, "bin")
	if err := os.MkdirAll(binDir, 0755); err != nil {
		t.Fatal(err)
	}

	srv := &WebTerminalServer{
		defaultPort:   18403,
		exeDir:        binDir,
		distRoot:      fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")}},
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
	}
	srv.setDefaultBroker("orrnn", "Orrnn", ln.Addr().String())

	requests := []struct {
		method      string
		url         string
		wantService string
		wantPath    string
		wantQuery   string
	}{
		{http.MethodGet, "/api/v2/workspace/snapshot?symbol=EURUSD&timeframe=M1", "gateway", "/api/v2/workspace/snapshot", "symbol=EURUSD&timeframe=M1"},
		{http.MethodGet, "/api/v2/workspace/changes?since_rev=7", "gateway", "/api/v2/workspace/changes", "since_rev=7"},
		{http.MethodPut, "/api/v2/workspace/indicators/ind-1", "gateway", "/api/v2/workspace/indicators/ind-1", ""},
		{http.MethodDelete, "/api/v2/workspace/indicators/ind-1", "gateway", "/api/v2/workspace/indicators/ind-1", ""},
		{http.MethodGet, "/api/v2/algo/bots", "gateway", "/api/v2/algo/bots", ""},
		{http.MethodPost, "/api/v2/algo/bots/bot-1/start", "gateway", "/api/v2/algo/bots/bot-1/start", ""},
		{http.MethodPost, "/api/v2/algo/kill-switch?__app=admin", "gateway", "/api/v2/algo/kill-switch", "__app=admin"},
		{http.MethodGet, "/api/v2/workspace/snapshot?__app=manager", "gateway", "/api/v2/workspace/snapshot", "__app=manager"},
		{http.MethodGet, "/workspace/layouts?__app=manager", "manager", "/workspace/layouts", "__app=manager"},
	}

	for _, tc := range requests {
		req := httptest.NewRequest(tc.method, tc.url, strings.NewReader(`{}`))
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s returned status %d: %s", tc.method, tc.url, rec.Code, rec.Body.String())
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != len(requests) {
		t.Fatalf("recorded %d upstream calls, want %d", len(calls), len(requests))
	}
	for i, tc := range requests {
		got := calls[i]
		if got.service != tc.wantService || got.method != tc.method || got.path != tc.wantPath || got.query != tc.wantQuery {
			t.Fatalf("call[%d] = %+v, want service=%q method=%q path=%q query=%q",
				i, got, tc.wantService, tc.method, tc.wantPath, tc.wantQuery)
		}
	}

	if _, err := os.Stat(filepath.Join(tmpRoot, "runtime-data", "drawings")); !os.IsNotExist(err) {
		t.Fatalf("expected zero drawings disk-shim files for /api/v2/workspace/* or /api/v2/algo/*, stat err=%v", err)
	}
}

func TestServeHTTP_BinaryStreamAndBinaryOrderWS_ZeroRegression(t *testing.T) {
	prevGW := rtx5tcp.GetDefaultBinaryOrderGatewayAddr()
	t.Cleanup(func() {
		rtx5tcp.SetDefaultBinaryOrderGatewayAddr(prevGW)
	})

	gwAddr, _, lastDecoded, closeGW := startCapturingRTOGateway(t)
	defer closeGW()
	rtx5tcp.SetDefaultBinaryOrderGatewayAddr(gwAddr)
	rtx5tcp.PrewarmBinaryOrderGatewayPool()

	fb := startFakeBroker(t)
	srv := &WebTerminalServer{
		defaultPort:   18403,
		exeDir:        t.TempDir(),
		distRoot:      fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")}},
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
	}
	link := srv.setDefaultBroker("orrnn", "Orrnn", fb.addr)
	t.Cleanup(link.closeAll)
	// Pre-dial the session before seeding binHub because dialSlot clears stale market cache on fresh connect.
	if _, err := link.getOrDialSession(); err != nil {
		t.Fatalf("getOrDialSession failed: %v", err)
	}
	link.binHub.handleControlFrame(rtx5tcp.FrameBinaryTickBatch, rtx5tcp.EncodeBinaryTickBatch([]rtx5tcp.BinaryTick{
		{Symbol: "EURUSD", Bid: 1.0850, Ask: 1.0852, TimestampMs: time.Now().UnixMilli()},
	}))

	ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
	defer ts.Close()

	t.Run("binary stream", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/__rtx5_binary_stream", nil)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET /__rtx5_binary_stream failed: %v", err)
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		if ct := resp.Header.Get("Content-Type"); ct != "application/octet-stream" {
			t.Fatalf("Content-Type = %q, want application/octet-stream", ct)
		}
		if nosniff := resp.Header.Get("X-Content-Type-Options"); nosniff != "nosniff" {
			t.Fatalf("X-Content-Type-Options = %q, want nosniff", nosniff)
		}

		var hdr [4]byte
		var gotTick bool
		for !gotTick {
			if _, err := io.ReadFull(resp.Body, hdr[:]); err != nil {
				t.Fatalf("read frame header: %v", err)
			}
			pLen := binary.LittleEndian.Uint16(hdr[2:4])
			payload := make([]byte, pLen)
			if pLen > 0 {
				if _, err := io.ReadFull(resp.Body, payload); err != nil {
					t.Fatalf("read frame payload: %v", err)
				}
			}
			if hdr[0] == rtx5tcp.FrameBinaryTickBatch {
				ticks, derr := rtx5tcp.DecodeBinaryTickBatch(payload)
				if derr != nil || len(ticks) != 1 || ticks[0].Symbol != "EURUSD" || ticks[0].Bid != 1.0850 {
					t.Fatalf("unexpected tick batch: ticks=%+v err=%v", ticks, derr)
				}
				gotTick = true
			}
		}
	})

	t.Run("binary order ws", func(t *testing.T) {
		wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/__rtx5_binary_order_ws"
		wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{ts.URL}})
		if err != nil {
			t.Fatalf("dial /__rtx5_binary_order_ws failed: %v", err)
		}
		defer wsConn.Close()

		tok := "jwt-step08-ws-order"
		prebind := make([]byte, 6+len(tok))
		binary.LittleEndian.PutUint32(prebind[0:4], 0)
		binary.LittleEndian.PutUint16(prebind[4:6], uint16(len(tok)))
		copy(prebind[6:], tok)
		if err := wsConn.WriteMessage(websocket.BinaryMessage, prebind); err != nil {
			t.Fatalf("write prebind failed: %v", err)
		}

		orderReq := rtx5tcp.BinaryOrderFastReq{
			Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
			Side:          rtx5tcp.BinaryOrderSideBuy,
			AccountLogin:  200074,
			Volume:        0.10,
			Symbol:        rtx5tcp.PackBinarySymbol("EURUSD"),
			ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-step08-ws"),
			Magic:         424242,
		}
		wire := rtx5tcp.EncodeBinaryOrderFastReq(orderReq)
		hdr128 := wire[:rtx5tcp.BinaryOrderFastReqHeaderSize]
		extras := wire[rtx5tcp.BinaryOrderFastReqHeaderSize+2:]
		frame := make([]byte, 4+len(hdr128)+len(extras))
		binary.LittleEndian.PutUint32(frame[0:4], 77)
		copy(frame[4:132], hdr128)
		copy(frame[132:], extras)
		if err := wsConn.WriteMessage(websocket.BinaryMessage, frame); err != nil {
			t.Fatalf("write ws order failed: %v", err)
		}

		_ = wsConn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, rawResp, err := wsConn.ReadMessage()
		if err != nil {
			t.Fatalf("read ws order response failed: %v", err)
		}
		if gotID := binary.LittleEndian.Uint32(rawResp[0:4]); gotID != 77 {
			t.Fatalf("resp reqID = %d, want 77", gotID)
		}
		decResp, err := rtx5tcp.DecodeBinaryOrderFastResp(rawResp[4:])
		if err != nil || !decResp.IsOK() {
			t.Fatalf("ws order response not OK: resp=%+v err=%v", decResp, err)
		}
		if got := lastDecoded(); got.AuthToken != tok || got.Magic != 424242 {
			t.Fatalf("gateway decoded = %+v, want token=%q magic=424242", got, tok)
		}
	})
}
