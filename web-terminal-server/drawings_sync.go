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
	"syscall"
	"time"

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

var drawingSafeSegmentRe = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

var drawingSyncWSUpgrader = websocket.Upgrader{
	ReadBufferSize:    16 * 1024,
	WriteBufferSize:   64 * 1024,
	EnableCompression: false,
	CheckOrigin:       isAllowedWebTerminalOrigin,
}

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
		close(s.done)
	})
}

func (s *drawingWSSub) enqueue(payload []byte) {
	select {
	case <-s.done:
		return
	default:
	}
	select {
	case <-s.done:
	case s.sendCh <- payload:
	default:
	}
}

func (s *drawingWSSub) enqueueDropOldest(payload []byte) {
	select {
	case <-s.done:
		return
	default:
	}
	select {
	case <-s.done:
		return
	case s.sendCh <- payload:
	default:
		// Slow consumer: drop oldest queued message so real-time state stays fresh
		// without blocking the other 99+ subscribers on the same account.
		select {
		case <-s.done:
			return
		case <-s.sendCh:
		default:
		}
		select {
		case <-s.done:
		case s.sendCh <- payload:
		default:
		}
	}
}

type verifiedTokenEntry struct {
	claims    drawingTokenClaims
	expiresAt time.Time
}

type drawingTokenVerifier func(ctx context.Context, link *brokerLink, token string, claims drawingTokenClaims) error

// errDrawingPersistBlocked is returned by mutations and waits for an account whose saved state cannot be used safely. Persistence for that account stays off for the life of the process, and
// mutations are refused before any in-memory change, so the file is never overwritten.
var errDrawingPersistBlocked = errors.New("drawing persistence disabled for account")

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
	blocked      bool // mutations and persistence are refused until restart
}

// accountLoadCall is a shared in-flight disk load for one account (per-account singleflight).
// waiters counts callers parked on done and is guarded by drawingSyncHub.mu.
type accountLoadCall struct {
	done    chan struct{}
	waiters int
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

	persistMu        sync.Mutex
	persistState     map[string]*accountPersistState
	persistWriteHook func(AccountDrawingsDocument)
	renameSnapshotFn func(string, string) error
	wsWriteWait      time.Duration

	tokenMu        sync.RWMutex
	verifiedTokens map[[32]byte]verifiedTokenEntry

	verifyTokenFn drawingTokenVerifier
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
		verifiedTokens: make(map[[32]byte]verifiedTokenEntry),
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
	return safeStorageSegment(brokerID) + "::" + strconv.FormatInt(accountLogin, 10)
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
	cleaned := drawingSafeSegmentRe.ReplaceAllString(strings.ToLower(strings.TrimSpace(raw)), "_")
	cleaned = strings.Trim(cleaned, "._-")
	if cleaned == "" {
		return "default"
	}
	return cleaned
}

func (h *drawingSyncHub) accountFilePath(brokerID string, accountLogin int64) string {
	if h.storageDir == "" {
		return ""
	}
	brokerSeg := safeStorageSegment(brokerID)
	fileName := fmt.Sprintf("%d.json", accountLogin)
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
// it. The returned pointer is stable for the life of the hub. The caller must call h.mu.Unlock().
func (h *drawingSyncHub) lockAccountDoc(key, brokerID string, accountLogin int64) *AccountDrawingsDocument {
	h.mu.Lock()
	for {
		if doc := h.accounts[key]; doc != nil {
			return doc
		}
		if call := h.loading[key]; call != nil {
			call.waiters++
			h.loadCondLocked().Broadcast()
			h.mu.Unlock()
			<-call.done
			h.mu.Lock()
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
// finished load is cached under h.mu before the waiters wake. A panicking load caches nothing, and the
// next caller starts a fresh load.
func (h *drawingSyncHub) runAccountLoad(key, brokerID string, accountLogin int64, call *accountLoadCall) {
	var loaded *AccountDrawingsDocument
	defer func() {
		h.mu.Lock()
		if loaded != nil && h.accounts[key] == nil {
			h.accounts[key] = loaded
		}
		delete(h.loading, key)
		h.mu.Unlock()
		close(call.done)
	}()
	loaded = h.loadAccountFromDisk(key, brokerID, accountLogin)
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
// snapshot can never overwrite the user's saved drawings. Any other read error is retried with backoff,
// and if it persists the account is blocked while the file stays exactly where it is.
func (h *drawingSyncHub) loadAccountFromDisk(key, brokerID string, accountLogin int64) *AccountDrawingsDocument {
	doc := newAccountDrawingsDocument(brokerID, accountLogin)
	fp := h.accountFilePath(brokerID, accountLogin)
	if fp == "" {
		return doc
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
			return loaded
		}
	}
	switch {
	case errors.Is(err, os.ErrNotExist):
		return doc
	case isAccountFileDecodeErr(err):
		h.quarantineAccountFile(key, fp, err)
	default:
		h.blockAccountFile(key, fp, err)
	}
	return doc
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

func (h *drawingSyncHub) quarantineAccountFile(key, fp string, cause error) {
	base := filepath.Base(fp)
	reason := describeAccountFileErr(cause)
	candidate := fp + ".corrupt-" + strconv.FormatInt(time.Now().UnixNano(), 10)
	side, operation, err := h.moveAccountFileAside(fp, candidate)
	if err != nil {
		h.setAccountBlocked(key)
		log.Printf("[drawing-sync] account file %s unusable (%s) and could not be moved aside (%s: %s); persistence disabled for this account until restart", base, reason, operation, describeAccountFileErr(err))
		return
	}
	log.Printf("[drawing-sync] account file %s unusable (%s); moved aside to %s and started an empty drawing document", base, reason, filepath.Base(side))
}

// blockAccountFile disables persistence for an account whose file could not be read. The file is not
// renamed, so its saved bytes stay where they are and nothing is overwritten.
func (h *drawingSyncHub) blockAccountFile(key, fp string, cause error) {
	h.setAccountBlocked(key)
	log.Printf("[drawing-sync] account file %s unreadable (read: %s); left in place and persistence disabled for this account until restart", filepath.Base(fp), describeAccountFileErr(cause))
}

// setAccountBlocked disables persistence and mutations for an account for the life of the process.
func (h *drawingSyncHub) setAccountBlocked(key string) {
	st := h.getOrCreatePersistState(key)
	st.mu.Lock()
	st.blocked = true
	st.signalLocked()
	st.mu.Unlock()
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
		Drawings:       make(map[string]*SyncedDrawing, len(doc.Drawings)),
		DrawingsHidden: make(map[string]bool, len(doc.DrawingsHidden)),
		UpdatedAt:      doc.UpdatedAt,
	}
	for id, d := range doc.Drawings {
		if d == nil {
			continue
		}
		copyDoc.Drawings[id] = d
	}
	for k, v := range doc.DrawingsHidden {
		copyDoc.DrawingsHidden[k] = v
	}
	return copyDoc
}

func (h *drawingSyncHub) setPersistHooks(writeHook func(AccountDrawingsDocument), renameFn func(string, string) error) {
	h.persistMu.Lock()
	h.persistWriteHook = writeHook
	h.renameSnapshotFn = renameFn
	h.persistMu.Unlock()
}

func (h *drawingSyncHub) getPersistHooks() (func(AccountDrawingsDocument), func(string, string) error) {
	h.persistMu.Lock()
	writeHook := h.persistWriteHook
	renameFn := h.renameSnapshotFn
	h.persistMu.Unlock()
	return writeHook, renameFn
}

func (h *drawingSyncHub) getOrCreatePersistState(key string) *accountPersistState {
	h.persistMu.Lock()
	if h.persistState == nil {
		h.persistState = make(map[string]*accountPersistState)
	}
	st := h.persistState[key]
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
	hasPath := h.accountFilePath(doc.BrokerID, doc.AccountLogin) != ""

	st.mu.Lock()
	if st.blocked {
		st.mu.Unlock()
		return errDrawingPersistBlocked
	}
	if !hasPath {
		st.mu.Unlock()
		return nil
	}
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
			base := filepath.Base(h.accountFilePath(next.BrokerID, next.AccountLogin))
			category := describeAccountFileErr(err)
			log.Printf("[drawing-sync] account file %s: %s failed (%s)", base, operation, category)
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
		if st.blocked {
			st.mu.Unlock()
			return errDrawingPersistBlocked
		}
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

func (h *drawingSyncHub) snapshotFor(brokerID string, accountLogin int64, symbol, timeframe string) (int64, []*SyncedDrawing, bool, map[string]bool) {
	doc := *h.lockAccountDoc(normalizeDrawingAccountKey(brokerID, accountLogin), brokerID, accountLogin)
	h.mu.Unlock()
	return doc.Revision, sortedDrawingsSlice(doc.Drawings, symbol, timeframe),
		resolveHiddenForScope(doc.DrawingsHidden, symbol, timeframe), copyHiddenMap(doc.DrawingsHidden)
}

func (s *accountPersistState) isBlocked() bool {
	s.mu.Lock()
	blocked := s.blocked
	s.mu.Unlock()
	return blocked
}

// persistBlocked reports whether an account's persistence is disabled. It never creates state.
func (h *drawingSyncHub) persistBlocked(key string) bool {
	h.persistMu.Lock()
	st := h.persistState[key]
	h.persistMu.Unlock()
	return st != nil && st.isBlocked()
}

// primeAccountDoc loads the account into the cache if it is not there yet, with no broadcastMu held by
// the caller, and returns the account's persist state. Callers take broadcastMu only after this, so a
// cache miss never does disk I/O under it. A cached account stays cached, so the lockAccountDoc taken
// later under broadcastMu is an O(1) map hit.
func (h *drawingSyncHub) primeAccountDoc(key, brokerID string, accountLogin int64) *accountPersistState {
	h.lockAccountDoc(key, brokerID, accountLogin)
	h.mu.Unlock()
	return h.getOrCreatePersistState(key)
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

// enqueueSnapshot queues a full drawing_snapshot in revision order with the account's broadcasts.
// Up to three optimistic attempts encode outside the lock, then verify the revision before enqueue.
// The last attempt encodes under broadcastMu so continuous writers cannot starve the snapshot.
func (h *drawingSyncHub) enqueueSnapshot(sub *drawingWSSub, brokerID string, accountLogin int64) {
	key := normalizeDrawingAccountKey(brokerID, accountLogin)
	st := h.primeAccountDoc(key, brokerID, accountLogin)
	const maxAttempts = 4
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		lastAttempt := attempt == maxAttempts
		st.broadcastMu.Lock()
		doc := *h.lockAccountDoc(key, brokerID, accountLogin)
		h.mu.Unlock()
		blocked := st.isBlocked()
		if !lastAttempt {
			st.broadcastMu.Unlock()
		}

		payload, err := encodeDrawingSnapshot(doc, blocked, brokerID, accountLogin)
		if lastAttempt {
			if err == nil {
				sub.enqueue(payload)
			}
			st.broadcastMu.Unlock()
			return
		}
		if err != nil {
			return
		}
		if h.beforeSnapshotRecheck != nil {
			h.beforeSnapshotRecheck()
		}

		st.broadcastMu.Lock()
		if h.cachedRevision(key) == doc.Revision && st.isBlocked() == blocked {
			sub.enqueue(payload)
			st.broadcastMu.Unlock()
			return
		}
		st.broadcastMu.Unlock()
	}
}

func encodeDrawingSnapshot(doc AccountDrawingsDocument, blocked bool, brokerID string, accountLogin int64) ([]byte, error) {
	if blocked {
		return json.Marshal(map[string]any{
			"type":               "error",
			"error":              drawingPersistBlockedMessage,
			"code":               drawingPersistBlockedCode,
			"persistenceBlocked": true,
		})
	}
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

func (frame drawingMutationFrame) encode(auth drawingAuthContext) ([]byte, error) {
	frame.BrokerID = auth.BrokerID
	frame.AccountLogin = auth.AccountLogin
	frame.OriginClientID = auth.ClientID
	// The longest int64 reserves enough capacity to finalize in place.
	frame.Revision = -1 << 63
	payload, err := json.Marshal(frame)
	if err != nil {
		return nil, err
	}
	return payload[:len(payload)-len("-9223372036854775808}")], nil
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
	key := normalizeDrawingAccountKey(auth.BrokerID, auth.AccountLogin)
	st := h.primeAccountDoc(key, auth.BrokerID, auth.AccountLogin)
	if st.isBlocked() {
		return 0, errDrawingPersistBlocked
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

	var saved *SyncedDrawing
	revision, err := h.mutateDrawing(auth, func(prior AccountDrawingsDocument, revision int64) (AccountDrawingsDocument, []byte, error) {
		now := time.Now().UTC().Format(time.RFC3339Nano)
		createdAt, savedTimeframe := now, tf
		if existing := prior.Drawings[id]; existing != nil && existing.CreatedAt != "" {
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
			UserID:     strconv.FormatInt(auth.AccountLogin, 10),
			Properties: append(json.RawMessage(nil), properties...),
			CreatedAt:  createdAt,
			UpdatedAt:  now,
		}
		payload, err := (drawingMutationFrame{Type: "drawing_upsert", Drawing: saved}).encode(auth)
		if err != nil {
			return AccountDrawingsDocument{}, nil, err
		}
		snap := cloneAccountDocument(&prior)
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
		snap := cloneAccountDocument(&prior)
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
	key := normalizeDrawingAccountKey(auth.BrokerID, auth.AccountLogin)
	st := h.primeAccountDoc(key, auth.BrokerID, auth.AccountLogin)
	if st.isBlocked() {
		return 0, 0, errDrawingPersistBlocked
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
	snap := cloneAccountDocument(&prior)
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
		snap := cloneAccountDocument(&prior)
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

func (h *drawingSyncHub) verifyToken(ctx context.Context, link *brokerLink, token string, claims drawingTokenClaims) error {
	sum := sha256.Sum256([]byte(token))
	now := time.Now()
	h.tokenMu.RLock()
	if entry, ok := h.verifiedTokens[sum]; ok && now.Before(entry.expiresAt) {
		h.tokenMu.RUnlock()
		return nil
	}
	h.tokenMu.RUnlock()

	if h.verifyTokenFn != nil {
		if err := h.verifyTokenFn(ctx, link, token, claims); err != nil {
			return err
		}
	}

	ttl := now.Add(drawingTokenCacheMaxTTL)
	if claims.ExpiresAt > 0 {
		expTime := time.Unix(claims.ExpiresAt, 0)
		if expTime.Before(ttl) {
			ttl = expTime
		}
	}
	h.tokenMu.Lock()
	if len(h.verifiedTokens) > 4096 {
		for k, v := range h.verifiedTokens {
			if now.After(v.expiresAt) {
				delete(h.verifiedTokens, k)
			}
		}
	}
	h.verifiedTokens[sum] = verifiedTokenEntry{claims: claims, expiresAt: ttl}
	h.tokenMu.Unlock()
	return nil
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
	if err := hub.verifyToken(ctx, link, token, claims); err != nil {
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
	drawingPersistBlockedCode    = "drawing_persistence_blocked"
	drawingPersistBlockedMessage = "drawing persistence is blocked for this account"
)

// writeDrawingError reports blocked persistence with a stable HTTP status and code.
func writeDrawingError(w http.ResponseWriter, err error) {
	if errors.Is(err, errDrawingPersistBlocked) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"success":            false,
			"error":              drawingPersistBlockedMessage,
			"code":               drawingPersistBlockedCode,
			"persistenceBlocked": true,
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
			rev, _, hidden, hiddenMap := hub.snapshotFor(auth.BrokerID, auth.AccountLogin, sym, tf)
			if hub.persistBlocked(auth.AccountKey) {
				writeDrawingError(w, errDrawingPersistBlocked)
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
			rev, list, hidden, hiddenMap := hub.snapshotFor(auth.BrokerID, auth.AccountLogin, sym, tf)
			if hub.persistBlocked(auth.AccountKey) {
				writeDrawingError(w, errDrawingPersistBlocked)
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
	hub.registerSub(sub)
	defer hub.unregisterSub(sub)

	sendSnapshot := func() {
		// enqueueSnapshot keeps the snapshot ordered against concurrent broadcasts, so a subscriber never
		// receives an older snapshot after a newer revision.
		hub.enqueueSnapshot(sub, auth.BrokerID, auth.AccountLogin)
	}

	// Enqueue immediate full snapshot so newly joined devices hydrate instantaneously.
	sendSnapshot()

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
			sendSnapshot()
		}
	}

	sub.close()
	<-writeDone
}
