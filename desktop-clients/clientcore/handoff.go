package clientcore

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// Update handoff and fixed loopback bridge.
//
// The web origin (and therefore the browser storage that holds saved accounts and
// the remembered login) and the WebView2 profile are both keyed to the fixed local
// port. An OTA restart therefore hands over in this order:
//
//  1. The running executable starts the replacement with its PID and, on Windows,
//     its creation time, then exits to release its listeners and WebView2 profile.
//  2. The replacement waits (bounded) for that pid to exit, then binds the FIXED
//     loopback ports with a bounded retry, and opens the WebView2 profile.
//
// Fixed binds also cover replacements launched by older versions that do not pass a PID.
const (
	handoffWaitPIDFlag    = "wait-for-pid"
	handoffCreationFlag   = "wait-for-pid-created"
	localAddrFlag         = "local-addr"
	handoffExitTimeout    = 15 * time.Second
	handoffPollInterval   = 100 * time.Millisecond
	loopbackBindTimeout   = 5 * time.Second
	loopbackBindInterval  = 200 * time.Millisecond
	webView2CreateTimeout = 10 * time.Second
	webView2CloseTimeout  = 3 * time.Second
	webView2ErrorTimeout  = 4 * time.Second
	restartAckTimeout     = 250 * time.Millisecond
	listenerDrainTimeout  = 2 * time.Second
)

func handoffArgs(flags *flag.FlagSet, args []string, oldPID int, created uint64, localPort int) []string {
	out := []string{
		fmt.Sprintf("--%s=%d", handoffWaitPIDFlag, oldPID),
		fmt.Sprintf("--%s=127.0.0.1:%d", localAddrFlag, localPort),
	}
	if created != 0 {
		out = append(out, fmt.Sprintf("--%s=%d", handoffCreationFlag, created))
	}
	for index := 0; index < len(args); index++ {
		arg := args[index]
		// The standard flag parser stops at the first positional argument.
		if arg == "--" || arg == "-" || !strings.HasPrefix(arg, "-") {
			return append(out, args[index:]...)
		}
		name, _, inline := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(arg, "-"), "-"), "=")
		if name == handoffWaitPIDFlag || name == handoffCreationFlag || name == localAddrFlag {
			if !inline {
				index++ // Discard the old flag's separate value.
			}
			continue
		}
		out = append(out, arg)
		if defined := flags.Lookup(name); !inline && defined != nil && index+1 < len(args) {
			boolean, ok := defined.Value.(interface{ IsBoolFlag() bool })
			if !ok || !boolean.IsBoolFlag() {
				index++
				out = append(out, args[index])
			}
		}
	}
	return out
}

func validateBridgeAddress(addr string, handoff bool) error {
	host, port, err := net.SplitHostPort(addr)
	portNumber, portErr := strconv.Atoi(port)
	if err != nil || portErr != nil || host != "127.0.0.1" || portNumber < 0 || portNumber > 65535 || (handoff && portNumber == 0) {
		return fmt.Errorf("invalid loopback bridge address %q for startup", addr)
	}
	return nil
}

// retryUntil bounds elapsed wait, including time consumed by prior attempts.
func retryUntil[T any](timeout, interval time.Duration, try func() (T, bool)) (T, int, bool) {
	if interval <= 0 {
		interval = time.Millisecond
	}
	deadline := time.Now().Add(timeout)
	for attempt := 1; ; attempt++ {
		value, ok := try()
		if ok {
			return value, attempt, true
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return value, attempt, false
		}
		time.Sleep(min(remaining, interval))
	}
}

// awaitProcessExit polls alive(pid) until it reports false or the timeout elapses.
// It returns true when the process is gone.
func awaitProcessExit(pid int, timeout, poll time.Duration, alive func(pid int) bool) bool {
	_, _, exited := retryUntil(timeout, poll, func() (struct{}, bool) {
		return struct{}{}, !alive(pid)
	})
	return exited
}

// bindLoopbackPort binds exactly the requested address, retrying while it is busy.
// It never substitutes another address; the caller decides about any fallback.
func bindLoopbackPort(addr string, listen func(network, address string) (net.Listener, error), timeout, interval time.Duration) (net.Listener, int, error) {
	var lastErr error
	ln, attempts, ok := retryUntil(timeout, interval, func() (net.Listener, bool) {
		l, err := listen("tcp", addr)
		if err != nil {
			lastErr = err
			return nil, false
		}
		return l, true
	})
	if !ok {
		if lastErr == nil {
			lastErr = fmt.Errorf("bind %s: no attempt was made", addr)
		}
		return nil, attempts, lastErr
	}
	return ln, attempts, nil
}

func awaitWebViewInitialization(deadline time.Time, pump func(time.Duration), result func() (bool, error)) error {
	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return errors.New("the WebView2 profile did not initialize before the startup deadline")
		}
		if ready, err := result(); ready || err != nil {
			return err
		}
		pump(remaining)
	}
}

// desktopShutdown drains listeners independently of the GUI thread.
type desktopShutdown struct {
	once    sync.Once
	gui     chan os.Signal
	started chan struct{}
	drained chan struct{}
	bridges []desktopBridge
}

type desktopBridge struct {
	server   *http.Server
	listener net.Listener
}

func newDesktopShutdown(bridges ...desktopBridge) *desktopShutdown {
	return &desktopShutdown{
		gui:     make(chan os.Signal, 1),
		started: make(chan struct{}),
		drained: make(chan struct{}),
		bridges: bridges,
	}
}

func (s *desktopShutdown) request() {
	s.startDrain(true)
}

func (s *desktopShutdown) startDrain(notifyGUI bool) {
	s.once.Do(func() {
		close(s.started)
		go s.drain()
		if notifyGUI {
			s.gui <- syscall.SIGTERM
		}
	})
}

func (s *desktopShutdown) drain() {
	defer close(s.drained)
	ctx, cancel := context.WithTimeout(context.Background(), listenerDrainTimeout)
	defer cancel()

	var wg sync.WaitGroup
	for _, bridge := range s.bridges {
		if bridge.listener == nil {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := bridge.server.Shutdown(ctx); err != nil {
				_ = bridge.server.Close()
			}
			// Shutdown only knows about listeners already registered by Serve.
			_ = bridge.listener.Close()
		}()
	}
	wg.Wait()
}

func (s *desktopShutdown) wait() {
	s.request()
	<-s.drained
}

func (s *desktopShutdown) reportWebViewStartupFailure(show func()) {
	stop := armWebViewWatchdog(webView2ErrorTimeout, func() { os.Exit(1) })
	defer stop()
	// Keep startup-error reporting alive while the listeners release.
	s.startDrain(false)
	<-s.drained
	show()
}

func armWebViewWatchdog(budget time.Duration, expire func()) func() bool {
	var settled atomic.Bool
	timer := time.AfterFunc(budget, func() {
		if settled.CompareAndSwap(false, true) {
			expire()
		}
	})
	return func() bool {
		if !settled.CompareAndSwap(false, true) {
			return false
		}
		timer.Stop()
		return true
	}
}
