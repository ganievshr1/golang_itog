package service

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"sync"

	"example.com/finance-services/ledger/internal/domain"
)

const DefaultImportWorkers = 4
const MaxImportWorkers = 32

var errNoAccepted = errors.New("batch has no accepted rows")

func (s *ledgerService) ImportTransactions(ctx context.Context, items []domain.Transaction, workers int) (domain.ImportSummary, error) {
	out := domain.ImportSummary{Errors: []domain.ImportError{}}
	if workers < 1 || workers > MaxImportWorkers {
		return out, &domain.ValidationError{Err: fmt.Errorf("workers должен быть от 1 до %d", MaxImportWorkers)}
	}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	if len(items) == 0 {
		return out, nil
	}
	// Each index is validated exactly once, in parallel, before taking any SQL locks.
	invalid := make([]error, len(items))
	jobs := make(chan int)
	var wg sync.WaitGroup
	for i := 0; i < min(workers, len(items)); i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for index := range jobs {
				invalid[index] = items[index].Validate()
			}
		}()
	}
dispatch:
	for i := range items {
		select {
		case <-ctx.Done():
			break dispatch
		case jobs <- i:
		}
	}
	close(jobs)
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return out, err
	}
	names := make([]string, 0)
	seen := map[string]bool{}
	reject := func(i int, msg string) {
		out.Rejected++
		out.Errors = append(out.Errors, domain.ImportError{Index: i, Error: msg})
	}
	for i, item := range items {
		if invalid[i] != nil {
			reject(i, invalid[i].Error())
			continue
		}
		if !seen[item.Category] {
			seen[item.Category] = true
			names = append(names, item.Category)
		}
	}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	if len(names) == 0 {
		return out, nil
	}
	type allowance struct {
		limited bool
		left    int64
	}
	accepted := int64(0)
	// Within locks all categories in sorted order. Business rejections are per row;
	// technical errors/cancellation roll back every accepted row and its version bump.
	err := s.work.Within(ctx, names, func(b domain.BudgetRepository, e domain.ExpenseRepository) error {
		remaining := map[string]allowance{}
		for _, n := range names {
			budget, err := b.GetByCategory(ctx, n)
			if errors.Is(err, domain.ErrNotFound) {
				continue
			}
			if err != nil {
				return err
			}
			spent, err := e.SumByCategory(ctx, n)
			if err != nil {
				return err
			}
			remaining[n] = allowance{true, int64(budget.Limit) - spent}
		}
		for i, item := range items {
			if err := ctx.Err(); err != nil {
				return err
			}
			if invalid[i] != nil {
				continue
			}
			a := remaining[item.Category]
			if a.limited && int64(item.Amount) > a.left {
				reject(i, "budget exceeded")
				continue
			}
			if _, err := e.Add(ctx, item); err != nil {
				return err
			}
			if a.limited {
				a.left -= int64(item.Amount)
				remaining[item.Category] = a
			}
			accepted++
		}
		if accepted == 0 {
			return errNoAccepted
		}
		return nil
	})
	sort.Slice(out.Errors, func(i, j int) bool { return out.Errors[i].Index < out.Errors[j].Index })
	if ctx.Err() != nil && err != nil {
		return out, ctx.Err()
	}
	if errors.Is(err, errNoAccepted) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	out.Accepted = accepted
	return out, nil
}
