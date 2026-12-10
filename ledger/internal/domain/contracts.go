package domain

import (
	"context"
	"time"
)

type BudgetRepository interface {
	DeleteBudget(context.Context, Budget) error
	Upsert(context.Context, Budget) error
	GetByCategory(context.Context, string) (Budget, error)
	List(context.Context) ([]Budget, error)
}

type ExpenseRepository interface {
	Delete(context.Context, int64) error
	Add(context.Context, Transaction) (Transaction, error)
	List(context.Context) ([]Transaction, error)

	// Сумма за всё время для проверки бюджета.
	SumByCategory(ctx context.Context, category string) (int64, error)

	// Категории и суммы за период для отчёта.
	Categories(ctx context.Context, from, to string) ([]string, error)
	SumInPeriod(ctx context.Context, category, from, to string) (int64, error)
}

type UnitOfWork interface {
	Within(
		context.Context,
		[]string,
		func(BudgetRepository, ExpenseRepository) error,
	) error
}

type ReportCache interface {
	Get(context.Context, string, string) (ReportSummary, bool, error)
	Set(context.Context, ReportSummary, time.Duration) error
}

// CacheVersion pins a read and its cache fill to the same committed data generation.
type versionKey struct{}

func WithReportVersion(ctx context.Context, version int64) context.Context {
	return context.WithValue(ctx, versionKey{}, version)
}
func ReportVersion(ctx context.Context) int64 { v, _ := ctx.Value(versionKey{}).(int64); return v }
