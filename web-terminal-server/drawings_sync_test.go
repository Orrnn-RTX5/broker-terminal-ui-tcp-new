package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func makeTestDrawingJWT(brokerID string, accountLogin int64, expOffset time.Duration) string {
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	claims := map[string]any{
		"broker_id":     brokerID,
		"account_login": accountLogin,
		"username":      fmt.Sprintf("%d", accountLogin),
		"exp":           time.Now().Add(expOffset).Unix(),
	}
	payloadBytes, _ := json.Marshal(claims)
	payload := base64.RawURLEncoding.EncodeToString(payloadBytes)
	return hdr + "." + payload + ".test-sig"
}

func newTestDrawingServer(t *testing.T, brokerID string) (*WebTerminalServer, string) {
	t.Helper()
	storageDir := t.TempDir()
	srv := &WebTerminalServer{
		defaultPort:   18403,
		sessionTokens: make(map[string]string),
	}
	srv.setDefaultBroker(brokerID, strings.ToUpper(brokerID), "127.0.0.1:1")
	hub := newDrawingSyncHub(storageDir)
	hub.verifyTokenFn = func(context.Context, *brokerLink, string, drawingTokenClaims) error {
		return nil
	}
	srv.drawingHubOnce.Do(func() {
		srv.drawingHub = hub
	})
	return srv, storageDir
}

func TestDrawingSyncRESTPersistenceAndIsolation(t *testing.T) {
	srv, storageDir := newTestDrawingServer(t, "test-broker")
	ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
	defer ts.Close()

	tok200010 := makeTestDrawingJWT("test-broker", 200010, time.Hour)
	tok200011 := makeTestDrawingJWT("test-broker", 200011, time.Hour)
	tokOtherBroker := makeTestDrawingJWT("other-broker", 200010, time.Hour)
	tokExpired := makeTestDrawingJWT("test-broker", 200010, -time.Minute)

	// Missing / expired / cross-broker tokens are rejected
	reqNoAuth, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/fix/drawings?symbol=EURUSD", nil)
	resp, err := http.DefaultClient.Do(reqNoAuth)
	if err != nil {
		t.Fatalf("GET no auth: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}

	reqExpired, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/fix/drawings?symbol=EURUSD", nil)
	reqExpired.Header.Set("Authorization", "Bearer "+tokExpired)
	resp, err = http.DefaultClient.Do(reqExpired)
	if err != nil {
		t.Fatalf("GET expired auth: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for expired token, got %d", resp.StatusCode)
	}

	reqOtherBroker, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/fix/drawings?symbol=EURUSD", nil)
	reqOtherBroker.Header.Set("Authorization", "Bearer "+tokOtherBroker)
	resp, err = http.DefaultClient.Do(reqOtherBroker)
	if err != nil {
		t.Fatalf("GET mismatched broker: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for mismatched broker token, got %d", resp.StatusCode)
	}

	// Save a drawing on account 200010
	body := `{"type":"hline","symbol":"EURUSD","timeframe":"M1","properties":{"id":"d-line-1","points":[{"time":1700000000,"price":1.095}],"color":"#3b82f6"}}`
	reqSave, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/fix/drawings", bytes.NewBufferString(body))
	reqSave.Header.Set("Authorization", "Bearer "+tok200010)
	reqSave.Header.Set("Content-Type", "application/json")
	resp, err = http.DefaultClient.Do(reqSave)
	if err != nil {
		t.Fatalf("POST save: %v", err)
	}
	var saveOut struct {
		Success   bool   `json:"success"`
		DrawingID string `json:"drawingId"`
	}
	if derr := json.NewDecoder(resp.Body).Decode(&saveOut); derr != nil {
		resp.Body.Close()
		t.Fatalf("decode save response: %v", derr)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !saveOut.Success || saveOut.DrawingID != "d-line-1" {
		t.Fatalf("unexpected save response: status=%d body=%+v", resp.StatusCode, saveOut)
	}

	// Account 200011 on the same broker must NOT see 200010's drawings
	reqOtherAcc, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/fix/drawings?symbol=EURUSD&timeframe=M1", nil)
	reqOtherAcc.Header.Set("Authorization", "Bearer "+tok200011)
	resp, err = http.DefaultClient.Do(reqOtherAcc)
	if err != nil {
		t.Fatalf("GET other account: %v", err)
	}
	var otherOut struct {
		Drawings []SyncedDrawing `json:"drawings"`
	}
	if derr := json.NewDecoder(resp.Body).Decode(&otherOut); derr != nil {
		resp.Body.Close()
		t.Fatalf("decode other account response: %v", derr)
	}
	resp.Body.Close()
	if len(otherOut.Drawings) != 0 {
		t.Fatalf("account 200011 leaked %d drawings from 200010", len(otherOut.Drawings))
	}

	// Hide drawings on 200010 EURUSD M1
	reqHide, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/fix/drawings/visibility", bytes.NewBufferString(`{"symbol":"EURUSD","timeframe":"M1","drawingsHidden":true}`))
	reqHide.Header.Set("Authorization", "Bearer "+tok200010)
	reqHide.Header.Set("Content-Type", "application/json")
	resp, err = http.DefaultClient.Do(reqHide)
	if err != nil {
		t.Fatalf("PUT visibility: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on visibility PUT, got %d", resp.StatusCode)
	}

	// Flush async disk persistence deterministically and reload from a fresh hub pointing at storageDir
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.ensureDrawingHub().waitForPersisted(ctx, "test-broker", 200010); err != nil {
		t.Fatalf("waitForPersisted failed: %v", err)
	}
	reloadedHub := newDrawingSyncHub(storageDir)
	rev, list, hidden, hiddenMap := snapshotForT(t, reloadedHub, "test-broker", 200010, "EURUSD", "M1")
	if rev != 2 || len(list) != 1 || list[0].ID != "d-line-1" || !hidden || !hiddenMap["EURUSD::M1"] || !hiddenMap["*"] {
		t.Fatalf("reloaded hub missed persisted drawing/visibility: rev=%d count=%d hidden=%v hiddenMap=%v", rev, len(list), hidden, hiddenMap)
	}
	assertNoTempDrawingFiles(t, filepath.Join(storageDir, "test-broker"))
}

func assertNoTempDrawingFiles(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return
		}
		t.Fatalf("ReadDir(%s): %v", dir, err)
	}
	for _, entry := range entries {
		if strings.Contains(entry.Name(), ".tmp.") {
			t.Fatalf("unexpected leftover temp file in %s: %s", dir, entry.Name())
		}
	}
}

func TestDrawingSyncPersistenceOutOfOrderCompletionNewestWins(t *testing.T) {
	auth := drawingAuthContext{
		BrokerID:     "test-broker",
		AccountLogin: 200010,
		AccountKey:   normalizeDrawingAccountKey("test-broker", 200010),
		ClientID:     "test-client",
	}

	t.Run("in_flight_slow_write_superseded_by_upsert_delete_clear_visibility", func(t *testing.T) {
		storageDir := t.TempDir()
		hub := newDrawingSyncHub(storageDir)

		rev1Started := make(chan struct{})
		releaseRev1 := make(chan struct{})
		var rev1Once sync.Once
		var releaseRev1Once sync.Once
		releaseRev1Fn := func() { releaseRev1Once.Do(func() { close(releaseRev1) }) }

		rev5Started := make(chan struct{})
		releaseRev5 := make(chan struct{})
		var rev5Once sync.Once
		var releaseRev5Once sync.Once
		releaseRev5Fn := func() { releaseRev5Once.Do(func() { close(releaseRev5) }) }

		// LIFO defers: release hooks first, then drain worker before t.TempDir cleanup.
		defer func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = hub.waitForPersisted(ctx, "test-broker", 200010)
		}()
		defer releaseRev1Fn()
		defer releaseRev5Fn()

		hub.setPersistHooks(func(doc AccountDrawingsDocument) {
			switch doc.Revision {
			case 1:
				rev1Once.Do(func() { close(rev1Started) })
				<-releaseRev1
			case 5:
				rev5Once.Do(func() { close(rev5Started) })
				<-releaseRev5
			}
		}, nil)

		// Phase 1: Stall rev 1 write while rev 2 (upsert), rev 3 (delete), rev 4 (visibility) execute.
		if _, rev, err := hub.upsertDrawing(auth, "d-1", "hline", "EURUSD", "M1", json.RawMessage(`{"color":"#111111"}`)); err != nil || rev != 1 {
			t.Fatalf("upsert d-1: rev=%d err=%v", rev, err)
		}
		rev1Timer := time.NewTimer(3 * time.Second)
		select {
		case <-rev1Started:
			rev1Timer.Stop()
		case <-rev1Timer.C:
			t.Fatal("timed out waiting for rev 1 write to enter hook")
		}

		if _, rev, err := hub.upsertDrawing(auth, "d-2", "trendline", "EURUSD", "M1", json.RawMessage(`{"color":"#222222"}`)); err != nil || rev != 2 {
			t.Fatalf("upsert d-2: rev=%d err=%v", rev, err)
		}
		if deleted, rev, err := hub.deleteDrawing(auth, "d-1"); err != nil || !deleted || rev != 3 {
			t.Fatalf("delete d-1: deleted=%v rev=%d err=%v", deleted, rev, err)
		}
		if rev, _, err := hub.setVisibility(auth, "EURUSD", "M1", true); err != nil || rev != 4 {
			t.Fatalf("setVisibility true: rev=%d err=%v, want 4", rev, err)
		}

		// Allow stalled rev 1 to finish after revisions 2..4 were already submitted.
		releaseRev1Fn()

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted phase 1: %v", err)
		}

		reloaded1 := newDrawingSyncHub(storageDir)
		rev, list, hidden, _ := snapshotForT(t, reloaded1, "test-broker", 200010, "EURUSD", "M1")
		if rev != 4 || len(list) != 1 || list[0].ID != "d-2" || !hidden {
			t.Fatalf("phase 1 newest revision lost: rev=%d list=%+v hidden=%v", rev, list, hidden)
		}

		// Phase 2: Stall rev 5 (upsert) while rev 6 (clear) and rev 7 (visibility false) execute.
		if _, rev, err := hub.upsertDrawing(auth, "d-3", "hline", "EURUSD", "M1", json.RawMessage(`{"color":"#333333"}`)); err != nil || rev != 5 {
			t.Fatalf("upsert d-3: rev=%d err=%v", rev, err)
		}
		rev5Timer := time.NewTimer(3 * time.Second)
		select {
		case <-rev5Started:
			rev5Timer.Stop()
		case <-rev5Timer.C:
			t.Fatal("timed out waiting for rev 5 write to enter hook")
		}

		if deletedCount, rev, err := hub.clearDrawings(auth, "EURUSD", "M1"); err != nil || deletedCount != 2 || rev != 6 {
			t.Fatalf("clearDrawings: deleted=%d rev=%d err=%v", deletedCount, rev, err)
		}
		if rev, _, err := hub.setVisibility(auth, "EURUSD", "M1", false); err != nil || rev != 7 {
			t.Fatalf("setVisibility false: rev=%d err=%v, want 7", rev, err)
		}

		releaseRev5Fn()
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted phase 2: %v", err)
		}

		reloaded2 := newDrawingSyncHub(storageDir)
		rev, list, hidden, _ = snapshotForT(t, reloaded2, "test-broker", 200010, "EURUSD", "M1")
		if rev != 7 || len(list) != 0 || hidden {
			t.Fatalf("phase 2 newest revision lost: rev=%d count=%d hidden=%v", rev, len(list), hidden)
		}
		assertNoTempDrawingFiles(t, filepath.Join(storageDir, "test-broker"))
	})

	t.Run("late_arrival_lower_revision_ignored_after_newer_persisted", func(t *testing.T) {
		storageDir := t.TempDir()
		hub := newDrawingSyncHub(storageDir)

		snap1 := AccountDrawingsDocument{
			BrokerID:     "test-broker",
			AccountLogin: 200010,
			Revision:     1,
			Drawings: map[string]*SyncedDrawing{
				"stale": {ID: "stale", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{"*": false},
		}
		snap2 := AccountDrawingsDocument{
			BrokerID:     "test-broker",
			AccountLogin: 200010,
			Revision:     2,
			Drawings: map[string]*SyncedDrawing{
				"newer": {ID: "newer", Type: "trendline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{"*": true, "EURUSD::M1": true},
		}

		// Persist rev 2 first, then simulate delayed arrival of rev 1.
		if err := hub.persistDocumentSnapshot(snap2); err != nil {
			t.Fatalf("persist snap2: %v", err)
		}
		hub.enqueuePersist(snap1)
		if err := hub.persistDocumentSnapshot(snap1); err != nil {
			t.Fatalf("late persist snap1 returned unexpected error: %v", err)
		}

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted: %v", err)
		}

		reloaded := newDrawingSyncHub(storageDir)
		rev, list, hidden, _ := snapshotForT(t, reloaded, "test-broker", 200010, "EURUSD", "M1")
		if rev != 2 || len(list) != 1 || list[0].ID != "newer" || !hidden {
			t.Fatalf("stale rev 1 overwrote rev 2: rev=%d list=%+v hidden=%v", rev, list, hidden)
		}
	})

	t.Run("concurrent_direct_persist_out_of_order_completion", func(t *testing.T) {
		storageDir := t.TempDir()
		hub := newDrawingSyncHub(storageDir)

		rev1Started := make(chan struct{})
		releaseRev1 := make(chan struct{})
		var rev1Once sync.Once
		var releaseRev1Once sync.Once
		releaseRev1Fn := func() { releaseRev1Once.Do(func() { close(releaseRev1) }) }

		defer func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = hub.waitForPersisted(ctx, "test-broker", 200010)
		}()
		defer releaseRev1Fn()

		hub.setPersistHooks(func(doc AccountDrawingsDocument) {
			if doc.Revision == 1 {
				rev1Once.Do(func() { close(rev1Started) })
				<-releaseRev1
			}
		}, nil)

		snap1 := AccountDrawingsDocument{
			BrokerID:     "test-broker",
			AccountLogin: 200010,
			Revision:     1,
			Drawings: map[string]*SyncedDrawing{
				"old-1": {ID: "old-1", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{"*": false},
		}
		snap2 := AccountDrawingsDocument{
			BrokerID:     "test-broker",
			AccountLogin: 200010,
			Revision:     2,
			Drawings: map[string]*SyncedDrawing{
				"new-2": {ID: "new-2", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{"*": true},
		}

		errCh1 := make(chan error, 1)
		errCh2 := make(chan error, 1)
		go func() { errCh1 <- hub.persistDocumentSnapshot(snap1) }()

		rev1Timer := time.NewTimer(3 * time.Second)
		select {
		case <-rev1Started:
			rev1Timer.Stop()
		case <-rev1Timer.C:
			t.Fatal("timed out waiting for rev 1 to enter write hook")
		}

		go func() { errCh2 <- hub.persistDocumentSnapshot(snap2) }()

		// Deterministically wait on condition channel until snap2 is queued before releasing rev 1.
		st := hub.getOrCreatePersistState(normalizeDrawingAccountKey("test-broker", 200010))
		queueTimer := time.NewTimer(3 * time.Second)
		defer queueTimer.Stop()
		for {
			st.mu.Lock()
			seen := st.hasSeen && st.highestSeen >= 2
			var ch <-chan struct{}
			if !seen {
				ch = st.waitChLocked()
			}
			st.mu.Unlock()
			if seen {
				break
			}
			select {
			case <-ch:
			case <-queueTimer.C:
				t.Fatal("timed out waiting for snap2 to queue while rev 1 was blocked")
			}
		}

		releaseRev1Fn()
		if err := <-errCh1; err != nil {
			t.Fatalf("persist snap1 failed: %v", err)
		}
		if err := <-errCh2; err != nil {
			t.Fatalf("persist snap2 failed: %v", err)
		}

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted: %v", err)
		}

		reloaded := newDrawingSyncHub(storageDir)
		rev, list, hidden, _ := snapshotForT(t, reloaded, "test-broker", 200010, "EURUSD", "M1")
		if rev != 2 || len(list) != 1 || list[0].ID != "new-2" || !hidden {
			t.Fatalf("out-of-order completion lost rev 2: rev=%d list=%+v hidden=%v", rev, list, hidden)
		}
	})

	t.Run("initial_revision_zero_and_independent_revision_waits", func(t *testing.T) {
		storageDir := t.TempDir()
		hub := newDrawingSyncHub(storageDir)

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		// Drain-all on an untouched account returns immediately.
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted on untouched account: %v", err)
		}

		// Revision 0 initial snapshot must be accepted and persisted to disk.
		snap0 := AccountDrawingsDocument{
			BrokerID:     "test-broker",
			AccountLogin: 200010,
			Revision:     0,
			Drawings: map[string]*SyncedDrawing{
				"init-0": {ID: "init-0", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{},
		}
		if err := hub.persistDocumentSnapshot(snap0); err != nil {
			t.Fatalf("persistDocumentSnapshot(rev0): %v", err)
		}
		reloaded0 := newDrawingSyncHub(storageDir)
		rev, list, _, _ := snapshotForT(t, reloaded0, "test-broker", 200010, "EURUSD", "M1")
		if rev != 0 || len(list) != 1 || list[0].ID != "init-0" {
			t.Fatalf("initial rev 0 snapshot lost: rev=%d list=%+v", rev, list)
		}

		// Stall rev 1 briefly so rev 2 is queued behind it; then stall rev 2 and fail it.
		// persistDocumentSnapshot(snap1) must return nil as soon as rev 1 persists, without waiting on rev 2.
		rev1Started := make(chan struct{})
		releaseRev1 := make(chan struct{})
		var rev1Once sync.Once
		var releaseRev1Once sync.Once
		releaseRev1Fn := func() { releaseRev1Once.Do(func() { close(releaseRev1) }) }

		rev2Started := make(chan struct{})
		releaseRev2 := make(chan struct{})
		var rev2Once sync.Once
		var releaseRev2Once sync.Once
		releaseRev2Fn := func() { releaseRev2Once.Do(func() { close(releaseRev2) }) }

		defer func() {
			cctx, ccancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer ccancel()
			_ = hub.waitForPersisted(cctx, "test-broker", 200010)
		}()
		defer releaseRev1Fn()
		defer releaseRev2Fn()

		var failRev2 atomic.Bool
		hub.setPersistHooks(func(doc AccountDrawingsDocument) {
			switch doc.Revision {
			case 1:
				rev1Once.Do(func() { close(rev1Started) })
				<-releaseRev1
			case 2:
				failRev2.Store(true)
				rev2Once.Do(func() { close(rev2Started) })
				<-releaseRev2
			}
		}, func(src, dst string) error {
			if failRev2.Load() {
				return errors.New("simulated rev2 write failure")
			}
			return os.Rename(src, dst)
		})

		snap1 := AccountDrawingsDocument{
			BrokerID:     "test-broker",
			AccountLogin: 200010,
			Revision:     1,
			Drawings: map[string]*SyncedDrawing{
				"d-1": {ID: "d-1", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{},
		}
		snap2 := AccountDrawingsDocument{
			BrokerID:     "test-broker",
			AccountLogin: 200010,
			Revision:     2,
			Drawings: map[string]*SyncedDrawing{
				"d-2": {ID: "d-2", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{},
		}

		snap1Done := make(chan error, 1)
		go func() { snap1Done <- hub.persistDocumentSnapshot(snap1) }()

		rev1Timer := time.NewTimer(3 * time.Second)
		select {
		case <-rev1Started:
			rev1Timer.Stop()
		case <-rev1Timer.C:
			t.Fatal("timed out waiting for rev 1 write to enter hook")
		}

		hub.enqueuePersist(snap2)
		releaseRev1Fn()

		rev2Timer := time.NewTimer(3 * time.Second)
		select {
		case <-rev2Started:
			rev2Timer.Stop()
		case <-rev2Timer.C:
			t.Fatal("timed out waiting for rev 2 write to enter hook")
		}

		// persistDocumentSnapshot(snap1) must finish immediately once rev 1 succeeds, even while rev 2 is blocked.
		snap1WaitTimer := time.NewTimer(2 * time.Second)
		select {
		case err := <-snap1Done:
			snap1WaitTimer.Stop()
			if err != nil {
				t.Fatalf("persistDocumentSnapshot(snap1) while rev 2 blocked: %v", err)
			}
		case <-snap1WaitTimer.C:
			t.Fatal("persistDocumentSnapshot(snap1) blocked behind rev 2")
		}

		// Release rev 2 so it fails; rev 1 wait must STILL return nil, while drain-all surfaces rev 2 error.
		releaseRev2Fn()
		drainErr := hub.waitForPersisted(ctx, "test-broker", 200010)
		if drainErr == nil || !strings.Contains(drainErr.Error(), "simulated rev2 write failure") {
			t.Fatalf("expected rev 2 drain error, got %v", drainErr)
		}
		if err := hub.waitForPersistedRevision(ctx, "test-broker", 200010, 1); err != nil {
			t.Fatalf("waitForPersistedRevision(1) after rev 2 failure: %v", err)
		}

		// Explicit retry of failed rev 2 succeeds once healthy.
		failRev2.Store(false)
		hub.setPersistHooks(nil, nil)
		if err := hub.persistDocumentSnapshot(snap2); err != nil {
			t.Fatalf("explicit retry of rev 2 failed: %v", err)
		}
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted after rev 2 recovery: %v", err)
		}
	})

	t.Run("restarted_hub_seeds_persist_state_and_canonical_key", func(t *testing.T) {
		storageDir := t.TempDir()
		hub1 := newDrawingSyncHub(storageDir)
		slashAuth := drawingAuthContext{
			BrokerID:     "Alpha/Beta",
			AccountLogin: 200010,
			AccountKey:   normalizeDrawingAccountKey("Alpha/Beta", 200010),
			ClientID:     "c1",
		}
		for i := 1; i <= 3; i++ {
			id := fmt.Sprintf("d-%d", i)
			if _, rev, err := hub1.upsertDrawing(slashAuth, id, "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != int64(i) {
				t.Fatalf("upsert %s: rev=%d err=%v", id, rev, err)
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := hub1.waitForPersisted(ctx, "Alpha/Beta", 200010); err != nil {
			t.Fatalf("hub1 waitForPersisted: %v", err)
		}

		// Restart hub: snapshotFor loads rev 3 from disk and seeds persist state.
		hub2 := newDrawingSyncHub(storageDir)
		rev, list, _, _ := snapshotForT(t, hub2, "Alpha/Beta", 200010, "EURUSD", "M1")
		if rev != 3 || len(list) != 3 {
			t.Fatalf("hub2 initial load: rev=%d count=%d", rev, len(list))
		}

		// Stale direct enqueue under both raw and canonical broker segments must be ignored.
		staleRaw := AccountDrawingsDocument{
			BrokerID:     "Alpha/Beta",
			AccountLogin: 200010,
			Revision:     2,
			Drawings: map[string]*SyncedDrawing{
				"stale": {ID: "stale", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{},
		}
		staleCanon := staleRaw
		staleCanon.BrokerID = "alpha_beta"
		hub2.enqueuePersist(staleRaw)
		hub2.enqueuePersist(staleCanon)
		if err := hub2.waitForPersisted(ctx, "Alpha/Beta", 200010); err != nil {
			t.Fatalf("hub2 waitForPersisted after stale enqueue: %v", err)
		}

		// Verify rev 3 is intact and next mutation advances to rev 4.
		reloadedBeforeMut := newDrawingSyncHub(storageDir)
		rev, list, _, _ = snapshotForT(t, reloadedBeforeMut, "Alpha/Beta", 200010, "EURUSD", "M1")
		if rev != 3 || len(list) != 3 {
			t.Fatalf("stale enqueue overwrote seeded rev 3: rev=%d count=%d", rev, len(list))
		}
		if _, rev, err := hub2.upsertDrawing(slashAuth, "d-4", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != 4 {
			t.Fatalf("hub2 upsert d-4: rev=%d err=%v", rev, err)
		}
		if err := hub2.waitForPersisted(ctx, "Alpha/Beta", 200010); err != nil {
			t.Fatalf("hub2 waitForPersisted after d-4: %v", err)
		}

		reloadedAfterMut := newDrawingSyncHub(storageDir)
		rev, list, _, _ = snapshotForT(t, reloadedAfterMut, "Alpha/Beta", 200010, "EURUSD", "M1")
		if rev != 4 || len(list) != 4 {
			t.Fatalf("hub2 rev 4 missing: rev=%d count=%d", rev, len(list))
		}
		assertNoTempDrawingFiles(t, filepath.Join(storageDir, safeStorageSegment("Alpha/Beta")))

		// Equivalent segments mapping to "default" must share persist state ordering.
		hub3 := newDrawingSyncHub(storageDir)
		if err := hub3.persistDocumentSnapshot(AccountDrawingsDocument{
			BrokerID:     "default",
			AccountLogin: 200012,
			Revision:     2,
			Drawings: map[string]*SyncedDrawing{
				"def-2": {ID: "def-2", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{},
		}); err != nil {
			t.Fatalf("persist default rev 2: %v", err)
		}
		hub3.enqueuePersist(AccountDrawingsDocument{
			BrokerID:     "",
			AccountLogin: 200012,
			Revision:     1,
			Drawings: map[string]*SyncedDrawing{
				"empty-1": {ID: "empty-1", Type: "hline", Symbol: "EURUSD", Timeframe: "M1", Properties: json.RawMessage(`{}`)},
			},
			DrawingsHidden: map[string]bool{},
		})
		if err := hub3.waitForPersisted(ctx, "default", 200012); err != nil {
			t.Fatalf("hub3 waitForPersisted: %v", err)
		}
		reloadedDef := newDrawingSyncHub(storageDir)
		rev, list, _, _ = snapshotForT(t, reloadedDef, "default", 200012, "EURUSD", "M1")
		if rev != 2 || len(list) != 1 || list[0].ID != "def-2" {
			t.Fatalf("canonical key divergence overwrote default rev 2: rev=%d list=%+v", rev, list)
		}
	})
}

func TestDrawingSyncPersistenceTempCleanupAndSharingRetry(t *testing.T) {
	auth := drawingAuthContext{
		BrokerID:     "test-broker",
		AccountLogin: 200010,
		AccountKey:   normalizeDrawingAccountKey("test-broker", 200010),
		ClientID:     "test-client",
	}

	t.Run("unique_temp_files_cleaned_and_retry_on_sharing_violation", func(t *testing.T) {
		if isRetryablePersistErr(nil) {
			t.Fatal("nil error must not be retryable")
		}
		if isRetryablePersistErr(errors.New("simulated disk full")) {
			t.Fatal("arbitrary error must not be retryable")
		}
		if runtime.GOOS == "windows" {
			if !isRetryablePersistErr(os.ErrPermission) {
				t.Fatal("os.ErrPermission must be retryable on Windows")
			}
			for _, errno := range []syscall.Errno{5, 32, 33} {
				if !isRetryablePersistErr(errno) {
					t.Fatalf("Windows errno %d must be retryable", errno)
				}
			}
		} else {
			if isRetryablePersistErr(os.ErrPermission) {
				t.Fatal("os.ErrPermission must NOT be retryable on non-Windows")
			}
			for _, err := range []error{syscall.EINTR, syscall.EAGAIN, syscall.EBUSY} {
				if !isRetryablePersistErr(err) {
					t.Fatalf("non-Windows transient errno %v must be retryable", err)
				}
			}
		}

		storageDir := t.TempDir()
		hub := newDrawingSyncHub(storageDir)

		var attempts atomic.Int32
		seenTmpNames := make(map[string]struct{})
		var namesMu sync.Mutex

		hub.setPersistHooks(nil, func(src, dst string) error {
			namesMu.Lock()
			seenTmpNames[filepath.Base(src)] = struct{}{}
			namesMu.Unlock()

			n := attempts.Add(1)
			if n <= 2 {
				if runtime.GOOS == "windows" {
					return &os.LinkError{Op: "rename", Old: src, New: dst, Err: syscall.Errno(32)}
				}
				return &os.LinkError{Op: "rename", Old: src, New: dst, Err: syscall.EBUSY}
			}
			return os.Rename(src, dst)
		})

		if _, rev, err := hub.upsertDrawing(auth, "d-retry", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != 1 {
			t.Fatalf("upsertDrawing: rev=%d err=%v", rev, err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted failed after retryable errors: %v", err)
		}
		if got := attempts.Load(); got != 3 {
			t.Fatalf("rename attempts = %d, want 3", got)
		}

		// Perform a second mutation and verify unique temp names were generated and cleaned up.
		if _, rev, err := hub.upsertDrawing(auth, "d-retry-2", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != 2 {
			t.Fatalf("second upsertDrawing: rev=%d err=%v", rev, err)
		}
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted second write failed: %v", err)
		}

		namesMu.Lock()
		uniqueCount := len(seenTmpNames)
		namesMu.Unlock()
		if uniqueCount < 2 {
			t.Fatalf("expected unique temp filenames across writes, got %d", uniqueCount)
		}

		reloaded := newDrawingSyncHub(storageDir)
		rev, list, _, _ := snapshotForT(t, reloaded, "test-broker", 200010, "EURUSD", "M1")
		if rev != 2 || len(list) != 2 {
			t.Fatalf("reloaded hub after retry: rev=%d count=%d", rev, len(list))
		}
		assertNoTempDrawingFiles(t, filepath.Join(storageDir, "test-broker"))
	})

	t.Run("permanent_rename_error_surfaced_and_temp_cleaned", func(t *testing.T) {
		storageDir := t.TempDir()
		hub := newDrawingSyncHub(storageDir)

		var permAttempts atomic.Int32
		hub.setPersistHooks(nil, func(src, dst string) error {
			permAttempts.Add(1)
			if runtime.GOOS != "windows" {
				return &os.LinkError{Op: "rename", Old: src, New: dst, Err: os.ErrPermission}
			}
			return errors.New("simulated disk full")
		})

		if _, rev, err := hub.upsertDrawing(auth, "d-fail", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != 1 {
			t.Fatalf("upsertDrawing: rev=%d err=%v", rev, err)
		}

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		err := hub.waitForPersisted(ctx, "test-broker", 200010)
		if runtime.GOOS != "windows" {
			if !errors.Is(err, os.ErrPermission) {
				t.Fatalf("expected surfaced os.ErrPermission on non-Windows, got %v", err)
			}
		} else if err == nil || !strings.Contains(err.Error(), "simulated disk full") {
			t.Fatalf("expected surfaced error containing 'simulated disk full', got %v", err)
		}
		if got := permAttempts.Load(); got != 1 {
			t.Fatalf("permanent error must fail in 1 attempt without retry, got %d", got)
		}
		assertNoTempDrawingFiles(t, filepath.Join(storageDir, "test-broker"))

		// Recover once disk is healthy again and a new snapshot arrives.
		hub.setPersistHooks(nil, nil)
		if _, rev, uerr := hub.upsertDrawing(auth, "d-recover", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); uerr != nil || rev != 2 {
			t.Fatalf("recovery upsertDrawing: rev=%d err=%v", rev, uerr)
		}
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted recovery failed: %v", err)
		}
		reloaded := newDrawingSyncHub(storageDir)
		rev, list, _, _ := snapshotForT(t, reloaded, "test-broker", 200010, "EURUSD", "M1")
		if rev != 2 || len(list) != 2 {
			t.Fatalf("reloaded hub after recovery: rev=%d count=%d", rev, len(list))
		}
		assertNoTempDrawingFiles(t, filepath.Join(storageDir, "test-broker"))
	})
}

func TestDrawingSyncFanoutTo100ConcurrentUsersAndVisibilityToggle(t *testing.T) {
	srv, storageDir := newTestDrawingServer(t, "test-broker")
	ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
	defer ts.Close()

	tok200010 := makeTestDrawingJWT("test-broker", 200010, time.Hour)
	tok200011 := makeTestDrawingJWT("test-broker", 200011, time.Hour)
	wsBase := "ws" + strings.TrimPrefix(ts.URL, "http") + "/__rtx5_drawing_ws"

	const subscriberCount = 100
	conns := make([]*websocket.Conn, 0, subscriberCount)
	defer func() {
		for _, conn := range conns {
			_ = conn.Close()
		}
	}()
	for i := 0; i < subscriberCount; i++ {
		wsURL := fmt.Sprintf("%s?token=%s&clientId=user-%d", wsBase, tok200010, i)
		conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
		if err != nil {
			t.Fatalf("dial subscriber %d: %v", i, err)
		}
		conns = append(conns, conn)
		// Consume initial snapshot frame
		_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		_, raw, rerr := conn.ReadMessage()
		if rerr != nil {
			t.Fatalf("initial snapshot %d: %v", i, rerr)
		}
		var snap struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(raw, &snap) != nil || snap.Type != "drawing_snapshot" {
			t.Fatalf("expected drawing_snapshot for subscriber %d, got %s", i, string(raw))
		}
	}

	// Connect an unrelated account 200011 to verify it never receives 200010 events
	otherConn, _, err := websocket.DefaultDialer.Dial(wsBase+"?token="+tok200011+"&clientId=other", nil)
	if err != nil {
		t.Fatalf("dial other account: %v", err)
	}
	defer otherConn.Close()
	_ = otherConn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, _, rerr := otherConn.ReadMessage(); rerr != nil {
		t.Fatalf("other account initial snapshot: %v", rerr)
	}

	// Publish one drawing upsert and one visibility hide from client user-0
	saveReq, _ := http.NewRequest(
		http.MethodPost,
		ts.URL+"/api/fix/drawings",
		bytes.NewBufferString(`{"type":"trendline","symbol":"EURUSD","timeframe":"M1","properties":{"id":"shared-tl-1","points":[{"time":1700000100,"price":1.09},{"time":1700000200,"price":1.10}]}}`),
	)
	saveReq.Header.Set("Authorization", "Bearer "+tok200010)
	saveReq.Header.Set("Content-Type", "application/json")
	saveReq.Header.Set("X-Client-ID", "user-0")
	resp, err := http.DefaultClient.Do(saveReq)
	if err != nil {
		t.Fatalf("save drawing failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("save drawing status = %d", resp.StatusCode)
	}

	hideReq, _ := http.NewRequest(
		http.MethodPut,
		ts.URL+"/api/fix/drawings/visibility",
		bytes.NewBufferString(`{"symbol":"EURUSD","timeframe":"M1","drawingsHidden":true}`),
	)
	hideReq.Header.Set("Authorization", "Bearer "+tok200010)
	hideReq.Header.Set("Content-Type", "application/json")
	hideReq.Header.Set("X-Client-ID", "user-0")
	resp, err = http.DefaultClient.Do(hideReq)
	if err != nil {
		t.Fatalf("hide drawings failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("hide drawings status = %d", resp.StatusCode)
	}

	// All 100 subscribers must receive both drawing_upsert and drawing_visibility
	var wg sync.WaitGroup
	errCh := make(chan error, subscriberCount)
	for i, conn := range conns {
		wg.Add(1)
		go func(idx int, c *websocket.Conn) {
			defer wg.Done()
			gotUpsert := false
			gotHide := false
			for attempt := 0; attempt < 2; attempt++ {
				_ = c.SetReadDeadline(time.Now().Add(4 * time.Second))
				_, raw, rerr := c.ReadMessage()
				if rerr != nil {
					errCh <- fmt.Errorf("subscriber %d read %d failed: %w", idx, attempt, rerr)
					return
				}
				var msg struct {
					Type           string         `json:"type"`
					DrawingsHidden bool           `json:"drawingsHidden"`
					Drawing        *SyncedDrawing `json:"drawing"`
				}
				if json.Unmarshal(raw, &msg) != nil {
					errCh <- fmt.Errorf("subscriber %d invalid json: %s", idx, string(raw))
					return
				}
				if msg.Type == "drawing_upsert" && msg.Drawing != nil && msg.Drawing.ID == "shared-tl-1" {
					gotUpsert = true
				}
				if msg.Type == "drawing_visibility" && msg.DrawingsHidden {
					gotHide = true
				}
			}
			if !gotUpsert || !gotHide {
				errCh <- fmt.Errorf("subscriber %d missed events: upsert=%v hide=%v", idx, gotUpsert, gotHide)
			}
		}(i, conn)
	}
	wg.Wait()
	close(errCh)
	for ferr := range errCh {
		t.Fatal(ferr)
	}

	// Ensure unrelated account 200011 received nothing
	_ = otherConn.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
	if _, raw, rerr := otherConn.ReadMessage(); rerr == nil {
		t.Fatalf("unrelated account 200011 received leaked message: %s", string(raw))
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.ensureDrawingHub().waitForPersisted(ctx, "test-broker", 200010); err != nil {
		t.Fatalf("waitForPersisted failed: %v", err)
	}
	assertNoTempDrawingFiles(t, filepath.Join(storageDir, "test-broker"))
}

func TestDrawingSyncConcurrentBroadcastAndSubscriberClose(t *testing.T) {
	t.Run("hub_broadcast_concurrent_with_unregister_and_slow_consumer_close", func(t *testing.T) {
		hub := newDrawingSyncHub(t.TempDir())
		accountKey := normalizeDrawingAccountKey("test-broker", 200010)

		const (
			rounds        = 12
			subsPerRound  = 24
			broadcasters  = 6
			msgsPerWorker = 40
		)
		for round := 0; round < rounds; round++ {
			subs := make([]*drawingWSSub, subsPerRound)
			for i := 0; i < subsPerRound; i++ {
				sub := newDrawingWSSub(accountKey, fmt.Sprintf("sub-%d-%d", round, i))
				// Half start full to force the drop-oldest branch under concurrent close.
				if i%2 == 0 {
					for j := 0; j < drawingWSSendQueueCap; j++ {
						sub.sendCh <- []byte(`{"type":"prefill"}`)
					}
				}
				subs[i] = sub
				hub.registerSub(sub)
			}

			start := make(chan struct{})
			var wg sync.WaitGroup
			for b := 0; b < broadcasters; b++ {
				wg.Add(1)
				go func(worker int) {
					defer wg.Done()
					<-start
					for m := 0; m < msgsPerWorker; m++ {
						hub.broadcast(accountKey, map[string]any{
							"type":   "drawing_upsert",
							"worker": worker,
							"seq":    m,
						})
					}
				}(b)
			}
			for _, sub := range subs {
				wg.Add(1)
				go func(s *drawingWSSub) {
					defer wg.Done()
					<-start
					s.enqueue([]byte(`{"type":"drawing_snapshot"}`))
					hub.unregisterSub(s)
					s.close()
				}(sub)
			}
			close(start)
			wg.Wait()
		}
	})

	t.Run("ws_subscribers_close_while_broadcasts_in_flight", func(t *testing.T) {
		srv, storageDir := newTestDrawingServer(t, "test-broker")
		ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
		defer ts.Close()

		tok := makeTestDrawingJWT("test-broker", 200010, time.Hour)
		wsBase := "ws" + strings.TrimPrefix(ts.URL, "http") + "/__rtx5_drawing_ws"
		auth := drawingAuthContext{
			BrokerID:     "test-broker",
			AccountLogin: 200010,
			AccountKey:   normalizeDrawingAccountKey("test-broker", 200010),
			ClientID:     "broadcaster",
		}
		hub := srv.ensureDrawingHub()

		const (
			writerCount = 4
			writesEach  = 30
			clientCount = 16
		)
		start := make(chan struct{})
		var writersWG sync.WaitGroup
		var clientsWG sync.WaitGroup

		for w := 0; w < writerCount; w++ {
			writersWG.Add(1)
			go func(wid int) {
				defer writersWG.Done()
				<-start
				for i := 0; i < writesEach; i++ {
					id := fmt.Sprintf("race-drw-%d-%d", wid, i)
					_, _, _ = hub.upsertDrawing(auth, id, "hline", "EURUSD", "M1", json.RawMessage(`{}`))
					if i%5 == 0 {
						_, _, _ = hub.setVisibility(auth, "EURUSD", "M1", i%2 == 0)
					}
				}
			}(w)
		}

		errCh := make(chan error, clientCount)
		for c := 0; c < clientCount; c++ {
			clientsWG.Add(1)
			go func(cid int) {
				defer clientsWG.Done()
				<-start
				for iter := 0; iter < 3; iter++ {
					wsURL := fmt.Sprintf("%s?token=%s&clientId=churn-%d-%d", wsBase, tok, cid, iter)
					conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
					if err != nil {
						errCh <- fmt.Errorf("dial churn-%d-%d: %w", cid, iter, err)
						return
					}
					_ = conn.WriteJSON(map[string]any{"action": "ping"})
					_ = conn.WriteJSON(map[string]any{"action": "sync"})
					_ = conn.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
					_, _, _ = conn.ReadMessage()
					_ = conn.Close()
				}
			}(c)
		}

		close(start)
		clientsWG.Wait()
		writersWG.Wait()
		close(errCh)
		for err := range errCh {
			t.Fatal(err)
		}

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
			t.Fatalf("waitForPersisted failed: %v", err)
		}
		assertNoTempDrawingFiles(t, filepath.Join(storageDir, "test-broker"))
	})
}

func TestDrawingSyncCanonicalAccountKeyAnd1218Compat(t *testing.T) {
	t.Run("reviewer_counterexample_two_spellings_shared_load_and_upserts", func(t *testing.T) {
		storageDir := t.TempDir()
		hub1 := newDrawingSyncHub(storageDir)
		defer func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = hub1.waitForPersisted(ctx, "Alpha/Beta", 200010)
		}()

		alphaAuth := drawingAuthContext{
			BrokerID:     "Alpha/Beta",
			AccountLogin: 200010,
			AccountKey:   normalizeDrawingAccountKey("Alpha/Beta", 200010),
			ClientID:     "c-alpha",
		}
		betaAuth := drawingAuthContext{
			BrokerID:     "alpha_beta",
			AccountLogin: 200010,
			AccountKey:   normalizeDrawingAccountKey("alpha_beta", 200010),
			ClientID:     "c-beta",
		}
		if alphaAuth.AccountKey != betaAuth.AccountKey {
			t.Fatalf("canonical AccountKey mismatch: %q vs %q", alphaAuth.AccountKey, betaAuth.AccountKey)
		}

		// Step 1: Alpha/Beta persists up to revision 3.
		for i := 1; i <= 3; i++ {
			id := fmt.Sprintf("d-%d", i)
			if _, rev, err := hub1.upsertDrawing(alphaAuth, id, "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != int64(i) {
				t.Fatalf("hub1 upsert %s: rev=%d err=%v", id, rev, err)
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := hub1.waitForPersisted(ctx, "Alpha/Beta", 200010); err != nil {
			t.Fatalf("hub1 waitForPersisted: %v", err)
		}
		expectedPath := filepath.Join(storageDir, "alpha_beta", "200010.json")
		if _, err := os.Stat(expectedPath); err != nil {
			t.Fatalf("expected persisted file at %s: %v", expectedPath, err)
		}

		// Step 2: Restarted hub loads via alpha_beta first, then both spellings operate on the shared account.
		hub2 := newDrawingSyncHub(storageDir)
		defer func() {
			dctx, dcancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer dcancel()
			_ = hub2.waitForPersisted(dctx, "alpha_beta", 200010)
		}()
		rev, list, _, _ := snapshotForT(t, hub2, "alpha_beta", 200010, "EURUSD", "M1")
		if rev != 3 || len(list) != 3 {
			t.Fatalf("hub2 shared load via alpha_beta: rev=%d count=%d", rev, len(list))
		}
		revAlpha, listAlpha, _, _ := snapshotForT(t, hub2, "Alpha/Beta", 200010, "EURUSD", "M1")
		if revAlpha != 3 || len(listAlpha) != 3 {
			t.Fatalf("hub2 shared load via Alpha/Beta: rev=%d count=%d", revAlpha, len(listAlpha))
		}

		// Step 3: Alpha/Beta upserts (3 -> 4) and persists.
		if _, rev, err := hub2.upsertDrawing(alphaAuth, "d-alpha-4", "hline", "EURUSD", "M1", json.RawMessage(`{"step":4}`)); err != nil || rev != 4 {
			t.Fatalf("step 3 Alpha/Beta upsert: rev=%d err=%v", rev, err)
		}
		if err := hub2.waitForPersisted(ctx, "Alpha/Beta", 200010); err != nil {
			t.Fatalf("step 3 waitForPersisted: %v", err)
		}

		// Step 4: alpha_beta upserts (4 -> 5, never skipped as duplicate rev 4) and persists.
		if _, rev, err := hub2.upsertDrawing(betaAuth, "d-beta-5", "trendline", "EURUSD", "M1", json.RawMessage(`{"step":5}`)); err != nil || rev != 5 {
			t.Fatalf("step 4 alpha_beta upsert: rev=%d err=%v", rev, err)
		}
		if err := hub2.waitForPersisted(ctx, "alpha_beta", 200010); err != nil {
			t.Fatalf("step 4 waitForPersisted: %v", err)
		}
		checkStep4 := newDrawingSyncHub(storageDir)
		rev, list, _, _ = snapshotForT(t, checkStep4, "Alpha/Beta", 200010, "EURUSD", "M1")
		if rev != 5 || len(list) != 5 {
			t.Fatalf("step 4 disk state missing d-alpha-4 or d-beta-5: rev=%d count=%d", rev, len(list))
		}

		// Step 5: alpha_beta upserts (5 -> 6) and Alpha/Beta upserts (6 -> 7); no stale fork resurrected.
		if _, rev, err := hub2.upsertDrawing(betaAuth, "d-beta-6", "hline", "EURUSD", "M1", json.RawMessage(`{"step":6}`)); err != nil || rev != 6 {
			t.Fatalf("step 5 alpha_beta upsert: rev=%d err=%v", rev, err)
		}
		if _, rev, err := hub2.upsertDrawing(alphaAuth, "d-alpha-7", "hline", "EURUSD", "M1", json.RawMessage(`{"step":7}`)); err != nil || rev != 7 {
			t.Fatalf("step 5 Alpha/Beta upsert: rev=%d err=%v", rev, err)
		}
		if err := hub2.waitForPersisted(ctx, "Alpha/Beta", 200010); err != nil {
			t.Fatalf("step 5 waitForPersisted: %v", err)
		}

		reloaded := newDrawingSyncHub(storageDir)
		rev, list, _, _ = snapshotForT(t, reloaded, "alpha_beta", 200010, "EURUSD", "M1")
		if rev != 7 || len(list) != 7 {
			t.Fatalf("step 5 final disk state: rev=%d count=%d, want rev=7 count=7", rev, len(list))
		}
		seenIDs := make(map[string]bool, len(list))
		for _, d := range list {
			seenIDs[d.ID] = true
		}
		for _, wantID := range []string{"d-1", "d-2", "d-3", "d-alpha-4", "d-beta-5", "d-beta-6", "d-alpha-7"} {
			if !seenIDs[wantID] {
				t.Fatalf("final disk state missing drawing %q (got %+v)", wantID, seenIDs)
			}
		}

		// Empty and "default" broker spellings must also share one account, persist state, and file.
		if normalizeDrawingAccountKey("", 200012) != normalizeDrawingAccountKey("default", 200012) {
			t.Fatalf("empty and default account keys diverged: %q vs %q", normalizeDrawingAccountKey("", 200012), normalizeDrawingAccountKey("default", 200012))
		}
		emptyAuth := drawingAuthContext{BrokerID: "", AccountLogin: 200012, ClientID: "c-empty"}
		defaultAuth := drawingAuthContext{BrokerID: "default", AccountLogin: 200012, ClientID: "c-default"}
		defer func() {
			dctx, dcancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer dcancel()
			_ = hub2.waitForPersisted(dctx, "default", 200012)
		}()
		if _, rev, err := hub2.upsertDrawing(emptyAuth, "def-1", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != 1 {
			t.Fatalf("empty broker upsert: rev=%d err=%v", rev, err)
		}
		if _, rev, err := hub2.upsertDrawing(defaultAuth, "def-2", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != 2 {
			t.Fatalf("default broker upsert: rev=%d err=%v", rev, err)
		}
		if err := hub2.waitForPersisted(ctx, "", 200012); err != nil {
			t.Fatalf("empty/default waitForPersisted: %v", err)
		}
		reloadedDef := newDrawingSyncHub(storageDir)
		rev, list, _, _ = snapshotForT(t, reloadedDef, "", 200012, "EURUSD", "M1")
		if rev != 2 || len(list) != 2 {
			t.Fatalf("empty/default reloaded state: rev=%d count=%d", rev, len(list))
		}

		// HTTP + WebSocket end-to-end: subscribers using both spellings share one WS room and document.
		srv, srvStorageDir := newTestDrawingServer(t, "")
		defer func() {
			dctx, dcancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer dcancel()
			_ = srv.ensureDrawingHub().waitForPersisted(dctx, "Alpha/Beta", 200010)
		}()
		ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
		defer ts.Close()

		tokAlpha := makeTestDrawingJWT("Alpha/Beta", 200010, time.Hour)
		tokBeta := makeTestDrawingJWT("alpha_beta", 200010, time.Hour)
		wsBase := "ws" + strings.TrimPrefix(ts.URL, "http") + "/__rtx5_drawing_ws"

		wsAlpha, _, err := websocket.DefaultDialer.Dial(wsBase+"?token="+tokAlpha+"&clientId=ws-alpha", nil)
		if err != nil {
			t.Fatalf("dial wsAlpha: %v", err)
		}
		defer wsAlpha.Close()
		wsBeta, _, err := websocket.DefaultDialer.Dial(wsBase+"?token="+tokBeta+"&clientId=ws-beta", nil)
		if err != nil {
			t.Fatalf("dial wsBeta: %v", err)
		}
		defer wsBeta.Close()

		for name, c := range map[string]*websocket.Conn{"wsAlpha": wsAlpha, "wsBeta": wsBeta} {
			_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
			if _, _, rerr := c.ReadMessage(); rerr != nil {
				t.Fatalf("%s initial snapshot: %v", name, rerr)
			}
		}

		postDrawing := func(tok, clientID, id string) {
			req, _ := http.NewRequest(
				http.MethodPost,
				ts.URL+"/api/fix/drawings",
				bytes.NewBufferString(fmt.Sprintf(`{"type":"hline","symbol":"EURUSD","timeframe":"M1","properties":{"id":%q}}`, id)),
			)
			req.Header.Set("Authorization", "Bearer "+tok)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Client-ID", clientID)
			resp, derr := http.DefaultClient.Do(req)
			if derr != nil {
				t.Fatalf("POST %s: %v", id, derr)
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("POST %s status = %d", id, resp.StatusCode)
			}
		}
		postDrawing(tokAlpha, "ws-alpha", "http-alpha-1")
		postDrawing(tokBeta, "ws-beta", "http-beta-2")

		for name, c := range map[string]*websocket.Conn{"wsAlpha": wsAlpha, "wsBeta": wsBeta} {
			got := make(map[string]bool)
			for i := 0; i < 2; i++ {
				_ = c.SetReadDeadline(time.Now().Add(3 * time.Second))
				_, raw, rerr := c.ReadMessage()
				if rerr != nil {
					t.Fatalf("%s read %d: %v", name, i, rerr)
				}
				var msg struct {
					Type    string         `json:"type"`
					Drawing *SyncedDrawing `json:"drawing"`
				}
				if json.Unmarshal(raw, &msg) != nil || msg.Type != "drawing_upsert" || msg.Drawing == nil {
					t.Fatalf("%s unexpected event: %s", name, string(raw))
				}
				got[msg.Drawing.ID] = true
			}
			if !got["http-alpha-1"] || !got["http-beta-2"] {
				t.Fatalf("%s missed shared-room drawings: %+v", name, got)
			}
		}
		if err := srv.ensureDrawingHub().waitForPersisted(ctx, "alpha_beta", 200010); err != nil {
			t.Fatalf("http/ws waitForPersisted: %v", err)
		}
		reloadedWS := newDrawingSyncHub(srvStorageDir)
		rev, list, _, _ = snapshotForT(t, reloadedWS, "Alpha/Beta", 200010, "EURUSD", "M1")
		if rev != 2 || len(list) != 2 {
			t.Fatalf("http/ws final persisted state: rev=%d count=%d", rev, len(list))
		}
	})

	t.Run("loads_1_2_18_written_file_without_moving", func(t *testing.T) {
		storageDir := t.TempDir()

		writeLegacyFile := func(dirSeg, brokerField string, login, rev int64, drawingID string, hidden bool) string {
			dir := filepath.Join(storageDir, dirSeg)
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatalf("mkdir legacy %s: %v", dir, err)
			}
			fp := filepath.Join(dir, fmt.Sprintf("%d.json", login))
			legacyDoc := AccountDrawingsDocument{
				BrokerID:     brokerField,
				AccountLogin: login,
				Revision:     rev,
				Drawings: map[string]*SyncedDrawing{
					drawingID: {
						ID:         drawingID,
						Type:       "hline",
						Symbol:     "EURUSD",
						Timeframe:  "M1",
						UserID:     fmt.Sprintf("%d", login),
						Properties: json.RawMessage(`{"price":1.095}`),
						CreatedAt:  "2026-11-20T10:00:00Z",
						UpdatedAt:  "2026-11-20T10:00:00Z",
					},
				},
				DrawingsHidden: map[string]bool{"*": hidden, "EURUSD::M1": hidden},
				UpdatedAt:      "2026-11-20T10:00:00Z",
			}
			raw, err := json.Marshal(&legacyDoc)
			if err != nil {
				t.Fatalf("marshal legacy doc: %v", err)
			}
			if err := os.WriteFile(fp, raw, 0600); err != nil {
				t.Fatalf("write legacy file %s: %v", fp, err)
			}
			return fp
		}

		// Exact 1.2.18 on-disk layout: <storageDir>/<safeStorageSegment(brokerID)>/<login>.json
		alphaPath := writeLegacyFile("alpha_beta", "alpha/beta", 200010, 3, "legacy-alpha-1", true)
		defaultPath := writeLegacyFile("default", "", 200011, 2, "legacy-default-1", false)
		testBrokerPath := writeLegacyFile("test-broker", "test-broker", 200012, 4, "legacy-test-broker-1", false)

		hub := newDrawingSyncHub(storageDir)
		defer func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = hub.waitForPersisted(ctx, "Alpha/Beta", 200010)
			_ = hub.waitForPersisted(ctx, "", 200011)
			_ = hub.waitForPersisted(ctx, "test-broker", 200012)
		}()

		rev, list, hidden, hiddenMap := snapshotForT(t, hub, "Alpha/Beta", 200010, "EURUSD", "M1")
		if rev != 3 || len(list) != 1 || list[0].ID != "legacy-alpha-1" || !hidden || !hiddenMap["EURUSD::M1"] {
			t.Fatalf("legacy alpha/beta load failed: rev=%d list=%+v hidden=%v hiddenMap=%v", rev, list, hidden, hiddenMap)
		}
		rev, list, hidden, _ = snapshotForT(t, hub, "alpha_beta", 200010, "EURUSD", "M1")
		if rev != 3 || len(list) != 1 || list[0].ID != "legacy-alpha-1" || !hidden {
			t.Fatalf("legacy alpha_beta lookup failed: rev=%d list=%+v hidden=%v", rev, list, hidden)
		}
		rev, list, hidden, _ = snapshotForT(t, hub, "", 200011, "EURUSD", "M1")
		if rev != 2 || len(list) != 1 || list[0].ID != "legacy-default-1" || hidden {
			t.Fatalf("legacy empty broker load failed: rev=%d list=%+v hidden=%v", rev, list, hidden)
		}
		rev, list, _, _ = snapshotForT(t, hub, "default", 200011, "EURUSD", "M1")
		if rev != 2 || len(list) != 1 || list[0].ID != "legacy-default-1" {
			t.Fatalf("legacy default broker lookup failed: rev=%d list=%+v", rev, list)
		}
		rev, list, _, _ = snapshotForT(t, hub, "test-broker", 200012, "EURUSD", "M1")
		if rev != 4 || len(list) != 1 || list[0].ID != "legacy-test-broker-1" {
			t.Fatalf("legacy test-broker load failed: rev=%d list=%+v", rev, list)
		}

		// Verify existing files stayed in place and subsequent mutations persist to those exact paths.
		if _, rev, err := hub.upsertDrawing(drawingAuthContext{BrokerID: "alpha_beta", AccountLogin: 200010}, "post-1218", "trendline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != 4 {
			t.Fatalf("post-1.2.18 upsert alpha_beta: rev=%d err=%v", rev, err)
		}
		if _, rev, err := hub.upsertDrawing(drawingAuthContext{BrokerID: "", AccountLogin: 200011}, "post-1218-def", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); err != nil || rev != 3 {
			t.Fatalf("post-1.2.18 upsert default: rev=%d err=%v", rev, err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := hub.waitForPersisted(ctx, "alpha_beta", 200010); err != nil {
			t.Fatalf("waitForPersisted alpha_beta: %v", err)
		}
		if err := hub.waitForPersisted(ctx, "", 200011); err != nil {
			t.Fatalf("waitForPersisted default: %v", err)
		}
		for _, fp := range []string{alphaPath, defaultPath, testBrokerPath} {
			if _, err := os.Stat(fp); err != nil {
				t.Fatalf("expected 1.2.18 file path %s to remain in place: %v", fp, err)
			}
		}
		entries, err := os.ReadDir(storageDir)
		if err != nil || len(entries) != 3 {
			t.Fatalf("unexpected storage directories after 1.2.18 load/update: err=%v count=%d", err, len(entries))
		}

		reloaded := newDrawingSyncHub(storageDir)
		rev, list, _, _ = snapshotForT(t, reloaded, "Alpha/Beta", 200010, "EURUSD", "M1")
		if rev != 4 || len(list) != 2 {
			t.Fatalf("reloaded 1.2.18 alpha_beta after upsert: rev=%d count=%d", rev, len(list))
		}
		rev, list, _, _ = snapshotForT(t, reloaded, "default", 200011, "EURUSD", "M1")
		if rev != 3 || len(list) != 2 {
			t.Fatalf("reloaded 1.2.18 default after upsert: rev=%d count=%d", rev, len(list))
		}
	})
}

type stopReadPeerListener struct {
	net.Listener
	mu         sync.Mutex
	conns      []*stopReadPeerConn
	connReady  chan *stopReadPeerConn
	blockFirst atomic.Bool
}

func (l *stopReadPeerListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	wrapped := &stopReadPeerConn{
		Conn:   c,
		parent: l,
		closed: make(chan struct{}),
	}
	l.mu.Lock()
	idx := len(l.conns)
	l.conns = append(l.conns, wrapped)
	l.mu.Unlock()
	if idx == 0 {
		wrapped.stallWrites = true
	}
	select {
	case l.connReady <- wrapped:
	default:
	}
	return wrapped, nil
}

type stopReadPeerConn struct {
	net.Conn
	parent        *stopReadPeerListener
	stallWrites   bool
	mu            sync.Mutex
	writeDeadline time.Time
	closed        chan struct{}
	closeOnce     sync.Once
}

func (c *stopReadPeerConn) SetWriteDeadline(t time.Time) error {
	c.mu.Lock()
	c.writeDeadline = t
	c.mu.Unlock()
	return c.Conn.SetWriteDeadline(t)
}

func (c *stopReadPeerConn) SetDeadline(t time.Time) error {
	c.mu.Lock()
	c.writeDeadline = t
	c.mu.Unlock()
	return c.Conn.SetDeadline(t)
}

func (c *stopReadPeerConn) Write(b []byte) (int, error) {
	if c.stallWrites && c.parent.blockFirst.Load() {
		c.mu.Lock()
		dl := c.writeDeadline
		c.mu.Unlock()
		if !dl.IsZero() {
			wait := time.Until(dl)
			if wait <= 0 {
				return 0, os.ErrDeadlineExceeded
			}
			timer := time.NewTimer(wait)
			defer timer.Stop()
			select {
			case <-c.closed:
				return 0, net.ErrClosed
			case <-timer.C:
				return 0, os.ErrDeadlineExceeded
			}
		}
		<-c.closed
		return 0, net.ErrClosed
	}
	return c.Conn.Write(b)
}

func (c *stopReadPeerConn) Close() error {
	c.closeOnce.Do(func() {
		close(c.closed)
	})
	return c.Conn.Close()
}

func TestDrawingSyncWSWriteErrorPeerStopsReading(t *testing.T) {
	srv, storageDir := newTestDrawingServer(t, "test-broker")
	hub := srv.ensureDrawingHub()
	hub.wsWriteWait = 40 * time.Millisecond
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = hub.waitForPersisted(ctx, "test-broker", 200010)
	}()

	rawLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	ln := &stopReadPeerListener{
		Listener:  rawLn,
		connReady: make(chan *stopReadPeerConn, 4),
	}
	ts := httptest.NewUnstartedServer(http.HandlerFunc(srv.serveHTTP))
	ts.Listener = ln
	ts.Start()
	defer ts.Close()

	tok := makeTestDrawingJWT("test-broker", 200010, time.Hour)
	wsBase := "ws" + strings.TrimPrefix(ts.URL, "http") + "/__rtx5_drawing_ws"

	stalledClient, _, err := websocket.DefaultDialer.Dial(wsBase+"?token="+tok+"&clientId=stalled-reader", nil)
	if err != nil {
		t.Fatalf("dial stalledClient: %v", err)
	}
	defer stalledClient.Close()
	_ = stalledClient.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, _, rerr := stalledClient.ReadMessage(); rerr != nil {
		t.Fatalf("stalledClient initial snapshot: %v", rerr)
	}

	var serverConn *stopReadPeerConn
	connTimer := time.NewTimer(3 * time.Second)
	select {
	case serverConn = <-ln.connReady:
		connTimer.Stop()
	case <-connTimer.C:
		t.Fatal("timed out waiting for server conn")
	}

	healthyClient, _, err := websocket.DefaultDialer.Dial(wsBase+"?token="+tok+"&clientId=healthy-reader", nil)
	if err != nil {
		t.Fatalf("dial healthyClient: %v", err)
	}
	defer healthyClient.Close()
	_ = healthyClient.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, _, rerr := healthyClient.ReadMessage(); rerr != nil {
		t.Fatalf("healthyClient initial snapshot: %v", rerr)
	}

	auth := drawingAuthContext{
		BrokerID:     "test-broker",
		AccountLogin: 200010,
		AccountKey:   normalizeDrawingAccountKey("test-broker", 200010),
		ClientID:     "broadcaster",
	}
	if got := hub.subscriberCount(auth.AccountKey); got != 2 {
		t.Fatalf("initial subscriberCount = %d, want 2", got)
	}

	// Simulate peer stopping reads while keeping the read loop alive by sending pings.
	ln.blockFirst.Store(true)
	stopPinger := make(chan struct{})
	var stopPingerOnce sync.Once
	stopPingerFn := func() { stopPingerOnce.Do(func() { close(stopPinger) }) }
	pingerDone := make(chan struct{})
	defer func() {
		stopPingerFn()
		<-pingerDone
	}()
	go func() {
		defer close(pingerDone)
		ticker := time.NewTicker(15 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-stopPinger:
				return
			case <-ticker.C:
				_ = stalledClient.SetWriteDeadline(time.Now().Add(time.Second))
				if werr := stalledClient.WriteJSON(map[string]any{"action": "ping"}); werr != nil {
					return
				}
			}
		}
	}()

	if _, _, uerr := hub.upsertDrawing(auth, "d-stall-trigger", "hline", "EURUSD", "M1", json.RawMessage(`{}`)); uerr != nil {
		t.Fatalf("upsert d-stall-trigger: %v", uerr)
	}

	// Write pump must time out, close sub & conn in defer, unblock ReadMessage, and unregister sub.
	closeTimer := time.NewTimer(3 * time.Second)
	select {
	case <-serverConn.closed:
		closeTimer.Stop()
	case <-closeTimer.C:
		t.Fatal("server did not close stalled-reader connection after WriteMessage error")
	}

	// Wait for the read loop to exit and unregister the dead subscriber while healthy broadcasts still work.
	unregDeadline := time.NewTimer(3 * time.Second)
	defer unregDeadline.Stop()
	pollTicker := time.NewTicker(10 * time.Millisecond)
	defer pollTicker.Stop()
	for hub.subscriberCount(auth.AccountKey) != 1 {
		select {
		case <-unregDeadline.C:
			t.Fatalf("stalled subscriber not unregistered in time; subscriberCount=%d", hub.subscriberCount(auth.AccountKey))
		case <-pollTicker.C:
		}
	}

	stopPingerFn()
	<-pingerDone

	// Stalled client must observe a closed connection instead of hanging open.
	_ = stalledClient.SetReadDeadline(time.Now().Add(time.Second))
	_, _, rerr := stalledClient.ReadMessage()
	if rerr == nil {
		t.Fatal("expected stalledClient ReadMessage to fail after server closed conn")
	}
	var netErr net.Error
	if errors.As(rerr, &netErr) && netErr.Timeout() {
		t.Fatalf("stalledClient ReadMessage timed out instead of seeing closed conn: %v", rerr)
	}

	// Healthy subscriber continues receiving subsequent upserts without panic or stall.
	if _, _, uerr := hub.upsertDrawing(auth, "d-after-stall", "trendline", "EURUSD", "M1", json.RawMessage(`{}`)); uerr != nil {
		t.Fatalf("upsert d-after-stall: %v", uerr)
	}
	gotIDs := make(map[string]bool)
	for i := 0; i < 2; i++ {
		_ = healthyClient.SetReadDeadline(time.Now().Add(3 * time.Second))
		_, raw, rerr := healthyClient.ReadMessage()
		if rerr != nil {
			t.Fatalf("healthyClient read %d: %v", i, rerr)
		}
		var msg struct {
			Type    string         `json:"type"`
			Drawing *SyncedDrawing `json:"drawing"`
		}
		if json.Unmarshal(raw, &msg) == nil && msg.Drawing != nil {
			gotIDs[msg.Drawing.ID] = true
		}
	}
	if !gotIDs["d-stall-trigger"] || !gotIDs["d-after-stall"] {
		t.Fatalf("healthyClient missed broadcasts: %+v", gotIDs)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
		t.Fatalf("waitForPersisted failed: %v", err)
	}
	assertNoTempDrawingFiles(t, filepath.Join(storageDir, "test-broker"))
}

// --- corrupt-file preservation, lock-free cache-miss load, revision-ordered broadcast ---

type drawingSyncLogCapture struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (c *drawingSyncLogCapture) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.Write(p)
}

func (c *drawingSyncLogCapture) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.String()
}

func captureDrawingSyncLog(t *testing.T) *drawingSyncLogCapture {
	t.Helper()
	capture := &drawingSyncLogCapture{}
	prev := log.Writer()
	log.SetOutput(capture)
	t.Cleanup(func() { log.SetOutput(prev) })
	return capture
}

func drawingTestAuth(brokerID string, login int64, clientID string) drawingAuthContext {
	return drawingAuthContext{
		BrokerID:     brokerID,
		AccountLogin: login,
		AccountKey:   normalizeDrawingAccountKey(brokerID, login),
		ClientID:     clientID,
	}
}

func drawingTestProps(id string) json.RawMessage {
	return json.RawMessage(fmt.Sprintf(`{"id":%q,"price":1.1}`, id))
}

// drawingCorruptSideFiles lists "<account file>.corrupt-*" siblings of fp.
func drawingCorruptSideFiles(t *testing.T, fp string) []string {
	t.Helper()
	dir := filepath.Dir(fp)
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatalf("ReadDir(%s): %v", dir, err)
	}
	prefix := filepath.Base(fp) + ".corrupt-"
	var out []string
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), prefix) {
			out = append(out, filepath.Join(dir, entry.Name()))
		}
	}
	return out
}

func waitDrawingTestChan(t *testing.T, ch <-chan struct{}, timeout time.Duration, msg string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(timeout):
		t.Fatal(msg)
	}
}

func TestDrawingSyncCorruptAccountFileMovedAsideNotOverwritten(t *testing.T) {
	storageDir := t.TempDir()
	hub := newDrawingSyncHub(storageDir)
	fp := hub.accountFilePath("test-broker", 200010)
	if err := os.MkdirAll(filepath.Dir(fp), 0700); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	corrupt := []byte(`{"brokerId":"test-broker","accountLogin":200010,"revision":`)
	if err := os.WriteFile(fp, corrupt, 0600); err != nil {
		t.Fatalf("write corrupt account file: %v", err)
	}
	logs := captureDrawingSyncLog(t)

	rev, list, _, _ := snapshotForT(t, hub, "test-broker", 200010, "", "")
	if rev != 0 || len(list) != 0 {
		t.Fatalf("corrupt account file must load as an empty revision 0 document: rev=%d count=%d", rev, len(list))
	}
	if _, err := os.Stat(fp); !os.IsNotExist(err) {
		t.Fatalf("corrupt account file must be moved away from its live name: err=%v", err)
	}
	side := drawingCorruptSideFiles(t, fp)
	if len(side) != 1 {
		t.Fatalf("expected exactly one moved-aside file, got %d", len(side))
	}
	if got, err := os.ReadFile(side[0]); err != nil || !bytes.Equal(got, corrupt) {
		t.Fatalf("moved-aside file must keep the original bytes: err=%v", err)
	}

	// A second load of the same account is a cache hit and must not log or move anything again.
	snapshotForT(t, hub, "test-broker", 200010, "", "")

	auth := drawingTestAuth("test-broker", 200010, "writer")
	if _, rev, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", drawingTestProps("d1")); err != nil || rev != 1 {
		t.Fatalf("upsert on fresh document: rev=%d err=%v", rev, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
		t.Fatalf("waitForPersisted: %v", err)
	}
	raw, err := os.ReadFile(fp)
	if err != nil {
		t.Fatalf("read rewritten account file: %v", err)
	}
	var doc AccountDrawingsDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("rewritten account file is not valid JSON: %v", err)
	}
	if doc.Revision != 1 || len(doc.Drawings) != 1 {
		t.Fatalf("rewritten document: revision=%d drawings=%d", doc.Revision, len(doc.Drawings))
	}
	if got, err := os.ReadFile(side[0]); err != nil || !bytes.Equal(got, corrupt) {
		t.Fatalf("moved-aside file changed after rewrite: err=%v", err)
	}
	logged := logs.String()
	if n := strings.Count(logged, "moved aside"); n != 1 {
		t.Fatalf("corrupt file must be logged exactly once, logged %d times: %q", n, logged)
	}
	if strings.Contains(logged, "200010") || !strings.Contains(logged, "test-broker") {
		t.Fatalf("log must name the broker segment only, not the login or file name: %q", logged)
	}
	if strings.Contains(logged, storageDir) {
		t.Fatalf("log must not contain a full storage path: %q", logged)
	}
}

// transientDrawingReadErrno is a read error that isRetryablePersistErr treats as transient on this platform.
func transientDrawingReadErrno() syscall.Errno {
	if runtime.GOOS == "windows" {
		return syscall.Errno(32) // ERROR_SHARING_VIOLATION
	}
	return syscall.EAGAIN
}

// writeDrawingTestAccountFile writes raw as the account file of (test-broker, 200010) and returns its path.
func writeDrawingTestAccountFile(t *testing.T, hub *drawingSyncHub, raw []byte) string {
	t.Helper()
	fp := hub.accountFilePath("test-broker", 200010)
	if err := os.MkdirAll(filepath.Dir(fp), 0700); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	if err := os.WriteFile(fp, raw, 0600); err != nil {
		t.Fatalf("write account file: %v", err)
	}
	return fp
}

// savedDrawingTestDocument is a valid saved account document at revision 7 with one drawing.
func savedDrawingTestDocument(t *testing.T) []byte {
	t.Helper()
	saved := AccountDrawingsDocument{
		BrokerID:       "test-broker",
		AccountLogin:   200010,
		Revision:       7,
		Drawings:       map[string]*SyncedDrawing{"d1": {ID: "d1", Type: "trendline", Symbol: "EURUSD", Properties: json.RawMessage(`{"id":"d1"}`)}},
		DrawingsHidden: map[string]bool{},
		UpdatedAt:      "2026-11-20T10:00:00Z",
	}
	raw, err := json.Marshal(&saved)
	if err != nil {
		t.Fatalf("marshal saved doc: %v", err)
	}
	return raw
}

func TestDrawingSyncTransientAccountReadErrorRetriesThenLoads(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	raw := savedDrawingTestDocument(t)
	fp := writeDrawingTestAccountFile(t, hub, raw)
	var reads atomic.Int32
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == fp && reads.Add(1) <= 2 {
			return nil, &os.PathError{Op: "open", Path: p, Err: transientDrawingReadErrno()}
		}
		return os.ReadFile(p)
	}
	logs := captureDrawingSyncLog(t)

	rev, list, _, _ := snapshotForT(t, hub, "test-broker", 200010, "", "")
	if rev != 7 || len(list) != 1 {
		t.Fatalf("file that reads after transient errors must load its saved state: rev=%d count=%d", rev, len(list))
	}
	if n := reads.Load(); n != 3 {
		t.Fatalf("expected two transient failures then one successful read (3 reads), got %d", n)
	}
	if side := drawingCorruptSideFiles(t, fp); len(side) != 0 {
		t.Fatalf("transient read error must never move a valid file aside, got %d side files", len(side))
	}
	if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, raw) {
		t.Fatalf("valid account file must be untouched: err=%v", err)
	}
	if logged := logs.String(); strings.Contains(logged, "moved aside") || strings.Contains(logged, "drawings account unavailable") {
		t.Fatalf("transient read error must not be logged as a corrupt or unreadable file: %q", logged)
	}
}

func TestDrawingSyncUnreadableAccountFileNotCachedNotBlocked(t *testing.T) {
	auth := drawingTestAuth("test-broker", 200010, "writer")
	cases := []struct {
		name      string
		readErr   func(p string) error
		wantReads int32
	}{
		{
			name:      "non_retryable_read_error_fails_at_once",
			readErr:   func(p string) error { return &os.PathError{Op: "open", Path: p, Err: errors.New("access denied")} },
			wantReads: 1,
		},
		{
			name:      "transient_read_error_retries_then_fails_request",
			readErr:   func(p string) error { return &os.PathError{Op: "open", Path: p, Err: transientDrawingReadErrno()} },
			wantReads: int32(len(drawingPersistBackoffs) + 1),
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			hub := newDrawingSyncHub(t.TempDir())
			raw := savedDrawingTestDocument(t)
			fp := writeDrawingTestAccountFile(t, hub, raw)
			var reads, renames atomic.Int32
			hub.readFileFn = func(p string) ([]byte, error) {
				if p == fp {
					reads.Add(1)
					return nil, tc.readErr(p)
				}
				return os.ReadFile(p)
			}
			hub.renameQuarantineFn = func(src, dst string) error {
				renames.Add(1)
				return os.Rename(src, dst)
			}
			logs := captureDrawingSyncLog(t)

			rev, list, _, _, err := hub.snapshotFor("test-broker", 200010, "", "")
			if !errors.Is(err, errDrawingAccountUnavailable) || rev != 0 || len(list) != 0 {
				t.Fatalf("unreadable account file must fail the request, not load as saved state: rev=%d count=%d err=%v", rev, len(list), err)
			}
			if n := reads.Load(); n != tc.wantReads {
				t.Fatalf("read attempts: want %d, got %d", tc.wantReads, n)
			}
			if n := renames.Load(); n != 0 {
				t.Fatalf("unreadable account file must never be renamed, got %d rename attempts", n)
			}
			if side := drawingCorruptSideFiles(t, fp); len(side) != 0 {
				t.Fatalf("unreadable account file must not get a moved-aside sibling, got %d", len(side))
			}
			if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, raw) {
				t.Fatalf("unreadable account file must keep its saved bytes in place: err=%v", err)
			}
			if _, _, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", drawingTestProps("d1")); !errors.Is(err, errDrawingAccountUnavailable) {
				t.Fatalf("mutation on unreadable account: want errDrawingAccountUnavailable, got %v", err)
			}
			if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, raw) {
				t.Fatalf("refused mutation must not touch the account file: err=%v", err)
			}
			if !strings.Contains(logs.String(), "drawings account unavailable") || strings.Contains(logs.String(), "200010") {
				t.Fatalf("read failure must be logged without the login: %q", logs.String())
			}
		})
	}
}

func TestDrawingSyncTransientQuarantineRenameRetriedThenMoved(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	fp := writeDrawingTestAccountFile(t, hub, []byte(`{"brokerId":"test-broker","accountLogin":200010,"revision":`))
	var attempts atomic.Int32
	hub.renameQuarantineFn = func(src, dst string) error {
		if attempts.Add(1) <= 2 {
			return &os.LinkError{Op: "rename", Old: src, New: dst, Err: transientDrawingReadErrno()}
		}
		return os.Rename(src, dst)
	}

	rev, list, _, _ := snapshotForT(t, hub, "test-broker", 200010, "", "")
	if rev != 0 || len(list) != 0 {
		t.Fatalf("corrupt file must load as an empty document: rev=%d count=%d", rev, len(list))
	}
	if n := attempts.Load(); n != 3 {
		t.Fatalf("quarantine rename attempts: want 3 (two transient failures then success), got %d", n)
	}
	if side := drawingCorruptSideFiles(t, fp); len(side) != 1 {
		t.Fatalf("expected exactly one moved-aside file after the retried move, got %d", len(side))
	}
	auth := drawingTestAuth("test-broker", 200010, "writer")
	if _, rev, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", drawingTestProps("d1")); err != nil || rev != 1 {
		t.Fatalf("upsert after retried quarantine: rev=%d err=%v", rev, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
		t.Fatalf("waitForPersisted: %v", err)
	}
}

func TestDrawingSyncQuarantineRetainsExistingDestination(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	current := []byte("unusable drawing document")
	fp := writeDrawingTestAccountFile(t, hub, current)
	candidate := fp + ".corrupt-123"
	prior := []byte("earlier quarantined document")
	if err := os.WriteFile(candidate, prior, 0600); err != nil {
		t.Fatal(err)
	}
	side, op, err := hub.moveAccountFileAside(fp, candidate)
	if err != nil || side == candidate {
		t.Fatalf("move to a new quarantine failed: operation=%q err=%v", op, err)
	}
	if got, err := os.ReadFile(candidate); err != nil || !bytes.Equal(got, prior) {
		t.Fatalf("earlier quarantine was changed: err=%v", err)
	}
	if got, err := os.ReadFile(side); err != nil || !bytes.Equal(got, current) {
		t.Fatalf("new quarantine did not preserve the source: err=%v", err)
	}
}

func TestDrawingSyncFileFailureLogsOmitPaths(t *testing.T) {
	for _, operation := range []string{"mkdir", "rename snapshot", "read"} {
		t.Run(operation, func(t *testing.T) {
			dir := t.TempDir()
			otherPath := filepath.Join(t.TempDir(), "sensitive-path")
			hub := newDrawingSyncHub(dir)
			auth := drawingTestAuth("test-broker", 200010, "writer")
			fp := hub.accountFilePath(auth.BrokerID, auth.AccountLogin)
			logs := captureDrawingSyncLog(t)
			switch operation {
			case "mkdir":
				if err := os.WriteFile(filepath.Dir(fp), nil, 0600); err != nil {
					t.Fatal(err)
				}
			case "rename snapshot":
				hub.setPersistHooks(nil, func(src, dst string) error {
					return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New(otherPath)}
				})
			case "read":
				hub.readFileFn = func(src string) ([]byte, error) {
					return nil, &os.PathError{Op: "read", Path: src, Err: errors.New(otherPath)}
				}
			}
			if operation == "read" {
				hub.snapshotFor(auth.BrokerID, auth.AccountLogin, "", "")
			} else {
				doc := newAccountDrawingsDocument(auth.BrokerID, auth.AccountLogin)
				doc.Revision = 1
				if err := hub.enqueuePersist(*doc); err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := hub.waitForPersisted(ctx, auth.BrokerID, auth.AccountLogin); err == nil || errors.Is(err, context.DeadlineExceeded) {
					t.Fatal("expected the persistence failure before the deadline")
				}
			}
			logged := logs.String()
			if !strings.Contains(logged, "test-broker") || !strings.Contains(logged, operation) {
				t.Fatal("failure log omitted its broker segment or operation")
			}
			if strings.Contains(logged, "200010") || strings.Contains(logged, filepath.Base(fp)) {
				t.Fatalf("failure log names the login or file name: %q", logged)
			}
			for _, path := range []string{dir, filepath.ToSlash(dir), otherPath, filepath.ToSlash(otherPath), ".tmp."} {
				if strings.Contains(logged, path) {
					t.Fatal("failure log contains a storage path or temporary filename")
				}
			}
		})
	}
}

func TestDrawingSyncEmptyAndWrongTypeAccountFilesQuarantined(t *testing.T) {
	cases := []struct {
		name string
		raw  []byte
	}{
		// A 0-byte file used to load as missing. It is now moved aside, so its bytes are never overwritten.
		{name: "zero_byte_file", raw: []byte{}},
		{name: "top_level_null", raw: []byte("null")},
		{name: "well_formed_json_wrong_type", raw: []byte(`{"brokerId":"test-broker","accountLogin":"not-a-number","revision":1}`)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			hub := newDrawingSyncHub(t.TempDir())
			fp := writeDrawingTestAccountFile(t, hub, tc.raw)
			logs := captureDrawingSyncLog(t)

			rev, list, _, _ := snapshotForT(t, hub, "test-broker", 200010, "", "")
			if rev != 0 || len(list) != 0 {
				t.Fatalf("quarantined account file must load as an empty document: rev=%d count=%d", rev, len(list))
			}
			if _, err := os.Stat(fp); !os.IsNotExist(err) {
				t.Fatalf("quarantined file must leave its live name: err=%v", err)
			}
			side := drawingCorruptSideFiles(t, fp)
			if len(side) != 1 {
				t.Fatalf("expected exactly one moved-aside file, got %d", len(side))
			}
			if got, err := os.ReadFile(side[0]); err != nil || !bytes.Equal(got, tc.raw) {
				t.Fatalf("moved-aside file must keep the original bytes: err=%v", err)
			}
			if n := strings.Count(logs.String(), "moved aside"); n != 1 {
				t.Fatalf("quarantine must be logged exactly once, logged %d times", n)
			}

			auth := drawingTestAuth("test-broker", 200010, "writer")
			if _, rev, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", drawingTestProps("d1")); err != nil || rev != 1 {
				t.Fatalf("upsert after quarantine: rev=%d err=%v", rev, err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
				t.Fatalf("waitForPersisted: %v", err)
			}
			if got, err := os.ReadFile(side[0]); err != nil || !bytes.Equal(got, tc.raw) {
				t.Fatalf("moved-aside file changed after rewrite: err=%v", err)
			}
		})
	}
}

// An unmovable corrupt file fails every request: nothing is cached, the file keeps its bytes, and
// each mutation is refused before any change. Every request retries the move-aside.
func TestDrawingSyncUnmovableAccountFileFailsRequestsWithoutBlocking(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	// A present file with truncated JSON is a decode failure. Its move fails, so each request fails.
	corrupt := []byte(`{"brokerId":"test-broker","accountLogin":200010,"revision":`)
	fp := writeDrawingTestAccountFile(t, hub, corrupt)
	var moveAttempts atomic.Int32
	hub.renameQuarantineFn = func(src, dst string) error {
		moveAttempts.Add(1)
		// Simulated move failure: the file stays exactly where it is.
		return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New("simulated move failure")}
	}
	logs := captureDrawingSyncLog(t)
	auth := drawingTestAuth("test-broker", 200010, "writer")

	if _, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", ""); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("unmovable corrupt file: want errDrawingAccountUnavailable, got %v", err)
	}
	if n := moveAttempts.Load(); n != 1 {
		t.Fatalf("a permanent move failure must be attempted once per request, got %d", n)
	}
	if _, _, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", drawingTestProps("d1")); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("upsert on unmovable corrupt file: want errDrawingAccountUnavailable, got %v", err)
	}
	if _, _, err := hub.deleteDrawing(auth, "d1"); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("deleteDrawing on unmovable corrupt file: want errDrawingAccountUnavailable, got %v", err)
	}
	if _, _, err := hub.clearDrawings(auth, "", ""); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("clearDrawings on unmovable corrupt file: want errDrawingAccountUnavailable, got %v", err)
	}
	if _, _, err := hub.setVisibility(auth, "EURUSD", "M1", true); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("setVisibility on unmovable corrupt file: want errDrawingAccountUnavailable, got %v", err)
	}
	if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, corrupt) {
		t.Fatalf("unmovable file must keep its original bytes in place: err=%v", err)
	}
	if side := drawingCorruptSideFiles(t, fp); len(side) != 0 {
		t.Fatalf("failed move must not leave a moved-aside sibling, got %d", len(side))
	}
	logged := logs.String()
	if !strings.Contains(logged, "could not be moved aside") {
		t.Fatalf("failed move must be logged: %q", logged)
	}
	if strings.Contains(logged, "200010") {
		t.Fatalf("log must not name the login: %q", logged)
	}
}

func TestDrawingSyncTransientReadFailsOnlyThatRequestOverHTTPAndWS(t *testing.T) {
	srv, _ := newTestDrawingServer(t, "test-broker")
	hub := srv.ensureDrawingHub()
	raw := savedDrawingTestDocument(t)
	fp := writeDrawingTestAccountFile(t, hub, raw)
	var failing atomic.Bool
	failing.Store(true)
	hub.readFileFn = func(path string) ([]byte, error) {
		if failing.Load() {
			return nil, &os.PathError{Op: "read", Path: path, Err: transientDrawingReadErrno()}
		}
		return os.ReadFile(path)
	}
	ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
	defer ts.Close()
	tok := makeTestDrawingJWT("test-broker", 200010, time.Hour)
	base := ts.URL + "/api/fix/drawings"

	drawingBody := `{"type":"hline","symbol":"EURUSD","timeframe":"M1","properties":{"id":"d1"}}`
	requests := []struct {
		name   string
		method string
		url    string
		body   string
	}{
		{"get_drawings", http.MethodGet, base + "?symbol=EURUSD&timeframe=M1", ""},
		{"get_visibility", http.MethodGet, base + "/visibility?symbol=EURUSD&timeframe=M1", ""},
		{"post_drawing", http.MethodPost, base, drawingBody},
		{"put_drawing", http.MethodPut, base + "/d1", drawingBody},
		{"delete_drawing", http.MethodDelete, base + "/d1", ""},
		{"delete_collection", http.MethodDelete, base + "?symbol=EURUSD&timeframe=M1", ""},
		{"put_visibility", http.MethodPut, base + "/visibility", `{"symbol":"EURUSD","timeframe":"M1","drawingsHidden":true}`},
	}
	for _, m := range requests {
		status, body := doDrawingTestRequest(t, m.method, m.url, tok, m.body)
		if status != http.StatusServiceUnavailable || body["code"] != drawingAccountUnavailableCode || body["success"] != false || body["retryable"] != true {
			t.Fatalf("%s during a transient read error: want 503 with code %q, got status=%d body=%v", m.name, drawingAccountUnavailableCode, status, body)
		}
		if _, hasDrawings := body["drawings"]; hasDrawings {
			t.Fatalf("%s error contains drawings: %v", m.name, body)
		}
	}

	conn := dialDrawingTestWS(t, ts.URL, tok)
	defer conn.Close()
	var frame map[string]any
	if err := conn.ReadJSON(&frame); err != nil {
		t.Fatalf("read initial frame: %v", err)
	}
	if frame["type"] != "error" || frame["code"] != drawingAccountUnavailableCode || frame["retryable"] != true {
		t.Fatalf("initial snapshot sent an unexpected frame: %v", frame)
	}
	if _, hasDrawings := frame["drawings"]; hasDrawings {
		t.Fatalf("error contains drawings: %v", frame)
	}
	// A subscriber whose first snapshot failed has no base, so the server closes its socket.
	drawingTestSocketClosed(t, conn)

	if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, raw) {
		t.Fatalf("transient read errors must not touch the account file: err=%v", err)
	}
	if side := drawingCorruptSideFiles(t, fp); len(side) != 0 {
		t.Fatalf("transient read errors must not leave a moved-aside sibling, got %d", len(side))
	}

	// The failure only refused those requests: once the file reads again, the next GET serves the saved document.
	failing.Store(false)
	status, body := doDrawingTestRequest(t, http.MethodGet, base+"?symbol=EURUSD&timeframe=M1", tok, "")
	drawings, _ := body["drawings"].([]any)
	if status != http.StatusOK || body["revision"] != float64(7) || len(drawings) != 1 {
		t.Fatalf("GET after the read recovers: want 200 with revision 7 and one drawing, got status=%d body=%v", status, body)
	}
}

// A transient read error fails the first request, and the next request loads the real document.
func TestDrawingSyncTransientReadErrorRecoversOnNextRequest(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	raw := savedDrawingTestDocument(t)
	fp := writeDrawingTestAccountFile(t, hub, raw)
	var failing atomic.Bool
	failing.Store(true)
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == fp && failing.Load() {
			return nil, &os.PathError{Op: "open", Path: p, Err: transientDrawingReadErrno()}
		}
		return os.ReadFile(p)
	}

	if _, list, _, _, err := hub.snapshotFor("test-broker", 200010, "", ""); !errors.Is(err, errDrawingAccountUnavailable) || len(list) != 0 {
		t.Fatalf("first request during a transient read error: want errDrawingAccountUnavailable and no drawings, got err=%v count=%d", err, len(list))
	}
	failing.Store(false)
	rev, list, _, _ := snapshotForT(t, hub, "test-broker", 200010, "", "")
	if rev != 7 || len(list) != 1 {
		t.Fatalf("next request must reload the saved document, not a cached empty one: rev=%d count=%d", rev, len(list))
	}
	if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, raw) {
		t.Fatalf("valid account file must be untouched: err=%v", err)
	}
	if side := drawingCorruptSideFiles(t, fp); len(side) != 0 {
		t.Fatalf("transient read error must never move a valid file aside, got %d side files", len(side))
	}
}

// A transient read error during a mutation leaves the file untouched, and the next mutation succeeds.
func TestDrawingSyncTransientReadErrorDuringMutationLeavesFileUntouched(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	raw := savedDrawingTestDocument(t)
	fp := writeDrawingTestAccountFile(t, hub, raw)
	var failing atomic.Bool
	failing.Store(true)
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == fp && failing.Load() {
			return nil, &os.PathError{Op: "open", Path: p, Err: transientDrawingReadErrno()}
		}
		return os.ReadFile(p)
	}
	auth := drawingTestAuth("test-broker", 200010, "writer")

	if _, rev, err := hub.upsertDrawing(auth, "d2", "trendline", "EURUSD", "M1", drawingTestProps("d2")); !errors.Is(err, errDrawingAccountUnavailable) || rev != 0 {
		t.Fatalf("mutation during a transient read error: want errDrawingAccountUnavailable and no revision, got rev=%d err=%v", rev, err)
	}
	if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, raw) {
		t.Fatalf("refused mutation must leave the account file untouched: err=%v", err)
	}
	if side := drawingCorruptSideFiles(t, fp); len(side) != 0 {
		t.Fatalf("refused mutation must not leave a moved-aside sibling, got %d", len(side))
	}

	failing.Store(false)
	if _, rev, err := hub.upsertDrawing(auth, "d2", "trendline", "EURUSD", "M1", drawingTestProps("d2")); err != nil || rev != 8 {
		t.Fatalf("next mutation after recovery: rev=%d err=%v", rev, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
		t.Fatalf("waitForPersisted: %v", err)
	}
	data, err := os.ReadFile(fp)
	if err != nil {
		t.Fatal(err)
	}
	var saved AccountDrawingsDocument
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatalf("saved file must decode after recovery: %v", err)
	}
	if saved.Revision != 8 || len(saved.Drawings) != 2 || saved.Drawings["d1"] == nil || saved.Drawings["d2"] == nil {
		t.Fatalf("saved file after recovery must keep d1 and add d2: rev=%d count=%d", saved.Revision, len(saved.Drawings))
	}
}

// After an earlier transient read error, a real decode failure whose move-aside fails is refused, not blocked:
// the file stays in place and the next request tries the move again.
func TestDrawingSyncRealDecodeFailureAfterTransientReadIsNotBlocked(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	fp := writeDrawingTestAccountFile(t, hub, savedDrawingTestDocument(t))
	var failing atomic.Bool
	failing.Store(true)
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == fp && failing.Load() {
			return nil, &os.PathError{Op: "open", Path: p, Err: transientDrawingReadErrno()}
		}
		return os.ReadFile(p)
	}
	hub.renameQuarantineFn = func(src, dst string) error {
		return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New("access denied")}
	}
	auth := drawingTestAuth("test-broker", 200010, "writer")

	if _, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", ""); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("transient read error: want errDrawingAccountUnavailable, got %v", err)
	}

	// The file is now truncated JSON, a real decode failure. Its move-aside fails, so the request is refused.
	corrupt := []byte(`{"brokerId":"test-broker","accountLogin":200010,"revision":`)
	if err := os.WriteFile(fp, corrupt, 0600); err != nil {
		t.Fatal(err)
	}
	failing.Store(false)
	logs := captureDrawingSyncLog(t)
	if _, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", ""); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("decode failure whose move-aside fails: want errDrawingAccountUnavailable, got %v", err)
	}
	if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, corrupt) {
		t.Fatalf("refused decode failure must keep the original bytes in place: err=%v", err)
	}
	if _, _, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", drawingTestProps("d1")); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("mutation on refused account: want errDrawingAccountUnavailable, got %v", err)
	}
	if !strings.Contains(logs.String(), "could not be moved aside") {
		t.Fatalf("failed move must be logged: %q", logs.String())
	}
}

// A request parked behind a transient read error is released with the error instead of wedging.
func TestDrawingSyncTransientReadErrorDoesNotWedgeConcurrentRequests(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	fp := writeDrawingTestAccountFile(t, hub, savedDrawingTestDocument(t))
	key := normalizeDrawingAccountKey("test-broker", 200010)
	var failing atomic.Bool
	failing.Store(true)
	entered := make(chan struct{})
	release := make(chan struct{})
	var reads atomic.Int32
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == fp && reads.Add(1) == 1 {
			close(entered)
			<-release
		}
		if p == fp && failing.Load() {
			return nil, &os.PathError{Op: "read", Path: p, Err: transientDrawingReadErrno()}
		}
		return os.ReadFile(p)
	}

	first := make(chan error, 1)
	go func() {
		_, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", "")
		first <- err
	}()
	waitDrawingTestChan(t, entered, 5*time.Second, "transient load never started")
	second := make(chan error, 1)
	go func() {
		_, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", "")
		second <- err
	}()
	waitDrawingLoadWaiters(t, hub, key, 1)
	close(release)
	for _, ch := range []chan error{first, second} {
		select {
		case err := <-ch:
			if !errors.Is(err, errDrawingAccountUnavailable) {
				t.Fatalf("request during a transient read error: want errDrawingAccountUnavailable, got %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("request parked behind a transient read error was wedged")
		}
	}

	failing.Store(false)
	rev, list, _, _ := snapshotForT(t, hub, "test-broker", 200010, "", "")
	if rev != 7 || len(list) != 1 {
		t.Fatalf("request after the transient error must load the saved document: rev=%d count=%d", rev, len(list))
	}
}

// dialDrawingTestWS opens the drawing WebSocket of the test server at tsURL for token tok.
func dialDrawingTestWS(t *testing.T, tsURL, tok string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(tsURL, "http") + "/__rtx5_drawing_ws?token=" + tok
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial drawing WebSocket: %v", err)
	}
	if err := conn.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	return conn
}

// drawingTestSocketClosed fails the test unless the server closes conn without sending another frame.
func drawingTestSocketClosed(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	var frame map[string]any
	err := conn.ReadJSON(&frame)
	if err == nil {
		t.Fatalf("subscriber whose initial snapshot failed received a frame: %v", frame)
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		t.Fatal("subscriber socket stayed open after its initial snapshot failed")
	}
}

// readDrawingTestSnapshot reads one drawing_snapshot frame from conn and checks its revision and drawing count.
func readDrawingTestSnapshot(t *testing.T, conn *websocket.Conn, wantRev float64, wantDrawings int) {
	t.Helper()
	var snap map[string]any
	if err := conn.ReadJSON(&snap); err != nil {
		t.Fatalf("read drawing_snapshot: %v", err)
	}
	drawings, _ := snap["drawings"].([]any)
	if snap["type"] != "drawing_snapshot" || snap["revision"] != wantRev || len(drawings) != wantDrawings {
		t.Fatalf("want drawing_snapshot at revision %v with %d drawings, got %v", wantRev, wantDrawings, snap)
	}
}

// drawingFailingReadServer serves the drawing API for the test account. Its file reads fail transiently
// while failing is set.
func drawingFailingReadServer(t *testing.T, failing *atomic.Bool) (*httptest.Server, *drawingSyncHub, string) {
	t.Helper()
	srv, _ := newTestDrawingServer(t, "test-broker")
	hub := srv.ensureDrawingHub()
	fp := writeDrawingTestAccountFile(t, hub, savedDrawingTestDocument(t))
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == fp && failing.Load() {
			return nil, &os.PathError{Op: "open", Path: p, Err: transientDrawingReadErrno()}
		}
		return os.ReadFile(p)
	}
	ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
	t.Cleanup(ts.Close)
	// Let queued persistence finish before the test directory is removed (cleanups run last-in first-out).
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = hub.waitForPersisted(ctx, "test-broker", 200010)
	})
	return ts, hub, makeTestDrawingJWT("test-broker", 200010, time.Hour)
}

// A subscriber whose initial snapshot fails gets no deltas and is closed, even when the account changes
// while the failed subscriber is still registered.
func TestDrawingSyncFailedInitialSnapshotGetsNoDeltasAndCloses(t *testing.T) {
	var failing atomic.Bool
	failing.Store(true)
	ts, hub, tok := drawingFailingReadServer(t, &failing)

	failed := dialDrawingTestWS(t, ts.URL, tok)
	defer failed.Close()
	var frame map[string]any
	if err := failed.ReadJSON(&frame); err != nil || frame["code"] != drawingAccountUnavailableCode {
		t.Fatalf("initial snapshot during a transient read error: want code %q, got err=%v frame=%v", drawingAccountUnavailableCode, err, frame)
	}

	// The read recovers and another client changes the account while the failed subscriber may still be registered.
	failing.Store(false)
	auth := drawingTestAuth("test-broker", 200010, "other-client")
	if _, rev, err := hub.upsertDrawing(auth, "d2", "trendline", "EURUSD", "M1", drawingTestProps("d2")); err != nil || rev != 8 {
		t.Fatalf("mutation from another client: rev=%d err=%v", rev, err)
	}
	drawingTestSocketClosed(t, failed)
}

// After the read recovers, a new subscription gets the full snapshot first and then the deltas.
func TestDrawingSyncResubscribeAfterTransientErrorGetsSnapshotThenDeltas(t *testing.T) {
	var failing atomic.Bool
	failing.Store(true)
	ts, hub, tok := drawingFailingReadServer(t, &failing)

	failed := dialDrawingTestWS(t, ts.URL, tok)
	defer failed.Close()
	var frame map[string]any
	if err := failed.ReadJSON(&frame); err != nil || frame["code"] != drawingAccountUnavailableCode {
		t.Fatalf("initial snapshot during a transient read error: err=%v frame=%v", err, frame)
	}
	drawingTestSocketClosed(t, failed)

	failing.Store(false)
	conn := dialDrawingTestWS(t, ts.URL, tok)
	defer conn.Close()
	readDrawingTestSnapshot(t, conn, 7, 1)
	auth := drawingTestAuth("test-broker", 200010, "writer")
	if _, _, err := hub.upsertDrawing(auth, "d2", "trendline", "EURUSD", "M1", drawingTestProps("d2")); err != nil {
		t.Fatalf("upsert after resubscribe: %v", err)
	}
	var delta map[string]any
	if err := conn.ReadJSON(&delta); err != nil || delta["type"] != "drawing_upsert" {
		t.Fatalf("resubscribed socket: want drawing_upsert after the snapshot, got err=%v frame=%v", err, delta)
	}
}

// A sync request on a socket opened after a transient read error returns the saved snapshot.
func TestDrawingSyncSyncActionSucceedsAfterTransientError(t *testing.T) {
	var failing atomic.Bool
	failing.Store(true)
	ts, _, tok := drawingFailingReadServer(t, &failing)

	failed := dialDrawingTestWS(t, ts.URL, tok)
	defer failed.Close()
	var frame map[string]any
	if err := failed.ReadJSON(&frame); err != nil || frame["code"] != drawingAccountUnavailableCode {
		t.Fatalf("initial snapshot during a transient read error: err=%v frame=%v", err, frame)
	}
	drawingTestSocketClosed(t, failed)

	failing.Store(false)
	conn := dialDrawingTestWS(t, ts.URL, tok)
	defer conn.Close()
	readDrawingTestSnapshot(t, conn, 7, 1)
	if err := conn.WriteJSON(map[string]string{"action": "sync"}); err != nil {
		t.Fatalf("send sync: %v", err)
	}
	readDrawingTestSnapshot(t, conn, 7, 1)
}

// A real decode failure whose move-aside fails is refused on every drawing route and on the WebSocket with
// drawing_account_unavailable (retryable). The response has no blocked state, and the file keeps its bytes.
func TestDrawingSyncUnmovableCorruptFileFailsRequestsOverHTTPAndWS(t *testing.T) {
	srv, _ := newTestDrawingServer(t, "test-broker")
	hub := srv.ensureDrawingHub()
	corrupt := []byte(`{"brokerId":"test-broker","accountLogin":200010,"revision":`)
	fp := writeDrawingTestAccountFile(t, hub, corrupt)
	hub.renameQuarantineFn = func(src, dst string) error {
		return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New("access denied")}
	}
	ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
	defer ts.Close()
	tok := makeTestDrawingJWT("test-broker", 200010, time.Hour)
	base := ts.URL + "/api/fix/drawings"
	drawingBody := `{"type":"hline","symbol":"EURUSD","timeframe":"M1","properties":{"id":"d1"}}`
	requests := []struct {
		name   string
		method string
		url    string
		body   string
	}{
		{"get_drawings", http.MethodGet, base + "?symbol=EURUSD&timeframe=M1", ""},
		{"post_drawing", http.MethodPost, base, drawingBody},
		{"put_drawing", http.MethodPut, base + "/d1", drawingBody},
		{"delete_drawing", http.MethodDelete, base + "/d1", ""},
	}
	for _, m := range requests {
		status, body := doDrawingTestRequest(t, m.method, m.url, tok, m.body)
		if status != http.StatusServiceUnavailable || body["code"] != drawingAccountUnavailableCode || body["success"] != false || body["retryable"] != true {
			t.Fatalf("%s on an unmovable corrupt file: want 503 with code %q, got status=%d body=%v", m.name, drawingAccountUnavailableCode, status, body)
		}
	}
	if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, corrupt) {
		t.Fatalf("unmovable file must keep its original bytes in place: err=%v", err)
	}

	conn := dialDrawingTestWS(t, ts.URL, tok)
	defer conn.Close()
	var frame map[string]any
	if err := conn.ReadJSON(&frame); err != nil {
		t.Fatalf("read initial frame: %v", err)
	}
	if frame["type"] != "error" || frame["code"] != drawingAccountUnavailableCode || frame["retryable"] != true {
		t.Fatalf("WebSocket on an unmovable corrupt file: want error frame with code %q, got %v", drawingAccountUnavailableCode, frame)
	}
	drawingTestSocketClosed(t, conn)
}

// Read-failure log lines are throttled to one per account per minute, name no login, and a single recovery
// line follows the first successful read.
func TestDrawingSyncReadFailureLogIsThrottledAndOmitsLogin(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	fp := writeDrawingTestAccountFile(t, hub, savedDrawingTestDocument(t))
	var failing atomic.Bool
	failing.Store(true)
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == fp && failing.Load() {
			return nil, &os.PathError{Op: "open", Path: p, Err: errors.New("access denied")}
		}
		return os.ReadFile(p)
	}
	clock := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	hub.now = func() time.Time { return clock }
	logs := captureDrawingSyncLog(t)
	failedRead := func() {
		t.Helper()
		if _, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", ""); !errors.Is(err, errDrawingAccountUnavailable) {
			t.Fatalf("failed read: want errDrawingAccountUnavailable, got %v", err)
		}
	}
	unreadableLines := func() int { return strings.Count(logs.String(), "drawings account unavailable") }

	for i := 0; i < 5; i++ {
		failedRead()
	}
	if n := unreadableLines(); n != 1 {
		t.Fatalf("five failed reads at one instant: want 1 log line, got %d: %q", n, logs.String())
	}
	clock = clock.Add(30 * time.Second)
	failedRead()
	if n := unreadableLines(); n != 1 {
		t.Fatalf("a failed read inside the minute must not log: got %d lines: %q", n, logs.String())
	}
	clock = clock.Add(30 * time.Second)
	failedRead()
	if n := unreadableLines(); n != 2 {
		t.Fatalf("a failed read one minute after the last line: want 2 lines, got %d: %q", n, logs.String())
	}

	failing.Store(false)
	if rev, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", ""); err != nil || rev != 7 {
		t.Fatalf("read after recovery: rev=%d err=%v", rev, err)
	}
	logged := logs.String()
	if n := strings.Count(logged, "readable again after 7 failed reads"); n != 1 {
		t.Fatalf("recovery must write exactly one line: got %d: %q", n, logged)
	}
	for _, leak := range []string{"200010", filepath.Base(fp), hub.storageDir} {
		if strings.Contains(logged, leak) {
			t.Fatalf("read failure log names the login or a path (%q): %q", leak, logged)
		}
	}
}

// drawingTestDrainOnCleanup waits for queued persistence before the test directory is removed.
func drawingTestDrainOnCleanup(t *testing.T, hub *drawingSyncHub, brokerID string, login int64) {
	t.Helper()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = hub.waitForPersisted(ctx, brokerID, login)
	})
}

// A gated subscriber whose snapshot fails must receive no delta: another client's upsert is not queued for it.
func TestDrawingSyncGatedSubscriberGetsNoDeltaWhenSnapshotFails(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	fp := writeDrawingTestAccountFile(t, hub, savedDrawingTestDocument(t))
	drawingTestDrainOnCleanup(t, hub, "test-broker", 200010)
	var failing atomic.Bool
	failing.Store(true)
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == fp && failing.Load() {
			return nil, &os.PathError{Op: "open", Path: p, Err: transientDrawingReadErrno()}
		}
		return os.ReadFile(p)
	}
	sub := newDrawingWSSub(normalizeDrawingAccountKey("test-broker", 200010), "gated")
	sub.awaitingSnapshot.Store(true)
	hub.registerSub(sub)
	defer hub.unregisterSub(sub)

	if err := hub.enqueueSnapshot(sub, "test-broker", 200010); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("snapshot during a failed read: want errDrawingAccountUnavailable, got %v", err)
	}
	failing.Store(false)
	auth := drawingTestAuth("test-broker", 200010, "other-client")
	if _, rev, err := hub.upsertDrawing(auth, "d2", "trendline", "EURUSD", "M1", drawingTestProps("d2")); err != nil || rev != 8 {
		t.Fatalf("upsert from another client: rev=%d err=%v", rev, err)
	}
	if n := len(sub.sendCh); n != 0 {
		t.Fatalf("gated subscriber received %d frame(s) before its snapshot: want 0", n)
	}
	if !sub.awaitingSnapshot.Load() {
		t.Fatal("the gate must stay closed after a failed snapshot")
	}
}

// The snapshot is the first frame a gated subscriber receives, even when another client commits a delta while the
// snapshot is being built. The snapshot is retried and queued once, at the newer revision.
func TestDrawingSyncGatedSubscriberSnapshotIsFirstFrameBeforeConcurrentDelta(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	writeDrawingTestAccountFile(t, hub, savedDrawingTestDocument(t))
	drawingTestDrainOnCleanup(t, hub, "test-broker", 200010)
	sub := newDrawingWSSub(normalizeDrawingAccountKey("test-broker", 200010), "gated")
	sub.awaitingSnapshot.Store(true)
	hub.registerSub(sub)
	defer hub.unregisterSub(sub)

	// The hook runs after the first optimistic encode and before its revision recheck.
	var fired atomic.Bool
	auth := drawingTestAuth("test-broker", 200010, "other-client")
	hub.beforeSnapshotRecheck = func() {
		if fired.CompareAndSwap(false, true) {
			if _, _, err := hub.upsertDrawing(auth, "d2", "trendline", "EURUSD", "M1", drawingTestProps("d2")); err != nil {
				t.Errorf("concurrent upsert: %v", err)
			}
		}
	}
	if err := hub.enqueueSnapshot(sub, "test-broker", 200010); err != nil {
		t.Fatalf("enqueueSnapshot: %v", err)
	}
	if !fired.Load() {
		t.Fatal("the concurrent delta hook never ran")
	}
	if n := len(sub.sendCh); n != 1 {
		t.Fatalf("want exactly the snapshot queued, got %d frames", n)
	}
	var first map[string]any
	if err := json.Unmarshal(<-sub.sendCh, &first); err != nil {
		t.Fatalf("decode first frame: %v", err)
	}
	drawings, _ := first["drawings"].([]any)
	if first["type"] != "drawing_snapshot" || first["revision"] != float64(8) || len(drawings) != 2 {
		t.Fatalf("first frame must be the drawing_snapshot at revision 8 with 2 drawings, got %v", first)
	}
}

// A failed move-aside of a corrupt file is retried by the next request: the file is re-detected, moved aside, and
// the account loads empty. Nothing is cached in between.
func TestDrawingSyncCorruptFileMoveAsideFailureRetriedOnNextRequest(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	corrupt := []byte(`{"brokerId":"test-broker","accountLogin":200010,"revision":`)
	fp := writeDrawingTestAccountFile(t, hub, corrupt)
	var attempts atomic.Int32
	hub.renameQuarantineFn = func(src, dst string) error {
		if attempts.Add(1) == 1 {
			return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New("access denied")}
		}
		return os.Rename(src, dst)
	}

	if _, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", ""); !errors.Is(err, errDrawingAccountUnavailable) {
		t.Fatalf("first request after a failed move-aside: want errDrawingAccountUnavailable, got %v", err)
	}
	if got, err := os.ReadFile(fp); err != nil || !bytes.Equal(got, corrupt) {
		t.Fatalf("failed move-aside must keep the original bytes in place: err=%v", err)
	}
	rev, list, _, _, err := hub.snapshotFor("test-broker", 200010, "", "")
	if err != nil || rev != 0 || len(list) != 0 {
		t.Fatalf("next request must re-detect the corrupt file and load an empty document: rev=%d count=%d err=%v", rev, len(list), err)
	}
	if n := attempts.Load(); n != 2 {
		t.Fatalf("move-aside attempts: want 2 (one failure, one success), got %d", n)
	}
	side := drawingCorruptSideFiles(t, fp)
	if len(side) != 1 {
		t.Fatalf("expected exactly one moved-aside file after the retry, got %d", len(side))
	}
	if got, err := os.ReadFile(side[0]); err != nil || !bytes.Equal(got, corrupt) {
		t.Fatalf("moved-aside file must keep the original bytes: err=%v", err)
	}
}

// The read-failure throttle map prunes accounts not seen for ten minutes, at most once per minute.
func TestDrawingSyncReadLogPrunesExpiredAccountsAtMostOncePerMinute(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	clock := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	hub.now = func() time.Time { return clock }
	captureDrawingSyncLog(t)
	fail := func(key string) {
		hub.reportAccountReadFailure(key, "test-broker", errors.New("access denied"))
	}

	fail("test-broker::1")
	clock = clock.Add(11 * time.Minute)
	fail("test-broker::2")
	if len(hub.readLog) != 1 || hub.readLogPruneRuns != 2 {
		t.Fatalf("expired account must be pruned on the first insert after a minute: entries=%d prunes=%d", len(hub.readLog), hub.readLogPruneRuns)
	}
	clock = clock.Add(10 * time.Second)
	fail("test-broker::3")
	clock = clock.Add(10 * time.Second)
	fail("test-broker::2")
	if len(hub.readLog) != 2 || hub.readLogPruneRuns != 2 {
		t.Fatalf("no prune may run within a minute of the last one: entries=%d prunes=%d", len(hub.readLog), hub.readLogPruneRuns)
	}
	clock = clock.Add(time.Minute)
	fail("test-broker::4")
	if hub.readLogPruneRuns != 3 || len(hub.readLog) != 3 {
		t.Fatalf("a prune after a minute must keep recently seen accounts: entries=%d prunes=%d", len(hub.readLog), hub.readLogPruneRuns)
	}
}

// Requests against an unmovable corrupt file log the failed move-aside at most once per account per minute.
func TestDrawingSyncUnmovableCorruptFileLogIsThrottled(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	corrupt := []byte(`{"brokerId":"test-broker","accountLogin":200010,"revision":`)
	writeDrawingTestAccountFile(t, hub, corrupt)
	hub.renameQuarantineFn = func(src, dst string) error {
		return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New("access denied")}
	}
	clock := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	hub.now = func() time.Time { return clock }
	logs := captureDrawingSyncLog(t)
	request := func() {
		t.Helper()
		if _, _, _, _, err := hub.snapshotFor("test-broker", 200010, "", ""); !errors.Is(err, errDrawingAccountUnavailable) {
			t.Fatalf("unmovable corrupt file: want errDrawingAccountUnavailable, got %v", err)
		}
	}
	for i := 0; i < 5; i++ {
		request()
	}
	if n := strings.Count(logs.String(), "could not be moved aside"); n != 1 {
		t.Fatalf("5 requests at one instant: want 1 log line, got %d: %q", n, logs.String())
	}
	clock = clock.Add(time.Minute)
	request()
	if n := strings.Count(logs.String(), "could not be moved aside"); n != 2 {
		t.Fatalf("a request one minute later: want 2 log lines, got %d: %q", n, logs.String())
	}
	if strings.Contains(logs.String(), "200010") {
		t.Fatalf("log must not name the login: %q", logs.String())
	}
}

// doDrawingTestRequest sends one authenticated drawings request and decodes the JSON body.
func doDrawingTestRequest(t *testing.T, method, url, token, body string) (int, map[string]any) {
	t.Helper()
	req, err := http.NewRequest(method, url, bytes.NewBufferString(body))
	if err != nil {
		t.Fatalf("NewRequest %s: %v", method, err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	var out map[string]any
	if derr := json.NewDecoder(resp.Body).Decode(&out); derr != nil {
		t.Fatalf("decode %s %s response: %v", method, url, derr)
	}
	return resp.StatusCode, out
}

func TestDrawingSyncLoaderPanicDoesNotWedgeAccount(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	key := normalizeDrawingAccountKey("test-broker", 200010)
	entered := make(chan struct{})
	release := make(chan struct{})
	var reads atomic.Int32
	hub.readFileFn = func(p string) ([]byte, error) {
		if reads.Add(1) == 1 {
			close(entered)
			<-release
			panic("simulated loader panic")
		}
		return os.ReadFile(p)
	}

	released := false
	defer func() {
		if !released {
			close(release)
		}
	}()
	recovered := make(chan any, 1)
	go func() {
		defer func() { recovered <- recover() }()
		hub.snapshotFor("test-broker", 200010, "", "")
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("loader did not enter the read")
	}

	done := make(chan int64, 1)
	go func() {
		rev, _, _, _, _ := hub.snapshotFor("test-broker", 200010, "", "")
		done <- rev
	}()
	waitDrawingLoadWaiters(t, hub, key, 1)
	close(release)
	released = true
	select {
	case r := <-recovered:
		if r == nil {
			t.Fatal("loader panic must propagate to the caller")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("first caller did not recover from the loader panic")
	}
	select {
	case rev := <-done:
		if rev != 0 {
			t.Fatalf("account after loader panic: want revision 0, got %d", rev)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("account wedged after a loader panic")
	}
	hub.mu.Lock()
	_, stillLoading := hub.loading[key]
	hub.mu.Unlock()
	if stillLoading {
		t.Fatal("loader panic must clear the in-flight load entry")
	}
}

func TestDrawingSyncMissingAccountFileStartsEmptyWithoutSideFile(t *testing.T) {
	storageDir := t.TempDir()
	hub := newDrawingSyncHub(storageDir)
	fp := hub.accountFilePath("test-broker", 200010)
	logs := captureDrawingSyncLog(t)

	rev, list, _, _ := snapshotForT(t, hub, "test-broker", 200010, "", "")
	if rev != 0 || len(list) != 0 {
		t.Fatalf("missing account file must start empty: rev=%d count=%d", rev, len(list))
	}
	if side := drawingCorruptSideFiles(t, fp); len(side) != 0 {
		t.Fatalf("missing account file must not create a moved-aside file, got %d", len(side))
	}
	if strings.Contains(logs.String(), "moved aside") {
		t.Fatalf("missing account file must not be logged as corrupt: %q", logs.String())
	}

	auth := drawingTestAuth("test-broker", 200010, "writer")
	if _, rev, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", drawingTestProps("d1")); err != nil || rev != 1 {
		t.Fatalf("upsert on missing account: rev=%d err=%v", rev, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := hub.waitForPersisted(ctx, "test-broker", 200010); err != nil {
		t.Fatalf("waitForPersisted: %v", err)
	}
	if side := drawingCorruptSideFiles(t, fp); len(side) != 0 {
		t.Fatalf("mutation must not create a moved-aside file, got %d", len(side))
	}
}

// waitDrawingLoadWaiters blocks until the in-flight load of key has exactly want parked callers. It is a
// condition wait on the hub's load condition variable. A 5 s watchdog fails the test instead of hanging.
func waitDrawingLoadWaiters(t *testing.T, h *drawingSyncHub, key string, want int) {
	t.Helper()
	var timedOut bool
	timer := time.AfterFunc(5*time.Second, func() {
		h.mu.Lock()
		timedOut = true
		h.loadCondLocked().Broadcast()
		h.mu.Unlock()
	})
	defer timer.Stop()
	h.mu.Lock()
	defer h.mu.Unlock()
	for {
		if call := h.loading[key]; call != nil && call.waiters == want {
			return
		}
		if timedOut {
			t.Fatalf("load of %s never reached %d parked callers", key, want)
		}
		h.loadCondLocked().Wait()
	}
}

func TestDrawingSyncSlowAccountLoadDoesNotBlockOtherAccounts(t *testing.T) {
	storageDir := t.TempDir()
	hub := newDrawingSyncHub(storageDir)
	slowFile := hub.accountFilePath("test-broker", 200010)
	release := make(chan struct{})
	var releaseOnce sync.Once
	releaseSlow := func() { releaseOnce.Do(func() { close(release) }) }
	defer releaseSlow()
	slowStarted := make(chan struct{})
	var slowReads atomic.Int32
	hub.readFileFn = func(p string) ([]byte, error) {
		if p == slowFile {
			if slowReads.Add(1) == 1 {
				close(slowStarted)
			}
			<-release
		}
		return os.ReadFile(p)
	}

	// Two loads of account A: one disk read must serve both.
	slowDone := make(chan int64, 2)
	for i := 0; i < 2; i++ {
		go func() {
			rev, _, _, _, _ := hub.snapshotFor("test-broker", 200010, "", "")
			slowDone <- rev
		}()
	}
	waitDrawingTestChan(t, slowStarted, 5*time.Second, "slow account load never started")
	// Hold the read open until the second caller is parked on the in-flight load. Only then does the
	// single-read assertion below prove singleflight, rather than a lucky ordering.
	waitDrawingLoadWaiters(t, hub, normalizeDrawingAccountKey("test-broker", 200010), 1)

	// Account B must be served while the load of account A is still held open.
	otherDone := make(chan int64, 1)
	go func() {
		rev, _, _, _, _ := hub.snapshotFor("test-broker", 200011, "", "")
		otherDone <- rev
	}()
	select {
	case rev := <-otherDone:
		if rev != 0 {
			t.Fatalf("account B revision: want 0, got %d", rev)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("account B was blocked behind a slow disk load of account A")
	}

	releaseSlow()
	for i := 0; i < 2; i++ {
		select {
		case rev := <-slowDone:
			if rev != 0 {
				t.Fatalf("account A revision: want 0, got %d", rev)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("slow account load never completed")
		}
	}
	if n := slowReads.Load(); n != 1 {
		t.Fatalf("concurrent loads of one account must share one disk read, got %d", n)
	}
}

func TestDrawingSyncBroadcastRevisionOrderPerAccount(t *testing.T) {
	// In-memory hub: ordering does not depend on disk, and this keeps the stress run fast.
	hub := newDrawingSyncHub("")
	auth := drawingTestAuth("test-broker", 200010, "writer")
	const writers, perWriter = 8, 60
	// Every iteration queues exactly five frames: upsert, delete, visibility, clear and a snapshot.
	// Each mutation bumps the revision once and every snapshot is queued in between.
	const framesPerIteration = 5
	const total = writers * perWriter * framesPerIteration

	sub := newDrawingWSSub(auth.AccountKey, "reader")
	// Capacity above the frame count, so drop-oldest never fires and every frame is observed.
	sub.sendCh = make(chan []byte, total+8)
	hub.registerSub(sub)

	var wg sync.WaitGroup
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < perWriter; i++ {
				id := fmt.Sprintf("w%d-%d", w, i)
				if _, _, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", drawingTestProps(id)); err != nil {
					t.Errorf("upsertDrawing(%s): %v", id, err)
					return
				}
				if deleted, _, err := hub.deleteDrawing(auth, id); err != nil || !deleted {
					t.Errorf("deleteDrawing(%s): deleted=%v err=%v", id, deleted, err)
					return
				}
				if _, _, err := hub.setVisibility(auth, "EURUSD", "M1", i%2 == 0); err != nil {
					t.Errorf("setVisibility: %v", err)
					return
				}
				// Clears a timeframe that holds no drawings. The revision still moves and a frame still goes out.
				if _, _, err := hub.clearDrawings(auth, "EURUSD", "M2"); err != nil {
					t.Errorf("clearDrawings: %v", err)
					return
				}
				hub.enqueueSnapshot(sub, auth.BrokerID, auth.AccountLogin)
			}
		}(w)
	}
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("concurrent drawing mutations did not complete")
	}
	defer hub.unregisterSub(sub)

	// Every mutation broadcasts before it returns, and every snapshot is queued before it returns, so all
	// frames are already queued here.
	finalRev, _, _, _ := snapshotForT(t, hub, "test-broker", 200010, "", "")
	var last int64
	snapshots := 0
	for n := 0; n < total; n++ {
		select {
		case payload := <-sub.sendCh:
			var msg struct {
				Type     string `json:"type"`
				Revision int64  `json:"revision"`
			}
			if err := json.Unmarshal(payload, &msg); err != nil {
				t.Fatalf("decode frame %d: %v", n, err)
			}
			if msg.Type == "drawing_snapshot" {
				// A snapshot is captured at the newest committed revision, so it carries the revision of the
				// frame queued just before it. An older snapshot after a newer broadcast is an ordering bug.
				if msg.Revision != last {
					t.Fatalf("snapshot at revision %d arrived after revision %d; a snapshot must never be older than the newest broadcast", msg.Revision, last)
				}
				snapshots++
				continue
			}
			if msg.Revision != last+1 {
				t.Fatalf("subscriber saw revision %d after %d; broadcasts must go out in revision order", msg.Revision, last)
			}
			last = msg.Revision
		default:
			t.Fatalf("expected %d frames, got %d", total, n)
		}
	}
	if snapshots != writers*perWriter {
		t.Fatalf("snapshot frames: want %d, got %d", writers*perWriter, snapshots)
	}
	if last != finalRev {
		t.Fatalf("final frame revision: want %d, got %d", finalRev, last)
	}
	if n := len(sub.sendCh); n != 0 {
		t.Fatalf("%d unexpected frames queued after the expected count", n)
	}
}

// broadcast sends a synthetic event for the subscriber-close stress test.
func (h *drawingSyncHub) broadcast(accountKey string, event any) {
	payload, err := json.Marshal(event)
	if err != nil {
		return
	}
	h.mu.Lock()
	targets := h.subs[accountKey]
	h.mu.Unlock()
	deliverDrawingFrame(targets, payload)
}

func TestDrawingSyncMutationFramePreservesNestedRevisionAndEscapedText(t *testing.T) {
	hub := newDrawingSyncHub("")
	auth := drawingTestAuth("test-broker", 200010, "writer")
	sub := newDrawingWSSub(auth.AccountKey, "reader")
	hub.registerSub(sub)
	defer hub.unregisterSub(sub)

	props := json.RawMessage(`{"id":"quoted","revision":71,"text":"a quote: \"revision\":9223372036854775807","nested":{"revision":99}}`)
	_, rev, err := hub.upsertDrawing(auth, "", "trendline", "EURUSD", "M1", props)
	if err != nil || rev != 1 {
		t.Fatalf("upsert: rev=%d err=%v", rev, err)
	}

	select {
	case payload := <-sub.sendCh:
		var frame struct {
			Revision int64         `json:"revision"`
			Drawing  SyncedDrawing `json:"drawing"`
		}
		if err := json.Unmarshal(payload, &frame); err != nil {
			t.Fatalf("decode upsert: %v", err)
		}
		if frame.Revision != rev || !bytes.Equal(frame.Drawing.Properties, props) {
			t.Fatalf("upsert revision or client properties changed: %s", payload)
		}
	default:
		t.Fatal("upsert did not queue a frame")
	}
}

func TestDrawingSyncSnapshotRechecksRevision(t *testing.T) {
	for _, tc := range []struct {
		name         string
		mutations    int
		wantRechecks int
	}{
		{name: "retry", mutations: 1, wantRechecks: 2},
		{name: "locked fallback", mutations: 3, wantRechecks: 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hub := newDrawingSyncHub("")
			auth := drawingTestAuth("test-broker", 200010, "writer")
			sub := newDrawingWSSub(auth.AccountKey, "reader")
			rechecks := 0
			hub.beforeSnapshotRecheck = func() {
				rechecks++
				if rechecks <= tc.mutations {
					id := fmt.Sprintf("drawing-%d", rechecks)
					if _, _, err := hub.upsertDrawing(auth, id, "trendline", "EURUSD", "M1", nil); err != nil {
						t.Fatalf("upsertDrawing: %v", err)
					}
				}
			}
			hub.enqueueSnapshot(sub, auth.BrokerID, auth.AccountLogin)
			if rechecks != tc.wantRechecks {
				t.Fatalf("snapshot rechecks = %d, want %d", rechecks, tc.wantRechecks)
			}
			select {
			case payload := <-sub.sendCh:
				var frame struct {
					Type     string           `json:"type"`
					Revision int64            `json:"revision"`
					Drawings []*SyncedDrawing `json:"drawings"`
				}
				if err := json.Unmarshal(payload, &frame); err != nil {
					t.Fatalf("decode snapshot: %v", err)
				}
				if frame.Type != "drawing_snapshot" || frame.Revision != int64(tc.mutations) || len(frame.Drawings) != tc.mutations {
					t.Fatalf("snapshot type=%q revision=%d drawings=%d, want snapshot revision=%d drawings=%d",
						frame.Type, frame.Revision, len(frame.Drawings), tc.mutations, tc.mutations)
				}
			default:
				t.Fatal("snapshot was not queued")
			}
		})
	}
}

func TestDrawingSyncDeleteNullDrawingFromDisk(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	auth := drawingTestAuth("test-broker", 200010, "writer")
	writeDrawingTestAccountFile(t, hub, []byte(`{"revision":7,"drawings":{"null-drawing":null}}`))

	deleted, rev, err := hub.deleteDrawing(auth, "null-drawing")
	if deleted || rev != 7 || err != nil {
		t.Fatalf("deleteDrawing = (%t, %d, %v), want (false, 7, nil)", deleted, rev, err)
	}
}

func TestDrawingSyncRetryableFileDescriptorExhaustion(t *testing.T) {
	errnos := []syscall.Errno{syscall.EMFILE, syscall.ENFILE}
	if runtime.GOOS == "windows" {
		errnos = []syscall.Errno{4} // ERROR_TOO_MANY_OPEN_FILES
	}
	for _, errno := range errnos {
		err := &os.PathError{Op: "open", Path: "drawings.json", Err: errno}
		if !isRetryablePersistErr(err) {
			t.Errorf("isRetryablePersistErr(%v) = false, want true", err)
		}
	}
}

func TestDrawingMutationContentionFallsBack(t *testing.T) {
	for _, tc := range []struct {
		name, frameType string
		run             func(*drawingSyncHub, drawingAuthContext) (int64, error)
	}{
		{"upsert", "drawing_upsert", func(h *drawingSyncHub, auth drawingAuthContext) (int64, error) {
			_, rev, err := h.upsertDrawing(auth, "drawing", "trendline", "EURUSD", "M1", nil)
			return rev, err
		}},
		{"delete", "drawing_delete", func(h *drawingSyncHub, auth drawingAuthContext) (int64, error) {
			_, rev, err := h.deleteDrawing(auth, "drawing")
			return rev, err
		}},
		{"visibility", "drawing_visibility", func(h *drawingSyncHub, auth drawingAuthContext) (int64, error) {
			rev, _, err := h.setVisibility(auth, "EURUSD", "M1", true)
			return rev, err
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hub := newDrawingSyncHub("")
			auth := drawingTestAuth("test-broker", 200010, "writer")
			if _, rev, err := hub.upsertDrawing(auth, "drawing", "trendline", "EURUSD", "M1", nil); err != nil || rev != 1 {
				t.Fatalf("seed: revision=%d err=%v", rev, err)
			}
			if _, rev, err := hub.upsertDrawing(auth, "other", "trendline", "OTHER", "M1", nil); err != nil || rev != 2 {
				t.Fatalf("seed competing drawing: revision=%d err=%v", rev, err)
			}
			sub := newDrawingWSSub(auth.AccountKey, "reader")
			hub.registerSub(sub)
			defer hub.unregisterSub(sub)

			rechecks := 0
			hub.beforeMutationRecheck = func() {
				rechecks++
				if rechecks > 3 {
					t.Fatal("mutation exceeded three optimistic preparations")
				}
				st := hub.getOrCreatePersistState(auth.AccountKey)
				if !st.mutationMu.TryLock() {
					t.Fatal("optimistic preparation held mutationMu")
				}
				st.mutationMu.Unlock()
				if !st.broadcastMu.TryLock() {
					t.Fatal("optimistic preparation held broadcastMu")
				}
				st.broadcastMu.Unlock()
				if !hub.mu.TryLock() {
					t.Fatal("optimistic preparation held the hub lock")
				}
				hub.mu.Unlock()
				// This same-account commit invalidates the prepared revision before its lock.
				wantDeleted := 0
				if rechecks == 1 {
					wantDeleted = 1
				}
				if n, rev, err := hub.clearDrawings(auth, "OTHER", ""); err != nil || n != wantDeleted || rev != int64(rechecks+2) {
					t.Fatalf("competing clear: deleted=%d revision=%d err=%v", n, rev, err)
				}
			}
			if rev, err := tc.run(hub, auth); err != nil || rev != 6 || rechecks != 3 {
				t.Fatalf("mutation: revision=%d rechecks=%d err=%v", rev, rechecks, err)
			}
			for rev := int64(3); rev <= 6; rev++ {
				wantType := "drawings_clear"
				if rev == 6 {
					wantType = tc.frameType
				}
				select {
				case payload := <-sub.sendCh:
					var frame drawingMutationFrame
					if err := json.Unmarshal(payload, &frame); err != nil || frame.Revision != rev || frame.Type != wantType {
						t.Fatalf("frame = %s, want %s revision %d (decode err=%v)", payload, wantType, rev, err)
					}
				default:
					t.Fatalf("missing frame for revision %d", rev)
				}
			}
			if n := len(sub.sendCh); n != 0 {
				t.Fatalf("unexpected additional broadcasts: %d", n)
			}
			_, doc := hub.drawingMutationBase(auth.AccountKey)
			if doc.Drawings["other"] != nil {
				t.Fatal("fallback resurrected the drawing removed by a competing commit")
			}
			if (doc.Drawings["drawing"] == nil) != (tc.name == "delete") || doc.DrawingsHidden["*"] != (tc.name == "visibility") {
				t.Fatalf("final state disagrees with %s mutation", tc.name)
			}
		})
	}
}

func TestDrawingRevisionBoundarySurvivesRestart(t *testing.T) {
	const broker = "test-broker"
	const login = 200010
	const path = "/api/fix/drawings"
	srv, storageDir := newTestDrawingServer(t, broker)
	token := makeTestDrawingJWT(broker, login, time.Hour)
	request := func(method, body string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, req)
		return rec
	}
	var saved AccountDrawingsDocument
	if err := json.Unmarshal(savedDrawingTestDocument(t), &saved); err != nil {
		t.Fatal(err)
	}
	saved.Revision = math.MaxInt64 - 2
	raw, err := json.Marshal(saved)
	if err != nil {
		t.Fatal(err)
	}
	writeDrawingTestAccountFile(t, srv.drawingHub, raw)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	body := `{"id":"boundary","type":"trendline","symbol":"EURUSD","timeframe":"M1"}`
	for _, wantRev := range []int64{math.MaxInt64 - 1, math.MaxInt64} {
		rec := request(http.MethodPost, body)
		var write struct {
			Revision int64 `json:"revision"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &write); err != nil || rec.Code != http.StatusOK || write.Revision != wantRev {
			t.Fatalf("POST at revision %d = %d %s (decode err=%v)", wantRev, rec.Code, rec.Body, err)
		}
		if err := srv.drawingHub.waitForPersisted(ctx, broker, login); err != nil {
			t.Fatalf("persist revision %d: %v", wantRev, err)
		}
		reloaded := newDrawingSyncHub(storageDir)
		reloaded.verifyTokenFn = srv.drawingHub.verifyTokenFn
		srv.drawingHub = reloaded

		rec = request(http.MethodGet, "")
		var read struct {
			Revision int64           `json:"revision"`
			Drawings []SyncedDrawing `json:"drawings"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &read); err != nil || rec.Code != http.StatusOK || read.Revision != wantRev {
			t.Fatalf("GET after restart at revision %d = %d %s (decode err=%v)", wantRev, rec.Code, rec.Body, err)
		}
		if len(read.Drawings) != 2 || read.Drawings[0].ID != "d1" || read.Drawings[1].ID != "boundary" {
			t.Fatalf("GET after restart at revision %d returned drawings %+v", wantRev, read.Drawings)
		}
	}

	before := request(http.MethodGet, "")
	rec := request(http.MethodPost, body)
	var refusal struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &refusal); err != nil || rec.Code != http.StatusBadRequest || refusal.Error != errDrawingRevisionExhausted.Error() {
		t.Fatalf("POST beyond maximum revision = %d %s (decode err=%v)", rec.Code, rec.Body, err)
	}
	if after := request(http.MethodGet, ""); after.Code != http.StatusOK || after.Body.String() != before.Body.String() {
		t.Fatalf("GET after refused POST = %d %s, want %d %s", after.Code, after.Body, before.Code, before.Body)
	}
}

func TestDrawingRevisionExhaustion(t *testing.T) {
	for _, tc := range []struct {
		name   string
		onLoad bool
	}{
		{"loaded maximum", true},
		{"cached maximum", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hub := newDrawingSyncHub(t.TempDir())
			auth := drawingTestAuth("test-broker", 200010, "writer")
			var saved AccountDrawingsDocument
			if err := json.Unmarshal(savedDrawingTestDocument(t), &saved); err != nil {
				t.Fatal(err)
			}
			if tc.onLoad {
				saved.Revision = math.MaxInt64
			}
			raw, err := json.Marshal(saved)
			if err != nil {
				t.Fatal(err)
			}
			fp := writeDrawingTestAccountFile(t, hub, raw)
			st := primeAccountDocT(t, hub, auth.AccountKey, auth.BrokerID, auth.AccountLogin)
			if !tc.onLoad {
				// Exercise the increment guard for a document already in memory.
				doc := lockAccountDocT(t, hub, auth.AccountKey, auth.BrokerID, auth.AccountLogin)
				doc.Revision = math.MaxInt64
				hub.mu.Unlock()
			}
			_, prior := hub.drawingMutationBase(auth.AccountKey)
			before := cloneAccountDocument(&prior)
			sub := newDrawingWSSub(auth.AccountKey, "reader")
			hub.registerSub(sub)
			defer hub.unregisterSub(sub)

			_, _, upsertErr := hub.upsertDrawing(auth, "d2", "trendline", "EURUSD", "M1", nil)
			_, _, deleteErr := hub.deleteDrawing(auth, "d1")
			_, _, clearErr := hub.clearDrawings(auth, "", "")
			_, _, visibilityErr := hub.setVisibility(auth, "EURUSD", "M1", true)
			for _, result := range []struct {
				name string
				err  error
			}{{"upsert", upsertErr}, {"delete", deleteErr}, {"clear", clearErr}, {"visibility", visibilityErr}} {
				if !errors.Is(result.err, errDrawingRevisionExhausted) {
					t.Errorf("%s error = %v, want %v", result.name, result.err, errDrawingRevisionExhausted)
				}
			}
			_, after := hub.drawingMutationBase(auth.AccountKey)
			if before.Revision != math.MaxInt64 || !reflect.DeepEqual(before, after) {
				t.Error("exhausted mutation changed the cached document")
			}
			st.mu.Lock()
			enqueued := st.pending != nil || st.writing || st.highestSeen != saved.Revision
			st.mu.Unlock()
			if enqueued {
				t.Error("exhausted mutation enqueued persistence")
			}
			if n := len(sub.sendCh); n != 0 {
				t.Errorf("exhausted mutations broadcast %d frames", n)
			}
			if retained, err := os.ReadFile(fp); err != nil || !bytes.Equal(retained, raw) {
				t.Fatalf("saved file changed: err=%v", err)
			}
		})
	}
}

func TestDrawingQuarantineReservationRetriesDescriptorExhaustion(t *testing.T) {
	hub := newDrawingSyncHub(t.TempDir())
	auth := drawingTestAuth("test-broker", 200010, "writer")
	raw := []byte("{\n\"drawings\":")
	fp := writeDrawingTestAccountFile(t, hub, raw)
	var paths []string
	hub.openQuarantineFn = func(path string, flags int, mode os.FileMode) (*os.File, error) {
		paths = append(paths, path)
		if len(paths) == 1 {
			err := syscall.EMFILE
			if runtime.GOOS == "windows" {
				err = syscall.Errno(4)
			}
			return nil, &os.PathError{Op: "open", Path: path, Err: err}
		}
		return os.OpenFile(path, flags, mode)
	}
	primeAccountDocT(t, hub, auth.AccountKey, auth.BrokerID, auth.AccountLogin)
	if len(paths) != 2 || paths[0] != paths[1] {
		t.Fatalf("reservation: attempts=%d", len(paths))
	}
	if _, err := os.Stat(fp); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("source must leave the live path: %v", err)
	}
	if retained, err := os.ReadFile(paths[1]); err != nil || !bytes.Equal(retained, raw) {
		t.Fatalf("quarantined file did not preserve source bytes: err=%v", err)
	}
}

func TestDrawingSubscriberSlicesAndBroadcastBuffer(t *testing.T) {
	hub := newDrawingSyncHub("")
	auth := drawingTestAuth("test-broker", 200010, "writer")
	first := newDrawingWSSub(auth.AccountKey, "first")
	second := newDrawingWSSub(auth.AccountKey, "second")
	third := newDrawingWSSub(auth.AccountKey, "third")
	hub.registerSub(first)
	hub.registerSub(second)
	hub.registerSub(second)
	hub.mu.RLock()
	old := hub.subs[auth.AccountKey]
	hub.mu.RUnlock()

	hub.unregisterSub(first)
	hub.registerSub(third)
	defer hub.unregisterSub(second)
	defer hub.unregisterSub(third)
	if len(old) != 2 || old[0] != first || old[1] != second {
		t.Fatal("register or unregister modified a published slice")
	}
	if _, _, err := hub.upsertDrawing(auth, "drawing", "trendline", "EURUSD", "M1", nil); err != nil {
		t.Fatal(err)
	}
	if len(first.sendCh) != 0 || len(second.sendCh) != 1 || len(third.sendCh) != 1 {
		t.Fatal("broadcast did not reach exactly the current subscribers")
	}
	left, right := <-second.sendCh, <-third.sendCh
	if len(left) == 0 || len(right) == 0 || &left[0] != &right[0] {
		t.Fatal("broadcast did not share one encoded buffer")
	}
}

func TestDrawingAuthTokenCacheScopedPerBroker(t *testing.T) {
	srv, _ := newTestDrawingServer(t, "broker-a")
	hub := srv.ensureDrawingHub()
	linkA := srv.ensureLink("broker-a", "Broker A", "127.0.0.1:1")
	linkB := srv.ensureLink("broker-b", "Broker B", "127.0.0.1:1")

	var mu sync.Mutex
	var verifyCalls []string
	hub.verifyTokenFn = func(_ context.Context, link *brokerLink, _ string, _ drawingTokenClaims) error {
		id := ""
		if link != nil {
			id = link.id
		}
		mu.Lock()
		verifyCalls = append(verifyCalls, id)
		mu.Unlock()
		if id == "broker-b" {
			return errors.New("token rejected by broker-b")
		}
		return nil
	}

	// Token without an embedded broker_id claim so authorization delegates broker verification to the target link.
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	payloadBytes, _ := json.Marshal(map[string]any{
		"account_login": 200010,
		"exp":           time.Now().Add(time.Hour).Unix(),
	})
	tok := hdr + "." + base64.RawURLEncoding.EncodeToString(payloadBytes) + ".test-sig"

	if auth, status, err := srv.resolveDrawingAuth(nil, linkA, tok); err != nil || status != http.StatusOK || auth.BrokerID != "broker-a" {
		t.Fatalf("broker-a initial auth failed: status=%d auth=%+v err=%v", status, auth, err)
	}
	if auth, status, err := srv.resolveDrawingAuth(nil, linkA, tok); err != nil || status != http.StatusOK || auth.BrokerID != "broker-a" {
		t.Fatalf("broker-a cached auth failed: status=%d auth=%+v err=%v", status, auth, err)
	}
	if auth, status, err := srv.resolveDrawingAuth(nil, linkB, tok); err == nil || status != http.StatusUnauthorized {
		t.Fatalf("expected broker-b auth rejection without reusing broker-a token cache, got status=%d auth=%+v err=%v", status, auth, err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(verifyCalls) != 2 || verifyCalls[0] != "broker-a" || verifyCalls[1] != "broker-b" {
		t.Fatalf("unexpected verifyTokenFn call sequence: %v (want [broker-a broker-b])", verifyCalls)
	}
}

func TestDrawingSyncVerifyTokenSingleflight(t *testing.T) {
	t.Run("parallel_http_and_ws_coalesce_into_single_rpc", func(t *testing.T) {
		srv, _ := newTestDrawingServer(t, "test-broker")
		hub := srv.ensureDrawingHub()

		entered := make(chan struct{})
		release := make(chan struct{})
		var enteredOnce sync.Once
		var calls atomic.Int32
		hub.verifyTokenFn = func(ctx context.Context, _ *brokerLink, _ string, _ drawingTokenClaims) error {
			calls.Add(1)
			enteredOnce.Do(func() { close(entered) })
			<-release
			return nil
		}

		ts := httptest.NewServer(http.HandlerFunc(srv.serveHTTP))
		defer ts.Close()

		tok := makeTestDrawingJWT("test-broker", 200010, time.Hour)
		const httpCallers = 6
		const wsCallers = 4
		const totalCallers = httpCallers + wsCallers

		errCh := make(chan error, totalCallers)
		var wg sync.WaitGroup
		for i := 0; i < httpCallers; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				path := "/api/fix/drawings?symbol=EURUSD&timeframe=M1"
				if idx%2 == 1 {
					path = "/api/fix/drawings/visibility?symbol=EURUSD&timeframe=M1"
				}
				req, err := http.NewRequest(http.MethodGet, ts.URL+path, nil)
				if err != nil {
					errCh <- err
					return
				}
				req.Header.Set("Authorization", "Bearer "+tok)
				resp, err := http.DefaultClient.Do(req)
				if err != nil {
					errCh <- err
					return
				}
				resp.Body.Close()
				if resp.StatusCode != http.StatusOK {
					errCh <- fmt.Errorf("http caller %d status=%d, want 200", idx, resp.StatusCode)
				}
			}(i)
		}
		wsBase := "ws" + strings.TrimPrefix(ts.URL, "http") + "/__rtx5_drawing_ws"
		for i := 0; i < wsCallers; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				conn, _, err := websocket.DefaultDialer.Dial(fmt.Sprintf("%s?token=%s&clientId=sf-%d", wsBase, tok, idx), nil)
				if err != nil {
					errCh <- fmt.Errorf("ws caller %d dial: %w", idx, err)
					return
				}
				defer conn.Close()
				_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
				var snap map[string]any
				if err := conn.ReadJSON(&snap); err != nil || snap["type"] != "drawing_snapshot" {
					errCh <- fmt.Errorf("ws caller %d snapshot err=%v frame=%v", idx, err, snap)
				}
			}(i)
		}

		waitDrawingTestChan(t, entered, 5*time.Second, "verifyTokenFn never entered")
		// Give parallel callers a moment to park on the in-flight singleflight call before releasing.
		time.Sleep(40 * time.Millisecond)
		close(release)

		wg.Wait()
		close(errCh)
		for err := range errCh {
			t.Fatal(err)
		}
		if got := calls.Load(); got != 1 {
			t.Fatalf("parallel page-load HTTP+WS verifyToken calls = %d, want 1", got)
		}

		// Subsequent call hits the verified token cache with 0 additional RPCs.
		status, _ := doDrawingTestRequest(t, http.MethodGet, ts.URL+"/api/fix/drawings?symbol=EURUSD", tok, "")
		if status != http.StatusOK {
			t.Fatalf("post-singleflight cached GET status=%d, want 200", status)
		}
		if got := calls.Load(); got != 1 {
			t.Fatalf("cached follow-up triggered extra verifyToken call: got %d, want 1", got)
		}
	})

	t.Run("error_propagates_to_waiters_without_caching", func(t *testing.T) {
		hub := newDrawingSyncHub("")
		entered := make(chan struct{})
		release := make(chan struct{})
		var enteredOnce sync.Once
		var calls atomic.Int32
		wantErr := errors.New("token rejected by broker gateway")
		hub.verifyTokenFn = func(context.Context, *brokerLink, string, drawingTokenClaims) error {
			n := calls.Add(1)
			if n == 1 {
				enteredOnce.Do(func() { close(entered) })
				<-release
			}
			return wantErr
		}

		claims := drawingTokenClaims{BrokerID: "test-broker", AccountLogin: 200010, ExpiresAt: time.Now().Add(time.Hour).Unix()}
		const callers = 8
		errs := make(chan error, callers)
		for i := 0; i < callers; i++ {
			go func() {
				errs <- hub.verifyToken(context.Background(), nil, "test-broker", "bad-jwt-token", claims)
			}()
		}
		waitDrawingTestChan(t, entered, 5*time.Second, "verifyTokenFn never entered")
		time.Sleep(25 * time.Millisecond)
		close(release)

		for i := 0; i < callers; i++ {
			if err := <-errs; !errors.Is(err, wantErr) {
				t.Fatalf("caller %d err = %v, want %v", i, err, wantErr)
			}
		}
		if got := calls.Load(); got != 1 {
			t.Fatalf("coalesced failed verification calls = %d, want 1", got)
		}

		// Next call must retry upstream rather than serving cached error.
		if err := hub.verifyToken(context.Background(), nil, "test-broker", "bad-jwt-token", claims); !errors.Is(err, wantErr) {
			t.Fatalf("retry err = %v, want %v", err, wantErr)
		}
		if got := calls.Load(); got != 2 {
			t.Fatalf("retry after failure calls = %d, want 2", got)
		}
	})

	t.Run("waiter_and_leader_cancellation_isolation", func(t *testing.T) {
		hub := newDrawingSyncHub("")
		entered := make(chan struct{})
		release := make(chan struct{})
		var leaderSawCanceled atomic.Bool
		var calls atomic.Int32
		hub.verifyTokenFn = func(ctx context.Context, _ *brokerLink, _ string, _ drawingTokenClaims) error {
			calls.Add(1)
			close(entered)
			<-release
			if ctx.Err() != nil {
				leaderSawCanceled.Store(true)
			}
			return nil
		}

		claims := drawingTokenClaims{BrokerID: "test-broker", AccountLogin: 200010, ExpiresAt: time.Now().Add(time.Hour).Unix()}
		leaderCtx, cancelLeader := context.WithCancel(context.Background())
		waiter1Ctx, cancelWaiter1 := context.WithCancel(context.Background())
		defer cancelLeader()
		defer cancelWaiter1()

		leaderErr := make(chan error, 1)
		go func() {
			leaderErr <- hub.verifyToken(leaderCtx, nil, "test-broker", "cancel-iso-tok", claims)
		}()
		waitDrawingTestChan(t, entered, 5*time.Second, "leader never entered verifyTokenFn")

		waiter1Err := make(chan error, 1)
		waiter2Err := make(chan error, 1)
		go func() {
			waiter1Err <- hub.verifyToken(waiter1Ctx, nil, "test-broker", "cancel-iso-tok", claims)
		}()
		go func() {
			waiter2Err <- hub.verifyToken(context.Background(), nil, "test-broker", "cancel-iso-tok", claims)
		}()
		time.Sleep(25 * time.Millisecond)

		// Cancelling waiter1 wakes only waiter1 with context.Canceled.
		cancelWaiter1()
		select {
		case err := <-waiter1Err:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("cancelled waiter1 err = %v, want context.Canceled", err)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("cancelled waiter1 did not unblock")
		}

		// Cancelling leaderCtx must not cancel the detached upstream RPC or break waiter2.
		cancelLeader()
		close(release)

		if err := <-leaderErr; err != nil {
			t.Fatalf("leader err = %v, want nil", err)
		}
		if err := <-waiter2Err; err != nil {
			t.Fatalf("waiter2 err = %v, want nil", err)
		}
		if leaderSawCanceled.Load() {
			t.Fatal("detached upstream RPC observed leader context cancellation")
		}
		if got := calls.Load(); got != 1 {
			t.Fatalf("calls = %d, want 1", got)
		}
	})

	t.Run("leader_panic_does_not_wedge_or_authenticate_waiters", func(t *testing.T) {
		hub := newDrawingSyncHub("")
		entered := make(chan struct{})
		release := make(chan struct{})
		var calls atomic.Int32
		hub.verifyTokenFn = func(context.Context, *brokerLink, string, drawingTokenClaims) error {
			if calls.Add(1) == 1 {
				close(entered)
				<-release
				panic("simulated upstream verify panic")
			}
			return nil
		}

		claims := drawingTokenClaims{BrokerID: "test-broker", AccountLogin: 200010, ExpiresAt: time.Now().Add(time.Hour).Unix()}
		recovered := make(chan any, 1)
		go func() {
			defer func() { recovered <- recover() }()
			_ = hub.verifyToken(context.Background(), nil, "test-broker", "panic-tok", claims)
		}()
		waitDrawingTestChan(t, entered, 5*time.Second, "leader never entered")

		waiterErr := make(chan error, 1)
		go func() {
			waiterErr <- hub.verifyToken(context.Background(), nil, "test-broker", "panic-tok", claims)
		}()
		time.Sleep(25 * time.Millisecond)
		close(release)

		select {
		case r := <-recovered:
			if r == nil {
				t.Fatal("leader panic must propagate")
			}
		case <-time.After(3 * time.Second):
			t.Fatal("leader did not finish after panic")
		}
		select {
		case err := <-waiterErr:
			if err == nil {
				t.Fatal("waiter must receive an error when leader panics, never nil authentication")
			}
		case <-time.After(3 * time.Second):
			t.Fatal("waiter wedged after leader panic")
		}
		if err := hub.verifyToken(context.Background(), nil, "test-broker", "panic-tok", claims); err != nil {
			t.Fatalf("subsequent verification after panic must succeed, got %v", err)
		}
		if got := calls.Load(); got != 2 {
			t.Fatalf("calls = %d, want 2", got)
		}
	})
}

func TestDrawingSyncSafeSegmentAndMutationFrameEncodingParity(t *testing.T) {
	// Verify zero-alloc ASCII safeStorageSegment matches drawingSafeSegmentRe byte-for-byte.
	inputs := []string{
		"", "   ", "test-broker", "Alpha/Beta", "///foo///", "._a--b_.",
		"UPPER_123", "broker\tname\n", "a.b_c-d", "---", "...", "café/日本語",
		strings.Repeat("Broker/Name-123 ", 8),
	}
	for _, in := range inputs {
		want := strings.Trim(drawingSafeSegmentRe.ReplaceAllString(strings.ToLower(strings.TrimSpace(in)), "_"), "._-")
		if want == "" {
			want = "default"
		}
		if got := safeStorageSegment(in); got != want {
			t.Fatalf("safeStorageSegment(%q) = %q, want %q", in, got, want)
		}
	}

	auth := drawingTestAuth(`broker"<\n>&`, 200010, "client\u2028\u2029\"1")
	sym := "EURUSD"
	tf := "M1"
	drwID := "drw-1"
	clientDrwID := "client-drw-1"
	hidden := true
	frames := []drawingMutationFrame{
		{
			Type: "drawing_upsert",
			Drawing: &SyncedDrawing{
				ID:         "d1",
				Type:       "text",
				Symbol:     "EURUSD",
				Timeframe:  "M1",
				UserID:     "200010",
				Properties: json.RawMessage(`{"id":"d1","label":"a < b & c > d","spaces": "yes"}`),
				CreatedAt:  "2026-12-01T00:00:00Z",
				UpdatedAt:  "2026-12-01T00:00:01Z",
			},
		},
		{
			Type: "drawing_upsert",
			Drawing: &SyncedDrawing{
				ID:         "d2",
				Type:       "hline",
				Symbol:     "EURUSD",
				UserID:     "200010",
				Properties: json.RawMessage(`{"id":"d2","price":1.095,"text":"quote \"revision\":99"}`),
				CreatedAt:  "2026-12-01T00:00:00Z",
				UpdatedAt:  "2026-12-01T00:00:01Z",
			},
		},
		{
			Type:            "drawing_delete",
			DrawingID:       &drwID,
			ClientDrawingID: &clientDrwID,
			Symbol:          &sym,
			Timeframe:       &tf,
		},
		{
			Type:      "drawings_clear",
			Symbol:    &sym,
			Timeframe: &tf,
		},
		{
			Type:           "drawing_visibility",
			Symbol:         &sym,
			Timeframe:      &tf,
			AccountWide:    true,
			DrawingsHidden: &hidden,
			HiddenMap:      map[string]bool{"*": true, "EURUSD::M1": true, "GBPUSD::H1": false},
		},
	}

	for i, f := range frames {
		prefix, err := f.encode(auth)
		if err != nil {
			t.Fatalf("frame %d encode: %v", i, err)
		}
		got := append(strconv.AppendInt(prefix, 42, 10), '}')
		ref := f
		ref.BrokerID = auth.BrokerID
		ref.AccountLogin = auth.AccountLogin
		ref.OriginClientID = auth.ClientID
		ref.Revision = 42
		want, err := json.Marshal(ref)
		if err != nil {
			t.Fatalf("frame %d json.Marshal: %v", i, err)
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("frame %d parity mismatch:\ngot:  %s\nwant: %s", i, got, want)
		}
	}

	// Invalid Properties JSON must still return an error.
	badFrame := drawingMutationFrame{
		Type: "drawing_upsert",
		Drawing: &SyncedDrawing{
			ID:         "bad",
			Type:       "hline",
			Symbol:     "EURUSD",
			UserID:     "200010",
			Properties: json.RawMessage(`{invalid`),
		},
	}
	if _, err := badFrame.encode(auth); err == nil {
		t.Fatal("expected error encoding invalid json.RawMessage properties")
	}
}

func BenchmarkDrawingMutationBroadcast(b *testing.B) {
	for _, count := range []int{1, 64} {
		b.Run(fmt.Sprintf("subscribers-%d", count), func(b *testing.B) {
			hub := newDrawingSyncHub("")
			auth := drawingTestAuth("test-broker", 200010, "writer")
			primeAccountDocT(b, hub, auth.AccountKey, auth.BrokerID, auth.AccountLogin)
			for range count {
				hub.registerSub(newDrawingWSSub(auth.AccountKey, "reader"))
			}
			properties := json.RawMessage(`{"id":"drawing","points":[1,2]}`)
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				if _, _, err := hub.upsertDrawing(auth, "drawing", "trendline", "EURUSD", "M1", properties); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// snapshotForT is the happy-path snapshot helper. It fails the test when the account cannot be loaded.
func snapshotForT(t testing.TB, h *drawingSyncHub, brokerID string, accountLogin int64, symbol, timeframe string) (int64, []*SyncedDrawing, bool, map[string]bool) {
	t.Helper()
	rev, list, hidden, hiddenMap, err := h.snapshotFor(brokerID, accountLogin, symbol, timeframe)
	if err != nil {
		t.Fatalf("snapshotFor(%s, %d): %v", brokerID, accountLogin, err)
	}
	return rev, list, hidden, hiddenMap
}

// primeAccountDocT primes the cache for an account and fails the test when the load fails.
func primeAccountDocT(t testing.TB, h *drawingSyncHub, key, brokerID string, accountLogin int64) *accountPersistState {
	t.Helper()
	st, err := h.primeAccountDoc(key, brokerID, accountLogin)
	if err != nil {
		t.Fatalf("primeAccountDoc(%s): %v", key, err)
	}
	return st
}

// lockAccountDocT returns the cached account document with h.mu held, and fails the test when the load fails.
func lockAccountDocT(t testing.TB, h *drawingSyncHub, key, brokerID string, accountLogin int64) *AccountDrawingsDocument {
	t.Helper()
	doc, err := h.lockAccountDoc(key, brokerID, accountLogin)
	if err != nil {
		t.Fatalf("lockAccountDoc(%s): %v", key, err)
	}
	return doc
}
