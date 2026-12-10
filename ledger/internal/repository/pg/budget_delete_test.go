package pg

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"example.com/finance-services/common/session"
	"example.com/finance-services/ledger/internal/domain"
	"github.com/DATA-DOG/go-sqlmock"
)

func TestBudgetDeleteUsesOwnerCategoryAndExpectedLimit(t *testing.T) {
	for _, tc := range []struct {
		name      string
		affected  int64
		remaining bool
		want      error
	}{
		{"exact budget", 1, false, nil}, {"changed limit", 0, true, domain.ErrBudgetChanged}, {"unknown category or other user", 0, false, domain.ErrNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, m, err := sqlmock.New()
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			b, _, _ := New(db)
			m.ExpectExec(`DELETE FROM budgets WHERE user_id=\$1 AND category=\$2 AND limit_amount=\$3::numeric/100`).
				WithArgs(7, "Еда", 12345).WillReturnResult(sqlmock.NewResult(0, tc.affected))
			if tc.affected == 0 {
				q := m.ExpectQuery(`SELECT .* FROM budgets WHERE category=\$1 AND user_id=\$2`).WithArgs("Еда", 7)
				if tc.remaining {
					q.WillReturnRows(sqlmock.NewRows([]string{"limit"}).AddRow(99999))
				} else {
					q.WillReturnError(sql.ErrNoRows)
				}
			}
			err = b.DeleteBudget(session.WithOwner(context.Background(), 7), domain.Budget{Category: "Еда", Limit: 12345})
			if !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			if err = m.ExpectationsWereMet(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
