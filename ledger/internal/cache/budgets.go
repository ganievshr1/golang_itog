package cache

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"example.com/finance-services/common/session"
	"example.com/finance-services/ledger/internal/domain"
	"github.com/redis/go-redis/v9"
)

const budgetListTTL = 20 * time.Second

type versionReader interface {
	ReportVersion(context.Context) (int64, error)
}

// BudgetRepository кеширует список бюджетов пользователя.
// Проверка лимита при записи расхода по-прежнему выполняется в транзакции PostgreSQL.
type BudgetRepository struct {
	domain.BudgetRepository
	versions versionReader
	runtime  *Runtime
}

func NewBudgetRepository(
	budgets domain.BudgetRepository,
	versions versionReader,
	client *redis.Client,
) *BudgetRepository {
	return &BudgetRepository{
		BudgetRepository: budgets,
		versions:         versions,
		runtime:          NewRuntime(client, &Metrics{}, DefaultTimeout, DefaultCooldown, false),
	}
}

func (rt *Runtime) Budgets(b domain.BudgetRepository, v versionReader) *BudgetRepository {
	return &BudgetRepository{b, v, rt}
}

func (r *BudgetRepository) List(ctx context.Context) ([]domain.Budget, error) {
	version, err := r.versions.ReportVersion(ctx)
	if err != nil {
		return nil, err
	}

	// Версия меняется в той же транзакции PostgreSQL, что и данные.
	// После изменения бюджета следующий запрос обращается к новому ключу.
	key := fmt.Sprintf("budgets:all:%d:%d", session.OwnerID(ctx), version)

	data, err := r.runtime.get(ctx, budgetGet, key)
	fill := err == nil || errors.Is(err, redis.Nil)
	if err == nil {
		var budgets []domain.Budget
		if json.Unmarshal(data, &budgets) == nil && budgets != nil {
			r.runtime.lookup(budgetGet, true)
			return budgets, nil
		}
		r.runtime.metrics.ops[budgetGet].errors.Add(1)
	} else if errors.Is(err, redis.Nil) {
		r.runtime.lookup(budgetGet, false)
	}

	if err := ctx.Err(); err != nil {
		return nil, err
	}

	budgets, err := r.BudgetRepository.List(ctx)
	if err != nil {
		return nil, err
	}
	if budgets == nil {
		budgets = []domain.Budget{}
	}

	if fill {
		if encoded, err := json.Marshal(budgets); err == nil {
			_ = r.runtime.set(ctx, budgetSet, key, encoded, budgetListTTL)
		}
	}
	return budgets, nil
}
