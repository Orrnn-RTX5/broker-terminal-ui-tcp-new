package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

var errSuperAdminCredential = errors.New("Super Admin authentication required")

// Expiry is used as a local deadline, never as proof of identity. The feed
// HTTP handler verifies the signature and role through the control plane.
func superAdminBearerExpiry(token string) (time.Time, bool) {
	if len(token) > rtx5tcp.SuperAdminTokenMaxBytes {
		return time.Time{}, false
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return time.Time{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	var claims struct {
		Expiry int64 `json:"exp"`
	}
	if err != nil || json.Unmarshal(raw, &claims) != nil {
		return time.Time{}, false
	}
	expiry := time.Unix(claims.Expiry, 0)
	return expiry, time.Now().Before(expiry)
}

func (c *WebTerminalServer) configuredSuperAdminAuthority() string {
	if c.superAdminAuthority != "" {
		return c.superAdminAuthority
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.superAdminTCP
}

func liveSuperAdminMux(s *rtx5tcp.MuxSession) *rtx5tcp.MuxSession {
	if s != nil {
		select {
		case <-s.Done():
		default:
			return s
		}
	}
	return nil
}

func (c *WebTerminalServer) superAdminDialSem() chan struct{} {
	c.saFeed.dialSemOnce.Do(func() {
		c.saFeed.dialSem = make(chan struct{}, 1)
	})
	return c.saFeed.dialSem
}

func (c *WebTerminalServer) lockSuperAdminDial(ctx context.Context) error {
	sem := c.superAdminDialSem()
	if ctx == nil || ctx.Done() == nil {
		sem <- struct{}{}
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case sem <- struct{}{}:
		if err := ctx.Err(); err != nil {
			<-sem
			return err
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *WebTerminalServer) unlockSuperAdminDial() {
	<-c.superAdminDialSem()
}

func (c *WebTerminalServer) dialSuperAdmin(ctx context.Context, target, token string) (*rtx5tcp.MuxSession, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	timeout := 5 * time.Second
	if isLoopbackTarget(strings.ToLower(target)) || strings.HasPrefix(target, "[::1]:") {
		timeout = 1500 * time.Millisecond
	}
	if deadline, ok := ctx.Deadline(); ok {
		timeout = min(timeout, time.Until(deadline))
		if timeout <= 0 {
			return nil, context.DeadlineExceeded
		}
	}
	tc, err := rtx5tcp.DialTunnel(target, rtx5tcp.RoleSuperAdminClient, timeout)
	if err != nil {
		return nil, err
	}
	if err = ctx.Err(); err == nil {
		if token == "" {
			err = tc.WriteSuperAdminBootstrap()
		} else {
			err = tc.WriteSuperAdminAuth(token)
		}
	}
	if err != nil {
		_ = tc.Close()
		return nil, err
	}
	var onControl rtx5tcp.ControlFrameHandler
	if token != "" {
		onControl = c.superAdminControlFrame
	}
	return rtx5tcp.NewMuxSession(tc, false, nil, onControl), nil
}

func (c *WebTerminalServer) getOrDialSuperAdminBootstrap(ctx context.Context, link *brokerLink) (*rtx5tcp.MuxSession, error) {
	if err := c.lockSuperAdminDial(ctx); err != nil {
		return nil, err
	}
	defer c.unlockSuperAdminDial()
	if s := liveSuperAdminMux(c.superAdminBootstrap); s != nil {
		return s, nil
	}
	lastErr := errors.New("Super Admin hub unreachable")
	for _, target := range c.superAdminCandidatesForLink(link) {
		s, err := c.dialSuperAdmin(ctx, target, "")
		if err != nil {
			lastErr = err
			continue
		}
		c.superAdminBootstrap = s
		go s.ServeLoop()
		return s, nil
	}
	return nil, lastErr
}

func (c *WebTerminalServer) activeSuperAdminFeed() *rtx5tcp.MuxSession {
	c.mu.RLock()
	defer c.mu.RUnlock()
	s := liveSuperAdminMux(c.superAdminMux)
	if s != nil && !time.Now().Before(c.superAdminMuxExpiry) {
		return nil
	}
	return s
}

func (c *WebTerminalServer) getOrDialSuperAdminFeed(ctx context.Context, token string) (*rtx5tcp.MuxSession, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if s := c.activeSuperAdminFeed(); s != nil {
		return s, nil
	}
	if err := c.lockSuperAdminDial(ctx); err != nil {
		return nil, err
	}
	defer c.unlockSuperAdminDial()
	if s := c.activeSuperAdminFeed(); s != nil {
		return s, nil
	}
	expiry, valid := superAdminBearerExpiry(token)
	if !valid {
		return nil, errSuperAdminCredential
	}
	s, err := c.dialSuperAdmin(ctx, c.configuredSuperAdminAuthority(), token)
	if err != nil {
		return nil, err
	}
	if err := s.Tunnel().SetDeadline(expiry); err != nil {
		_ = s.Close()
		return nil, err
	}
	c.saFeed.beginSession(c.superAdminHub(), s)
	go func() {
		_ = s.ServeLoop()
		c.saFeed.endSession(s)
		c.mu.Lock()
		if c.superAdminMux == s {
			c.superAdminMux = nil
		}
		c.mu.Unlock()
	}()
	pingTimeout := 2 * time.Second
	if deadline, ok := ctx.Deadline(); ok {
		pingTimeout = min(pingTimeout, time.Until(deadline))
	}
	if pingTimeout <= 0 {
		_ = s.Close()
		return nil, context.DeadlineExceeded
	}
	if _, err := s.MeasurePingRTT(pingTimeout); err != nil {
		_ = s.Close()
		return nil, err
	}
	c.mu.Lock()
	c.superAdminMux = s
	c.superAdminMuxExpiry = expiry
	c.mu.Unlock()
	return s, nil
}

func (c *WebTerminalServer) superAdminRPCSession(r *http.Request, service, path string) (*rtx5tcp.MuxSession, error) {
	if token := bearerToken(r); token != "" {
		if _, valid := superAdminBearerExpiry(token); !valid {
			return nil, errSuperAdminCredential
		}
		switch c.superAdminVerdict(r) {
		case saInvalid:
			return nil, errSuperAdminCredential
		case saUnavailable:
			return nil, errors.New("Super Admin authentication unavailable")
		}
		return c.getOrDialSuperAdminFeed(r.Context(), token)
	}
	if r.Method == http.MethodGet {
		switch path {
		case "/api/superadmin/db-backup/download/file", "/api/superadmin/db-backup/oauth/callback", "/api/v1/admin/market-data/live-stream":
			// The control plane validates the scoped, short-lived capability independently.
			if s := c.activeSuperAdminFeed(); s != nil {
				return s, nil
			}
			return nil, errSuperAdminCredential
		}
	}
	u := *r.URL
	u.Path, u.RawPath = path, ""
	if !rtx5tcp.AllowSuperAdminPublicRPC(&rtx5tcp.RPCRequestMeta{
		TargetService: service,
		Method:        r.Method,
		PathWithQuery: u.RequestURI(),
	}) {
		return nil, errSuperAdminCredential
	}
	if isSuperAdminLogin(r.Method, service, path) {
		s, err := c.dialSuperAdmin(r.Context(), c.configuredSuperAdminAuthority(), "")
		if err == nil {
			go s.ServeLoop()
		}
		return s, err
	}
	return c.getOrDialSuperAdminBootstrap(r.Context(), nil)
}

func isSuperAdminLogin(method, service, path string) bool {
	return method == http.MethodPost && service == "control-plane" &&
		(path == "/api/v1/admin/auth/login" || path == "/api/v1/auth/login")
}
