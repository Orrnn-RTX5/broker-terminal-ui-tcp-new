package clientcore

import (
	"crypto/rand"
	"encoding/binary"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

const (
	brokerRouteGenerationHeader = "X-RTX5-Route-Generation"
	expectedTCPHeader           = "X-RTX5-Expected-TCP"
	expectedBrokerHeader        = "X-RTX5-Expected-Broker"
)

var errBrokerRouteChanged = errors.New("broker routing changed while connecting")

type nativeBrokerRoute struct {
	brokerID   string
	tcp        string
	generation uint64
}

func initialBrokerRouteGeneration() uint64 {
	var nonce [8]byte
	rand.Read(nonce[:])
	return binary.LittleEndian.Uint64(nonce[:])
}

func (c *DesktopClient) requiresBrokerRouteGeneration() bool {
	return c.cfg.Kind == KindTerminal || c.cfg.Kind == KindMobile
}

func (c *DesktopClient) brokerRouteForRequest(r *http.Request) (nativeBrokerRoute, bool) {
	value := r.Header.Get(brokerRouteGenerationHeader)
	if value == "" && strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		value = r.URL.Query().Get("route_generation")
	}
	generation, err := strconv.ParseUint(value, 10, 64)
	c.mu.RLock()
	defer c.mu.RUnlock()
	return nativeBrokerRoute{c.activeBrokerID, c.targetTCPAddr, c.brokerRouteGeneration},
		!c.requiresBrokerRouteGeneration() || (err == nil && generation == c.brokerRouteGeneration)
}

func (c *DesktopClient) isTrustedBrokerRoute(active nativeBrokerRoute, brokerID, target string) bool {
	if brokerID == "" || target == "" {
		return false
	}
	if active.brokerID == brokerID && active.tcp == target {
		return true
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	for _, listed := range c.cachedBrokers {
		if listed.BrokerID == brokerID && listed.TCPAddr == target {
			return true
		}
	}
	return false
}

func rejectBrokerRoute(w http.ResponseWriter) {
	writeJSON(w, http.StatusForbidden, map[string]string{"code": "BROKER_MISMATCH"})
}

func isCredentialBearingRequest(r *http.Request, path string) bool {
	if len(r.Header.Values("Authorization")) != 0 {
		return true
	}
	if r.URL.RawQuery != "" {
		q := r.URL.Query()
		if q.Has("token") || q.Has("access_token") || q.Has("refresh_token") || q.Has("auth_token") {
			return true
		}
	}
	if r.Method != http.MethodPost {
		return false
	}
	return strings.HasSuffix(path, "/auth/refresh") || path == "/api/refresh" ||
		strings.HasSuffix(path, "/auth/sso/exchange") || strings.HasSuffix(path, "/auth/change-password") ||
		strings.HasSuffix(path, "/investor-password")
}

func (c *DesktopClient) ownsBrokerMux(generation uint64, sess *rtx5tcp.MuxSession, isolated bool) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return generation == c.brokerRouteGeneration && (isolated || (sess != nil && sess == c.activeMux))
}

func (c *DesktopClient) dialIsolatedBroker(target string) (*rtx5tcp.MuxSession, error) {
	tunnel, err := rtx5tcp.DialTunnel(target, c.cfg.PeerRole, 5*time.Second)
	if err != nil {
		return nil, err
	}
	sess := rtx5tcp.NewMuxSession(tunnel, false, nil, nil)
	go sess.ServeLoop()
	return sess, nil
}

func (c *DesktopClient) serveSelectedBrokerHealth(w http.ResponseWriter, r *http.Request) {
	route, current := c.brokerRouteForRequest(r)
	brokerID := r.Header.Get(expectedBrokerHeader)
	expectedTCP := r.Header.Get(expectedTCPHeader)
	if !current || !c.isTrustedBrokerRoute(route, brokerID, expectedTCP) {
		rejectBrokerRoute(w)
		return
	}
	var sess *rtx5tcp.MuxSession
	var err error
	isolated := route.brokerID != brokerID || route.tcp != expectedTCP
	if isolated {
		sess, err = c.dialIsolatedBroker(expectedTCP)
		if sess != nil {
			defer sess.Close()
		}
	} else {
		sess, err = c.getOrDialSession()
	}
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "offline", "tcp_connected": false})
		return
	}
	if !c.ownsBrokerMux(route.generation, sess, isolated) {
		rejectBrokerRoute(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "ok", "tcp_connected": true, "broker_id": brokerID, "target_tcp": expectedTCP,
	})
}
