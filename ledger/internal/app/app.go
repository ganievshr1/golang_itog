package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net"
	"net/url"
	"os"
	"strconv"
	"sync"
	"time"

	reportcache "example.com/finance-services/ledger/internal/cache"
	"example.com/finance-services/ledger/internal/domain"
	"example.com/finance-services/ledger/internal/repository/pg"
	"example.com/finance-services/ledger/internal/service"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/redis/go-redis/v9"
)

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func databaseDSN() string {
	if value := os.Getenv("DATABASE_URL"); value != "" {
		return value
	}

	u := url.URL{
		Scheme: "postgres",
		User: url.UserPassword(
			envOr("DB_USER", "postgres"),
			envOr("DB_PASS", "postgres"),
		),
		Host: net.JoinHostPort(
			envOr("DB_HOST", "localhost"),
			envOr("DB_PORT", "5432"),
		),
		Path: "/" + envOr("DB_NAME", "cashapp"),
	}

	q := u.Query()
	q.Set("sslmode", "disable")
	u.RawQuery = q.Encode()

	return u.String()
}

func New(ctx context.Context) (service.Service, func() error, error) {
	return NewWithMetrics(ctx, &reportcache.Metrics{})
}

func NewWithMetrics(ctx context.Context, metrics *reportcache.Metrics) (service.Service, func() error, error) {
	timeout, err := time.ParseDuration(envOr("REDIS_TIMEOUT", "250ms"))
	if err != nil || timeout <= 0 {
		return nil, nil, errors.New("invalid REDIS_TIMEOUT")
	}
	cooldown, err := time.ParseDuration(envOr("REDIS_BREAKER_COOLDOWN", "2s"))
	if err != nil || cooldown <= 0 {
		return nil, nil, errors.New("invalid REDIS_BREAKER_COOLDOWN")
	}
	mode := envOr("BUDGET_VERSION_MODE", "postgres")
	if mode != "postgres" && mode != "single" {
		return nil, nil, errors.New("invalid BUDGET_VERSION_MODE")
	}
	trace, err := strconv.ParseBool(envOr("REDIS_TRACE", "false"))
	if err != nil {
		return nil, nil, err
	}
	redisDB, err := strconv.Atoi(envOr("REDIS_DB", "0"))
	if err != nil || redisDB < 0 {
		return nil, nil, errors.New(
			"REDIS_DB должен быть целым неотрицательным числом",
		)
	}

	db, err := sql.Open("pgx", databaseDSN())
	if err != nil {
		return nil, nil, fmt.Errorf(
			"PostgreSQL: открыть подключение: %w",
			err,
		)
	}

	db.SetMaxOpenConns(10)
	db.SetMaxIdleConns(5)
	db.SetConnMaxLifetime(30 * time.Minute)

	startup, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	if err := db.PingContext(startup); err != nil {
		db.Close()
		return nil, nil, fmt.Errorf(
			"PostgreSQL недоступен; проверьте DATABASE_URL: %w",
			err,
		)
	}

	client := redis.NewClient(&redis.Options{
		Addr:                  envOr("REDIS_ADDR", "localhost:6379"),
		DB:                    redisDB,
		Password:              os.Getenv("REDIS_PASSWORD"),
		DialTimeout:           timeout,
		ReadTimeout:           timeout,
		WriteTimeout:          timeout,
		PoolTimeout:           timeout,
		MaxRetries:            -1,
		ContextTimeoutEnabled: true,
	})

	rt := reportcache.NewRuntime(client, metrics, timeout, cooldown, trace)
	if err := rt.Ping(ctx); err != nil {
		if ctx.Err() != nil {
			client.Close()
			db.Close()
			return nil, nil, ctx.Err()
		}
		log.Printf("Ledger: Redis unavailable at startup; using PostgreSQL: %v", err)
	} else {
		log.Print("Ledger: подключение к Redis установлено")
	}
	budgets, expenses, work := pg.New(db)
	cached := rt.Budgets(budgets, expenses)
	var uow domain.UnitOfWork = work
	if mode == "single" {
		versions := reportcache.NewLocalVersions(expenses)
		cached = rt.Budgets(budgets, versions)
		uow = versions.Track(work)
	}
	svc := service.New(cached, expenses, uow, rt.Reports())
	var once sync.Once
	var closeErr error

	closeFn := func() error {
		once.Do(func() {
			closeErr = errors.Join(client.Close(), db.Close())
		})
		return closeErr
	}

	log.Print("Ledger: подключение к PostgreSQL установлено")

	return svc, closeFn, nil
}
