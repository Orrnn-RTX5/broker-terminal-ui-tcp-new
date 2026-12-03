package rtx5tcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func startWaveL6TunnelPair(tb testing.TB) (clientTC *TunnelConn, serverTC *TunnelConn, cleanup func()) {
	tb.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		tb.Fatalf("listen: %v", err)
	}
	srvCh := make(chan *TunnelConn, 1)
	go func() {
		raw, aerr := ln.Accept()
		if aerr != nil {
			srvCh <- nil
			return
		}
		tc, terr := AcceptTunnel(raw, 5*time.Second)
		if terr != nil {
			_ = raw.Close()
			srvCh <- nil
			return
		}
		srvCh <- tc
	}()

	clientTC, err = DialTunnel(ln.Addr().String(), RoleTraderTerminalClient, 5*time.Second)
	if err != nil {
		_ = ln.Close()
		tb.Fatalf("DialTunnel: %v", err)
	}
	serverTC = <-srvCh
	if serverTC == nil {
		_ = clientTC.Close()
		_ = ln.Close()
		tb.Fatal("AcceptTunnel failed")
	}
	return clientTC, serverTC, func() {
		_ = clientTC.Close()
		_ = serverTC.Close()
		_ = ln.Close()
	}
}

func startWaveL6SessionPair(tb testing.TB, resolver TargetResolver, clientControl ControlFrameHandler, serverControl ControlFrameHandler) (clientSess *MuxSession, serverSess *MuxSession, cleanup func()) {
	tb.Helper()
	clientTC, serverTC, closeTunnels := startWaveL6TunnelPair(tb)
	serverSess = NewMuxSession(serverTC, true, resolver, serverControl)
	clientSess = NewMuxSession(clientTC, false, nil, clientControl)
	go func() {
		_ = serverSess.ServeLoop()
	}()
	go func() {
		_ = clientSess.ServeLoop()
	}()
	return clientSess, serverSess, func() {
		_ = clientSess.Close()
		_ = serverSess.Close()
		closeTunnels()
	}
}

func TestReadMuxFrameLimit_PayloadCapEqualsLen(t *testing.T) {
	clientTC, serverTC, cleanup := startWaveL6TunnelPair(t)
	defer cleanup()

	cases := []struct {
		name    string
		payload []byte
	}{
		{name: "empty_nil", payload: nil},
		{name: "empty_slice", payload: []byte{}},
		{name: "1_byte", payload: []byte{0x42}},
		{name: "17_bytes", payload: []byte("hello-wave-l6-ui!")},
		{name: "4096_bytes", payload: bytes.Repeat([]byte("X"), 4096)},
		{name: "64KiB", payload: bytes.Repeat([]byte("Z"), 64*1024)},
	}

	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sid := uint32(i + 1)
			if err := clientTC.WriteMuxFrame(FrameBinaryTickBatch, sid, FlagFIN, tc.payload); err != nil {
				t.Fatalf("WriteMuxFrame failed: %v", err)
			}
			ft, gotSID, flags, got, err := serverTC.ReadMuxFrameLimit(MaxEncryptedFrameBytes)
			if err != nil {
				t.Fatalf("ReadMuxFrameLimit failed: %v", err)
			}
			if ft != FrameBinaryTickBatch || gotSID != sid || flags != FlagFIN {
				t.Fatalf("frame header mismatch: ft=%d sid=%d flags=%d", ft, gotSID, flags)
			}
			if !bytes.Equal(got, tc.payload) {
				t.Fatalf("payload mismatch: len=%d want=%d", len(got), len(tc.payload))
			}
			if cap(got) != len(got) {
				t.Fatalf("cap(payload)=%d != len(payload)=%d (GCM tag capacity leaked!)", cap(got), len(got))
			}
			if len(got) > 0 {
				origPtr := &got[0]
				extended := append(got, 0xAB)
				if &extended[0] == origPtr {
					t.Fatal("append reused backing array beyond len(payload); trailing GCM tag capacity was exposed")
				}
			}
		})
	}
}

type blockingResponseWriter struct {
	hdr          http.Header
	status       int
	firstWriteCh chan struct{}
	unblockCh    chan struct{}
	firstOnce    sync.Once
	mu           sync.Mutex
	written      int
}

func newBlockingResponseWriter() *blockingResponseWriter {
	return &blockingResponseWriter{
		hdr:          make(http.Header),
		firstWriteCh: make(chan struct{}),
		unblockCh:    make(chan struct{}),
	}
}

func (b *blockingResponseWriter) Header() http.Header  { return b.hdr }
func (b *blockingResponseWriter) WriteHeader(code int) { b.status = code }
func (b *blockingResponseWriter) Write(p []byte) (int, error) {
	blocked := false
	b.firstOnce.Do(func() {
		blocked = true
		close(b.firstWriteCh)
	})
	if blocked {
		<-b.unblockCh
	}
	b.mu.Lock()
	b.written += len(p)
	b.mu.Unlock()
	return len(p), nil
}

func TestMuxSession_NoHoL_RPCOverflow(t *testing.T) {
	t.Run("rpcWaiter compaction and overflow contract", func(t *testing.T) {
		w := newRPCWaiter()
		// Steady-state pipelined push/pop must compact without unbounded growth.
		for i := 0; i < 400; i++ {
			if w.pushChunk(rpcChunk{data: []byte{byte(i)}}) {
				t.Fatalf("unexpected overflow at i=%d", i)
			}
			if i > 0 {
				ch, ok, hasMore := w.popChunk()
				if !ok || !hasMore || len(ch.data) != 1 || ch.data[0] != byte(i-1) {
					t.Fatalf("unexpected pop at i=%d: ok=%v hasMore=%v data=%v", i, ok, hasMore, ch.data)
				}
			}
		}
		ch, ok, hasMore := w.popChunk()
		if !ok || hasMore || len(ch.data) != 1 || ch.data[0] != byte(399&0xff) {
			t.Fatalf("final pop mismatch: ok=%v hasMore=%v", ok, hasMore)
		}

		// Overflow at maxPendingRPCChunks must clear queued chunks, enqueue errRPCStreamBackpressure with fin=true.
		for i := 0; i < maxPendingRPCChunks; i++ {
			if w.pushChunk(rpcChunk{data: []byte("x")}) {
				t.Fatalf("premature overflow at %d", i)
			}
		}
		if !w.pushChunk(rpcChunk{data: []byte("overflow"), fin: true}) {
			t.Fatal("expected overflow=true on maxPendingRPCChunks+1 chunk")
		}
		errChunk, ok, hasMore := w.popChunk()
		if !ok || hasMore || !errChunk.fin || !errors.Is(errChunk.err, errRPCStreamBackpressure) {
			t.Fatalf("unexpected overflow terminal chunk: ok=%v hasMore=%v chunk=%+v", ok, hasMore, errChunk)
		}
	})

	t.Run("live tunnel RPC overflow never blocks ServeLoop ping and aborts upstream", func(t *testing.T) {
		clientTC, serverTC, cleanup := startWaveL6TunnelPair(t)
		defer cleanup()

		clientSess := NewMuxSession(clientTC, false, nil, nil)
		go func() {
			_ = clientSess.ServeLoop()
		}()
		defer clientSess.Close()

		abortCh := make(chan uint32, 4)
		// Raw mock server handling FramePing and flooding an RPC stream.
		go func() {
			for {
				ft, sid, _, payload, err := serverTC.ReadMuxFrame()
				if err != nil {
					return
				}
				switch ft {
				case FramePing:
					_ = serverTC.WriteMuxFrame(FramePong, sid, FlagNone, payload)
				case FrameRPCAbort:
					select {
					case abortCh <- sid:
					default:
					}
				case FrameRPCReq:
					hdrBytes, _ := json.Marshal(RPCResponseMeta{
						StatusCode: http.StatusOK,
						Headers:    map[string][]string{"Content-Type": {"application/octet-stream"}},
					})
					_ = serverTC.WriteMuxFrame(FrameRPCRespHeader, sid, FlagNone, hdrBytes)
					chunkData := bytes.Repeat([]byte("C"), 1024)
					for i := 0; i < maxPendingRPCChunks+128; i++ {
						flags := FlagNone
						if i == maxPendingRPCChunks+127 {
							flags = FlagFIN
						}
						if err := serverTC.WriteMuxFrame(FrameRPCRespChunk, sid, flags, chunkData); err != nil {
							return
						}
					}
				}
			}
		}()

		bw := newBlockingResponseWriter()
		proxyDone := make(chan struct{})
		go func() {
			defer close(proxyDone)
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/v2/flood", nil)
			clientSess.ProxyHTTP(bw, req, "gateway")
		}()

		select {
		case <-bw.firstWriteCh:
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for first chunk write")
		}

		// Server must receive FrameRPCAbort triggered by overflow while consumer is still stalled!
		select {
		case <-abortCh:
		case <-time.After(2 * time.Second):
			t.Fatal("expected FrameRPCAbort on RPC backpressure overflow")
		}

		// Measure peer ping RTT while slow consumer is still blocked: must be <100ms (zero HoL!).
		t0 := time.Now()
		rtt, err := clientSess.MeasurePingRTT(500 * time.Millisecond)
		elapsed := time.Since(t0)
		if err != nil {
			t.Fatalf("MeasurePingRTT failed during RPC overflow: %v", err)
		}
		if elapsed >= 100*time.Millisecond {
			t.Fatalf("ServeLoop HoL detected during RPC overflow: ping took %v (rtt=%.2fms), want <100ms", elapsed, rtt)
		}

		// Unblock stalled writer; ProxyHTTP must finish cleanly in <500ms.
		unblockAt := time.Now()
		close(bw.unblockCh)
		select {
		case <-proxyDone:
			if d := time.Since(unblockAt); d >= 500*time.Millisecond {
				t.Fatalf("ProxyHTTP took %v to exit after unblock, want <500ms", d)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("ProxyHTTP hung after RPC overflow")
		}

		clientSess.rpcMu.Lock()
		remaining := len(clientSess.rpcWaiters)
		clientSess.rpcMu.Unlock()
		if remaining != 0 {
			t.Fatalf("leaked rpcWaiters=%d after overflow", remaining)
		}
	})
}

func TestMuxSession_NoHoL_SlowWebSocket(t *testing.T) {
	backendDone := make(chan struct{})
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer func() {
			_ = c.Close()
			close(backendDone)
		}()

		// Continuously blast 8 KiB frames until client closes or errors.
		stopWrite := make(chan struct{})
		go func() {
			defer close(stopWrite)
			for {
				if _, _, rerr := c.ReadMessage(); rerr != nil {
					return
				}
			}
		}()

		msg := bytes.Repeat([]byte("W"), 8*1024)
		for i := 0; i < 6000; i++ {
			select {
			case <-stopWrite:
				return
			default:
			}
			_ = c.SetWriteDeadline(time.Now().Add(2 * time.Second))
			if err := c.WriteMessage(websocket.BinaryMessage, msg); err != nil {
				return
			}
		}
	}))
	defer backend.Close()

	clientSess, _, cleanup := startWaveL6SessionPair(t, func(_, _ string) (string, string, error) {
		return backend.URL, "http://127.0.0.1:5173", nil
	}, nil, nil)
	defer cleanup()

	proxyDone := make(chan time.Duration, 1)
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		clientSess.ProxyHTTP(w, r, "bridge")
		proxyDone <- time.Since(start)
	}))
	defer proxySrv.Close()

	// Connect with a raw TCP socket, perform WS HTTP Upgrade, then NEVER read from it so
	// both TCP send buffer and wsStream.msgCh (2048) saturate immediately.
	proxyAddr := strings.TrimPrefix(proxySrv.URL, "http://")
	rawConn, err := net.DialTimeout("tcp", proxyAddr, 3*time.Second)
	if err != nil {
		t.Fatalf("dial proxy: %v", err)
	}
	defer rawConn.Close()
	if tc, ok := rawConn.(*net.TCPConn); ok {
		_ = tc.SetReadBuffer(4096)
	}

	reqStr := fmt.Sprintf("GET /ws/slow HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n", proxyAddr)
	if _, err := rawConn.Write([]byte(reqStr)); err != nil {
		t.Fatalf("write upgrade req: %v", err)
	}
	br := bufio.NewReader(rawConn)
	statusLine, err := br.ReadString('\n')
	if err != nil || !strings.Contains(statusLine, "101") {
		t.Fatalf("expected 101 Switching Protocols, got %q err=%v", statusLine, err)
	}
	for {
		line, err := br.ReadString('\n')
		if err != nil {
			t.Fatalf("read upgrade headers: %v", err)
		}
		if line == "\r\n" {
			break
		}
	}

	// Do NOT read any WS frames from rawConn; wait for slow-consumer eviction to kick in
	// and verify peer ping stays <100ms throughout!
	evictedAt := time.Now()
	var proxyElapsed time.Duration
	for {
		tPing := time.Now()
		if _, perr := clientSess.MeasurePingRTT(500 * time.Millisecond); perr != nil {
			t.Fatalf("MeasurePingRTT failed during slow WS flood: %v", perr)
		}
		if d := time.Since(tPing); d >= 100*time.Millisecond {
			t.Fatalf("ServeLoop HoL detected during slow WS flood: ping took %v, want <100ms", d)
		}
		select {
		case proxyElapsed = <-proxyDone:
			goto evicted
		default:
		}
		if time.Since(evictedAt) > 5*time.Second {
			t.Fatal("slow WS consumer was not evicted within 5s")
		}
		time.Sleep(10 * time.Millisecond)
	}

evicted:
	// Once evicted, bridgeWebSocketPump must have unblocked quickly (not waiting 15s write deadline!).
	if proxyElapsed >= 5*time.Second {
		t.Fatalf("slow WS bridge took %v to unblock (appears stuck on write deadline)", proxyElapsed)
	}

	// Verify wsConn.Close() propagated FrameWSClose to backend within <500ms.
	select {
	case <-backendDone:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("backend WS did not close promptly (<500ms) after slow consumer eviction")
	}

	// Verify no leaked streams on clientSess.
	clientSess.wsMu.Lock()
	wsRemaining := len(clientSess.wsStreams)
	clientSess.wsMu.Unlock()
	if wsRemaining != 0 {
		t.Fatalf("leaked wsStreams=%d after slow WS eviction", wsRemaining)
	}

	// Also verify ws.closeLocal() directly unblocks a blocked bridgeWebSocketPump in <500ms.
	t.Run("closeLocal unblocks idle bridgeWebSocketPump in <500ms", func(t *testing.T) {
		idleUpgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
		idleBackend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c, err := idleUpgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer c.Close()
			for {
				if _, _, rerr := c.ReadMessage(); rerr != nil {
					return
				}
			}
		}))
		defer idleBackend.Close()

		cs, _, clean := startWaveL6SessionPair(t, func(_, _ string) (string, string, error) {
			return idleBackend.URL, "", nil
		}, nil, nil)
		defer clean()

		pumpDone := make(chan struct{})
		pSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer close(pumpDone)
			cs.ProxyHTTP(w, r, "bridge")
		}))
		defer pSrv.Close()

		wsURL := "ws" + strings.TrimPrefix(pSrv.URL, "http") + "/ws/idle"
		conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
		if err != nil {
			t.Fatalf("dial idle WS: %v", err)
		}
		defer conn.Close()

		// Wait until wsStream is registered, then trigger closeLocal() directly.
		var target *wsTunnelStream
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			cs.wsMu.Lock()
			for _, ws := range cs.wsStreams {
				target = ws
				break
			}
			cs.wsMu.Unlock()
			if target != nil {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
		if target == nil {
			t.Fatal("wsStream not registered")
		}
		tClose := time.Now()
		target.closeLocal()
		select {
		case <-pumpDone:
			if d := time.Since(tClose); d >= 500*time.Millisecond {
				t.Fatalf("bridgeWebSocketPump took %v to unblock after closeLocal, want <500ms", d)
			}
		case <-time.After(1 * time.Second):
			t.Fatal("bridgeWebSocketPump hung after closeLocal")
		}
	})
}

func TestMuxSession_FrameRPCAbort_EndToEnd(t *testing.T) {
	t.Run("abort before-header cancels upstream and emits no spurious frames", func(t *testing.T) {
		enteredCh := make(chan struct{}, 1)
		canceledCh := make(chan struct{}, 1)
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			enteredCh <- struct{}{}
			<-r.Context().Done()
			canceledCh <- struct{}{}
		}))
		defer backend.Close()

		clientTC, serverTC, cleanup := startWaveL6TunnelPair(t)
		defer cleanup()

		serverSess := NewMuxSession(serverTC, true, func(_, _ string) (string, string, error) {
			return backend.URL, "", nil
		}, nil)
		go func() {
			_ = serverSess.ServeLoop()
		}()
		defer serverSess.Close()

		sid := uint32(101)
		reqBytes, _ := json.Marshal(RPCRequestMeta{
			TargetService: "gateway",
			Method:        http.MethodGet,
			PathWithQuery: "/slow-before-hdr",
		})
		if err := clientTC.WriteMuxFrame(FrameRPCReq, sid, FlagFIN, reqBytes); err != nil {
			t.Fatal(err)
		}
		select {
		case <-enteredCh:
		case <-time.After(3 * time.Second):
			t.Fatal("backend handler not entered")
		}

		if err := clientTC.WriteMuxFrame(FrameRPCAbort, sid, FlagFIN, nil); err != nil {
			t.Fatal(err)
		}
		select {
		case <-canceledCh:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("upstream request context was not canceled within 500ms after FrameRPCAbort")
		}

		// Send a Ping barrier and verify NO spurious response header/chunk arrives before Pong.
		pingSID := uint32(103)
		if err := clientTC.WriteMuxFrame(FramePing, pingSID, FlagNone, nil); err != nil {
			t.Fatal(err)
		}
		_ = clientTC.SetDeadline(time.Now().Add(2 * time.Second))
		ft, gotSID, _, _, err := clientTC.ReadMuxFrame()
		if err != nil {
			t.Fatalf("ReadMuxFrame barrier failed: %v", err)
		}
		if ft != FramePong || gotSID != pingSID {
			t.Fatalf("expected clean FramePong(%d), got spurious frame ft=0x%02x sid=%d", pingSID, ft, gotSID)
		}
	})

	t.Run("abort mid-SSE cancels stream without emitting spurious FIN or 502", func(t *testing.T) {
		sseCanceled := make(chan struct{}, 1)
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("data: event-1\n\n"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			<-r.Context().Done()
			sseCanceled <- struct{}{}
		}))
		defer backend.Close()

		clientTC, serverTC, cleanup := startWaveL6TunnelPair(t)
		defer cleanup()

		serverSess := NewMuxSession(serverTC, true, func(_, _ string) (string, string, error) {
			return backend.URL, "", nil
		}, nil)
		go func() {
			_ = serverSess.ServeLoop()
		}()
		defer serverSess.Close()

		sid := uint32(201)
		reqBytes, _ := json.Marshal(RPCRequestMeta{
			TargetService: "gateway",
			Method:        http.MethodGet,
			PathWithQuery: "/sse",
		})
		if err := clientTC.WriteMuxFrame(FrameRPCReq, sid, FlagFIN, reqBytes); err != nil {
			t.Fatal(err)
		}

		// Read header + first SSE chunk.
		_ = clientTC.SetDeadline(time.Now().Add(3 * time.Second))
		ft, gotSID, _, _, err := clientTC.ReadMuxFrame()
		if err != nil || ft != FrameRPCRespHeader || gotSID != sid {
			t.Fatalf("expected FrameRPCRespHeader, got ft=0x%02x sid=%d err=%v", ft, gotSID, err)
		}
		ft, gotSID, flags, chunk, err := clientTC.ReadMuxFrame()
		if err != nil || ft != FrameRPCRespChunk || gotSID != sid || (flags&FlagFIN) != 0 || !strings.Contains(string(chunk), "event-1") {
			t.Fatalf("expected SSE chunk 1, got ft=0x%02x sid=%d flags=%d data=%q err=%v", ft, gotSID, flags, string(chunk), err)
		}

		// Abort mid-SSE!
		if err := clientTC.WriteMuxFrame(FrameRPCAbort, sid, FlagFIN, nil); err != nil {
			t.Fatal(err)
		}
		select {
		case <-sseCanceled:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("SSE backend context not canceled within 500ms after FrameRPCAbort")
		}

		// Wait briefly for handleResolvedRPC defer to complete, then Ping barrier: no spurious FIN/502!
		time.Sleep(20 * time.Millisecond)
		pingSID := uint32(203)
		if err := clientTC.WriteMuxFrame(FramePing, pingSID, FlagNone, nil); err != nil {
			t.Fatal(err)
		}
		ft, gotSID, _, _, err = clientTC.ReadMuxFrame()
		if err != nil || ft != FramePong || gotSID != pingSID {
			t.Fatalf("expected clean FramePong(%d) with zero spurious FIN/502, got ft=0x%02x sid=%d err=%v", pingSID, ft, gotSID, err)
		}
	})

	t.Run("ProxyHTTP client context cancel aborts upstream SSE via FrameRPCAbort", func(t *testing.T) {
		sseCanceled := make(chan struct{}, 1)
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("data: live\n\n"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			<-r.Context().Done()
			sseCanceled <- struct{}{}
		}))
		defer backend.Close()

		clientSess, serverSess, cleanup := startWaveL6SessionPair(t, func(_, _ string) (string, string, error) {
			return backend.URL, "", nil
		}, nil, nil)
		defer cleanup()

		reqCtx, cancel := context.WithCancel(context.Background())
		defer cancel()

		gotChunk := make(chan struct{}, 1)
		proxyDone := make(chan struct{})
		w := &sseNotifyWriter{hdr: make(http.Header), onWrite: func() {
			select {
			case gotChunk <- struct{}{}:
			default:
			}
		}}
		go func() {
			defer close(proxyDone)
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/events", nil).WithContext(reqCtx)
			clientSess.ProxyHTTP(w, req, "gateway")
		}()

		select {
		case <-gotChunk:
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for SSE chunk")
		}
		cancel()

		select {
		case <-proxyDone:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("ProxyHTTP did not return promptly on context cancel")
		}
		select {
		case <-sseCanceled:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("backend SSE handler not canceled via FrameRPCAbort")
		}

		// Verify rpcCancels map drained.
		deadline := time.Now().Add(500 * time.Millisecond)
		for {
			serverSess.rpcCancelMu.Lock()
			n := len(serverSess.rpcCancels)
			serverSess.rpcCancelMu.Unlock()
			if n == 0 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("leaked rpcCancels=%d on serverSess", n)
			}
			time.Sleep(5 * time.Millisecond)
		}
	})

	t.Run("session Close cancels all in-flight inbound RPCs", func(t *testing.T) {
		enteredCh := make(chan struct{}, 1)
		canceledCh := make(chan struct{}, 1)
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			enteredCh <- struct{}{}
			<-r.Context().Done()
			canceledCh <- struct{}{}
		}))
		defer backend.Close()

		clientSess, serverSess, cleanup := startWaveL6SessionPair(t, func(_, _ string) (string, string, error) {
			return backend.URL, "", nil
		}, nil, nil)
		defer cleanup()

		go func() {
			_, _, _, _ = clientSess.RoundTripRPC("gateway", http.MethodGet, "/hang", nil, nil, 10*time.Second)
		}()

		select {
		case <-enteredCh:
		case <-time.After(3 * time.Second):
			t.Fatal("backend handler not entered")
		}

		_ = serverSess.Close()
		select {
		case <-canceledCh:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("serverSess.Close() did not cancel in-flight inbound RPC within 500ms")
		}
	})

	t.Run("rapid FrameRPCReq + FrameRPCAbort race leaves zero leaks", func(t *testing.T) {
		backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
			case <-time.After(2 * time.Second):
				w.WriteHeader(http.StatusOK)
			}
		}))
		defer backend.Close()

		clientTC, serverTC, cleanup := startWaveL6TunnelPair(t)
		defer cleanup()

		serverSess := NewMuxSession(serverTC, true, func(_, _ string) (string, string, error) {
			return backend.URL, "", nil
		}, nil)
		go func() {
			_ = serverSess.ServeLoop()
		}()
		defer serverSess.Close()

		reqBytes, _ := json.Marshal(RPCRequestMeta{
			TargetService: "gateway",
			Method:        http.MethodGet,
			PathWithQuery: "/rapid",
		})
		for i := 0; i < 60; i++ {
			sid := uint32(1000 + i*2 + 1)
			// Coalesce Req + Abort into the exact same TCP packet so ServeLoop sees Abort
			// before handleInboundRPC goroutine is even scheduled!
			if err := clientTC.WriteMuxFramesBatch([]MuxFrameBatchItem{
				{FrameType: FrameRPCReq, StreamID: sid, Flags: FlagFIN, Payload: reqBytes},
				{FrameType: FrameRPCAbort, StreamID: sid, Flags: FlagFIN, Payload: nil},
			}); err != nil {
				t.Fatalf("WriteMuxFramesBatch failed at %d: %v", i, err)
			}
		}

		// Ping barrier to guarantee ServeLoop processed all 60 pairs.
		if err := clientTC.WriteMuxFrame(FramePing, 9999, FlagNone, nil); err != nil {
			t.Fatal(err)
		}
		_ = clientTC.SetDeadline(time.Now().Add(3 * time.Second))
		for {
			ft, sid, _, _, err := clientTC.ReadMuxFrame()
			if err != nil {
				t.Fatalf("barrier read failed: %v", err)
			}
			if ft == FramePong && sid == 9999 {
				break
			}
		}

		deadline := time.Now().Add(1 * time.Second)
		for {
			serverSess.rpcCancelMu.Lock()
			n := len(serverSess.rpcCancels)
			serverSess.rpcCancelMu.Unlock()
			if n == 0 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("leaked rpcCancels=%d after rapid req+abort storm", n)
			}
			time.Sleep(5 * time.Millisecond)
		}
	})

	t.Run("FrameRPCAbort is never forwarded to onControl", func(t *testing.T) {
		var abortSeenInControl atomic.Bool
		clientSess, _, cleanup := startWaveL6SessionPair(t, nil, nil, func(_ *MuxSession, ft uint8, _ uint32, _ uint8, _ []byte) {
			if ft == FrameRPCAbort {
				abortSeenInControl.Store(true)
			}
		})
		defer cleanup()

		if err := clientSess.Tunnel().WriteMuxFrame(FrameRPCAbort, 7777, FlagFIN, nil); err != nil {
			t.Fatal(err)
		}
		if err := clientSess.Tunnel().WriteMuxFrame(FrameRPCAbort, 0, FlagFIN, nil); err != nil {
			t.Fatal(err)
		}
		if _, err := clientSess.MeasurePingRTT(2 * time.Second); err != nil {
			t.Fatalf("ping barrier failed: %v", err)
		}
		if abortSeenInControl.Load() {
			t.Fatal("FrameRPCAbort fell through to onControl handler!")
		}
	})
}

type sseNotifyWriter struct {
	hdr     http.Header
	status  int
	onWrite func()
}

func (s *sseNotifyWriter) Header() http.Header  { return s.hdr }
func (s *sseNotifyWriter) WriteHeader(code int) { s.status = code }
func (s *sseNotifyWriter) Flush()               {}
func (s *sseNotifyWriter) Write(p []byte) (int, error) {
	if s.onWrite != nil {
		s.onWrite()
	}
	return len(p), nil
}

func TestMuxSession_MalformedHeaderAndAckFailFast(t *testing.T) {
	t.Run("ProxyHTTP fails fast with 502 and sends FrameRPCAbort on malformed header", func(t *testing.T) {
		clientTC, serverTC, cleanup := startWaveL6TunnelPair(t)
		defer cleanup()

		clientSess := NewMuxSession(clientTC, false, nil, nil)
		go func() {
			_ = clientSess.ServeLoop()
		}()
		defer clientSess.Close()

		abortCh := make(chan uint32, 1)
		go func() {
			for {
				ft, sid, _, _, err := serverTC.ReadMuxFrame()
				if err != nil {
					return
				}
				switch ft {
				case FrameRPCReq:
					_ = serverTC.WriteMuxFrame(FrameRPCRespHeader, sid, FlagNone, []byte("{malformed-json"))
				case FrameRPCAbort:
					select {
					case abortCh <- sid:
					default:
					}
				}
			}
		}()

		t0 := time.Now()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/bad-hdr", nil)
		clientSess.ProxyHTTP(rec, req, "gateway")
		elapsed := time.Since(t0)

		if rec.Code != http.StatusBadGateway {
			t.Fatalf("status=%d, want 502", rec.Code)
		}
		if elapsed >= 500*time.Millisecond {
			t.Fatalf("ProxyHTTP took %v on malformed header, want fail-fast <500ms", elapsed)
		}
		select {
		case <-abortCh:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("expected FrameRPCAbort after malformed RPC header")
		}
	})

	t.Run("RoundTripRPC fails fast with error and sends FrameRPCAbort on malformed header", func(t *testing.T) {
		clientTC, serverTC, cleanup := startWaveL6TunnelPair(t)
		defer cleanup()

		clientSess := NewMuxSession(clientTC, false, nil, nil)
		go func() {
			_ = clientSess.ServeLoop()
		}()
		defer clientSess.Close()

		abortCh := make(chan uint32, 1)
		go func() {
			for {
				ft, sid, _, _, err := serverTC.ReadMuxFrame()
				if err != nil {
					return
				}
				switch ft {
				case FrameRPCReq:
					_ = serverTC.WriteMuxFrame(FrameRPCRespHeader, sid, FlagNone, []byte("not-json"))
				case FrameRPCAbort:
					select {
					case abortCh <- sid:
					default:
					}
				}
			}
		}()

		t0 := time.Now()
		_, _, _, err := clientSess.RoundTripRPC("gateway", http.MethodGet, "/bad-hdr", nil, nil, 10*time.Second)
		elapsed := time.Since(t0)
		if err == nil {
			t.Fatal("expected error on malformed RPC header")
		}
		if elapsed >= 500*time.Millisecond {
			t.Fatalf("RoundTripRPC took %v on malformed header, want fail-fast <500ms", elapsed)
		}
		select {
		case <-abortCh:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("expected FrameRPCAbort after malformed RPC header in RoundTripRPC")
		}
	})

	t.Run("proxyWebSocketClient fails fast with 502 and sends FrameWSClose on malformed ack", func(t *testing.T) {
		clientTC, serverTC, cleanup := startWaveL6TunnelPair(t)
		defer cleanup()

		clientSess := NewMuxSession(clientTC, false, nil, nil)
		go func() {
			_ = clientSess.ServeLoop()
		}()
		defer clientSess.Close()

		wsCloseCh := make(chan uint32, 1)
		go func() {
			for {
				ft, sid, _, _, err := serverTC.ReadMuxFrame()
				if err != nil {
					return
				}
				switch ft {
				case FrameWSOpen:
					_ = serverTC.WriteMuxFrame(FrameWSOpenAck, sid, FlagNone, []byte("{bad-ws-ack"))
				case FrameWSClose:
					select {
					case wsCloseCh <- sid:
					default:
					}
				}
			}
		}()

		t0 := time.Now()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/ws/bad-ack", nil)
		req.Header.Set("Connection", "Upgrade")
		req.Header.Set("Upgrade", "websocket")
		req.Header.Set("Sec-WebSocket-Version", "13")
		req.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
		clientSess.ProxyHTTP(rec, req, "bridge")
		elapsed := time.Since(t0)

		if rec.Code != http.StatusBadGateway {
			t.Fatalf("status=%d, want 502", rec.Code)
		}
		if elapsed >= 500*time.Millisecond {
			t.Fatalf("WS open took %v on malformed ack, want fail-fast <500ms", elapsed)
		}
		select {
		case <-wsCloseCh:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("expected FrameWSClose after malformed WSOpenAck")
		}
	})
}

func TestMuxSession_TransportSharingAndNilResolver(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer backend.Close()

	resolver := func(_, _ string) (string, string, error) {
		return backend.URL, "", nil
	}

	c1, s1, cleanup1 := startWaveL6SessionPair(t, resolver, nil, nil)
	defer cleanup1()
	c2, s2, cleanup2 := startWaveL6SessionPair(t, resolver, nil, nil)
	defer cleanup2()

	if c1.httpClient != nil || c2.httpClient != nil {
		t.Fatal("expected httpClient == nil when resolver == nil")
	}
	if s1.httpClient != sharedLoopbackHTTPClient || s2.httpClient != sharedLoopbackHTTPClient {
		t.Fatal("expected resolver-backed sessions to share package-level sharedLoopbackHTTPClient")
	}
	if sharedLoopbackHTTPTransport.IdleConnTimeout != 90*time.Second ||
		!sharedLoopbackHTTPTransport.DisableCompression ||
		sharedLoopbackHTTPTransport.ReadBufferSize != 64*1024 ||
		sharedLoopbackHTTPTransport.WriteBufferSize != 64*1024 {
		t.Fatalf("unexpected sharedLoopbackHTTPTransport config: %+v", sharedLoopbackHTTPTransport)
	}
	if wsWriteBufferPool.New != nil {
		t.Fatal("wsWriteBufferPool.New MUST be nil for gorilla/websocket.BufferPool compatibility")
	}

	// Closing session 1 must NOT impair session 2's shared transport.
	if status, _, _, err := c1.RoundTripRPC("svc", http.MethodGet, "/1", nil, nil, 3*time.Second); err != nil || status != http.StatusOK {
		t.Fatalf("session 1 RPC failed: status=%d err=%v", status, err)
	}
	_ = s1.Close()
	_ = c1.Close()

	if status, _, _, err := c2.RoundTripRPC("svc", http.MethodGet, "/2", nil, nil, 3*time.Second); err != nil || status != http.StatusOK {
		t.Fatalf("session 2 RPC failed after closing session 1: status=%d err=%v", status, err)
	}

	// Verify ServeRestrictedRPC shares transport without mutating sharedLoopbackHTTPClient.Timeout.
	rClientTC, rServerTC, rClean := startWaveL6TunnelPair(t)
	defer rClean()
	go func() {
		_ = ServeRestrictedRPC(rServerTC, resolver, 64*1024, time.Now().Add(3*time.Second), func(_ *RPCRequestMeta) bool {
			return true
		})
	}()
	rClient := NewMuxSession(rClientTC, false, nil, nil)
	go func() {
		_ = rClient.ServeLoop()
	}()
	defer rClient.Close()

	if status, _, _, err := rClient.RoundTripRPC("svc", http.MethodGet, "/restricted", nil, nil, 2*time.Second); err != nil || status != http.StatusOK {
		t.Fatalf("ServeRestrictedRPC roundtrip failed: status=%d err=%v", status, err)
	}
	if sharedLoopbackHTTPClient.Timeout != 0 {
		t.Fatalf("ServeRestrictedRPC mutated sharedLoopbackHTTPClient.Timeout to %v, want 0", sharedLoopbackHTTPClient.Timeout)
	}
}

type countingFlushRecorder struct {
	*httptest.ResponseRecorder
	flushes atomic.Int32
}

func (r *countingFlushRecorder) Flush() {
	r.flushes.Add(1)
	r.ResponseRecorder.Flush()
}

func TestMuxSession_ProxyHTTP_ContentLengthAndZeroDoubleFlush(t *testing.T) {
	largeBody := bytes.Repeat([]byte("L"), 160*1024) // 2.5 x 64 KiB -> multi-chunk
	jsonBody := `{"ok":true,"wave":"L6"}`

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/json":
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Length", strconv.Itoa(len(jsonBody)))
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, jsonBody)
		case "/204":
			w.WriteHeader(http.StatusNoContent)
		case "/large":
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Length", strconv.Itoa(len(largeBody)))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(largeBody)
		case "/sse":
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			f, _ := w.(http.Flusher)
			_, _ = io.WriteString(w, "data: 1\n\n")
			if f != nil {
				f.Flush()
			}
			time.Sleep(15 * time.Millisecond)
			_, _ = io.WriteString(w, "data: 2\n\n")
			if f != nil {
				f.Flush()
			}
		}
	}))
	defer backend.Close()

	clientSess, _, cleanup := startWaveL6SessionPair(t, func(_, _ string) (string, string, error) {
		return backend.URL, "", nil
	}, nil, nil)
	defer cleanup()

	t.Run("single-chunk JSON preserves Content-Length with zero explicit Flush calls", func(t *testing.T) {
		rec := &countingFlushRecorder{ResponseRecorder: httptest.NewRecorder()}
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/json", nil)
		clientSess.ProxyHTTP(rec, req, "gateway")

		if rec.Code != http.StatusOK {
			t.Fatalf("status=%d, want 200", rec.Code)
		}
		if gotCL := rec.Header().Get("Content-Length"); gotCL != strconv.Itoa(len(jsonBody)) {
			t.Fatalf("Content-Length=%q, want %q", gotCL, strconv.Itoa(len(jsonBody)))
		}
		if rec.Body.String() != jsonBody {
			t.Fatalf("body=%q, want %q", rec.Body.String(), jsonBody)
		}
		if flushes := rec.flushes.Load(); flushes != 0 {
			t.Fatalf("explicit Flush() count=%d on single-chunk JSON, want 0", flushes)
		}
	})

	t.Run("204 No Content strips Content-Length and skips chunk loop with zero flushes", func(t *testing.T) {
		rec := &countingFlushRecorder{ResponseRecorder: httptest.NewRecorder()}
		req := httptest.NewRequest(http.MethodDelete, "http://127.0.0.1/204", nil)
		clientSess.ProxyHTTP(rec, req, "gateway")

		if rec.Code != http.StatusNoContent {
			t.Fatalf("status=%d, want 204", rec.Code)
		}
		if gotCL := rec.Header().Get("Content-Length"); gotCL != "" {
			t.Fatalf("expected empty Content-Length on 204, got %q", gotCL)
		}
		if rec.flushes.Load() != 0 {
			t.Fatalf("expected 0 flushes on 204, got %d", rec.flushes.Load())
		}
	})

	t.Run("multi-chunk response preserves Content-Length and full payload", func(t *testing.T) {
		rec := &countingFlushRecorder{ResponseRecorder: httptest.NewRecorder()}
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/large", nil)
		clientSess.ProxyHTTP(rec, req, "gateway")

		if rec.Code != http.StatusOK {
			t.Fatalf("status=%d, want 200", rec.Code)
		}
		if gotCL := rec.Header().Get("Content-Length"); gotCL != strconv.Itoa(len(largeBody)) {
			t.Fatalf("Content-Length=%q, want %q", gotCL, strconv.Itoa(len(largeBody)))
		}
		if !bytes.Equal(rec.Body.Bytes(), largeBody) {
			t.Fatalf("body len=%d, want %d", rec.Body.Len(), len(largeBody))
		}
	})

	t.Run("SSE response omits Content-Length and flushes incrementally", func(t *testing.T) {
		rec := &countingFlushRecorder{ResponseRecorder: httptest.NewRecorder()}
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/sse", nil)
		clientSess.ProxyHTTP(rec, req, "gateway")

		if rec.Code != http.StatusOK {
			t.Fatalf("status=%d, want 200", rec.Code)
		}
		if gotCL := rec.Header().Get("Content-Length"); gotCL != "" {
			t.Fatalf("expected empty Content-Length on SSE, got %q", gotCL)
		}
		if !strings.Contains(rec.Body.String(), "data: 1") || !strings.Contains(rec.Body.String(), "data: 2") {
			t.Fatalf("SSE body missing events: %q", rec.Body.String())
		}
		if rec.flushes.Load() < 2 {
			t.Fatalf("expected incremental flushes on SSE, got %d", rec.flushes.Load())
		}
	})

	t.Run("invalid or duplicate Content-Length is stripped", func(t *testing.T) {
		clientTC, serverTC, closeT := startWaveL6TunnelPair(t)
		defer closeT()

		cs := NewMuxSession(clientTC, false, nil, nil)
		go func() {
			_ = cs.ServeLoop()
		}()
		defer cs.Close()

		go func() {
			for {
				ft, sid, _, _, err := serverTC.ReadMuxFrame()
				if err != nil {
					return
				}
				if ft == FrameRPCReq {
					hdrBytes, _ := json.Marshal(RPCResponseMeta{
						StatusCode: http.StatusOK,
						Headers: map[string][]string{
							"Content-Type":   {"text/plain"},
							"Content-Length": {"10", "20"},
						},
					})
					_ = serverTC.WriteMuxFramesBatch([]MuxFrameBatchItem{
						{FrameType: FrameRPCRespHeader, StreamID: sid, Flags: FlagNone, Payload: hdrBytes},
						{FrameType: FrameRPCRespChunk, StreamID: sid, Flags: FlagFIN, Payload: []byte("hello")},
					})
				}
			}
		}()

		rec := &countingFlushRecorder{ResponseRecorder: httptest.NewRecorder()}
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/dup-cl", nil)
		cs.ProxyHTTP(rec, req, "gateway")
		if rec.Header().Get("Content-Length") != "" {
			t.Fatalf("duplicate Content-Length was not stripped: %q", rec.Header().Get("Content-Length"))
		}
		if rec.Body.String() != "hello" {
			t.Fatalf("body=%q, want hello", rec.Body.String())
		}
		if rec.flushes.Load() != 0 {
			t.Fatalf("flushes=%d, want 0", rec.flushes.Load())
		}
	})
}

func TestHeaderHelpers_ZeroAllocParity(t *testing.T) {
	refHopByHop := func(k string) bool {
		switch strings.ToLower(k) {
		case "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
			"te", "trailers", "transfer-encoding", "upgrade",
			"sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-accept":
			return true
		}
		return false
	}

	hopCases := []string{
		"", "TE", "te", "Te", "Upgrade", "UPGRADE", "upgrade",
		"Trailers", "TRAILERS", "Connection", "CONNECTION", "Keep-Alive", "keep-alive",
		"Transfer-Encoding", "transfer-encoding", "Sec-WebSocket-Key", "sec-websocket-key",
		"Proxy-Authenticate", "proxy-authenticate", "Proxy-Authorization", "proxy-authorization",
		"Sec-WebSocket-Accept", "sec-websocket-accept",
		"Sec-WebSocket-Version", "sec-websocket-version",
		"Sec-WebSocket-Extensions", "sec-websocket-extensions",
		// Non-hop-by-hop including same-length near misses
		"OK", "Referer", "Location", "Content-Ty", "Set-Cookie",
		"X-Custom-Header-1", "Sec-WebSocket-Foo", "Content-Length",
		"Authorization", "Content-Type", "X-Broker-ID", "Accept-Encoding",
	}
	for _, h := range hopCases {
		if got, want := isHopByHopHeader(h), refHopByHop(h); got != want {
			t.Fatalf("isHopByHopHeader(%q)=%v, want %v", h, got, want)
		}
	}

	sseCases := []string{
		"",
		"application/json",
		"text/plain",
		"text/event-stream",
		"TEXT/EVENT-STREAM",
		"Text/Event-Stream; charset=utf-8",
		"  text/event-stream ; charset=UTF-8",
		"application/octet-stream",
		"text/event-strea",
	}
	for _, ct := range sseCases {
		want := strings.Contains(strings.ToLower(ct), "text/event-stream")
		if got := isEventStreamContentType(ct); got != want {
			t.Fatalf("isEventStreamContentType(%q)=%v, want %v", ct, got, want)
		}
	}

	clCases := map[string]bool{
		"":                    false,
		"0":                   true,
		"42":                  true,
		"9223372036854775807": true,
		"9223372036854775808": false,
		"-1":                  false,
		"+1":                  false,
		"12abc":               false,
		"abc":                 false,
	}
	for raw, want := range clCases {
		if got := isValidContentLength(raw); got != want {
			t.Fatalf("isValidContentLength(%q)=%v, want %v", raw, got, want)
		}
	}

	if allocs := testing.AllocsPerRun(500, func() {
		for _, h := range hopCases {
			_ = isHopByHopHeader(h)
		}
	}); allocs != 0 {
		t.Fatalf("isHopByHopHeader allocated %.1f allocs/run, want 0", allocs)
	}

	if allocs := testing.AllocsPerRun(500, func() {
		for _, ct := range sseCases {
			_ = isEventStreamContentType(ct)
		}
	}); allocs != 0 {
		t.Fatalf("isEventStreamContentType allocated %.1f allocs/run, want 0", allocs)
	}

	if allocs := testing.AllocsPerRun(500, func() {
		_ = isValidContentLength("123456")
		_ = isValidContentLength("-5")
		_ = isValidContentLength("abc")
	}); allocs != 0 {
		t.Fatalf("isValidContentLength allocated %.1f allocs/run, want 0", allocs)
	}
}

// ============================================================================
// Wave L6 Benchmarks
// ============================================================================

func startWaveL6BenchPair(b *testing.B, resolver TargetResolver, onControl ControlFrameHandler) (clientSess *MuxSession, serverSess *MuxSession, cleanup func()) {
	b.Helper()
	return startWaveL6SessionPair(b, resolver, onControl, nil)
}

func BenchmarkIsHopByHopHeader(b *testing.B) {
	headers := []string{
		"Connection",
		"Keep-Alive",
		"Proxy-Authenticate",
		"Proxy-Authorization",
		"TE",
		"Trailers",
		"Transfer-Encoding",
		"Upgrade",
		"Sec-WebSocket-Key",
		"Sec-WebSocket-Version",
		"Sec-WebSocket-Extensions",
		"Sec-WebSocket-Accept",
		"Content-Type",
		"Authorization",
		"X-Broker-ID",
		"Cache-Control",
		"Accept-Encoding",
		"User-Agent",
	}
	b.ReportAllocs()
	b.ResetTimer()
	var sink bool
	for i := 0; i < b.N; i++ {
		sink = isHopByHopHeader(headers[i%len(headers)])
	}
	if sink && b.N == 0 {
		b.Fatal("unreachable")
	}
}

func BenchmarkMuxSessionProxyHTTPRoundTrip(b *testing.B) {
	payload := []byte(`{"ok":true,"symbol":"EURUSD","bid":1.08542,"ask":1.08546,"seq":1234567}`)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Length", "71")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload)
	}))
	defer backend.Close()

	clientSess, _, cleanup := startWaveL6BenchPair(b, func(_, _ string) (string, string, error) {
		return backend.URL, "http://127.0.0.1:5173", nil
	}, nil)
	defer cleanup()

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1/api/v2/quote?s=EURUSD", nil)
		req.Header.Set("Authorization", "Bearer bench-token")
		req.Header.Set("X-Broker-ID", "bench-broker")
		rec := httptest.NewRecorder()
		clientSess.ProxyHTTP(rec, req, "gateway")
		if rec.Code != http.StatusOK {
			b.Fatalf("unexpected status %d", rec.Code)
		}
	}
}

func BenchmarkMuxSessionWSBridgeThroughput(b *testing.B) {
	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		for {
			mt, msg, rerr := c.ReadMessage()
			if rerr != nil {
				return
			}
			if werr := c.WriteMessage(mt, msg); werr != nil {
				return
			}
		}
	}))
	defer backend.Close()

	clientSess, _, cleanup := startWaveL6BenchPair(b, func(_, _ string) (string, string, error) {
		return backend.URL, "http://127.0.0.1:5173", nil
	}, nil)
	defer cleanup()

	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clientSess.ProxyHTTP(w, r, "bridge")
	}))
	defer proxySrv.Close()

	wsURL := "ws" + strings.TrimPrefix(proxySrv.URL, "http") + "/ws/bench"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		b.Fatalf("WS dial failed: %v", err)
	}
	defer conn.Close()

	msg := bytes.Repeat([]byte("A"), 256)
	b.SetBytes(int64(len(msg)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if err := conn.WriteMessage(websocket.BinaryMessage, msg); err != nil {
			b.Fatalf("WS write failed: %v", err)
		}
		if _, _, err := conn.ReadMessage(); err != nil {
			b.Fatalf("WS read failed: %v", err)
		}
	}
}

func BenchmarkServeLoopControlZeroCopy(b *testing.B) {
	var recvCount atomic.Int64
	var target atomic.Int64
	var doneOnce sync.Mutex
	var doneCh chan struct{}

	onControl := func(_ *MuxSession, _ uint8, _ uint32, _ uint8, payload []byte) {
		_ = len(payload)
		n := recvCount.Add(1)
		if t := target.Load(); t > 0 && n >= t {
			doneOnce.Lock()
			if doneCh != nil {
				close(doneCh)
				doneCh = nil
			}
			doneOnce.Unlock()
		}
	}

	_, serverSess, cleanup := startWaveL6BenchPair(b, nil, onControl)
	defer cleanup()

	framePayload := bytes.Repeat([]byte("T"), 4096)
	b.SetBytes(int64(len(framePayload)))
	b.ReportAllocs()

	doneOnce.Lock()
	doneCh = make(chan struct{})
	waitCh := doneCh
	doneOnce.Unlock()
	recvCount.Store(0)
	target.Store(int64(b.N))

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if err := serverSess.SendControl(FrameBinaryTickBatch, FlagNone, framePayload); err != nil {
			b.Fatalf("SendControl failed: %v", err)
		}
	}
	<-waitCh
	b.StopTimer()
}
