package cache

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"example.com/finance-services/common/session"
	"example.com/finance-services/ledger/internal/domain"
	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

func TestOneProbeAcrossReportAndBudgets(t *testing.T) {
	r := NewRuntime(nil, &Metrics{}, DefaultTimeout, DefaultCooldown, false)
	ctx := context.Background()
	bad := errors.New("timeout")
	if err := r.run(ctx, reportGet, func(context.Context) error { return bad }); err != bad {
		t.Fatal(err)
	}
	var attempts atomic.Int64
	call := func(context.Context) error { attempts.Add(1); return nil }
	if err := r.run(ctx, budgetGet, call); !errors.Is(err, errOpen) || attempts.Load() != 0 {
		t.Fatal(err)
	}
	r.mu.Lock()
	r.until = time.Now().Add(-time.Second)
	r.mu.Unlock()
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		done <- r.run(ctx, budgetGet, func(context.Context) error { close(started); <-release; return redis.Nil })
	}()
	<-started
	for i := 0; i < 32; i++ {
		if err := r.run(ctx, reportSet, call); !errors.Is(err, errOpen) {
			t.Fatal(err)
		}
	}
	close(release)
	if !errors.Is(<-done, redis.Nil) {
		t.Fatal("missing key should close breaker")
	}
	if err := r.run(ctx, reportGet, call); err != nil || attempts.Load() != 1 {
		t.Fatal(err)
	}
	rr := httptest.NewRecorder()
	r.metrics.ServeHTTP(rr, httptest.NewRequest("GET", "/metrics", nil))
	for _, line := range []string{`ledger_redis_errors_total{cache="report",operation="get"} 1`, `ledger_redis_skipped_total{cache="report",operation="set"} 32`, `ledger_redis_operation_duration_seconds_count{cache="report",operation="get"} 2`} {
		if !strings.Contains(rr.Body.String(), line+"\n") {
			t.Fatal(line)
		}
	}
}
func TestCallerCancellationDoesNotTripBreaker(t *testing.T) {
	r := NewRuntime(nil, &Metrics{}, time.Second, time.Second, false)
	ctx, cancel := context.WithCancel(context.Background())
	_ = r.run(ctx, reportGet, func(context.Context) error { cancel(); return context.Canceled })
	if err := r.run(context.Background(), budgetGet, func(context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
}

type countedVersions struct {
	n   int
	ver int64
}

func (v *countedVersions) ReportVersion(context.Context) (int64, error) { v.n++; return v.ver, nil }

func TestBudgetHitUsesNoPostgresInSingleMode(t *testing.T) {
	srv := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: srv.Addr(), MaxRetries: -1})
	defer client.Close()
	rt := NewRuntime(client, &Metrics{}, DefaultTimeout, DefaultCooldown, false)
	src := &budgetListSource{lists: map[int64][]domain.Budget{1: {{Category: "food", Limit: 100}}}}
	v := &countedVersions{ver: 1}
	memo := NewLocalVersions(v)
	r := rt.Budgets(src, memo)
	ctx := session.WithOwner(context.Background(), 1)
	for i := 0; i < 2; i++ {
		if got, err := r.List(ctx); err != nil || got[0].Limit != 100 {
			t.Fatal(got, err)
		}
	}
	if src.reads != 1 || v.n != 1 {
		t.Fatalf("reads=%d versions=%d", src.reads, v.n)
	}
	v.ver++
	memo.Forget(ctx)
	src.lists[1][0].Limit = 150
	if got, err := r.List(ctx); err != nil || got[0].Limit != 150 || v.n != 2 || src.reads != 2 {
		t.Fatal(got, err, v.n, src.reads)
	}
}

type cancelOnList struct {
	domain.BudgetRepository
	cancel context.CancelFunc
}

func (r cancelOnList) List(context.Context) ([]domain.Budget, error) {
	r.cancel()
	return []domain.Budget{{Category: "food", Limit: 1}}, nil
}
func TestReadyBudgetsSurviveCanceledFill(t *testing.T) {
	srv := miniredis.RunT(t)
	client := redis.NewClient(&redis.Options{Addr: srv.Addr(), MaxRetries: -1})
	defer client.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := NewBudgetRepository(cancelOnList{cancel: cancel}, &countedVersions{}, client)
	b, err := r.List(ctx)
	if err != nil || len(b) != 1 {
		t.Fatal(b, err)
	}
}

func TestLateSuccessCannotCloseOpenBreaker(t *testing.T) {
	r := NewRuntime(nil, &Metrics{}, DefaultTimeout, DefaultCooldown, false)
	ctx := context.Background()
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		_ = r.run(ctx, reportGet, func(context.Context) error { close(started); <-release; return nil })
	}()
	<-started
	_ = r.run(ctx, budgetGet, func(context.Context) error { return errors.New("connection lost") })
	close(release)
	<-done
	if _, ok := r.permit(); ok {
		t.Fatal("late success reopened Redis")
	}
}
