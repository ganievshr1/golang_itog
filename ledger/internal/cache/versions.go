package cache

import (
	"context"
	"sync"

	"example.com/finance-services/common/session"
	"example.com/finance-services/ledger/internal/domain"
)

// Only enable when a single Ledger handles all writes to this database.
// Bounded direct-mapped slots; a collision is just a PostgreSQL lookup.
type LocalVersions struct {
	source versionReader
	slots  [256]struct {
		sync.Mutex
		valid          bool
		owner, version int64
	}
}

func NewLocalVersions(source versionReader) *LocalVersions { return &LocalVersions{source: source} }
func (v *LocalVersions) ReportVersion(ctx context.Context) (int64, error) {
	owner := session.OwnerID(ctx)
	s := &v.slots[uint64(owner)%uint64(len(v.slots))]
	s.Lock()
	defer s.Unlock()
	if s.valid && s.owner == owner {
		return s.version, nil
	}
	version, err := v.source.ReportVersion(ctx)
	if err == nil {
		s.owner, s.version, s.valid = owner, version, true
	}
	return version, err
}
func (v *LocalVersions) Forget(ctx context.Context) {
	owner := session.OwnerID(ctx)
	s := &v.slots[uint64(owner)%uint64(len(v.slots))]
	s.Lock()
	if s.owner == owner {
		s.valid = false
	}
	s.Unlock()
}

type writeThrough struct {
	domain.UnitOfWork
	versions *LocalVersions
}

func (v *LocalVersions) Track(w domain.UnitOfWork) domain.UnitOfWork { return writeThrough{w, v} }
func (w writeThrough) Within(ctx context.Context, names []string, fn func(domain.BudgetRepository, domain.ExpenseRepository) error) error {
	defer w.versions.Forget(ctx) // also forget on an ambiguous commit error
	return w.UnitOfWork.Within(ctx, names, fn)
}
