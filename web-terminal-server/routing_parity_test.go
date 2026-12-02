package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestClassifyBrokerRoute_ParityEndpoints(t *testing.T) {
	cases := []struct {
		name         string
		appKind      string
		method       string
		path         string
		isWS         bool
		wantService  string
		wantRewPath  string
		wantMatched  bool
	}{
		// ── Gateway (:8090) Parity Endpoints ──
		{
			name:        "admin instruments bulk-configure routes to gateway (not manager)",
			appKind:     "admin",
			method:      http.MethodPost,
			path:        "/api/v2/admin/instruments/bulk-configure",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/instruments/bulk-configure",
			wantMatched: true,
		},
		{
			name:        "admin instruments bulk-configure from manager app routes to gateway",
			appKind:     "manager",
			method:      http.MethodPost,
			path:        "/api/v2/admin/instruments/bulk-configure",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/instruments/bulk-configure",
			wantMatched: true,
		},
		{
			name:        "admin funding-chart spec",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/funding-chart",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/funding-chart",
			wantMatched: true,
		},
		{
			name:        "admin funding-chart coverage",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/funding-chart/coverage",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/funding-chart/coverage",
			wantMatched: true,
		},
		{
			name:        "admin funding-chart apply",
			appKind:     "admin",
			method:      http.MethodPost,
			path:        "/api/v2/admin/funding-chart/apply",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/funding-chart/apply",
			wantMatched: true,
		},
		{
			name:        "admin journal-metrics",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/journal-metrics",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/journal-metrics",
			wantMatched: true,
		},
		{
			name:        "admin trigger-book-status",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/trigger-book-status",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/trigger-book-status",
			wantMatched: true,
		},
		{
			name:        "admin trigger-book degraded clear",
			appKind:     "admin",
			method:      http.MethodPost,
			path:        "/api/v2/admin/trigger-book/degraded/clear",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/trigger-book/degraded/clear",
			wantMatched: true,
		},
		{
			name:        "admin bbook-reconciler-status",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/bbook-reconciler-status",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/bbook-reconciler-status",
			wantMatched: true,
		},
		{
			name:        "admin bbook-engine/status",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/bbook-engine/status",
			wantService: "gateway",
			wantRewPath: "/api/v2/admin/bbook-engine/status",
			wantMatched: true,
		},
		{
			name:        "v1 position modify routes to gateway",
			appKind:     "terminal",
			method:      http.MethodPut,
			path:        "/api/v1/positions/10452",
			wantService: "gateway",
			wantRewPath: "/api/v1/positions/10452",
			wantMatched: true,
		},
		{
			name:        "v1 admin position modify routes to gateway",
			appKind:     "manager",
			method:      http.MethodPut,
			path:        "/api/v1/admin/positions/10452",
			wantService: "gateway",
			wantRewPath: "/api/v1/admin/positions/10452",
			wantMatched: true,
		},
		{
			name:        "v2 positions close-by",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/positions/close-by",
			wantService: "gateway",
			wantRewPath: "/api/v2/positions/close-by",
			wantMatched: true,
		},
		{
			name:        "v2 bulk market-batches create",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/accounts/10001/market-batches",
			wantService: "gateway",
			wantRewPath: "/api/v2/accounts/10001/market-batches",
			wantMatched: true,
		},
		{
			name:        "v2 bulk market-batches status",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/accounts/10001/market-batches/coid-123",
			wantService: "gateway",
			wantRewPath: "/api/v2/accounts/10001/market-batches/coid-123",
			wantMatched: true,
		},
		{
			name:        "v2 bulk market-batches members",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/accounts/10001/market-batches/42/members",
			wantService: "gateway",
			wantRewPath: "/api/v2/accounts/10001/market-batches/42/members",
			wantMatched: true,
		},
		{
			name:        "v2 account close-all",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/accounts/10001/close-all",
			wantService: "gateway",
			wantRewPath: "/api/v2/accounts/10001/close-all",
			wantMatched: true,
		},
		{
			name:        "v2 account symbol-capabilities",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/account/symbol-capabilities/EURUSD",
			wantService: "gateway",
			wantRewPath: "/api/v2/account/symbol-capabilities/EURUSD",
			wantMatched: true,
		},
		{
			name:        "v2 order-commands lp-evidence",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/order-commands/coid-123/lp-evidence",
			wantService: "gateway",
			wantRewPath: "/api/v2/order-commands/coid-123/lp-evidence",
			wantMatched: true,
		},
		{
			name:        "v2 pending orders list with account_login query rewrites to /api/v2/orders/pending/{login}",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v2/orders/pending?account_login=10001",
			wantService: "gateway",
			wantRewPath: "/api/v2/orders/pending/10001",
			wantMatched: true,
		},
		{
			name:        "v2 notifications",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/notifications",
			wantService: "gateway",
			wantRewPath: "/api/v2/notifications",
			wantMatched: true,
		},
		{
			name:        "v2 notifications read-all",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/notifications/read-all",
			wantService: "gateway",
			wantRewPath: "/api/v2/notifications/read-all",
			wantMatched: true,
		},
		{
			name:        "v2 depth snapshot",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/depth/EURUSD",
			wantService: "gateway",
			wantRewPath: "/api/v2/depth/EURUSD",
			wantMatched: true,
		},
		{
			name:        "v2 broker-config",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/broker-config",
			wantService: "gateway",
			wantRewPath: "/api/v2/broker-config",
			wantMatched: true,
		},
		{
			name:        "v2 auth register (demo netting signup)",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/auth/register",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/register",
			wantMatched: true,
		},
		{
			name:        "v2 auth login on terminal",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/auth/login",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/login",
			wantMatched: true,
		},
		{
			name:        "v2 auth sso exchange on terminal (one-time CRM link)",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/auth/sso/exchange",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/sso/exchange",
			wantMatched: true,
		},
		{
			name:        "livez probe",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/livez",
			wantService: "gateway",
			wantRewPath: "/livez",
			wantMatched: true,
		},
		{
			name:        "readyz probe",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/readyz",
			wantService: "gateway",
			wantRewPath: "/readyz",
			wantMatched: true,
		},
		{
			name:        "healthz probe",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/healthz",
			wantService: "gateway",
			wantRewPath: "/healthz",
			wantMatched: true,
		},

		// ── Manager (:8091) Parity Endpoints ──
		{
			name:        "v2 auth login on manager app",
			appKind:     "manager",
			method:      http.MethodPost,
			path:        "/api/v2/auth/login",
			wantService: "manager",
			wantRewPath: "/api/v2/auth/login",
			wantMatched: true,
		},
		{
			name:        "v2 admin instrument-catalogue",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/instrument-catalogue",
			wantService: "manager",
			wantRewPath: "/api/v2/admin/instrument-catalogue",
			wantMatched: true,
		},
		{
			name:        "v2 admin instruments list",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/instruments",
			wantService: "manager",
			wantRewPath: "/api/v2/admin/instruments",
			wantMatched: true,
		},
		{
			name:        "v2 admin instruments symbol update",
			appKind:     "admin",
			method:      http.MethodPut,
			path:        "/api/v2/admin/instruments/EURUSD",
			wantService: "manager",
			wantRewPath: "/api/v2/admin/instruments/EURUSD",
			wantMatched: true,
		},
		{
			name:        "v2 admin instruments symbol toggle",
			appKind:     "admin",
			method:      http.MethodPatch,
			path:        "/api/v2/admin/instruments/EURUSD/toggle",
			wantService: "manager",
			wantRewPath: "/api/v2/admin/instruments/EURUSD/toggle",
			wantMatched: true,
		},
		{
			name:        "v2 admin engine account status routes to manager",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/admin/engine/accounts/10001/status",
			wantService: "manager",
			wantRewPath: "/api/v2/admin/engine/accounts/10001/status",
			wantMatched: true,
		},
		{
			name:        "v2 admin engine account freeze routes to manager",
			appKind:     "admin",
			method:      http.MethodPost,
			path:        "/api/v2/admin/engine/accounts/10001/freeze",
			wantService: "manager",
			wantRewPath: "/api/v2/admin/engine/accounts/10001/freeze",
			wantMatched: true,
		},
		{
			name:        "v1 manager transactions balance-op",
			appKind:     "manager",
			method:      http.MethodPost,
			path:        "/api/v1/manager/transactions/balance-op",
			wantService: "manager",
			wantRewPath: "/api/v1/manager/transactions/balance-op",
			wantMatched: true,
		},
		{
			name:        "shorthand /api/manager/transactions/balance-op rewrites to v1 manager",
			appKind:     "manager",
			method:      http.MethodPost,
			path:        "/api/manager/transactions/balance-op",
			wantService: "manager",
			wantRewPath: "/api/v1/manager/transactions/balance-op",
			wantMatched: true,
		},
		{
			name:        "v1 manager finance-summary",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v1/manager/accounts/10001/finance-summary",
			wantService: "manager",
			wantRewPath: "/api/v1/manager/accounts/10001/finance-summary",
			wantMatched: true,
		},
		{
			name:        "shorthand /api/manager/accounts/:login/finance-summary rewrites to v1 manager",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/manager/accounts/10001/finance-summary",
			wantService: "manager",
			wantRewPath: "/api/v1/manager/accounts/10001/finance-summary",
			wantMatched: true,
		},
		{
			name:        "v1 manager balance-history",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v1/manager/accounts/10001/balance-history",
			wantService: "manager",
			wantRewPath: "/api/v1/manager/accounts/10001/balance-history",
			wantMatched: true,
		},
		{
			name:        "shorthand /api/manager/accounts/:login/balance-history rewrites to v1 manager",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/manager/accounts/10001/balance-history",
			wantService: "manager",
			wantRewPath: "/api/v1/manager/accounts/10001/balance-history",
			wantMatched: true,
		},
		{
			name:        "IBAgentSet",
			appKind:     "manager",
			method:      http.MethodPost,
			path:        "/IBAgentSet",
			wantService: "manager",
			wantRewPath: "/IBAgentSet",
			wantMatched: true,
		},
		{
			name:        "IBAgentCommissions",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/IBAgentCommissions",
			wantService: "manager",
			wantRewPath: "/IBAgentCommissions",
			wantMatched: true,
		},
		{
			name:        "OnAccountUpdate websocket",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/OnAccountUpdate",
			isWS:        true,
			wantService: "manager",
			wantRewPath: "/OnAccountUpdate",
			wantMatched: true,
		},
		{
			name:        "reports v1 summary via manager proxy",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/reports/v1/summary",
			wantService: "manager",
			wantRewPath: "/reports/v1/summary",
			wantMatched: true,
		},

		// ── Risk (:8092) ──
		{
			name:        "v1 exposure routes to risk",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v1/exposure",
			wantService: "risk",
			wantRewPath: "/api/v1/exposure",
			wantMatched: true,
		},
		{
			name:        "v1 exposure by symbol routes to risk",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v1/exposure/EURUSD",
			wantService: "risk",
			wantRewPath: "/api/v1/exposure/EURUSD",
			wantMatched: true,
		},
		{
			name:        "v1 risk book",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v1/book",
			wantService: "risk",
			wantRewPath: "/api/v1/book",
			wantMatched: true,
		},
		{
			name:        "v1 risk rules",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v1/rules",
			wantService: "risk",
			wantRewPath: "/api/v1/rules",
			wantMatched: true,
		},
		{
			name:        "v1 dealing queue",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v1/dealing/queue",
			wantService: "risk",
			wantRewPath: "/api/v1/dealing/queue",
			wantMatched: true,
		},

		// ── Bridge (:8094) ──
		{
			name:        "ws/feed",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/ws/feed",
			isWS:        true,
			wantService: "bridge",
			wantRewPath: "/ws/feed",
			wantMatched: true,
		},
		{
			name:        "v1 market quote",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v1/market/quote",
			wantService: "bridge",
			wantRewPath: "/api/v1/market/quote",
			wantMatched: true,
		},
		{
			name:        "v1 t4b diagnostic",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v1/t4b/DiagnosticGet",
			wantService: "bridge",
			wantRewPath: "/api/v1/t4b/DiagnosticGet",
			wantMatched: true,
		},

		// ── Reports (:8095) ──
		{
			name:        "direct v1 statement",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v1/statement/10001",
			wantService: "reports",
			wantRewPath: "/api/v1/statement/10001",
			wantMatched: true,
		},
		{
			name:        "direct v1 daily all",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v1/daily/all",
			wantService: "reports",
			wantRewPath: "/api/v1/daily/all",
			wantMatched: true,
		},

		// ── News (:8097) ──
		{
			name:        "v1 news",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v1/news",
			wantService: "news",
			wantRewPath: "/api/v1/news",
			wantMatched: true,
		},
		{
			name:        "v1 calendar today",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v1/calendar/today",
			wantService: "news",
			wantRewPath: "/api/v1/calendar/today",
			wantMatched: true,
		},

		// ── History (:8098) & Binary Candles (:8194) ──
		{
			name:        "history ticks",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/history/ticks",
			wantService: "history",
			wantRewPath: "/history/ticks",
			wantMatched: true,
		},
		{
			name:        "ws/history",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/ws/history",
			isWS:        true,
			wantService: "history",
			wantRewPath: "/ws/history",
			wantMatched: true,
		},
		{
			name:        "history/candles routes to binary-candles",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/history/candles/EURUSD",
			wantService: "binary-candles",
			wantRewPath: "/history/candles/EURUSD",
			wantMatched: true,
		},

		// ── Logging (:8099) ──
		{
			name:        "v1 audit",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v1/audit",
			wantService: "logging",
			wantRewPath: "/api/v1/audit",
			wantMatched: true,
		},
		{
			name:        "v1 metrics latency",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v1/metrics/latency",
			wantService: "logging",
			wantRewPath: "/api/v1/metrics/latency",
			wantMatched: true,
		},

		// ── License (:8100) ──
		{
			name:        "license status",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/license/status",
			wantService: "license",
			wantRewPath: "/license/status",
			wantMatched: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "http://127.0.0.1:3000"+tc.path, nil)
			if tc.isWS {
				req.Header.Set("Upgrade", "websocket")
			}
			gotSvc, gotPath, gotMatched := classifyBrokerRoute(tc.appKind, req)
			if gotMatched != tc.wantMatched {
				t.Fatalf("classifyBrokerRoute(%q, %s %s) matched = %v, want %v",
					tc.appKind, tc.method, tc.path, gotMatched, tc.wantMatched)
			}
			if gotSvc != tc.wantService {
				t.Errorf("classifyBrokerRoute(%q, %s %s) service = %q, want %q",
					tc.appKind, tc.method, tc.path, gotSvc, tc.wantService)
			}
			if gotPath != tc.wantRewPath {
				t.Errorf("classifyBrokerRoute(%q, %s %s) rewrittenPath = %q, want %q",
					tc.appKind, tc.method, tc.path, gotPath, tc.wantRewPath)
			}
		})
	}
}

func TestClassifyBrokerRoute_ReportsSPAVersusBackendAPI(t *testing.T) {
	cases := []struct {
		name        string
		path        string
		wantService string
		wantMatched bool
	}{
		// Manager UI SPA routes must fall through to serveEmbeddedSPA (matched=false).
		{name: "spa daily", path: "/reports/daily", wantMatched: false},
		{name: "spa agents", path: "/reports/agents", wantMatched: false},
		{name: "spa agents-detailed", path: "/reports/agents-detailed", wantMatched: false},
		{name: "spa accounts-growth", path: "/reports/accounts-growth", wantMatched: false},
		{name: "spa orders-export", path: "/reports/orders-export", wantMatched: false},
		{name: "spa server nested", path: "/reports/server/overview", wantMatched: false},

		// Backend reports proxy endpoints still route to manager / reports.
		{name: "api reports v1 root", path: "/reports/v1", wantService: "manager", wantMatched: true},
		{name: "api reports v1 summary", path: "/reports/v1/summary", wantService: "manager", wantMatched: true},
		{name: "api reports api v1 root", path: "/reports/api/v1", wantService: "manager", wantMatched: true},
		{name: "api reports api v1 foo", path: "/reports/api/v1/foo", wantService: "manager", wantMatched: true},
		{name: "reports health endpoint", path: "/reports/health", wantService: "reports", wantMatched: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "https://buldakmanager.orrnn.com"+tc.path, nil)
			gotSvc, gotPath, gotMatched := classifyBrokerRoute("manager", req)
			if gotMatched != tc.wantMatched {
				t.Fatalf("classifyBrokerRoute(%q) matched = %v (service=%q), want %v",
					tc.path, gotMatched, gotSvc, tc.wantMatched)
			}
			if gotSvc != tc.wantService {
				t.Fatalf("classifyBrokerRoute(%q) service = %q, want %q", tc.path, gotSvc, tc.wantService)
			}
			if tc.wantMatched && gotPath != tc.path {
				t.Fatalf("classifyBrokerRoute(%q) rewrittenPath = %q, want %q", tc.path, gotPath, tc.path)
			}
		})
	}
}

func TestServeBrokerRuntimeConfigJS_EmitsPortalOriginsAndRelativeBinaryOrderURL(t *testing.T) {
	srv := &WebTerminalServer{
		defaultPort:       3000,
		defaultBrokerID:   "fxtrust-tcp",
		defaultBrokerName: "FXTrust-TCP-Live",
	}

	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3000/runtime-config.js", nil)
	req.Host = "127.0.0.1:3000"
	req.Header.Set("X-Forwarded-Proto", "https")
	req.Header.Set("X-Forwarded-Host", "buldakmanager.orrnn.com")

	rec := httptest.NewRecorder()
	srv.serveBrokerRuntimeConfigJS(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	const prefix = "(function(){var cfg="
	const suffix = ";window.__RTX5_RUNTIME_CONFIG__=cfg;"
	start := strings.Index(body, prefix)
	end := strings.Index(body, suffix)
	if start < 0 || end <= start+len(prefix) {
		t.Fatalf("unexpected runtime-config JS envelope: %q", body)
	}
	var cfg map[string]any
	if err := json.Unmarshal([]byte(body[start+len(prefix):end]), &cfg); err != nil {
		t.Fatalf("unmarshal runtime-config JSON: %v", err)
	}

	want := map[string]string{
		"BINARY_ORDER_URL": "/__rtx5_binary_order",
		"REPORTS_API_HOST": "https://buldakmanager.orrnn.com",
		"FEED_STATUS_URL":  "https://buldakmanager.orrnn.com/ws/feed/status",
		"FEED_WS_URL":      "wss://buldakmanager.orrnn.com/ws/feed",
		"MANAGER_WS_HOST":  "wss://buldakmanager.orrnn.com",
	}
	for k, wv := range want {
		if got, _ := cfg[k].(string); got != wv {
			t.Errorf("cfg[%q] = %q, want %q", k, got, wv)
		}
	}
}

func TestClassifyBrokerRoute_StandardAndAuthParityEndpoints(t *testing.T) {
	cases := []struct {
		name        string
		appKind     string
		method      string
		path        string
		wantService string
		wantRewPath string
		wantMatched bool
	}{
		// ── Reports (:8095) & Manager Reports Proxy (:8091) ──
		{
			name:        "v1 standard root routes to reports",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v1/standard",
			wantService: "reports",
			wantRewPath: "/api/v1/standard",
			wantMatched: true,
		},
		{
			name:        "v1 standard accounts routes to reports",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v1/standard/accounts",
			wantService: "reports",
			wantRewPath: "/api/v1/standard/accounts",
			wantMatched: true,
		},
		{
			name:        "reports api v1 standard on manager routes to manager",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/reports/api/v1/standard",
			wantService: "manager",
			wantRewPath: "/reports/api/v1/standard",
			wantMatched: true,
		},
		{
			name:        "reports api v1 standard on admin routes to manager",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/reports/api/v1/standard",
			wantService: "manager",
			wantRewPath: "/reports/api/v1/standard",
			wantMatched: true,
		},
		{
			name:        "reports api v1 standard deals on manager routes to manager",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/reports/api/v1/standard/deals",
			wantService: "manager",
			wantRewPath: "/reports/api/v1/standard/deals",
			wantMatched: true,
		},
		{
			name:        "reports api v1 standard deals on admin routes to manager",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/reports/api/v1/standard/deals",
			wantService: "manager",
			wantRewPath: "/reports/api/v1/standard/deals",
			wantMatched: true,
		},

		// ── Gateway (:8090) Auth & Execution Parity Endpoints ──
		{
			name:        "v2 positions close-by-multiple routes to gateway",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/positions/close-by-multiple",
			wantService: "gateway",
			wantRewPath: "/api/v2/positions/close-by-multiple",
			wantMatched: true,
		},
		{
			name:        "v2 orders request-quote routes to gateway",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/orders/request-quote",
			wantService: "gateway",
			wantRewPath: "/api/v2/orders/request-quote",
			wantMatched: true,
		},
		{
			name:        "v2 orders request-quote confirm routes to gateway",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/orders/request-quote/req-1/confirm",
			wantService: "gateway",
			wantRewPath: "/api/v2/orders/request-quote/req-1/confirm",
			wantMatched: true,
		},
		{
			name:        "v2 auth 2fa status on terminal routes to gateway",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/auth/2fa/status",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/2fa/status",
			wantMatched: true,
		},
		{
			name:        "v2 auth 2fa status on admin routes to gateway",
			appKind:     "admin",
			method:      http.MethodGet,
			path:        "/api/v2/auth/2fa/status",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/2fa/status",
			wantMatched: true,
		},
		{
			name:        "v2 auth 2fa status on manager routes to gateway",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v2/auth/2fa/status",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/2fa/status",
			wantMatched: true,
		},
		{
			name:        "v2 auth 2fa verify on terminal routes to gateway",
			appKind:     "terminal",
			method:      http.MethodPost,
			path:        "/api/v2/auth/2fa/verify",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/2fa/verify",
			wantMatched: true,
		},
		{
			name:        "v2 auth 2fa verify on admin routes to gateway",
			appKind:     "admin",
			method:      http.MethodPost,
			path:        "/api/v2/auth/2fa/verify",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/2fa/verify",
			wantMatched: true,
		},
		{
			name:        "v2 auth 2fa verify on manager routes to gateway",
			appKind:     "manager",
			method:      http.MethodPost,
			path:        "/api/v2/auth/2fa/verify",
			wantService: "gateway",
			wantRewPath: "/api/v2/auth/2fa/verify",
			wantMatched: true,
		},
		{
			name:        "v2 subscriptions active routes to gateway",
			appKind:     "terminal",
			method:      http.MethodGet,
			path:        "/api/v2/subscriptions/active",
			wantService: "gateway",
			wantRewPath: "/api/v2/subscriptions/active",
			wantMatched: true,
		},

		// ── Manager (:8091) Report & Admin Parity Endpoints ──
		{
			name:        "v1 manager clients routes to manager",
			appKind:     "manager",
			method:      http.MethodGet,
			path:        "/api/v1/manager/clients",
			wantService: "manager",
			wantRewPath: "/api/v1/manager/clients",
			wantMatched: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "http://127.0.0.1:3000"+tc.path, nil)
			gotSvc, gotPath, gotMatched := classifyBrokerRoute(tc.appKind, req)
			if gotMatched != tc.wantMatched {
				t.Fatalf("classifyBrokerRoute(%q, %s %s) matched = %v, want %v",
					tc.appKind, tc.method, tc.path, gotMatched, tc.wantMatched)
			}
			if gotSvc != tc.wantService {
				t.Errorf("classifyBrokerRoute(%q, %s %s) service = %q, want %q",
					tc.appKind, tc.method, tc.path, gotSvc, tc.wantService)
			}
			if gotPath != tc.wantRewPath {
				t.Errorf("classifyBrokerRoute(%q, %s %s) rewrittenPath = %q, want %q",
					tc.appKind, tc.method, tc.path, gotPath, tc.wantRewPath)
			}
		})
	}
}

func TestServeEmbeddedSPA_AssetsCacheHeadersAndNoSniff(t *testing.T) {
	modTime := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	srv := &WebTerminalServer{
		exeDir:        t.TempDir(),
		localUIOnly:   true,
		sessionTokens: make(map[string]string),
		distRoot: fstest.MapFS{
			"index.html":              &fstest.MapFile{Data: []byte("<!doctype html><html><body>app</body></html>"), ModTime: modTime},
			"assets/app-abc123.js":    &fstest.MapFile{Data: []byte("console.log('ok');"), ModTime: modTime},
			"assets/style-xyz789.css": &fstest.MapFile{Data: []byte("body{margin:0;}"), ModTime: modTime},
		},
	}

	for _, assetPath := range []string{"/assets/app-abc123.js", "/assets/style-xyz789.css"} {
		t.Run("asset_"+assetPath, func(t *testing.T) {
			rec := httptest.NewRecorder()
			srv.serveEmbeddedSPA(rec, httptest.NewRequest(http.MethodGet, assetPath, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("GET %s status = %d, want 200", assetPath, rec.Code)
			}
			cc := rec.Header().Get("Cache-Control")
			if cc != "public, max-age=31536000, immutable" {
				t.Fatalf("GET %s Cache-Control = %q, want %q", assetPath, cc, "public, max-age=31536000, immutable")
			}
			if strings.Contains(strings.ToLower(cc), "no-store") {
				t.Fatalf("GET %s Cache-Control = %q, must not contain no-store", assetPath, cc)
			}
			if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("GET %s X-Content-Type-Options = %q, want nosniff", assetPath, got)
			}
		})
	}

	for _, htmlPath := range []string{"/", "/index.html", "/trade"} {
		t.Run("html_"+htmlPath, func(t *testing.T) {
			rec := httptest.NewRecorder()
			srv.serveEmbeddedSPA(rec, httptest.NewRequest(http.MethodGet, htmlPath, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("GET %s status = %d, want 200", htmlPath, rec.Code)
			}
			if got := rec.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("GET %s Cache-Control = %q, want no-store", htmlPath, got)
			}
			if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
				t.Fatalf("GET %s Referrer-Policy = %q, want no-referrer", htmlPath, got)
			}
			if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
				t.Fatalf("GET %s X-Content-Type-Options = %q, want nosniff", htmlPath, got)
			}
		})
	}
}
