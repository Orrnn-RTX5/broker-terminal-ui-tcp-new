package clientcore

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	rtx5tcp "rtx5-tcp-protocol"
)

func TestHandoffArgsKeepsPIDBeforePositionalArguments(t *testing.T) {
	for _, args := range [][]string{
		{"-headless", "--broker-id=fixture", "positional"},
		{"--wait-for-pid=123", "--", "positional"},
		{"positional", "wait-for-pid", "document", "--wait-for-pid=678"},
	} {
		parser := flag.NewFlagSet("handoff", flag.ContinueOnError)
		pid := parser.Int(handoffWaitPIDFlag, 0, "")
		parser.String(localAddrFlag, "", "")
		parser.Bool("headless", false, "")
		parser.String("broker-id", "", "")
		got := handoffArgs(parser, args, 4242, 0, 18403)
		if err := parser.Parse(got); err != nil || *pid != 4242 || parser.Arg(0) != "positional" {
			t.Fatalf("handoff parse = %q, PID %d, error %v", got, *pid, err)
		}
		if len(args) == 4 && args[1] == "wait-for-pid" && (parser.Arg(2) != "document" || parser.Arg(3) != "--wait-for-pid=678") {
			t.Fatal("flag-like positional values were removed")
		}
	}
}

func TestHandoffArgsStripsPriorProcessIdentityFlags(t *testing.T) {
	args := []string{
		"-wait-for-pid", "11", "--wait-for-pid=22",
		"--wait-for-pid", "33", "-wait-for-pid=44",
		"-wait-for-pid-created", "100", "--wait-for-pid-created=200",
		"positional", "-wait-for-pid=55",
	}
	want := []string{"--wait-for-pid=4242", "--local-addr=127.0.0.1:18403", "--wait-for-pid-created=123456789", "positional", "-wait-for-pid=55"}
	if got := handoffArgs(flag.NewFlagSet("handoff", flag.ContinueOnError), args, 4242, 123456789, 18403); !slices.Equal(got, want) {
		t.Fatalf("handoff args = %q, want %q", got, want)
	}
}

func TestHeadlessRestartUsesBoundPort(t *testing.T) {
	const ephemeral = "127.0.0.1:0"
	if err := validateBridgeAddress(ephemeral, false); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", ephemeral)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	bound := ln.Addr().(*net.TCPAddr)
	const endpoint = "127.0.0.1:4443"
	parser := flag.NewFlagSet("headless restart", flag.ContinueOnError)
	pid := parser.Int(handoffWaitPIDFlag, 0, "")
	addr := parser.String(localAddrFlag, ephemeral, "")
	headless := parser.Bool("headless", false, "")
	server := parser.String("server", "", "")
	positional := []string{"-local-addr", ephemeral, "document"}
	original := []string{"--headless", "-server", endpoint, "--local-addr=" + ephemeral, "-local-addr", ephemeral, "--"}
	args := handoffArgs(parser, append(original, positional...), 4242, 0, bound.Port)
	if err := parser.Parse(args); err != nil {
		t.Fatal(err)
	}
	if !*headless || *pid != 4242 || *addr != bound.String() {
		t.Fatalf("replacement headless=%v PID=%d address=%q, want bound address %s", *headless, *pid, *addr, bound)
	}
	if err := validateBridgeAddress(*addr, *pid > 0 || !*headless); err != nil {
		t.Fatal(err)
	}
	if *server != endpoint || !slices.Equal(parser.Args(), positional) {
		t.Fatal("replacement did not preserve server flag and positional arguments")
	}
}

func TestRetryUntilSucceedsAfterTransientFailures(t *testing.T) {
	calls := 0
	value, attempts, ok := retryUntil(time.Second, time.Millisecond, func() (string, bool) {
		calls++
		return "ready", calls == 3
	})
	if !ok || value != "ready" || attempts != 3 {
		t.Fatalf("retryUntil = (%q, %d, %v), want (ready, 3, true)", value, attempts, ok)
	}
}

func TestRetryUntilStopsWithinItsBound(t *testing.T) {
	calls := 0
	_, attempts, ok := retryUntil(20*time.Millisecond, 5*time.Millisecond, func() (int, bool) {
		calls++
		return 0, false
	})
	if ok || calls != attempts || attempts < 2 || attempts > 5 {
		t.Fatalf("retryUntil bound = (attempts %d, calls %d, ok %v), want no success within deadline", attempts, calls, ok)
	}
}

func TestAwaitProcessExitReturnsWhenThePreviousInstanceLeaves(t *testing.T) {
	remaining := 3
	exited := awaitProcessExit(777, time.Second, time.Millisecond, func(pid int) bool {
		if pid != 777 {
			t.Fatalf("probed pid %d, want 777", pid)
		}
		remaining--
		return remaining > 0
	})
	if !exited {
		t.Fatal("awaitProcessExit = false, want true once the fake process is gone")
	}
}

func TestAwaitProcessExitTimesOutWhileThePreviousInstanceStaysAlive(t *testing.T) {
	probes := 0
	started := time.Now()
	exited := awaitProcessExit(777, 10*time.Millisecond, 2*time.Millisecond, func(int) bool {
		probes++
		return true
	})
	if exited {
		t.Fatal("awaitProcessExit = true, want false while the fake process stays alive")
	}
	if probes < 2 || time.Since(started) > 5*time.Second {
		t.Fatalf("awaitProcessExit probed %d times, want a bounded retry", probes)
	}
}

// fakeListen records every address it is asked for. Attempts on the fixed port fail
// for the first `failures` calls; the ephemeral (":0") fallback always succeeds.
type fakeListen struct {
	failures   int
	fixedCalls int
	addrs      []string
}

func (f *fakeListen) listen(network, address string) (net.Listener, error) {
	f.addrs = append(f.addrs, address)
	if !strings.HasSuffix(address, ":0") {
		f.fixedCalls++
		if f.fixedCalls <= f.failures {
			return nil, errors.New("address already in use (fixture)")
		}
	}
	return net.Listen("tcp", "127.0.0.1:0")
}

func TestBindLoopbackPortRetriesUntilTheFixedPortIsFreed(t *testing.T) {
	fake := &fakeListen{failures: 2}
	ln, attempts, err := bindLoopbackPort("127.0.0.1:18403", fake.listen, time.Second, time.Millisecond)
	if err != nil {
		t.Fatalf("bindLoopbackPort error: %v", err)
	}
	defer ln.Close()
	if attempts != 3 {
		t.Fatalf("attempts = %d, want 3", attempts)
	}
	for _, addr := range fake.addrs {
		if addr != "127.0.0.1:18403" {
			t.Fatalf("bound a different address %q while retrying the fixed port", addr)
		}
	}
}

func TestBindLoopbackPortNeverSubstitutesAnotherAddress(t *testing.T) {
	fake := &fakeListen{failures: 1 << 30}
	ln, attempts, err := bindLoopbackPort("127.0.0.1:18403", fake.listen, 5*time.Millisecond, time.Millisecond)
	if err == nil || ln != nil {
		t.Fatalf("bindLoopbackPort = (%v, %v), want a busy-port error and no listener", ln, err)
	}
	if attempts < 2 {
		t.Fatalf("attempts = %d, want a bounded retry", attempts)
	}
	for _, addr := range fake.addrs {
		if addr != "127.0.0.1:18403" {
			t.Fatalf("bindLoopbackPort tried %q, want only the fixed address", addr)
		}
	}
}

func TestHandoffRejectsEphemeralAndNonLoopbackAddresses(t *testing.T) {
	for _, addr := range []string{"127.0.0.1:0", "0.0.0.0:18403", "127.0.0.1:65536"} {
		if err := validateBridgeAddress(addr, true); err == nil {
			t.Fatalf("accepted invalid handoff address %s", addr)
		}
	}
	if err := validateBridgeAddress("127.0.0.1:18403", true); err != nil {
		t.Fatal(err)
	}
}

func TestAwaitWebViewInitializationDeadlineAndCallbackError(t *testing.T) {
	t.Run("stalled callback", func(t *testing.T) {
		deadline := time.Now().Add(10 * time.Millisecond)
		err := awaitWebViewInitialization(deadline, time.Sleep, func() (bool, error) { return false, nil })
		if err == nil || !strings.Contains(err.Error(), "deadline") {
			t.Fatalf("got %v, want deadline error", err)
		}
	})
	t.Run("profile callback failure", func(t *testing.T) {
		want := errors.New("profile is busy")
		var callbackErr error
		err := awaitWebViewInitialization(time.Now().Add(time.Second), func(time.Duration) { callbackErr = want },
			func() (bool, error) { return false, callbackErr })
		if !errors.Is(err, want) {
			t.Fatalf("got %v, want callback error", err)
		}
	})
}

func TestRestartAcknowledgesConcurrentRequestsBeforeShutdown(t *testing.T) {
	ota := &clientOTAEngine{exeRestartReady: true}
	var launches, shutdowns atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
			client := &DesktopClient{requestShutdown: func() {
				if !w.Flushed || w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"ok":true`) {
					t.Error("shutdown preceded acknowledgement")
				}
				shutdowns.Add(1)
			}}
			client.acknowledgeOTARestart(w, func() (bool, error) {
				return ota.startReplacement(func() error {
					launches.Add(1)
					return nil
				})
			})
			if w.Code != http.StatusOK {
				t.Errorf("restart response status = %d", w.Code)
			}
		}()
	}
	wg.Wait()
	if launches.Load() != 1 || shutdowns.Load() != 1 {
		t.Fatalf("launches = %d, shutdowns = %d", launches.Load(), shutdowns.Load())
	}
}

func TestRestartRequiresReadyGenerationAndAllowsFailedLaunchRetry(t *testing.T) {
	ota := &clientOTAEngine{}
	start := func() error { return nil }
	if ok, err := ota.startReplacement(start); ok || err == nil {
		t.Fatal("started without a ready generation")
	}
	ota.exeRestartReady = true
	if ok, err := ota.startReplacement(func() error { return errors.New("launch failed") }); ok || err == nil {
		t.Fatal("accepted a failed launch")
	}
	if ok, err := ota.startReplacement(start); !ok || err != nil {
		t.Fatal("failed to retry the ready generation")
	}
}

func TestProcessAliveSeesThisProcessAndNotAMissingOne(t *testing.T) {
	if !processProbeSupported {
		t.Skip("this platform cannot observe other processes")
	}
	if !processAlive(os.Getpid()) {
		t.Fatal("processAlive(self) = false, want true")
	}
	if processAlive(2147483000) {
		t.Fatal("processAlive(missing pid) = true, want false")
	}
}

func TestBindLoginRejectsDifferentNativeBrokerOrEndpoint(t *testing.T) {
	client := &DesktopClient{
		cfg: AppConfig{Kind: KindTerminal}, activeBrokerID: "Broker-A", targetTCPAddr: "127.0.0.1:1234",
	}
	for _, test := range []struct{ broker, tcp string }{
		{"Broker-B", "127.0.0.1:1234"},
		{"Broker-A", "127.0.0.1:4321"},
	} {
		body := fmt.Sprintf(`{"broker_id":%q,"password":"fixture"}`, test.broker)
		request := httptest.NewRequest(http.MethodPost, "/api/v2/auth/login", strings.NewReader(body))
		request.Header.Set(expectedTCPHeader, test.tcp)
		request.Header.Set(brokerRouteGenerationHeader, "0")
		response := httptest.NewRecorder()
		client.serveHTTP(response, request)
		if response.Code != http.StatusForbidden || strings.Contains(response.Body.String(), "fixture") {
			t.Fatalf("login forwarding gate returned HTTP %d", response.Code)
		}
	}
}

type deadlineRecorder struct {
	*httptest.ResponseRecorder
	deadline time.Time
}

func (w *deadlineRecorder) SetWriteDeadline(deadline time.Time) error {
	w.deadline = deadline
	return nil
}

type stalledRestartWriter struct {
	deadlineRecorder
}

func (w *stalledRestartWriter) FlushError() error {
	if w.deadline.IsZero() {
		return errors.New("restart write deadline is missing")
	}
	time.Sleep(time.Until(w.deadline))
	return os.ErrDeadlineExceeded
}

func TestRestartStalledAcknowledgementStillSignalsShutdown(t *testing.T) {
	writer := &stalledRestartWriter{deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}}
	shutdown := false
	client := &DesktopClient{requestShutdown: func() { shutdown = true }}
	start := time.Now()
	client.acknowledgeOTARestart(writer, func() (bool, error) { return true, nil })
	if !shutdown || writer.deadline.IsZero() || time.Since(start) > 2*time.Second {
		t.Fatal("stalled restart acknowledgement did not trigger bounded shutdown")
	}
}

func TestRestartListenerDrainStartsWhileGUIIsStalled(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})}
	defer server.Close()
	go server.Serve(ln)
	local := &http.Client{Timeout: time.Second}
	response, err := local.Get("http://" + ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()

	shutdown := newDesktopShutdown(desktopBridge{server, ln})
	shutdown.request()
	select {
	case <-shutdown.drained:
	case <-time.After(time.Second):
		t.Fatal("listener drain waited on the stalled GUI")
	}
	conn, err := net.DialTimeout("tcp", ln.Addr().String(), time.Second)
	if err == nil {
		conn.Close()
		t.Fatal("listener still accepts after draining")
	}
	<-shutdown.gui
}

func TestShutdownClosesListenersBeforeServe(t *testing.T) {
	var bridges []desktopBridge
	for range 2 {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		bridges = append(bridges, desktopBridge{&http.Server{}, listener})
	}
	newDesktopShutdown(bridges...).wait()
	for _, bridge := range bridges {
		conn, err := net.DialTimeout("tcp", bridge.listener.Addr().String(), time.Second)
		if err == nil {
			conn.Close()
			t.Fatal("shutdown left a bound listener open before Serve")
		}
		if err := bridge.server.Serve(bridge.listener); !errors.Is(err, http.ErrServerClosed) {
			t.Fatalf("Serve after shutdown = %v, want http.ErrServerClosed", err)
		}
	}
}

func TestWebViewWatchdogBoundsStalledStartupAndTeardown(t *testing.T) {
	for _, phase := range []string{"startup", "teardown"} {
		t.Run(phase, func(t *testing.T) {
			expired := make(chan struct{})
			stop := armWebViewWatchdog(10*time.Millisecond, func() { close(expired) })
			defer stop()
			select {
			case <-expired:
			case <-time.After(time.Second):
				t.Fatal("watchdog waited on the stalled native call")
			}
		})
	}
}

func TestWebViewReadinessRacesWatchdogDeadline(t *testing.T) {
	t.Run("ready first", func(t *testing.T) {
		expired := make(chan struct{})
		ready := armWebViewWatchdog(time.Hour, func() { close(expired) })
		if !ready() || ready() {
			t.Fatal("readiness must win once")
		}
		select {
		case <-expired:
			t.Fatal("expiry ran after readiness won")
		default:
		}
	})
	t.Run("expiry callback in progress", func(t *testing.T) {
		expired, finish := make(chan struct{}), make(chan struct{})
		defer close(finish)
		ready := armWebViewWatchdog(0, func() {
			close(expired)
			<-finish
		})
		select {
		case <-expired:
		case <-time.After(time.Second):
			t.Fatal("deadline did not fire")
		}
		if ready() {
			t.Fatal("readiness won while the expiry callback was running")
		}
	})
}

func TestBindRejectsQueuedBearerRefreshAndBinaryRequestsAfterBrokerChange(t *testing.T) {
	client := &DesktopClient{
		cfg: AppConfig{Kind: KindTerminal}, activeBrokerID: "new-broker",
		targetTCPAddr: "127.0.0.1:1234", brokerRouteGeneration: 2,
	}
	for _, path := range []string{"/api/v2/orders", "/api/v2/auth/refresh", "/__rtx5_binary_order", "/__rtx5_binary_account_sub"} {
		t.Run(path, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, path, http.NoBody)
			if path == "/api/v2/orders" {
				request.Header.Set("Authorization", "Bearer fixture")
			}
			request.Header.Set(brokerRouteGenerationHeader, "1")
			response := httptest.NewRecorder()
			client.serveHTTP(response, request)
			if response.Code != http.StatusForbidden {
				t.Fatalf("stale request reached broker: HTTP %d", response.Code)
			}
		})
	}
}

func TestBindOldOrderDialAndSocketCannotPopulateNewRoute(t *testing.T) {
	client := &DesktopClient{brokerRouteGeneration: 2}
	stale := nativeBrokerRoute{generation: 1}
	mux := &rtx5tcp.MuxSession{}
	if client.installOrderMux(stale.generation, mux) ||
		client.cacheOrderTokenForRoute(stale, "fixture") || client.orderMux != nil ||
		client.getCachedOrderAuthToken() != "" {
		t.Fatal("old order routing contaminated the current owner")
	}
}

func TestBindStagedLoginDoesNotChangeLiveBroker(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(brokerRouteGenerationHeader) != "" || r.Header.Get(expectedTCPHeader) != "" {
			t.Error("bridge metadata was forwarded")
		}
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Error(err)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		tunnel, err := rtx5tcp.AcceptTunnel(conn, time.Second)
		if err != nil {
			t.Error(err)
			return
		}
		server := rtx5tcp.NewMuxSession(tunnel, true, func(string, string) (string, string, error) { return upstream.URL, "", nil }, nil)
		_ = server.ServeLoop()
	}()
	target := ln.Addr().String()
	client := &DesktopClient{
		cfg:            AppConfig{Kind: KindTerminal, PeerRole: rtx5tcp.RoleTraderTerminalClient},
		activeBrokerID: "old", targetTCPAddr: "127.0.0.1:1234", brokerRouteGeneration: 2,
		cachedBrokers: []DiscoveredBroker{{BrokerID: "selected", TCPAddr: target}},
	}
	request := httptest.NewRequest(http.MethodPost, "/api/v2/auth/login", bytes.NewBufferString(`{"broker_id":"selected","password":"fixture"}`))
	request.Header.Set(expectedTCPHeader, target)
	request.Header.Set(brokerRouteGenerationHeader, "2")
	response := httptest.NewRecorder()
	client.serveHTTP(response, request)
	if response.Code != http.StatusOK || client.activeBrokerID != "old" || client.activeMux != nil {
		t.Fatalf("staged login changed route or failed, HTTP %d", response.Code)
	}
}

func TestBindOrderDialFinishingAfterRouteChangeCannotInstallMux(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	dialing := make(chan struct{})
	complete := make(chan struct{})
	serverDone := make(chan error, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			serverDone <- err
			return
		}
		defer conn.Close()
		close(dialing)
		<-complete
		tunnel, err := rtx5tcp.AcceptTunnel(conn, time.Second)
		if tunnel != nil {
			defer tunnel.Close()
		}
		serverDone <- err
	}()
	client := &DesktopClient{targetTCPAddr: ln.Addr().String(), brokerRouteGeneration: 1}
	dialDone := make(chan error, 1)
	go func() {
		_, err := client.getOrDialOrderSession()
		dialDone <- err
	}()
	select {
	case <-dialing:
	case <-time.After(time.Second):
		close(complete)
		t.Fatal("order dial did not connect to the old route")
	}

	client.mu.Lock()
	client.brokerRouteGeneration++
	client.targetTCPAddr = "127.0.0.1:0"
	client.mu.Unlock()
	close(complete)

	if err := <-dialDone; !errors.Is(err, errBrokerRouteChanged) {
		t.Fatalf("old order dial error = %v, want the stale route rejected", err)
	}
	if err := <-serverDone; err != nil {
		t.Fatal(err)
	}
	if client.orderMux != nil {
		t.Fatal("old order dial installed a mux")
	}
}
