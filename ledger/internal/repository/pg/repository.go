package pg

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"

	"example.com/finance-services/common/session"

	"example.com/finance-services/ledger/internal/domain"
)

type querier interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

type Budgets struct {
	q querier
}

type Expenses struct {
	q querier
}

type UnitOfWork struct {
	db *sql.DB
}

func New(db *sql.DB) (*Budgets, *Expenses, *UnitOfWork) {
	return &Budgets{db}, &Expenses{db}, &UnitOfWork{db}
}

var _ domain.BudgetRepository = (*Budgets)(nil)
var _ domain.ExpenseRepository = (*Expenses)(nil)
var _ domain.UnitOfWork = (*UnitOfWork)(nil)

func (u *UnitOfWork) Within(
	ctx context.Context,
	categories []string,
	fn func(domain.BudgetRepository, domain.ExpenseRepository) error,
) error {
	tx, err := u.db.BeginTx(ctx, &sql.TxOptions{
		Isolation: sql.LevelReadCommitted,
	})
	if err != nil {
		return err
	}
	defer tx.Rollback()

	names := append([]string(nil), categories...)
	sort.Strings(names)

	for i, name := range names {
		if i > 0 && name == names[i-1] {
			continue
		}

		_, err := tx.ExecContext(
			ctx,
			"SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
			fmt.Sprintf("%d:%s", session.OwnerID(ctx), name),
		)
		if err != nil {
			return err
		}
	}

	if err := fn(&Budgets{tx}, &Expenses{tx}); err != nil {
		return err
	}

	if _, err := tx.ExecContext(ctx, "UPDATE finance_users SET report_version=report_version+1 WHERE id=$1", session.OwnerID(ctx)); err != nil {
		return err
	}
	return tx.Commit()
}

func (r *Budgets) Upsert(ctx context.Context, b domain.Budget) error {
	_, err := r.q.ExecContext(ctx, `
		INSERT INTO budgets(category, limit_amount,user_id)
		VALUES($1, $2::numeric/100,$3)
		ON CONFLICT(user_id,category) DO UPDATE
		SET limit_amount=EXCLUDED.limit_amount`,
		b.Category, b.Limit, session.OwnerID(ctx),
	)
	return err
}

func (r *Budgets) GetByCategory(
	ctx context.Context,
	category string,
) (domain.Budget, error) {
	b := domain.Budget{Category: category}

	err := r.q.QueryRowContext(ctx, `
		SELECT (limit_amount*100)::bigint
		FROM budgets WHERE category=$1 AND user_id=$2`,
		category, session.OwnerID(ctx),
	).Scan(&b.Limit)

	if errors.Is(err, sql.ErrNoRows) {
		return domain.Budget{}, domain.ErrNotFound
	}

	return b, err
}

func (r *Budgets) List(ctx context.Context) ([]domain.Budget, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT category, (limit_amount*100)::bigint
		FROM budgets WHERE user_id=$1 ORDER BY category`, session.OwnerID(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make([]domain.Budget, 0)

	for rows.Next() {
		var b domain.Budget
		if err := rows.Scan(&b.Category, &b.Limit); err != nil {
			return nil, err
		}
		result = append(result, b)
	}

	return result, rows.Err()
}

func (r *Expenses) Add(
	ctx context.Context,
	item domain.Transaction,
) (domain.Transaction, error) {
	err := r.q.QueryRowContext(ctx, `
		INSERT INTO expenses(amount, category, description, date,user_id)
		VALUES($1::numeric/100, $2, $3, $4::date,$5)
		RETURNING id`,
		item.Amount, item.Category, item.Description, item.Date, session.OwnerID(ctx),
	).Scan(&item.ID)

	return item, err
}

func (r *Expenses) List(ctx context.Context) ([]domain.Transaction, error) {
	rows, err := r.q.QueryContext(ctx, `
		SELECT id, (amount*100)::bigint, category,
		       COALESCE(description, ''), to_char(date, 'YYYY-MM-DD')
		FROM expenses WHERE user_id=$1 ORDER BY date DESC, id DESC`, session.OwnerID(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	result := make([]domain.Transaction, 0)

	for rows.Next() {
		var item domain.Transaction
		if err := rows.Scan(
			&item.ID, &item.Amount, &item.Category,
			&item.Description, &item.Date,
		); err != nil {
			return nil, err
		}
		result = append(result, item)
	}

	return result, rows.Err()
}

func (r *Expenses) SumByCategory(
	ctx context.Context,
	category string,
) (int64, error) {
	var sum int64

	err := r.q.QueryRowContext(ctx, `
		SELECT (COALESCE(SUM(amount), 0)*100)::bigint
		FROM expenses WHERE category=$1 AND user_id=$2`,
		category, session.OwnerID(ctx),
	).Scan(&sum)

	return sum, err
}

// Categories lists every name still used by either source for this account.
// The selected dates only restrict SumInPeriod.
func (r *Expenses) Categories(
	ctx context.Context, _, _ string,
) ([]string, error) {
	rows, err := r.q.QueryContext(ctx, `
        SELECT category FROM expenses WHERE user_id=$1
        UNION
        SELECT category FROM budgets WHERE user_id=$1
        ORDER BY category`, session.OwnerID(ctx))

	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var names []string

	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		names = append(names, name)
	}

	return names, rows.Err()
}

func (r *Expenses) SumInPeriod(
	ctx context.Context,
	category, from, to string,
) (int64, error) {
	var sum int64

	err := r.q.QueryRowContext(ctx, `
		SELECT (COALESCE(SUM(amount), 0)*100)::bigint
		FROM expenses WHERE category=$1
		AND date BETWEEN $2::date AND $3::date AND user_id=$4`,
		category, from, to, session.OwnerID(ctx),
	).Scan(&sum)

	return sum, err
}

func (r *Expenses) ReportVersion(ctx context.Context) (int64, error) {
	var version int64
	err := r.q.QueryRowContext(ctx, "SELECT report_version FROM finance_users WHERE id=$1", session.OwnerID(ctx)).Scan(&version)
	return version, err
}

func (r *Expenses) Delete(ctx context.Context, id int64) error {
	res, err := r.q.ExecContext(ctx, "DELETE FROM expenses WHERE id=$1 AND user_id=$2", id, session.OwnerID(ctx))
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return domain.ErrNotFound
	}
	return nil
}

// DeleteBudget removes only the budget and limit acknowledged by this user.
// The unit of work holds the category lock until the report version is committed.
func (b *Budgets) DeleteBudget(ctx context.Context, expected domain.Budget) error {
	res, err := b.q.ExecContext(ctx, `
		DELETE FROM budgets WHERE user_id=$1 AND category=$2 AND limit_amount=$3::numeric/100`,
		session.OwnerID(ctx), expected.Category, expected.Limit)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil || n == 1 {
		return err
	}
	if n != 0 {
		return fmt.Errorf("unexpected number of deleted budgets: %d", n)
	}
	if _, err := b.GetByCategory(ctx, expected.Category); err != nil {
		return err
	}
	return domain.ErrBudgetChanged
}
