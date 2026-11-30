package clientcore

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
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gorilla/websocket"
	rtx5tcp "rtx5-tcp-protocol"
)

type step08ClientNonSeekerFile struct {
	r    *bytes.Reader
	info fs.FileInfo
}

func (f *step08ClientNonSeekerFile) Stat() (fs.FileInfo, error) { return f.info, nil }
func (f *step08ClientNonSeekerFile) Read(p []byte) (int, error)  { return f.r.Read(p) }
func (f *step08ClientNonSeekerFile) Close() error                { return nil }

// step08ClientNonSeekerFS wraps an fs.FS so Open returns an fs.File without io.ReadSeeker,
// exercising the fallback write branch in DesktopClient.serveEmbeddedSPA.
type step08ClientNonSeekerFS struct {
	inner fs.FS
}

func (w step08ClientNonSeekerFS) Open(name string) (fs.File, error) {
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
	return &step08ClientNonSeekerFile{r: bytes.NewReader(data), info: st}, nil
}

func TestDesktopServeEmbeddedSPA_WasmContentType(t *testing.T) {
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
		"index.html":           &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")},
		"assets/app.js":        &fstest.MapFile{Data: []byte("console.log('ok');")},
		"assets/orrnn-vm.wasm": &fstest.MapFile{Data: []byte("not-magic-bytes-proves-ext-mime")},
		"assets/UPPER.WASM":    &fstest.MapFile{Data: []byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00}},
	}

	dc := &DesktopClient{
		cfg:      AppConfig{Kind: KindTerminal},
		distRoot: dist,
		binHub:   newClientBinaryMarketHub(),
	}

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
			dc.serveHTTP(rec, req)
			if rec.Code != tc.wantStatus {
				t.Fatalf("%s %s status = %d, want %d", tc.method, tc.path, rec.Code, tc.wantStatus)
			}
			if tc.wantCT != "" && rec.Header().Get("Content-Type") != tc.wantCT {
				t.Fatalf("%s %s Content-Type = %q, want %q", tc.method, tc.path, rec.Header().Get("Content-Type"), tc.wantCT)
			}
		})
	}

	t.Run("non-ReadSeeker fallback preserves application/wasm", func(t *testing.T) {
		nonSeekerDC := &DesktopClient{
			cfg:      AppConfig{Kind: KindTerminal},
			distRoot: step08ClientNonSeekerFS{inner: dist},
			binHub:   newClientBinaryMarketHub(),
		}
		req := httptest.NewRequest(http.MethodGet, "/assets/orrnn-vm.wasm", nil)
		rec := httptest.NewRecorder()
		nonSeekerDC.serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if got := rec.Header().Get("Content-Type"); got != "application/wasm" {
			t.Fatalf("Content-Type = %q, want %q", got, "application/wasm")
		}
	})
}

type step08ClientRecordedCall struct {
	service string
	method  string
	path    string
	query   string
}

func TestDesktopServeHTTP_WorkspaceAndAlgoProxyToGateway(t *testing.T) {
	var mu sync.Mutex
	var calls []step08ClientRecordedCall

	recordHandler := func(svc string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			calls = append(calls, step08ClientRecordedCall{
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

	requests := []struct {
		kind        AppKind
		method      string
		url         string
		wantService string
		wantPath    string
		wantQuery   string
	}{
		{KindTerminal, http.MethodGet, "/api/v2/workspace/snapshot?symbol=EURUSD&timeframe=M1", "gateway", "/api/v2/workspace/snapshot", "symbol=EURUSD&timeframe=M1"},
		{KindTerminal, http.MethodPut, "/api/v2/workspace/indicators/ind-1", "gateway", "/api/v2/workspace/indicators/ind-1", ""},
		{KindTerminal, http.MethodDelete, "/api/v2/workspace/indicators/ind-1", "gateway", "/api/v2/workspace/indicators/ind-1", ""},
		{KindTerminal, http.MethodGet, "/api/v2/algo/bots", "gateway", "/api/v2/algo/bots", ""},
		{KindAdmin, http.MethodPost, "/api/v2/algo/kill-switch", "gateway", "/api/v2/algo/kill-switch", ""},
		{KindManager, http.MethodPost, "/api/v2/algo/bots/bot-1/kill", "gateway", "/api/v2/algo/bots/bot-1/kill", ""},
		{KindMobile, http.MethodGet, "/ext-api/api/v2/workspace/changes?since_rev=3", "gateway", "/api/v2/workspace/changes", "since_rev=3"},
		{KindManager, http.MethodGet, "/workspace/layouts", "manager", "/workspace/layouts", ""},
	}

	clients := map[AppKind]*DesktopClient{}
	for _, kind := range []AppKind{KindTerminal, KindAdmin, KindManager, KindMobile} {
		dc := &DesktopClient{
			cfg: AppConfig{
				Kind:     kind,
				PeerRole: rtx5tcp.RoleTraderTerminalClient,
			},
			distRoot:      fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")}},
			targetTCPAddr: ln.Addr().String(),
			binHub:        newClientBinaryMarketHub(),
		}
		t.Cleanup(func() {
			dc.mu.RLock()
			s := dc.activeMux
			dc.mu.RUnlock()
			if s != nil {
				_ = s.Close()
			}
		})
		clients[kind] = dc
	}

	for _, tc := range requests {
		req := httptest.NewRequest(tc.method, tc.url, strings.NewReader(`{}`))
		rec := httptest.NewRecorder()
		clients[tc.kind].serveHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s %s (%s) returned status %d: %s", tc.method, tc.url, tc.kind, rec.Code, rec.Body.String())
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
}

func TestDesktopServeHTTP_BinaryStreamAndBinaryOrderWS_ZeroRegression(t *testing.T) {
	t.Run("binary stream", func(t *testing.T) {
		brokerLn, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer brokerLn.Close()

		go func() {
			for {
				raw, aerr := brokerLn.Accept()
				if aerr != nil {
					return
				}
				go func(c net.Conn) {
					tc, herr := rtx5tcp.AcceptTunnel(c, 5*time.Second)
					if herr != nil {
						_ = c.Close()
						return
					}
					sess := rtx5tcp.NewMuxSession(tc, true, nil, nil)
					_ = sess.ServeLoop()
				}(raw)
			}
		}()

		dc := &DesktopClient{
			cfg: AppConfig{
				Kind:     KindTerminal,
				PeerRole: rtx5tcp.RoleTraderTerminalClient,
			},
			distRoot:      fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")}},
			targetTCPAddr: brokerLn.Addr().String(),
			binHub:        newClientBinaryMarketHub(),
		}
		dc.binHub.handleControlFrame(rtx5tcp.FrameBinaryTickBatch, rtx5tcp.EncodeBinaryTickBatch([]rtx5tcp.BinaryTick{
			{Symbol: "EURUSD", Bid: 1.0915, Ask: 1.0917, TimestampMs: time.Now().UnixMilli()},
		}))
		t.Cleanup(func() {
			dc.mu.RLock()
			s := dc.activeMux
			dc.mu.RUnlock()
			if s != nil {
				_ = s.Close()
			}
		})

		ts := httptest.NewServer(http.HandlerFunc(dc.serveHTTP))
		defer ts.Close()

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
				if derr != nil || len(ticks) != 1 || ticks[0].Symbol != "EURUSD" || ticks[0].Bid != 1.0915 {
					t.Fatalf("unexpected tick batch: ticks=%+v err=%v", ticks, derr)
				}
				gotTick = true
			}
		}
	})

	t.Run("binary order ws via primary serveHTTP", func(t *testing.T) {
		h := startWSOrderTestHarness(t)
		defer h.cleanup()

		wsURL := strings.Replace(h.localURL, "http://", "ws://", 1) + "/__rtx5_binary_order_ws?route_generation=" + h.routeGeneration()
		wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{h.localURL}})
		if err != nil {
			t.Fatalf("dial /__rtx5_binary_order_ws failed: %v", err)
		}
		defer wsConn.Close()

		tok := "jwt-step08-desktop-ws"
		prebind := make([]byte, 6+len(tok))
		binary.LittleEndian.PutUint32(prebind[0:4], 0)
		binary.LittleEndian.PutUint16(prebind[4:6], uint16(len(tok)))
		copy(prebind[6:], tok)
		if err := wsConn.WriteMessage(websocket.BinaryMessage, prebind); err != nil {
			t.Fatalf("write prebind failed: %v", err)
		}

		req := rtx5tcp.BinaryOrderFastReq{
			Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
			Side:          rtx5tcp.BinaryOrderSideBuy,
			AccountLogin:  200074,
			Ticket:        777888,
			Volume:        0.20,
			Symbol:        rtx5tcp.PackBinarySymbol("EURUSD"),
			ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-step08-desk"),
		}
		if err := wsConn.WriteMessage(websocket.BinaryMessage, buildWSModeAFrame(55, req)); err != nil {
			t.Fatalf("write ws order failed: %v", err)
		}
		_ = wsConn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, rawResp, err := wsConn.ReadMessage()
		if err != nil {
			t.Fatalf("read ws order response failed: %v", err)
		}
		gotID, resp := decodeWSOrderResponse(t, rawResp)
		if gotID != 55 || !resp.IsOK() || resp.OrderTicket != 777888 {
			t.Fatalf("unexpected ws order response: id=%d resp=%+v", gotID, resp)
		}
	})
}
