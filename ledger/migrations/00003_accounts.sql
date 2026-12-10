-- +goose Up
CREATE TABLE finance_users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    report_version BIGINT NOT NULL DEFAULT 0
);
ALTER TABLE budgets ADD COLUMN user_id BIGINT REFERENCES finance_users(id);
ALTER TABLE expenses ADD COLUMN user_id BIGINT REFERENCES finance_users(id);
ALTER TABLE budgets DROP CONSTRAINT budgets_category_key;
CREATE UNIQUE INDEX budgets_user_category ON budgets(user_id, category);
CREATE INDEX expenses_user_date ON expenses(user_id, date, category);
CREATE INDEX expenses_user_category ON expenses(user_id, category);
-- Null ownership preserves pre-auth records; the API selects only positive owners.
-- +goose Down
-- Conflicting categories cannot be represented in the old single-user schema.
-- PostgreSQL aborts this migration atomically if such duplicates exist.
ALTER TABLE budgets ADD CONSTRAINT budgets_category_key UNIQUE(category);
DROP INDEX budgets_user_category;
ALTER TABLE budgets DROP COLUMN user_id;
ALTER TABLE expenses DROP COLUMN user_id;
DROP TABLE finance_users;