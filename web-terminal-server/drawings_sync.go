package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
)

const (
	maxDrawingBodyBytes     = 4 * 1024 * 1024 // 4 MiB per drawing mutation
	drawingWSPingInterval   = 30 * time.Second
	drawingWSPongWait       = 65 * time.Second
	drawingWSWriteWait      = 10 * time.Second
	drawingWSAuthWait       = 5 * time.Second
	drawingWSSendQueueCap   = 256
	drawingTokenCacheMaxTTL = 10 * time.Minute
)

var (
	drawingSafeSegmentRe      = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)
	drawingSyncWSWriteBufPool sync.Pool

	drawingSyncWSUpgrader = websocket.Upgrader{
		ReadBufferSize:    16 * 1024,
		WriteBufferSize:   64 * 1024,
		WriteBufferPool:   &drawingSyncWSWriteBufPool,
		EnableCompression: false,
		CheckOrigin:       isAllowedWebTerminalOrigin,
	}
)

type SyncedDrawing struct {
	ID         string          `json:"id"`
	Type       string          `json:"type"`
	Symbol     string          `json:"symbol"`
	Timeframe  string          `json:"timeframe,omitempty"`
	UserID     string          `json:"userId"`
	Properties json.RawMessage `json:"properties"`
	CreatedAt  string          `json:"createdAt"`
	UpdatedAt  string          `json:"updatedAt"`
}

type AccountDrawingsDocument struct {
	BrokerID       string                    `json:"brokerId"`
	AccountLogin   int64                     `json:"accountLogin"`
	Revision       int64                     `json:"revision"`
	Drawings       map[string]*SyncedDrawing `json:"drawings"`
	DrawingsHidden map[string]bool           `json:"drawingsHidden"`
	UpdatedAt      string                    `json:"updatedAt"`
}

type drawingTokenClaims struct {
	BrokerID     string
	AccountLogin int64
	ExpiresAt    int64
}

type drawingAuthContext struct {
	BrokerID     string
	AccountLogin int64
	AccountKey   string
	ClientID     string
}

type drawingWSSub struct {
	accountKey string
	clientID   string
	sendCh     chan []byte
	done       chan struct{}
	closeOnce  sync.Once
	closed     atomic.Bool
	// awaitingSnapshot gates delivery. serveDrawingSyncWS sets it before registering the subscriber and
	// enqueueSnapshot clears it when the first snapshot is queued. Mutation frames are skipped until then,
	// so a subscriber never receives a delta before the base it applies to.
	awaitingSnapshot atomic.Bool
}

func newDrawingWSSub(accountKey, clientID string) *drawingWSSub {
	return &drawingWSSub{
		accountKey: accountKey,
		clientID:   clientID,
		sendCh:     make(chan []byte, drawingWSSendQueueCap),
		done:       make(chan struct{}),
	}
}

func (s *drawingWSSub) close() {
	s.closeOnce.Do(func() {
		s.closed.Store(true)
		close(s.done)
	})
}

func (s *drawingWSSub) enqueue(payload []byte) {
	if s.closed.Load() {
		return
	}
	select {
	case s.sendCh <- payload:
	default:
	}
}

func (s *drawingWSSub) enqueueDropOldest(payload []byte) {
	if s.closed.Load() {
		return
	}
	select {
	case s.sendCh <- payload:
		return
	default:
	}
	// Slow consumer: drop oldest queued message so real-time state stays fresh
	// without blocking the other 99+ subscribers on the same account.
	select {
	case <-s.sendCh:
	default:
	}
	if s.closed.Load() {
		return
	}
	select {
	case s.sendCh <- payload:
	default:
	}
}

type verifiedTokenKey struct {
	brokerID string
	tokenSHA [sha256.Size]byte
}

type verifiedTokenEntry struct {
	brokerID  string
	claims    drawingTokenClaims
	expiresAt time.Time
}

// tokenVerifyCall deduplicates concurrent upstream token verifications for the same (broker, token)
// key on page load (e.g. parallel drawing HTTP GET + WebSocket handshake).
type tokenVerifyCall struct {
	done chan struct{}
	err  error // set under drawingSyncHub.tokenMu before done closes
}

type drawingTokenVerifier func(ctx context.Context, link *brokerLink, token string, claims drawingTokenClaims) error

// errDrawingAccountUnavailable fails one request when the account file could not be read for a reason
// other than its content. Nothing is cached and the file is left alone, so the next request
// retries the load from disk.
var errDrawingAccountUnavailable = errors.New("drawing account temporarily unavailable")

var errDrawingRevisionExhausted = errors.New("drawing revision exhausted")

func nextDrawingRevision(revision int64) (int64, error) {
	if revision == math.MaxInt64 {
		return 0, errDrawingRevisionExhausted
	}
	return revision + 1, nil
}

type accountPersistState struct {
	// mutationMu serializes revision commits for one account.
	mutationMu sync.Mutex
	// broadcastMu orders revision publication, persistence enqueue, broadcasts, and snapshot enqueue.
	// Callers prime the account cache first and never acquire this lock while holding h.mu.
	broadcastMu sync.Mutex

	mu           sync.Mutex
	notifyCh     chan struct{}
	writing      bool
	hasSeen      bool
	highestSeen  int64
	hasPersisted bool
	persistedRev int64
	hasFailed    bool
	failedRev    int64
	lastErr      error
	pending      *AccountDrawingsDocument
}

// accountLoadCall is a shared in-flight disk load for one account (per-account singleflight).
// waiters counts callers parked on done and is guarded by drawingSyncHub.mu.
type accountLoadCall struct {
	done    chan struct{}
	waiters int
	err     error // set under drawingSyncHub.mu before done closes; parked callers share it
}

func (s *accountPersistState) signalLocked() {
	if s.notifyCh != nil {
		close(s.notifyCh)
		s.notifyCh = nil
	}
}

func (s *accountPersistState) waitChLocked() <-chan struct{} {
	if s.notifyCh == nil {
		s.notifyCh = make(chan struct{})
	}
	return s.notifyCh
}

type drawingSyncHub struct {
	storageDir string

	mu       sync.RWMutex
	accounts map[string]*AccountDrawingsDocument
	loading  map[string]*accountLoadCall // guarded by mu
	subs     map[string][]*drawingWSSub  // immutable slices, published under mu

	// readFileFn reads an account file. nil means os.ReadFile; tests use it to hold a load open.
	readFileFn func(string) ([]byte, error)
	// openQuarantineFn reserves a quarantine path. nil means os.OpenFile.
	openQuarantineFn func(string, int, os.FileMode) (*os.File, error)
	// renameQuarantineFn moves an unusable account file aside. nil means os.Rename; tests use it to fail the move.
	renameQuarantineFn func(string, string) error
	// loadCond is signalled under mu each time a caller parks on an in-flight account load. See loadCondLocked.
	loadCond *sync.Cond
	// beforeSnapshotRecheck lets tests inject a mutation after an optimistic snapshot is encoded.
	beforeSnapshotRecheck func()
	// beforeMutationRecheck lets tests force a competing commit after optimistic preparation.
	beforeMutationRecheck func()

	persistMu        sync.RWMutex
	persistState     map[string]*accountPersistState
	persistWriteHook func(AccountDrawingsDocument)
	renameSnapshotFn func(string, string) error
	wsWriteWait      time.Duration

	tokenMu        sync.RWMutex
	verifiedTokens map[verifiedTokenKey]verifiedTokenEntry
	verifying      map[verifiedTokenKey]*tokenVerifyCall

	verifyTokenFn drawingTokenVerifier

	// readLogMu guards readLog, which throttles the read-failure log lines (reportAccountReadFailure).
	readLogMu sync.Mutex
	readLog   map[string]*accountReadLogState
	// readLogPruned is the time of the last prune; readLogPruneRuns counts prunes (tests read it).
	readLogPruned    time.Time
	readLogPruneRuns int
	// now is the throttle clock. nil means time.Now; tests inject one.
	now func() time.Time
}

func (h *drawingSyncHub) effectiveWSWriteWait() time.Duration {
	if h != nil && h.wsWriteWait > 0 {
		return h.wsWriteWait
	}
	return drawingWSWriteWait
}

func newDrawingSyncHub(storageDir string) *drawingSyncHub {
	return &drawingSyncHub{
		storageDir:     strings.TrimSpace(storageDir),
		accounts:       make(map[string]*AccountDrawingsDocument),
		loading:        make(map[string]*accountLoadCall),
		subs:           make(map[string][]*drawingWSSub),
		persistState:   make(map[string]*accountPersistState),
		verifiedTokens: make(map[verifiedTokenKey]verifiedTokenEntry),
		verifying:      make(map[verifiedTokenKey]*tokenVerifyCall),
	}
}

func (c *WebTerminalServer) ensureDrawingHub() *drawingSyncHub {
	c.drawingHubOnce.Do(func() {
		storageDir := ""
		if strings.TrimSpace(c.exeDir) != "" {
			storageDir = filepath.Join(c.exeDir, "..", "runtime-data", "drawings")
		}
		hub := newDrawingSyncHub(storageDir)
		hub.verifyTokenFn = c.verifyDrawingTokenUpstream
		c.drawingHub = hub
	})
	return c.drawingHub
}

func normalizeDrawingAccountKey(brokerID string, accountLogin int64) string {
	seg := safeStorageSegment(brokerID)
	var numBuf [24]byte
	num := strconv.AppendInt(numBuf[:0], accountLogin, 10)
	var out [96]byte
	if len(seg)+2+len(num) <= len(out) {
		b := append(out[:0], seg...)
		b = append(b, ':', ':')
		b = append(b, num...)
		return string(b)
	}
	return seg + "::" + string(num)
}

func drawingAccountKeyForAuth(auth drawingAuthContext) string {
	seg := safeStorageSegment(auth.BrokerID)
	var numBuf [24]byte
	num := strconv.AppendInt(numBuf[:0], auth.AccountLogin, 10)
	wantLen := len(seg) + 2 + len(num)
	if len(auth.AccountKey) == wantLen &&
		strings.HasPrefix(auth.AccountKey, seg) &&
		auth.AccountKey[len(seg)] == ':' &&
		auth.AccountKey[len(seg)+1] == ':' &&
		auth.AccountKey[len(seg)+2:] == string(num) {
		return auth.AccountKey
	}
	var out [96]byte
	if wantLen <= len(out) {
		b := append(out[:0], seg...)
		b = append(b, ':', ':')
		b = append(b, num...)
		return string(b)
	}
	return seg + "::" + string(num)
}

func normalizeDrawingSymbol(symbol string) string {
	return strings.ToUpper(strings.TrimSpace(symbol))
}

func normalizeDrawingTimeframe(timeframe string) string {
	return strings.ToUpper(strings.TrimSpace(timeframe))
}

func normalizeVisibilityKey(symbol, timeframe string) string {
	sym := normalizeDrawingSymbol(symbol)
	tf := normalizeDrawingTimeframe(timeframe)
	if sym == "" {
		return "*"
	}
	if tf == "" {
		return sym + "::*"
	}
	return sym + "::" + tf
}

func safeStorageSegment(raw string) string {
	// Fast ASCII path matching drawingSafeSegmentRe (`[^a-zA-Z0-9._-]+`) + ToLower + TrimSpace + Trim("._-").
	// Non-ASCII inputs fall back to the regex path so Unicode whitespace/case folding stay identical.
	asciiOnly := true
	for i := 0; i < len(raw); i++ {
		if raw[i] >= 0x80 {
			asciiOnly = false
			break
		}
	}
	if !asciiOnly {
		cleaned := drawingSafeSegmentRe.ReplaceAllString(strings.ToLower(strings.TrimSpace(raw)), "_")
		cleaned = strings.Trim(cleaned, "._-")
		if cleaned == "" {
			return "default"
		}
		return cleaned
	}

	start, end := 0, len(raw)
	for start < end {
		c := raw[start]
		if c == ' ' || c == '\t' || c == '\n' || c == '\v' || c == '\f' || c == '\r' {
			start++
			continue
		}
		break
	}
	for end > start {
		c := raw[end-1]
		if c == ' ' || c == '\t' || c == '\n' || c == '\v' || c == '\f' || c == '\r' {
			end--
			continue
		}
		break
	}
	trimmed := raw[start:end]
	if len(trimmed) == 0 {
		return "default"
	}

	alreadyClean := true
	first, last := trimmed[0], trimmed[len(trimmed)-1]
	if first == '.' || first == '_' || first == '-' || last == '.' || last == '_' || last == '-' {
		alreadyClean = false
	} else {
		for i := 0; i < len(trimmed); i++ {
			c := trimmed[i]
			if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-') {
				alreadyClean = false
				break
			}
		}
	}
	if alreadyClean {
		return trimmed
	}

	var stackBuf [64]byte
	var buf []byte
	if len(trimmed) <= len(stackBuf) {
		buf = stackBuf[:0]
	} else {
		buf = make([]byte, 0, len(trimmed))
	}
	inBad := false
	for i := 0; i < len(trimmed); i++ {
		c := trimmed[i]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-' {
			buf = append(buf, c)
			inBad = false
		} else if !inBad {
			buf = append(buf, '_')
			inBad = true
		}
	}
	bStart, bEnd := 0, len(buf)
	for bStart < bEnd && (buf[bStart] == '.' || buf[bStart] == '_' || buf[bStart] == '-') {
		bStart++
	}
	for bEnd > bStart && (buf[bEnd-1] == '.' || buf[bEnd-1] == '_' || buf[bEnd-1] == '-') {
		bEnd--
	}
	if bStart >= bEnd {
		return "default"
	}
	return string(buf[bStart:bEnd])
}

func (h *drawingSyncHub) accountFilePath(brokerID string, accountLogin int64) string {
	if h.storageDir == "" {
		return ""
	}
	brokerSeg := safeStorageSegment(brokerID)
	fileName := strconv.FormatInt(accountLogin, 10) + ".json"
	base := filepath.Clean(h.storageDir)
	full := filepath.Join(base, brokerSeg, fileName)
	rel, err := filepath.Rel(base, full)
	if err != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		return ""
	}
	return full
}

// lockAccountDoc locks h.mu and returns the cached document for the account, loading it on a cache
// miss. The disk read, JSON decode and any move-aside run with h.mu released. Mutators and snapshots
// prime the cache (primeAccountDoc) before they take broadcastMu, so a miss never does disk I/O under
// it. Concurrent misses for one account share a single load, and other accounts are never blocked by
// it. The returned pointer is stable for the life of the hub. On success the caller must call
// h.mu.Unlock(). On errDrawingAccountUnavailable h.mu is already released, nothing is cached, and the
// next call loads from disk again.
func (h *drawingSyncHub) lockAccountDoc(key, brokerID string, accountLogin int64) (*AccountDrawingsDocument, error) {
	h.mu.Lock()
	for {
		if doc := h.accounts[key]; doc != nil {
			return doc, nil
		}
		if call := h.loading[key]; call != nil {
			call.waiters++
			h.loadCondLocked().Broadcast()
			h.mu.Unlock()
			<-call.done
			h.mu.Lock()
			if call.err != nil {
				h.mu.Unlock()
				return nil, call.err
			}
			continue
		}
		if h.loading == nil {
			h.loading = make(map[string]*accountLoadCall)
		}
		call := &accountLoadCall{done: make(chan struct{})}
		h.loading[key] = call
		h.mu.Unlock()

		h.runAccountLoad(key, brokerID, accountLogin, call)
		h.mu.Lock()
		if call.err != nil {
			h.mu.Unlock()
			return nil, call.err
		}
	}
}

// loadCondLocked returns the condition variable signalled when a caller parks on an in-flight load.
// It is created on first use. The caller holds h.mu.
func (h *drawingSyncHub) loadCondLocked() *sync.Cond {
	if h.loadCond == nil {
		h.loadCond = sync.NewCond(&h.mu)
	}
	return h.loadCond
}

// runAccountLoad performs the disk load for one account with h.mu released. The deferred cleanup always
// removes h.loading[key] and closes call.done, even when the load panics, so waiters can never wedge. A
// finished load is cached under h.mu before the waiters wake. A load that fails transiently caches
// nothing and hands its error to the callers parked on it. A panicking load caches nothing, and the
// next caller starts a fresh load.
func (h *drawingSyncHub) runAccountLoad(key, brokerID string, accountLogin int64, call *accountLoadCall) {
	var loaded *AccountDrawingsDocument
	var loadErr error
	defer func() {
		h.mu.Lock()
		if loaded != nil && h.accounts[key] == nil {
			h.accounts[key] = loaded
		}
		call.err = loadErr
		delete(h.loading, key)
		h.mu.Unlock()
		close(call.done)
	}()
	loaded, loadErr = h.loadAccountFromDisk(key, brokerID, accountLogin)
}

func newAccountDrawingsDocument(brokerID string, accountLogin int64) *AccountDrawingsDocument {
	return &AccountDrawingsDocument{
		BrokerID:       strings.ToLower(strings.TrimSpace(brokerID)),
		AccountLogin:   accountLogin,
		Revision:       0,
		Drawings:       make(map[string]*SyncedDrawing),
		DrawingsHidden: make(map[string]bool),
		UpdatedAt:      time.Now().UTC().Format(time.RFC3339Nano),
	}
}

func (h *drawingSyncHub) readAccountFile(fp string) ([]byte, error) {
	if h.readFileFn != nil {
		return h.readFileFn(fp)
	}
	return os.ReadFile(fp)
}

// loadAccountFromDisk runs without h.mu. A missing file is a normal empty document. An empty file, or a
// file whose content does not decode, is moved aside before an empty document is returned, so the next
// snapshot can never overwrite the user's saved drawings. Any other read error is retried with backoff.
// If it persists, the file stays exactly where it is, nothing is cached, and this load fails
// with errDrawingAccountUnavailable. The next request loads from disk again.
func (h *drawingSyncHub) loadAccountFromDisk(key, brokerID string, accountLogin int64) (*AccountDrawingsDocument, error) {
	doc := newAccountDrawingsDocument(brokerID, accountLogin)
	fp := h.accountFilePath(brokerID, accountLogin)
	if fp == "" {
		return doc, nil
	}
	raw, err := h.readAccountFileRetry(fp)
	if err == nil && len(raw) == 0 {
		err = errEmptyAccountFile
	}
	if err == nil {
		var loaded *AccountDrawingsDocument
		err = json.Unmarshal(raw, &loaded)
		if err == nil && loaded == nil {
			err = errNullAccountFile
		}
		if err == nil {
			if loaded.Drawings == nil {
				loaded.Drawings = make(map[string]*SyncedDrawing)
			}
			if loaded.DrawingsHidden == nil {
				loaded.DrawingsHidden = make(map[string]bool)
			}
			loaded.BrokerID = doc.BrokerID
			loaded.AccountLogin = accountLogin
			if loaded.Revision < 0 {
				loaded.Revision = 0
			}
			h.seedPersistStateFromLoaded(brokerID, accountLogin, loaded.Revision)
			h.noteAccountReadOK(key, brokerID)
			return loaded, nil
		}
	}
	switch {
	case errors.Is(err, os.ErrNotExist):
		h.noteAccountReadOK(key, brokerID)
		return doc, nil
	case isAccountFileDecodeErr(err):
		if !h.quarantineAccountFile(key, brokerID, fp, err) {
			// The file is still corrupt and in place. Nothing is cached, so the next request
			// re-detects it and retries the move-aside.
			return nil, errDrawingAccountUnavailable
		}
		h.noteAccountReadOK(key, brokerID)
		return doc, nil
	default:
		h.reportAccountReadFailure(key, brokerID, err)
		return nil, errDrawingAccountUnavailable
	}
}

var (
	errEmptyAccountFile = errors.New("account file is empty")
	errNullAccountFile  = errors.New("account file is null")
)

// drawingPersistBackoffs spaces retries of transient file errors: the snapshot rename, the account read
// and the quarantine reservation and move.
var drawingPersistBackoffs = []time.Duration{
	2 * time.Millisecond,
	5 * time.Millisecond,
	10 * time.Millisecond,
	20 * time.Millisecond,
	35 * time.Millisecond,
	50 * time.Millisecond,
	75 * time.Millisecond,
	100 * time.Millisecond,
}

// readAccountFileRetry reads an account file. Transient errors (the ones isRetryablePersistErr recognises)
// are retried with the persist backoff. A missing file is returned at once.
func (h *drawingSyncHub) readAccountFileRetry(fp string) ([]byte, error) {
	for attempt := 0; ; attempt++ {
		raw, err := h.readAccountFile(fp)
		if err == nil || attempt == len(drawingPersistBackoffs) || !isRetryablePersistErr(err) {
			return raw, err
		}
		time.Sleep(drawingPersistBackoffs[attempt])
	}
}

// isAccountFileDecodeErr reports whether a load error means the file content itself is unusable. Only
// these errors may move a file aside. Read errors never do.
func isAccountFileDecodeErr(err error) bool {
	var syntaxErr *json.SyntaxError
	var typeErr *json.UnmarshalTypeError
	return errors.Is(err, errEmptyAccountFile) || errors.Is(err, errNullAccountFile) || errors.As(err, &syntaxErr) || errors.As(err, &typeErr)
}

// renameAccountFileWithRetry moves a file aside, retrying transient errors with the persist backoff.
func (h *drawingSyncHub) renameAccountFileWithRetry(from, to string) error {
	rename := h.renameQuarantineFn
	if rename == nil {
		rename = os.Rename
	}
	for attempt := 0; ; attempt++ {
		err := rename(from, to)
		if err == nil || attempt == len(drawingPersistBackoffs) || !isRetryablePersistErr(err) {
			return err
		}
		time.Sleep(drawingPersistBackoffs[attempt])
	}
}

// reserveQuarantineFile retries transient opens of the same candidate. An occupied
// candidate is returned immediately so the caller can choose the next suffix.
func (h *drawingSyncHub) reserveQuarantineFile(path string) (*os.File, error) {
	open := h.openQuarantineFn
	if open == nil {
		open = os.OpenFile
	}
	for attempt := 0; ; attempt++ {
		reservation, err := open(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err == nil || errors.Is(err, os.ErrExist) || attempt == len(drawingPersistBackoffs) || !isRetryablePersistErr(err) {
			return reservation, err
		}
		time.Sleep(drawingPersistBackoffs[attempt])
	}
}

// moveAccountFileAside reserves a same-directory destination exclusively so a retained
// quarantine cannot be replaced, even when another load picks the same timestamp.
func (h *drawingSyncHub) moveAccountFileAside(fp, candidate string) (string, string, error) {
	for n := 0; ; n++ {
		side := candidate
		if n != 0 {
			side += "-" + strconv.Itoa(n)
		}
		reservation, err := h.reserveQuarantineFile(side)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", "reserve quarantine", err
		}
		if err := reservation.Close(); err != nil {
			_ = os.Remove(side)
			return "", "close quarantine reservation", err
		}
		if err := h.renameAccountFileWithRetry(fp, side); err != nil {
			_ = os.Remove(side)
			return "", "rename quarantine", err
		}
		return side, "", nil
	}
}

// quarantineAccountFile moves an unusable account file aside and reports whether it did. A failed move leaves
// the file in place and caches nothing: the caller fails the request, and the next request retries. Logs name
// the broker segment and a category only, never the login or the file name.
func (h *drawingSyncHub) quarantineAccountFile(key, brokerID, fp string, cause error) bool {
	seg := safeStorageSegment(brokerID)
	reason := describeAccountFileErr(cause)
	candidate := fp + ".corrupt-" + strconv.FormatInt(time.Now().UnixNano(), 10)
	_, operation, err := h.moveAccountFileAside(fp, candidate)
	if err != nil {
		if failures, due := h.accountFailureDue(key + "#quarantine"); due {
			log.Printf("drawings account unavailable: broker %s (corrupt file: %s, could not be moved aside (%s: %s); %d failed loads so far); left in place, not cached, the next request retries", seg, reason, operation, describeAccountFileErr(err), failures)
		}
		return false
	}
	log.Printf("[drawing-sync] account of broker %s unusable (%s); moved aside and started an empty drawing document", seg, reason)
	return true
}

// accountReadLogInterval is the minimum gap between two read-failure log lines for one account.
const accountReadLogInterval = time.Minute

// accountReadLogRetention is how long an account's throttle state is kept after its last failed read.
const accountReadLogRetention = 10 * time.Minute

// accountReadLogState tracks the read failures of one account since its last successful read.
type accountReadLogState struct {
	failures   int
	lastSeen   time.Time
	lastLogged time.Time
}

// pruneReadLogLocked drops throttle state for accounts not seen for accountReadLogRetention. It runs at most
// once per accountReadLogInterval and only when a new account enters readLog, so the map stays bounded
// without a timer. The caller holds readLogMu.
func (h *drawingSyncHub) pruneReadLogLocked(now time.Time) {
	if !h.readLogPruned.IsZero() && now.Sub(h.readLogPruned) < accountReadLogInterval {
		return
	}
	h.readLogPruned = now
	h.readLogPruneRuns++
	for k, st := range h.readLog {
		if now.Sub(st.lastSeen) > accountReadLogRetention {
			delete(h.readLog, k)
		}
	}
}

func (h *drawingSyncHub) clockNow() time.Time {
	if h.now != nil {
		return h.now()
	}
	return time.Now()
}

// reportAccountReadFailure logs a read that failed while the file stayed untouched. Nothing is cached or
// blocked, so the next request retries the load. At most one line per account is written per
// accountReadLogInterval. The line names the broker segment only, never the login or the file name.
func (h *drawingSyncHub) reportAccountReadFailure(key, brokerID string, cause error) {
	failures, due := h.accountFailureDue(key)
	if !due {
		return
	}
	log.Printf("drawings account unavailable: broker %s (read: %s, %d failed reads so far); left in place, not cached, the next request retries", safeStorageSegment(brokerID), describeAccountFileErr(cause), failures)
}

// accountFailureDue counts one failed account load for the log throttle and reports whether a line is due: at
// most one line per account per accountReadLogInterval. It returns the failures since the last successful load.
// Read failures and quarantine failures keep separate state per account (the quarantine key carries a
// "#quarantine" suffix), so an earlier read failure cannot hide a refusal to move the file aside.
func (h *drawingSyncHub) accountFailureDue(key string) (int, bool) {
	now := h.clockNow()
	h.readLogMu.Lock()
	defer h.readLogMu.Unlock()
	if h.readLog == nil {
		h.readLog = make(map[string]*accountReadLogState)
	}
	st := h.readLog[key]
	if st == nil {
		h.pruneReadLogLocked(now)
		st = &accountReadLogState{}
		h.readLog[key] = st
	}
	st.failures++
	st.lastSeen = now
	if !st.lastLogged.IsZero() && now.Sub(st.lastLogged) < accountReadLogInterval {
		return st.failures, false
	}
	st.lastLogged = now
	return st.failures, true
}

// noteAccountReadOK writes one recovery line when an account whose reads had failed loads again, then
// forgets those failures. Accounts that never failed cost one map lookup.
func (h *drawingSyncHub) noteAccountReadOK(key, brokerID string) {
	h.readLogMu.Lock()
	st := h.readLog[key]
	if st == nil {
		h.readLogMu.Unlock()
		return
	}
	delete(h.readLog, key)
	h.readLogMu.Unlock()
	log.Printf("[drawing-sync] account file of broker %s readable again after %d failed reads", safeStorageSegment(brokerID), st.failures)
}

// describeAccountFileErr keeps log lines free of full paths and JSON payload text.
func describeAccountFileErr(err error) string {
	var syntaxErr *json.SyntaxError
	var typeErr *json.UnmarshalTypeError
	switch {
	case errors.Is(err, errEmptyAccountFile):
		return "empty document"
	case errors.Is(err, errNullAccountFile):
		return "null document"
	case errors.As(err, &syntaxErr), errors.As(err, &typeErr):
		return "invalid JSON"
	case errors.Is(err, os.ErrPermission):
		return "permission denied"
	case errors.Is(err, os.ErrNotExist):
		return "file missing"
	case errors.Is(err, os.ErrExist):
		return "file exists"
	case isRetryablePersistErr(err):
		return "transient file error"
	default:
		return "unclassified error"
	}
}

func (h *drawingSyncHub) seedPersistStateFromLoaded(brokerID string, accountLogin int64, rev int64) {
	if h.accountFilePath(brokerID, accountLogin) == "" {
		return
	}
	key := normalizeDrawingAccountKey(brokerID, accountLogin)
	st := h.getOrCreatePersistState(key)
	st.mu.Lock()
	if !st.hasSeen || rev > st.highestSeen {
		st.highestSeen = rev
		st.hasSeen = true
	}
	if !st.hasPersisted || rev > st.persistedRev {
		st.persistedRev = rev
		st.hasPersisted = true
	}
	st.mu.Unlock()
}

// cloneAccountDocument copies the maps of a published revision for a writer. Drawing entries and
// their properties are immutable and can be shared with snapshots and the persistence worker.
func cloneAccountDocument(doc *AccountDrawingsDocument) AccountDrawingsDocument {
	copyDoc := AccountDrawingsDocument{
		BrokerID:       doc.BrokerID,
		AccountLogin:   doc.AccountLogin,
		Revision:       doc.Revision,
		Drawings:       cloneDrawingsMap(doc.Drawings, 0),
		DrawingsHidden: copyHiddenMap(doc.DrawingsHidden),
		UpdatedAt:      doc.UpdatedAt,
	}
	return copyDoc
}

func cloneDrawingsMap(src map[string]*SyncedDrawing, extraCap int) map[string]*SyncedDrawing {
	dst := make(map[string]*SyncedDrawing, len(src)+extraCap)
	for id, d := range src {
		if d == nil {
			continue
		}
		dst[id] = d
	}
	return dst
}

// cloneAccountForDrawingWrite copies only the Drawings map and shares the immutable DrawingsHidden map.
func cloneAccountForDrawingWrite(doc *AccountDrawingsDocument, extraCap int) AccountDrawingsDocument {
	hidden := doc.DrawingsHidden
	if hidden == nil {
		hidden = make(map[string]bool)
	}
	return AccountDrawingsDocument{
		BrokerID:       doc.BrokerID,
		AccountLogin:   doc.AccountLogin,
		Revision:       doc.Revision,
		Drawings:       cloneDrawingsMap(doc.Drawings, extraCap),
		DrawingsHidden: hidden,
		UpdatedAt:      doc.UpdatedAt,
	}
}

// cloneAccountForVisibilityWrite copies only the DrawingsHidden map and shares the immutable Drawings map.
func cloneAccountForVisibilityWrite(doc *AccountDrawingsDocument) AccountDrawingsDocument {
	drawings := doc.Drawings
	if drawings == nil {
		drawings = make(map[string]*SyncedDrawing)
	}
	return AccountDrawingsDocument{
		BrokerID:       doc.BrokerID,
		AccountLogin:   doc.AccountLogin,
		Revision:       doc.Revision,
		Drawings:       drawings,
		DrawingsHidden: copyHiddenMap(doc.DrawingsHidden),
		UpdatedAt:      doc.UpdatedAt,
	}
}

func (h *drawingSyncHub) setPersistHooks(writeHook func(AccountDrawingsDocument), renameFn func(string, string) error) {
	h.persistMu.Lock()
	h.persistWriteHook = writeHook
	h.renameSnapshotFn = renameFn
	h.persistMu.Unlock()
}

func (h *drawingSyncHub) getPersistHooks() (func(AccountDrawingsDocument), func(string, string) error) {
	h.persistMu.RLock()
	writeHook := h.persistWriteHook
	renameFn := h.renameSnapshotFn
	h.persistMu.RUnlock()
	return writeHook, renameFn
}

func (h *drawingSyncHub) getOrCreatePersistState(key string) *accountPersistState {
	h.persistMu.RLock()
	st := h.persistState[key]
	h.persistMu.RUnlock()
	if st != nil {
		return st
	}
	h.persistMu.Lock()
	if h.persistState == nil {
		h.persistState = make(map[string]*accountPersistState)
	}
	st = h.persistState[key]
	if st == nil {
		st = &accountPersistState{}
		h.persistState[key] = st
	}
	h.persistMu.Unlock()
	return st
}

// enqueuePersist schedules an account snapshot for ordered single-writer persistence off
// the request/WebSocket path. Older revisions are discarded so they can never overwrite newer ones.
func (h *drawingSyncHub) enqueuePersist(doc AccountDrawingsDocument) error {
	key := normalizeDrawingAccountKey(doc.BrokerID, doc.AccountLogin)
	return h.enqueueAccountPersist(h.getOrCreatePersistState(key), doc)
}

func (h *drawingSyncHub) enqueueAccountPersist(st *accountPersistState, doc AccountDrawingsDocument) error {
	if h.storageDir == "" || h.accountFilePath(doc.BrokerID, doc.AccountLogin) == "" {
		return nil
	}

	st.mu.Lock()
	if st.hasSeen {
		if doc.Revision < st.highestSeen {
			st.mu.Unlock()
			return nil
		}
		if doc.Revision == st.highestSeen {
			// Permit an explicit retry only when this latest revision failed and no write is active or queued.
			if !st.hasFailed || st.failedRev != doc.Revision || st.writing || st.pending != nil {
				st.mu.Unlock()
				return nil
			}
			st.lastErr = nil
			st.failedRev = 0
			st.hasFailed = false
		}
	}
	st.hasSeen = true
	st.highestSeen = doc.Revision
	cp := doc
	st.pending = &cp
	startWorker := !st.writing
	if startWorker {
		st.writing = true
	}
	st.signalLocked()
	st.mu.Unlock()

	if startWorker {
		go h.runAccountPersistLoop(st)
	}
	return nil
}

func (h *drawingSyncHub) runAccountPersistLoop(st *accountPersistState) {
	for {
		st.mu.Lock()
		next := st.pending
		if next == nil {
			st.writing = false
			st.signalLocked()
			st.mu.Unlock()
			return
		}
		st.pending = nil
		st.mu.Unlock()

		writeHook, _ := h.getPersistHooks()
		if writeHook != nil {
			writeHook(*next)
		}

		operation, err := h.writeDocumentSnapshotToDisk(*next)
		if err != nil {
			seg := safeStorageSegment(next.BrokerID)
			category := describeAccountFileErr(err)
			log.Printf("[drawing-sync] account of broker %s: %s failed (%s)", seg, operation, category)
			err = fmt.Errorf("%s: %w", operation, err)
		}

		st.mu.Lock()
		if err != nil {
			// Retain failure metadata for the newest snapshot unless a newer revision has already arrived.
			if st.pending == nil {
				st.lastErr = err
				st.failedRev = next.Revision
				st.hasFailed = true
			}
		} else {
			if !st.hasPersisted || next.Revision > st.persistedRev {
				st.persistedRev = next.Revision
				st.hasPersisted = true
			}
			if !st.hasFailed || next.Revision >= st.failedRev {
				st.lastErr = nil
				st.failedRev = 0
				st.hasFailed = false
			}
		}
		if st.pending == nil {
			st.writing = false
			st.signalLocked()
			st.mu.Unlock()
			return
		}
		st.signalLocked()
		st.mu.Unlock()
	}
}

func isRetryablePersistErr(err error) bool {
	if err == nil {
		return false
	}
	if runtime.GOOS == "windows" {
		if errors.Is(err, os.ErrPermission) {
			return true
		}
		const (
			winErrTooManyOpenFiles syscall.Errno = 4
			winErrAccessDenied     syscall.Errno = 5
			winErrSharingViolation syscall.Errno = 32
			winErrLockViolation    syscall.Errno = 33
		)
		var errno syscall.Errno
		if errors.As(err, &errno) {
			switch errno {
			case winErrTooManyOpenFiles, winErrAccessDenied, winErrSharingViolation, winErrLockViolation:
				return true
			}
		}
		return false
	}
	return errors.Is(err, syscall.EINTR) || errors.Is(err, syscall.EAGAIN) || errors.Is(err, syscall.EBUSY) ||
		errors.Is(err, syscall.EMFILE) || errors.Is(err, syscall.ENFILE)
}

func (h *drawingSyncHub) writeDocumentSnapshotToDisk(doc AccountDrawingsDocument) (string, error) {
	fp := h.accountFilePath(doc.BrokerID, doc.AccountLogin)
	if fp == "" {
		return "", nil
	}
	data, err := json.Marshal(&doc)
	if err != nil {
		return "encode snapshot", err
	}
	dir := filepath.Dir(fp)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "mkdir", err
	}

	tmpFile, err := os.CreateTemp(dir, filepath.Base(fp)+".tmp.*")
	if err != nil {
		return "create temp snapshot", err
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		return "write temp snapshot", err
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return "sync temp snapshot", err
	}
	if err := tmpFile.Close(); err != nil {
		return "close temp snapshot", err
	}

	_, renameFn := h.getPersistHooks()
	backoffs := drawingPersistBackoffs
	var renameErr error
	for attempt := 0; attempt <= len(backoffs); attempt++ {
		if renameFn != nil {
			renameErr = renameFn(tmpPath, fp)
		} else {
			renameErr = os.Rename(tmpPath, fp)
		}
		if renameErr == nil {
			cleanupTmp = false
			return "", nil
		}
		if attempt == len(backoffs) || !isRetryablePersistErr(renameErr) {
			break
		}
		time.Sleep(backoffs[attempt])
	}
	return "rename snapshot", renameErr
}

func (h *drawingSyncHub) waitForPersisted(ctx context.Context, brokerID string, accountLogin int64) error {
	return h.waitForPersistState(ctx, brokerID, accountLogin, 0, true)
}

func (h *drawingSyncHub) waitForPersistedRevision(ctx context.Context, brokerID string, accountLogin int64, minRevision int64) error {
	return h.waitForPersistState(ctx, brokerID, accountLogin, minRevision, false)
}

func (h *drawingSyncHub) waitForPersistState(ctx context.Context, brokerID string, accountLogin int64, minRevision int64, drainAll bool) error {
	if h.accountFilePath(brokerID, accountLogin) == "" {
		return nil
	}
	key := normalizeDrawingAccountKey(brokerID, accountLogin)
	st := h.getOrCreatePersistState(key)

	for {
		st.mu.Lock()
		if drainAll {
			if !st.writing && st.pending == nil {
				if !st.hasSeen {
					st.mu.Unlock()
					return nil
				}
				if st.lastErr != nil && st.hasFailed && st.failedRev >= st.highestSeen {
					err := st.lastErr
					st.mu.Unlock()
					return err
				}
				if st.hasPersisted && st.persistedRev >= st.highestSeen {
					st.mu.Unlock()
					return nil
				}
			}
		} else {
			if st.hasPersisted && st.persistedRev >= minRevision {
				st.mu.Unlock()
				return nil
			}
			if !st.writing && st.pending == nil && st.lastErr != nil && st.hasFailed && st.failedRev >= minRevision {
				err := st.lastErr
				st.mu.Unlock()
				return err
			}
		}
		ch := st.waitChLocked()
		st.mu.Unlock()

		select {
		case <-ch:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func (h *drawingSyncHub) persistDocumentSnapshot(doc AccountDrawingsDocument) error {
	if err := h.enqueuePersist(doc); err != nil {
		return err
	}
	return h.waitForPersistedRevision(context.Background(), doc.BrokerID, doc.AccountLogin, doc.Revision)
}

// persistAndBroadcast publishes a prepared revision and delivers its already-encoded frame in order.
// The caller holds mutationMu, keeping the previous revision current until this commit.
func (h *drawingSyncHub) persistAndBroadcast(st *accountPersistState, doc *AccountDrawingsDocument, snap AccountDrawingsDocument, key, accountKey string, payload []byte) error {
	st.broadcastMu.Lock()
	defer st.broadcastMu.Unlock()

	if err := h.enqueueAccountPersist(st, snap); err != nil {
		return err
	}
	if accountKey == "" {
		accountKey = key
	}
	h.mu.Lock()
	*doc = snap
	targets := h.subs[accountKey]
	h.mu.Unlock()
	if payload != nil {
		deliverDrawingFrame(targets, payload)
	}
	return nil
}

func deliverDrawingFrame(targets []*drawingWSSub, payload []byte) {
	for _, sub := range targets {
		if sub.awaitingSnapshot.Load() {
			continue
		}
		sub.enqueueDropOldest(payload)
	}
}

func sortedDrawingsSlice(drawings map[string]*SyncedDrawing, symbol, timeframe string) []*SyncedDrawing {
	sym := normalizeDrawingSymbol(symbol)
	tf := normalizeDrawingTimeframe(timeframe)
	out := make([]*SyncedDrawing, 0, len(drawings))
	for _, d := range drawings {
		if d == nil {
			continue
		}
		if sym != "" && !strings.EqualFold(d.Symbol, sym) {
			continue
		}
		if tf != "" && d.Timeframe != "" && !strings.EqualFold(d.Timeframe, tf) {
			continue
		}
		cp := *d
		if len(d.Properties) > 0 {
			cp.Properties = append(json.RawMessage(nil), d.Properties...)
		}
		out = append(out, &cp)
	}
	sortDrawingsByCreated(out)
	return out
}

// sortDrawingsByCreated orders drawings by creation time, then ID, so snapshots are stable.
func sortDrawingsByCreated(out []*SyncedDrawing) {
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt < out[j].CreatedAt
		}
		return out[i].ID < out[j].ID
	})
}

func resolveHiddenForScope(hiddenMap map[string]bool, symbol, timeframe string) bool {
	if len(hiddenMap) == 0 {
		return false
	}
	sym := normalizeDrawingSymbol(symbol)
	tf := normalizeDrawingTimeframe(timeframe)
	if sym != "" && tf != "" {
		if hidden, ok := hiddenMap[sym+"::"+tf]; ok {
			return hidden
		}
	}
	if sym != "" {
		if hidden, ok := hiddenMap[sym+"::*"]; ok {
			return hidden
		}
	}
	if hidden, ok := hiddenMap["*"]; ok {
		return hidden
	}
	return false
}

func copyHiddenMap(src map[string]bool) map[string]bool {
	out := make(map[string]bool, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

func (h *drawingSyncHub) snapshotFor(brokerID string, accountLogin int64, symbol, timeframe string) (int64, []*SyncedDrawing, bool, map[string]bool, error) {
	key := normalizeDrawingAccountKey(brokerID, accountLogin)
	h.mu.RLock()
	if docRef := h.accounts[key]; docRef != nil {
		doc := *docRef
		h.mu.RUnlock()
		return doc.Revision, sortedDrawingsSlice(doc.Drawings, symbol, timeframe),
			resolveHiddenForScope(doc.DrawingsHidden, symbol, timeframe), copyHiddenMap(doc.DrawingsHidden), nil
	}
	h.mu.RUnlock()
	docRef, err := h.lockAccountDoc(key, brokerID, accountLogin)
	if err != nil {
		return 0, nil, false, nil, err
	}
	doc := *docRef
	h.mu.Unlock()
	return doc.Revision, sortedDrawingsSlice(doc.Drawings, symbol, timeframe),
		resolveHiddenForScope(doc.DrawingsHidden, symbol, timeframe), copyHiddenMap(doc.DrawingsHidden), nil
}

// primeAccountDoc loads the account into the cache if it is not there yet, with no broadcastMu held by
// the caller, and returns the account's persist state. Callers take broadcastMu only after this, so a
// cache miss never does disk I/O under it. A cached account stays cached, so the lockAccountDoc taken
// later under broadcastMu is an O(1) map hit. A failed transient load returns errDrawingAccountUnavailable.
func (h *drawingSyncHub) primeAccountDoc(key, brokerID string, accountLogin int64) (*accountPersistState, error) {
	h.mu.RLock()
	cached := h.accounts[key] != nil
	h.mu.RUnlock()
	if !cached {
		if _, err := h.lockAccountDoc(key, brokerID, accountLogin); err != nil {
			return nil, err
		}
		h.mu.Unlock()
	}
	return h.getOrCreatePersistState(key), nil
}

// cachedRevision returns the current revision of a primed account.
func (h *drawingSyncHub) cachedRevision(key string) int64 {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if doc := h.accounts[key]; doc != nil {
		return doc.Revision
	}
	return 0
}

// enqueueSnapshot queues a full drawing_snapshot in revision order with the account's broadcasts. The
// subscriber's delivery gate (awaitingSnapshot) opens in the same broadcastMu section that queues the
// snapshot, so deltas and snapshot cannot interleave. Up to three optimistic attempts encode outside the
// lock, then verify the revision before enqueue. The last attempt encodes under broadcastMu so continuous
// writers cannot starve the snapshot. A non-nil error means nothing was queued for this subscriber.
func (h *drawingSyncHub) enqueueSnapshot(sub *drawingWSSub, brokerID string, accountLogin int64) error {
	key := normalizeDrawingAccountKey(brokerID, accountLogin)
	st, err := h.primeAccountDoc(key, brokerID, accountLogin)
	if err != nil {
		return err
	}
	const maxAttempts = 4
	for attempt := 1; ; attempt++ {
		lastAttempt := attempt >= maxAttempts
		st.broadcastMu.Lock()
		docRef, err := h.lockAccountDoc(key, brokerID, accountLogin)
		if err != nil {
			st.broadcastMu.Unlock()
			return err
		}
		doc := *docRef
		h.mu.Unlock()
		if !lastAttempt {
			st.broadcastMu.Unlock()
		}

		payload, err := encodeDrawingSnapshot(doc, brokerID, accountLogin)
		if lastAttempt {
			if err == nil {
				sub.awaitingSnapshot.Store(false)
				sub.enqueue(payload)
			}
			st.broadcastMu.Unlock()
			return err
		}
		if err != nil {
			return err
		}
		if h.beforeSnapshotRecheck != nil {
			h.beforeSnapshotRecheck()
		}

		st.broadcastMu.Lock()
		if h.cachedRevision(key) == doc.Revision {
			sub.awaitingSnapshot.Store(false)
			sub.enqueue(payload)
			st.broadcastMu.Unlock()
			return nil
		}
		st.broadcastMu.Unlock()
	}
}

func encodeDrawingSnapshot(doc AccountDrawingsDocument, brokerID string, accountLogin int64) ([]byte, error) {
	list := make([]*SyncedDrawing, 0, len(doc.Drawings))
	for _, drawing := range doc.Drawings {
		if drawing != nil {
			list = append(list, drawing)
		}
	}
	sortDrawingsByCreated(list)
	return json.Marshal(map[string]any{
		"type":         "drawing_snapshot",
		"brokerId":     brokerID,
		"accountLogin": accountLogin,
		"revision":     doc.Revision,
		"drawings":     list,
		"hiddenMap":    doc.DrawingsHidden,
	})
}

func (h *drawingSyncHub) registerSub(sub *drawingWSSub) {
	h.mu.Lock()
	defer h.mu.Unlock()
	current := h.subs[sub.accountKey]
	if slices.Contains(current, sub) {
		return
	}
	next := make([]*drawingWSSub, len(current)+1)
	copy(next, current)
	next[len(current)] = sub
	h.subs[sub.accountKey] = next
}

func (h *drawingSyncHub) unregisterSub(sub *drawingWSSub) {
	h.mu.Lock()
	current := h.subs[sub.accountKey]
	if i := slices.Index(current, sub); i >= 0 {
		if len(current) == 1 {
			delete(h.subs, sub.accountKey)
		} else {
			next := make([]*drawingWSSub, len(current)-1)
			copy(next, current[:i])
			copy(next[i:], current[i+1:])
			h.subs[sub.accountKey] = next
		}
	}
	h.mu.Unlock()
	sub.close()
}

func (h *drawingSyncHub) subscriberCount(accountKey string) int {
	h.mu.RLock()
	n := len(h.subs[accountKey])
	h.mu.RUnlock()
	return n
}

func extractClientDrawingID(props json.RawMessage) string {
	if len(props) == 0 {
		return ""
	}
	var obj struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(props, &obj) == nil {
		return strings.TrimSpace(obj.ID)
	}
	return ""
}

func generateDrawingServerID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("drw-%d", time.Now().UnixNano())
	}
	return "drw-" + hex.EncodeToString(b[:])
}

// drawingMutationFrame reserves the final field for the server revision. Keeping
// that field last gives publication a fixed append point outside any client data.
type drawingMutationFrame struct {
	Type            string          `json:"type"`
	BrokerID        string          `json:"brokerId"`
	AccountLogin    int64           `json:"accountLogin"`
	OriginClientID  string          `json:"originClientId"`
	Drawing         *SyncedDrawing  `json:"drawing,omitempty"`
	DrawingID       *string         `json:"drawingId,omitempty"`
	ClientDrawingID *string         `json:"clientDrawingId,omitempty"`
	Symbol          *string         `json:"symbol,omitempty"`
	Timeframe       *string         `json:"timeframe,omitempty"`
	AccountWide     bool            `json:"accountWide,omitempty"`
	DrawingsHidden  *bool           `json:"drawingsHidden,omitempty"`
	HiddenMap       map[string]bool `json:"hiddenMap,omitempty"`
	Revision        int64           `json:"revision"`
}

const jsonHexDigits = "0123456789abcdef"

func appendJSONString(dst []byte, s string) []byte {
	dst = append(dst, '"')
	start := 0
	for i := 0; i < len(s); {
		if b := s[i]; b < utf8.RuneSelf {
			if b >= 0x20 && b != '\\' && b != '"' && b != '<' && b != '>' && b != '&' {
				i++
				continue
			}
			if start < i {
				dst = append(dst, s[start:i]...)
			}
			switch b {
			case '\\', '"':
				dst = append(dst, '\\', b)
			case '\n':
				dst = append(dst, '\\', 'n')
			case '\r':
				dst = append(dst, '\\', 'r')
			case '\t':
				dst = append(dst, '\\', 't')
			default:
				dst = append(dst, '\\', 'u', '0', '0', jsonHexDigits[b>>4], jsonHexDigits[b&0xF])
			}
			i++
			start = i
			continue
		}
		c, size := utf8.DecodeRuneInString(s[i:])
		if c == utf8.RuneError && size == 1 {
			if start < i {
				dst = append(dst, s[start:i]...)
			}
			dst = append(dst, `\ufffd`...)
			i += size
			start = i
			continue
		}
		if c == '\u2028' || c == '\u2029' {
			if start < i {
				dst = append(dst, s[start:i]...)
			}
			dst = append(dst, '\\', 'u', '2', '0', '2', jsonHexDigits[c&0xF])
			i += size
			start = i
			continue
		}
		i += size
	}
	if start < len(s) {
		dst = append(dst, s[start:]...)
	}
	return append(dst, '"')
}

func isCompactSafeRawJSON(b []byte) bool {
	inString := false
	escaped := false
	for _, c := range b {
		if c >= 0x80 || c == '<' || c == '>' || c == '&' {
			return false
		}
		if inString {
			if escaped {
				escaped = false
			} else if c == '\\' {
				escaped = true
			} else if c == '"' {
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = true
		case ' ', '\t', '\n', '\r':
			return false
		}
	}
	return !inString
}

func appendJSONRawMessage(dst []byte, raw json.RawMessage) ([]byte, error) {
	if len(raw) == 0 {
		return append(dst, "null"...), nil
	}
	if isCompactSafeRawJSON(raw) && json.Valid(raw) {
		return append(dst, raw...), nil
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}
	return append(dst, encoded...), nil
}

func (frame drawingMutationFrame) encode(auth drawingAuthContext) ([]byte, error) {
	capHint := 128 + len(frame.Type) + len(auth.BrokerID) + len(auth.ClientID)
	if d := frame.Drawing; d != nil {
		capHint += 160 + len(d.ID) + len(d.Type) + len(d.Symbol) + len(d.Timeframe) + len(d.UserID) + len(d.Properties) + len(d.CreatedAt) + len(d.UpdatedAt)
	}
	if frame.DrawingID != nil {
		capHint += 20 + len(*frame.DrawingID)
	}
	if frame.ClientDrawingID != nil {
		capHint += 24 + len(*frame.ClientDrawingID)
	}
	if frame.Symbol != nil {
		capHint += 16 + len(*frame.Symbol)
	}
	if frame.Timeframe != nil {
		capHint += 20 + len(*frame.Timeframe)
	}
	if len(frame.HiddenMap) > 0 {
		capHint += 24 + len(frame.HiddenMap)*28
	}

	dst := make([]byte, 0, capHint)
	dst = append(dst, `{"type":`...)
	dst = appendJSONString(dst, frame.Type)
	dst = append(dst, `,"brokerId":`...)
	dst = appendJSONString(dst, auth.BrokerID)
	dst = append(dst, `,"accountLogin":`...)
	dst = strconv.AppendInt(dst, auth.AccountLogin, 10)
	dst = append(dst, `,"originClientId":`...)
	dst = appendJSONString(dst, auth.ClientID)

	if d := frame.Drawing; d != nil {
		dst = append(dst, `,"drawing":{"id":`...)
		dst = appendJSONString(dst, d.ID)
		dst = append(dst, `,"type":`...)
		dst = appendJSONString(dst, d.Type)
		dst = append(dst, `,"symbol":`...)
		dst = appendJSONString(dst, d.Symbol)
		if d.Timeframe != "" {
			dst = append(dst, `,"timeframe":`...)
			dst = appendJSONString(dst, d.Timeframe)
		}
		dst = append(dst, `,"userId":`...)
		dst = appendJSONString(dst, d.UserID)
		dst = append(dst, `,"properties":`...)
		var err error
		dst, err = appendJSONRawMessage(dst, d.Properties)
		if err != nil {
			return nil, err
		}
		dst = append(dst, `,"createdAt":`...)
		dst = appendJSONString(dst, d.CreatedAt)
		dst = append(dst, `,"updatedAt":`...)
		dst = appendJSONString(dst, d.UpdatedAt)
		dst = append(dst, '}')
	}
	if frame.DrawingID != nil {
		dst = append(dst, `,"drawingId":`...)
		dst = appendJSONString(dst, *frame.DrawingID)
	}
	if frame.ClientDrawingID != nil {
		dst = append(dst, `,"clientDrawingId":`...)
		dst = appendJSONString(dst, *frame.ClientDrawingID)
	}
	if frame.Symbol != nil {
		dst = append(dst, `,"symbol":`...)
		dst = appendJSONString(dst, *frame.Symbol)
	}
	if frame.Timeframe != nil {
		dst = append(dst, `,"timeframe":`...)
		dst = appendJSONString(dst, *frame.Timeframe)
	}
	if frame.AccountWide {
		dst = append(dst, `,"accountWide":true`...)
	}
	if frame.DrawingsHidden != nil {
		dst = append(dst, `,"drawingsHidden":`...)
		dst = strconv.AppendBool(dst, *frame.DrawingsHidden)
	}
	if len(frame.HiddenMap) > 0 {
		dst = append(dst, `,"hiddenMap":{`...)
		keys := make([]string, 0, len(frame.HiddenMap))
		for k := range frame.HiddenMap {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for i, k := range keys {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = appendJSONString(dst, k)
			dst = append(dst, ':')
			dst = strconv.AppendBool(dst, frame.HiddenMap[k])
		}
		dst = append(dst, '}')
	}

	dst = append(dst, `,"revision":`...)
	// Reserve enough trailing capacity for the longest int64 plus '}' so commitDrawingMutation finalizes in place.
	if cap(dst)-len(dst) < 24 {
		grown := make([]byte, len(dst), len(dst)+24)
		copy(grown, dst)
		dst = grown
	}
	return dst, nil
}

// lockCurrentRevision locks mutationMu only if the immutable document used to
// prepare the mutation is still current. All writers publish under mutationMu.
func (st *accountPersistState) lockCurrentRevision(doc *AccountDrawingsDocument, previous int64) bool {
	st.mutationMu.Lock()
	if doc.Revision == previous {
		return true
	}
	st.mutationMu.Unlock()
	return false
}

// drawingMutationBase captures the primed account's stable publication target and immutable value.
func (h *drawingSyncHub) drawingMutationBase(key string) (*AccountDrawingsDocument, AccountDrawingsDocument) {
	h.mu.RLock()
	doc := h.accounts[key]
	prior := *doc
	h.mu.RUnlock()
	return doc, prior
}

// A nil payload with no error means preparation found no change to publish.
type prepareDrawingMutation func(prior AccountDrawingsDocument, revision int64) (AccountDrawingsDocument, []byte, error)

// mutateDrawing tries preparation outside the account lock. If competing writers invalidate
// all three attempts, it prepares once under mutationMu from the latest document.
func (h *drawingSyncHub) mutateDrawing(auth drawingAuthContext, prepare prepareDrawingMutation) (int64, error) {
	key := drawingAccountKeyForAuth(auth)
	st, err := h.primeAccountDoc(key, auth.BrokerID, auth.AccountLogin)
	if err != nil {
		return 0, err
	}

	const optimisticAttempts = 3
	for attempt := 0; attempt < optimisticAttempts; attempt++ {
		doc, prior := h.drawingMutationBase(key)
		revision, err := nextDrawingRevision(prior.Revision)
		if err != nil {
			return 0, err
		}
		snap, payload, err := prepare(prior, revision)
		if err != nil {
			return 0, err
		}
		if payload == nil {
			return prior.Revision, nil
		}
		if h.beforeMutationRecheck != nil {
			h.beforeMutationRecheck()
		}
		if st.lockCurrentRevision(doc, prior.Revision) {
			defer st.mutationMu.Unlock()
			return snap.Revision, h.commitDrawingMutation(st, doc, snap, key, auth.AccountKey, payload)
		}
	}

	st.mutationMu.Lock()
	defer st.mutationMu.Unlock()
	doc, prior := h.drawingMutationBase(key)
	revision, err := nextDrawingRevision(prior.Revision)
	if err != nil {
		return 0, err
	}
	snap, payload, err := prepare(prior, revision)
	if err != nil {
		return 0, err
	}
	if payload == nil {
		return prior.Revision, nil
	}
	return snap.Revision, h.commitDrawingMutation(st, doc, snap, key, auth.AccountKey, payload)
}

// commitDrawingMutation finalizes the pre-encoded frame while the caller holds mutationMu.
func (h *drawingSyncHub) commitDrawingMutation(st *accountPersistState, doc *AccountDrawingsDocument, snap AccountDrawingsDocument, key, accountKey string, payload []byte) error {
	payload = append(strconv.AppendInt(payload, snap.Revision, 10), '}')
	return h.persistAndBroadcast(st, doc, snap, key, accountKey, payload)
}

func (h *drawingSyncHub) upsertDrawing(
	auth drawingAuthContext,
	explicitID string,
	drawingType string,
	symbol string,
	timeframe string,
	properties json.RawMessage,
) (*SyncedDrawing, int64, error) {
	sym := normalizeDrawingSymbol(symbol)
	if sym == "" {
		return nil, 0, errors.New("symbol is required")
	}
	dtype := strings.TrimSpace(drawingType)
	if dtype == "" {
		return nil, 0, errors.New("drawing type is required")
	}
	tf := normalizeDrawingTimeframe(timeframe)
	id := strings.TrimSpace(explicitID)
	if id == "" {
		id = extractClientDrawingID(properties)
	}
	if id == "" {
		id = generateDrawingServerID()
	}
	if len(properties) == 0 {
		properties = json.RawMessage(`{}`)
	}
	userID := strconv.FormatInt(auth.AccountLogin, 10)
	propsCopy := append(json.RawMessage(nil), properties...)

	var saved *SyncedDrawing
	revision, err := h.mutateDrawing(auth, func(prior AccountDrawingsDocument, revision int64) (AccountDrawingsDocument, []byte, error) {
		now := time.Now().UTC().Format(time.RFC3339Nano)
		createdAt, savedTimeframe := now, tf
		existing := prior.Drawings[id]
		if existing != nil && existing.CreatedAt != "" {
			createdAt = existing.CreatedAt
			if savedTimeframe == "" {
				savedTimeframe = existing.Timeframe
			}
		}
		saved = &SyncedDrawing{
			ID:         id,
			Type:       dtype,
			Symbol:     sym,
			Timeframe:  savedTimeframe,
			UserID:     userID,
			Properties: propsCopy,
			CreatedAt:  createdAt,
			UpdatedAt:  now,
		}
		payload, err := (drawingMutationFrame{Type: "drawing_upsert", Drawing: saved}).encode(auth)
		if err != nil {
			return AccountDrawingsDocument{}, nil, err
		}
		extraCap := 0
		if existing == nil {
			extraCap = 1
		}
		snap := cloneAccountForDrawingWrite(&prior, extraCap)
		snap.Drawings[id] = saved
		snap.Revision = revision
		snap.UpdatedAt = now
		return snap, payload, nil
	})
	if err != nil {
		return nil, 0, err
	}
	savedCopy := *saved
	savedCopy.Properties = append(json.RawMessage(nil), saved.Properties...)
	return &savedCopy, revision, nil
}

func (h *drawingSyncHub) deleteDrawing(auth drawingAuthContext, targetID string) (bool, int64, error) {
	id := strings.TrimSpace(targetID)
	if id == "" {
		return false, 0, nil
	}
	deleted := false
	revision, err := h.mutateDrawing(auth, func(prior AccountDrawingsDocument, revision int64) (AccountDrawingsDocument, []byte, error) {
		deleted = false
		removed, found := prior.Drawings[id]
		removedKey := id
		if !found {
			for k, candidate := range prior.Drawings {
				if candidate != nil && extractClientDrawingID(candidate.Properties) == id {
					removed, removedKey = candidate, k
					break
				}
			}
		}
		if removed == nil {
			return AccountDrawingsDocument{}, nil, nil
		}

		clientDrawingID := extractClientDrawingID(removed.Properties)
		if clientDrawingID == "" {
			clientDrawingID = removed.ID
		}
		payload, err := (drawingMutationFrame{
			Type:            "drawing_delete",
			DrawingID:       &removed.ID,
			ClientDrawingID: &clientDrawingID,
			Symbol:          &removed.Symbol,
			Timeframe:       &removed.Timeframe,
		}).encode(auth)
		if err != nil {
			return AccountDrawingsDocument{}, nil, err
		}
		snap := cloneAccountForDrawingWrite(&prior, 0)
		delete(snap.Drawings, removedKey)
		snap.Revision = revision
		snap.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
		deleted = true
		return snap, payload, nil
	})
	if err != nil {
		return false, 0, err
	}
	return deleted, revision, nil
}

func (h *drawingSyncHub) clearDrawings(auth drawingAuthContext, symbol, timeframe string) (int, int64, error) {
	sym := normalizeDrawingSymbol(symbol)
	tf := normalizeDrawingTimeframe(timeframe)
	key := drawingAccountKeyForAuth(auth)
	st, err := h.primeAccountDoc(key, auth.BrokerID, auth.AccountLogin)
	if err != nil {
		return 0, 0, err
	}
	payload, err := (drawingMutationFrame{Type: "drawings_clear", Symbol: &sym, Timeframe: &tf}).encode(auth)
	if err != nil {
		return 0, 0, err
	}
	st.mutationMu.Lock()
	defer st.mutationMu.Unlock()
	doc, prior := h.drawingMutationBase(key)
	revision, err := nextDrawingRevision(prior.Revision)
	if err != nil {
		return 0, 0, err
	}
	snap := cloneAccountForDrawingWrite(&prior, 0)
	deleted := 0
	for id, candidate := range snap.Drawings {
		if sym != "" && !strings.EqualFold(candidate.Symbol, sym) {
			continue
		}
		if tf != "" && candidate.Timeframe != "" && !strings.EqualFold(candidate.Timeframe, tf) {
			continue
		}
		delete(snap.Drawings, id)
		deleted++
	}
	snap.Revision = revision
	snap.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	if err := h.commitDrawingMutation(st, doc, snap, key, auth.AccountKey, payload); err != nil {
		return 0, 0, err
	}
	return deleted, snap.Revision, nil
}

func (h *drawingSyncHub) setVisibility(auth drawingAuthContext, symbol, timeframe string, hidden bool) (int64, map[string]bool, error) {
	sym := normalizeDrawingSymbol(symbol)
	tf := normalizeDrawingTimeframe(timeframe)
	visKey := normalizeVisibilityKey(sym, tf)
	var hiddenMap map[string]bool
	revision, err := h.mutateDrawing(auth, func(prior AccountDrawingsDocument, revision int64) (AccountDrawingsDocument, []byte, error) {
		snap := cloneAccountForVisibilityWrite(&prior)
		snap.DrawingsHidden[visKey] = hidden
		snap.DrawingsHidden["*"] = hidden
		snap.Revision = revision
		snap.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
		payload, err := (drawingMutationFrame{
			Type:           "drawing_visibility",
			Symbol:         &sym,
			Timeframe:      &tf,
			AccountWide:    true,
			DrawingsHidden: &hidden,
			HiddenMap:      snap.DrawingsHidden,
		}).encode(auth)
		if err != nil {
			return AccountDrawingsDocument{}, nil, err
		}
		hiddenMap = snap.DrawingsHidden
		return snap, payload, nil
	})
	if err != nil {
		return 0, nil, err
	}
	return revision, copyHiddenMap(hiddenMap), nil
}

func parseDrawingJWTClaims(token string) (drawingTokenClaims, error) {
	trimmed := strings.TrimSpace(token)
	parts := strings.Split(trimmed, ".")
	if len(parts) != 3 || parts[1] == "" {
		return drawingTokenClaims{}, errors.New("malformed bearer token")
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		payloadBytes, err = base64.URLEncoding.DecodeString(parts[1])
		if err != nil {
			return drawingTokenClaims{}, errors.New("invalid bearer token payload")
		}
	}
	var raw map[string]any
	if err := json.Unmarshal(payloadBytes, &raw); err != nil {
		return drawingTokenClaims{}, errors.New("invalid bearer token json")
	}

	readPositiveInt64 := func(keys ...string) int64 {
		for _, k := range keys {
			v, exists := raw[k]
			if !exists || v == nil {
				continue
			}
			switch val := v.(type) {
			case float64:
				if val > 0 {
					return int64(val)
				}
			case string:
				if parsed, perr := strconv.ParseInt(strings.TrimSpace(val), 10, 64); perr == nil && parsed > 0 {
					return parsed
				}
			}
		}
		return 0
	}

	login := readPositiveInt64("account_login", "accountLogin", "login", "username", "sub")
	if login <= 0 {
		return drawingTokenClaims{}, errors.New("token missing account_login")
	}
	exp := readPositiveInt64("exp")
	if exp > 0 && time.Now().Unix() >= exp {
		return drawingTokenClaims{}, errors.New("token expired")
	}
	brokerID := ""
	for _, k := range []string{"broker_id", "brokerId"} {
		if s, ok := raw[k].(string); ok && strings.TrimSpace(s) != "" {
			brokerID = strings.ToLower(strings.TrimSpace(s))
			break
		}
	}
	return drawingTokenClaims{
		BrokerID:     brokerID,
		AccountLogin: login,
		ExpiresAt:    exp,
	}, nil
}

type drawingMemResponseWriter struct {
	header http.Header
	status int
	buf    bytes.Buffer
}

func (m *drawingMemResponseWriter) Header() http.Header {
	if m.header == nil {
		m.header = make(http.Header)
	}
	return m.header
}

func (m *drawingMemResponseWriter) Write(p []byte) (int, error) {
	if m.status == 0 {
		m.status = http.StatusOK
	}
	return m.buf.Write(p)
}

func (m *drawingMemResponseWriter) WriteHeader(statusCode int) {
	if m.status == 0 {
		m.status = statusCode
	}
}

func (c *WebTerminalServer) verifyDrawingTokenUpstream(ctx context.Context, link *brokerLink, token string, claims drawingTokenClaims) error {
	if link == nil {
		return errors.New("no active broker link")
	}
	sess, err := link.getOrDialSession()
	if err != nil || sess == nil {
		return fmt.Errorf("broker session unavailable: %w", err)
	}
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	reqURL := fmt.Sprintf("http://127.0.0.1:18403/api/v2/account/%d", claims.AccountLogin)
	req, err := http.NewRequestWithContext(checkCtx, http.MethodGet, reqURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	if canon := c.canonicalBrokerIDForLink(link); canon != "" {
		req.Header.Set("X-Broker-ID", canon)
	}
	rec := &drawingMemResponseWriter{}
	sess.ProxyHTTP(rec, req, "gateway")
	if rec.status == http.StatusUnauthorized || rec.status == http.StatusForbidden {
		return errors.New("token rejected by broker gateway")
	}
	if rec.status >= 200 && rec.status < 300 {
		return nil
	}
	return fmt.Errorf("token verification failed with status %d", rec.status)
}

func (h *drawingSyncHub) verifyToken(ctx context.Context, link *brokerLink, linkBrokerID string, token string, claims drawingTokenClaims) error {
	if ctx == nil {
		ctx = context.Background()
	}
	normalizedBrokerID := strings.ToLower(strings.TrimSpace(linkBrokerID))
	cacheKey := verifiedTokenKey{
		brokerID: normalizedBrokerID,
		tokenSHA: sha256.Sum256([]byte(token)),
	}
	now := time.Now()
	h.tokenMu.RLock()
	if entry, ok := h.verifiedTokens[cacheKey]; ok && entry.brokerID == normalizedBrokerID && now.Before(entry.expiresAt) {
		h.tokenMu.RUnlock()
		return nil
	}
	h.tokenMu.RUnlock()

	if err := ctx.Err(); err != nil {
		return err
	}

	h.tokenMu.Lock()
	if entry, ok := h.verifiedTokens[cacheKey]; ok && entry.brokerID == normalizedBrokerID && now.Before(entry.expiresAt) {
		h.tokenMu.Unlock()
		return nil
	}
	if inFlight := h.verifying[cacheKey]; inFlight != nil {
		h.tokenMu.Unlock()
		select {
		case <-inFlight.done:
			return inFlight.err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if h.verifying == nil {
		h.verifying = make(map[verifiedTokenKey]*tokenVerifyCall)
	}
	call := &tokenVerifyCall{done: make(chan struct{})}
	h.verifying[cacheKey] = call
	verifyFn := h.verifyTokenFn
	h.tokenMu.Unlock()

	return h.runTokenVerify(ctx, link, normalizedBrokerID, cacheKey, token, claims, verifyFn, call)
}

func (h *drawingSyncHub) runTokenVerify(
	ctx context.Context,
	link *brokerLink,
	normalizedBrokerID string,
	cacheKey verifiedTokenKey,
	token string,
	claims drawingTokenClaims,
	verifyFn drawingTokenVerifier,
	call *tokenVerifyCall,
) error {
	var verifyErr error
	completed := false
	defer func() {
		if !completed && verifyErr == nil {
			verifyErr = errors.New("token verification aborted")
		}
		verifiedAt := time.Now()
		h.tokenMu.Lock()
		call.err = verifyErr
		if verifyErr == nil {
			ttl := verifiedAt.Add(drawingTokenCacheMaxTTL)
			if claims.ExpiresAt > 0 {
				expTime := time.Unix(claims.ExpiresAt, 0)
				if expTime.Before(ttl) {
					ttl = expTime
				}
			}
			if h.verifiedTokens == nil {
				h.verifiedTokens = make(map[verifiedTokenKey]verifiedTokenEntry)
			}
			if len(h.verifiedTokens) > 4096 {
				for k, v := range h.verifiedTokens {
					if verifiedAt.After(v.expiresAt) {
						delete(h.verifiedTokens, k)
					}
				}
			}
			h.verifiedTokens[cacheKey] = verifiedTokenEntry{
				brokerID:  normalizedBrokerID,
				claims:    claims,
				expiresAt: ttl,
			}
		}
		delete(h.verifying, cacheKey)
		h.tokenMu.Unlock()
		close(call.done)
	}()

	if verifyFn != nil {
		// Detach cancellation from the leader request so cancelling one HTTP call cannot abort
		// coalesced peer calls; verifyDrawingTokenUpstream enforces its own 5s timeout.
		verifyErr = verifyFn(context.WithoutCancel(ctx), link, token, claims)
	}
	completed = true
	return verifyErr
}

func extractBearerFromRequest(r *http.Request) string {
	if r == nil {
		return ""
	}
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authz) > 7 && strings.EqualFold(authz[:7], "Bearer ") {
		return strings.TrimSpace(authz[7:])
	}
	if r.URL != nil {
		if tok := strings.TrimSpace(r.URL.Query().Get("token")); tok != "" {
			return tok
		}
	}
	return ""
}

func (c *WebTerminalServer) resolveDrawingAuth(r *http.Request, link *brokerLink, tokenOverride string) (drawingAuthContext, int, error) {
	token := strings.TrimSpace(tokenOverride)
	if token == "" {
		token = extractBearerFromRequest(r)
	}
	if token == "" {
		return drawingAuthContext{}, http.StatusUnauthorized, errors.New("authorization token required")
	}
	claims, err := parseDrawingJWTClaims(token)
	if err != nil {
		return drawingAuthContext{}, http.StatusUnauthorized, err
	}

	linkBrokerID := strings.ToLower(strings.TrimSpace(c.canonicalBrokerIDForLink(link)))
	if linkBrokerID == "" && link != nil {
		bid, _, _ := c.linkIdentity(link)
		linkBrokerID = strings.ToLower(strings.TrimSpace(bid))
	}
	brokerID := claims.BrokerID
	if brokerID == "" {
		brokerID = linkBrokerID
	}
	if brokerID == "" {
		brokerID = "default"
	}
	if claims.BrokerID != "" && linkBrokerID != "" && !strings.EqualFold(claims.BrokerID, linkBrokerID) {
		return drawingAuthContext{}, http.StatusForbidden, errors.New("token broker mismatch")
	}
	if r != nil {
		if hdrBroker := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Broker-ID"))); hdrBroker != "" && !strings.EqualFold(hdrBroker, brokerID) {
			return drawingAuthContext{}, http.StatusForbidden, errors.New("broker header mismatch")
		}
	}

	hub := c.ensureDrawingHub()
	ctx := context.Background()
	if r != nil {
		ctx = r.Context()
	}
	if err := hub.verifyToken(ctx, link, linkBrokerID, token, claims); err != nil {
		return drawingAuthContext{}, http.StatusUnauthorized, err
	}

	clientID := ""
	if r != nil {
		clientID = strings.TrimSpace(r.Header.Get("X-Client-ID"))
		if clientID == "" && r.URL != nil {
			clientID = strings.TrimSpace(r.URL.Query().Get("clientId"))
		}
	}
	return drawingAuthContext{
		BrokerID:     brokerID,
		AccountLogin: claims.AccountLogin,
		AccountKey:   normalizeDrawingAccountKey(brokerID, claims.AccountLogin),
		ClientID:     clientID,
	}, http.StatusOK, nil
}

const (
	drawingAccountUnavailableCode    = "drawing_account_unavailable"
	drawingAccountUnavailableMessage = "drawing account is temporarily unavailable, retry"
)

// drawingAccountUnavailableFrame tells one WebSocket subscriber that its snapshot could not be loaded.
// It is sent for that request only; nothing is cached.
var drawingAccountUnavailableFrame = encodeDrawingAccountUnavailableFrame()

// encodeDrawingAccountUnavailableFrame builds the frame from the constants above. Field order matches the
// wire format the UI reads.
func encodeDrawingAccountUnavailableFrame() []byte {
	payload, err := json.Marshal(struct {
		Type      string `json:"type"`
		Error     string `json:"error"`
		Code      string `json:"code"`
		Retryable bool   `json:"retryable"`
	}{"error", drawingAccountUnavailableMessage, drawingAccountUnavailableCode, true})
	if err != nil {
		panic(err)
	}
	return payload
}

// writeDrawingError reports transient load failures with stable HTTP statuses and codes.
func writeDrawingError(w http.ResponseWriter, err error) {
	if errors.Is(err, errDrawingAccountUnavailable) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"success":   false,
			"error":     drawingAccountUnavailableMessage,
			"code":      drawingAccountUnavailableCode,
			"retryable": true,
		})
		return
	}
	writeJSON(w, http.StatusBadRequest, map[string]any{"success": false, "error": err.Error()})
}

func (c *WebTerminalServer) serveDrawingSyncHTTP(w http.ResponseWriter, r *http.Request, normPath string) {
	link := c.linkForRequest(r)
	auth, status, err := c.resolveDrawingAuth(r, link, "")
	if err != nil {
		writeJSON(w, status, map[string]any{"success": false, "error": err.Error()})
		return
	}

	hub := c.ensureDrawingHub()
	subPath := strings.TrimPrefix(normPath, "/api/fix/drawings")
	subPath = strings.TrimSuffix(subPath, "/")

	// Visibility endpoint: GET / PUT /api/fix/drawings/visibility
	if subPath == "/visibility" {
		switch r.Method {
		case http.MethodGet:
			sym := r.URL.Query().Get("symbol")
			tf := r.URL.Query().Get("timeframe")
			rev, _, hidden, hiddenMap, err := hub.snapshotFor(auth.BrokerID, auth.AccountLogin, sym, tf)
			if err != nil {
				writeDrawingError(w, err)
				return
			}
			body := map[string]any{
				"success":        true,
				"brokerId":       auth.BrokerID,
				"accountLogin":   auth.AccountLogin,
				"revision":       rev,
				"drawingsHidden": hidden,
				"hiddenMap":      hiddenMap,
			}
			writeJSON(w, http.StatusOK, body)
			return
		case http.MethodPut, http.MethodPost:
			r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
			var req struct {
				Symbol         string `json:"symbol"`
				Timeframe      string `json:"timeframe"`
				DrawingsHidden bool   `json:"drawingsHidden"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"success": false, "error": "invalid visibility payload"})
				return
			}
			rev, hiddenMap, verr := hub.setVisibility(auth, req.Symbol, req.Timeframe, req.DrawingsHidden)
			if verr != nil {
				writeDrawingError(w, verr)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"success":        true,
				"brokerId":       auth.BrokerID,
				"accountLogin":   auth.AccountLogin,
				"revision":       rev,
				"symbol":         normalizeDrawingSymbol(req.Symbol),
				"timeframe":      normalizeDrawingTimeframe(req.Timeframe),
				"drawingsHidden": req.DrawingsHidden,
				"hiddenMap":      hiddenMap,
			})
			return
		default:
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"success": false, "error": "method not allowed"})
			return
		}
	}

	// Collection endpoints: GET / POST / DELETE /api/fix/drawings
	if subPath == "" {
		switch r.Method {
		case http.MethodGet:
			sym := r.URL.Query().Get("symbol")
			tf := r.URL.Query().Get("timeframe")
			rev, list, hidden, hiddenMap, err := hub.snapshotFor(auth.BrokerID, auth.AccountLogin, sym, tf)
			if err != nil {
				writeDrawingError(w, err)
				return
			}
			body := map[string]any{
				"success":        true,
				"brokerId":       auth.BrokerID,
				"accountLogin":   auth.AccountLogin,
				"revision":       rev,
				"drawings":       list,
				"drawingsHidden": hidden,
				"hiddenMap":      hiddenMap,
			}
			writeJSON(w, http.StatusOK, body)
			return
		case http.MethodPost:
			r.Body = http.MaxBytesReader(w, r.Body, maxDrawingBodyBytes)
			var req struct {
				ID         string          `json:"id"`
				Type       string          `json:"type"`
				Symbol     string          `json:"symbol"`
				Timeframe  string          `json:"timeframe"`
				Properties json.RawMessage `json:"properties"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"success": false, "error": "invalid drawing payload"})
				return
			}
			saved, rev, uerr := hub.upsertDrawing(auth, req.ID, req.Type, req.Symbol, req.Timeframe, req.Properties)
			if uerr != nil {
				writeDrawingError(w, uerr)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"success":   true,
				"drawingId": saved.ID,
				"message":   "Drawing saved",
				"revision":  rev,
				"drawing":   saved,
			})
			return
		case http.MethodDelete:
			sym := r.URL.Query().Get("symbol")
			tf := r.URL.Query().Get("timeframe")
			deleted, rev, cerr := hub.clearDrawings(auth, sym, tf)
			if cerr != nil {
				writeDrawingError(w, cerr)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"success":      true,
				"deletedCount": deleted,
				"revision":     rev,
			})
			return
		default:
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"success": false, "error": "method not allowed"})
			return
		}
	}

	// Item endpoints: PUT / DELETE /api/fix/drawings/{id}
	rawID := strings.TrimPrefix(subPath, "/")
	if decoded, err := url.PathUnescape(rawID); err == nil && strings.TrimSpace(decoded) != "" {
		rawID = decoded
	}
	switch r.Method {
	case http.MethodPut:
		r.Body = http.MaxBytesReader(w, r.Body, maxDrawingBodyBytes)
		var req struct {
			Type       string          `json:"type"`
			Symbol     string          `json:"symbol"`
			Timeframe  string          `json:"timeframe"`
			Properties json.RawMessage `json:"properties"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"success": false, "error": "invalid drawing payload"})
			return
		}
		saved, rev, uerr := hub.upsertDrawing(auth, rawID, req.Type, req.Symbol, req.Timeframe, req.Properties)
		if uerr != nil {
			writeDrawingError(w, uerr)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"success":   true,
			"drawingId": saved.ID,
			"message":   "Drawing updated",
			"revision":  rev,
			"drawing":   saved,
		})
		return
	case http.MethodDelete:
		deleted, rev, derr := hub.deleteDrawing(auth, rawID)
		if derr != nil {
			writeDrawingError(w, derr)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"success":  true,
			"deleted":  deleted,
			"revision": rev,
		})
		return
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"success": false, "error": "method not allowed"})
		return
	}
}

func (c *WebTerminalServer) serveDrawingSyncWS(w http.ResponseWriter, r *http.Request) {
	link := c.linkForRequest(r)
	initialToken := extractBearerFromRequest(r)
	var auth drawingAuthContext
	hasAuth := false
	if initialToken != "" {
		resolved, status, err := c.resolveDrawingAuth(r, link, initialToken)
		if err != nil {
			writeJSON(w, status, map[string]any{"success": false, "error": err.Error()})
			return
		}
		auth = resolved
		hasAuth = true
	}

	conn, err := drawingSyncWSUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(maxDrawingBodyBytes)

	if !hasAuth {
		_ = conn.SetReadDeadline(time.Now().Add(drawingWSAuthWait))
		_, raw, rerr := conn.ReadMessage()
		if rerr != nil {
			return
		}
		var authMsg struct {
			Action   string `json:"action"`
			Token    string `json:"token"`
			ClientID string `json:"clientId"`
		}
		if json.Unmarshal(raw, &authMsg) != nil || strings.TrimSpace(authMsg.Token) == "" {
			_ = conn.WriteJSON(map[string]any{"type": "error", "error": "authentication required"})
			return
		}
		resolved, _, aerr := c.resolveDrawingAuth(r, link, authMsg.Token)
		if aerr != nil {
			_ = conn.WriteJSON(map[string]any{"type": "error", "error": aerr.Error()})
			return
		}
		if strings.TrimSpace(authMsg.ClientID) != "" {
			resolved.ClientID = strings.TrimSpace(authMsg.ClientID)
		}
		auth = resolved
	}

	hub := c.ensureDrawingHub()
	sub := newDrawingWSSub(auth.AccountKey, auth.ClientID)
	// Gate deliveries before registering: the subscriber is registered before its snapshot so no broadcast
	// is missed between the two, and the gate keeps those broadcasts back until the snapshot is queued.
	sub.awaitingSnapshot.Store(true)
	hub.registerSub(sub)
	defer hub.unregisterSub(sub)

	// Enqueue immediate full snapshot so newly joined devices hydrate instantaneously. If the account cannot
	// be loaded, this socket has no base and must not receive deltas: send the error best-effort, then close
	// with "try again later". The UI reconnects with backoff.
	if err := hub.enqueueSnapshot(sub, auth.BrokerID, auth.AccountLogin); err != nil {
		closeDeadline := time.Now().Add(hub.effectiveWSWriteWait())
		_ = conn.SetWriteDeadline(closeDeadline)
		_ = conn.WriteMessage(websocket.TextMessage, drawingAccountUnavailableFrame)
		_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseTryAgainLater, ""), closeDeadline)
		return
	}

	writeWait := hub.effectiveWSWriteWait()

	// Dedicated write pump so broadcasts never contend on socket writes.
	writeDone := make(chan struct{})
	go func() {
		defer close(writeDone)
		defer func() {
			sub.close()
			_ = conn.Close()
		}()
		ticker := time.NewTicker(drawingWSPingInterval)
		defer ticker.Stop()
		for {
			select {
			case <-sub.done:
				_ = conn.SetWriteDeadline(time.Now().Add(writeWait))
				_ = conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			default:
			}
			select {
			case <-sub.done:
				_ = conn.SetWriteDeadline(time.Now().Add(writeWait))
				_ = conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			case msg := <-sub.sendCh:
				select {
				case <-sub.done:
					_ = conn.SetWriteDeadline(time.Now().Add(writeWait))
					_ = conn.WriteMessage(websocket.CloseMessage, []byte{})
					return
				default:
				}
				_ = conn.SetWriteDeadline(time.Now().Add(writeWait))
				if werr := conn.WriteMessage(websocket.TextMessage, msg); werr != nil {
					return
				}
			case <-ticker.C:
				_ = conn.SetWriteDeadline(time.Now().Add(writeWait))
				if perr := conn.WriteMessage(websocket.PingMessage, nil); perr != nil {
					return
				}
			}
		}
	}()

	_ = conn.SetReadDeadline(time.Now().Add(drawingWSPongWait))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(drawingWSPongWait))
	})

	for {
		_, raw, rerr := conn.ReadMessage()
		if rerr != nil {
			if !errors.Is(rerr, io.EOF) {
				// Normal close or timeout exits the read loop cleanly.
			}
			break
		}
		_ = conn.SetReadDeadline(time.Now().Add(drawingWSPongWait))
		var msg struct {
			Action string `json:"action"`
		}
		if json.Unmarshal(raw, &msg) != nil {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(msg.Action)) {
		case "ping":
			if pongBytes, merr := json.Marshal(map[string]any{"type": "pong", "ts": time.Now().UnixMilli()}); merr == nil {
				sub.enqueue(pongBytes)
			}
		case "sync", "snapshot":
			if err := hub.enqueueSnapshot(sub, auth.BrokerID, auth.AccountLogin); err != nil {
				sub.enqueue(drawingAccountUnavailableFrame)
			}
		}
	}

	sub.close()
	<-writeDone
}
