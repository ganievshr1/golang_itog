package cache

import (
	"context"
	"testing"
	"time"

	"example.com/finance-services/common/session"
	"example.com/finance-services/ledger/internal/domain"
	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

type budgetListSource struct {
	domain.BudgetRepository
	lists    map[int64][]domain.Budget
	versions map[int64]int64
	reads    int
}

func (s *budgetListSource) List(ctx context.Context) ([]domain.Budget, error) {
	s.reads++
	return s.lists[session.OwnerID(ctx)], nil
}

func (s *budgetListSource) ReportVersion(ctx context.Context) (int64, error) {
	return s.versions[session.OwnerID(ctx)], ctx.Err()
}

func TestBudgetListCache(t *testing.T) {
	server := miniredis.RunT(t)

	client := redis.NewClient(&redis.Options{
		Addr:       server.Addr(),
		MaxRetries: -1,
	})
	t.Cleanup(func() {
		_ = client.Close()
	})

	source := &budgetListSource{
		lists: map[int64][]domain.Budget{
			11: {{Category: "Еда", Limit: 10000}},
		},
		versions: map[int64]int64{
			11: 1,
			22: 1,
		},
	}

	repo := NewBudgetRepository(source, source, client)

	check := func(owner int64, limit, reads int) {
		t.Helper()

		ctx := session.WithOwner(context.Background(), owner)
		rows, err := repo.List(ctx)
		if err != nil {
			t.Fatalf("пользователь %d: ошибка чтения: %v", owner, err)
		}
		if rows == nil {
			t.Fatalf("пользователь %d: получен nil вместо списка", owner)
		}
		if source.reads != reads {
			t.Fatalf("чтений из источника: получено %d, ожидалось %d",
				source.reads, reads)
		}

		if limit == 0 {
			if len(rows) != 0 {
				t.Fatalf("пользователь %d: ожидался пустой список, получено %v",
					owner, rows)
			}
			return
		}

		if len(rows) != 1 || rows[0].Limit != limit {
			t.Fatalf("пользователь %d: получено %v, ожидался лимит %d",
				owner, rows, limit)
		}
	}

	// Первый запрос читает источник, повторный использует Redis.
	check(11, 10000, 1)
	check(11, 10000, 1)

	if ttl := server.TTL("budgets:all:11:1"); ttl != 20*time.Second {
		t.Fatalf("TTL: получено %v, ожидалось 20 секунд", ttl)
	}

	// У второго пользователя отдельный пустой список.
	check(22, 0, 2)
	check(22, 0, 2)

	// После изменения бюджета новый лимит виден сразу.
	source.lists[11] = []domain.Budget{{Category: "Еда", Limit: 25000}}
	source.versions[11]++
	check(11, 25000, 3)
	check(22, 0, 3)

	// После истечения TTL список повторно загружается из источника.
	server.FastForward(21 * time.Second)
	check(11, 25000, 4)

	// Повреждённая запись восстанавливается из источника.
	server.Set("budgets:all:11:2", "broken json")
	check(11, 25000, 5)

	// При недоступном Redis источник продолжает отдавать бюджеты.
	server.Close()
	check(11, 25000, 6)
}
