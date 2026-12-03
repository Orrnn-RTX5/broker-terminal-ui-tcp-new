package main

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

// BenchmarkBroadcastTickFastPath measures the normal case: queue has room, 4 tabs on the hub.
func BenchmarkBroadcastTickFastPath(b *testing.B) {
	hub := newWebBinaryMarketHub()
	subs := make([]*webBinaryStreamSub, 4)
	for i := range subs {
		subs[i] = &webBinaryStreamSub{prioCh: make(chan []byte, 4), ch: make(chan []byte, 64)}
		hub.subs[subs[i]] = struct{}{}
	}
	pkt := wrapWebBinaryFrame(rtx5tcp.FrameBinaryTickBatch, tickPayload("EURUSD", 1))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		hub.broadcastMarketPacket(pkt)
		for _, s := range subs {
			<-s.ch
		}
	}
}

func makeBenchTickBatchPayload(n int) []byte {
	ticks := make([]rtx5tcp.BinaryTick, n)
	nowMs := time.Now().UnixMilli()
	for i := range ticks {
		ticks[i] = rtx5tcp.BinaryTick{
			Symbol:      fmt.Sprintf("SYM%03d", i),
			TimestampMs: nowMs,
			Bid:         1.0850 + float64(i)*0.0001,
			Ask:         1.0852 + float64(i)*0.0001,
			Sequence:    uint64(i + 1),
		}
	}
	return rtx5tcp.EncodeBinaryTickBatch(ticks)
}

func makeBenchDepthBatchPayload(n int) []byte {
	depths := make([]rtx5tcp.BinaryDepth, n)
	nowMs := time.Now().UnixMilli()
	for i := range depths {
		bids := make([]rtx5tcp.BinaryDepthLevel, rtx5tcp.BinaryDepthMaxLevels)
		asks := make([]rtx5tcp.BinaryDepthLevel, rtx5tcp.BinaryDepthMaxLevels)
		for l := 0; l < rtx5tcp.BinaryDepthMaxLevels; l++ {
			bids[l] = rtx5tcp.BinaryDepthLevel{Price: 1.0850 - float64(l)*0.0001, Volume: float64(100000 * (l + 1))}
			asks[l] = rtx5tcp.BinaryDepthLevel{Price: 1.0852 + float64(l)*0.0001, Volume: float64(100000 * (l + 1))}
		}
		depths[i] = rtx5tcp.BinaryDepth{
			Symbol:      fmt.Sprintf("SYM%03d", i),
			TimestampMs: nowMs,
			Sequence:    uint64(i + 1),
			Bids:        bids,
			Asks:        asks,
		}
	}
	return rtx5tcp.EncodeBinaryDepthBatch(depths)
}

// BenchmarkHandleControlFrameTickBatch measures full 0x21 ingress (cache update + optional wrap & fan-out).
func BenchmarkHandleControlFrameTickBatch(b *testing.B) {
	payload := makeBenchTickBatchPayload(16)

	b.Run("NoSubs", func(b *testing.B) {
		hub := newWebBinaryMarketHub()
		hub.handleControlFrame(rtx5tcp.FrameBinaryTickBatch, payload) // warm cache map buckets
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			hub.handleControlFrame(rtx5tcp.FrameBinaryTickBatch, payload)
		}
	})

	b.Run("With4Subs", func(b *testing.B) {
		hub := newWebBinaryMarketHub()
		subs := make([]*webBinaryStreamSub, 4)
		for i := range subs {
			subs[i] = &webBinaryStreamSub{prioCh: make(chan []byte, 4), ch: make(chan []byte, 64)}
			hub.subs[subs[i]] = struct{}{}
		}
		hub.handleControlFrame(rtx5tcp.FrameBinaryTickBatch, payload) // warm cache map buckets
		for _, s := range subs {
			<-s.ch
		}
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			hub.handleControlFrame(rtx5tcp.FrameBinaryTickBatch, payload)
			for _, s := range subs {
				<-s.ch
			}
		}
	})
}

// BenchmarkHandleControlFrameDepthBatch measures full 0x24 ingress (cache update + optional wrap & fan-out).
func BenchmarkHandleControlFrameDepthBatch(b *testing.B) {
	payload := makeBenchDepthBatchPayload(4)

	b.Run("NoSubs", func(b *testing.B) {
		hub := newWebBinaryMarketHub()
		hub.handleControlFrame(rtx5tcp.FrameBinaryDepthBatch, payload) // warm cache map buckets
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			hub.handleControlFrame(rtx5tcp.FrameBinaryDepthBatch, payload)
		}
	})

	b.Run("With4Subs", func(b *testing.B) {
		hub := newWebBinaryMarketHub()
		subs := make([]*webBinaryStreamSub, 4)
		for i := range subs {
			subs[i] = &webBinaryStreamSub{prioCh: make(chan []byte, 4), ch: make(chan []byte, 64)}
			hub.subs[subs[i]] = struct{}{}
		}
		hub.handleControlFrame(rtx5tcp.FrameBinaryDepthBatch, payload) // warm cache map buckets
		for _, s := range subs {
			<-s.ch
		}
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			hub.handleControlFrame(rtx5tcp.FrameBinaryDepthBatch, payload)
			for _, s := range subs {
				<-s.ch
			}
		}
	})
}

// BenchmarkBroadcastTickConflated measures backed-up tab conflation (put + periodic take).
func BenchmarkBroadcastTickConflated(b *testing.B) {
	hub := newWebBinaryMarketHub()
	sub := &webBinaryStreamSub{
		prioCh: make(chan []byte, 4),
		ch:     make(chan []byte, 1),
		pend:   newTickConflator(),
	}
	hub.subs[sub] = struct{}{}
	sub.src.Store(hub)

	pkt := wrapWebBinaryFrame(rtx5tcp.FrameBinaryTickBatch, makeBenchTickBatchPayload(16))
	// Pre-fill ch so every broadcast hits the conflator slow path.
	sub.ch <- pkt
	// Warm conflator map & reusable drain buffer.
	dst := make([]byte, 0, 64*rtx5tcp.BinaryTickRecordSize)
	hub.broadcastMarketPacket(pkt)
	dst = sub.pend.take(dst[:0], hub)
	hub.broadcastMarketPacket(pkt)
	dst = sub.pend.take(dst[:0], hub)

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		hub.broadcastMarketPacket(pkt)
		if i&15 == 15 {
			dst = sub.pend.take(dst[:0], hub)
		}
	}
	_ = dst
}

func BenchmarkServeEmbeddedSPA_AssetFetch(b *testing.B) {
	payload := bytes.Repeat([]byte("export const quoteTick=function(s,p){return s+':'+p.toFixed(5)};"), 8000) // ~512 KB JS bundle
	modTime := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	srv := &WebTerminalServer{
		exeDir:        b.TempDir(),
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
		distRoot: fstest.MapFS{
			"index.html":          &fstest.MapFile{Data: []byte("<!doctype html><html><body>app</body></html>"), ModTime: modTime},
			"assets/App-test.js":  &fstest.MapFile{Data: payload, ModTime: modTime},
			"static/app-icon.svg": &fstest.MapFile{Data: []byte(strings.Repeat("<svg><rect/></svg>", 200)), ModTime: modTime},
		},
	}

	b.Run("AssetGzipAcceptEncoding", func(b *testing.B) {
		b.ReportAllocs()
		var totalBytes int64
		for i := 0; i < b.N; i++ {
			req := httptest.NewRequest(http.MethodGet, "/assets/App-test.js", nil)
			req.Header.Set("Accept-Encoding", "gzip, deflate, br")
			rec := httptest.NewRecorder()
			srv.serveEmbeddedSPA(rec, req)
			if rec.Code != http.StatusOK {
				b.Fatalf("status=%d", rec.Code)
			}
			totalBytes += int64(rec.Body.Len())
		}
		b.ReportMetric(float64(totalBytes)/float64(b.N), "wire_B/op")
	})

	b.Run("AssetConditionalETag", func(b *testing.B) {
		initReq := httptest.NewRequest(http.MethodGet, "/assets/App-test.js", nil)
		initReq.Header.Set("Accept-Encoding", "gzip")
		initRec := httptest.NewRecorder()
		srv.serveEmbeddedSPA(initRec, initReq)
		etag := initRec.Header().Get("ETag")

		b.ReportAllocs()
		b.ResetTimer()
		var totalBytes int64
		for i := 0; i < b.N; i++ {
			req := httptest.NewRequest(http.MethodGet, "/assets/App-test.js", nil)
			req.Header.Set("Accept-Encoding", "gzip")
			if etag != "" {
				req.Header.Set("If-None-Match", etag)
			}
			rec := httptest.NewRecorder()
			srv.serveEmbeddedSPA(rec, req)
			totalBytes += int64(rec.Body.Len())
		}
		b.ReportMetric(float64(totalBytes)/float64(b.N), "wire_B/op")
	})
}

