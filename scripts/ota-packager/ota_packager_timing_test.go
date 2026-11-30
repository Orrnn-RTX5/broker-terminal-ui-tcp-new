package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

type term7StrictSessionTiming struct {
	openerTime   time.Time
	firstRPCTime time.Time
	gotOpener    bool
	gotFirstRPC  bool
	openerErr    string
}

type term7StrictPackagerHub struct {
	addr     string
	otaDir   string
	mu       sync.Mutex
	uploads  []string
	sessions []term7StrictSessionTiming
	cleanup  func()
}

func (h *term7StrictPackagerHub) hasUpload(name string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, fn := range h.uploads {
		if fn == name {
			return true
		}
	}
	return false
}

func (h *term7StrictPackagerHub) snapshotUploads() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	cp := make([]string, len(h.uploads))
	copy(cp, h.uploads)
	return cp
}

func (h *term7StrictPackagerHub) snapshotSessions() []term7StrictSessionTiming {
	h.mu.Lock()
	defer h.mu.Unlock()
	cp := make([]term7StrictSessionTiming, len(h.sessions))
	copy(cp, h.sessions)
	return cp
}

func genTerm7TestKeys(t *testing.T) (privHex, pubHex string) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("ed25519 keygen: %v", err)
	}
	return hex.EncodeToString(priv), hex.EncodeToString(pub)
}

func makeTerm7TestManifest(t *testing.T, privHex, channel string) *rtx5tcp.OTAManifest {
	t.Helper()
	termSHA := strings.Repeat("11", 32)
	m := &rtx5tcp.OTAManifest{
		Schema:      rtx5tcp.OTASchemaV1,
		Channel:     channel,
		ReleaseID:   "rtx5-term-v1-init",
		PublishedAt: 1795660000,
		Apps: map[string]*rtx5tcp.OTAAppArtifact{
			"terminal": {
				AppKey:       "terminal",
				AppName:      "RTX5 Trader Terminal 64-Bit",
				Version:      "1.0.0",
				UITreeSHA256: termSHA,
				UIZipFile:    "terminal-ui.zip",
				UISHA256:     termSHA,
				UISize:       32,
			},
		},
	}
	if privHex != "" {
		if err := rtx5tcp.SignOTAManifest(m, privHex); err != nil {
			t.Fatalf("SignOTAManifest: %v", err)
		}
	}
	return m
}

func allowTerm7StrictReleaseRPC(r *rtx5tcp.RPCRequestMeta) bool {
	if r.TargetService != "ota" {
		return false
	}
	switch r.PathWithQuery {
	case "/api/tcp-security/ota/channels":
		return (r.Method == http.MethodGet || r.Method == http.MethodHead) && len(r.Body) == 0
	case "/api/tcp-security/ota/upload":
		return r.Method == http.MethodPost
	}
	return rtx5tcp.AllowSuperAdminPublicRPC(r)
}

func setupTerm7StrictTimingHub(t *testing.T, initialManifest *rtx5tcp.OTAManifest, pubHex string) *term7StrictPackagerHub {
	t.Helper()
	otaDir := t.TempDir()
	if initialManifest != nil {
		rawInit, err := json.MarshalIndent(initialManifest, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		rawInit = append(rawInit, '\n')
		if err := os.WriteFile(filepath.Join(otaDir, "manifest.json"), rawInit, 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(otaDir, "manifest-production.json"), rawInit, 0o644); err != nil {
			t.Fatal(err)
		}
	}

	pubBytes, err := hex.DecodeString(strings.TrimSpace(pubHex))
	if err != nil || len(pubBytes) != ed25519.PublicKeySize {
		t.Fatalf("invalid Ed25519 public key: %v", err)
	}
	masterPubKey := ed25519.PublicKey(pubBytes)

	hub := &term7StrictPackagerHub{otaDir: otaDir}
	otaHTTP := rtx5tcp.NewOTAHTTPHandler(otaDir, pubHex, nil)
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/ota/") {
			otaHTTP.ServeHTTP(w, r)
			return
		}
		if r.URL.Path == "/api/tcp-security/ota/channels" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"channels":{}}`))
			return
		}
		if r.URL.Path == "/api/tcp-security/ota/upload" {
			fn := strings.TrimSpace(r.Header.Get("X-RTX5-OTA-Filename"))
			shaHdr := strings.ToLower(strings.TrimSpace(r.Header.Get("X-RTX5-OTA-SHA256")))
			tsStr := strings.TrimSpace(r.Header.Get("X-RTX5-OTA-Timestamp"))
			sigHex := strings.TrimSpace(r.Header.Get("X-RTX5-OTA-Signature"))
			sigBytes, _ := hex.DecodeString(sigHex)
			payload := "RTX5-OTA-UPLOAD-V1|" + fn + "|" + shaHdr + "|" + tsStr
			if len(sigBytes) != ed25519.SignatureSize || !ed25519.Verify(masterPubKey, []byte(payload), sigBytes) {
				http.Error(w, `{"ok":false,"error":"bad upload signature"}`, http.StatusForbidden)
				return
			}
			body, err := io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, `{"ok":false,"error":"read body failed"}`, http.StatusBadRequest)
				return
			}
			sum := sha256.Sum256(body)
			if hex.EncodeToString(sum[:]) != shaHdr {
				http.Error(w, `{"ok":false,"error":"sha mismatch"}`, http.StatusBadRequest)
				return
			}
			if strings.HasPrefix(fn, "manifest") && strings.HasSuffix(fn, ".json") {
				var m rtx5tcp.OTAManifest
				if err := json.Unmarshal(body, &m); err != nil {
					http.Error(w, `{"ok":false,"error":"bad json"}`, http.StatusBadRequest)
					return
				}
				if err := rtx5tcp.VerifyOTAManifest(&m, pubHex); err != nil {
					http.Error(w, `{"ok":false,"error":"manifest verify failed"}`, http.StatusForbidden)
					return
				}
			}
			if err := os.WriteFile(filepath.Join(otaDir, fn), body, 0o644); err != nil {
				http.Error(w, `{"ok":false,"error":"write failed"}`, http.StatusInternalServerError)
				return
			}
			hub.mu.Lock()
			hub.uploads = append(hub.uploads, fn)
			hub.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		http.NotFound(w, r)
	}))

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		httpSrv.Close()
		t.Fatal(err)
	}
	hub.addr = ln.Addr().String()

	activeConns := make(map[net.Conn]struct{})
	var connWG sync.WaitGroup
	acceptDone := make(chan struct{})
	go func() {
		defer close(acceptDone)
		for {
			raw, aerr := ln.Accept()
			if aerr != nil {
				return
			}
			hub.mu.Lock()
			activeConns[raw] = struct{}{}
			hub.mu.Unlock()
			connWG.Add(1)
			go func(c net.Conn) {
				defer connWG.Done()
				defer func() {
					hub.mu.Lock()
					delete(activeConns, c)
					hub.mu.Unlock()
				}()
				tc, herr := rtx5tcp.AcceptTunnel(c, 5*time.Second)
				if herr != nil {
					_ = c.Close()
					return
				}
				if err := tc.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
					_ = tc.Close()
					return
				}
				ft, sid, flags, payload, rerr := tc.ReadMuxFrameLimit(rtx5tcp.SuperAdminTokenMaxBytes + 22)
				if rerr != nil || ft != rtx5tcp.FrameSuperAdminRelease || sid != 0 || flags != rtx5tcp.FlagNone ||
					!tc.VerifySuperAdminRelease(masterPubKey, payload) {
					hub.mu.Lock()
					hub.sessions = append(hub.sessions, term7StrictSessionTiming{
						openerErr: fmt.Sprintf("invalid release opener: ft=%#x sid=%d flags=%#x err=%v", ft, sid, flags, rerr),
					})
					hub.mu.Unlock()
					_ = tc.Close()
					return
				}
				openerAt := time.Now()
				sessionDeadline := time.Now().Add(30 * time.Second)
				if err := tc.SetDeadline(sessionDeadline); err != nil {
					_ = tc.Close()
					return
				}
				hub.mu.Lock()
				idx := len(hub.sessions)
				hub.sessions = append(hub.sessions, term7StrictSessionTiming{
					openerTime: openerAt,
					gotOpener:  true,
				})
				hub.mu.Unlock()

				var firstRPCOnce sync.Once
				allowRelease := func(r *rtx5tcp.RPCRequestMeta) bool {
					firstRPCOnce.Do(func() {
						now := time.Now()
						hub.mu.Lock()
						hub.sessions[idx].firstRPCTime = now
						hub.sessions[idx].gotFirstRPC = true
						hub.mu.Unlock()
					})
					return allowTerm7StrictReleaseRPC(r)
				}
				resolver := func(svc, pathWithQuery string) (string, string, error) {
					return httpSrv.URL, "http://127.0.0.1", nil
				}
				_ = rtx5tcp.ServeRestrictedRPC(tc, resolver, rtx5tcp.MaxEncryptedFrameBytes, sessionDeadline, allowRelease)
			}(raw)
		}
	}()

	var closeOnce sync.Once
	hub.cleanup = func() {
		closeOnce.Do(func() {
			_ = ln.Close()
			hub.mu.Lock()
			for c := range activeConns {
				_ = c.Close()
			}
			hub.mu.Unlock()
			<-acceptDone
			connWG.Wait()
			httpSrv.Close()
		})
	}
	t.Cleanup(hub.cleanup)
	return hub
}

type term7SlowReadState struct {
	mu     sync.Mutex
	path   string
	doneAt time.Time
}

func (s *term7SlowReadState) snapshot() (string, time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.path, s.doneAt
}

func installTerm7SlowZipReadHook(t *testing.T, delay time.Duration) (restore func(), state *term7SlowReadState) {
	t.Helper()
	origRead := readPackagerFile
	state = &term7SlowReadState{}
	var slowOnce sync.Once
	var restoreOnce sync.Once
	restore = func() {
		restoreOnce.Do(func() {
			readPackagerFile = origRead
		})
	}
	t.Cleanup(restore)

	readPackagerFile = func(path string) ([]byte, error) {
		data, err := origRead(path)
		if strings.HasSuffix(strings.ToLower(path), ".zip") {
			slowOnce.Do(func() {
				time.Sleep(delay)
				state.mu.Lock()
				state.path = path
				state.doneAt = time.Now()
				state.mu.Unlock()
			})
		}
		return data, err
	}
	return restore, state
}

func assertTerm7StrictSessionTiming(t *testing.T, hub *term7StrictPackagerHub, state *term7SlowReadState, wantZipSuffix string) {
	t.Helper()
	readPath, readDoneAt := state.snapshot()
	if readPath == "" || !strings.HasSuffix(strings.ToLower(readPath), strings.ToLower(wantZipSuffix)) {
		t.Fatalf("slow read hook path = %q, want suffix %q", readPath, wantZipSuffix)
	}
	sessions := hub.snapshotSessions()
	if len(sessions) == 0 {
		t.Fatal("strict loopback hub recorded zero release sessions")
	}
	for i, sess := range sessions {
		if sess.openerErr != "" {
			t.Fatalf("session %d opener verification failed: %s", i, sess.openerErr)
		}
		if !sess.gotOpener || !sess.gotFirstRPC {
			t.Fatalf("session %d missing opener (%t) or first RPC (%t)", i, sess.gotOpener, sess.gotFirstRPC)
		}
		if sess.openerTime.Before(readDoneAt) {
			t.Fatalf("session %d opener arrived %s BEFORE slow artifact read finished", i, readDoneAt.Sub(sess.openerTime))
		}
		if delta := sess.firstRPCTime.Sub(sess.openerTime); delta < 0 || delta >= time.Second {
			t.Fatalf("session %d opener-to-first-RPC delta = %s, want [0, 1s)", i, delta)
		}
	}
}

func makeTerm7TestUIDist(t *testing.T, label string) string {
	t.Helper()
	dist := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dist, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dist, "index.html"), []byte("<!doctype html><html><body>"+label+"</body></html>\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dist, "assets", "app.js"), []byte("console.log('"+label+"');\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dist
}

func sha256HexBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func TestTerm7OTAUploadTimeout(t *testing.T) {
	if rtx5tcp.OTAUploadTimeout != 180*time.Second {
		t.Fatalf("rtx5tcp.OTAUploadTimeout = %s, want 180s", rtx5tcp.OTAUploadTimeout)
	}
}

func TestTerm7TerminalCIPushSlowReadBeforeDial(t *testing.T) {
	priv, pub := genTerm7TestKeys(t)
	initM := makeTerm7TestManifest(t, priv, rtx5tcp.OTAChannelProduction)
	dist := makeTerm7TestUIDist(t, "terminal-timing")
	fakeExePath := filepath.Join(t.TempDir(), "RTX5-Terminal64.exe")
	exePayload := bytes.Repeat([]byte("MZ-fake-terminal-64-exe\n"), 64)
	if err := os.WriteFile(fakeExePath, exePayload, 0o755); err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1795662000, 0).UTC()

	slowHub := setupTerm7StrictTimingHub(t, initM, pub)
	restoreHook, state := installTerm7SlowZipReadHook(t, 5200*time.Millisecond)
	if err := runCIPartialOTAPushErr(t.TempDir(), slowHub.addr, priv, pub, "terminal", dist, fakeExePath, "", "1.2.3", "rel-term-timing-1", now); err != nil {
		t.Fatalf("slow runCIPartialOTAPushErr(terminal) failed: %v", err)
	}
	restoreHook()
	slowHub.cleanup()

	assertTerm7StrictSessionTiming(t, slowHub, state, "terminal-ui.zip")
	for _, want := range []string{"terminal-ui.zip", "RTX5-Terminal64.exe", "manifest.json", "manifest-production.json"} {
		if !slowHub.hasUpload(want) {
			t.Fatalf("slow run missing upload %q (uploads=%v)", want, slowHub.snapshotUploads())
		}
	}

	slowZip, err := os.ReadFile(filepath.Join(slowHub.otaDir, "terminal-ui.zip"))
	if err != nil {
		t.Fatal(err)
	}
	slowExe, err := os.ReadFile(filepath.Join(slowHub.otaDir, "RTX5-Terminal64.exe"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(slowExe, exePayload) {
		t.Fatalf("uploaded RTX5-Terminal64.exe differs from fixture (%d vs %d bytes)", len(slowExe), len(exePayload))
	}
	slowManifestRaw, err := os.ReadFile(filepath.Join(slowHub.otaDir, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	var slowManifest rtx5tcp.OTAManifest
	if err := json.Unmarshal(slowManifestRaw, &slowManifest); err != nil {
		t.Fatal(err)
	}
	if err := rtx5tcp.VerifyOTAManifest(&slowManifest, pub); err != nil {
		t.Fatalf("slow manifest failed VerifyOTAManifest: %v", err)
	}
	termEntry := slowManifest.Apps["terminal"]
	if termEntry == nil || termEntry.UISHA256 != sha256HexBytes(slowZip) || termEntry.ExeSHA256 != sha256HexBytes(slowExe) {
		t.Fatalf("slow manifest terminal entry mismatch: %+v", termEntry)
	}

	fastHub := setupTerm7StrictTimingHub(t, initM, pub)
	if err := runCIPartialOTAPushErr(t.TempDir(), fastHub.addr, priv, pub, "terminal", dist, fakeExePath, "", "1.2.3", "rel-term-timing-1", now); err != nil {
		t.Fatalf("baseline runCIPartialOTAPushErr(terminal) failed: %v", err)
	}
	fastHub.cleanup()

	fastZip, err := os.ReadFile(filepath.Join(fastHub.otaDir, "terminal-ui.zip"))
	if err != nil {
		t.Fatal(err)
	}
	fastExe, err := os.ReadFile(filepath.Join(fastHub.otaDir, "RTX5-Terminal64.exe"))
	if err != nil {
		t.Fatal(err)
	}
	fastManifestRaw, err := os.ReadFile(filepath.Join(fastHub.otaDir, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(slowZip, fastZip) || sha256HexBytes(slowZip) != sha256HexBytes(fastZip) {
		t.Fatal("uploaded terminal-ui.zip differs from baseline")
	}
	if !bytes.Equal(slowExe, fastExe) || sha256HexBytes(slowExe) != sha256HexBytes(fastExe) {
		t.Fatal("uploaded RTX5-Terminal64.exe differs from baseline")
	}
	if !bytes.Equal(slowManifestRaw, fastManifestRaw) {
		t.Fatalf("signed manifest.json differs from baseline:\nslow=%s\nfast=%s", slowManifestRaw, fastManifestRaw)
	}
}

func TestTerm7WebTerminalLinuxCIPushSlowReadBeforeDial(t *testing.T) {
	priv, pub := genTerm7TestKeys(t)
	initM := makeTerm7TestManifest(t, priv, rtx5tcp.OTAChannelProduction)
	fakeWebBin := filepath.Join(t.TempDir(), "rtx5-web-suite")
	if err := os.WriteFile(fakeWebBin, []byte("\x7fELF\x02\x01\x01\x00test-linux-web-terminal-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1795663000, 0).UTC()

	slowHub := setupTerm7StrictTimingHub(t, initM, pub)
	restoreHook, state := installTerm7SlowZipReadHook(t, 5200*time.Millisecond)
	if err := runCIPartialOTAPushErr(t.TempDir(), slowHub.addr, priv, pub, "web-terminal-linux", "", "", fakeWebBin, "1.2.4", "rel-web-timing-1", now); err != nil {
		t.Fatalf("slow runCIPartialOTAPushErr(web-terminal-linux) failed: %v", err)
	}
	restoreHook()
	slowHub.cleanup()

	assertTerm7StrictSessionTiming(t, slowHub, state, "web-terminal-linux.zip")
	for _, want := range []string{"web-terminal-linux.zip", "manifest.json", "manifest-production.json"} {
		if !slowHub.hasUpload(want) {
			t.Fatalf("slow run missing upload %q (uploads=%v)", want, slowHub.snapshotUploads())
		}
	}

	slowZip, err := os.ReadFile(filepath.Join(slowHub.otaDir, "web-terminal-linux.zip"))
	if err != nil {
		t.Fatal(err)
	}
	slowManifestRaw, err := os.ReadFile(filepath.Join(slowHub.otaDir, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	var slowManifest rtx5tcp.OTAManifest
	if err := json.Unmarshal(slowManifestRaw, &slowManifest); err != nil {
		t.Fatal(err)
	}
	if err := rtx5tcp.VerifyOTAManifest(&slowManifest, pub); err != nil {
		t.Fatalf("slow manifest failed VerifyOTAManifest: %v", err)
	}
	wtEntry := slowManifest.Apps["web-terminal-linux"]
	if wtEntry == nil || wtEntry.Version != "1.2.4" || wtEntry.UISHA256 != sha256HexBytes(slowZip) {
		t.Fatalf("slow manifest web-terminal-linux entry mismatch: %+v", wtEntry)
	}

	fastHub := setupTerm7StrictTimingHub(t, initM, pub)
	if err := runCIPartialOTAPushErr(t.TempDir(), fastHub.addr, priv, pub, "web-terminal-linux", "", "", fakeWebBin, "1.2.4", "rel-web-timing-1", now); err != nil {
		t.Fatalf("baseline runCIPartialOTAPushErr(web-terminal-linux) failed: %v", err)
	}
	fastHub.cleanup()

	fastZip, err := os.ReadFile(filepath.Join(fastHub.otaDir, "web-terminal-linux.zip"))
	if err != nil {
		t.Fatal(err)
	}
	fastManifestRaw, err := os.ReadFile(filepath.Join(fastHub.otaDir, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(slowZip, fastZip) || sha256HexBytes(slowZip) != sha256HexBytes(fastZip) {
		t.Fatal("uploaded web-terminal-linux.zip differs from baseline")
	}
	if !bytes.Equal(slowManifestRaw, fastManifestRaw) {
		t.Fatalf("signed manifest.json differs from baseline:\nslow=%s\nfast=%s", slowManifestRaw, fastManifestRaw)
	}
}

func TestTerm7PushOTAReleaseOverBinaryTCPSlowReadBeforeDial(t *testing.T) {
	priv, pub := genTerm7TestKeys(t)
	dist := makeTerm7TestUIDist(t, "term7-bundle-push")

	outDir := t.TempDir()
	zipPath := filepath.Join(outDir, "terminal-ui.zip")
	if err := zipDirectoryDeterministic(dist, zipPath); err != nil {
		t.Fatal(err)
	}
	treeSHA, err := rtx5tcp.ComputeFSTreeSHA256(os.DirFS(dist))
	if err != nil {
		t.Fatal(err)
	}
	zipSHA, zipSize, err := rtx5tcp.ComputeFileSHA256(zipPath)
	if err != nil {
		t.Fatal(err)
	}

	// Make RTX5-Terminal64.exe larger than terminal-ui.zip so terminal-ui.zip is
	// sorted first in preparePushBundle and pre-read before DialTunnel.
	exePath := filepath.Join(outDir, "RTX5-Terminal64.exe")
	exePayload := bytes.Repeat([]byte("MZ-term-push-exe\n"), 256)
	if err := os.WriteFile(exePath, exePayload, 0o755); err != nil {
		t.Fatal(err)
	}
	exeSHA, exeSize, err := rtx5tcp.ComputeFileSHA256(exePath)
	if err != nil {
		t.Fatal(err)
	}
	if zipSize >= exeSize {
		t.Fatalf("expected zipSize (%d) < exeSize (%d)", zipSize, exeSize)
	}

	localM := &rtx5tcp.OTAManifest{
		Schema:      rtx5tcp.OTASchemaV1,
		Channel:     rtx5tcp.OTAChannelProduction,
		ReleaseID:   "rtx5-term-push-timing-1",
		PublishedAt: time.Unix(1795664000, 0).UTC().Unix(),
		Apps: map[string]*rtx5tcp.OTAAppArtifact{
			"terminal": {
				AppKey:       "terminal",
				AppName:      "RTX5 Trader Terminal 64-Bit",
				Version:      "1.2.5",
				UITreeSHA256: treeSHA,
				UIZipFile:    "terminal-ui.zip",
				UISHA256:     strings.ToLower(strings.TrimSpace(zipSHA)),
				UISize:       zipSize,
				ExeFile:      "RTX5-Terminal64.exe",
				ExeSHA256:    strings.ToLower(strings.TrimSpace(exeSHA)),
				ExeSize:      exeSize,
			},
		},
	}
	if err := rtx5tcp.SignOTAManifest(localM, priv); err != nil {
		t.Fatal(err)
	}
	rawLocalManifest, err := json.MarshalIndent(localM, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	rawLocalManifest = append(rawLocalManifest, '\n')
	if err := os.WriteFile(filepath.Join(outDir, "manifest.json"), rawLocalManifest, 0o644); err != nil {
		t.Fatal(err)
	}

	slowHub := setupTerm7StrictTimingHub(t, nil, pub)
	restoreHook, state := installTerm7SlowZipReadHook(t, 5200*time.Millisecond)
	pushOTAReleaseOverBinaryTCP(outDir, slowHub.addr, priv, localM.ReleaseID, "1.2.5")
	restoreHook()
	slowHub.cleanup()

	assertTerm7StrictSessionTiming(t, slowHub, state, "terminal-ui.zip")
	for _, want := range []string{"terminal-ui.zip", "RTX5-Terminal64.exe", "manifest.json"} {
		if !slowHub.hasUpload(want) {
			t.Fatalf("slow push missing upload %q (uploads=%v)", want, slowHub.snapshotUploads())
		}
	}

	localZip, err := os.ReadFile(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	uploadedZip, err := os.ReadFile(filepath.Join(slowHub.otaDir, "terminal-ui.zip"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(localZip, uploadedZip) {
		t.Fatal("uploaded terminal-ui.zip bytes mismatch")
	}
	uploadedExe, err := os.ReadFile(filepath.Join(slowHub.otaDir, "RTX5-Terminal64.exe"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(exePayload, uploadedExe) {
		t.Fatal("uploaded RTX5-Terminal64.exe bytes mismatch")
	}
	uploadedManifestRaw, err := os.ReadFile(filepath.Join(slowHub.otaDir, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(rawLocalManifest, uploadedManifestRaw) {
		t.Fatal("uploaded manifest.json bytes mismatch")
	}
	var uploadedManifest rtx5tcp.OTAManifest
	if err := json.Unmarshal(uploadedManifestRaw, &uploadedManifest); err != nil {
		t.Fatal(err)
	}
	if err := rtx5tcp.VerifyOTAManifest(&uploadedManifest, pub); err != nil {
		t.Fatalf("uploaded manifest failed VerifyOTAManifest: %v", err)
	}
}
