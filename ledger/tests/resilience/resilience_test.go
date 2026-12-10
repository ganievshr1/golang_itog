package resilience_test

import (
	"context"
	"database/sql"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/finance-services/common/session"
	"example.com/finance-services/ledger/internal/app"
	"example.com/finance-services/ledger/internal/cache"
	"example.com/finance-services/ledger/internal/domain"
	tc "github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"
)

// The container stays alive while redis-server is stopped, preserving the host
// port. Docker pause/unpause freezes a real server with established connections.
func TestContainersRedisLifecycle(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	container := func(req tc.ContainerRequest) tc.Container {
		c, err := tc.GenericContainer(ctx, tc.GenericContainerRequest{ContainerRequest: req, Started: true})
		if c != nil {
			t.Cleanup(func() {
				cctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				defer cancel()
				if err := c.Terminate(cctx); err != nil {
					t.Error(err)
				}
			})
		}
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	pg := container(tc.ContainerRequest{Image: "postgres:16-alpine", Env: map[string]string{"POSTGRES_PASSWORD": "ephemeral-test"}, ExposedPorts: []string{"5432/tcp"}, WaitingFor: wait.ForListeningPort("5432/tcp")})
	red := container(tc.ContainerRequest{Image: "redis:7-alpine", Cmd: []string{"sh", "-c", "exec tail -f /dev/null"}, ExposedPorts: []string{"6379/tcp"}, WaitingFor: wait.ForExec([]string{"sh", "-c", "true"})})
	host, err := pg.PortEndpoint(ctx, "5432/tcp", "")
	if err != nil {
		t.Fatal(err)
	}
	addr, err := red.PortEndpoint(ctx, "6379/tcp", "")
	if err != nil {
		t.Fatal(err)
	}
	exec := func(cmd ...string) {
		code, _, err := red.Exec(ctx, cmd)
		if err != nil || code != 0 {
			t.Fatalf("%v: exit %d: %v", cmd, code, err)
		}
	}
	cli, err := tc.NewDockerClientWithOpts(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close()
	paused := false
	defer func() {
		if paused {
			_ = cli.ContainerUnpause(context.Background(), red.GetContainerID())
		}
	}()
	lifecycle(t, "postgres://postgres:ephemeral-test@"+host+"/postgres?sslmode=disable", addr,
		func() {
			exec("redis-server", "--daemonize", "yes", "--bind", "0.0.0.0", "--protected-mode", "no", "--save", "", "--appendonly", "no")
		},
		func() { exec("redis-cli", "shutdown", "nosave") },
		func() {
			if err := cli.ContainerPause(ctx, red.GetContainerID()); err != nil {
				t.Fatal(err)
			}
			paused = true
		},
		func() {
			if err := cli.ContainerUnpause(ctx, red.GetContainerID()); err != nil {
				t.Fatal(err)
			}
			paused = false
		})
}

func lifecycle(t *testing.T, dsn, addr string, start, stop, pause, resume func()) {
	t.Helper()
	ctx, cancel := context.WithTimeout(session.WithOwner(context.Background(), 1), 45*time.Second)
	defer cancel()
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Both harnesses provide a disposable, empty database.
	paths, err := filepath.Glob("../../migrations/*.sql")
	if err != nil || len(paths) == 0 {
		t.Fatal(paths, err)
	}
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = db.ExecContext(ctx, strings.Split(string(b), "-- +goose Down")[0]); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = db.ExecContext(ctx, "INSERT INTO finance_users(id,email,password_hash) VALUES(1,'lifecycle@example.test','unused')"); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"DATABASE_URL": dsn, "REDIS_ADDR": addr, "REDIS_DB": "0", "REDIS_PASSWORD": "", "REDIS_TIMEOUT": "250ms", "REDIS_BREAKER_COOLDOWN": "1s", "BUDGET_VERSION_MODE": "single"} {
		t.Setenv(k, v)
	}
	m := &cache.Metrics{}
	svc, closeFn, err := app.NewWithMetrics(ctx, m)
	if err != nil {
		t.Fatal(err)
	}
	defer closeFn()
	stats := func(name string) float64 {
		rr := httptest.NewRecorder()
		m.ServeHTTP(rr, httptest.NewRequest("GET", "/metrics", nil))
		for _, l := range strings.Split(rr.Body.String(), "\n") {
			if val, ok := strings.CutPrefix(l, name+" "); ok {
				var n float64
				if _, err := fmt.Sscan(val, &n); err != nil {
					t.Fatal(err)
				}
				return n
			}
		}
		t.Fatalf("metric missing: %s", name)
		return 0
	}
	getCalls := `ledger_redis_operation_duration_seconds_count{cache="report",operation="get"}`
	hits := `ledger_cache_lookups_total{cache="report",result="hit"}`
	bHits := `ledger_cache_lookups_total{cache="budgets",result="hit"}`
	report := func(want int64) {
		t.Helper()
		r, err := svc.GetReportSummary(ctx, "2026-01-01", "2026-01-31")
		if err != nil || r.Total != want {
			t.Fatal(r, err)
		}
	}
	budgets := func(want int) {
		t.Helper()
		b, err := svc.ListBudgets(ctx)
		if err != nil || len(b) != 1 || b[0].Limit != want {
			t.Fatal(b, err)
		}
	}
	write := func(amount int) {
		_, err := svc.AddTransaction(ctx, domain.Transaction{Amount: amount, Category: "food", Date: "2026-01-02"})
		if err != nil {
			t.Fatal(err)
		}
	}
	set := func(limit int) {
		if err := svc.SetBudget(ctx, domain.Budget{Category: "food", Limit: limit}); err != nil {
			t.Fatal(err)
		}
	}
	set(1000)
	write(100)
	report(100)
	budgets(1000)
	if stats(`ledger_redis_errors_total{cache="startup",operation="ping"}`) != 1 {
		t.Fatal("expected unavailable Redis at startup")
	}
	warm := func(want int64, limit int) {
		old, bold := stats(hits), stats(bHits)
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			report(want)
			budgets(limit)
			if stats(hits) > old && stats(bHits) > bold {
				return
			}
			time.Sleep(40 * time.Millisecond)
		}
		t.Fatal("cache did not recover")
	}
	start()
	warm(100, 1000)
	pause()
	before := stats(getCalls)
	sets := stats(`ledger_redis_operation_duration_seconds_count{cache="report",operation="set"}`)
	at := time.Now()
	report(100)
	first := time.Since(at)
	if took := first; took > 900*time.Millisecond {
		t.Fatalf("hung Redis delayed PG by %v", took)
	}
	at = time.Now()
	report(100)
	t.Logf("Paused Redis: first report %v; next report with breaker open %v", first, time.Since(at))
	budgets(1000)
	if stats(getCalls) != before+1 || stats(`ledger_redis_operation_duration_seconds_count{cache="report",operation="set"}`) != sets || stats(`ledger_redis_skipped_total{cache="budgets",operation="get"}`) < 1 {
		t.Fatal("shared breaker did not bypass Redis")
	}
	set(1200)
	write(20)
	budgets(1200)
	report(120)
	resume()
	warm(120, 1200)
	stop()
	write(5)
	report(125)
	budgets(1200)
	start()
	warm(125, 1200)
	t.Log("Redis absent at startup, warm hits, paused timeout, shared breaker, writes in PostgreSQL, resume, stop, restart: OK")
}
