package cache

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
)

const DefaultTimeout = 250 * time.Millisecond
const DefaultCooldown = 2 * time.Second

var errOpen = errors.New("Redis circuit open")

// Labels are fixed. Keys, user IDs, addresses and dates never become labels.
type counters struct{ calls, nanos, errors, skipped atomic.Uint64 }
type Metrics struct {
	ops     [5]counters
	lookups [2][2]atomic.Uint64
}

const (
	ping = iota
	reportGet
	reportSet
	budgetGet
	budgetSet
)

var kinds = [5]string{"startup", "report", "report", "budgets", "budgets"}
var ops = [5]string{"ping", "get", "set", "get", "set"}

func (m *Metrics) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/metrics" {
		http.NotFound(w, r)
		return
	}
	if r.Method != "GET" {
		w.Header().Set("Allow", "GET")
		w.WriteHeader(405)
		return
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	fmt.Fprintln(w, "# TYPE ledger_cache_lookups_total counter")
	for i, name := range []string{"report", "budgets"} {
		for j, result := range []string{"miss", "hit"} {
			fmt.Fprintf(w, "ledger_cache_lookups_total{cache=%q,result=%q} %d\n", name, result, m.lookups[i][j].Load())
		}
	}
	for _, family := range []string{"errors_total", "skipped_total", "operation_duration_seconds"} {
		typ := "counter"
		if family == "operation_duration_seconds" {
			typ = "summary"
		}
		fmt.Fprintf(w, "# TYPE ledger_redis_%s %s\n", family, typ)
		for i := range m.ops {
			v := &m.ops[i]
			labels := fmt.Sprintf("{cache=%q,operation=%q}", kinds[i], ops[i])
			switch family {
			case "errors_total":
				fmt.Fprintf(w, "ledger_redis_errors_total%s %d\n", labels, v.errors.Load())
			case "skipped_total":
				fmt.Fprintf(w, "ledger_redis_skipped_total%s %d\n", labels, v.skipped.Load())
			default:
				fmt.Fprintf(w, "ledger_redis_operation_duration_seconds_count%s %d\nledger_redis_operation_duration_seconds_sum%s %.9f\n", labels, v.calls.Load(), labels, float64(v.nanos.Load())/1e9)
			}
		}
	}
}

type Runtime struct {
	client            *redis.Client
	metrics           *Metrics
	timeout, cooldown time.Duration
	trace             bool
	mu                sync.Mutex
	until             time.Time
	probing           bool
	epoch             uint64
}

func NewRuntime(c *redis.Client, m *Metrics, timeout, cooldown time.Duration, trace bool) *Runtime {
	return &Runtime{client: c, metrics: m, timeout: timeout, cooldown: cooldown, trace: trace}
}
func (r *Runtime) permit() (uint64, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.until.IsZero() {
		if time.Now().Before(r.until) || r.probing {
			return 0, false
		}
		r.probing = true
	}
	return r.epoch, true
}
func (r *Runtime) finish(epoch uint64, failed, canceled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.epoch != epoch {
		return
	} // Ignore responses from the generation before the last trip.
	if canceled {
		if r.probing {
			r.probing = false
		}
		return
	}
	if failed {
		r.until = time.Now().Add(r.cooldown)
		r.probing = false
		r.epoch++
		return
	}
	if r.probing {
		r.probing = false
		r.until = time.Time{}
		r.epoch++
	}
}
func (r *Runtime) run(ctx context.Context, op int, fn func(context.Context) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	epoch, ok := r.permit()
	if !ok {
		r.metrics.ops[op].skipped.Add(1)
		return errOpen
	}
	t := time.Now()
	bounded, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	err := fn(bounded)
	stats := &r.metrics.ops[op]
	failed := err != nil && !errors.Is(err, redis.Nil)
	r.finish(epoch, failed, ctx.Err() != nil)
	stats.calls.Add(1)
	stats.nanos.Add(uint64(time.Since(t)))
	if failed {
		stats.errors.Add(1)
	}
	return err
}
func (r *Runtime) Ping(ctx context.Context) error {
	return r.run(ctx, ping, func(c context.Context) error { return r.client.Ping(c).Err() })
}
func (r *Runtime) get(ctx context.Context, op int, key string) ([]byte, error) {
	var data []byte
	err := r.run(ctx, op, func(c context.Context) error { var err error; data, err = r.client.Get(c, key).Bytes(); return err })
	return data, err
}
func (r *Runtime) set(ctx context.Context, op int, key string, value []byte, ttl time.Duration) error {
	return r.run(ctx, op, func(c context.Context) error { return r.client.Set(c, key, value, ttl).Err() })
}
func (r *Runtime) lookup(op int, hit bool) {
	i, j := 0, 0
	if op == budgetGet {
		i = 1
	}
	if hit {
		j = 1
	}
	r.metrics.lookups[i][j].Add(1)
	if r.trace {
		if hit {
			log.Printf("%s cache hit", kinds[op])
		} else {
			log.Printf("%s cache miss", kinds[op])
		}
	}
}
