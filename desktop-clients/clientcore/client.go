// Package clientcore implements the shared Native Windows Desktop Client Engine for:
//   - RTX5-SuperAdmin64.exe (connects to SuperAdminIP:9100 via RoleSuperAdminClient)
//   - RTX5-Admin64.exe      (connects to BrokerServerIP:4443 via RoleBrokerAdminClient + :9100 Discovery)
//   - RTX5-Manager64.exe    (connects to BrokerServerIP:4443 via RoleBrokerManagerClient + :9100 Discovery)
//   - RTX5-Terminal64.exe   (connects to BrokerServerIP:4443 via RoleTraderTerminalClient + :9100 Discovery)
//
// Zero public HTTP/WS ports, zero domains, zero SSL certs, zero Nginx, zero Electron bloat:
//  1. Verifies native Win32 C rtx5_guard.dll BEFORE execution.
//  2. Maintains a persistent, auto-reconnecting Multiplexed Encrypted Binary TCP tunnel
//     (Magic: RTX\x05, X25519 Ephemeral ECDH + HKDF-SHA256 + Monotonic-Nonce AES-256-GCM).
//  3. Hosts an ephemeral 127.0.0.1-only loopback micro-bridge that serves the embedded React 19 UI
//     inside a standalone native chromeless desktop window (--app mode) and multiplexes 100% of
//     REST, SSE, and 22+ real-time WebSockets across the single Binary TCP socket!
package clientcore

import (
	"bytes"
	"crypto/ed25519"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing/fstest"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

//go:embed security_drawer.js
var securityDrawerJS []byte

//go:embed tcp_toolbar.js
var tcpToolbarJS []byte

type AppKind string

const (
	KindSuperAdmin AppKind = "superadmin"
	KindAdmin      AppKind = "broker-admin"
	KindManager    AppKind = "broker-manager"
	KindTerminal   AppKind = "trader-terminal"
	KindMobile     AppKind = "mobile"
)

type AppConfig struct {
	Kind                 AppKind
	WindowTitle          string
	PeerRole             uint8
	DefaultTargetTCP     string // e.g., "127.0.0.1:9100" or "127.0.0.1:4443"
	DefaultSuperAdminTCP string // e.g., "127.0.0.1:9100" for Broker directory discovery
	DefaultLocalAddr     string // e.g., "127.0.0.1:18400" (falls back to 127.0.0.1:0 if busy)
	DefaultBrokerID      string
	DefaultBrokerName    string
	EmbeddedDist         fs.FS
	HeadlessBridge       bool
	DataDir              string
}

type DiscoveredBroker struct {
	BrokerID      string `json:"broker_id"`
	BrokerName    string `json:"broker_name"`
	TCPAddr       string `json:"tcp_addr"`
	Plan          string `json:"plan"`
	Online        bool   `json:"online"`
	LogoURL       string `json:"logo_url,omitempty"`
	LogoVersion   string `json:"logo_version,omitempty"`
	LogoUpdatedAt string `json:"logo_updated_at,omitempty"`
}

type DesktopClient struct {
	cfg             AppConfig
	dataDir         string
	distRoot        fs.FS
	localOrigin     string
	localHost       string
	localPort       int
	fastOrderOrigin string
	fastOrderPort   int

	guard           *rtx5tcp.NativeGuard
	hwidHex         string
	masterPubHex    string
	ota             *clientOTAEngine
	shutdown        *desktopShutdown
	requestShutdown func()
	binHub          *clientBinaryMarketHub
	// consecutive keep-alive ping failures of activeMux and orderMux (backgroundReconnectLoop)
	activeStrikes pingStrikes
	orderStrikes  pingStrikes

	mu                       sync.RWMutex
	targetTCPAddr            string
	superAdminTCP            string
	activeBrokerID           string
	activeBrokerName         string
	otaChannel               string
	cachedBrokers            []DiscoveredBroker
	cachedBrokersAt          time.Time
	brokerRouteGeneration    uint64
	brokerSwitchMu           sync.Mutex
	activeMux                *rtx5tcp.MuxSession
	orderMux                 *rtx5tcp.MuxSession
	superAdminMux            *rtx5tcp.MuxSession
	lastRTTMs                float64
	avgRTTMs                 float64
	uiCmd                    *exec.Cmd
	dialMu                   sync.Mutex
	orderDialMu              sync.Mutex
	saDialMu                 sync.Mutex
	dirRefreshMu             sync.Mutex
	logoMu                   sync.RWMutex
	logoCache                map[string]*cachedBrokerLogo
	orderFastLaneUnsupported atomic.Bool
	cachedOrderAuthToken     atomic.Value // stores string

	windowTitleMu   sync.RWMutex
	windowTitle     string
	startupReadyAt  atomic.Int64
	bridgeCSRFOnce  sync.Once
	bridgeCSRFToken string
	openFolderFn    func(dir string) error
	openExternalFn  func(rawURL string) error
	windowControlFn func(action string, arg string) (bool, error)
}

// tcpNoDelayListener wraps the local 127.0.0.1 loopback net.Listener so every
// accepted WebView2 / Chromium TCP connection disables Nagle (TCP_NODELAY) and
// expands kernel socket buffers to 256 KiB, eliminating 15-40 ms loopback delays.
type tcpNoDelayListener struct {
	net.Listener
}

func (l tcpNoDelayListener) Accept() (net.Conn, error) {
	conn, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	if tc, ok := conn.(*net.TCPConn); ok {
		_ = tc.SetNoDelay(true)
		_ = tc.SetReadBuffer(256 * 1024)
		_ = tc.SetWriteBuffer(256 * 1024)
	}
	return conn, nil
}

func Run(cfg AppConfig) {
	defaultOTAChannel := normalizeOTAChannel(os.Getenv("RTX5_OTA_CHANNEL"))
	targetVal := cfg.DefaultTargetTCP
	saVal := cfg.DefaultSuperAdminTCP
	localVal := cfg.DefaultLocalAddr
	brokerIDVal := cfg.DefaultBrokerID
	brokerNameVal := cfg.DefaultBrokerName
	otaChannelVal := defaultOTAChannel
	headlessVal := cfg.HeadlessBridge || cfg.Kind == KindMobile || os.Getenv("RTX5_HEADLESS") == "1"
	guardPathVal := ""

	targetFlag := &targetVal
	saFlag := &saVal
	localFlag := &localVal
	brokerIDFlag := &brokerIDVal
	brokerNameFlag := &brokerNameVal
	otaChannelFlag := &otaChannelVal
	headlessFlag := &headlessVal
	guardPathFlag := &guardPathVal
	var handoffPID int
	var handoffCreated uint64

	if cfg.Kind != KindMobile || runtime.GOOS == "windows" {
		targetFlag = flag.String("server", cfg.DefaultTargetTCP, "Target Encrypted Binary TCP Server (IP:Port)")
		saFlag = flag.String("superadmin", cfg.DefaultSuperAdminTCP, "Super Admin Encrypted Binary TCP Hub (:9100) for Broker Discovery")
		localFlag = flag.String(localAddrFlag, cfg.DefaultLocalAddr, "127.0.0.1 loopback UI bridge address")
		brokerIDFlag = flag.String("broker-id", cfg.DefaultBrokerID, "Initial Broker ID")
		brokerNameFlag = flag.String("broker-name", cfg.DefaultBrokerName, "Initial Broker Name / Server label")
		otaChannelFlag = flag.String("ota-channel", defaultOTAChannel, "OTA release channel (alpha, beta, production)")
		headlessFlag = flag.Bool("headless", headlessVal, "Run local encrypted TCP bridge without launching desktop GUI window")
		guardPathFlag = flag.String("guard-dll", "", "Optional path to rtx5_guard.dll")
		// Set by the instance that applied an OTA update: its pid must exit before this one binds the fixed ports.
		flag.IntVar(&handoffPID, handoffWaitPIDFlag, 0, "Internal: pid of the previous instance to wait for before binding the fixed local bridge (OTA handoff)")
		flag.Uint64Var(&handoffCreated, handoffCreationFlag, 0, "Internal: creation time of the previous Windows instance (OTA handoff)")
		flag.Parse()
	}
	if handoffPID < 0 || (handoffPID == 0 && handoffCreated != 0) {
		fatalStartupError("The update handoff PID is invalid. Open the terminal again.")
	}
	if err := validateBridgeAddress(*localFlag, handoffPID > 0 || !*headlessFlag); err != nil {
		fatalStartupError("%v. Open the terminal using its fixed loopback address.", err)
	}
	if handoffPID > 0 {
		if err := waitForHandoffProcess(handoffPID, handoffCreated, handoffExitTimeout); err != nil {
			fatalStartupError("Unable to complete the update handoff for %s: %v. Close the previous terminal and open the terminal again.", *localFlag, err)
		}
	}

	exePath, err := os.Executable()
	exeDir := ""
	if err == nil && exePath != "" {
		exeDir = filepath.Dir(exePath)
	}
	dataDir := resolveDefaultDataDir(cfg.Kind, cfg.DataDir, exeDir, os.UserConfigDir)
	if exeDir == "" {
		exeDir = dataDir
	}
	_ = os.MkdirAll(dataDir, 0755)

	// Load client-config.json from dataDir (or adjacent to .exe) if present
	cfgFilePath := filepath.Join(dataDir, "client-config.json")
	if _, serr := os.Stat(cfgFilePath); serr != nil {
		cfgFilePath = filepath.Join(exeDir, "client-config.json")
	}
	if rawCfg, rerr := os.ReadFile(cfgFilePath); rerr == nil && len(rawCfg) > 0 {
		var fileCfg struct {
			ServerTCP     string `json:"server_tcp"`
			SuperAdminTCP string `json:"superadmin_tcp"`
			BrokerID      string `json:"broker_id"`
			BrokerName    string `json:"broker_name"`
			OTAChannel    string `json:"ota_channel"`
		}
		if json.Unmarshal(rawCfg, &fileCfg) == nil {
			if fileCfg.ServerTCP != "" && *targetFlag == cfg.DefaultTargetTCP {
				*targetFlag = fileCfg.ServerTCP
			}
			if fileCfg.SuperAdminTCP != "" && *saFlag == cfg.DefaultSuperAdminTCP {
				*saFlag = fileCfg.SuperAdminTCP
			}
			if fileCfg.BrokerID != "" && *brokerIDFlag == cfg.DefaultBrokerID {
				*brokerIDFlag = fileCfg.BrokerID
			}
			if fileCfg.BrokerName != "" && *brokerNameFlag == cfg.DefaultBrokerName {
				*brokerNameFlag = fileCfg.BrokerName
			}
			if fileCfg.OTAChannel != "" && *otaChannelFlag == defaultOTAChannel {
				*otaChannelFlag = normalizeOTAChannel(fileCfg.OTAChannel)
			}
		}
	}
	*otaChannelFlag = normalizeOTAChannel(*otaChannelFlag)

	// Verify & Load Native Win32 C Security Guard DLL (rtx5_guard.dll)
	dllPath := *guardPathFlag
	if dllPath == "" {
		candidates := []string{
			filepath.Join(exeDir, "rtx5_guard.dll"),
			filepath.Join(exeDir, "..", "rtx5_guard.dll"),
		}
		for _, c := range candidates {
			if _, serr := os.Stat(c); serr == nil {
				dllPath = c
				break
			}
		}
	}
	if dllPath == "" {
		if extracted, eerr := ensureEmbeddedGuardDLL(); eerr == nil && extracted != "" {
			dllPath = extracted
		}
	}

	var masterPub ed25519.PublicKey
	var dllSigHex string
	parseAuthorityJSON := func(raw []byte) bool {
		var doc struct {
			Ed25519MasterPubHex string `json:"ed25519_master_pub_hex"`
			Ed25519PublicHex    string `json:"ed25519_public_hex"`
			GuardDLLSigHex      string `json:"guard_dll_sig_hex"`
			GuardDLLEdSigHex    string `json:"guard_dll_ed25519_sig_hex"`
		}
		if json.Unmarshal(raw, &doc) != nil {
			return false
		}
		pubHex := strings.TrimSpace(doc.Ed25519MasterPubHex)
		if pubHex == "" {
			pubHex = strings.TrimSpace(doc.Ed25519PublicHex)
		}
		sigHex := strings.TrimSpace(doc.GuardDLLSigHex)
		if sigHex == "" {
			sigHex = strings.TrimSpace(doc.GuardDLLEdSigHex)
		}
		if pb, derr := hex.DecodeString(pubHex); derr == nil && len(pb) == ed25519.PublicKeySize {
			masterPub = ed25519.PublicKey(pb)
			dllSigHex = sigHex
			return true
		}
		return false
	}
	authCandidates := []string{
		filepath.Join(exeDir, "authority-pub.json"),
		filepath.Join(exeDir, "..", "..", "runtime-data", "secrets", "shared-authority.json"),
	}
	for _, ac := range authCandidates {
		if raw, rerr := os.ReadFile(ac); rerr == nil && parseAuthorityJSON(raw) {
			break
		}
	}
	if len(masterPub) == 0 && len(embeddedAuthorityPubJSON) > 0 {
		parseAuthorityJSON(embeddedAuthorityPubJSON)
	}

	guard, err := rtx5tcp.LoadVerifiedNativeGuard(dllPath, masterPub, dllSigHex)
	if err != nil {
		fatalStartupError("[FATAL-SECURITY] rtx5_guard.dll integrity check failed: %v", err)
	}
	hwidHex, _, err := guard.CollectHardwareFingerprint()
	if err != nil {
		fatalStartupError("[FATAL-SECURITY] Hardware fingerprint check failed: %v", err)
	}

	var subFS fs.FS
	if cfg.EmbeddedDist != nil {
		sfs, serr := fs.Sub(cfg.EmbeddedDist, "dist")
		if serr == nil {
			subFS = sfs
		}
	}
	if subFS == nil {
		subFS = fstest.MapFS{
			"index.html": &fstest.MapFile{Data: []byte("<!doctype html><html><body>RTX5 Encrypted Binary TCP Bridge Active</body></html>")},
		}
	}

	// Always hold the fixed origin during a busy-port handoff, including
	// replacements launched by the previous version without a wait flag.
	ln, _, err := bindLoopbackPort(*localFlag, net.Listen, loopbackBindTimeout, loopbackBindInterval)
	if err != nil {
		fatalStartupError("The terminal bridge at %s is still busy. Close the previous terminal and open the terminal again. (%v)", *localFlag, err)
		return
	}
	tcpAddr := ln.Addr().(*net.TCPAddr)
	ln = tcpNoDelayListener{Listener: ln}
	localOrigin := fmt.Sprintf("http://127.0.0.1:%d", tcpAddr.Port)

	// Bind a dedicated 2nd loopback port strictly for 128-byte binary order execution
	// so Chromium's 6-connection-per-origin HTTP/1.1 pool on localOrigin (held by
	// /__rtx5_binary_stream + /positions + /account/deals + /journal) NEVER blocks One-Click orders!
	fastOrderOrigin := localOrigin
	fastOrderPort := tcpAddr.Port
	var fastLn net.Listener
	fastListenAddr := fmt.Sprintf("127.0.0.1:%d", tcpAddr.Port+10)
	rawFastLn, ferr := net.Listen("tcp", fastListenAddr)
	if ferr != nil && handoffPID == 0 {
		rawFastLn, ferr = net.Listen("tcp", "127.0.0.1:0")
		if ferr == nil {
			log.Printf("[bridge] fast-order loopback %s unavailable; using dedicated listener %s", fastListenAddr, rawFastLn.Addr())
		}
	}
	if ferr != nil {
		log.Printf("[bridge] fast-order loopback unavailable; binary orders use the main bridge: %v", ferr)
	}
	if ferr == nil && rawFastLn != nil {
		fastAddr := rawFastLn.Addr().(*net.TCPAddr)
		fastLn = tcpNoDelayListener{Listener: rawFastLn}
		fastOrderOrigin = fmt.Sprintf("http://127.0.0.1:%d", fastAddr.Port)
		fastOrderPort = fastAddr.Port
	}

	dc := &DesktopClient{
		cfg:                   cfg,
		dataDir:               dataDir,
		distRoot:              subFS,
		localOrigin:           localOrigin,
		localHost:             "127.0.0.1",
		localPort:             tcpAddr.Port,
		fastOrderOrigin:       fastOrderOrigin,
		fastOrderPort:         fastOrderPort,
		guard:                 guard,
		hwidHex:               hwidHex,
		masterPubHex:          hex.EncodeToString(masterPub),
		targetTCPAddr:         strings.TrimSpace(*targetFlag),
		superAdminTCP:         strings.TrimSpace(*saFlag),
		activeBrokerID:        strings.TrimSpace(*brokerIDFlag),
		brokerRouteGeneration: initialBrokerRouteGeneration(),
		activeBrokerName:      strings.TrimSpace(*brokerNameFlag),
		otaChannel:            normalizeOTAChannel(*otaChannelFlag),
		binHub:                newClientBinaryMarketHub(),
	}
	dc.initOTAEngine(exePath, dc.masterPubHex)

	// Refresh Broker directory cache asynchronously on startup (never blocking UI launch on :9100 dial!)
	if cfg.Kind != KindSuperAdmin {
		go dc.refreshBrokerDirectory(true)
	}

	// Warm initial Encrypted Binary TCP connection + background Ping RTT + Ed25519 OTA poller
	go dc.backgroundReconnectLoop()
	go dc.runBackgroundOTALoop()

	log.Printf("[%s] Guard DLL Verified (%.12s..) | Local Loopback Bridge: %s (FastOrder: %s) ===> Binary TCP (Magic: RTX\\x05): %s",
		cfg.WindowTitle, guard.DLLSHA256(), localOrigin, fastOrderOrigin, dc.getTargetTCP())

	httpSrv := &http.Server{
		Handler:           http.HandlerFunc(dc.serveHTTP),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       180 * time.Second,
	}
	var fastOrderSrv *http.Server
	if fastLn != nil {
		fastOrderSrv = &http.Server{
			Handler:           http.HandlerFunc(dc.serveFastOrderHTTP),
			ReadHeaderTimeout: 10 * time.Second,
			IdleTimeout:       180 * time.Second,
		}
	}

	shutdown := newDesktopShutdown(desktopBridge{httpSrv, ln}, desktopBridge{fastOrderSrv, fastLn})
	dc.shutdown = shutdown
	dc.requestShutdown = shutdown.request
	defer shutdown.wait()
	sigCh := shutdown.gui
	osSignals := make(chan os.Signal, 1)
	signal.Notify(osSignals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(osSignals)
	go func() {
		select {
		case <-osSignals:
			shutdown.request()
		case <-shutdown.started:
		}
	}()
	go func() {
		if err := httpSrv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Fatalf("Local desktop bridge stopped: %v", err)
		}
	}()
	if fastOrderSrv != nil {
		go func() {
			if err := fastOrderSrv.Serve(fastLn); err != nil && err != http.ErrServerClosed {
				log.Printf("Fast binary order loopback bridge stopped: %v", err)
			}
		}()
	}

	if cfg.Kind == KindMobile && runtime.GOOS != "windows" {
		<-sigCh
		return
	}

	if !*headlessFlag {
		// Launch native Win32 window + embedded WebView2 controller directly inside this .exe process (just like MT5 terminal64.exe)
		if dc.runNativeWin32Window(localOrigin, string(cfg.Kind), exeDir, sigCh) {
			return
		}
		if runtime.GOOS == "windows" {
			shutdown.reportWebViewStartupFailure(func() {
				fatalStartupError("The terminal could not open its WebView2 profile. Close any previous terminal, check the WebView2 Runtime, and open the terminal again.")
			})
			return
		}
		log.Printf("[%s] Native window unavailable; opening a standalone browser window", cfg.WindowTitle)
		uiCmd := launchStandaloneAppWindow(localOrigin, string(cfg.Kind), exeDir)
		dc.mu.Lock()
		dc.uiCmd = uiCmd
		dc.mu.Unlock()
		if uiCmd != nil {
			startTime := time.Now()
			doneCh := make(chan error, 1)
			go func() {
				doneCh <- uiCmd.Wait()
			}()
			select {
			case <-sigCh:
				_ = uiCmd.Process.Kill()
			case <-doneCh:
				// If browser delegated to an existing process (< 3s), keep loopback server alive until SIGINT/SIGTERM
				if time.Since(startTime) < 3*time.Second {
					<-sigCh
				}
			}
			return
		}
	}

	<-sigCh
}

func (c *DesktopClient) getTargetTCP() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.targetTCPAddr
}

func (c *DesktopClient) getOrDialSession() (*rtx5tcp.MuxSession, error) {
	c.mu.RLock()
	sess := c.activeMux
	c.mu.RUnlock()
	if sess != nil {
		select {
		case <-sess.Done():
		default:
			return sess, nil
		}
	}

	c.dialMu.Lock()
	defer c.dialMu.Unlock()

	c.mu.RLock()
	sess = c.activeMux
	target := c.targetTCPAddr
	generation := c.brokerRouteGeneration
	c.mu.RUnlock()
	if sess != nil {
		select {
		case <-sess.Done():
		default:
			return sess, nil
		}
	}

	tc, err := rtx5tcp.DialTunnel(target, c.cfg.PeerRole, 8*time.Second)
	if err != nil && c.cfg.Kind == KindSuperAdmin {
		for _, fallback := range []string{c.superAdminTCP, "51.195.188.172:9100", "127.0.0.1:9100"} {
			fallback = strings.TrimSpace(fallback)
			if fallback == "" || strings.EqualFold(fallback, target) {
				continue
			}
			if ftc, ferr := rtx5tcp.DialTunnel(fallback, c.cfg.PeerRole, 5*time.Second); ferr == nil {
				tc = ftc
				err = nil
				target = fallback
				c.mu.Lock()
				c.targetTCPAddr = fallback
				c.superAdminTCP = fallback
				c.mu.Unlock()
				break
			}
		}
	}
	if err != nil {
		return nil, err
	}
	newSess := rtx5tcp.NewMuxSession(tc, false, nil, c.handleServerControlFrame)
	c.mu.Lock()
	if c.brokerRouteGeneration != generation {
		c.mu.Unlock()
		_ = newSess.Close()
		return nil, errBrokerRouteChanged
	}
	c.activeMux = newSess
	c.mu.Unlock()

	go func(s *rtx5tcp.MuxSession, addr string) {
		_ = s.ServeLoop()
		c.mu.Lock()
		if c.activeMux == s {
			c.activeMux = nil
		}
		c.mu.Unlock()
	}(newSess, target)

	go c.rebindBinaryAccountSub(newSess)

	return newSess, nil
}

func (c *DesktopClient) backgroundReconnectLoop() {
	firstBoot := true
	lastDirRefresh := time.Now()
	for {
		warmOrderFastLane := c.cfg.Kind == KindTerminal || c.cfg.Kind == KindManager || c.cfg.Kind == KindMobile
		var wg sync.WaitGroup
		if firstBoot && warmOrderFastLane {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, _ = c.getOrDialOrderSession()
			}()
		}

		if sess, err := c.getOrDialSession(); err == nil && sess != nil {
			if rtt, perr := c.activeStrikes.ping(sess, 4*time.Second, activePingFailLimit); perr == nil && rtt > 0 {
				c.mu.Lock()
				c.lastRTTMs = rtt
				if c.avgRTTMs <= 0 {
					c.avgRTTMs = rtt
				} else {
					c.avgRTTMs = c.avgRTTMs*0.7 + rtt*0.3
				}
				c.mu.Unlock()
			}
		}

		if firstBoot && warmOrderFastLane {
			wg.Wait()
			firstBoot = false
		} else if warmOrderFastLane {
			c.mu.RLock()
			actSess := c.activeMux
			c.mu.RUnlock()
			if orderSess, oerr := c.getOrDialOrderSession(); oerr == nil && orderSess != nil && orderSess != actSess {
				_, _ = c.orderStrikes.ping(orderSess, 3*time.Second, orderPingFailLimit)
			}
		}

		if c.cfg.Kind != KindSuperAdmin && time.Since(lastDirRefresh) >= 5*time.Second {
			lastDirRefresh = time.Now()
			go c.refreshBrokerDirectory(false)
		}
		time.Sleep(3 * time.Second)
	}
}

// keepAlivePing is the keep-alive ping; a variable so tests can fail it.
var keepAlivePing = func(s *rtx5tcp.MuxSession, timeout time.Duration) (float64, error) {
	return s.MeasurePingRTT(timeout)
}

// pingOrCloseSession pings s and closes it when the ping write fails or its pong does not arrive within timeout,
// so the existing redial path (getOrDialSession on the next keep-alive turn) runs. A quiet market never closes
// a tunnel: only the ping decides. Close is idempotent.
func pingOrCloseSession(s *rtx5tcp.MuxSession, timeout time.Duration) (float64, error) {
	rtt, err := keepAlivePing(s, timeout)
	if err != nil {
		_ = s.Close()
	}
	return rtt, err
}

// activePingFailLimit / orderPingFailLimit: both activeMux and orderMux close only after 2 consecutive
// failed keep-alive pings, so transient stalls under load never trigger a 1-strike tunnel kill.
const (
	activePingFailLimit = 2
	orderPingFailLimit  = 2
)

// pingStrikes counts consecutive failed keep-alive pings of one session; any successful ping resets it, and the
// count is per session pointer (a redialed session starts at 0).
type pingStrikes struct {
	mu   sync.Mutex
	sess *rtx5tcp.MuxSession
	n    int
}

func (p *pingStrikes) ping(s *rtx5tcp.MuxSession, timeout time.Duration, limit int) (float64, error) {
	rtt, err := keepAlivePing(s, timeout)
	p.mu.Lock()
	if p.sess != s {
		p.sess, p.n = s, 0
	}
	closeNow := false
	if err == nil {
		p.n = 0
	} else if p.n++; p.n >= limit {
		closeNow = true
		p.sess, p.n = nil, 0
	}
	p.mu.Unlock()
	if closeNow {
		_ = s.Close()
	}
	return rtt, err
}

func (c *DesktopClient) resolveBrokerFromCache(brokerID, brokerName, tcpAddr string) (string, string, string) {
	findMatch := func(list []DiscoveredBroker) (DiscoveredBroker, bool) {
		for _, b := range list {
			if brokerID != "" && strings.EqualFold(b.BrokerID, brokerID) {
				return b, true
			}
		}
		for _, b := range list {
			if brokerName != "" && strings.EqualFold(b.BrokerName, brokerName) {
				return b, true
			}
		}
		for _, b := range list {
			if tcpAddr != "" && strings.EqualFold(b.TCPAddr, tcpAddr) {
				return b, true
			}
		}
		return DiscoveredBroker{}, false
	}

	c.mu.RLock()
	list := make([]DiscoveredBroker, len(c.cachedBrokers))
	copy(list, c.cachedBrokers)
	c.mu.RUnlock()

	matched, ok := findMatch(list)
	if !ok && c.cfg.Kind != KindSuperAdmin && c.superAdminTCP != "" && (brokerID != "" || brokerName != "") {
		done := make(chan struct{})
		go func() {
			defer close(done)
			c.refreshBrokerDirectory(false)
		}()
		select {
		case <-done:
		case <-time.After(400 * time.Millisecond):
		}
		c.mu.RLock()
		list = make([]DiscoveredBroker, len(c.cachedBrokers))
		copy(list, c.cachedBrokers)
		c.mu.RUnlock()
		matched, ok = findMatch(list)
	}
	if ok {
		if brokerID == "" {
			brokerID = matched.BrokerID
		}
		if brokerName == "" {
			brokerName = matched.BrokerName
		}
		if tcpAddr == "" {
			tcpAddr = matched.TCPAddr
		}
	}
	if brokerName == "" && brokerID != "" {
		brokerName = brokerID
	}
	return brokerID, brokerName, tcpAddr
}

func (c *DesktopClient) switchBrokerTarget(brokerID, brokerName, tcpAddr string) {
	c.brokerSwitchMu.Lock()
	defer c.brokerSwitchMu.Unlock()
	brokerID, brokerName, tcpAddr = c.resolveBrokerFromCache(brokerID, brokerName, tcpAddr)
	c.setBrokerTarget(brokerID, brokerName, tcpAddr)
}

// setBrokerTarget is serialized with the acknowledgement by brokerSwitchMu.
func (c *DesktopClient) setBrokerTarget(brokerID, brokerName, tcpAddr string) {
	c.mu.Lock()
	if tcpAddr != "" {
		c.targetTCPAddr = tcpAddr
	}
	if brokerID != "" {
		c.activeBrokerID = brokerID
	}
	if brokerName != "" {
		c.activeBrokerName = brokerName
	}
	c.brokerRouteGeneration++
	c.orderFastLaneUnsupported.Store(false)
	c.setCachedOrderAuthToken("")
	clientBinaryAccountSubs.Delete(c)
	old := c.activeMux
	c.activeMux = nil
	oldOrder := c.orderMux
	c.orderMux = nil
	c.mu.Unlock()

	if old != nil {
		_ = old.Close()
	}
	if oldOrder != nil && oldOrder != old {
		_ = oldOrder.Close()
	}
	if c.binHub != nil {
		c.binHub.clearCache()
	}
	c.persistClientConfig()
	dialDone := make(chan struct{})
	go func() {
		defer close(dialDone)
		if c.cfg.Kind == KindTerminal || c.cfg.Kind == KindManager || c.cfg.Kind == KindMobile {
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				_, _ = c.getOrDialSession()
			}()
			go func() {
				defer wg.Done()
				_, _ = c.getOrDialOrderSession()
			}()
			wg.Wait()
		} else {
			_, _ = c.getOrDialSession()
		}
	}()
	select {
	case <-dialDone:
	case <-time.After(300 * time.Millisecond):
	}
}

func (c *DesktopClient) persistClientConfig() {
	baseDir := strings.TrimSpace(c.dataDir)
	if baseDir == "" {
		exePath, err := os.Executable()
		if err != nil {
			return
		}
		baseDir = filepath.Dir(exePath)
	}
	cfgFilePath := filepath.Join(baseDir, "client-config.json")
	c.mu.RLock()
	doc := map[string]string{
		"server_tcp":     c.targetTCPAddr,
		"superadmin_tcp": c.superAdminTCP,
		"broker_id":      c.activeBrokerID,
		"broker_name":    c.activeBrokerName,
		"ota_channel":    normalizeOTAChannel(c.otaChannel),
		"protocol":       "RTX5-BINARY-TCP-V2",
		"magic_hex":      "52545805",
	}
	c.mu.RUnlock()
	if raw, merr := json.MarshalIndent(doc, "", "    "); merr == nil {
		_ = os.WriteFile(cfgFilePath, raw, 0644)
	}
}

func (c *DesktopClient) maybeRefreshBrokerDirectoryOnRequest() {
	if c.cfg.Kind == KindSuperAdmin {
		return
	}
	c.mu.RLock()
	count := len(c.cachedBrokers)
	age := time.Since(c.cachedBrokersAt)
	c.mu.RUnlock()

	needFastRefresh := count <= 1 && age > 2*time.Second
	needStaleRefresh := age > 3*time.Second
	if !needFastRefresh && !needStaleRefresh {
		return
	}
	waitTimeout := 450 * time.Millisecond
	if count == 0 {
		waitTimeout = 1600 * time.Millisecond
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.refreshBrokerDirectory(false)
	}()
	select {
	case <-done:
	case <-time.After(waitTimeout):
	}
}

// querySuperAdminBrokerDirectory dials SuperAdmin (:9100) over Encrypted Binary TCP (RoleDiscoveryProbe)
// and fetches the live directory of active licensed Brokers (FrameBrokerDirectoryReq -> FrameBrokerDirectoryResp).
func (c *DesktopClient) querySuperAdminBrokerDirectory() ([]DiscoveredBroker, error) {
	c.mu.RLock()
	saAddr := strings.TrimSpace(c.superAdminTCP)
	targetAddr := strings.TrimSpace(c.targetTCPAddr)
	c.mu.RUnlock()

	var candidates []string
	addCandidate := func(addr string) {
		addr = strings.TrimSpace(addr)
		if addr == "" {
			return
		}
		for _, existing := range candidates {
			if strings.EqualFold(existing, addr) {
				return
			}
		}
		candidates = append(candidates, addr)
	}
	addCandidate(saAddr)
	if host, _, err := net.SplitHostPort(targetAddr); err == nil && host != "" {
		addCandidate(net.JoinHostPort(host, "9100"))
	}
	addCandidate("51.195.188.172:9100")
	addCandidate("127.0.0.1:9100")

	var lastErr error
	for _, cand := range candidates {
		tc, err := rtx5tcp.DialTunnel(cand, rtx5tcp.RoleDiscoveryProbe, 1200*time.Millisecond)
		if err != nil {
			lastErr = err
			continue
		}
		if err := tc.WriteMuxFrame(rtx5tcp.FrameBrokerDirectoryReq, 1, rtx5tcp.FlagFIN, []byte("{}")); err != nil {
			_ = tc.Close()
			lastErr = err
			continue
		}
		ft, _, _, payload, err := tc.ReadMuxFrame()
		_ = tc.Close()
		if err != nil || ft != rtx5tcp.FrameBrokerDirectoryResp {
			lastErr = fmt.Errorf("unexpected discovery frame %d: %v", ft, err)
			continue
		}
		var list []DiscoveredBroker
		if err := json.Unmarshal(payload, &list); err != nil {
			lastErr = err
			continue
		}
		if len(list) > 0 {
			cp := make([]DiscoveredBroker, len(list))
			copy(cp, list)
			c.mu.Lock()
			c.cachedBrokers = cp
			c.cachedBrokersAt = time.Now()
			c.superAdminTCP = cand
			c.mu.Unlock()
			return list, nil
		}
	}
	if lastErr != nil {
		return nil, lastErr
	}
	return nil, fmt.Errorf("no superadmin broker directory reachable")
}

func (c *DesktopClient) refreshBrokerDirectory(initial bool) {
	if c.cfg.Kind == KindSuperAdmin {
		return
	}
	c.dirRefreshMu.Lock()
	defer c.dirRefreshMu.Unlock()
	list, err := c.querySuperAdminBrokerDirectory()
	if err != nil || len(list) == 0 {
		return
	}
	go c.warmBrokerDirectoryLogos(list)
	if !initial {
		return
	}
	c.mu.Lock()
	matched := false
	for _, b := range list {
		if strings.EqualFold(b.BrokerID, c.activeBrokerID) {
			matched = true
			if c.activeBrokerName == "" {
				c.activeBrokerName = b.BrokerName
			}
			break
		}
	}
	// The built-in default broker (or a saved one) is only a starting point. When SuperAdmin's
	// directory does not list it, move to the first online listed broker so the login page
	// shows real brokers instead of a stale default.
	var pick *DiscoveredBroker
	if !matched {
		pick = &list[0]
		for i := range list {
			if list[i].Online {
				pick = &list[i]
				break
			}
		}
	}
	c.mu.Unlock()
	if pick != nil && !c.requiresBrokerRouteGeneration() {
		go c.switchBrokerTarget(pick.BrokerID, pick.BrokerName, pick.TCPAddr)
	}
}

func (c *DesktopClient) getCachedBrokerDirectory() []DiscoveredBroker {
	c.mu.RLock()
	if len(c.cachedBrokers) > 0 {
		out := make([]DiscoveredBroker, len(c.cachedBrokers))
		copy(out, c.cachedBrokers)
		c.mu.RUnlock()
		return out
	}
	curID := c.activeBrokerID
	curName := c.activeBrokerName
	curTCP := c.targetTCPAddr
	c.mu.RUnlock()
	if curID == "" {
		curID = "fxtrust-tcp"
	}
	if curName == "" {
		curName = "FXTrust-TCP-Live"
	}
	return []DiscoveredBroker{{
		BrokerID:   curID,
		BrokerName: curName,
		TCPAddr:    curTCP,
		Plan:       "Enterprise",
		Online:     true,
	}}
}

func (c *DesktopClient) getFastOrderWSURL() string {
	return strings.Replace(c.localOrigin, "http://", "ws://", 1) + "/__rtx5_binary_order_ws"
}

func (c *DesktopClient) requestOrigin(r *http.Request) (httpOrigin, wsOrigin, hostOnly string, port int) {
	if r == nil || strings.TrimSpace(r.Host) == "" {
		return c.localOrigin, strings.Replace(c.localOrigin, "http://", "ws://", 1), c.localHost, c.localPort
	}
	scheme := "http"
	wsScheme := "ws"
	if r.TLS != nil || strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https") {
		scheme = "https"
		wsScheme = "wss"
	}
	hostHeader := strings.TrimSpace(r.Host)
	h, pStr, err := net.SplitHostPort(hostHeader)
	if err != nil {
		h = hostHeader
		port = c.localPort
	} else {
		if pNum, perr := strconv.Atoi(pStr); perr == nil && pNum > 0 {
			port = pNum
		} else {
			port = c.localPort
		}
	}
	if h == "" {
		h = c.localHost
	}
	return scheme + "://" + hostHeader, wsScheme + "://" + hostHeader, h, port
}

func (c *DesktopClient) serveFastOrderHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/__rtx5_binary_order_ws":
		c.serveLocalBinaryOrderWS(w, r)
	case "/__rtx5_binary_account_sub":
		c.serveLocalBinaryAccountSub(w, r)
	case "/__rtx5_binary_order":
		c.serveLocalBinaryOrder(w, r)
	default:
		c.serveLocalBinaryOrder(w, r)
	}
}

func (c *DesktopClient) serveHTTP(w http.ResponseWriter, r *http.Request) {
	rawReqPath := requestEscapedPath(r)
	p, ok := normalizeDesktopRoutePath(rawReqPath)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "invalid request path",
		})
		return
	}
	if c.cfg.Kind != KindSuperAdmin && isBlockedBrokerLicensePath(strings.ToLower(p)) {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "license route is forbidden",
		})
		return
	}

	// 1. Injected Desktop Client Helper Scripts, Native Binary Market Stream & Diagnostics
	switch p {
	case "/__rtx5_binary_stream":
		c.serveLocalBinaryMarketStream(w, r)
		return

	case "/__rtx5_binary_order_ws":
		c.serveLocalBinaryOrderWS(w, r)
		return

	case "/__rtx5_binary_order":
		c.serveLocalBinaryOrder(w, r)
		return

	case "/__rtx5_binary_account_sub":
		c.serveLocalBinaryAccountSub(w, r)
		return

	case "/tcp-security-drawer.js":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		_, _ = w.Write(securityDrawerJS)
		return

	case "/rtx5-tcp-toolbar.js":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		_, _ = w.Write(tcpToolbarJS)
		return

	case "/api/tcp-client/status":
		c.mu.RLock()
		sess := c.activeMux
		target := c.targetTCPAddr
		generation := c.brokerRouteGeneration
		bid := c.activeBrokerID
		bnm := c.activeBrokerName
		rttMs := c.lastRTTMs
		avgRttMs := c.avgRTTMs
		c.mu.RUnlock()
		connected := false
		if sess != nil {
			select {
			case <-sess.Done():
			default:
				connected = true
				if rttMs <= 0 {
					rttMs = sess.LastRTTMs()
				}
			}
		}
		dllSHA := ""
		if c.guard != nil {
			dllSHA = c.guard.DLLSHA256()
		}
		hwidPref := c.hwidHex
		if len(hwidPref) > 16 {
			hwidPref = hwidPref[:16]
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"app":               c.cfg.Kind,
			"connected":         connected,
			"magic":             "RTX\\x05 (0x52 0x54 0x58 0x05)",
			"cipher":            "X25519 + HKDF-SHA256 + AES-256-GCM",
			"target_tcp":        target,
			"fast_order_origin": c.fastOrderOrigin,
			"fast_order_ws_url": c.getFastOrderWSURL(),
			"broker_id":         bid,
			"broker_name":       bnm,
			"route_generation":  strconv.FormatUint(generation, 10),
			"rtt_ms":            rttMs,
			"avg_rtt_ms":        avgRttMs,
			"dll_verified":      true,
			"dll_sha256":        dllSHA,
			"hwid_prefix":       hwidPref,
			"ota":               c.getOTAStatusSnapshot(),
		})
		return

	case "/api/tcp-client/ota-check":
		if !c.authorizeDesktopBridgeRequest(w, r) {
			return
		}
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return
		}
		err := c.checkAndApplyOTA()
		snap := c.getOTAStatusSnapshot()
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error(), "ota": snap})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "ota": snap})
		return

	case "/api/tcp-client/ota-channel":
		if !c.authorizeDesktopBridgeRequest(w, r) {
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "method not allowed"})
			return
		}
		if r.Method == http.MethodPost {
			r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
			var req struct {
				Channel string `json:"channel"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid payload"})
				return
			}
			ch := normalizeOTAChannel(req.Channel)
			c.mu.Lock()
			c.otaChannel = ch
			c.mu.Unlock()
			if c.ota != nil {
				c.ota.mu.Lock()
				c.ota.channel = ch
				c.ota.mu.Unlock()
			}
			c.persistClientConfig()
			go func() {
				_ = c.checkAndApplyOTA()
			}()
		}
		snap := c.getOTAStatusSnapshot()
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"channel": snap.Channel,
			"ota":     snap,
		})
		return

	case "/api/tcp-client/ota-ack-ui":
		if !c.authorizeDesktopBridgeRequest(w, r) {
			return
		}
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return
		}
		if c.ota != nil {
			c.ota.mu.Lock()
			c.ota.uiReloadReady = false
			c.ota.mu.Unlock()
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return

	case "/api/tcp-client/save-file":
		if !c.authorizeDesktopBridgeRequest(w, r) {
			return
		}
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		var req struct {
			Filename string `json:"filename"`
			Content  string `json:"content"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Content == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid payload"})
			return
		}
		fname, ferr := sanitizeDesktopSaveFilename(req.Filename)
		if ferr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": ferr.Error()})
			return
		}
		var savedPaths []string
		if exePath, eerr := os.Executable(); eerr == nil {
			exeDir := filepath.Dir(exePath)
			var p1 string
			if resolved, serr := resolveSafeDataPath(exeDir, fname); serr == nil {
				if os.WriteFile(resolved, []byte(req.Content), 0644) == nil {
					p1 = resolved
					savedPaths = append(savedPaths, p1)
				}
			}
			if p2, serr := resolveSafeDataPath(exeDir, "broker.lic"); serr == nil && p2 != p1 {
				if os.WriteFile(p2, []byte(req.Content), 0644) == nil {
					savedPaths = append(savedPaths, p2)
				}
			}
		}
		if userHome, herr := os.UserHomeDir(); herr == nil && userHome != "" {
			dlDir := filepath.Join(userHome, "Downloads")
			_ = os.MkdirAll(dlDir, 0755)
			var p3 string
			if resolved, serr := resolveSafeDataPath(dlDir, fname); serr == nil {
				if os.WriteFile(resolved, []byte(req.Content), 0644) == nil {
					p3 = resolved
					savedPaths = append(savedPaths, p3)
				}
			}
			if p4, serr := resolveSafeDataPath(dlDir, "broker.lic"); serr == nil && p4 != p3 {
				if os.WriteFile(p4, []byte(req.Content), 0644) == nil {
					savedPaths = append(savedPaths, p4)
				}
			}
		}
		if len(savedPaths) == 0 {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "failed to write file"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "saved_paths": savedPaths})
		return

	case "/api/tcp-client/ota-restart":
		if !c.authorizeDesktopBridgeRequest(w, r) {
			return
		}
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return
		}
		c.acknowledgeOTARestart(w, c.restartIntoUpdatedExe)
		return

	case "/api/tcp-client/brokers":
		c.maybeRefreshBrokerDirectoryOnRequest()
		writeJSON(w, http.StatusOK, c.getCachedBrokerDirectory())
		return

	case "/api/tcp-client/switch-broker":
		if !c.authorizeDesktopBridgeRequest(w, r) {
			return
		}
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		var req struct {
			BrokerID   string `json:"broker_id"`
			ID         string `json:"id"`
			BrokerName string `json:"broker_name"`
			Name       string `json:"name"`
			Server     string `json:"server"`
			TCPAddr    string `json:"tcp_addr"`
			TargetTCP  string `json:"target_tcp"`
			ServerTCP  string `json:"server_tcp"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid payload"})
			return
		}
		bid := strings.TrimSpace(req.BrokerID)
		if bid == "" {
			bid = strings.TrimSpace(req.ID)
		}
		bnm := strings.TrimSpace(req.BrokerName)
		if bnm == "" {
			bnm = strings.TrimSpace(req.Name)
		}
		if bnm == "" {
			bnm = strings.TrimSpace(req.Server)
		}
		tAddr := strings.TrimSpace(req.TCPAddr)
		if tAddr == "" {
			tAddr = strings.TrimSpace(req.TargetTCP)
		}
		if tAddr == "" {
			tAddr = strings.TrimSpace(req.ServerTCP)
		}
		c.brokerSwitchMu.Lock()
		defer c.brokerSwitchMu.Unlock()
		if c.requiresBrokerRouteGeneration() {
			route, ok := c.brokerRouteForRequest(r)
			if !ok || r.Context().Err() != nil || !c.isTrustedBrokerRoute(route, bid, tAddr) {
				rejectBrokerRoute(w)
				return
			}
			if bid != route.brokerID || tAddr != route.tcp {
				c.setBrokerTarget(bid, bnm, tAddr)
			}
		} else {
			bid, bnm, tAddr = c.resolveBrokerFromCache(bid, bnm, tAddr)
			c.setBrokerTarget(bid, bnm, tAddr)
		}
		c.mu.RLock()
		activeID := c.activeBrokerID
		activeName := c.activeBrokerName
		activeTCP := c.targetTCPAddr
		generation := c.brokerRouteGeneration
		c.mu.RUnlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":               true,
			"broker_id":        activeID,
			"broker_name":      activeName,
			"tcp_addr":         activeTCP,
			"target_tcp":       activeTCP,
			"route_generation": strconv.FormatUint(generation, 10),
		})
		return

	case "/api/tcp-client/quit":
		if !c.authorizeDesktopBridgeRequest(w, r) {
			return
		}
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		go func() {
			time.Sleep(100 * time.Millisecond)
			c.mu.RLock()
			cmd := c.uiCmd
			c.mu.RUnlock()
			if cmd != nil && cmd.Process != nil {
				_ = cmd.Process.Kill()
			}
			os.Exit(0)
		}()
		return

	default:
		if strings.HasPrefix(p, "/api/tcp-client/window/") ||
			p == "/api/tcp-client/startup-ready" ||
			strings.HasPrefix(p, "/api/tcp-client/shell/") {
			if c.handleDesktopBridgeEndpoint(w, r, p) {
				return
			}
		}
		if strings.HasPrefix(p, "/api/tcp-client/") {
			writeJSON(w, http.StatusNotFound, map[string]any{
				"ok":    false,
				"error": "unknown desktop bridge endpoint",
			})
			return
		}
	}

	// 2. Dynamic /runtime-config.js for Broker Desktop Clients (Admin, Manager, Terminal)
	if c.cfg.Kind != KindSuperAdmin && p == "/runtime-config.js" {
		c.serveBrokerRuntimeConfigJS(w)
		return
	}

	// 3. Broker Directory Discovery, Direct TCP Health Check & Dynamic Broker Logo Endpoints for Terminal / Admin / Manager
	if c.cfg.Kind != KindSuperAdmin && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		normP := strings.TrimPrefix(p, "/ext-api")
		if brokerID, ok := extractBrokerLogoID(normP); ok {
			c.serveDynamicBrokerLogo(w, r, brokerID)
			return
		}
	}
	if c.cfg.Kind != KindSuperAdmin && r.Method == http.MethodGet {
		normP := strings.TrimPrefix(p, "/ext-api")
		if normP == "/health" {
			if c.requiresBrokerRouteGeneration() && r.Header.Get(expectedTCPHeader) != "" {
				c.serveSelectedBrokerHealth(w, r)
				return
			}
			if sess, err := c.getOrDialSession(); err == nil && sess != nil {
				c.mu.RLock()
				bid := c.activeBrokerID
				bnm := c.activeBrokerName
				tAddr := c.targetTCPAddr
				c.mu.RUnlock()
				writeJSON(w, http.StatusOK, map[string]any{
					"status":        "ok",
					"tcp_connected": true,
					"broker_id":     bid,
					"broker_name":   bnm,
					"target_tcp":    tAddr,
				})
				return
			}
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{
				"status":        "offline",
				"tcp_connected": false,
			})
			return
		}
		if normP == "/api/v2/broker/servers" || normP == "/api/v1/broker/servers" {
			c.maybeRefreshBrokerDirectoryOnRequest()
			c.serveBrokerDirectoryPayload(w, r, true)
			return
		}
		if normP == "/api/v2/brokers" || normP == "/api/v1/brokers" {
			c.maybeRefreshBrokerDirectoryOnRequest()
			c.serveBrokerDirectoryPayload(w, r, false)
			return
		}
	}

	// 4. Route API, SSE & WebSocket traffic over Multiplexed Encrypted Binary TCP!
	if c.cfg.Kind == KindSuperAdmin {
		if svc, rewritten, ok := classifySuperAdminRoute(r); ok {
			c.proxyOverBinaryTCP(w, r, svc, rewritten)
			return
		}
	} else {
		if svc, rewritten, ok := classifyBrokerRoute(c.cfg.Kind, r); ok {
			c.proxyOverBinaryTCP(w, r, svc, rewritten)
			return
		}
	}

	// 5. Serve Embedded React 19 Static Assets & SPA index.html
	c.serveEmbeddedSPA(w, r)
}

func (c *DesktopClient) serveBrokerRuntimeConfigJS(w http.ResponseWriter) {
	c.mu.RLock()
	bid := c.activeBrokerID
	bnm := c.activeBrokerName
	target := c.targetTCPAddr
	generation := c.brokerRouteGeneration
	c.mu.RUnlock()
	if bid == "" {
		bid = "fxtrust-tcp"
	}
	if bnm == "" {
		bnm = "FXTrust-TCP-Live"
	}
	displayServer := bnm
	if target != "" {
		displayServer = fmt.Sprintf("%s (%s)", bnm, target)
	}
	wsOrigin := strings.Replace(c.localOrigin, "http://", "ws://", 1)

	fastOrderURL := c.fastOrderOrigin + "/__rtx5_binary_order"
	if c.fastOrderOrigin == "" {
		fastOrderURL = c.localOrigin + "/__rtx5_binary_order"
	}
	fastOrderWSURL := c.getFastOrderWSURL()

	otaSnap := c.getOTAStatusSnapshot()
	appVersion := strings.TrimSpace(otaSnap.Version)
	if appVersion == "" || strings.EqualFold(appVersion, "dev") {
		appVersion = "1.0.0"
	}
	platform := "linux"
	switch runtime.GOOS {
	case "windows":
		platform = "win32"
	case "darwin":
		platform = "darwin"
	}

	cfgMap := map[string]any{
		"CONFIG_SOURCE":             "runtime",
		"BACKEND_TARGET":            "desktop",
		"BACKEND_MODE":              "desktop",
		"LOCAL_BACKEND":             "true",
		"APP_VERSION":               appVersion,
		"API_HOST":                  c.localOrigin,
		"API_URL":                   c.localOrigin,
		"API_HOST_EXT":              c.localOrigin,
		"BINARY_ORDER_URL":          fastOrderURL,
		"BINARY_ORDER_WS_URL":       fastOrderWSURL,
		"WS_HOST":                   wsOrigin,
		"WS_URL":                    wsOrigin,
		"DISCOVERY_BASE_URL":        c.localOrigin,
		"BROKER_DISCOVERY_URL":      c.localOrigin,
		"SHARED_DISCOVERY_BASE_URL": c.localOrigin,
		"BROKER_ALLOWED_ORIGINS":    c.localOrigin,
		"BROKER_ID":                 bid,
		"FEED_BROKER_ID":            bid,
		"BROKER_NAME":               bnm,
		"DEFAULT_MT5_SERVER":        bnm,
		"TCP_SERVER_ADDR":           target,
		"TCP_ROUTE_GENERATION":      strconv.FormatUint(generation, 10),
		"TCP_ROUTE_BOUND":           c.requiresBrokerRouteGeneration(),
		"DISPLAY_SERVER":            displayServer,
		"PUBLIC_MARKET_API":         "gateway-v2",
		"USE_DEV_PROXY":             "false",
		"ENABLE_BAR_REPLAY":         true,
		"ENABLE_REPLAY_TRADING":     true,
	}
	b, _ := json.Marshal(cfgMap)
	verJSON, _ := json.Marshal(appVersion)
	platJSON, _ := json.Marshal(platform)
	tokJSON, _ := json.Marshal(c.ensureBridgeCSRFToken())

	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	js := fmt.Sprintf(
		"(function(){var cfg=%s,ver=%s,plat=%s,tok=%s;window.__RTX5_RUNTIME_CONFIG__=cfg;window.__RTX_RUNTIME_CONFIG__=cfg;window.RUNTIME_CONFIG=cfg;window.__RUNTIME_CONFIG__=cfg;"+
			"if(typeof window.fetch==='function'){var origFetch=window.fetch.bind(window);window.fetch=function(input,init){try{var rawU=typeof input==='string'?input:(input&&input.url)||'';var parsed=new URL(rawU,window.location.origin);if(parsed.origin===window.location.origin&&parsed.pathname.indexOf('/api/tcp-client/')===0){init=Object.assign({},init);var hdrs=new Headers((typeof input!=='string'&&input&&input.headers)?input.headers:undefined);if(init.headers){new Headers(init.headers).forEach(function(v,k){hdrs.set(k,v);});}hdrs.set('X-RTX5-Bridge-Token',tok);if(String(init.method||(input&&input.method)||'GET').toUpperCase()==='POST'&&!hdrs.has('Content-Type')){hdrs.set('Content-Type','application/json');}init.headers=hdrs;}}catch(_){}return origFetch(input,init);};}"+
			"var q=function(){try{fetch('/api/tcp-client/quit',{method:'POST',headers:{'Content-Type':'application/json','X-RTX5-Bridge-Token':tok},body:'{}',keepalive:true}).catch(function(){});}catch(_){}try{window.close();}catch(_){}};"+
			"var post=function(u){try{return fetch(u,{method:'POST',headers:{'Content-Type':'application/json','X-RTX5-Bridge-Token':tok},body:'{}',keepalive:true}).catch(function(){});}catch(_){return Promise.resolve();}};"+
			"var postJSON=function(u,d){return fetch(u,{method:'POST',headers:{'Content-Type':'application/json','X-RTX5-Bridge-Token':tok},body:JSON.stringify(d||{})}).then(function(r){return r.json().catch(function(){return {};});});};"+
			"var maxCbs=new Set(),maxState=null,maxTimer=null;"+
			"var setMax=function(v){var m=Boolean(v);if(maxState!==m){maxState=m;maxCbs.forEach(function(cb){try{cb(m);}catch(_){}});}};"+
			"var pollMax=function(){return fetch('/api/tcp-client/window/state',{headers:{'X-RTX5-Bridge-Token':tok}}).then(function(r){return r.json();}).then(function(d){var m=Boolean(d&&d.maximized);setMax(m);return m;}).catch(function(){return false;});};"+
			"var ipcMap={};"+
			"var updCbs=new Set();"+
			"var emitUpd=function(p){updCbs.forEach(function(cb){try{cb(p);}catch(_){}});};"+
			"var runUpdCheck=function(){emitUpd({status:'checking',percent:0,message:'Checking for updates...'});return fetch('/api/tcp-client/ota-check',{method:'POST',headers:{'Content-Type':'application/json','X-RTX5-Bridge-Token':tok},body:'{}'}).then(function(r){return r.json();}).then(function(d){var ota=d&&d.ota;if(ota&&(ota.exe_restart_ready||ota.ui_reload_ready)){var v=ota.version||ver;emitUpd({status:'downloaded',percent:100,message:'Update ready',version:v});return {ok:true,version:v};}if(!d||!d.ok){var msg=String((d&&d.error)||'Update check failed');emitUpd({status:'error',percent:0,message:msg});return {ok:false,error:msg};}if(ota&&ota.up_to_date===false){var v=ota.version||ver;emitUpd({status:'available',percent:0,message:'Update available',version:v});return {ok:true,version:v};}var v=(ota&&ota.version)||ver;emitUpd({status:'not-available',percent:100,message:'Your application is up to date',version:v});return {ok:true,version:v};}).catch(function(e){var msg=String((e&&e.message)||'Update check failed');emitUpd({status:'error',percent:0,message:msg});return {ok:false,error:msg};});};"+
			"window.rtx5DesktopQuit=q;"+
			"window.rtx5Electron=Object.assign({},window.rtx5Electron,{isDesktop:true,platform:plat,quit:q});"+
			"window.electronAPI=Object.assign({},window.electronAPI,{isDesktop:true,platform:plat,quit:q});"+
			"window.electron=Object.assign({},window.electron,{"+
			"appVersion:ver,isPackaged:true,app:{quit:q},"+
			"startupReady:function(){post('/api/tcp-client/startup-ready');},"+
			"window:{"+
			"nativeFrame:true,"+
			"minimize:function(){post('/api/tcp-client/window/minimize');},"+
			"maximize:function(){postJSON('/api/tcp-client/window/maximize',{}).then(function(d){if(d&&typeof d.maximized==='boolean'){setMax(d.maximized);}}).catch(function(){});},"+
			"close:function(){post('/api/tcp-client/window/close');},"+
			"isMaximized:pollMax,"+
			"setTitle:function(t){var s=String(t||'');postJSON('/api/tcp-client/window/title',{title:s}).catch(function(){});try{document.title=s;}catch(_){}},"+
			"onMaximizeChange:function(cb){if(typeof cb==='function'){maxCbs.add(cb);if(!maxTimer){pollMax();maxTimer=setInterval(pollMax,1000);}}return function(){maxCbs.delete(cb);if(maxCbs.size===0&&maxTimer){clearInterval(maxTimer);maxTimer=null;}};}"+
			"},"+
			"shell:{"+
			"openDataFolder:function(){return postJSON('/api/tcp-client/shell/open-data-folder',{}).then(function(d){return (d&&d.ok)?'':String((d&&d.error)||'Failed to open data folder');}).catch(function(e){return String((e&&e.message)||'Failed to open data folder');});},"+
			"openPath:function(targetPath){return postJSON('/api/tcp-client/shell/open-path',{path:String(targetPath||'')}).then(function(d){return (d&&d.ok)?'':String((d&&d.error)||'Failed to open path');}).catch(function(e){return String((e&&e.message)||'Failed to open path');});},"+
			"openExternal:function(u){return fetch('/api/tcp-client/shell/open-external',{method:'POST',headers:{'Content-Type':'application/json','X-RTX5-Bridge-Token':tok},body:JSON.stringify({url:String(u||'')})}).then(function(r){return r.json().catch(function(){return {};}).then(function(d){if(!r.ok||(d&&d.ok===false)){throw new Error((d&&d.error)||'openExternal failed');}});});}"+
			"},"+
			"ipcRenderer:{"+
			"send:function(ch,d){var ls=ipcMap[ch];if(ls)ls.forEach(function(fn){try{fn(d);}catch(_){}});},"+
			"on:function(ch,fn){if(!ipcMap[ch])ipcMap[ch]=new Set();ipcMap[ch].add(fn);},"+
			"removeListener:function(ch,fn){if(ipcMap[ch])ipcMap[ch].delete(fn);}"+
			"},"+
			"updater:{"+
			"isSupported:true,"+
			"onStatus:function(cb){if(typeof cb==='function')updCbs.add(cb);return function(){updCbs.delete(cb);};},"+
			"checkForUpdates:runUpdCheck,"+
			"downloadNow:runUpdCheck,"+
			"installNow:function(){fetch('/api/tcp-client/status').then(function(r){return r.json();}).then(function(d){if(d&&d.ota&&d.ota.exe_restart_ready){return fetch('/api/tcp-client/ota-restart',{method:'POST',headers:{'Content-Type':'application/json','X-RTX5-Bridge-Token':tok},body:'{}',keepalive:true});}return fetch('/api/tcp-client/ota-ack-ui',{method:'POST',headers:{'Content-Type':'application/json','X-RTX5-Bridge-Token':tok},body:'{}'}).then(function(){window.location.reload();});}).catch(function(){});}"+
			"}"+
			"});"+
			"})();\n",
		string(b),
		string(verJSON),
		string(platJSON),
		string(tokJSON),
	)
	_, _ = w.Write([]byte(js))
}

func (c *DesktopClient) serveBrokerDirectoryPayload(w http.ResponseWriter, r *http.Request, asArray bool) {
	wsOrigin := strings.Replace(c.localOrigin, "http://", "ws://", 1)
	list := c.getCachedBrokerDirectory()

	c.mu.RLock()
	curTCP := c.targetTCPAddr
	c.mu.RUnlock()

	items := make([]map[string]any, 0, len(list))
	for _, b := range list {
		tcpAddr := b.TCPAddr
		if tcpAddr == "" {
			tcpAddr = curTCP
		}
		displayServer := b.BrokerName
		regionLabel := "Binary TCP"
		if tcpAddr != "" {
			displayServer = fmt.Sprintf("%s (%s)", b.BrokerName, tcpAddr)
			regionLabel = fmt.Sprintf("TCP %s", tcpAddr)
		}
		logoURL := ""
		logoVersion := ""
		if bid := strings.TrimSpace(b.BrokerID); bid != "" {
			logoVersion = c.getOrRefreshBrokerLogoVersion(r.Context(), bid, b.LogoVersion, b.LogoUpdatedAt)
			logoURL = c.localOrigin + "/api/v1/brokers/" + url.PathEscape(bid) + "/logo"
			if logoVersion != "" {
				logoURL += "?v=" + url.QueryEscape(logoVersion)
			}
		} else {
			switch c.cfg.Kind {
			case KindTerminal, KindMobile:
				logoURL = c.localOrigin + "/brand/terminal-icon.png"
			case KindManager:
				logoURL = c.localOrigin + "/rtx5-logo.png"
			case KindAdmin:
				logoURL = c.localOrigin + "/admin-symbol.png"
			}
		}
		item := map[string]any{
			"id":                    b.BrokerID,
			"broker_id":             b.BrokerID,
			"broker_name":           b.BrokerName,
			"name":                  b.BrokerName,
			"server":                b.BrokerName,
			"server_name":           displayServer,
			"display_server":        displayServer,
			"server_display":        displayServer,
			"display_server_name":   displayServer,
			"logo_url":              logoURL,
			"server_ip":             c.localHost,
			"server_port":           c.localPort,
			"protocol":              "http",
			"server_url":            c.localOrigin,
			"backend_url":           c.localOrigin,
			"market_api_url":        c.localOrigin,
			"API_HOST":              c.localOrigin,
			"API_HOST_EXT":          c.localOrigin,
			"ws_url":                wsOrigin + "/ws/v2",
			"trade_ws_url":          wsOrigin + "/ws/v2",
			"trade_wss_url":         wsOrigin + "/ws/v2",
			"feed_url":              wsOrigin + "/ws/feed",
			"feed_ws_url":           wsOrigin + "/ws/feed",
			"feed_wss_url":          wsOrigin + "/ws/feed",
			"feed_status_url":       c.localOrigin + "/ws/feed/status",
			"feed_status_https_url": c.localOrigin + "/ws/feed/status",
			"services_domain":       fmt.Sprintf("%s:%d", c.localHost, c.localPort),
			"config_version":        1,
			"schema_version":        2,
			"region":                regionLabel,
			"tcp_addr":              tcpAddr,
			"status":                "active",
			"active":                true,
			"enabled":               true,
			"created_at":            1700000000,
		}
		if logoVersion != "" {
			item["logo_version"] = logoVersion
		}
		items = append(items, item)
	}

	w.Header().Set("Cache-Control", "no-store")
	if asArray {
		writeJSON(w, http.StatusOK, items)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"brokers": items,
		"servers": items,
		"data":    items,
		"count":   len(items),
	})
}

func (c *DesktopClient) proxyOverBinaryTCP(w http.ResponseWriter, r *http.Request, targetService string, rewrittenPath string) {
	login := c.requiresBrokerRouteGeneration() && r.Method == http.MethodPost &&
		(rewrittenPath == "/api/v2/auth/login" || rewrittenPath == "/api/login" || rewrittenPath == "/auth/login")
	registration := c.requiresBrokerRouteGeneration() && r.Method == http.MethodPost &&
		(strings.HasSuffix(rewrittenPath, "/auth/register") || rewrittenPath == "/api/v1/public/demo-account")
	bound := c.requiresBrokerRouteGeneration() && (login || registration || isCredentialBearingRequest(r, rewrittenPath))
	route := nativeBrokerRoute{}
	if bound {
		var ok bool
		route, ok = c.brokerRouteForRequest(r)
		if !ok {
			rejectBrokerRoute(w)
			return
		}
	}

	var isolatedTCP string
	if login {
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
		var payload struct {
			BrokerID string `json:"broker_id"`
		}
		if err != nil || json.Unmarshal(body, &payload) != nil || strings.TrimSpace(payload.BrokerID) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"code": "BROKER_SCOPE_UNAVAILABLE"})
			return
		}
		brokerID := strings.TrimSpace(payload.BrokerID)
		expectedTCP := r.Header.Get(expectedTCPHeader)
		if !c.isTrustedBrokerRoute(route, brokerID, expectedTCP) {
			rejectBrokerRoute(w)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		if route.brokerID != brokerID || route.tcp != expectedTCP {
			if len(r.Header.Values("Authorization")) != 0 {
				rejectBrokerRoute(w)
				return
			}
			isolatedTCP = expectedTCP
		}
	}
	if registration {
		brokerID := r.Header.Get(expectedBrokerHeader)
		expectedTCP := r.Header.Get(expectedTCPHeader)
		if !c.isTrustedBrokerRoute(route, brokerID, expectedTCP) {
			rejectBrokerRoute(w)
			return
		}
		if route.brokerID != brokerID || route.tcp != expectedTCP {
			if len(r.Header.Values("Authorization")) != 0 {
				rejectBrokerRoute(w)
				return
			}
			isolatedTCP = expectedTCP
		}
	}

	var sess *rtx5tcp.MuxSession
	var err error
	if isolatedTCP != "" {
		sess, err = c.dialIsolatedBroker(isolatedTCP)
		if sess != nil {
			defer sess.Close()
		}
	} else {
		sess, err = c.getOrDialSession()
	}
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"code": "BROKER_UNREACHABLE"})
		return
	}
	if bound && (r.Context().Err() != nil || !c.ownsBrokerMux(route.generation, sess, isolatedTCP != "")) {
		rejectBrokerRoute(w)
		return
	}

	clone := r.Clone(r.Context())
	clone.Header.Del(expectedTCPHeader)
	clone.Header.Del(expectedBrokerHeader)
	clone.Header.Del(brokerRouteGenerationHeader)
	if c.requiresBrokerRouteGeneration() {
		// Browser loopback cookies do not carry native broker ownership.
		clone.Header.Del("Cookie")
		if strings.EqualFold(clone.Header.Get("Upgrade"), "websocket") && clone.URL.RawQuery != "" {
			query := clone.URL.Query()
			query.Del("route_generation")
			clone.URL.RawQuery = query.Encode()
		}
	}
	clone.URL.Path = rewrittenPath
	clone.URL.RawPath = ""
	clone.RequestURI = ""
	if c.cfg.DefaultLocalAddr != "" {
		if orig := clone.Header.Get("Origin"); strings.HasPrefix(orig, "http://127.0.0.1:") || strings.HasPrefix(orig, "http://localhost:") {
			clone.Header.Set("Origin", "http://"+c.cfg.DefaultLocalAddr)
		}
	}
	sess.ProxyHTTP(w, clone, targetService)
}

func classifySuperAdminRoute(r *http.Request) (service string, rewrittenPath string, matched bool) {
	p := r.URL.Path
	isWS := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
	switch {
	case strings.HasPrefix(p, "/api/tcp-security"):
		return "tcp-security", p, true
	case strings.HasPrefix(p, "/ota/"):
		return "ota", p, true
	case strings.HasPrefix(p, "/candle-api/"):
		return "control-plane", strings.TrimPrefix(p, "/candle-api"), true
	case p == "/candle-api":
		return "control-plane", "/", true
	case strings.HasPrefix(p, "/license/"), p == "/license":
		return "license", p, true
	case strings.HasPrefix(p, "/api/"),
		strings.HasPrefix(p, "/uploads/"),
		strings.HasPrefix(p, "/ws/"),
		p == "/health",
		p == "/readiness",
		p == "/livez",
		p == "/readyz",
		p == "/healthz",
		p == "/ready",
		p == "/health/live",
		p == "/health/ready",
		isWS:
		return "control-plane", p, true
	default:
		return "", "", false
	}
}

func rewriteManagerPrefixPath(sub string) string {
	if sub == "" {
		return "/"
	}
	if sub == "/accounts" || strings.HasPrefix(sub, "/accounts/") ||
		strings.HasPrefix(sub, "/transactions/") ||
		strings.HasPrefix(sub, "/auth/") ||
		sub == "/access" || strings.HasPrefix(sub, "/access/") ||
		strings.HasPrefix(sub, "/broker/") ||
		strings.HasPrefix(sub, "/payment-requests/") ||
		strings.HasPrefix(sub, "/calculation-baseline/") ||
		sub == "/orders" || strings.HasPrefix(sub, "/orders/") ||
		strings.HasPrefix(sub, "/positions/") {
		return "/api/v1/manager" + sub
	}
	return sub
}

func isDesktopSingleSegmentCandlePath(p, prefix string, disallow ...string) bool {
	if !strings.HasPrefix(p, prefix) {
		return false
	}
	rest := strings.TrimSuffix(strings.TrimPrefix(p, prefix), "/")
	if rest == "" || strings.Contains(rest, "/") {
		return false
	}
	for _, d := range disallow {
		if strings.EqualFold(rest, d) {
			return false
		}
	}
	return true
}

var managerSingleWordPascalRPCs = map[string]struct{}{
	"Accounts":    {},
	"Connect":     {},
	"Deposit":     {},
	"Disconnect":  {},
	"Guarded":     {},
	"Health":      {},
	"Holidays":    {},
	"News":        {},
	"Orders":      {},
	"Ping":        {},
	"Positions":   {},
	"Segregated":  {},
	"Subscribe":   {},
	"Unsubscribe": {},
	"Withdraw":    {},
}

func resolveDefaultDataDir(kind AppKind, cfgDataDir, exeDir string, userConfigDir func() (string, error)) string {
	if envDir := strings.TrimSpace(os.Getenv("RTX5_MOBILE_DATA_DIR")); envDir != "" {
		return envDir
	}
	if trimmed := strings.TrimSpace(cfgDataDir); trimmed != "" {
		return trimmed
	}
	if userConfigDir != nil {
		if cfgDir, err := userConfigDir(); err == nil && strings.TrimSpace(cfgDir) != "" {
			return filepath.Join(cfgDir, "RTX5", string(kind))
		}
	}
	if exeDir != "" {
		return filepath.Join(exeDir, "data")
	}
	return ""
}

func requestEscapedPath(r *http.Request) string {
	if r == nil || r.URL == nil {
		return ""
	}
	if r.URL.RawPath != "" {
		return r.URL.RawPath
	}
	return r.URL.EscapedPath()
}

func sanitizeDesktopSaveFilename(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) >= 2 &&
		((trimmed[0] >= 'A' && trimmed[0] <= 'Z') || (trimmed[0] >= 'a' && trimmed[0] <= 'z')) &&
		trimmed[1] == ':' {
		trimmed = trimmed[2:]
	}
	trimmed = strings.ReplaceAll(trimmed, "\\", "/")
	fname := path.Base(trimmed)
	if fname == "" || fname == "." || fname == ".." || fname == "/" {
		return "broker.lic", nil
	}
	if containsControlChars(fname) || hasIllegalColonInPath(fname, false) {
		return "", fmt.Errorf("invalid filename")
	}
	cleaned := strings.TrimRight(fname, ". ")
	if cleaned == "" {
		return "", fmt.Errorf("invalid filename")
	}
	ext := strings.ToLower(filepath.Ext(cleaned))
	if _, blocked := dangerousDesktopExts[ext]; blocked {
		return "", fmt.Errorf("saving executable or script file %q is forbidden", ext)
	}
	return fname, nil
}

func isBlockedBrokerLicensePath(lp string) bool {
	return lp == "/license" ||
		strings.HasPrefix(lp, "/license/") ||
		lp == "/manager/license" ||
		strings.HasPrefix(lp, "/manager/license/") ||
		lp == "/api/manager/license" ||
		strings.HasPrefix(lp, "/api/manager/license/")
}

func isDesktopV1BrokerLogoPath(lp string) bool {
	trimmed := strings.TrimRight(lp, "/")
	if !strings.HasPrefix(trimmed, "/api/v1/brokers/") || !strings.HasSuffix(trimmed, "/logo") {
		return false
	}
	middle := strings.TrimSuffix(strings.TrimPrefix(trimmed, "/api/v1/brokers/"), "/logo")
	return middle != "" && !strings.Contains(middle, "/")
}

func rewritePendingOrdersPath(target string, r *http.Request) string {
	if r != nil && r.Method == http.MethodGet && strings.EqualFold(target, "/api/v2/orders/pending") && r.URL != nil {
		q := r.URL.Query()
		login := strings.TrimSpace(q.Get("account_login"))
		if login == "" {
			login = strings.TrimSpace(q.Get("login"))
		}
		if isPositiveASCIIDigits(login) {
			return "/api/v2/orders/pending/" + login
		}
	}
	return target
}

func normalizeDesktopRoutePath(raw string) (string, bool) {
	if raw == "" || raw[0] != '/' {
		return "", false
	}
	if containsControlChars(raw) || strings.Contains(raw, "\\") || strings.HasPrefix(raw, "//") {
		return "", false
	}
	lowRaw := strings.ToLower(raw)
	if strings.Contains(raw, "@") || strings.Contains(raw, "://") ||
		strings.Contains(lowRaw, "%3f") || strings.Contains(lowRaw, "%23") || strings.Contains(lowRaw, "%25") {
		return "", false
	}
	p := raw
	if strings.Contains(raw, "%") {
		unescaped, err := url.PathUnescape(raw)
		if err != nil {
			return "", false
		}
		if containsControlChars(unescaped) || strings.Contains(unescaped, "\\") || strings.HasPrefix(unescaped, "//") {
			return "", false
		}
		if strings.Contains(unescaped, "@") || strings.Contains(unescaped, "://") || strings.Contains(unescaped, "%") {
			return "", false
		}
		twice, err2 := url.PathUnescape(unescaped)
		if err2 != nil || twice != unescaped {
			return "", false
		}
		p = unescaped
	}
	if p == "" || p[0] != '/' {
		return "", false
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return "", false
		}
	}
	cleaned := path.Clean(p)
	if cleaned == "." || cleaned == "" || cleaned[0] != '/' {
		return "", false
	}
	for len(cleaned) >= len("/ext-api/") && strings.EqualFold(cleaned[:len("/ext-api/")], "/ext-api/") {
		cleaned = cleaned[len("/ext-api"):]
	}
	if strings.EqualFold(cleaned, "/ext-api") {
		cleaned = "/"
	}
	return cleaned, true
}

func isPositiveASCIIDigits(s string) bool {
	if s == "" {
		return false
	}
	hasNonZero := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c < '0' || c > '9' {
			return false
		}
		if c != '0' {
			hasNonZero = true
		}
	}
	return hasNonZero
}

func acceptPrefersHTML(accept string) bool {
	for _, part := range strings.Split(accept, ",") {
		media := strings.TrimSpace(strings.SplitN(part, ";", 2)[0])
		if strings.EqualFold(media, "text/html") || strings.EqualFold(media, "application/xhtml+xml") {
			return true
		}
	}
	return false
}

func isBrowserDocumentNavigation(r *http.Request) bool {
	if r == nil {
		return false
	}
	return strings.EqualFold(r.Header.Get("Sec-Fetch-Mode"), "navigate") ||
		strings.EqualFold(r.Header.Get("Sec-Fetch-Dest"), "document") ||
		acceptPrefersHTML(r.Header.Get("Accept"))
}

func isManagerPascalCaseRPCPath(p string) bool {
	if len(p) < 2 || p[0] != '/' || strings.Count(p, "/") != 1 {
		return false
	}
	seg := p[1:]
	if seg[0] < 'A' || seg[0] > 'Z' {
		return false
	}
	upperCount := 0
	for i := 0; i < len(seg); i++ {
		c := seg[i]
		if c >= 'A' && c <= 'Z' {
			upperCount++
		} else if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
			return false
		}
	}
	if _, ok := managerSingleWordPascalRPCs[seg]; ok {
		return true
	}
	return upperCount >= 2
}

func classifyBrokerRoute(kind AppKind, r *http.Request) (service string, rewrittenPath string, matched bool) {
	if r == nil || r.URL == nil {
		return "", "", false
	}
	p, ok := normalizeDesktopRoutePath(requestEscapedPath(r))
	if !ok {
		return "", "", false
	}
	lp := strings.ToLower(p)
	if isBlockedBrokerLicensePath(lp) {
		return "", "", false
	}
	isWS := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")

	// Unwrap /api/manager and /manager prefixes cleanly (case-insensitive prefix, preserving PascalCase suffixes)
	if strings.HasPrefix(lp, "/api/manager/") {
		rew := rewritePendingOrdersPath(rewriteManagerPrefixPath(p[len("/api/manager"):]), r)
		if isBlockedBrokerLicensePath(strings.ToLower(rew)) {
			return "", "", false
		}
		return "manager", rew, true
	}
	if strings.HasPrefix(lp, "/manager/") {
		rew := rewritePendingOrdersPath(rewriteManagerPrefixPath(p[len("/manager"):]), r)
		if isBlockedBrokerLicensePath(strings.ToLower(rew)) {
			return "", "", false
		}
		return "manager", rew, true
	}

	// Most specific /api/v2/admin/* rules first:
	// - /api/v2/admin/instruments/bulk-configure is served by gateway (:8090)
	// - /api/v2/admin/login, /api/v2/admin/instrument-catalogue, /api/v2/admin/instruments{,/*},
	//   and /api/v2/admin/engine/accounts/* are served by rtx5-manager (:8091)
	if lp == "/api/v2/admin/instruments/bulk-configure" ||
		strings.HasPrefix(lp, "/api/v2/admin/instruments/bulk-configure/") {
		return "gateway", p, true
	}
	if lp == "/api/v2/admin/login" ||
		lp == "/api/v2/admin/instrument-catalogue" ||
		strings.HasPrefix(lp, "/api/v2/admin/instrument-catalogue/") ||
		lp == "/api/v2/admin/instruments" ||
		strings.HasPrefix(lp, "/api/v2/admin/instruments/") ||
		lp == "/api/v2/admin/subscriptions" ||
		strings.HasPrefix(lp, "/api/v2/admin/subscriptions/") ||
		lp == "/api/v2/admin/engine/accounts" ||
		strings.HasPrefix(lp, "/api/v2/admin/engine/accounts/") {
		return "manager", p, true
	}

	// /api/v2/auth/*: for Admin/Manager apps, only login, refresh, and me route to manager (:8091);
	// all other /api/v2/auth/* routes (e.g. register, logout, password changes) go to gateway (:8090).
	if strings.HasPrefix(lp, "/api/v2/auth/") {
		if (kind == KindAdmin || kind == KindManager) &&
			(lp == "/api/v2/auth/login" || lp == "/api/v2/auth/refresh" || lp == "/api/v2/auth/me") {
			return "manager", lp, true
		}
		return "gateway", lp, true
	}

	// Normalize GET /api/v2/orders/pending?account_login={login} -> /api/v2/orders/pending/{login}
	// so Manager UI's fetchPendingOrders(accountLogin) hits gateway's GET /api/v2/orders/pending/{login}.
	if rewPending := rewritePendingOrdersPath(p, r); rewPending != p {
		p = rewPending
		lp = strings.ToLower(p)
	}

	switch {
	case lp == "/ota" || strings.HasPrefix(lp, "/ota/"):
		return "ota", lp, true

	case isDesktopSingleSegmentCandlePath(lp, "/api/v2/binary-candles/"),
		isDesktopSingleSegmentCandlePath(lp, "/api/v2/candles/"),
		isDesktopSingleSegmentCandlePath(lp, "/history/candles/", "batch"):
		return "binary-candles", p, true

	case lp == "/ws/feed" || lp == "/ws/feed/status" || strings.HasPrefix(lp, "/ws/feed/"),
		lp == "/lp/health",
		lp == "/api/v1/candles" || strings.HasPrefix(lp, "/api/v1/candles/"),
		strings.HasPrefix(lp, "/api/v1/market/"),
		strings.HasPrefix(lp, "/api/v1/central-lp/"),
		strings.HasPrefix(lp, "/api/v1/t4b/"),
		lp == "/api/v1/lps" || strings.HasPrefix(lp, "/api/v1/lps/"),
		lp == "/api/v1/fills" || strings.HasPrefix(lp, "/api/v1/fills/"),
		lp == "/api/v1/order",
		strings.HasPrefix(lp, "/api/v1/feed/"),
		strings.HasPrefix(lp, "/api/v1/gateway/feed/"),
		lp == "/api/v1/gateway/quote-source" || strings.HasPrefix(lp, "/api/v1/gateway/quote-source/"),
		lp == "/api/v1/gateway/lp-connections" || strings.HasPrefix(lp, "/api/v1/gateway/lp-connections/"),
		lp == "/api/v1/gateway/lp-feeds" || strings.HasPrefix(lp, "/api/v1/gateway/lp-feeds/"),
		lp == "/api/v1/gateway/lp-journal" || strings.HasPrefix(lp, "/api/v1/gateway/lp-journal/"),
		lp == "/api/v1/gateway/lp-routing" || strings.HasPrefix(lp, "/api/v1/gateway/lp-routing/"),
		lp == "/api/v1/gateway/lp-execution" || strings.HasPrefix(lp, "/api/v1/gateway/lp-execution/"),
		strings.HasPrefix(lp, "/api/v1/gateway/runtime/"):
		return "bridge", p, true

	case p == "/health" || lp == "/readiness" ||
		lp == "/livez" || lp == "/readyz" || lp == "/healthz" || lp == "/ready" ||
		lp == "/health/live" || lp == "/health/ready" ||
		lp == "/ws/v2" || strings.HasPrefix(lp, "/ws/v2/") ||
		lp == "/ws/manager-trade" || strings.HasPrefix(lp, "/ws/manager-trade/") ||
		strings.HasPrefix(lp, "/api/v2/") ||
		lp == "/api/v1/journal" || strings.HasPrefix(lp, "/api/v1/journal/") ||
		lp == "/api/v1/positions" || strings.HasPrefix(lp, "/api/v1/positions/") ||
		lp == "/api/v1/admin/positions" || strings.HasPrefix(lp, "/api/v1/admin/positions/") ||
		isDesktopV1BrokerLogoPath(lp) ||
		lp == "/api/v1/broker/servers" ||
		lp == "/fix-ws" || strings.HasPrefix(lp, "/fix-ws/"):
		return "gateway", p, true

	case lp == "/ws/history" || strings.HasPrefix(lp, "/ws/history/") ||
		lp == "/history" || strings.HasPrefix(lp, "/history/"):
		return "history", p, true

	case lp == "/api/v1/exposure" || strings.HasPrefix(lp, "/api/v1/exposure/") ||
		lp == "/api/v1/book" || strings.HasPrefix(lp, "/api/v1/book/") ||
		lp == "/api/v1/rules" || strings.HasPrefix(lp, "/api/v1/rules/") ||
		lp == "/api/v1/alerts" || strings.HasPrefix(lp, "/api/v1/alerts/") ||
		lp == "/api/v1/dealing" || strings.HasPrefix(lp, "/api/v1/dealing/") ||
		lp == "/risk/health" || strings.HasPrefix(lp, "/risk/"):
		return "risk", p, true

	case lp == "/api/v1/news" || strings.HasPrefix(lp, "/api/v1/news/") ||
		lp == "/api/v1/calendar" || strings.HasPrefix(lp, "/api/v1/calendar/") ||
		lp == "/news/health" || strings.HasPrefix(lp, "/news/"):
		return "news", p, true

	case lp == "/api/v1/audit" || strings.HasPrefix(lp, "/api/v1/audit/") ||
		lp == "/api/v1/metrics/latency" || lp == "/api/v1/metrics/volume" || strings.HasPrefix(lp, "/api/v1/metrics/") ||
		lp == "/logs/health" || strings.HasPrefix(lp, "/logs/"):
		return "logging", p, true

	case lp == "/reports/health" ||
		lp == "/reports/v1/health" ||
		lp == "/api/v1/standard" ||
		strings.HasPrefix(lp, "/api/v1/standard/") ||
		strings.HasPrefix(lp, "/api/v1/statement/") ||
		strings.HasPrefix(lp, "/api/v1/equity/") ||
		lp == "/api/v1/daily/all" || strings.HasPrefix(lp, "/api/v1/daily/") ||
		strings.HasPrefix(lp, "/api/v1/export/") ||
		lp == "/api/v1/summary/broker" ||
		lp == "/api/v1/eod/recovery":
		return "reports", p, true

	case strings.HasPrefix(lp, "/api/"),
		((lp == "/reports/v1" || strings.HasPrefix(lp, "/reports/v1/") ||
			lp == "/reports/api/v1" || strings.HasPrefix(lp, "/reports/api/v1/")) &&
			!(r.Method == http.MethodGet && isBrowserDocumentNavigation(r))),
		strings.HasPrefix(lp, "/uploads/"),
		strings.HasPrefix(lp, "/workspace/"):
		return "manager", p, true
	}

	// All WebSocket upgrades (including all 18 /On* Manager real-time event channels!)
	if isWS {
		return "manager", p, true
	}

	// PascalCase Manager REST & RPC endpoints for Admin/Manager apps only (never browser document navigations or SPA paths)
	if (kind == KindAdmin || kind == KindManager) &&
		!(r.Method == http.MethodGet && isBrowserDocumentNavigation(r)) &&
		isManagerPascalCaseRPCPath(p) {
		return "manager", p, true
	}

	// Non-GET requests without a static file extension are always backend RPCs
	if r.Method != http.MethodGet && r.Method != http.MethodHead && !strings.Contains(path.Base(p), ".") {
		return "manager", p, true
	}

	return "", "", false
}

func (c *DesktopClient) serveEmbeddedBrokerLogo(w http.ResponseWriter, r *http.Request) {
	activeFS := c.getActiveDistFS()
	candidates := []string{
		"brand/terminal-icon.png",
		"brand/rtx5-app-icon.png",
		"titlebar-icon.png",
		"rtx5-logo.png",
		"admin-symbol.png",
		"favicon.png",
	}
	for _, cand := range candidates {
		f, err := activeFS.Open(cand)
		if err != nil {
			continue
		}
		data, rerr := io.ReadAll(f)
		_ = f.Close()
		if rerr == nil && len(data) > 0 {
			w.Header().Set("Content-Type", "image/png")
			w.Header().Set("Cache-Control", "no-cache, must-revalidate")
			if w.Header().Get("Access-Control-Allow-Origin") == "" {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			}
			if w.Header().Get("Vary") == "" {
				w.Header().Set("Vary", "Origin")
			}
			w.Header().Set("X-RTX5-Broker-Logo-Source", "embedded")
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead {
				_, _ = w.Write(data)
			}
			return
		}
	}
	http.NotFound(w, r)
}

func (c *DesktopClient) serveEmbeddedSPA(w http.ResponseWriter, r *http.Request) {
	cleanPath := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if cleanPath == "" || cleanPath == "." {
		c.serveIndexHTML(w)
		return
	}
	if cleanPath == "brand/rtx5-app-icon.png" || cleanPath == "brand/terminal-icon.png" {
		c.serveEmbeddedBrokerLogo(w, r)
		return
	}

	activeFS := c.getActiveDistFS()
	f, err := activeFS.Open(cleanPath)
	if err != nil {
		// If request looks like a missing static asset (.js, .css, .png, .woff2), return 404; otherwise SPA fallback
		ext := strings.ToLower(path.Ext(cleanPath))
		if ext != "" && ext != ".html" {
			http.NotFound(w, r)
			return
		}
		c.serveIndexHTML(w)
		return
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil || st.IsDir() {
		c.serveIndexHTML(w)
		return
	}

	if cleanPath == "index.html" {
		c.serveIndexHTML(w)
		return
	}

	if ctype := mime.TypeByExtension(path.Ext(cleanPath)); ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, st.Name(), st.ModTime(), rs)
		return
	}
	data, _ := io.ReadAll(f)
	_, _ = w.Write(data)
}

func (c *DesktopClient) serveIndexHTML(w http.ResponseWriter) {
	activeFS := c.getActiveDistFS()
	f, err := activeFS.Open("index.html")
	if err != nil {
		http.Error(w, "Embedded UI index.html missing", http.StatusInternalServerError)
		return
	}
	defer f.Close()
	raw, err := io.ReadAll(f)
	if err != nil {
		http.Error(w, "Read index.html failed", http.StatusInternalServerError)
		return
	}

	var injectTag string
	if c.cfg.Kind == KindSuperAdmin {
		injectTag = `<script src="/tcp-security-drawer.js"></script>`
	} else {
		injectTag = `<script src="/rtx5-tcp-toolbar.js"></script>`
	}

	if idx := bytes.LastIndex(bytes.ToLower(raw), []byte("</body>")); idx >= 0 {
		patched := make([]byte, 0, len(raw)+len(injectTag)+2)
		patched = append(patched, raw[:idx]...)
		patched = append(patched, []byte(injectTag)...)
		patched = append(patched, raw[idx:]...)
		raw = patched
	} else {
		raw = append(raw, []byte(injectTag)...)
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(raw)
}

func launchStandaloneAppWindow(urlStr string, profileName string, exeDir string) *exec.Cmd {
	browserCandidates := []string{
		filepath.Join(os.Getenv("ProgramFiles"), "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "Microsoft", "Edge", "Application", "msedge.exe"),
	}

	baseProfileDir := strings.TrimSpace(os.Getenv("LOCALAPPDATA"))
	if baseProfileDir == "" {
		baseProfileDir = os.TempDir()
	}
	profileDir := filepath.Join(baseProfileDir, "RTX5-Desktop-Profiles", profileName)
	_ = os.MkdirAll(profileDir, 0700)

	for _, bin := range browserCandidates {
		if bin == "" {
			continue
		}
		if _, err := os.Stat(bin); err == nil {
			cmd := exec.Command(
				bin,
				"--app="+urlStr,
				"--new-window",
				"--user-data-dir="+profileDir,
				"--disable-extensions",
				"--disable-component-extensions-with-background-pages",
				"--disable-default-apps",
				"--disable-sync",
				"--no-first-run",
				"--no-default-browser-check",
				"--disable-background-timer-throttling",
				"--disable-renderer-backgrounding",
				"--disable-backgrounding-occluded-windows",
				"--disable-ipc-flooding-protection",
				"--disable-features=Translate,msEdgeSidebarV2,msImplicitSignin,msEdgeFre,msAccountConsistency,CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,ExtensionsToolbarMenu",
				"--window-size=1480,920",
			)
			cmd.Dir = exeDir
			if err := cmd.Start(); err == nil {
				return cmd
			}
		}
	}

	// Fallback to Windows shell start
	_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", urlStr).Start()
	return nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
