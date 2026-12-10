package service

import (
	"context"
	"errors"
	"sync"

	"testing"

	"example.com/finance-services/ledger/internal/domain"
)

type importWorkFunc func(context.Context, []string,
	func(domain.BudgetRepository, domain.ExpenseRepository) error) error

func (f importWorkFunc) Within(ctx context.Context, names []string,
	fn func(domain.BudgetRepository, domain.ExpenseRepository) error) error {
	return f(ctx, names, fn)
}

// Для теста имитируем атомарную проверку бюджета и запись в БД.
func importFixture() (Service, *expensesFake) {
	b := &budgetsFake{data: map[string]domain.Budget{
		"food": {Category: "food", Limit: 5},
	}}
	e := &expensesFake{}
	var mu sync.Mutex
	w := importWorkFunc(func(ctx context.Context, _ []string,
		fn func(domain.BudgetRepository, domain.ExpenseRepository) error) error {
		mu.Lock()
		defer mu.Unlock()
		if err := ctx.Err(); err != nil {
			return err
		}
		return fn(b, e)
	})
	return New(b, e, w, nil), e
}

func importItems(n int) []domain.Transaction {
	items := make([]domain.Transaction, n)
	for i := range items {
		items[i] = domain.Transaction{
			Amount: 1, Category: "food", Date: "2026-11-20",
		}
	}
	return items
}

func TestImportMixedResults(t *testing.T) {
	s, e := importFixture()
	items := importItems(24)
	items[20].Amount = 0
	items[21].Category = " "
	items[22].Date = "2026-02-30"
	items[23].Category = "no-budget"

	result, err := s.ImportTransactions(context.Background(), items, 8)
	if err != nil || result.Accepted != 6 || result.Rejected != 18 ||
		len(result.Errors) != 18 || len(e.data) != 6 {
		t.Fatalf("result=%+v saved=%d err=%v", result, len(e.data), err)
	}
	previous, budgetErrors, spent := -1, 0, 0
	for _, failure := range result.Errors {
		if failure.Index <= previous || failure.Index >= len(items) || failure.Error == "" {
			t.Fatalf("invalid error order: %+v", result.Errors)
		}
		previous = failure.Index
		if failure.Error == "budget exceeded" {
			budgetErrors++
		}
	}
	for _, tx := range e.data {
		if tx.Category == "food" {
			spent += tx.Amount
		}
	}
	if budgetErrors != 15 || spent != 5 {
		t.Fatalf("budgetErrors=%d spent=%d", budgetErrors, spent)
	}
}

func TestImportRollbackAndWorkerBounds(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var calls int
	w := importWorkFunc(func(c context.Context, _ []string, fn func(domain.BudgetRepository, domain.ExpenseRepository) error) error {
		calls++
		b := &budgetsFake{data: map[string]domain.Budget{}}
		e := &expensesFake{}
		if err := fn(b, e); err != nil {
			return err
		}
		cancel()
		return c.Err() // commit failed
	})
	s := New(nil, nil, w, nil)
	for _, n := range []int{0, MaxImportWorkers + 1} {
		if _, err := s.ImportTransactions(ctx, importItems(1), n); err == nil {
			t.Fatal("worker bound")
		}
	}
	mixed := importItems(10)
	out, err := s.ImportTransactions(ctx, mixed, 3)
	if !errors.Is(err, context.Canceled) || out.Accepted != 0 || calls != 1 {
		t.Fatalf("out=%+v calls=%d err=%v", out, calls, err)
	}
	if _, err := s.ImportTransactions(ctx, mixed, 3); !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatal("should not start")
	}
}
func TestImportValidationOnly(t *testing.T) {
	s := New(nil, nil, nil, nil)
	for _, xs := range [][]domain.Transaction{nil, {{Amount: -1}}} {
		out, err := s.ImportTransactions(context.Background(), xs, 4)
		if err != nil || out.Rejected != int64(len(xs)) || out.Accepted != 0 {
			t.Fatal(out, err)
		}
	}
}
