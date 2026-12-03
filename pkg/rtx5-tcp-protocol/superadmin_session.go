package rtx5tcp

import (
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	SuperAdminTokenMaxBytes = 4096
	// OTAUploadTimeout is the uploader's per-file OTA upload RPC timeout.
	OTAUploadTimeout = 180 * time.Second
)

// The legacy SA hub ignores these stream-zero frames. Clients never wait for an
// acknowledgement, so they can be released before the enforcing hub.
func (t *TunnelConn) WriteSuperAdminAuth(token string) error {
	if len(token) == 0 || len(token) > SuperAdminTokenMaxBytes {
		return errors.New("invalid Super Admin credential length")
	}
	return t.writeSuperAdminOpeningFrame(FrameSuperAdminAuth, []byte(token))
}

func (t *TunnelConn) WriteSuperAdminBootstrap() error {
	return t.writeSuperAdminOpeningFrame(FrameSuperAdminBootstrap, nil)
}

func (t *TunnelConn) WriteSuperAdminRelease(key ed25519.PrivateKey) error {
	if len(key) != ed25519.PrivateKeySize {
		return errors.New("invalid release authority key")
	}
	return t.writeSuperAdminOpeningFrame(FrameSuperAdminRelease, ed25519.Sign(key, t.releaseProofMessage()))
}

func (t *TunnelConn) VerifySuperAdminRelease(key ed25519.PublicKey, signature []byte) bool {
	return len(key) == ed25519.PublicKeySize && ed25519.Verify(key, t.releaseProofMessage(), signature)
}

func (t *TunnelConn) releaseProofMessage() []byte {
	return append([]byte("RTX5-SA-HUB-RELEASE-V1\x00"), t.transcript[:]...)
}

func (t *TunnelConn) writeSuperAdminOpeningFrame(kind uint8, payload []byte) error {
	if err := t.raw.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return err
	}
	err := t.WriteMuxFrame(kind, 0, FlagNone, payload)
	if clearErr := t.raw.SetWriteDeadline(time.Time{}); err == nil {
		err = clearErr
	}
	return err
}

// ServeRestrictedRPC serves sequential RPCs with an explicit request allowlist.
// It never enters the general mux dispatcher or accepts WebSocket, ping or
// control frames. The absolute deadline covers requests and response writes.
func ServeRestrictedRPC(tunnel *TunnelConn, resolver TargetResolver, maxCipherBytes uint32, deadline time.Time, allow func(*RPCRequestMeta) bool) error {
	defer tunnel.Close()
	var session *MuxSession
	readDeadline := minTime(deadline, time.Now().Add(5*time.Second))
	for time.Now().Before(deadline) {
		if err := tunnel.raw.SetReadDeadline(readDeadline); err != nil {
			return err
		}
		ft, sid, flags, payload, err := tunnel.ReadMuxFrameLimit(maxCipherBytes)
		if err != nil {
			return err
		}
		if ft == FrameRPCAbort && sid != 0 && len(payload) == 0 {
			continue
		}
		var req RPCRequestMeta
		if ft != FrameRPCReq || sid == 0 || flags != FlagFIN || json.Unmarshal(payload, &req) != nil || !allow(&req) {
			return errors.New("restricted RPC rejected")
		}
		// The control-plane login limiter must see the actual tunnel peer.
		for name := range req.Headers {
			switch http.CanonicalHeaderKey(name) {
			case "X-Real-Ip", "X-Forwarded-For", "Forwarded", "X-Forwarded-Host", "X-Forwarded-Proto":
				delete(req.Headers, name)
			}
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil
		}
		if peerIP := ExtractRemoteIP(tunnel.RemoteAddr()); peerIP != "" {
			if req.Headers == nil {
				req.Headers = make(map[string][]string)
			}
			req.Headers["X-Forwarded-For"] = []string{peerIP}
		}
		if session == nil {
			session = NewMuxSession(tunnel, true, resolver, nil)
			session.restrictedRPC = true
			session.httpClient = &http.Client{
				Transport:     sharedLoopbackHTTPTransport,
				CheckRedirect: sharedLoopbackHTTPClient.CheckRedirect,
			}
			defer session.Close()
		}
		session.httpClient.Timeout = remaining
		session.handleResolvedRPC(session.sessionCtx, sid, req)
		readDeadline = deadline
		if maxCipherBytes <= 64*1024 {
			readDeadline = minTime(deadline, time.Now().Add(5*time.Second))
		}
	}
	return nil
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// AllowSuperAdminPublicRPC recognises the public routes of the SA bootstrap lane.
func AllowSuperAdminPublicRPC(r *RPCRequestMeta) bool {
	switch r.TargetService {
	case "control-plane":
		switch r.PathWithQuery {
		case "/api/v1/admin/auth/login", "/api/v1/auth/login":
			return r.Method == http.MethodPost
		case "/api/v1/admin/auth/me":
			return r.Method == http.MethodGet && len(r.Body) == 0
		}
		if !superAdminReadOnly(r) {
			return false
		}
		id, ok := strings.CutPrefix(r.PathWithQuery, "/api/v1/brokers/")
		if !ok {
			return false
		}
		id, ok = strings.CutSuffix(id, "/logo")
		decoded, err := url.PathUnescape(id)
		return ok && err == nil && decoded != "" && decoded != "." && decoded != ".." &&
			!strings.ContainsAny(decoded, "/\\%?#\r\n")
	case "ota":
		return allowPublicOTARPC(r)
	case "tcp-security":
		return r.PathWithQuery == "/api/tcp-security/version" && superAdminReadOnly(r)
	default:
		return false
	}
}

func superAdminReadOnly(r *RPCRequestMeta) bool {
	return (r.Method == http.MethodGet || r.Method == http.MethodHead) && len(r.Body) == 0
}

func allowPublicOTARPC(r *RPCRequestMeta) bool {
	if !superAdminReadOnly(r) {
		return false
	}
	switch r.PathWithQuery {
	case "/ota/manifest", "/ota/manifest?channel=alpha", "/ota/manifest?channel=beta", "/ota/manifest?channel=production":
		return true
	}
	name, ok := strings.CutPrefix(r.PathWithQuery, "/ota/files/")
	return ok && IsSafeOTAFilename(name)
}
