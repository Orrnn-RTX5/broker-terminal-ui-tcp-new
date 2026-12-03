package clientcore

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	maxBridgeBodyBytes  = 4096
	maxExternalURLLen   = 2048
	maxWindowTitleRunes = 256
	bridgeCSRFHeader    = "X-RTX5-Bridge-Token"
)

var dangerousDesktopExts = map[string]struct{}{
	".ade":         {},
	".adp":         {},
	".app":         {},
	".application": {},
	".appref-ms":   {},
	".bas":         {},
	".bat":         {},
	".chm":         {},
	".cmd":         {},
	".com":         {},
	".command":     {},
	".cpl":         {},
	".crt":         {},
	".der":         {},
	".desktop":     {},
	".dll":         {},
	".dmg":         {},
	".exe":         {},
	".fxp":         {},
	".gadget":      {},
	".hlp":         {},
	".hta":         {},
	".img":         {},
	".inf":         {},
	".ins":         {},
	".iso":         {},
	".isp":         {},
	".jar":         {},
	".js":          {},
	".jse":         {},
	".lnk":         {},
	".mde":         {},
	".msc":         {},
	".msi":         {},
	".msp":         {},
	".mst":         {},
	".ops":         {},
	".pcd":         {},
	".php":         {},
	".pif":         {},
	".pkg":         {},
	".pl":          {},
	".prf":         {},
	".prg":         {},
	".ps1":         {},
	".ps2":         {},
	".psc1":        {},
	".psd1":        {},
	".psm1":        {},
	".py":          {},
	".pyw":         {},
	".rb":          {},
	".reg":         {},
	".scf":         {},
	".scr":         {},
	".sh":          {},
	".shb":         {},
	".shs":         {},
	".tool":        {},
	".url":         {},
	".vb":          {},
	".vbe":         {},
	".vbs":         {},
	".vhd":         {},
	".vhdx":        {},
	".workflow":    {},
	".wsc":         {},
	".wsf":         {},
	".wsh":         {},
}

func containsControlChars(s string) bool {
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

func validateExternalURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("url is required")
	}
	if len(trimmed) > maxExternalURLLen {
		return "", errors.New("url exceeds maximum length")
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f || unicode.IsSpace(r) {
			return "", errors.New("url contains invalid whitespace or control characters")
		}
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid url: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", errors.New("only http and https URLs are allowed")
	}
	if u.User != nil {
		return "", errors.New("url must not contain userinfo")
	}
	if u.Host == "" || u.Hostname() == "" {
		return "", errors.New("url host is required")
	}
	u.Scheme = scheme
	return u.String(), nil
}

func hasIllegalColonInPath(p string, allowDrivePrefix bool) bool {
	if !strings.Contains(p, ":") {
		return false
	}
	if allowDrivePrefix && len(p) >= 3 &&
		((p[0] >= 'A' && p[0] <= 'Z') || (p[0] >= 'a' && p[0] <= 'z')) &&
		p[1] == ':' && (p[2] == '\\' || p[2] == '/') {
		return strings.Contains(p[2:], ":")
	}
	return true
}

func isPathWithinBase(baseDir, targetPath string) bool {
	rel, err := filepath.Rel(baseDir, targetPath)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func evalSymlinksExistingAncestor(target string) (string, error) {
	clean := filepath.Clean(target)
	var suffix []string
	cur := clean
	for {
		if _, err := os.Lstat(cur); err == nil {
			resolved, err := filepath.EvalSymlinks(cur)
			if err != nil {
				return "", err
			}
			for i := len(suffix) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, suffix[i])
			}
			return resolved, nil
		} else if !os.IsNotExist(err) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return "", fmt.Errorf("no existing ancestor for path %q", target)
		}
		suffix = append(suffix, filepath.Base(cur))
		cur = parent
	}
}

func resolveSafeDataPath(dataDir, requested string) (string, error) {
	baseInput := strings.TrimSpace(dataDir)
	reqInput := strings.TrimSpace(requested)
	if baseInput == "" {
		return "", errors.New("data directory is not configured")
	}
	if reqInput == "" {
		return "", errors.New("path is required")
	}
	if containsControlChars(baseInput) || containsControlChars(reqInput) {
		return "", errors.New("path contains invalid control characters")
	}
	if hasIllegalColonInPath(reqInput, filepath.IsAbs(reqInput)) {
		return "", errors.New("alternate data streams and colons are forbidden")
	}

	absBase, err := filepath.Abs(baseInput)
	if err != nil {
		return "", fmt.Errorf("invalid data directory: %w", err)
	}
	resolvedBase, err := evalSymlinksExistingAncestor(absBase)
	if err != nil {
		return "", fmt.Errorf("failed to resolve data directory: %w", err)
	}

	var absTarget string
	if !filepath.IsAbs(reqInput) {
		absTarget = filepath.Join(absBase, reqInput)
	} else {
		absTarget = filepath.Clean(reqInput)
	}
	if hasIllegalColonInPath(absTarget, filepath.VolumeName(absTarget) != "") {
		return "", errors.New("alternate data streams and colons are forbidden")
	}

	if !isPathWithinBase(absBase, absTarget) && !isPathWithinBase(resolvedBase, absTarget) {
		return "", errors.New("path must stay inside data directory")
	}

	resolvedTarget, err := evalSymlinksExistingAncestor(absTarget)
	if err != nil {
		return "", fmt.Errorf("failed to resolve target path: %w", err)
	}
	if hasIllegalColonInPath(resolvedTarget, filepath.VolumeName(resolvedTarget) != "") {
		return "", errors.New("alternate data streams and colons are forbidden")
	}
	if !isPathWithinBase(resolvedBase, resolvedTarget) {
		return "", errors.New("resolved path escapes data directory")
	}

	for _, candidate := range []string{absTarget, resolvedTarget} {
		trimmed := strings.TrimRight(candidate, ". ")
		ext := strings.ToLower(filepath.Ext(trimmed))
		if _, blocked := dangerousDesktopExts[ext]; blocked {
			return "", fmt.Errorf("opening executable or script file %q is forbidden", ext)
		}
	}

	return resolvedTarget, nil
}

func sanitizeWindowTitle(raw string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, raw)
	trimmed := strings.TrimSpace(cleaned)
	runes := []rune(trimmed)
	if len(runes) > maxWindowTitleRunes {
		trimmed = strings.TrimSpace(string(runes[:maxWindowTitleRunes]))
	}
	return trimmed
}

func (c *DesktopClient) effectiveDataDir() string {
	if c != nil {
		if d := strings.TrimSpace(c.dataDir); d != "" {
			return d
		}
		if d := strings.TrimSpace(c.cfg.DataDir); d != "" {
			return d
		}
	}
	return filepath.Join(os.TempDir(), "rtx5-data")
}

func (c *DesktopClient) invokeWindowControl(action, arg string) (bool, error) {
	if c != nil && c.windowControlFn != nil {
		return c.windowControlFn(action, arg)
	}
	return nativeWindowControl(action, arg)
}

func (c *DesktopClient) invokeOpenPath(targetPath string) error {
	if c != nil && c.openFolderFn != nil {
		return c.openFolderFn(targetPath)
	}
	return nativeOpenPath(targetPath)
}

func (c *DesktopClient) invokeOpenExternal(rawURL string) error {
	if c != nil && c.openExternalFn != nil {
		return c.openExternalFn(rawURL)
	}
	return nativeOpenExternalURL(rawURL)
}

func decodeBridgeJSON(w http.ResponseWriter, r *http.Request, maxBytes int64, dst any) (int, error) {
	if r.Body == nil {
		return http.StatusBadRequest, errors.New("request body is required")
	}
	limited := http.MaxBytesReader(w, r.Body, maxBytes)
	if err := json.NewDecoder(limited).Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return http.StatusRequestEntityTooLarge, errors.New("request body exceeds maximum size")
		}
		return http.StatusBadRequest, fmt.Errorf("invalid JSON request: %w", err)
	}
	return http.StatusOK, nil
}

func requireBridgeMethod(w http.ResponseWriter, r *http.Request, method string) bool {
	if r.Method == method {
		return true
	}
	writeJSON(w, http.StatusMethodNotAllowed, map[string]any{
		"ok":    false,
		"error": "method not allowed",
	})
	return false
}

func (c *DesktopClient) ensureBridgeCSRFToken() string {
	if c == nil {
		return ""
	}
	c.bridgeCSRFOnce.Do(func() {
		var buf [32]byte
		if _, err := rand.Read(buf[:]); err != nil {
			panic(fmt.Sprintf("failed to generate desktop bridge CSRF token: %v", err))
		}
		c.bridgeCSRFToken = hex.EncodeToString(buf[:])
	})
	return c.bridgeCSRFToken
}

func (c *DesktopClient) boundLoopbackHostPort() (string, int) {
	host := strings.TrimSpace(c.localHost)
	port := c.localPort
	if (host == "" || port <= 0) && strings.TrimSpace(c.localOrigin) != "" {
		if u, err := url.Parse(strings.TrimSpace(c.localOrigin)); err == nil {
			if host == "" {
				host = u.Hostname()
			}
			if port <= 0 {
				if pStr := u.Port(); pStr != "" {
					if pNum, perr := strconv.Atoi(pStr); perr == nil && pNum > 0 {
						port = pNum
					}
				}
			}
		}
	}
	return host, port
}

func isLoopbackHostName(host string) bool {
	return host == "127.0.0.1" || strings.EqualFold(host, "localhost")
}

func parseLoopbackAuthority(authority string) (host string, port int, hasPort bool, ok bool) {
	authority = strings.TrimSpace(authority)
	if authority == "" || containsControlChars(authority) || strings.ContainsAny(authority, " \t/@?#") {
		return "", 0, false, false
	}
	if strings.Contains(authority, ":") {
		h, pStr, err := net.SplitHostPort(authority)
		if err != nil {
			return "", 0, false, false
		}
		p, err := strconv.Atoi(pStr)
		if err != nil || p < 1 || p > 65535 {
			return "", 0, false, false
		}
		host, port, hasPort = h, p, true
	} else {
		host = authority
	}
	if !isLoopbackHostName(host) {
		return "", 0, false, false
	}
	return host, port, hasPort, true
}

func isTrustedBridgeURLAuthority(raw, boundHost string, expectedPort int, allowPath bool) bool {
	raw = strings.TrimSpace(raw)
	if raw == "" || containsControlChars(raw) {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return false
	}
	if !allowPath && (u.Path != "" || u.RawQuery != "" || u.Fragment != "") {
		return false
	}
	h, p, hasPort, ok := parseLoopbackAuthority(u.Host)
	if !ok {
		return false
	}
	if boundHost != "" && !isLoopbackHostName(boundHost) && !strings.EqualFold(h, boundHost) {
		return false
	}
	if expectedPort > 0 && (!hasPort || p != expectedPort) {
		return false
	}
	return true
}

func rejectBridgeForbidden(w http.ResponseWriter, msg string) {
	writeJSON(w, http.StatusForbidden, map[string]any{
		"ok":    false,
		"error": msg,
	})
}

func (c *DesktopClient) authorizeDesktopBridgeRequest(w http.ResponseWriter, r *http.Request) bool {
	if c == nil || c.cfg.Kind == KindSuperAdmin {
		rejectBridgeForbidden(w, "desktop bridge is forbidden for this client")
		return false
	}

	boundHost, boundPort := c.boundLoopbackHostPort()
	reqHost, reqPort, reqHasPort, ok := parseLoopbackAuthority(r.Host)
	if !ok {
		rejectBridgeForbidden(w, "untrusted Host header")
		return false
	}
	if boundHost != "" && !isLoopbackHostName(boundHost) && !strings.EqualFold(reqHost, boundHost) {
		rejectBridgeForbidden(w, "Host header does not match bound bridge host")
		return false
	}
	if boundPort > 0 && (!reqHasPort || reqPort != boundPort) {
		rejectBridgeForbidden(w, "Host header does not match bound bridge port")
		return false
	}

	expectedPort := boundPort
	if expectedPort <= 0 && reqHasPort {
		expectedPort = reqPort
	}

	if origins := r.Header.Values("Origin"); len(origins) > 0 {
		if len(origins) != 1 || !isTrustedBridgeURLAuthority(origins[0], boundHost, expectedPort, false) {
			rejectBridgeForbidden(w, "untrusted Origin header")
			return false
		}
	}
	if referers := r.Header.Values("Referer"); len(referers) > 0 {
		if len(referers) != 1 || !isTrustedBridgeURLAuthority(referers[0], boundHost, expectedPort, true) {
			rejectBridgeForbidden(w, "untrusted Referer header")
			return false
		}
	}
	if sfsVals := r.Header.Values("Sec-Fetch-Site"); len(sfsVals) > 0 {
		if len(sfsVals) != 1 {
			rejectBridgeForbidden(w, "invalid Sec-Fetch-Site header")
			return false
		}
		sfs := strings.ToLower(strings.TrimSpace(sfsVals[0]))
		if sfs != "same-origin" && sfs != "none" {
			rejectBridgeForbidden(w, "cross-origin Sec-Fetch-Site rejected")
			return false
		}
	}

	tokVals := r.Header.Values(bridgeCSRFHeader)
	expectedTok := c.ensureBridgeCSRFToken()
	if len(tokVals) != 1 || len(expectedTok) == 0 ||
		subtle.ConstantTimeCompare([]byte(tokVals[0]), []byte(expectedTok)) != 1 {
		rejectBridgeForbidden(w, "missing or invalid bridge CSRF token")
		return false
	}

	if r.Method == http.MethodPost {
		ctVals := r.Header.Values("Content-Type")
		if len(ctVals) != 1 {
			writeJSON(w, http.StatusUnsupportedMediaType, map[string]any{
				"ok":    false,
				"error": "Content-Type application/json is required",
			})
			return false
		}
		mediaType, _, err := mime.ParseMediaType(ctVals[0])
		if err != nil || !strings.EqualFold(mediaType, "application/json") {
			writeJSON(w, http.StatusUnsupportedMediaType, map[string]any{
				"ok":    false,
				"error": "Content-Type application/json is required",
			})
			return false
		}
	}

	return true
}

func (c *DesktopClient) handleDesktopBridgeEndpoint(w http.ResponseWriter, r *http.Request, p string) bool {
	if !c.authorizeDesktopBridgeRequest(w, r) {
		return true
	}
	switch p {
	case "/api/tcp-client/window/minimize":
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return true
		}
		maximized, err := c.invokeWindowControl("minimize", "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "maximized": maximized})
		return true

	case "/api/tcp-client/window/maximize":
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return true
		}
		maximized, err := c.invokeWindowControl("maximize", "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "maximized": maximized})
		return true

	case "/api/tcp-client/window/close":
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return true
		}
		if _, err := c.invokeWindowControl("close", ""); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return true

	case "/api/tcp-client/window/state":
		if !requireBridgeMethod(w, r, http.MethodGet) {
			return true
		}
		maximized, err := c.invokeWindowControl("state", "")
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		c.windowTitleMu.RLock()
		title := c.windowTitle
		c.windowTitleMu.RUnlock()
		if title == "" {
			title = c.cfg.WindowTitle
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":            true,
			"maximized":     maximized,
			"title":         title,
			"startup_ready": c.startupReadyAt.Load() > 0,
		})
		return true

	case "/api/tcp-client/window/title":
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return true
		}
		var req struct {
			Title string `json:"title"`
		}
		if status, err := decodeBridgeJSON(w, r, maxBridgeBodyBytes, &req); err != nil {
			writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		title := sanitizeWindowTitle(req.Title)
		if title == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "title is required"})
			return true
		}
		c.windowTitleMu.Lock()
		c.windowTitle = title
		c.windowTitleMu.Unlock()
		if _, err := c.invokeWindowControl("set_title", title); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "title": title})
		return true

	case "/api/tcp-client/startup-ready":
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return true
		}
		c.startupReadyAt.CompareAndSwap(0, time.Now().UnixMilli())
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":               true,
			"startup_ready":    true,
			"startup_ready_at": c.startupReadyAt.Load(),
		})
		return true

	case "/api/tcp-client/shell/open-data-folder":
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return true
		}
		dir := c.effectiveDataDir()
		if err := os.MkdirAll(dir, 0755); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "path": dir, "error": err.Error()})
			return true
		}
		if err := c.invokeOpenPath(dir); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "path": dir, "error": err.Error()})
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": dir, "error": ""})
		return true

	case "/api/tcp-client/shell/open-path":
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return true
		}
		var req struct {
			Path string `json:"path"`
		}
		if status, err := decodeBridgeJSON(w, r, maxBridgeBodyBytes, &req); err != nil {
			writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		safe, err := resolveSafeDataPath(c.effectiveDataDir(), req.Path)
		if err != nil {
			writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		if err := c.invokeOpenPath(safe); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "path": safe, "error": err.Error()})
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": safe, "error": ""})
		return true

	case "/api/tcp-client/shell/open-external":
		if !requireBridgeMethod(w, r, http.MethodPost) {
			return true
		}
		var req struct {
			URL string `json:"url"`
		}
		if status, err := decodeBridgeJSON(w, r, maxBridgeBodyBytes, &req); err != nil {
			writeJSON(w, status, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		clean, err := validateExternalURL(req.URL)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return true
		}
		if err := c.invokeOpenExternal(clean); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "url": clean, "error": err.Error()})
			return true
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": clean, "error": ""})
		return true

	default:
		return false
	}
}
