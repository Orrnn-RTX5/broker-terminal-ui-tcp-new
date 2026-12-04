package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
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
	"os/signal"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

//go:embed all:dist
var embeddedDist embed.FS

//go:embed tcp_toolbar.js
var tcpToolbarJS []byte

//go:embed security_drawer.js
var securityDrawerJS []byte

//go:embed authority-pub.json
var embeddedAuthorityPubJSON []byte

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

type WebTerminalServer struct {
	listenAddr   string
	defaultPort  int
	exePath      string
	exeDir       string
	masterPubHex string
	distRoot     fs.FS
	externalDist string
	// localUIOnly (RTX5_WEB_UI_SOURCE=local) is for development/test web servers: the hot-UI OTA sync is off and every
	// app is served from <exe>/../ui-dist/<app> (or <exe>/ui-dist/<app>), so a local UI build shows up at once and the
	// production OTA bundle never replaces it. Terminal falls back to the external/embedded dist as before.
	localUIOnly bool

	// Broker on this host (set only when -server is a loopback address) and its loopback target.
	localBrokerID string
	localTarget   string
	publicTCP     string
	// directGatewayPush starts the :8190 trade-event push loop for the local broker's link.
	directGatewayPush bool

	// Per-session broker targets (broker_links.go): one link per broker, each session's choice,
	// and the default link for sessions that never chose a broker.
	linksMu           sync.RWMutex
	links             map[string]*brokerLink
	sessionBrokers    map[string]sessionBinding
	defaultLinkKey    string
	defaultBrokerID   string // identity shown while the default broker has no target yet
	defaultBrokerName string

	mu                   sync.RWMutex
	superAdminTCP        string
	cachedBrokers        []DiscoveredBroker
	cachedBrokersAt      time.Time
	superAdminAuthority  string // configured endpoint for credential-bearing requests
	superAdminBootstrap  *rtx5tcp.MuxSession
	superAdminMux        *rtx5tcp.MuxSession
	superAdminMuxExpiry  time.Time
	saDialMu             sync.Mutex
	saFeed               superAdminFeed // Super Admin market hub + admin-token check (superadmin_feed.go)
	dirRefreshMu         sync.Mutex
	cachedOrderAuthToken atomic.Value // fallback string

	sessionMu      sync.RWMutex
	sessionTokens  map[string]string
	sessionTokenAt map[string]time.Time

	logoMu       sync.RWMutex
	logoCache    map[string]*cachedBrokerLogo
	logoFlightMu sync.Mutex
	logoFlights  map[string]*logoFlight

	assetCacheMu    sync.RWMutex
	assetCache      map[staticAssetKey]*cachedStaticAsset
	assetCacheOrder []staticAssetKey
	assetFlightMu   sync.Mutex
	assetFlights    map[staticAssetKey]*assetFlight

	distFSMu          sync.RWMutex
	distFSCache       map[string]cachedDistFS
	indexCacheMu      sync.RWMutex
	indexCache        map[indexHTMLCacheKey]*cachedIndexHTML
	embeddedLogoMu    sync.RWMutex
	embeddedLogoCache map[embeddedLogoCacheKey]*cachedEmbeddedLogo

	drawingHubOnce sync.Once
	drawingHub     *drawingSyncHub

	otaMu               sync.RWMutex
	otaSyncMu           sync.Mutex
	otaChannel          string
	embeddedTermTreeSHA string
	latestOTAVersion    string
	latestOTAReleaseID  string
	lastOTACheckedUnix  int64
	lastOTAError        string
	appVersions         map[string]string
	appTreeSHAs         map[string]string
	appUISources        map[string]string
	appReloadReady      map[string]bool
	bootBinarySHA256    string
	webBinaryVersion    string
	lastFailedBinZipSHA string
	lastFailedBinAt     time.Time

	httpSrv        *http.Server
	redirectSrv    *http.Server
	selfRestarting atomic.Bool

	// Test hooks for binary OTA verification (nil/false in production).
	binaryOTAForceEnabled bool
	otaFetcher            func(otaPath string, timeout time.Duration) ([]byte, int, error)
	binaryRestartFn       func(exePath string)
}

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

func envOrDefault(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

func matchExplicitWebAppKind(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.ToLower(s)
	if strings.Contains(s, "superadmin") {
		return "superadmin"
	}
	if strings.Contains(s, "admin") {
		return "admin"
	}
	if strings.Contains(s, "manager") {
		return "manager"
	}
	if strings.Contains(s, "terminal") {
		return "terminal"
	}
	return ""
}

func resolveWebAppKind(r *http.Request) string {
	if r == nil {
		return "terminal"
	}
	if r.URL != nil && strings.Contains(r.URL.RawQuery, "__app") {
		if kind := matchExplicitWebAppKind(r.URL.Query().Get("__app")); kind != "" {
			return kind
		}
	}
	if hdr := r.Header.Get("X-RTX5-Web-App"); hdr != "" {
		if kind := matchExplicitWebAppKind(hdr); kind != "" {
			return kind
		}
	}

	host := strings.TrimSpace(r.Header.Get("X-Forwarded-Host"))
	if host == "" {
		host = strings.TrimSpace(r.Host)
	}
	if idx := strings.IndexByte(host, ','); idx > 0 {
		host = strings.TrimSpace(host[:idx])
	}
	if h, _, err := net.SplitHostPort(host); err == nil && h != "" {
		host = h
	} else if idx := strings.IndexByte(host, ':'); idx > 0 {
		host = host[:idx]
	}
	host = strings.ToLower(strings.TrimSpace(host))

	if strings.Contains(host, "superadmin") {
		return "superadmin"
	}
	if strings.Contains(host, "admin") {
		return "admin"
	}
	if strings.Contains(host, "manager") {
		return "manager"
	}
	return "terminal"
}

func appKindToStatusAppName(appKind string) string {
	switch appKind {
	case "superadmin":
		return "superadmin"
	case "admin":
		return "broker-admin"
	case "manager":
		return "broker-manager"
	default:
		return "trader-terminal"
	}
}

func parseAuthorityMasterPubHex(raw []byte) string {
	if len(raw) == 0 {
		return ""
	}
	var doc struct {
		Ed25519MasterPubHex string `json:"ed25519_master_pub_hex"`
		Ed25519PublicHex    string `json:"ed25519_public_hex"`
	}
	if json.Unmarshal(raw, &doc) != nil {
		return ""
	}
	pubHex := strings.TrimSpace(doc.Ed25519MasterPubHex)
	if pubHex == "" {
		pubHex = strings.TrimSpace(doc.Ed25519PublicHex)
	}
	if pb, derr := hex.DecodeString(pubHex); derr == nil && len(pb) == ed25519.PublicKeySize {
		return strings.ToLower(pubHex)
	}
	return ""
}

func loadAuthorityMasterPubHex(exeDir string) string {
	candidates := []string{
		filepath.Join(exeDir, "authority-pub.json"),
		filepath.Join(exeDir, "..", "config", "authority-pub.json"),
		filepath.Join(exeDir, "..", "..", "runtime-data", "secrets", "shared-authority.json"),
		"/opt/rtx5-broker/config/authority-pub.json",
		"/opt/rtx5-superadmin/runtime-data/secrets/shared-authority.json",
	}
	for _, ac := range candidates {
		raw, err := os.ReadFile(ac)
		if err != nil || len(raw) == 0 {
			continue
		}
		if pubHex := parseAuthorityMasterPubHex(raw); pubHex != "" {
			return pubHex
		}
	}
	return parseAuthorityMasterPubHex(embeddedAuthorityPubJSON)
}

func loadDotEnvFiles(dirs ...string) {
	for _, dir := range dirs {
		if strings.TrimSpace(dir) == "" {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, ".env"))
		if err != nil || len(raw) == 0 {
			continue
		}
		for _, line := range strings.Split(string(raw), "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			eq := strings.IndexByte(line, '=')
			if eq <= 0 {
				continue
			}
			k := strings.TrimSpace(line[:eq])
			v := strings.TrimSpace(line[eq+1:])
			v = strings.Trim(v, `"'`)
			if k != "" && os.Getenv(k) == "" {
				_ = os.Setenv(k, v)
			}
		}
	}
}

func main() {
	exePath, _ := os.Executable()
	exePath = strings.TrimSuffix(exePath, " (deleted)")
	exeDir := filepath.Dir(exePath)
	cwd, _ := os.Getwd()
	loadDotEnvFiles(cwd, exeDir)
	initWebOriginPolicyFromEnv()

	defaultTargetTCP := envOrDefault("BROKER_TCP_ADDR", "")
	if defaultTargetTCP == "" || defaultTargetTCP == "127.0.0.1:4443" {
		if v := envOrDefault("VITE_DEFAULT_MT5_SERVER", ""); strings.Contains(v, ":") {
			defaultTargetTCP = v
		}
	}
	if defaultTargetTCP == "" {
		defaultTargetTCP = "127.0.0.1:4443"
	}

	defaultBrokerID := envOrDefault("BROKER_ID", envOrDefault("VITE_BROKER_ID", "fxtrust-tcp"))
	defaultBrokerName := envOrDefault("BROKER_NAME", defaultBrokerID)

	listenFlag := flag.String("listen", envOrDefault("WEB_TERMINAL_LISTEN", "0.0.0.0:8443"), "HTTP/HTTPS & Binary WebSocket listen address")
	targetFlag := flag.String("server", defaultTargetTCP, "Target Encrypted Binary TCP Server (IP:Port)")
	publicTCPFlag := flag.String("public-tcp", envOrDefault("BROKER_PUBLIC_TCP", envOrDefault("PUBLIC_TCP_ADDR", "")), "Public/Advertised Encrypted Binary TCP Server address (IP:Port) for external clients")
	gatewayRTOFlag := flag.String("gateway-rto", envOrDefault("BROKER_GATEWAY_RTO_ADDR", "127.0.0.1:8190"), "Direct 256-Shard RAM + Binary WAL Engine RTO\\x01 TCP address (:8190)")
	saFlag := flag.String("superadmin", envOrDefault("SUPERADMIN_TCP_ADDR", "127.0.0.1:9100"), "Super Admin Encrypted Binary TCP Hub (:9100) for Broker Discovery & Multi-App Routing")
	brokerIDFlag := flag.String("broker-id", defaultBrokerID, "Initial Broker ID")
	brokerNameFlag := flag.String("broker-name", defaultBrokerName, "Initial Broker Name / Server label")
	tlsCertFlag := flag.String("tls-cert", envOrDefault("WEB_TERMINAL_TLS_CERT", ""), "Optional TLS certificate PEM path for direct HTTPS/WSS (zero Cloudflare)")
	tlsKeyFlag := flag.String("tls-key", envOrDefault("WEB_TERMINAL_TLS_KEY", ""), "Optional TLS private key PEM path for direct HTTPS/WSS (zero Cloudflare)")
	flag.Parse()

	if strings.TrimSpace(*gatewayRTOFlag) != "" {
		_ = os.Setenv("BROKER_GATEWAY_RTO_ADDR", strings.TrimSpace(*gatewayRTOFlag))
	}

	// Optional adjacent web-terminal-config.json override
	cfgFilePath := filepath.Join(exeDir, "web-terminal-config.json")
	if rawCfg, rerr := os.ReadFile(cfgFilePath); rerr == nil && len(rawCfg) > 0 {
		var fileCfg struct {
			Listen        string `json:"listen"`
			ServerTCP     string `json:"server_tcp"`
			PublicTCPAddr string `json:"public_tcp_addr"`
			SuperAdminTCP string `json:"superadmin_tcp"`
			BrokerID      string `json:"broker_id"`
			BrokerName    string `json:"broker_name"`
			TLSCert       string `json:"tls_cert"`
			TLSKey        string `json:"tls_key"`
		}
		if json.Unmarshal(rawCfg, &fileCfg) == nil {
			if fileCfg.Listen != "" {
				*listenFlag = fileCfg.Listen
			}
			if fileCfg.ServerTCP != "" {
				*targetFlag = fileCfg.ServerTCP
			}
			if fileCfg.PublicTCPAddr != "" {
				*publicTCPFlag = fileCfg.PublicTCPAddr
			}
			if fileCfg.SuperAdminTCP != "" {
				*saFlag = fileCfg.SuperAdminTCP
			}
			if fileCfg.BrokerID != "" {
				*brokerIDFlag = fileCfg.BrokerID
			}
			if fileCfg.BrokerName != "" {
				*brokerNameFlag = fileCfg.BrokerName
			}
			if fileCfg.TLSCert != "" {
				*tlsCertFlag = fileCfg.TLSCert
			}
			if fileCfg.TLSKey != "" {
				*tlsKeyFlag = fileCfg.TLSKey
			}
		}
	}

	if *tlsCertFlag != "" || *tlsKeyFlag != "" {
		if _, err1 := os.Stat(*tlsCertFlag); err1 != nil {
			*tlsCertFlag = ""
			*tlsKeyFlag = ""
		} else if _, err2 := os.Stat(*tlsKeyFlag); err2 != nil {
			*tlsCertFlag = ""
			*tlsKeyFlag = ""
		}
	}
	if (*tlsCertFlag == "" || *tlsKeyFlag == "") && (*listenFlag == "0.0.0.0:443" || *listenFlag == ":443") {
		*listenFlag = "127.0.0.1:8443"
	}

	subFS, err := fs.Sub(embeddedDist, "dist")
	if err != nil {
		log.Fatalf("Failed to mount embedded UI dist: %v", err)
	}

	extDist := ""
	for _, cand := range []string{
		filepath.Join(exeDir, "dist"),
		filepath.Join(exeDir, "..", "web-terminal-tcp", "dist"),
	} {
		if st, serr := os.Stat(filepath.Join(cand, "index.html")); serr == nil && !st.IsDir() {
			extDist = cand
			break
		}
	}

	ln, err := net.Listen("tcp", *listenFlag)
	if err != nil {
		log.Fatalf("Failed to bind MT5 Binary TCP Web Terminal on %s: %v", *listenFlag, err)
	}
	tcpAddr := ln.Addr().(*net.TCPAddr)
	ln = tcpNoDelayListener{Listener: ln}

	initialTarget := strings.TrimSpace(*targetFlag)
	localBrokerID := ""
	if isLoopbackTarget(initialTarget) {
		localBrokerID = strings.TrimSpace(*brokerIDFlag)
	}

	srv := &WebTerminalServer{
		listenAddr:          *listenFlag,
		defaultPort:         tcpAddr.Port,
		exePath:             exePath,
		exeDir:              exeDir,
		masterPubHex:        loadAuthorityMasterPubHex(exeDir),
		distRoot:            subFS,
		externalDist:        extDist,
		localUIOnly:         strings.EqualFold(strings.TrimSpace(os.Getenv("RTX5_WEB_UI_SOURCE")), "local"),
		localBrokerID:       localBrokerID,
		publicTCP:           strings.TrimSpace(*publicTCPFlag),
		superAdminTCP:       strings.TrimSpace(*saFlag),
		superAdminAuthority: strings.TrimSpace(*saFlag),
		directGatewayPush:   true,
		sessionTokens:       make(map[string]string),
	}
	if localBrokerID != "" {
		srv.localTarget = initialTarget
	}
	srv.initHotUIOTAState()
	configureAccountTunnelLimits()

	// Sessions that never pick a broker use this server's own broker. The local broker's link
	// starts the direct :8190 RTO\x01 push stream (0.0 ms trade-event fanout next to rtx5-gateway).
	srv.setDefaultBroker(strings.TrimSpace(*brokerIDFlag), strings.TrimSpace(*brokerNameFlag), initialTarget)

	if srv.superAdminTCP != "" {
		go srv.refreshBrokerDirectory(true)
	}
	go srv.backgroundReconnectLoop()
	go srv.runBackgroundHotUIOTALoop()
	startWebStreamDropReporter()

	defID, defName, defTarget := srv.linkIdentity(srv.defaultLink())
	modeLabel := "HTTP + WS (Direct Zero-Cloudflare Binary TCP)"
	if *tlsCertFlag != "" && *tlsKeyFlag != "" {
		modeLabel = "HTTPS + WSS TLS 1.3 (Direct Zero-Cloudflare Binary TCP)"
	}
	log.Printf("[RTX5-Web-Terminal-TCP] Listening on %s (%s) ===> Fast-Lane Engine: %s | Access Tunnel: %s | SuperAdmin Hub: %s (Broker: %s / %s)",
		*listenFlag, modeLabel, envOrDefault("BROKER_GATEWAY_RTO_ADDR", "127.0.0.1:8190"), defTarget, srv.superAdminTCP, defID, defName)

	if *tlsCertFlag != "" && *tlsKeyFlag != "" && tcpAddr.Port == 443 {
		go func() {
			httpLn, herr := net.Listen("tcp", "0.0.0.0:80")
			if herr != nil {
				return
			}
			log.Printf("[RTX5-Web-Terminal-TCP] Listening on 0.0.0.0:80 (HTTP -> HTTPS :443 Redirect)")
			redirectSrv := &http.Server{
				Handler:           http.HandlerFunc(httpToHTTPSRedirectHandler),
				ReadHeaderTimeout: 10 * time.Second,
				IdleTimeout:       60 * time.Second,
			}
			srv.mu.Lock()
			srv.redirectSrv = redirectSrv
			srv.mu.Unlock()
			_ = redirectSrv.Serve(tcpNoDelayListener{Listener: httpLn})
		}()
	}

	httpSrv := &http.Server{
		Handler:           http.HandlerFunc(srv.serveHTTP),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       180 * time.Second,
	}
	srv.mu.Lock()
	srv.httpSrv = httpSrv
	srv.mu.Unlock()

	go func() {
		var serr error
		if *tlsCertFlag != "" && *tlsKeyFlag != "" {
			serr = httpSrv.ServeTLS(ln, *tlsCertFlag, *tlsKeyFlag)
		} else {
			serr = httpSrv.Serve(ln)
		}
		if serr != nil && serr != http.ErrServerClosed {
			log.Fatalf("Web Terminal server stopped: %v", serr)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	<-sigCh
}

func (c *WebTerminalServer) resolveClientSessionKey(w http.ResponseWriter, r *http.Request) string {
	if r != nil {
		if v, ok := r.Context().Value(sessionKeyCtx{}).(string); ok && v != "" {
			return v // already resolved (and any new cookie already issued) earlier in this request
		}
		if ck, err := r.Cookie("rtx5_wt_sid"); err == nil && strings.TrimSpace(ck.Value) != "" {
			return strings.TrimSpace(ck.Value)
		}
		if hdr := strings.TrimSpace(r.Header.Get("X-RTX5-Session")); hdr != "" {
			return hdr
		}
	}
	var rnd [16]byte
	_, _ = rand.Read(rnd[:])
	sid := hex.EncodeToString(rnd[:])
	if w != nil {
		http.SetCookie(w, &http.Cookie{
			Name:     "rtx5_wt_sid",
			Value:    sid,
			Path:     "/",
			HttpOnly: true,
			Secure:   requestIsHTTPS(r),
			SameSite: http.SameSiteLaxMode,
		})
	}
	return sid
}

func requestTabID(r *http.Request) string {
	if r == nil {
		return ""
	}
	if tabID := strings.TrimSpace(r.Header.Get("X-RTX5-Tab-Id")); tabID != "" {
		if len(tabID) > 128 {
			tabID = tabID[:128]
		}
		return tabID
	}
	if r.URL != nil && strings.Contains(r.URL.RawQuery, "__tab") {
		if tabID := strings.TrimSpace(r.URL.Query().Get("__tab")); tabID != "" {
			if len(tabID) > 128 {
				tabID = tabID[:128]
			}
			return tabID
		}
	}
	return ""
}

// resolveStreamSessionKey isolates per-tab stream/account/order-token state within the same browser
// cookie session when X-RTX5-Tab-Id or query __tab is present, falling back to resolveClientSessionKey
// when absent.
func (c *WebTerminalServer) resolveStreamSessionKey(w http.ResponseWriter, r *http.Request) string {
	sid := c.resolveClientSessionKey(w, r)
	if tabID := requestTabID(r); tabID != "" {
		return sid + ":tab:" + tabID
	}
	return sid
}

func (c *WebTerminalServer) setSessionOrderToken(sessionKey, tok string) {
	tok = strings.TrimSpace(tok)
	if tok == "" {
		if sessionKey != "" {
			c.sessionMu.RLock()
			_, exists := c.sessionTokens[sessionKey]
			c.sessionMu.RUnlock()
			if !exists {
				return
			}
			c.sessionMu.Lock()
			delete(c.sessionTokens, sessionKey)
			delete(c.sessionTokenAt, sessionKey)
			c.sessionMu.Unlock()
		}
		return
	}
	if sessionKey == "" {
		return
	}
	now := time.Now()
	c.sessionMu.RLock()
	curTok := c.sessionTokens[sessionKey]
	curAt := c.sessionTokenAt[sessionKey]
	c.sessionMu.RUnlock()
	if curTok == tok && !curAt.IsZero() && now.Sub(curAt) < sessionBindingTouchGap {
		return
	}
	c.sessionMu.Lock()
	if c.sessionTokens == nil {
		c.sessionTokens = make(map[string]string)
	}
	if c.sessionTokenAt == nil {
		c.sessionTokenAt = make(map[string]time.Time)
	}
	c.sessionTokens[sessionKey] = tok
	c.sessionTokenAt[sessionKey] = now
	c.sessionMu.Unlock()
}

func (c *WebTerminalServer) pruneSessionTokens(now time.Time) {
	c.sessionMu.RLock()
	if len(c.sessionTokens) == 0 {
		c.sessionMu.RUnlock()
		return
	}
	needWrite := false
	for k := range c.sessionTokens {
		at := c.sessionTokenAt[k]
		if at.IsZero() || now.Sub(at) > sessionBindingTTL {
			needWrite = true
			break
		}
	}
	c.sessionMu.RUnlock()
	if !needWrite {
		return
	}
	c.sessionMu.Lock()
	if c.sessionTokenAt == nil && len(c.sessionTokens) > 0 {
		c.sessionTokenAt = make(map[string]time.Time, len(c.sessionTokens))
	}
	for k := range c.sessionTokens {
		at := c.sessionTokenAt[k]
		if at.IsZero() {
			c.sessionTokenAt[k] = now
		} else if now.Sub(at) > sessionBindingTTL {
			delete(c.sessionTokens, k)
			delete(c.sessionTokenAt, k)
		}
	}
	for k := range c.sessionTokenAt {
		if _, ok := c.sessionTokens[k]; !ok {
			delete(c.sessionTokenAt, k)
		}
	}
	c.sessionMu.Unlock()
}

func (c *WebTerminalServer) getSessionOrderToken(sessionKey string) string {
	if sessionKey == "" {
		return ""
	}
	c.sessionMu.RLock()
	tok := c.sessionTokens[sessionKey]
	c.sessionMu.RUnlock()
	return strings.TrimSpace(tok)
}

type otaAppEpoch struct {
	uiSource    string
	treeSHA     string
	releaseID   string
	lastChecked int64
	hasOTAError bool
}

type cachedDistFS struct {
	fsys       fs.FS
	epoch      otaAppEpoch
	isDiskDir  bool
	dirTag     string
	resolvedAt int64
}

type indexHTMLCacheKey struct {
	appKind   string
	epoch     otaAppEpoch
	isDiskDir bool
	dirTag    string
	patchKey  string
}

type cachedIndexHTML struct {
	raw         []byte
	gz          []byte
	lenRawStr   string
	lenGzStr    string
	size        int64
	modUnixNano int64
}

type embeddedLogoCacheKey struct {
	appKind   string
	epoch     otaAppEpoch
	isDiskDir bool
	dirTag    string
}

type cachedEmbeddedLogo struct {
	cand        string
	data        []byte
	etag        string
	lenStr      string
	size        int64
	modUnixNano int64
	found       bool
}

func (c *WebTerminalServer) otaEpochForApp(appKind string) otaAppEpoch {
	if appKind == "" {
		appKind = "terminal"
	}
	c.otaMu.RLock()
	ep := otaAppEpoch{
		uiSource:    c.appUISources[appKind],
		treeSHA:     c.appTreeSHAs[appKind],
		releaseID:   c.latestOTAReleaseID,
		lastChecked: c.lastOTACheckedUnix,
		hasOTAError: c.lastOTAError != "",
	}
	c.otaMu.RUnlock()
	return ep
}

func (c *WebTerminalServer) invalidateDistFSCache(appKind string) {
	if appKind == "" {
		appKind = "terminal"
	}
	c.distFSMu.Lock()
	delete(c.distFSCache, appKind)
	c.distFSMu.Unlock()
}

func (c *WebTerminalServer) getActiveDistFSWithMeta(appKind string) (fs.FS, otaAppEpoch, bool, string) {
	if appKind == "" {
		appKind = "terminal"
	}
	ep := c.otaEpochForApp(appKind)
	c.distFSMu.RLock()
	cached, ok := c.distFSCache[appKind]
	c.distFSMu.RUnlock()
	if ok && cached.fsys != nil && cached.epoch == ep {
		verifiedEmbedded := !c.localUIOnly && !cached.isDiskDir &&
			appKind == "terminal" && ep.uiSource == "embedded" && ep.lastChecked > 0 && !ep.hasOTAError
		if verifiedEmbedded {
			return cached.fsys, ep, false, cached.dirTag
		}
		if time.Now().UnixNano()-cached.resolvedAt < int64(5*time.Second) {
			return cached.fsys, ep, cached.isDiskDir, cached.dirTag
		}
	}

	fsys, isDiskDir, dirTag := c.resolveActiveDistFSForApp(appKind)
	ep = c.otaEpochForApp(appKind)
	if fsys != nil {
		c.distFSMu.Lock()
		if c.distFSCache == nil {
			c.distFSCache = make(map[string]cachedDistFS, 4)
		}
		c.distFSCache[appKind] = cachedDistFS{
			fsys:       fsys,
			epoch:      ep,
			isDiskDir:  isDiskDir,
			dirTag:     dirTag,
			resolvedAt: time.Now().UnixNano(),
		}
		c.distFSMu.Unlock()
	}
	return fsys, ep, isDiskDir, dirTag
}

func (c *WebTerminalServer) resolveActiveDistFSForApp(appKind string) (fs.FS, bool, string) {
	if appKind == "" {
		appKind = "terminal"
	}
	terminalEmbeddedFS := func() (fs.FS, bool, string) {
		if c.externalDist != "" {
			if st, err := os.Stat(filepath.Join(c.externalDist, "index.html")); err == nil && !st.IsDir() {
				return os.DirFS(c.externalDist), true, filepath.Clean(c.externalDist)
			}
		}
		return c.distRoot, false, "embedded"
	}
	cacheCandidates := []string{
		filepath.Join(c.exeDir, "..", "runtime-data", "ui-cache", appKind),
		filepath.Join(c.exeDir, "ui-cache", appKind),
	}
	distCandidates := []string{
		filepath.Join(c.exeDir, "..", "ui-dist", appKind),
		filepath.Join(c.exeDir, "ui-dist", appKind),
	}
	if c.localUIOnly {
		if appKind == "terminal" && c.externalDist != "" {
			if st, err := os.Stat(filepath.Join(c.externalDist, "index.html")); err == nil && !st.IsDir() {
				return os.DirFS(c.externalDist), true, filepath.Clean(c.externalDist)
			}
		}
		// Local dev mode: serve local ui-dist builds only; an old OTA cache must not shadow them.
		for _, cand := range distCandidates {
			if st, err := os.Stat(filepath.Join(cand, "index.html")); err == nil && !st.IsDir() {
				return os.DirFS(cand), true, filepath.Clean(cand)
			}
		}
		return c.distRoot, false, "embedded"
	}

	var terminalUISource string
	if appKind == "terminal" {
		c.otaMu.RLock()
		terminalUISource = c.appUISources["terminal"]
		verifiedEmbedded := terminalUISource == "embedded" && c.lastOTACheckedUnix > 0 && c.lastOTAError == ""
		c.otaMu.RUnlock()
		// When OTA explicitly verified that this binary's embedded (or externalDist) bundle
		// matches the signed manifest, serve it directly so stale disk directories in
		// ui-cache/terminal or ui-dist/terminal can never shadow a newly deployed binary.
		if verifiedEmbedded {
			if embFS, isDisk, dirTag := terminalEmbeddedFS(); embFS != nil {
				return embFS, isDisk, dirTag
			}
		}
	}

	for _, cand := range cacheCandidates {
		if st, err := os.Stat(filepath.Join(cand, "index.html")); err == nil && !st.IsDir() {
			return os.DirFS(cand), true, filepath.Clean(cand)
		}
	}

	if appKind == "terminal" && terminalUISource != "ui-dist" {
		// In production mode, never let an unverified stale ui-dist/terminal directory
		// shadow the deployed binary's embedded terminal bundle.
		if embFS, isDisk, dirTag := terminalEmbeddedFS(); embFS != nil {
			return embFS, isDisk, dirTag
		}
	}

	for _, cand := range distCandidates {
		if st, err := os.Stat(filepath.Join(cand, "index.html")); err == nil && !st.IsDir() {
			return os.DirFS(cand), true, filepath.Clean(cand)
		}
	}
	if appKind != "terminal" {
		_ = c.syncHotUIOTA()
		for _, cand := range cacheCandidates {
			if st, err := os.Stat(filepath.Join(cand, "index.html")); err == nil && !st.IsDir() {
				return os.DirFS(cand), true, filepath.Clean(cand)
			}
		}
		for _, cand := range distCandidates {
			if st, err := os.Stat(filepath.Join(cand, "index.html")); err == nil && !st.IsDir() {
				return os.DirFS(cand), true, filepath.Clean(cand)
			}
		}
	}
	if appKind == "terminal" {
		if embFS, isDisk, dirTag := terminalEmbeddedFS(); embFS != nil {
			return embFS, isDisk, dirTag
		}
	}
	return c.distRoot, false, "embedded"
}

func (c *WebTerminalServer) getActiveDistFSForApp(appKind string) fs.FS {
	fsys, _, _, _ := c.getActiveDistFSWithMeta(appKind)
	return fsys
}

func (c *WebTerminalServer) getActiveDistFS() fs.FS {
	return c.getActiveDistFSForApp("terminal")
}

func (c *WebTerminalServer) superAdminCandidatesForLink(link *brokerLink) []string {
	c.mu.RLock()
	sa := strings.TrimSpace(c.superAdminTCP)
	c.mu.RUnlock()

	if h, p, err := net.SplitHostPort(sa); err == nil && p != "" && p != "9100" {
		trimmed := strings.Trim(h, "[]")
		if strings.EqualFold(trimmed, "localhost") {
			return []string{sa}
		}
		if ip := net.ParseIP(trimmed); ip != nil && ip.IsLoopback() {
			return []string{sa}
		}
	}

	var list []string
	add := func(addr string) {
		addr = strings.TrimSpace(addr)
		if addr == "" {
			return
		}
		for _, ex := range list {
			if strings.EqualFold(ex, addr) {
				return
			}
		}
		list = append(list, addr)
	}

	hostToSuperAdmin := func(target string) string {
		if h, _, err := net.SplitHostPort(strings.TrimSpace(target)); err == nil && h != "" &&
			!strings.EqualFold(h, "127.0.0.1") && !strings.EqualFold(h, "localhost") && !strings.EqualFold(strings.Trim(h, "[]"), "::1") {
			return net.JoinHostPort(h, "9100")
		}
		return ""
	}

	_, _, defTarget := c.linkIdentity(c.defaultLink())
	defHost := hostToSuperAdmin(defTarget)
	linkHost := ""
	if link != nil {
		_, _, linkTarget := c.linkIdentity(link)
		linkHost = hostToSuperAdmin(linkTarget)
	}

	if sa == "" || strings.EqualFold(sa, "51.195.188.172:9100") ||
		strings.EqualFold(sa, "127.0.0.1:9100") || strings.EqualFold(sa, "localhost:9100") || strings.EqualFold(sa, "[::1]:9100") {
		add("127.0.0.1:9100")
		add(linkHost)
		add(defHost)
		add(sa)
		add("51.195.188.172:9100")
	} else {
		add(sa)
		add(linkHost)
		add(defHost)
		add("127.0.0.1:9100")
		add("51.195.188.172:9100")
	}
	return list
}

func (c *WebTerminalServer) superAdminCandidates() []string {
	return c.superAdminCandidatesForLink(nil)
}

func (c *WebTerminalServer) getOrDialSessionForApp(link *brokerLink, appKind string) (*rtx5tcp.MuxSession, error) {
	switch appKind {
	case "superadmin":
		return c.getOrDialSuperAdminBootstrap(context.Background(), nil)

	case "manager":
		if link == nil {
			return nil, errNoBrokerTarget
		}
		return link.getOrDialManagerSession()

	case "admin":
		if link == nil {
			return nil, errNoBrokerTarget
		}
		return link.getOrDialAdminSession()

	default:
		if link == nil {
			return nil, errNoBrokerTarget
		}
		return link.getOrDialSession()
	}
}

func (c *WebTerminalServer) backgroundReconnectLoop() {
	firstBoot := true
	lastDirRefresh := time.Now()
	for {
		now := time.Now()
		c.pruneIdle(now)
		c.linksMu.RLock()
		defKey := c.defaultLinkKey
		c.linksMu.RUnlock()
		// Keep the default broker's tunnels warm always, other brokers' while pages use them.
		// Run keepLinkWarm concurrently with bounded concurrency so 1 stalled broker never delays healthy brokers.
		links := c.activeLinks()
		var warmWG sync.WaitGroup
		const maxWarmConcurrency = 8
		var warmSem chan struct{}
		if len(links) > 1 {
			warmSem = make(chan struct{}, maxWarmConcurrency)
		}
		for _, l := range links {
			isDefault := linkKey(l.id, l.target) == defKey
			if !isDefault && l.isIdle(now) {
				continue
			}
			fb := firstBoot && isDefault
			if warmSem == nil {
				keepLinkWarm(l, fb)
				continue
			}
			warmWG.Add(1)
			warmSem <- struct{}{}
			go func(link *brokerLink, isFirstBoot bool) {
				defer warmWG.Done()
				defer func() { <-warmSem }()
				keepLinkWarm(link, isFirstBoot)
			}(l, fb)
		}
		warmWG.Wait()
		firstBoot = false

		c.mu.RLock()
		saSess := c.superAdminMux
		c.mu.RUnlock()
		if saSess != nil {
			_, _ = saSess.MeasurePingRTT(1500 * time.Millisecond)
		}

		if c.superAdminTCP != "" && time.Since(lastDirRefresh) >= 5*time.Second {
			lastDirRefresh = time.Now()
			go c.refreshBrokerDirectory(false)
		}
		time.Sleep(3 * time.Second)
	}
}

// keepLinkWarm dials the link's terminal tunnel (recording its RTT) and pings its other tunnels.
func keepLinkWarm(l *brokerLink, firstBoot bool) {
	var wg sync.WaitGroup
	if firstBoot {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = l.getOrDialOrderSession()
		}()
	}
	if sess, err := l.getOrDialSession(); err == nil && sess != nil {
		if rtt, perr := pingOrClose(sess, 4*time.Second); perr == nil && rtt > 0 {
			l.recordRTT(rtt)
		}
	}
	l.keepAccountTunnelsWarm()
	l.mu.RLock()
	actSess, mgrSess, admSess := l.activeMux, l.managerMux, l.adminMux
	l.mu.RUnlock()
	if mgrSess != nil {
		_, _ = l.managerStrikes.ping(mgrSess, 3*time.Second, sessionPingFailLimit)
	}
	if admSess != nil {
		_, _ = l.adminStrikes.ping(admSess, 3*time.Second, sessionPingFailLimit)
	}
	if firstBoot {
		wg.Wait()
	} else if orderSess, oerr := l.getOrDialOrderSession(); oerr == nil && orderSess != nil && orderSess != actSess {
		_, _ = l.orderStrikes.ping(orderSess, 3*time.Second, sessionPingFailLimit)
	}
}

func (c *WebTerminalServer) resolveBrokerFromCache(brokerID, brokerName, tcpAddr string) (string, string, string) {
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
	if !ok && c.superAdminTCP != "" && (brokerID != "" || brokerName != "") {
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

// switchSessionBroker points this browser session (and only this one) at the chosen broker.
// It returns nil when the broker has no known TCP address.
func (c *WebTerminalServer) switchSessionBroker(sessionKey, brokerID, brokerName, tcpAddr string) *brokerLink {
	brokerID, brokerName, tcpAddr = c.resolveBrokerFromCache(brokerID, brokerName, tcpAddr)
	l := c.ensureLink(brokerID, brokerName, tcpAddr)
	if l == nil {
		return nil
	}
	l.orderFastLaneUnsupported.Store(false)
	c.bindSession(sessionKey, l)
	dialDone := make(chan struct{})
	go func() {
		defer close(dialDone)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			_, _ = l.getOrDialSession()
		}()
		go func() {
			defer wg.Done()
			_, _ = l.getOrDialOrderSession()
		}()
		wg.Wait()
	}()
	select {
	case <-dialDone:
	case <-time.After(300 * time.Millisecond):
	}
	return l
}

func (c *WebTerminalServer) maybeRefreshBrokerDirectoryOnRequest() {
	c.mu.RLock()
	saTCP := c.superAdminTCP
	count := len(c.cachedBrokers)
	age := time.Since(c.cachedBrokersAt)
	c.mu.RUnlock()
	if saTCP == "" {
		return
	}

	needFastRefresh := count == 0 && age > 2*time.Second
	needStaleRefresh := age > 10*time.Second
	if !needFastRefresh && !needStaleRefresh {
		return
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.refreshBrokerDirectory(false)
	}()
	select {
	case <-done:
	case <-time.After(400 * time.Millisecond):
	}
}

func (c *WebTerminalServer) querySuperAdminBrokerDirectory() ([]DiscoveredBroker, error) {
	candidates := c.superAdminCandidates()
	if len(candidates) == 0 {
		return nil, fmt.Errorf("superadmin discovery address empty")
	}

	var lastErr error
	for _, cand := range candidates {
		tc, err := rtx5tcp.DialTunnel(cand, rtx5tcp.RoleDiscoveryProbe, 1500*time.Millisecond)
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
	return nil, fmt.Errorf("superadmin discovery unreachable")
}

func (c *WebTerminalServer) refreshBrokerDirectory(initial bool) {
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
	// Only the default broker (for sessions that never chose one) follows the directory here.
	defLink := c.defaultLink()
	id, name, target := c.linkIdentity(defLink)
	if defLink != nil {
		defLink.mu.RLock()
		name = defLink.name
		defLink.mu.RUnlock()
	}
	matched := false
	for _, b := range list {
		if strings.EqualFold(b.BrokerID, id) {
			matched = true
			if name == "" && b.BrokerName != "" {
				c.setDefaultBroker(id, b.BrokerName, target)
			}
			break
		}
	}
	if !matched && (id == "" || id == "fxtrust-tcp") {
		t := strings.TrimSpace(list[0].TCPAddr)
		if t == "" {
			t = target
		}
		c.setDefaultBroker(list[0].BrokerID, list[0].BrokerName, t)
	}
}

func (c *WebTerminalServer) getCachedBrokerDirectory(r *http.Request, link *brokerLink) []DiscoveredBroker {
	c.mu.RLock()
	if len(c.cachedBrokers) > 0 {
		out := make([]DiscoveredBroker, len(c.cachedBrokers))
		copy(out, c.cachedBrokers)
		c.mu.RUnlock()
		return out
	}
	c.mu.RUnlock()
	curID, curName, _ := c.linkIdentity(link)
	curTCP := c.publicTCPAddrForLink(r, link)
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

func (c *WebTerminalServer) vaultServerHandleForLink(r *http.Request, link *brokerLink, canonicalID string) string {
	bid, bnm, rawTarget := c.linkIdentity(link)
	bid = strings.TrimSpace(bid)
	bnm = strings.TrimSpace(bnm)
	rawTarget = strings.TrimSpace(rawTarget)
	canonID := strings.TrimSpace(canonicalID)
	if canonID == "" {
		canonID = strings.TrimSpace(c.canonicalBrokerIDForLink(link))
	}
	pubTarget := strings.TrimSpace(c.publicTCPAddrForLink(r, link))

	idMatch := ""
	for _, b := range c.getCachedBrokerDirectory(r, link) {
		bName := strings.TrimSpace(b.BrokerName)
		if bName == "" {
			continue
		}
		bID := strings.TrimSpace(b.BrokerID)
		matchesID := (canonID != "" && strings.EqualFold(bID, canonID)) ||
			(bid != "" && strings.EqualFold(bID, bid))
		if !matchesID {
			continue
		}
		bTCP := strings.TrimSpace(b.TCPAddr)
		matchesTarget := bTCP != "" && ((rawTarget != "" && strings.EqualFold(bTCP, rawTarget)) ||
			(pubTarget != "" && strings.EqualFold(bTCP, pubTarget)))
		if matchesTarget {
			return bName
		}
		if idMatch == "" {
			idMatch = bName
		}
	}
	if idMatch != "" {
		return idMatch
	}
	return bnm
}

func requestIsHTTPS(r *http.Request) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	if xfp := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); xfp != "" {
		firstPart, _, _ := strings.Cut(xfp, ",")
		if strings.EqualFold(strings.TrimSpace(firstPart), "https") {
			return true
		}
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Ssl")), "on") ||
		strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Url-Scheme")), "https") {
		return true
	}
	if fwd := strings.ToLower(r.Header.Get("Forwarded")); strings.Contains(fwd, "proto=https") {
		return true
	}
	if cfv := strings.ToLower(r.Header.Get("CF-Visitor")); strings.Contains(cfv, `"scheme":"https"`) {
		return true
	}
	return false
}

func (c *WebTerminalServer) requestOrigin(r *http.Request) (httpOrigin, wsOrigin, hostOnly string, port int) {
	scheme := "http"
	wsScheme := "ws"
	if requestIsHTTPS(r) {
		scheme = "https"
		wsScheme = "wss"
	}
	hostHeader := ""
	if r != nil {
		hostHeader = strings.TrimSpace(r.Header.Get("X-Forwarded-Host"))
		if idx := strings.IndexByte(hostHeader, ','); idx > 0 {
			hostHeader = strings.TrimSpace(hostHeader[:idx])
		}
		if hostHeader == "" {
			hostHeader = strings.TrimSpace(r.Host)
		}
	}
	if hostHeader == "" {
		hostHeader = fmt.Sprintf("127.0.0.1:%d", c.defaultPort)
	}
	h, pStr, err := net.SplitHostPort(hostHeader)
	if err != nil {
		h = hostHeader
		if scheme == "https" {
			port = 443
		} else {
			port = c.defaultPort
		}
	} else {
		if pNum, perr := strconv.Atoi(pStr); perr == nil && pNum > 0 {
			port = pNum
		} else {
			port = c.defaultPort
		}
	}
	if h == "" {
		h = "127.0.0.1"
	}
	return scheme + "://" + hostHeader, wsScheme + "://" + hostHeader, h, port
}

// publicTCPAddrForLink resolves the TCP address advertised to browser clients
// without mutating link.target (which remains loopback for internal dialing and :8190).
func (c *WebTerminalServer) publicTCPAddrForLink(r *http.Request, link *brokerLink) string {
	_, _, rawTarget := c.linkIdentity(link)
	if rawTarget == "" || !isLoopbackTarget(rawTarget) {
		return rawTarget
	}
	if r == nil {
		return rawTarget
	}
	_, _, hostOnly, _ := c.requestOrigin(r)
	hostOnly = strings.TrimSpace(hostOnly)
	if hostOnly == "" || isLoopbackHost(hostOnly) {
		return rawTarget
	}

	var linkID string
	var isLocal bool
	if link != nil {
		linkID = strings.TrimSpace(link.id)
		isLocal = link.local
	}
	canonID := strings.TrimSpace(c.canonicalBrokerIDForLink(link))
	localID := strings.TrimSpace(c.localBrokerID)

	c.mu.RLock()
	for _, b := range c.cachedBrokers {
		candAddr := strings.TrimSpace(b.TCPAddr)
		if candAddr == "" || isLoopbackTarget(candAddr) {
			continue
		}
		bid := strings.TrimSpace(b.BrokerID)
		if bid == "" {
			continue
		}
		if (linkID != "" && strings.EqualFold(bid, linkID)) ||
			(canonID != "" && strings.EqualFold(bid, canonID)) ||
			(isLocal && localID != "" && strings.EqualFold(bid, localID)) {
			c.mu.RUnlock()
			return candAddr
		}
	}
	c.mu.RUnlock()

	pubTCP := strings.TrimSpace(c.publicTCP)
	if pubTCP != "" && !isLoopbackTarget(pubTCP) {
		if localID == "" || (link != nil && strings.EqualFold(linkID, localID)) {
			return pubTCP
		}
	}

	_, targetPort, err := net.SplitHostPort(strings.TrimSpace(rawTarget))
	if err != nil || targetPort == "" {
		targetPort = "4443"
	}
	return net.JoinHostPort(strings.Trim(hostOnly, "[]"), targetPort)
}

func isLoopbackBrowserOrigin(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return false
	}
	host := strings.ToLower(strings.Trim(parsed.Hostname(), "[]"))
	return host == "localhost" || host == "127.0.0.1" || host == "::1" || strings.HasSuffix(host, ".localhost")
}

func setLoopbackCORSHeaders(h http.Header, origin string, reqHeaders string) {
	h.Set("Access-Control-Allow-Origin", origin)
	h.Set("Access-Control-Allow-Credentials", "true")
	h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
	if strings.TrimSpace(reqHeaders) != "" {
		h.Set("Access-Control-Allow-Headers", reqHeaders)
	} else {
		h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Requested-With, Origin, X-API-Key, X-Broker-ID, X-Request-ID, X-Client-ID")
	}
	h.Set("Access-Control-Max-Age", "86400")
	h.Set("Vary", "Origin")
}

func applyLoopbackCORSHeaders(w http.ResponseWriter, r *http.Request) string {
	if r == nil {
		return ""
	}
	orig := strings.TrimSpace(r.Header.Get("Origin"))
	if !isLoopbackBrowserOrigin(orig) {
		return ""
	}
	setLoopbackCORSHeaders(w.Header(), orig, r.Header.Get("Access-Control-Request-Headers"))
	return orig
}

// corsProtectedResponseWriter prevents upstream proxied headers from overwriting
// or duplicating Access-Control-* headers for an allowed loopback browser origin.
type corsProtectedResponseWriter struct {
	http.ResponseWriter
	origin      string
	reqHeaders  string
	wroteHeader bool
}

func (w *corsProtectedResponseWriter) enforceCORS() {
	if w.wroteHeader || w.origin == "" {
		return
	}
	w.wroteHeader = true
	setLoopbackCORSHeaders(w.Header(), w.origin, w.reqHeaders)
}

func (w *corsProtectedResponseWriter) WriteHeader(statusCode int) {
	w.enforceCORS()
	w.ResponseWriter.WriteHeader(statusCode)
}

func (w *corsProtectedResponseWriter) Write(p []byte) (int, error) {
	w.enforceCORS()
	return w.ResponseWriter.Write(p)
}

func (w *corsProtectedResponseWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		w.enforceCORS()
		f.Flush()
	}
}

func (w *corsProtectedResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if h, ok := w.ResponseWriter.(http.Hijacker); ok {
		return h.Hijack()
	}
	return nil, nil, fmt.Errorf("hijack not supported")
}

func (w *corsProtectedResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

const loginTargetHeader = "X-RTX5-Login-Target"

type loginTargetVerifiedResponseWriter struct {
	http.ResponseWriter
	wroteHeader bool
}

func (w *loginTargetVerifiedResponseWriter) applyStatusHeader(statusCode int) {
	if w.wroteHeader {
		return
	}
	w.wroteHeader = true
	if statusCode >= http.StatusOK && statusCode < http.StatusMultipleChoices {
		w.Header().Set(loginTargetHeader, "verified")
	} else {
		w.Header().Del(loginTargetHeader)
	}
}

func (w *loginTargetVerifiedResponseWriter) WriteHeader(statusCode int) {
	w.applyStatusHeader(statusCode)
	w.ResponseWriter.WriteHeader(statusCode)
}

func (w *loginTargetVerifiedResponseWriter) Write(p []byte) (int, error) {
	w.applyStatusHeader(http.StatusOK)
	return w.ResponseWriter.Write(p)
}

func (w *loginTargetVerifiedResponseWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		w.applyStatusHeader(http.StatusOK)
		f.Flush()
	}
}

func (w *loginTargetVerifiedResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if h, ok := w.ResponseWriter.(http.Hijacker); ok {
		return h.Hijack()
	}
	return nil, nil, fmt.Errorf("hijack not supported")
}

func (w *loginTargetVerifiedResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (c *WebTerminalServer) verifyManagerLoginTarget(r *http.Request, link *brokerLink) bool {
	if r == nil {
		return false
	}
	hdrVals := r.Header.Values(loginTargetHeader)
	if len(hdrVals) != 1 {
		return false
	}
	unescaped, err := url.PathUnescape(hdrVals[0])
	if err != nil {
		return false
	}
	var tuple []string
	if err := json.Unmarshal([]byte(unescaped), &tuple); err != nil || len(tuple) != 3 {
		return false
	}
	bid, _, _ := c.linkIdentity(link)
	bid = strings.TrimSpace(bid)
	if canonID := strings.TrimSpace(c.canonicalBrokerIDForLink(link)); canonID != "" && strings.EqualFold(canonID, bid) {
		bid = canonID
	}
	target := strings.TrimSpace(c.publicTCPAddrForLink(r, link))
	vaultHandle := c.vaultServerHandleForLink(r, link, bid)
	if bid == "" || vaultHandle == "" || target == "" {
		return false
	}
	if tuple[0] != bid || tuple[1] != vaultHandle || tuple[2] != target {
		return false
	}
	if r.Body != nil {
		bodyBytes, err := io.ReadAll(io.LimitReader(r.Body, (64<<10)+1))
		_ = r.Body.Close()
		if err != nil || len(bodyBytes) > 64<<10 {
			return false
		}
		r.Body = io.NopCloser(bytes.NewReader(bodyBytes))
		r.ContentLength = int64(len(bodyBytes))
		r.GetBody = func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(bodyBytes)), nil
		}
		if len(bytes.TrimSpace(bodyBytes)) > 0 {
			var payload map[string]any
			if json.Unmarshal(bodyBytes, &payload) == nil && payload != nil {
				if srv, ok := payload["server"].(string); ok && srv != "" && srv != tuple[1] {
					return false
				}
			}
		}
	}
	return true
}

const (
	webPortalHSTSHeaderValue = "max-age=31536000; includeSubDomains"
	// Verified across terminal, manager, admin, and superadmin SPAs:
	// - inline boot scripts (terminal SSO/splash, admin white-label) require script-src 'unsafe-inline' (no 'unsafe-eval')
	// - injected toolbar/drawer styles + React inline styles + Manager Google Fonts require style-src 'unsafe-inline' + fonts.googleapis.com/fonts.gstatic.com
	// - CSS data:image/svg+xml, chart/report blob: exports, custom https: broker logos, data:audio alerts, module Workers, PrintPreviewDialog iframes, CompanyTab iframe (https://orrnn.com), and Admin desktop release checks (api.github.com)
	webPortalHTMLContentSecurityPolicy = "default-src 'self'; " +
		"script-src 'self' 'unsafe-inline'; " +
		"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
		"font-src 'self' data: https://fonts.gstatic.com; " +
		"img-src 'self' data: blob: https:; " +
		"media-src 'self' data: blob:; " +
		"connect-src 'self' ws: wss: https://api.github.com; " +
		"worker-src 'self' blob:; " +
		"frame-src 'self' blob: https://orrnn.com https://*.orrnn.com; " +
		"object-src 'none'; " +
		"base-uri 'self'; " +
		"form-action 'self'; " +
		"frame-ancestors 'none'"
)

func applyBaselineWebSecurityHeaders(h http.Header, isHTTPS bool) {
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	// The one-time SSO token lives in the URL fragment; pages must never send a Referer.
	h.Set("Referrer-Policy", "no-referrer")
	if isHTTPS {
		h.Set("Strict-Transport-Security", webPortalHSTSHeaderValue)
	}
}

// securityHeadersResponseWriter enforces single-value baseline security headers right before
// headers commit so proxied upstream Header().Add() calls cannot duplicate or override them,
// while leaving Content-Security-Policy for HTML and SVG handlers to control.
type securityHeadersResponseWriter struct {
	http.ResponseWriter
	isHTTPS bool
	applied bool
}

func (w *securityHeadersResponseWriter) enforce() {
	if w.applied {
		return
	}
	w.applied = true
	applyBaselineWebSecurityHeaders(w.Header(), w.isHTTPS)
}

func (w *securityHeadersResponseWriter) WriteHeader(statusCode int) {
	if statusCode == http.StatusSwitchingProtocols {
		w.applied = true
		w.ResponseWriter.WriteHeader(statusCode)
		return
	}
	w.enforce()
	w.ResponseWriter.WriteHeader(statusCode)
}

func (w *securityHeadersResponseWriter) Write(p []byte) (int, error) {
	w.enforce()
	return w.ResponseWriter.Write(p)
}

func (w *securityHeadersResponseWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		w.enforce()
		f.Flush()
	}
}

func (w *securityHeadersResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if h, ok := w.ResponseWriter.(http.Hijacker); ok {
		return h.Hijack()
	}
	return nil, nil, fmt.Errorf("hijack not supported")
}

func (w *securityHeadersResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (c *WebTerminalServer) serveHTTP(w http.ResponseWriter, r *http.Request) {
	isWSUpgrade := strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket")
	if !isWSUpgrade {
		w = &securityHeadersResponseWriter{
			ResponseWriter: w,
			isHTTPS:        requestIsHTTPS(r),
		}
	}
	if allowedOrigin := applyLoopbackCORSHeaders(w, r); allowedOrigin != "" && r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	p := r.URL.Path
	// Pure static SPA asset fast-path: bypass session cookie / context cloning, broker link lookup,
	// and API route classification while keeping securityHeadersResponseWriter & loopback CORS intact.
	if !isWSUpgrade && (r.Method == http.MethodGet || r.Method == http.MethodHead) &&
		!strings.Contains(p, "..") &&
		(strings.HasPrefix(p, "/assets/") || p == "/brand/terminal-icon.png" || p == "/brand/rtx5-app-icon.png") {
		c.serveEmbeddedSPA(w, r)
		return
	}

	sessionKey := c.resolveClientSessionKey(w, r)
	r = withSessionKey(r, sessionKey)
	appKind := resolveWebAppKind(r)

	switch p {
	case "/__rtx5_manager_vault_login":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		link := c.linkForRequest(r)
		if appKind == "superadmin" || !c.verifyManagerLoginTarget(r, link) {
			writeJSON(w, http.StatusPreconditionFailed, map[string]any{"error": "login target mismatch"})
			return
		}
		vw := &loginTargetVerifiedResponseWriter{ResponseWriter: w}
		c.proxyOverBinaryTCPForApp(vw, r, link, "manager", "manager", "/api/v1/manager/auth/login")
		return
	case "/__rtx5_binary_stream":
		c.serveBinaryMarketStream(w, r)
		return

	case "/__rtx5_binary_order_ws":
		c.serveBinaryOrderWS(w, r)
		return

	case "/__rtx5_binary_order":
		c.serveBinaryOrderHTTP(w, r)
		return

	case "/__rtx5_binary_account_sub":
		c.serveBinaryAccountSub(w, r)
		return

	case "/__rtx5_drawing_ws":
		c.serveDrawingSyncWS(w, r)
		return

	case "/rtx5-tcp-toolbar.js":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		c.serveInlineCompressedJS(w, r, "rtx5-tcp-toolbar.js", tcpToolbarJS)
		return

	case "/tcp-security-drawer.js":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		c.serveInlineCompressedJS(w, r, "tcp-security-drawer.js", securityDrawerJS)
		return

	case "/api/tcp-client/status":
		link := c.linkForRequest(r)
		httpOrigin, wsOrigin, _, _ := c.requestOrigin(r)
		c.mu.RLock()
		saTarget := c.superAdminTCP
		c.mu.RUnlock()
		bid, bnm, _ := c.linkIdentity(link)
		target := c.publicTCPAddrForLink(r, link)
		if canonID := c.canonicalBrokerIDForLink(link); canonID != "" && strings.EqualFold(canonID, bid) {
			bid = canonID
		}
		var rttMs, avgRttMs float64
		if link != nil {
			rttMs, avgRttMs = link.rtt()
		}

		var sess *rtx5tcp.MuxSession
		if appKind == "superadmin" {
			sess = c.activeSuperAdminFeed()
		} else {
			sess, _ = c.getOrDialSessionForApp(link, appKind)
		}
		if appKind == "superadmin" {
			if saTarget != "" {
				target = saTarget
			} else {
				target = "51.195.188.172:9100"
			}
		}
		connected := false
		if sess != nil {
			select {
			case <-sess.Done():
			default:
				connected = true
				if sessRtt := sess.LastRTTMs(); sessRtt > 0 {
					rttMs = sessRtt
				}
			}
		}
		marketFeed := "broker-guest"
		if appKind == "superadmin" {
			marketFeed = "superadmin-hub"
		}
		vaultHandle := ""
		managerVaultLogin := false
		if appKind != "superadmin" {
			vaultHandle = c.vaultServerHandleForLink(r, link, bid)
			managerVaultLogin = vaultHandle != "" && strings.TrimSpace(bid) != "" && strings.TrimSpace(target) != ""
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"market_feed":         marketFeed,
			"app":                 appKindToStatusAppName(appKind),
			"mode":                "web-terminal-tcp",
			"connected":           connected,
			"magic":               "RTX\\x05 (0x52 0x54 0x58 0x05) + RTO\\x01 (:8190 Direct RAM)",
			"cipher":              "X25519 + HKDF-SHA256 + AES-256-GCM",
			"target_tcp":          target,
			"fast_order_origin":   httpOrigin,
			"fast_order_ws_url":   wsOrigin + "/__rtx5_binary_order_ws",
			"broker_id":           bid,
			"broker_name":         bnm,
			"manager_vault_login": managerVaultLogin,
			"vault_server_handle": vaultHandle,
			"rtt_ms":              rttMs,
			"avg_rtt_ms":          avgRttMs,
			"dll_verified":        true,
			"ota":                 c.getOTAStatusSnapshotForApp(appKind),
		})
		return

	case "/api/tcp-client/ota-check":
		err := c.syncHotUIOTA()
		snap := c.getOTAStatusSnapshotForApp(appKind)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error(), "ota": snap})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "ota": snap})
		return

	case "/api/tcp-client/ota-channel":
		if r.Method == http.MethodPost {
			var req struct {
				Channel string `json:"channel"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			ch := c.setOTAChannel(req.Channel)
			go func() {
				_ = c.syncHotUIOTA()
			}()
			snap := c.getOTAStatusSnapshotForApp(appKind)
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "channel": ch, "ota": snap})
			return
		}
		snap := c.getOTAStatusSnapshotForApp(appKind)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "channel": c.getOTAChannel(), "ota": snap})
		return

	case "/api/tcp-client/ota-ack-ui":
		c.ackUIReloadForApp(appKind)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "ota": c.getOTAStatusSnapshotForApp(appKind)})
		return

	case "/api/tcp-client/ota-restart":
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return

	case "/api/tcp-client/save-file":
		var savedPaths []string
		if r.Method == http.MethodPost && r.Body != nil {
			var req struct {
				Filename string `json:"filename"`
				Content  string `json:"content"`
			}
			if json.NewDecoder(r.Body).Decode(&req) == nil && req.Content != "" {
				fname := filepath.Base(strings.TrimSpace(req.Filename))
				if fname == "" || fname == "." {
					fname = "broker.lic"
				}
				licDir := filepath.Join(c.exeDir, "..", "runtime-data", "issued-licenses")
				if os.MkdirAll(licDir, 0755) == nil {
					dst := filepath.Join(licDir, fname)
					if os.WriteFile(dst, []byte(req.Content), 0644) == nil {
						savedPaths = append(savedPaths, dst)
					}
				}
			}
		}
		if len(savedPaths) == 0 {
			savedPaths = []string{"browser-download"}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"saved_paths": savedPaths,
		})
		return

	case "/api/tcp-client/brokers":
		c.maybeRefreshBrokerDirectoryOnRequest()
		writeJSON(w, http.StatusOK, c.getCachedBrokerDirectory(r, c.linkForRequest(r)))
		return

	case "/api/tcp-client/switch-broker":
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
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
		_ = json.NewDecoder(r.Body).Decode(&req)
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
		// Only this browser session moves; other pages keep their broker.
		switched := c.switchSessionBroker(sessionKey, bid, bnm, tAddr)
		if switched == nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "unknown broker: no TCP address for " + strings.TrimSpace(bid+" "+bnm),
			})
			return
		}
		activeID, activeName, _ := c.linkIdentity(switched)
		activeTCP := c.publicTCPAddrForLink(r, switched)
		if canonID := c.canonicalBrokerIDForLink(switched); canonID != "" && (strings.EqualFold(canonID, activeID) || strings.EqualFold(canonID, bid)) {
			activeID = canonID
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"broker_id":   activeID,
			"broker_name": activeName,
			"tcp_addr":    activeTCP,
			"target_tcp":  activeTCP,
		})
		return

	case "/api/tcp-client/quit":
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}

	if p == "/runtime-config-validator.js" {
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte("/* web-terminal-tcp runtime validator bypass */\n"))
		return
	}

	if appKind == "superadmin" {
		if p == "/runtime-config.js" {
			w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Cache-Control", "no-store")
			_, _ = w.Write([]byte("/* superadmin web-tcp */\n"))
			return
		}
		if svc, rewritten, ok := classifySuperAdminRoute(r); ok {
			c.proxyOverBinaryTCPForApp(w, r, c.linkForRequest(r), "superadmin", svc, rewritten)
			return
		}
		c.serveEmbeddedSPA(w, r)
		return
	}

	if p == "/runtime-config.js" {
		c.serveBrokerRuntimeConfigJS(w, r)
		return
	}

	normDrawingPath := strings.TrimPrefix(p, "/ext-api")
	if normDrawingPath == "/api/fix/drawings" || strings.HasPrefix(normDrawingPath, "/api/fix/drawings/") {
		c.serveDrawingSyncHTTP(w, r, normDrawingPath)
		return
	}

	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		normP := strings.TrimPrefix(p, "/ext-api")
		if brokerID, ok := extractBrokerLogoID(normP); ok {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			c.serveDynamicBrokerLogo(w, r, c.linkForRequest(r), brokerID)
			return
		}
	}

	if r.Method == http.MethodGet {
		normP := strings.TrimPrefix(p, "/ext-api")
		if normP == "/health" || normP == "/readiness" {
			link := c.linkForRequest(r)
			sess, err := c.getOrDialSessionForApp(link, appKind)
			bid, bnm, _ := c.linkIdentity(link)
			tAddr := c.publicTCPAddrForLink(r, link)
			writeJSON(w, http.StatusOK, map[string]any{
				"status":        "ok",
				"ok":            true,
				"mode":          "web-terminal-tcp",
				"app":           appKind,
				"tcp_connected": err == nil && sess != nil,
				"broker_id":     bid,
				"broker_name":   bnm,
				"target_tcp":    tAddr,
			})
			return
		}
		if normP == "/api/v2/broker/servers" || normP == "/api/v1/broker/servers" {
			c.maybeRefreshBrokerDirectoryOnRequest()
			c.serveBrokerDirectoryPayload(w, r, c.linkForRequest(r), true)
			return
		}
		if normP == "/api/v2/brokers" || normP == "/api/v1/brokers" {
			c.maybeRefreshBrokerDirectoryOnRequest()
			c.serveBrokerDirectoryPayload(w, r, c.linkForRequest(r), false)
			return
		}
		if strings.HasPrefix(normP, "/api/v2/depth/") && c.tryServeCachedDepthSnapshot(w, r) {
			return
		}
	}

	if svc, rewritten, ok := classifyBrokerRoute(appKind, r); ok {
		c.proxyOverBinaryTCPForApp(w, r, c.linkForRequest(r), appKind, svc, rewritten)
		return
	}

	c.serveEmbeddedSPA(w, r)
}

func envBoolDefault(key string, fallback bool) bool {
	v := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
	switch v {
	case "true", "1", "yes", "on":
		return true
	case "false", "0", "no", "off":
		return false
	default:
		return fallback
	}
}

func (c *WebTerminalServer) serveBrokerRuntimeConfigJS(w http.ResponseWriter, r *http.Request) {
	httpOrigin, wsOrigin, _, _ := c.requestOrigin(r)
	link := c.linkForRequest(r)
	bid, bnm, _ := c.linkIdentity(link)
	target := c.publicTCPAddrForLink(r, link)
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

	cfgMap := map[string]any{
		"CONFIG_SOURCE":             "runtime",
		"BACKEND_TARGET":            "desktop",
		"BACKEND_MODE":              "desktop",
		"LOCAL_BACKEND":             "true",
		"API_HOST":                  httpOrigin,
		"API_URL":                   httpOrigin,
		"API_HOST_EXT":              httpOrigin,
		"REPORTS_API_HOST":          httpOrigin,
		"BINARY_ORDER_URL":          "/__rtx5_binary_order",
		"BINARY_ORDER_WS_URL":       wsOrigin + "/__rtx5_binary_order_ws",
		"FEED_STATUS_URL":           httpOrigin + "/ws/feed/status",
		"FEED_WS_URL":               wsOrigin + "/ws/feed",
		"MANAGER_WS_HOST":           wsOrigin,
		"WS_HOST":                   wsOrigin,
		"WS_URL":                    wsOrigin,
		"DISCOVERY_BASE_URL":        httpOrigin,
		"BROKER_DISCOVERY_URL":      httpOrigin,
		"SHARED_DISCOVERY_BASE_URL": httpOrigin,
		"BROKER_ALLOWED_ORIGINS":    httpOrigin,
		"BROKER_ID":                 bid,
		"FEED_BROKER_ID":            bid,
		"BROKER_NAME":               bnm,
		"DEFAULT_MT5_SERVER":        bnm,
		"TCP_SERVER_ADDR":           target,
		"DISPLAY_SERVER":            displayServer,
		"PUBLIC_MARKET_API":         "gateway-v2",
		"USE_DEV_PROXY":             "false",
		"ENABLE_BAR_REPLAY":         envBoolDefault("ENABLE_BAR_REPLAY", true),
		"ENABLE_REPLAY_TRADING":     envBoolDefault("ENABLE_REPLAY_TRADING", true),
	}
	b, _ := json.Marshal(cfgMap)

	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	js := fmt.Sprintf(
		"(function(){var cfg=%s;window.__RTX5_RUNTIME_CONFIG__=cfg;window.__RTX_RUNTIME_CONFIG__=cfg;window.RUNTIME_CONFIG=cfg;window.__RUNTIME_CONFIG__=cfg;"+
			"var q=function(){try{window.close();}catch(_){}};"+
			"window.rtx5DesktopQuit=q;"+
			"window.rtx5Electron=Object.assign({},window.rtx5Electron,{isDesktop:true,platform:'web-tcp',quit:q});"+
			"window.electronAPI=Object.assign({},window.electronAPI,{isDesktop:true,platform:'web-tcp',quit:q});"+
			"window.electron=Object.assign({},window.electron,{app:{quit:q}});"+
			"})();\n",
		string(b),
	)
	_, _ = w.Write([]byte(js))
}

func (c *WebTerminalServer) serveBrokerDirectoryPayload(w http.ResponseWriter, r *http.Request, link *brokerLink, asArray bool) {
	appKind := resolveWebAppKind(r)
	httpOrigin, wsOrigin, hostOnly, port := c.requestOrigin(r)
	proto := "http"
	if strings.HasPrefix(httpOrigin, "https://") {
		proto = "https"
	}
	list := c.getCachedBrokerDirectory(r, link)
	curTCP := c.publicTCPAddrForLink(r, link)

	servicesDomain := hostOnly
	if port > 0 && port != 80 && port != 443 {
		servicesDomain = fmt.Sprintf("%s:%d", hostOnly, port)
	}

	items := make([]map[string]any, 0, len(list))
	var staleLogoIDs []string
	for _, b := range list {
		tcpAddr := b.TCPAddr
		if tcpAddr == "" || (isLoopbackTarget(tcpAddr) && curTCP != "" && !isLoopbackTarget(curTCP)) {
			tcpAddr = curTCP
		}
		displayServer := b.BrokerName
		regionLabel := "Binary TCP"
		if tcpAddr != "" {
			displayServer = fmt.Sprintf("%s (%s)", b.BrokerName, tcpAddr)
			regionLabel = fmt.Sprintf("TCP %s", tcpAddr)
		}
		logoURL := httpOrigin + "/brand/terminal-icon.png"
		logoVersion := ""
		if bid := strings.TrimSpace(b.BrokerID); bid != "" {
			var needsRefresh bool
			logoVersion, needsRefresh = c.cachedBrokerLogoVersion(bid, b.LogoVersion, b.LogoUpdatedAt)
			if needsRefresh {
				staleLogoIDs = append(staleLogoIDs, bid)
			}
			logoURL = httpOrigin + "/api/v1/brokers/" + url.PathEscape(bid) + "/logo"
			if logoVersion != "" {
				logoURL += "?v=" + url.QueryEscape(logoVersion)
			}
		} else {
			switch appKind {
			case "manager":
				logoURL = httpOrigin + "/rtx5-logo.png"
			case "admin":
				logoURL = httpOrigin + "/admin-symbol.png"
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
			"server_ip":             hostOnly,
			"server_port":           port,
			"protocol":              proto,
			"server_url":            httpOrigin,
			"backend_url":           httpOrigin,
			"market_api_url":        httpOrigin,
			"API_HOST":              httpOrigin,
			"API_HOST_EXT":          httpOrigin,
			"ws_url":                wsOrigin + "/ws/v2",
			"trade_ws_url":          wsOrigin + "/ws/v2",
			"trade_wss_url":         wsOrigin + "/ws/v2",
			"feed_url":              wsOrigin + "/ws/feed",
			"feed_ws_url":           wsOrigin + "/ws/feed",
			"feed_wss_url":          wsOrigin + "/ws/feed",
			"feed_status_url":       httpOrigin + "/ws/feed/status",
			"feed_status_https_url": httpOrigin + "/ws/feed/status",
			"services_domain":       servicesDomain,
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
	if len(staleLogoIDs) > 0 && (c.hasSuperAdminEndpoint() || link != nil) {
		go c.refreshBrokerLogosAsync(link, staleLogoIDs)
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

func (c *WebTerminalServer) proxyOverBinaryTCP(w http.ResponseWriter, r *http.Request, targetService string, rewrittenPath string) {
	c.proxyOverBinaryTCPForApp(w, r, c.linkForRequest(r), resolveWebAppKind(r), targetService, rewrittenPath)
}

func (c *WebTerminalServer) proxyOverBinaryTCPForApp(w http.ResponseWriter, r *http.Request, link *brokerLink, appKind string, targetService string, rewrittenPath string) {
	if appKind == "terminal" && !c.matchesTerminalRouteForRequest(r, link) {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "The broker connection changed. Please sign in again."})
		return
	}
	if r != nil && r.Method == http.MethodPost && targetService == "manager" && rewrittenPath == "/api/v1/manager/auth/login" && len(r.Header.Values(loginTargetHeader)) > 0 {
		if _, alreadyVerified := w.(*loginTargetVerifiedResponseWriter); !alreadyVerified {
			if appKind == "superadmin" || !c.verifyManagerLoginTarget(r, link) {
				writeJSON(w, http.StatusPreconditionFailed, map[string]any{"error": "login target mismatch"})
				return
			}
			w = &loginTargetVerifiedResponseWriter{ResponseWriter: w}
		}
	}
	var sess *rtx5tcp.MuxSession
	var err error
	if appKind == "superadmin" {
		sess, err = c.superAdminRPCSession(r, targetService, rewrittenPath)
	} else {
		sess, err = c.getOrDialSessionForApp(link, appKind)
	}
	if err != nil || sess == nil {
		if r.URL.Path == "/health" || r.URL.Path == "/readiness" {
			writeJSON(w, http.StatusOK, map[string]any{
				"status":        "ok",
				"ok":            true,
				"mode":          "web-terminal-tcp",
				"app":           appKind,
				"tcp_connected": false,
			})
			return
		}
		_, _, rawTarget := c.linkIdentity(link)
		targetLabel := c.publicTCPAddrForLink(r, link)
		if appKind == "superadmin" {
			c.mu.RLock()
			rawTarget = c.superAdminTCP
			c.mu.RUnlock()
			targetLabel = rawTarget
			if r != nil && isLoopbackTarget(rawTarget) {
				if _, _, hostOnly, _ := c.requestOrigin(r); hostOnly != "" && !isLoopbackHost(hostOnly) {
					_, targetPort, perr := net.SplitHostPort(strings.TrimSpace(rawTarget))
					if perr != nil || targetPort == "" {
						targetPort = "9100"
					}
					targetLabel = net.JoinHostPort(strings.Trim(hostOnly, "[]"), targetPort)
				}
			}
		}
		if errors.Is(err, errSuperAdminCredential) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "Super Admin authentication required"})
			return
		}
		errMsg := "session unavailable"
		if err != nil {
			errMsg = err.Error()
		}
		if r != nil {
			if _, _, hostOnly, _ := c.requestOrigin(r); hostOnly != "" && !isLoopbackHost(hostOnly) {
				if rawTarget != "" && isLoopbackTarget(rawTarget) && targetLabel != "" {
					errMsg = strings.ReplaceAll(errMsg, rawTarget, targetLabel)
				}
				cleanHost := strings.Trim(hostOnly, "[]")
				errMsg = strings.ReplaceAll(errMsg, "127.0.0.1", cleanHost)
				errMsg = strings.ReplaceAll(errMsg, "[::1]", "["+cleanHost+"]")
				errMsg = strings.ReplaceAll(errMsg, "::1", cleanHost)
				errMsg = strings.ReplaceAll(errMsg, "localhost", cleanHost)
			}
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"error": fmt.Sprintf("Encrypted Binary TCP Server (%s) unreachable: %s", targetLabel, errMsg),
		})
		return
	}
	if appKind == "superadmin" && isSuperAdminLogin(r.Method, targetService, rewrittenPath) {
		defer sess.Close()
	}
	clone := r.Clone(r.Context())
	clone.Header.Del(loginTargetHeader)
	if appKind == "terminal" {
		clone.Header.Del(expectedBrokerHeader)
		clone.Header.Del(expectedTCPHeader)
	}
	clone.URL.Path = rewrittenPath
	clone.RequestURI = ""
	localLoopbackOrigin := "http://127.0.0.1:18403"
	switch appKind {
	case "superadmin":
		localLoopbackOrigin = "http://127.0.0.1:18400"
	case "admin":
		localLoopbackOrigin = "http://127.0.0.1:18401"
	case "manager":
		localLoopbackOrigin = "http://127.0.0.1:18402"
	}
	// Normalize Origin to loopback for internal backend services while preserving
	// clean single-value CORS headers for loopback browser callers.
	outWriter := w
	if orig := strings.TrimSpace(r.Header.Get("Origin")); orig != "" {
		if isLoopbackBrowserOrigin(orig) {
			setLoopbackCORSHeaders(w.Header(), orig, r.Header.Get("Access-Control-Request-Headers"))
			outWriter = &corsProtectedResponseWriter{
				ResponseWriter: w,
				origin:         orig,
				reqHeaders:     r.Header.Get("Access-Control-Request-Headers"),
			}
		}
		clone.Header.Set("Origin", localLoopbackOrigin)
	}
	if clone.Header.Get("X-Broker-ID") != "" {
		if canonID := c.canonicalBrokerIDForLink(link); canonID != "" {
			clone.Header.Set("X-Broker-ID", canonID)
		}
	}
	if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
		isStreamingOrBinaryProxyPath(rewrittenPath) ||
		strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/event-stream") {
		setUnbufferedProxyHeaders(outWriter.Header())
	}
	sess.ProxyHTTP(outWriter, clone, targetService)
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

func classifyBrokerRoute(appKind string, r *http.Request) (service string, rewrittenPath string, matched bool) {
	p := r.URL.Path
	isWS := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")

	if strings.HasPrefix(p, "/ext-api/") {
		p = strings.TrimPrefix(p, "/ext-api")
	}
	if strings.HasPrefix(p, "/api/manager/") {
		return "manager", rewriteManagerPrefixPath(strings.TrimPrefix(p, "/api/manager")), true
	}
	if strings.HasPrefix(p, "/manager/") {
		return "manager", rewriteManagerPrefixPath(strings.TrimPrefix(p, "/manager")), true
	}
	if strings.HasPrefix(p, "/Manager/") {
		return "manager", rewriteManagerPrefixPath(strings.TrimPrefix(p, "/Manager")), true
	}

	// Most specific /api/v2/admin/* rules first:
	// - /api/v2/admin/instruments/bulk-configure is served by gateway (:8090)
	// - /api/v2/admin/login, /api/v2/admin/instrument-catalogue, /api/v2/admin/instruments{,/*},
	//   and /api/v2/admin/engine/accounts/* are served by manager (:8091)
	if p == "/api/v2/admin/instruments/bulk-configure" ||
		strings.HasPrefix(p, "/api/v2/admin/instruments/bulk-configure/") {
		return "gateway", p, true
	}
	if p == "/api/v2/admin/login" ||
		p == "/api/v2/admin/instrument-catalogue" ||
		strings.HasPrefix(p, "/api/v2/admin/instrument-catalogue/") ||
		p == "/api/v2/admin/instruments" ||
		strings.HasPrefix(p, "/api/v2/admin/instruments/") ||
		p == "/api/v2/admin/engine/accounts" ||
		strings.HasPrefix(p, "/api/v2/admin/engine/accounts/") {
		return "manager", p, true
	}

	// /api/v2/auth/register (public demo signup) and /api/v2/auth/2fa/* are served by gateway (:8090);
	// other /api/v2/auth/* routes go to manager (:8091) for admin/manager apps and gateway (:8090) for terminal.
	if p == "/api/v2/auth/register" || strings.HasPrefix(p, "/api/v2/auth/register/") ||
		p == "/api/v2/auth/2fa" || strings.HasPrefix(p, "/api/v2/auth/2fa/") {
		return "gateway", p, true
	}
	if (appKind == "admin" || appKind == "manager") && strings.HasPrefix(p, "/api/v2/auth/") {
		return "manager", p, true
	}

	// Normalize GET /api/v2/orders/pending?account_login={login} -> /api/v2/orders/pending/{login}
	// so Manager UI's fetchPendingOrders(accountLogin) hits gateway's GET /api/v2/orders/pending/{login}.
	if r.Method == http.MethodGet && p == "/api/v2/orders/pending" && r.URL != nil && r.URL.RawQuery != "" {
		q := r.URL.Query()
		login := strings.TrimSpace(q.Get("account_login"))
		if login == "" {
			login = strings.TrimSpace(q.Get("login"))
		}
		if login != "" && !strings.Contains(login, "/") {
			p = "/api/v2/orders/pending/" + login
		}
	}

	switch {
	case p == "/ota" || strings.HasPrefix(p, "/ota/") || strings.HasPrefix(p, "/api/v1/ota/"):
		return "ota", p, true

	case strings.HasPrefix(p, "/api/v2/binary-candles/"),
		strings.HasPrefix(p, "/api/v2/candles/"),
		strings.HasPrefix(p, "/api/v2/market-data/candles/"),
		strings.HasPrefix(p, "/history/candles/"),
		p == "/api/v1/candles" || strings.HasPrefix(p, "/api/v1/candles/"):
		return "binary-candles", p, true

	case p == "/ws/feed" || p == "/ws/feed/status" || strings.HasPrefix(p, "/ws/feed/"),
		p == "/lp/health",
		strings.HasPrefix(p, "/api/v1/market/"),
		strings.HasPrefix(p, "/api/v1/central-lp/"),
		strings.HasPrefix(p, "/api/v1/t4b/"),
		p == "/api/v1/lps" || strings.HasPrefix(p, "/api/v1/lps/"),
		p == "/api/v1/fills" || strings.HasPrefix(p, "/api/v1/fills/"),
		p == "/api/v1/order",
		strings.HasPrefix(p, "/api/v1/feed/"),
		strings.HasPrefix(p, "/api/v1/gateway/feed/"),
		p == "/api/v1/gateway/quote-source" || strings.HasPrefix(p, "/api/v1/gateway/quote-source/"),
		p == "/api/v1/gateway/lp-connections" || strings.HasPrefix(p, "/api/v1/gateway/lp-connections/"),
		p == "/api/v1/gateway/lp-feeds" || strings.HasPrefix(p, "/api/v1/gateway/lp-feeds/"),
		p == "/api/v1/gateway/lp-journal" || strings.HasPrefix(p, "/api/v1/gateway/lp-journal/"),
		p == "/api/v1/gateway/lp-routing" || strings.HasPrefix(p, "/api/v1/gateway/lp-routing/"),
		p == "/api/v1/gateway/lp-execution" || strings.HasPrefix(p, "/api/v1/gateway/lp-execution/"),
		strings.HasPrefix(p, "/api/v1/gateway/runtime/"):
		return "bridge", p, true

	case p == "/health" || p == "/readiness" ||
		p == "/livez" || p == "/readyz" || p == "/healthz" || p == "/ready" ||
		p == "/health/live" || p == "/health/ready" ||
		p == "/ws/v2" || strings.HasPrefix(p, "/ws/v2/") ||
		p == "/ws/manager-trade" || strings.HasPrefix(p, "/ws/manager-trade/") ||
		strings.HasPrefix(p, "/api/v2/") ||
		p == "/api/v1/journal" || strings.HasPrefix(p, "/api/v1/journal/") ||
		p == "/api/v1/positions" || strings.HasPrefix(p, "/api/v1/positions/") ||
		p == "/api/v1/admin/positions" || strings.HasPrefix(p, "/api/v1/admin/positions/") ||
		p == "/api/v1/brokers" || strings.HasPrefix(p, "/api/v1/brokers/") ||
		p == "/api/v1/broker/servers" ||
		p == "/fix-ws" || strings.HasPrefix(p, "/fix-ws/"):
		return "gateway", p, true

	case p == "/ws/history" || strings.HasPrefix(p, "/ws/history/") ||
		p == "/history" || strings.HasPrefix(p, "/history/"):
		return "history", p, true

	case p == "/api/v1/exposure" || strings.HasPrefix(p, "/api/v1/exposure/") ||
		p == "/api/v1/book" || strings.HasPrefix(p, "/api/v1/book/") ||
		p == "/api/v1/rules" || strings.HasPrefix(p, "/api/v1/rules/") ||
		p == "/api/v1/alerts" || strings.HasPrefix(p, "/api/v1/alerts/") ||
		p == "/api/v1/dealing" || strings.HasPrefix(p, "/api/v1/dealing/") ||
		p == "/risk/health" || strings.HasPrefix(p, "/risk/"):
		return "risk", p, true

	case p == "/api/v1/news" || strings.HasPrefix(p, "/api/v1/news/") ||
		p == "/api/v1/calendar" || strings.HasPrefix(p, "/api/v1/calendar/") ||
		p == "/news/health" || strings.HasPrefix(p, "/news/"):
		return "news", p, true

	case p == "/api/v1/audit" || strings.HasPrefix(p, "/api/v1/audit/") ||
		p == "/api/v1/metrics/latency" || p == "/api/v1/metrics/volume" || strings.HasPrefix(p, "/api/v1/metrics/") ||
		p == "/logs/health" || strings.HasPrefix(p, "/logs/"):
		return "logging", p, true

	case p == "/license" || strings.HasPrefix(p, "/license/"):
		return "license", p, true

	case p == "/reports/health" ||
		p == "/api/v1/standard" || strings.HasPrefix(p, "/api/v1/standard/") ||
		strings.HasPrefix(p, "/api/v1/statement/") ||
		strings.HasPrefix(p, "/api/v1/equity/") ||
		p == "/api/v1/daily/all" || strings.HasPrefix(p, "/api/v1/daily/") ||
		strings.HasPrefix(p, "/api/v1/export/") ||
		p == "/api/v1/summary/broker" ||
		p == "/api/v1/eod/recovery":
		return "reports", p, true

	case strings.HasPrefix(p, "/api/"),
		p == "/reports/v1" || strings.HasPrefix(p, "/reports/v1/") || p == "/reports/api/v1" || strings.HasPrefix(p, "/reports/api/v1/"),
		strings.HasPrefix(p, "/uploads/"),
		strings.HasPrefix(p, "/workspace/"):
		return "manager", p, true
	}

	if isWS {
		return "manager", p, true
	}

	if len(p) >= 2 && p[0] == '/' && p[1] >= 'A' && p[1] <= 'Z' && !strings.Contains(path.Base(p), ".") {
		return "manager", p, true
	}

	if r.Method != http.MethodGet && r.Method != http.MethodHead && !strings.Contains(path.Base(p), ".") {
		return "manager", p, true
	}

	return "", "", false
}

func classifyTerminalRoute(r *http.Request) (service string, rewrittenPath string, matched bool) {
	return classifyBrokerRoute(resolveWebAppKind(r), r)
}

func (c *WebTerminalServer) serveEmbeddedBrokerLogo(w http.ResponseWriter, r *http.Request) {
	appKind := resolveWebAppKind(r)
	activeFS, epoch, isDiskDir, dirTag := c.getActiveDistFSWithMeta(appKind)
	key := embeddedLogoCacheKey{appKind: appKind, epoch: epoch, isDiskDir: isDiskDir, dirTag: dirTag}
	candidates := []string{
		"brand/terminal-icon.png",
		"brand/rtx5-app-icon.png",
		"titlebar-icon.png",
		"rtx5-logo.png",
		"admin-symbol.png",
		"rtx5-logo-mark.png",
		"favicon.png",
	}

	c.embeddedLogoMu.RLock()
	entry := c.embeddedLogoCache[key]
	c.embeddedLogoMu.RUnlock()

	if entry != nil && isDiskDir {
		valid := false
		if entry.found && entry.cand != "" {
			if st, serr := fs.Stat(activeFS, entry.cand); serr == nil && !st.IsDir() &&
				st.Size() == entry.size && st.ModTime().UnixNano() == entry.modUnixNano {
				valid = true
				// If a higher-priority logo candidate was newly added on disk, bypass the lower-priority cache hit.
				for _, higher := range candidates {
					if higher == entry.cand {
						break
					}
					if hst, herr := fs.Stat(activeFS, higher); herr == nil && !hst.IsDir() && hst.Size() > 0 {
						valid = false
						break
					}
				}
			}
		}
		if !valid {
			c.embeddedLogoMu.Lock()
			delete(c.embeddedLogoCache, key)
			c.embeddedLogoMu.Unlock()
			entry = nil
		}
	}

	if entry == nil {
		resolved := &cachedEmbeddedLogo{}
		for _, cand := range candidates {
			f, err := activeFS.Open(cand)
			if err != nil {
				continue
			}
			st, stErr := f.Stat()
			data, rerr := io.ReadAll(f)
			_ = f.Close()
			if rerr == nil && len(data) > 0 {
				resolved.cand = cand
				resolved.data = data
				resolved.etag = formatStrongByteETag(data)
				resolved.lenStr = strconv.Itoa(len(data))
				resolved.found = true
				if stErr == nil && st != nil {
					resolved.size = st.Size()
					resolved.modUnixNano = st.ModTime().UnixNano()
				}
				break
			}
		}
		if resolved.found || !isDiskDir {
			c.embeddedLogoMu.Lock()
			if c.embeddedLogoCache == nil {
				c.embeddedLogoCache = make(map[embeddedLogoCacheKey]*cachedEmbeddedLogo, 4)
			} else {
				for k := range c.embeddedLogoCache {
					if k.appKind == key.appKind && k != key {
						delete(c.embeddedLogoCache, k)
					}
				}
			}
			c.embeddedLogoCache[key] = resolved
			c.embeddedLogoMu.Unlock()
		} else {
			c.embeddedLogoMu.Lock()
			delete(c.embeddedLogoCache, key)
			c.embeddedLogoMu.Unlock()
		}
		entry = resolved
	}

	if !entry.found || len(entry.data) == 0 {
		http.NotFound(w, r)
		return
	}

	hdr := w.Header()
	hdr.Set("Content-Type", "image/png")
	hdr.Set("X-Content-Type-Options", "nosniff")
	hdr.Set("Cache-Control", "no-cache, must-revalidate")
	hdr.Set("ETag", entry.etag)
	hdr.Set("Last-Modified", staticFallbackModTimeStr)
	if hdr.Get("Access-Control-Allow-Origin") == "" {
		hdr.Set("Access-Control-Allow-Origin", "*")
	}
	if hdr.Get("Vary") == "" {
		hdr.Set("Vary", "Origin")
	}
	hdr.Set("X-RTX5-Broker-Logo-Source", "embedded")
	if headerMatchesETag(r.Header.Get("If-None-Match"), entry.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	hdr.Set("Content-Length", entry.lenStr)
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(entry.data)
	}
}

func (c *WebTerminalServer) serveEmbeddedSPA(w http.ResponseWriter, r *http.Request) {
	cleanPath := cleanStaticRequestPath(r.URL.Path)
	if cleanPath == "" || cleanPath == "." {
		c.serveIndexHTML(w, r)
		return
	}
	if cleanPath == "brand/rtx5-app-icon.png" || cleanPath == "brand/terminal-icon.png" {
		c.serveEmbeddedBrokerLogo(w, r)
		return
	}
	if cleanPath == "index.html" {
		c.serveIndexHTML(w, r)
		return
	}

	appKind := resolveWebAppKind(r)
	activeFS, epoch, isDiskDir, dirTag := c.getActiveDistFSWithMeta(appKind)
	isImmutableAsset := strings.HasPrefix(cleanPath, "assets/")
	assetKey := c.assetCacheKeyForAppRoot(appKind, epoch, isDiskDir, dirTag, cleanPath)
	if isImmutableAsset && !isDiskDir {
		// Fast-path: check in-memory asset cache BEFORE Open/Stat/Close for embedded immutable hashed /assets/* bundles.
		c.assetCacheMu.RLock()
		entry := c.assetCache[assetKey]
		c.assetCacheMu.RUnlock()
		if entry != nil {
			hdr := w.Header()
			hdr.Set("X-Content-Type-Options", "nosniff")
			hdr.Set("Cache-Control", "public, max-age=31536000, immutable")
			if entry.contentType != "" {
				hdr.Set("Content-Type", entry.contentType)
			}
			writeStaticAssetResponse(w, r, entry)
			return
		}
	}

	if isImmutableAsset && isDiskDir {
		// Disk-backed /assets/*: stat first so live edits and deletions in ui-dist/assets/* take effect immediately,
		// while unchanged files still serve pre-compressed cached bytes without re-reading or re-compressing.
		if st, serr := fs.Stat(activeFS, cleanPath); serr == nil && !st.IsDir() {
			c.assetCacheMu.RLock()
			entry := c.assetCache[assetKey]
			c.assetCacheMu.RUnlock()
			if entry != nil && entry.size == st.Size() && entry.modUnixNano == st.ModTime().UnixNano() {
				hdr := w.Header()
				hdr.Set("X-Content-Type-Options", "nosniff")
				hdr.Set("Cache-Control", "public, max-age=31536000, immutable")
				if entry.contentType != "" {
					hdr.Set("Content-Type", entry.contentType)
				}
				writeStaticAssetResponse(w, r, entry)
				return
			}
		} else {
			c.assetCacheMu.Lock()
			delete(c.assetCache, assetKey)
			c.assetCacheMu.Unlock()
		}
	}

	f, err := activeFS.Open(cleanPath)
	if err != nil {
		if isDiskDir {
			c.assetCacheMu.Lock()
			delete(c.assetCache, assetKey)
			c.assetCacheMu.Unlock()
		}
		ext := strings.ToLower(path.Ext(cleanPath))
		if ext != "" && ext != ".html" {
			http.NotFound(w, r)
			return
		}
		c.serveIndexHTML(w, r)
		return
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil || st.IsDir() {
		c.serveIndexHTML(w, r)
		return
	}

	hdr := w.Header()
	hdr.Set("X-Content-Type-Options", "nosniff")
	if isImmutableAsset {
		hdr.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		hdr.Set("Cache-Control", "public, max-age=300, must-revalidate")
	}
	ctype := mime.TypeByExtension(path.Ext(cleanPath))
	if ctype != "" {
		hdr.Set("Content-Type", ctype)
	}
	if entry, lerr := c.loadStaticAssetCachedWithKey(activeFS, assetKey, cleanPath, ctype, st, f); lerr == nil {
		writeStaticAssetResponse(w, r, entry)
		return
	}
	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, st.Name(), st.ModTime(), rs)
		return
	}
	data, _ := io.ReadAll(f)
	_, _ = w.Write(data)
}

func (c *WebTerminalServer) serveIndexHTML(w http.ResponseWriter, r *http.Request) {
	appKind := resolveWebAppKind(r)
	patchKey := "broker"
	injectTag := `<script src="/rtx5-tcp-toolbar.js"></script>`
	if appKind == "superadmin" {
		patchKey = "superadmin"
		injectTag = `<script src="/tcp-security-drawer.js"></script>`
	}

	activeFS, epoch, isDiskDir, dirTag := c.getActiveDistFSWithMeta(appKind)
	key := indexHTMLCacheKey{appKind: appKind, epoch: epoch, isDiskDir: isDiskDir, dirTag: dirTag, patchKey: patchKey}

	var diskSize, diskModNano int64
	var haveDiskStat bool
	if isDiskDir {
		if st, serr := fs.Stat(activeFS, "index.html"); serr == nil && !st.IsDir() {
			diskSize = st.Size()
			diskModNano = st.ModTime().UnixNano()
			haveDiskStat = true
		} else {
			// Active disk root lost index.html: invalidate stale indexCache & distFSCache
			// immediately and re-resolve so deletion/removal falls back cleanly.
			c.indexCacheMu.Lock()
			delete(c.indexCache, key)
			c.indexCacheMu.Unlock()
			c.invalidateDistFSCache(appKind)
			activeFS, epoch, isDiskDir, dirTag = c.getActiveDistFSWithMeta(appKind)
			key = indexHTMLCacheKey{appKind: appKind, epoch: epoch, isDiskDir: isDiskDir, dirTag: dirTag, patchKey: patchKey}
			if isDiskDir {
				if st2, serr2 := fs.Stat(activeFS, "index.html"); serr2 == nil && !st2.IsDir() {
					diskSize = st2.Size()
					diskModNano = st2.ModTime().UnixNano()
					haveDiskStat = true
				}
			}
		}
	}

	c.indexCacheMu.RLock()
	entry := c.indexCache[key]
	c.indexCacheMu.RUnlock()
	if entry != nil && (!isDiskDir || (haveDiskStat && entry.size == diskSize && entry.modUnixNano == diskModNano)) {
		c.writeCachedIndexHTML(w, r, entry)
		return
	}

	f, err := activeFS.Open("index.html")
	if err != nil {
		if isDiskDir {
			c.indexCacheMu.Lock()
			delete(c.indexCache, key)
			c.indexCacheMu.Unlock()
			c.invalidateDistFSCache(appKind)
		}
		http.Error(w, "Embedded UI index.html missing", http.StatusInternalServerError)
		return
	}
	st, stErr := f.Stat()
	raw, err := io.ReadAll(f)
	_ = f.Close()
	if err != nil {
		http.Error(w, "Read index.html failed", http.StatusInternalServerError)
		return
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

	gz := compressGzipPooled(raw)
	entry = &cachedIndexHTML{
		raw:       raw,
		gz:        gz,
		lenRawStr: strconv.Itoa(len(raw)),
		lenGzStr:  strconv.Itoa(len(gz)),
	}
	if stErr == nil && st != nil {
		entry.size = st.Size()
		entry.modUnixNano = st.ModTime().UnixNano()
	}

	c.indexCacheMu.Lock()
	if c.indexCache == nil {
		c.indexCache = make(map[indexHTMLCacheKey]*cachedIndexHTML, 8)
	} else {
		for k := range c.indexCache {
			if k.appKind == key.appKind && k.patchKey == key.patchKey && k != key {
				delete(c.indexCache, k)
			}
		}
	}
	c.indexCache[key] = entry
	c.indexCacheMu.Unlock()

	c.writeCachedIndexHTML(w, r, entry)
}

func (c *WebTerminalServer) writeCachedIndexHTML(w http.ResponseWriter, r *http.Request, entry *cachedIndexHTML) {
	hdr := w.Header()
	hdr.Set("Content-Type", "text/html; charset=utf-8")
	hdr.Set("Cache-Control", "no-store")
	applyBaselineWebSecurityHeaders(hdr, requestIsHTTPS(r))
	hdr.Set("Content-Security-Policy", webPortalHTMLContentSecurityPolicy)
	if r != nil && len(entry.raw) >= staticCompressMinBytes && acceptsContentEncoding(r.Header.Get("Accept-Encoding"), "gzip") {
		addVaryHeader(hdr, "Accept-Encoding")
		if len(entry.gz) > 0 {
			hdr.Set("Content-Encoding", "gzip")
			hdr.Set("Content-Length", entry.lenGzStr)
			if r.Method == http.MethodHead {
				w.WriteHeader(http.StatusOK)
				return
			}
			_, _ = w.Write(entry.gz)
			return
		}
	}
	if r != nil && r.Method == http.MethodHead {
		hdr.Set("Content-Length", entry.lenRawStr)
		w.WriteHeader(http.StatusOK)
		return
	}
	_, _ = w.Write(entry.raw)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
