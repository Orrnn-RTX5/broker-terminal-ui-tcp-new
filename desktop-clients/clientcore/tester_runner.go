package clientcore

import (
	"context"
	"errors"
	"fmt"
	"io"
	"runtime"
	"sync"
	"sync/atomic"
	"time"
)

const testerRunnerStreamBufBytes = 64 * 1024

var (
	ErrTesterRunnerNoTasks = errors.New("no backtest pass tasks provided")
	ErrTesterRunNotFound   = errors.New("tester run not found")
)

// TesterProgressPhase describes the lifecycle stage of a TesterNativePool execution.
type TesterProgressPhase string

const (
	TesterPhaseQueued    TesterProgressPhase = "queued"
	TesterPhaseStreaming TesterProgressPhase = "streaming"
	TesterPhaseRunning   TesterProgressPhase = "running"
	TesterPhaseCompleted TesterProgressPhase = "completed"
	TesterPhaseCancelled TesterProgressPhase = "cancelled"
)

// TesterRunnerConfig configures the native Go parallel Strategy Tester worker pool.
type TesterRunnerConfig struct {
	// Workers sets the maximum concurrent worker goroutines.
	// When <= 0, DefaultTesterWorkers() (runtime.NumCPU()) is used.
	Workers int
	// Cache optionally attaches the local %LOCALAPPDATA%\RTX5\TesterCache
	// for streaming compiled daily tick / M1 chunks inside worker passes.
	Cache *TesterDiskCache
}

// TesterPassTask defines one independent backtest or optimization pass unit.
type TesterPassTask struct {
	PassID    string
	Index     int
	Symbol    string
	Timeframe string
	ChunkKeys []string
	Params    map[string]float64
	Payload   any
}

// TesterPassResult holds the output of a single completed or failed pass.
type TesterPassResult struct {
	PassID         string
	Index          int
	Symbol         string
	NetProfitCents int64
	MaxDrawdownPct float64
	ProfitFactor   float64
	SharpeRatio    float64
	TradesCount    int
	BarsProcessed  int64
	TicksProcessed int64
	BytesStreamed  int64
	Duration       time.Duration
	Metrics        map[string]float64
	Err            error
}

// TesterProgressEvent is delivered sequentially to TesterProgressFunc as chunks
// stream and optimization passes finish.
type TesterProgressEvent struct {
	RunID           string
	Phase           TesterProgressPhase
	CompletedTasks  int
	TotalTasks      int
	ActiveWorkers   int
	WorkerCount     int
	CurrentPassID   string
	CurrentChunkKey string
	ChunksCompleted int64
	TotalChunks     int64
	BytesStreamed   int64
	Elapsed         time.Duration
	LatestResult    *TesterPassResult
}

// TesterChunkProgressFunc reports incremental chunk-stream progress from within a worker pass.
type TesterChunkProgressFunc func(chunkKey string, bytesRead int64, itemsProcessed int64)

// TesterPassFunc is the native Go execution hook invoked by TesterNativePool workers.
type TesterPassFunc func(ctx context.Context, task TesterPassTask, reportChunk TesterChunkProgressFunc) (TesterPassResult, error)

// TesterProgressFunc receives serialized progress snapshots across the worker pool.
type TesterProgressFunc func(ev TesterProgressEvent)

// TesterRunHandle represents an asynchronous run launched via StartRun.
type TesterRunHandle struct {
	runID   string
	cancel  context.CancelFunc
	done    chan struct{}
	mu      sync.RWMutex
	results []TesterPassResult
	err     error
	lastEv  TesterProgressEvent
}

// RunID returns the unique identifier for this asynchronous run.
func (h *TesterRunHandle) RunID() string {
	return h.runID
}

// Cancel requests cooperative cancellation of all workers in this run.
func (h *TesterRunHandle) Cancel() {
	if h != nil && h.cancel != nil {
		h.cancel()
	}
}

// Done returns a channel that closes when all workers and progress callbacks finish.
func (h *TesterRunHandle) Done() <-chan struct{} {
	return h.done
}

// Wait blocks until the run completes and returns its ordered results and error.
func (h *TesterRunHandle) Wait() ([]TesterPassResult, error) {
	<-h.done
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]TesterPassResult, len(h.results))
	copy(out, h.results)
	return out, h.err
}

// LastProgress returns the latest progress snapshot recorded for this run.
func (h *TesterRunHandle) LastProgress() TesterProgressEvent {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.lastEv
}

// TesterNativePool executes backtest and parameter-optimization passes across
// runtime.NumCPU() native Go goroutines with cooperative cancellation and
// chunk-stream progress reporting.
type TesterNativePool struct {
	workers  int
	cache    *TesterDiskCache
	mu       sync.RWMutex
	executor TesterPassFunc
	runSeq   atomic.Uint64
	runs     map[string]*TesterRunHandle
}

// DefaultTesterWorkers returns runtime.NumCPU() clamped to at least 1.
func DefaultTesterWorkers() int {
	n := runtime.NumCPU()
	if n < 1 {
		return 1
	}
	return n
}

// NewTesterNativePool creates a bounded native Go backtest worker pool.
func NewTesterNativePool(cfg TesterRunnerConfig) *TesterNativePool {
	workers := cfg.Workers
	if workers <= 0 {
		workers = DefaultTesterWorkers()
	}
	return &TesterNativePool{
		workers: workers,
		cache:   cfg.Cache,
		runs:    make(map[string]*TesterRunHandle),
	}
}

// Workers returns the configured worker goroutine concurrency (runtime.NumCPU() by default).
func (p *TesterNativePool) Workers() int {
	return p.workers
}

// Cache returns the attached local disk cache, or nil if unset.
func (p *TesterNativePool) Cache() *TesterDiskCache {
	return p.cache
}

// SetExecutor registers a default native Go strategy executor hook used when
// Run/StartRun is invoked with a nil fn argument.
func (p *TesterNativePool) SetExecutor(fn TesterPassFunc) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.executor = fn
}

func (p *TesterNativePool) resolveExecutor(fn TesterPassFunc) TesterPassFunc {
	if fn != nil {
		return fn
	}
	p.mu.RLock()
	registered := p.executor
	p.mu.RUnlock()
	if registered != nil {
		return registered
	}
	return p.defaultChunkStreamExecutor
}

func (p *TesterNativePool) defaultChunkStreamExecutor(ctx context.Context, task TesterPassTask, reportChunk TesterChunkProgressFunc) (TesterPassResult, error) {
	res := TesterPassResult{
		PassID: task.PassID,
		Index:  task.Index,
		Symbol: task.Symbol,
	}
	if err := ctx.Err(); err != nil {
		res.Err = err
		return res, err
	}
	if p.cache == nil || len(task.ChunkKeys) == 0 {
		return res, nil
	}

	buf := make([]byte, testerRunnerStreamBufBytes)
	for _, key := range task.ChunkKeys {
		if err := ctx.Err(); err != nil {
			res.Err = err
			return res, err
		}
		bytesRead, err := StreamChunkWithBuffer(ctx, p.cache, key, buf, func(n int64) {
			if reportChunk != nil {
				reportChunk(key, n, 0)
			}
		})
		res.BytesStreamed += bytesRead
		if err != nil {
			res.Err = err
			return res, err
		}
	}
	return res, nil
}

// StreamChunkWithBuffer streams a cached chunk sequentially in bounded buffer slices,
// checking ctx.Err() between reads so RAM stays flat across multi-gigabyte tick datasets.
func StreamChunkWithBuffer(ctx context.Context, cache *TesterDiskCache, key string, buf []byte, onBytes func(bytesRead int64)) (int64, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if cache == nil {
		return 0, errors.New("nil tester disk cache")
	}
	if len(buf) == 0 {
		buf = make([]byte, testerRunnerStreamBufBytes)
	}

	f, err := cache.Open(key)
	if err != nil {
		return 0, err
	}
	defer f.Close()

	var total int64
	for {
		if cerr := ctx.Err(); cerr != nil {
			return total, cerr
		}
		n, rerr := f.Read(buf)
		if n > 0 {
			total += int64(n)
			if onBytes != nil {
				onBytes(int64(n))
			}
		}
		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				return total, nil
			}
			return total, rerr
		}
	}
}

// Run executes all tasks across at most Workers() parallel goroutines, preserving
// input slice ordering in the returned results. If ctx is cancelled, workers abort
// promptly and Run returns partial results alongside ctx.Err().
func (p *TesterNativePool) Run(ctx context.Context, tasks []TesterPassTask, fn TesterPassFunc, onProgress TesterProgressFunc) ([]TesterPassResult, error) {
	runID := fmt.Sprintf("run-%d", p.runSeq.Add(1))
	return p.runWithID(ctx, runID, tasks, fn, onProgress)
}

func (p *TesterNativePool) runWithID(ctx context.Context, runID string, tasks []TesterPassTask, fn TesterPassFunc, onProgress TesterProgressFunc) ([]TesterPassResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if len(tasks) == 0 {
		if onProgress != nil {
			onProgress(TesterProgressEvent{
				RunID:       runID,
				Phase:       TesterPhaseCompleted,
				WorkerCount: p.workers,
			})
		}
		return nil, nil
	}

	execFn := p.resolveExecutor(fn)
	workerCount := p.workers
	if len(tasks) < workerCount {
		workerCount = len(tasks)
	}
	if workerCount < 1 {
		workerCount = 1
	}

	var totalChunks int64
	for i := range tasks {
		totalChunks += int64(len(tasks[i].ChunkKeys))
	}

	startedAt := time.Now()
	results := make([]TesterPassResult, len(tasks))
	for i := range tasks {
		passID := tasks[i].PassID
		if passID == "" {
			passID = fmt.Sprintf("pass-%d", i)
		}
		idx := tasks[i].Index
		if idx == 0 && i > 0 {
			idx = i
		}
		results[i] = TesterPassResult{
			PassID: passID,
			Index:  idx,
			Symbol: tasks[i].Symbol,
		}
	}

	var progressCh chan TesterProgressEvent
	var progressDone chan struct{}
	if onProgress != nil {
		onProgress(TesterProgressEvent{
			RunID:       runID,
			Phase:       TesterPhaseQueued,
			TotalTasks:  len(tasks),
			WorkerCount: workerCount,
			TotalChunks: totalChunks,
		})
		progressCh = make(chan TesterProgressEvent, max(64, workerCount*16))
		progressDone = make(chan struct{})
		go func() {
			defer close(progressDone)
			for ev := range progressCh {
				onProgress(ev)
			}
		}()
	}

	var nextTask atomic.Int64
	var completedTasks atomic.Int64
	var activeWorkers atomic.Int64
	var chunksCompleted atomic.Int64
	var bytesStreamed atomic.Int64

	emitProgress := func(ev TesterProgressEvent) {
		if progressCh == nil {
			return
		}
		select {
		case progressCh <- ev:
		case <-ctx.Done():
		}
	}

	var wg sync.WaitGroup
	wg.Add(workerCount)
	for w := 0; w < workerCount; w++ {
		go func() {
			defer wg.Done()
			for {
				if ctx.Err() != nil {
					return
				}
				idx := int(nextTask.Add(1) - 1)
				if idx >= len(tasks) {
					return
				}

				task := tasks[idx]
				passID := results[idx].PassID
				if task.PassID == "" {
					task.PassID = passID
				}

				activeWorkers.Add(1)
				passStart := time.Now()
				var passBytes atomic.Int64
				var lastChunkKey string
				var chunkMu sync.Mutex

				chunkReporter := func(chunkKey string, bytesRead int64, itemsProcessed int64) {
					var totalB int64
					if bytesRead > 0 {
						passBytes.Add(bytesRead)
						totalB = bytesStreamed.Add(bytesRead)
					} else {
						totalB = bytesStreamed.Load()
					}
					var totalC int64
					if chunkKey != "" {
						chunkMu.Lock()
						changed := chunkKey != lastChunkKey
						if changed {
							lastChunkKey = chunkKey
						}
						chunkMu.Unlock()
						if changed {
							totalC = chunksCompleted.Add(1)
						} else {
							totalC = chunksCompleted.Load()
						}
					} else {
						totalC = chunksCompleted.Load()
					}
					emitProgress(TesterProgressEvent{
						RunID:           runID,
						Phase:           TesterPhaseStreaming,
						CompletedTasks:  int(completedTasks.Load()),
						TotalTasks:      len(tasks),
						ActiveWorkers:   int(activeWorkers.Load()),
						WorkerCount:     workerCount,
						CurrentPassID:   passID,
						CurrentChunkKey: chunkKey,
						ChunksCompleted: totalC,
						TotalChunks:     totalChunks,
						BytesStreamed:   totalB,
						Elapsed:         time.Since(startedAt),
					})
				}

				res, err := execFn(ctx, task, chunkReporter)
				if res.PassID == "" {
					res.PassID = passID
				}
				if res.Index == 0 {
					res.Index = results[idx].Index
				}
				if res.Symbol == "" {
					res.Symbol = task.Symbol
				}
				if res.BytesStreamed == 0 {
					res.BytesStreamed = passBytes.Load()
				}
				if res.Duration == 0 {
					res.Duration = time.Since(passStart)
				}
				if err != nil && res.Err == nil {
					res.Err = err
				}
				results[idx] = res

				doneNow := int(completedTasks.Add(1))
				activeAfter := int(activeWorkers.Add(-1))
				resCopy := res
				emitProgress(TesterProgressEvent{
					RunID:           runID,
					Phase:           TesterPhaseRunning,
					CompletedTasks:  doneNow,
					TotalTasks:      len(tasks),
					ActiveWorkers:   activeAfter,
					WorkerCount:     workerCount,
					CurrentPassID:   passID,
					ChunksCompleted: chunksCompleted.Load(),
					TotalChunks:     totalChunks,
					BytesStreamed:   bytesStreamed.Load(),
					Elapsed:         time.Since(startedAt),
					LatestResult:    &resCopy,
				})
			}
		}()
	}

	wg.Wait()
	if progressCh != nil {
		close(progressCh)
		<-progressDone
		finalPhase := TesterPhaseCompleted
		if ctx.Err() != nil {
			finalPhase = TesterPhaseCancelled
		}
		onProgress(TesterProgressEvent{
			RunID:           runID,
			Phase:           finalPhase,
			CompletedTasks:  int(completedTasks.Load()),
			TotalTasks:      len(tasks),
			ActiveWorkers:   0,
			WorkerCount:     workerCount,
			ChunksCompleted: chunksCompleted.Load(),
			TotalChunks:     totalChunks,
			BytesStreamed:   bytesStreamed.Load(),
			Elapsed:         time.Since(startedAt),
		})
	}

	if err := ctx.Err(); err != nil {
		return results, err
	}
	return results, nil
}

// StartRun launches an asynchronous pool execution tracked by runID so callers
// can inspect live progress or cancel cooperatively via CancelRun(runID).
func (p *TesterNativePool) StartRun(parentCtx context.Context, runID string, tasks []TesterPassTask, fn TesterPassFunc, onProgress TesterProgressFunc) (*TesterRunHandle, error) {
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	if runID == "" {
		runID = fmt.Sprintf("run-%d", p.runSeq.Add(1))
	}
	runCtx, cancel := context.WithCancel(parentCtx)
	handle := &TesterRunHandle{
		runID:  runID,
		cancel: cancel,
		done:   make(chan struct{}),
	}

	p.mu.Lock()
	if _, exists := p.runs[runID]; exists {
		p.mu.Unlock()
		cancel()
		return nil, fmt.Errorf("tester run %q already exists", runID)
	}
	if len(p.runs) >= 64 {
		for id, existing := range p.runs {
			select {
			case <-existing.done:
				delete(p.runs, id)
			default:
			}
			if len(p.runs) < 64 {
				break
			}
		}
	}
	p.runs[runID] = handle
	p.mu.Unlock()

	wrappedProgress := func(ev TesterProgressEvent) {
		handle.mu.Lock()
		handle.lastEv = ev
		handle.mu.Unlock()
		if onProgress != nil {
			onProgress(ev)
		}
	}

	go func() {
		defer close(handle.done)
		defer cancel()
		results, err := p.runWithID(runCtx, runID, tasks, fn, wrappedProgress)
		handle.mu.Lock()
		handle.results = results
		handle.err = err
		handle.mu.Unlock()
	}()

	return handle, nil
}

// GetRun returns an active or completed run handle by runID.
func (p *TesterNativePool) GetRun(runID string) (*TesterRunHandle, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	h, ok := p.runs[runID]
	return h, ok
}

// CancelRun cooperatively cancels the run identified by runID.
func (p *TesterNativePool) CancelRun(runID string) bool {
	p.mu.RLock()
	h, ok := p.runs[runID]
	p.mu.RUnlock()
	if !ok {
		return false
	}
	h.Cancel()
	return true
}

// CancelAll cancels all tracked runs in this pool.
func (p *TesterNativePool) CancelAll() {
	p.mu.RLock()
	handles := make([]*TesterRunHandle, 0, len(p.runs))
	for _, h := range p.runs {
		handles = append(handles, h)
	}
	p.mu.RUnlock()
	for _, h := range handles {
		h.Cancel()
	}
}
