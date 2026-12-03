package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	rtx5tcp "rtx5-tcp-protocol"
)

func startCapturingRTOGateway(tb testing.TB) (addr string, lastPayload func() []byte, lastDecoded func() rtx5tcp.BinaryOrderFastReq, cleanup func()) {
	tb.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		tb.Fatal(err)
	}
	var (
		mu      sync.Mutex
		rawLast []byte
		decLast rtx5tcp.BinaryOrderFastReq
	)
	go func() {
		for {
			conn, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				br := bufio.NewReaderSize(c, 64*1024)
				var hdr [rtx5tcp.RTOFrameHeaderSize]byte
				for {
					if _, rerr := io.ReadFull(br, hdr[:]); rerr != nil {
						return
					}
					if hdr[0] != 'R' || hdr[1] != 'T' || hdr[2] != 'O' {
						return
					}
					op := hdr[3]
					reqID := binary.LittleEndian.Uint32(hdr[4:8])
					pLen := binary.LittleEndian.Uint32(hdr[8:12])
					payload := make([]byte, pLen)
					if pLen > 0 {
						if _, rerr := io.ReadFull(br, payload); rerr != nil {
							return
						}
					}
					if op == rtx5tcp.RTOOpVerifyAccountSub {
						var ack [rtx5tcp.RTOFrameHeaderSize + 2]byte
						ack[0], ack[1], ack[2], ack[3] = 'R', 'T', 'O', rtx5tcp.RTOOpVerifyAccountSub
						binary.LittleEndian.PutUint32(ack[4:8], reqID)
						binary.LittleEndian.PutUint32(ack[8:12], 2)
						binary.LittleEndian.PutUint16(ack[12:14], 200)
						_, _ = c.Write(ack[:])
						continue
					}
					if op != rtx5tcp.RTOOpBinaryOrder {
						return
					}
					var req rtx5tcp.BinaryOrderFastReq
					var resp rtx5tcp.BinaryOrderFastResp
					if derr := rtx5tcp.DecodeBinaryOrderFastReqInto(payload, &req); derr != nil {
						resp = rtx5tcp.BinaryOrderFastResp{
							Status:    rtx5tcp.BinaryOrderStatusBadRequest,
							ErrorCode: "GATEWAY_DECODE_ERR",
							Message:   derr.Error(),
						}
					} else {
						mu.Lock()
						rawLast = append(rawLast[:0], payload...)
						decLast = req
						mu.Unlock()
						resp = rtx5tcp.BinaryOrderFastResp{
							Action:         req.Action,
							Status:         rtx5tcp.BinaryOrderStatusOK,
							ExecMicros:     21,
							OrderTicket:    700001,
							PositionTicket: 700001,
							DealTicket:     800001,
							FillPrice:      1.08500,
							Volume:         req.Volume,
							Symbol:         req.Symbol,
							ClientOrderID:  req.ClientOrderID,
						}
					}
					out := make([]byte, rtx5tcp.RTOFrameHeaderSize, 256)
					out[0], out[1], out[2], out[3] = 'R', 'T', 'O', rtx5tcp.RTOOpBinaryOrder
					binary.LittleEndian.PutUint32(out[4:8], reqID)
					out = rtx5tcp.AppendBinaryOrderFastResp(out, resp)
					binary.LittleEndian.PutUint32(out[8:12], uint32(len(out)-rtx5tcp.RTOFrameHeaderSize))
					if _, werr := c.Write(out); werr != nil {
						return
					}
				}
			}(conn)
		}
	}()
	return ln.Addr().String(),
		func() []byte {
			mu.Lock()
			defer mu.Unlock()
			return append([]byte(nil), rawLast...)
		},
		func() rtx5tcp.BinaryOrderFastReq {
			mu.Lock()
			defer mu.Unlock()
			return decLast
		},
		func() { _ = ln.Close() }
}

func TestBinaryOrderBridgeForwardsExtras_ModeA_ModeB_HTTP(t *testing.T) {
	prevGW := rtx5tcp.GetDefaultBinaryOrderGatewayAddr()
	t.Cleanup(func() {
		rtx5tcp.SetDefaultBinaryOrderGatewayAddr(prevGW)
	})

	gwAddr, lastPayload, lastDecoded, closeGW := startCapturingRTOGateway(t)
	defer closeGW()
	rtx5tcp.SetDefaultBinaryOrderGatewayAddr(gwAddr)
	rtx5tcp.PrewarmBinaryOrderGatewayPool()

	srv := &WebTerminalServer{
		sessionTokens: make(map[string]string),
	}
	srv.setDefaultBroker("", "", "127.0.0.1:4443")

	mux := http.NewServeMux()
	mux.HandleFunc("/__rtx5_binary_order", srv.serveBinaryOrderHTTP)
	mux.HandleFunc("/__rtx5_binary_order_ws", srv.serveBinaryOrderWS)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	// 1. HTTP binary path (/ __rtx5_binary_order) with extras
	httpReqStruct := rtx5tcp.BinaryOrderFastReq{
		Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
		Side:          rtx5tcp.BinaryOrderSideBuy,
		AccountLogin:  200074,
		Volume:        0.25,
		Symbol:        rtx5tcp.PackBinarySymbol("EURUSD"),
		ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-http-extras-1"),
		AuthToken:     "jwt-http-token-001",
		Comment:       "http-fast-comment",
		Magic:         999003,
	}
	httpWire := rtx5tcp.EncodeBinaryOrderFastReq(httpReqStruct)
	httpResp, err := http.Post(ts.URL+"/__rtx5_binary_order", "application/octet-stream", bytes.NewReader(httpWire))
	if err != nil {
		t.Fatalf("HTTP POST failed: %v", err)
	}
	respBytes, _ := io.ReadAll(httpResp.Body)
	httpResp.Body.Close()
	decResp, err := rtx5tcp.DecodeBinaryOrderFastResp(respBytes)
	if err != nil || !decResp.IsOK() {
		t.Fatalf("HTTP binary order failed: resp=%+v err=%v", decResp, err)
	}
	gotHTTP := lastDecoded()
	if gotHTTP.Comment != "http-fast-comment" || gotHTTP.Magic != 999003 || gotHTTP.AuthToken != "jwt-http-token-001" {
		t.Fatalf("gateway decoded HTTP req = %+v, want comment=%q magic=%d", gotHTTP, "http-fast-comment", 999003)
	}
	if !bytes.Equal(lastPayload(), httpWire) {
		t.Fatalf("HTTP canonical payload mismatch:\ngot:  %x\nwant: %x", lastPayload(), httpWire)
	}

	// HTTP invalid extras rejected with 400 INVALID_BINARY_ORDER
	badHTTP := append([]byte(nil), httpWire[:rtx5tcp.BinaryOrderFastReqHeaderSize+2+len(httpReqStruct.AuthToken)]...)
	badHTTP = append(badHTTP, 0x05, 0x00, 0x01) // truncated extras block
	badResp, err := http.Post(ts.URL+"/__rtx5_binary_order", "application/octet-stream", bytes.NewReader(badHTTP))
	if err != nil {
		t.Fatalf("HTTP bad POST failed: %v", err)
	}
	badRespBytes, _ := io.ReadAll(badResp.Body)
	badResp.Body.Close()
	decBadHTTP, err := rtx5tcp.DecodeBinaryOrderFastResp(badRespBytes)
	if err != nil || decBadHTTP.Status != rtx5tcp.BinaryOrderStatusBadRequest || decBadHTTP.ErrorCode != "INVALID_BINARY_ORDER" {
		t.Fatalf("expected 400 INVALID_BINARY_ORDER on bad HTTP extras, got %+v (err=%v)", decBadHTTP, err)
	}

	// Open WebSocket connection for Mode A and Mode B tests
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/__rtx5_binary_order_ws"
	wsHeader := http.Header{"Origin": []string{ts.URL}}
	wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, wsHeader)
	if err != nil {
		t.Fatalf("WS dial failed: %v", err)
	}
	defer wsConn.Close()

	// Pre-bind auth token via reqID = 0
	boundTok := "jwt-ws-prebound-token"
	prebind := make([]byte, 6+len(boundTok))
	binary.LittleEndian.PutUint32(prebind[0:4], 0)
	binary.LittleEndian.PutUint16(prebind[4:6], uint16(len(boundTok)))
	copy(prebind[6:], boundTok)
	if err := wsConn.WriteMessage(websocket.BinaryMessage, prebind); err != nil {
		t.Fatalf("WS prebind write failed: %v", err)
	}

	// 2. WS Mode A (token pre-bound, extras start at byte 132: [u32 reqId][128B header][u16 extrasLen][TLV])
	modeAReq := rtx5tcp.BinaryOrderFastReq{
		Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
		Side:          rtx5tcp.BinaryOrderSideSell,
		AccountLogin:  200074,
		Volume:        0.50,
		Symbol:        rtx5tcp.PackBinarySymbol("XAUUSD"),
		ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-ws-mode-a"),
		AuthToken:     "", // Mode A omits inline token
		Comment:       "ws-mode-a-comment",
		Magic:         777001,
	}
	canonicalNoTok := rtx5tcp.EncodeBinaryOrderFastReq(modeAReq)
	hdr128 := canonicalNoTok[:rtx5tcp.BinaryOrderFastReqHeaderSize]
	extrasBlock := canonicalNoTok[rtx5tcp.BinaryOrderFastReqHeaderSize+2:] // [u16 extrasLen][TLV]

	modeAFrame := make([]byte, 4+rtx5tcp.BinaryOrderFastReqHeaderSize+len(extrasBlock))
	binary.LittleEndian.PutUint32(modeAFrame[0:4], 101)
	copy(modeAFrame[4:132], hdr128)
	copy(modeAFrame[132:], extrasBlock)

	if err := wsConn.WriteMessage(websocket.BinaryMessage, modeAFrame); err != nil {
		t.Fatalf("WS Mode A write failed: %v", err)
	}
	_ = wsConn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, wsRawRespA, err := wsConn.ReadMessage()
	if err != nil {
		t.Fatalf("WS Mode A read failed: %v", err)
	}
	if gotReqID := binary.LittleEndian.Uint32(wsRawRespA[0:4]); gotReqID != 101 {
		t.Fatalf("WS Mode A resp reqID = %d, want 101", gotReqID)
	}
	decRespA, err := rtx5tcp.DecodeBinaryOrderFastResp(wsRawRespA[4:])
	if err != nil || !decRespA.IsOK() {
		t.Fatalf("WS Mode A resp not OK: %+v err=%v", decRespA, err)
	}
	gotModeA := lastDecoded()
	if gotModeA.AuthToken != boundTok || gotModeA.Comment != "ws-mode-a-comment" || gotModeA.Magic != 777001 {
		t.Fatalf("gateway decoded Mode A = %+v, want tok=%q comment=%q magic=%d", gotModeA, boundTok, "ws-mode-a-comment", 777001)
	}

	// 3. WS Mode B (inline token + extras after token: [u32 reqId][128B header][u16 tokenLen][token][u16 extrasLen][TLV])
	modeBReq := rtx5tcp.BinaryOrderFastReq{
		Action:        rtx5tcp.BinaryOrderActionModifyPending,
		Ticket:        555123,
		Flags:         rtx5tcp.BinaryOrderFlagHasPrice,
		Price:         1.09123,
		AccountLogin:  200074,
		Symbol:        rtx5tcp.PackBinarySymbol("GBPUSD"),
		ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-ws-mode-b"),
		AuthToken:     "jwt-ws-inline-mode-b-tok",
		Comment:       "ws-mode-b-comment",
		Magic:         888002,
	}
	canonicalModeB := rtx5tcp.EncodeBinaryOrderFastReq(modeBReq)
	modeBFrame := make([]byte, 4+len(canonicalModeB))
	binary.LittleEndian.PutUint32(modeBFrame[0:4], 202)
	copy(modeBFrame[4:], canonicalModeB)

	if err := wsConn.WriteMessage(websocket.BinaryMessage, modeBFrame); err != nil {
		t.Fatalf("WS Mode B write failed: %v", err)
	}
	_ = wsConn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, wsRawRespB, err := wsConn.ReadMessage()
	if err != nil {
		t.Fatalf("WS Mode B read failed: %v", err)
	}
	if gotReqID := binary.LittleEndian.Uint32(wsRawRespB[0:4]); gotReqID != 202 {
		t.Fatalf("WS Mode B resp reqID = %d, want 202", gotReqID)
	}
	decRespB, err := rtx5tcp.DecodeBinaryOrderFastResp(wsRawRespB[4:])
	if err != nil || !decRespB.IsOK() {
		t.Fatalf("WS Mode B resp not OK: %+v err=%v", decRespB, err)
	}
	gotModeB := lastDecoded()
	if gotModeB.AuthToken != "jwt-ws-inline-mode-b-tok" || gotModeB.Comment != "ws-mode-b-comment" || gotModeB.Magic != 888002 {
		t.Fatalf("gateway decoded Mode B = %+v, want comment=%q magic=%d", gotModeB, "ws-mode-b-comment", 888002)
	}
	if !bytes.Equal(lastPayload(), canonicalModeB) {
		t.Fatalf("Mode B canonical payload mismatch:\ngot:  %x\nwant: %x", lastPayload(), canonicalModeB)
	}

	// 4. WS Mode A with flag set but missing extras (132 bytes) -> rejected with 400 INVALID_BINARY_ORDER
	badModeA := make([]byte, 132)
	binary.LittleEndian.PutUint32(badModeA[0:4], 303)
	copy(badModeA[4:132], hdr128) // hdr128 has BinaryOrderFlagHasExtras set
	if err := wsConn.WriteMessage(websocket.BinaryMessage, badModeA); err != nil {
		t.Fatalf("WS bad Mode A write failed: %v", err)
	}
	_, wsRawBadA, err := wsConn.ReadMessage()
	if err != nil {
		t.Fatalf("WS bad Mode A read failed: %v", err)
	}
	decBadA, err := rtx5tcp.DecodeBinaryOrderFastResp(wsRawBadA[4:])
	if err != nil || decBadA.Status != rtx5tcp.BinaryOrderStatusBadRequest || decBadA.ErrorCode != "INVALID_BINARY_ORDER" {
		t.Fatalf("expected 400 INVALID_BINARY_ORDER on bad WS Mode A extras, got %+v (err=%v)", decBadA, err)
	}
}

func startGatedRTOGateway(tb testing.TB, burstTarget int32) (
	addr string,
	armBurst func(release <-chan struct{}) <-chan struct{},
	cleanup func(),
) {
	tb.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		tb.Fatal(err)
	}
	var (
		mu         sync.Mutex
		gateActive bool
		arrived    int32
		allArrived chan struct{}
		releaseCh  <-chan struct{}
	)
	armBurst = func(release <-chan struct{}) <-chan struct{} {
		mu.Lock()
		gateActive = true
		arrived = 0
		allArrived = make(chan struct{})
		releaseCh = release
		ch := allArrived
		mu.Unlock()
		return ch
	}
	go func() {
		for {
			conn, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				br := bufio.NewReaderSize(c, 64*1024)
				var hdr [rtx5tcp.RTOFrameHeaderSize]byte
				for {
					if _, rerr := io.ReadFull(br, hdr[:]); rerr != nil {
						return
					}
					if hdr[0] != 'R' || hdr[1] != 'T' || hdr[2] != 'O' {
						return
					}
					op := hdr[3]
					reqID := binary.LittleEndian.Uint32(hdr[4:8])
					pLen := binary.LittleEndian.Uint32(hdr[8:12])
					payload := make([]byte, pLen)
					if pLen > 0 {
						if _, rerr := io.ReadFull(br, payload); rerr != nil {
							return
						}
					}
					if op == rtx5tcp.RTOOpVerifyAccountSub {
						var ack [rtx5tcp.RTOFrameHeaderSize + 2]byte
						ack[0], ack[1], ack[2], ack[3] = 'R', 'T', 'O', rtx5tcp.RTOOpVerifyAccountSub
						binary.LittleEndian.PutUint32(ack[4:8], reqID)
						binary.LittleEndian.PutUint32(ack[8:12], 2)
						binary.LittleEndian.PutUint16(ack[12:14], 200)
						_, _ = c.Write(ack[:])
						continue
					}
					if op != rtx5tcp.RTOOpBinaryOrder {
						return
					}
					var waitRelease <-chan struct{}
					mu.Lock()
					if gateActive {
						arrived++
						if arrived == burstTarget {
							close(allArrived)
							gateActive = false
						}
						waitRelease = releaseCh
					}
					mu.Unlock()
					if waitRelease != nil {
						<-waitRelease
					}
					var req rtx5tcp.BinaryOrderFastReq
					_ = rtx5tcp.DecodeBinaryOrderFastReqInto(payload, &req)
					resp := rtx5tcp.BinaryOrderFastResp{
						Action:         req.Action,
						Status:         rtx5tcp.BinaryOrderStatusOK,
						ExecMicros:     15,
						OrderTicket:    720001,
						PositionTicket: 720001,
						DealTicket:     820001,
						FillPrice:      1.08500,
						Volume:         req.Volume,
						Symbol:         req.Symbol,
						ClientOrderID:  req.ClientOrderID,
					}
					out := make([]byte, rtx5tcp.RTOFrameHeaderSize, 256)
					out[0], out[1], out[2], out[3] = 'R', 'T', 'O', rtx5tcp.RTOOpBinaryOrder
					binary.LittleEndian.PutUint32(out[4:8], reqID)
					out = rtx5tcp.AppendBinaryOrderFastResp(out, resp)
					binary.LittleEndian.PutUint32(out[8:12], uint32(len(out)-rtx5tcp.RTOFrameHeaderSize))
					if _, werr := c.Write(out); werr != nil {
						return
					}
				}
			}(conn)
		}
	}()
	return ln.Addr().String(), armBurst, func() { _ = ln.Close() }
}

func TestBinaryOrderWSLazyWorkersAndIdleScaleDown(t *testing.T) {
	prevGW := rtx5tcp.GetDefaultBinaryOrderGatewayAddr()
	prevIdle := wsOrderWorkerIdleTimeoutNs.Swap(int64(80 * time.Millisecond))
	t.Cleanup(func() {
		wsOrderWorkerIdleTimeoutNs.Store(prevIdle)
		rtx5tcp.SetDefaultBinaryOrderGatewayAddr(prevGW)
		localGatewayCooldown.Store(nil)
	})

	const burstSize = 4
	gwAddr, armBurst, closeGW := startGatedRTOGateway(t, burstSize)
	defer closeGW()
	rtx5tcp.SetDefaultBinaryOrderGatewayAddr(gwAddr)
	localGatewayCooldown.Store(nil)

	srv := &WebTerminalServer{
		sessionTokens: make(map[string]string),
	}
	srv.setDefaultBroker("", "", "127.0.0.1:1")

	handlerDone := make(chan struct{})
	mux := http.NewServeMux()
	mux.HandleFunc("/__rtx5_binary_order_ws", func(w http.ResponseWriter, r *http.Request) {
		defer close(handlerDone)
		srv.serveBinaryOrderWS(w, r)
	})
	ts := httptest.NewServer(mux)
	defer ts.Close()

	spawnedBefore := wsOrderWorkersSpawnedTotal.Load()
	activeBefore := wsOrderWorkersActiveTotal.Load()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/__rtx5_binary_order_ws"
	wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{ts.URL}})
	if err != nil {
		t.Fatalf("WS dial failed: %v", err)
	}

	// Pre-bind auth token via reqID = 0; an idle tab must spawn 0 order workers.
	boundTok := "jwt-lazy-worker-token"
	prebind := make([]byte, 6+len(boundTok))
	binary.LittleEndian.PutUint32(prebind[0:4], 0)
	binary.LittleEndian.PutUint16(prebind[4:6], uint16(len(boundTok)))
	copy(prebind[6:], boundTok)
	if err := wsConn.WriteMessage(websocket.BinaryMessage, prebind); err != nil {
		wsConn.Close()
		t.Fatalf("WS prebind write failed: %v", err)
	}
	time.Sleep(30 * time.Millisecond)

	if got := wsOrderWorkersSpawnedTotal.Load(); got != spawnedBefore {
		wsConn.Close()
		t.Fatalf("idle connect + prebind spawned %d workers, want 0", got-spawnedBefore)
	}
	if got := wsOrderWorkersActiveTotal.Load(); got != activeBefore {
		wsConn.Close()
		t.Fatalf("idle connect + prebind active workers = %d, want %d", got, activeBefore)
	}

	buildModeA := func(reqID uint32) []byte {
		req := rtx5tcp.BinaryOrderFastReq{
			Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
			Side:          rtx5tcp.BinaryOrderSideBuy,
			AccountLogin:  200074,
			Volume:        0.10,
			Symbol:        rtx5tcp.PackBinarySymbol("EURUSD"),
			ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-lazy-worker"),
		}
		canon := rtx5tcp.EncodeBinaryOrderFastReq(req)
		frame := make([]byte, wsOrderModeALen)
		binary.LittleEndian.PutUint32(frame[0:4], reqID)
		copy(frame[4:], canon[:rtx5tcp.BinaryOrderFastReqHeaderSize])
		return frame
	}

	// 1. Single order spawns 1 worker on demand and returns OK.
	if err := wsConn.WriteMessage(websocket.BinaryMessage, buildModeA(1001)); err != nil {
		wsConn.Close()
		t.Fatalf("write single order: %v", err)
	}
	_ = wsConn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, rawResp, err := wsConn.ReadMessage()
	if err != nil {
		wsConn.Close()
		t.Fatalf("read single order resp: %v", err)
	}
	dec, derr := rtx5tcp.DecodeBinaryOrderFastResp(rawResp[4:])
	if derr != nil || !dec.IsOK() || binary.LittleEndian.Uint32(rawResp[0:4]) != 1001 {
		wsConn.Close()
		t.Fatalf("single order bad resp: reqID=%d resp=%+v err=%v", binary.LittleEndian.Uint32(rawResp[0:4]), dec, derr)
	}
	if got := wsOrderWorkersSpawnedTotal.Load(); got != spawnedBefore+1 {
		wsConn.Close()
		t.Fatalf("single order spawned %d workers, want 1", got-spawnedBefore)
	}

	// 2. Concurrent burst of 4 orders must scale up on demand so all 4 reach the gateway simultaneously.
	releaseBurst := make(chan struct{})
	allArrived := armBurst(releaseBurst)
	for i := uint32(0); i < burstSize; i++ {
		if err := wsConn.WriteMessage(websocket.BinaryMessage, buildModeA(2001+i)); err != nil {
			close(releaseBurst)
			wsConn.Close()
			t.Fatalf("write burst order %d: %v", i, err)
		}
	}
	select {
	case <-allArrived:
	case <-time.After(5 * time.Second):
		close(releaseBurst)
		wsConn.Close()
		t.Fatal("burst orders did not execute concurrently on demand")
	}
	close(releaseBurst)

	seen := make(map[uint32]bool, burstSize)
	for i := 0; i < burstSize; i++ {
		_ = wsConn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, raw, rerr := wsConn.ReadMessage()
		if rerr != nil {
			wsConn.Close()
			t.Fatalf("read burst resp %d: %v", i, rerr)
		}
		rid := binary.LittleEndian.Uint32(raw[0:4])
		bdec, bderr := rtx5tcp.DecodeBinaryOrderFastResp(raw[4:])
		if bderr != nil || !bdec.IsOK() {
			wsConn.Close()
			t.Fatalf("burst resp reqID=%d not OK: %+v err=%v", rid, bdec, bderr)
		}
		seen[rid] = true
	}
	if len(seen) != burstSize {
		wsConn.Close()
		t.Fatalf("burst unique responses = %d, want %d", len(seen), burstSize)
	}

	// 3. After idle timeout on a quiet open tab, workers must scale all the way back down to 0.
	deadline := time.Now().Add(3 * time.Second)
	for wsOrderWorkersActiveTotal.Load() != activeBefore && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := wsOrderWorkersActiveTotal.Load(); got != activeBefore {
		wsConn.Close()
		t.Fatalf("idle workers did not scale down: active=%d want=%d", got, activeBefore)
	}

	// 4. Connection stays healthy after scaling down to 0: next order spawns a worker and succeeds.
	if err := wsConn.WriteMessage(websocket.BinaryMessage, buildModeA(3001)); err != nil {
		wsConn.Close()
		t.Fatalf("write post-idle order: %v", err)
	}
	_ = wsConn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, rawAfter, err := wsConn.ReadMessage()
	if err != nil {
		wsConn.Close()
		t.Fatalf("read post-idle resp: %v", err)
	}
	if decAfter, derr := rtx5tcp.DecodeBinaryOrderFastResp(rawAfter[4:]); derr != nil || !decAfter.IsOK() || binary.LittleEndian.Uint32(rawAfter[0:4]) != 3001 {
		wsConn.Close()
		t.Fatalf("post-idle order failed: resp=%+v err=%v", decAfter, derr)
	}

	// 5. Closing WS exits all workers cleanly via wg.Wait() without waiting for idle timeout.
	_ = wsConn.Close()
	select {
	case <-handlerDone:
	case <-time.After(5 * time.Second):
		t.Fatal("serveBinaryOrderWS did not exit cleanly after WS close")
	}
	if got := wsOrderWorkersActiveTotal.Load(); got != activeBefore {
		t.Fatalf("active workers leaked after WS close: got=%d want=%d", got, activeBefore)
	}
}

func TestBinaryOrderPrewarmCASThrottle(t *testing.T) {
	prevGW := rtx5tcp.GetDefaultBinaryOrderGatewayAddr()
	prevTS := lastBinaryOrderPrewarmUnixNano.Swap(0)
	t.Cleanup(func() {
		lastBinaryOrderPrewarmUnixNano.Store(prevTS)
		rtx5tcp.SetDefaultBinaryOrderGatewayAddr(prevGW)
	})

	gwAddr, _, _, closeGW := startCapturingRTOGateway(t)
	defer closeGW()
	rtx5tcp.SetDefaultBinaryOrderGatewayAddr(gwAddr)
	lastBinaryOrderPrewarmUnixNano.Store(0)

	const callers = 16
	start := make(chan struct{})
	var triggered atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			if maybePrewarmBinaryOrderGatewayPool() {
				triggered.Add(1)
			}
		}()
	}
	close(start)
	wg.Wait()

	if got := triggered.Load(); got != 1 {
		t.Fatalf("concurrent maybePrewarmBinaryOrderGatewayPool triggered %d times, want 1", got)
	}
	if maybePrewarmBinaryOrderGatewayPool() {
		t.Fatal("expected immediate repeat prewarm call to be throttled within 15s window")
	}
	// Backdate timestamp past 15s interval -> next call triggers again.
	lastBinaryOrderPrewarmUnixNano.Store(time.Now().Add(-binaryOrderGatewayPrewarmInterval - time.Second).UnixNano())
	if !maybePrewarmBinaryOrderGatewayPool() {
		t.Fatal("expected prewarm call after 15s interval to trigger")
	}
}

func TestBinaryOrderHTTPPooledReadCORSAndLocalDialCooldown(t *testing.T) {
	prevGW := rtx5tcp.GetDefaultBinaryOrderGatewayAddr()
	t.Cleanup(func() {
		rtx5tcp.SetDefaultBinaryOrderGatewayAddr(prevGW)
		localGatewayCooldown.Store(nil)
	})

	gwAddr, _, lastDecoded, closeGW := startCapturingRTOGateway(t)
	defer closeGW()
	rtx5tcp.SetDefaultBinaryOrderGatewayAddr(gwAddr)
	localGatewayCooldown.Store(nil)

	srv := &WebTerminalServer{
		sessionTokens: make(map[string]string),
	}
	srv.setDefaultBroker("", "", "127.0.0.1:1")

	mux := http.NewServeMux()
	mux.HandleFunc("/__rtx5_binary_order", srv.serveBinaryOrderHTTP)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	// Test both small pooled body (<1024B) and oversized body (>1024B) plus single CORS header set.
	for _, tc := range []struct {
		name  string
		token string
	}{
		{"pooled_small_body", "jwt-small-pooled"},
		{"overflow_large_body", "jwt-large-" + strings.Repeat("a", 1500)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reqStruct := rtx5tcp.BinaryOrderFastReq{
				Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
				Side:          rtx5tcp.BinaryOrderSideBuy,
				AccountLogin:  200074,
				Volume:        0.10,
				Symbol:        rtx5tcp.PackBinarySymbol("EURUSD"),
				ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-" + tc.name),
				AuthToken:     tc.token,
			}
			wire := rtx5tcp.EncodeBinaryOrderFastReq(reqStruct)
			httpReq, err := http.NewRequest(http.MethodPost, ts.URL+"/__rtx5_binary_order", bytes.NewReader(wire))
			if err != nil {
				t.Fatalf("NewRequest: %v", err)
			}
			httpReq.Header.Set("Origin", "https://trader.example.com")
			httpReq.Header.Set("Content-Type", "application/octet-stream")
			resp, err := http.DefaultClient.Do(httpReq)
			if err != nil {
				t.Fatalf("HTTP POST: %v", err)
			}
			body, _ := io.ReadAll(resp.Body)
			resp.Body.Close()

			acao := resp.Header.Values("Access-Control-Allow-Origin")
			if len(acao) != 1 || acao[0] != "https://trader.example.com" {
				t.Fatalf("Access-Control-Allow-Origin = %v, want single [https://trader.example.com]", acao)
			}
			dec, derr := rtx5tcp.DecodeBinaryOrderFastResp(body)
			if derr != nil || !dec.IsOK() {
				t.Fatalf("response not OK: %+v err=%v", dec, derr)
			}
			if got := lastDecoded().AuthToken; got != tc.token {
				t.Fatalf("decoded token len=%d, want len=%d", len(got), len(tc.token))
			}
		})
	}

	// Verify local dial-failure cooldown trips on closed gateway port and bypasses/clears on healthy addr.
	closedLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen temp port: %v", err)
	}
	closedAddr := closedLn.Addr().String()
	_ = closedLn.Close()

	rtx5tcp.SetDefaultBinaryOrderGatewayAddr(closedAddr)
	localGatewayCooldown.Store(nil)

	link := srv.linkForRequest(httptest.NewRequest(http.MethodPost, "/__rtx5_binary_order", nil))
	wire := rtx5tcp.EncodeBinaryOrderFastReq(rtx5tcp.BinaryOrderFastReq{
		Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
		Side:          rtx5tcp.BinaryOrderSideBuy,
		AccountLogin:  200074,
		Volume:        0.10,
		Symbol:        rtx5tcp.PackBinarySymbol("EURUSD"),
		ClientOrderID: rtx5tcp.PackBinaryClientOrderID("cid-cooldown"),
		AuthToken:     "jwt-cooldown",
	})
	if _, execErr := srv.executeBinaryOrderPayload(link, wire, 250*time.Millisecond); execErr == nil {
		t.Fatal("expected error when both local gateway and fallback target are closed")
	}
	st := localGatewayCooldown.Load()
	if st == nil || st.addr != closedAddr || st.untilNs <= time.Now().UnixNano() {
		t.Fatalf("expected active dial-failure cooldown for %s, got %+v", closedAddr, st)
	}

	// Switching gateway addr to live mock must bypass stale cooldown for closedAddr and clear state.
	rtx5tcp.SetDefaultBinaryOrderGatewayAddr(gwAddr)
	rawResp, execErr := srv.executeBinaryOrderPayload(link, wire, 2*time.Second)
	if execErr != nil {
		t.Fatalf("expected live gateway addr to bypass stale cooldown: %v", execErr)
	}
	if dec, derr := rtx5tcp.DecodeBinaryOrderFastResp(rawResp); derr != nil || !dec.IsOK() {
		t.Fatalf("live gateway response not OK: %+v err=%v", dec, derr)
	}
	if got := localGatewayCooldown.Load(); got != nil {
		t.Fatalf("expected cooldown to clear after healthy local dispatch, got %+v", got)
	}
}

func BenchmarkValidateBinaryOrderHeaderNoExtras(b *testing.B) {
	req := rtx5tcp.BinaryOrderFastReq{
		Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
		Side:          rtx5tcp.BinaryOrderSideBuy,
		Flags:         rtx5tcp.BinaryOrderFlagHasSL | rtx5tcp.BinaryOrderFlagHasTP,
		AccountLogin:  200074,
		Ticket:        999001,
		Volume:        0.10,
		SL:            1.08000,
		TP:            1.09200,
		Symbol:        rtx5tcp.PackBinarySymbol("EURUSD"),
		ClientOrderID: rtx5tcp.PackBinaryClientOrderID("bench-bridge-001"),
	}
	encoded := rtx5tcp.EncodeBinaryOrderFastReq(req)
	hdr128 := encoded[:rtx5tcp.BinaryOrderFastReqHeaderSize]
	var out rtx5tcp.BinaryOrderFastReq
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if errCode, err := validateBinaryOrderHeaderZeroAlloc(hdr128, &out); err != nil || errCode != "" {
			b.Fatalf("validate failed: %s %v", errCode, err)
		}
	}
}

func BenchmarkValidateBinaryOrderHeaderWithExtras(b *testing.B) {
	req := rtx5tcp.BinaryOrderFastReq{
		Action:        rtx5tcp.BinaryOrderActionPlaceMarket,
		Side:          rtx5tcp.BinaryOrderSideBuy,
		Flags:         rtx5tcp.BinaryOrderFlagHasSL | rtx5tcp.BinaryOrderFlagHasTP,
		AccountLogin:  200074,
		Ticket:        999001,
		Volume:        0.10,
		SL:            1.08000,
		TP:            1.09200,
		Symbol:        rtx5tcp.PackBinarySymbol("EURUSD"),
		ClientOrderID: rtx5tcp.PackBinaryClientOrderID("bench-bridge-ext-001"),
		Comment:       "scalp-bot-v2",
		Magic:         20261107,
	}
	encoded := rtx5tcp.EncodeBinaryOrderFastReq(req)
	hdr128 := encoded[:rtx5tcp.BinaryOrderFastReqHeaderSize]
	extrasBlock := encoded[rtx5tcp.BinaryOrderFastReqHeaderSize+2:]
	var out rtx5tcp.BinaryOrderFastReq
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if errCode, _, err := validateBinaryOrderHeaderAndExtras(hdr128, extrasBlock, &out); err != nil || errCode != "" {
			b.Fatalf("validate with extras failed: %s %v", errCode, err)
		}
	}
}
