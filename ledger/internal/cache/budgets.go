package cache

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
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
	client   *redis.Client
}

func NewBudgetRepository(
	budgets domain.BudgetRepository,
	versions versionReader,
	client *redis.Client,
) *BudgetRepository {
	return &BudgetRepository{
		BudgetRepository: budgets,
		versions:         versions,
		client:           client,
	}
}

func (r *BudgetRepository) List(ctx context.Context) ([]domain.Budget, error) {
	version, err := r.versions.ReportVersion(ctx)
	if err != nil {
		return nil, err
	}

	// Версия меняется в той же транзакции PostgreSQL, что и данные.
	// После изменения бюджета следующий запрос обращается к новому ключу.
	key := fmt.Sprintf("budgets:all:%d:%d", session.OwnerID(ctx), version)

	data, err := r.client.Get(ctx, key).Bytes()
	if err == nil {
		var budgets []domain.Budget
		if err := json.Unmarshal(data, &budgets); err == nil && budgets != nil {
			log.Printf("budgets cache hit: %s", key)
			return budgets, nil
		}
	} else if !errors.Is(err, redis.Nil) {
		log.Printf("budgets cache read: %v", err)
	}

	if err := ctx.Err(); err != nil {
		return nil, err
	}

	log.Printf("budgets cache miss: %s", key)

	budgets, err := r.BudgetRepository.List(ctx)
	if err != nil {
		return nil, err
	}
	if budgets == nil {
		budgets = []domain.Budget{}
	}

	encoded, err := json.Marshal(budgets)
	if err == nil {
		err = r.client.Set(ctx, key, encoded, budgetListTTL).Err()
	}
	if err != nil {
		log.Printf("budgets cache write: %v", err)
	}

	return budgets, ctx.Err()
}
