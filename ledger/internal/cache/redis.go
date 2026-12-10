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

type Reports struct {
	runtime *Runtime
}

func New(client *redis.Client) *Reports {
	return &Reports{NewRuntime(client, &Metrics{}, DefaultTimeout, DefaultCooldown, false)}
}

func (r *Runtime) Reports() *Reports { return &Reports{r} }

var _ domain.ReportCache = (*Reports)(nil)

func key(ctx context.Context, from, to string) string {
	return fmt.Sprintf("report:v2:%d:%d:%s:%s", session.OwnerID(ctx), domain.ReportVersion(ctx), from, to)
}

func (c *Reports) Get(
	ctx context.Context,
	from, to string,
) (domain.ReportSummary, bool, error) {
	data, err := c.runtime.get(ctx, reportGet, key(ctx, from, to))

	if errors.Is(err, redis.Nil) {
		c.runtime.lookup(reportGet, false)
		return domain.ReportSummary{}, false, nil
	}

	if err != nil {
		return domain.ReportSummary{}, false, err
	}

	var result domain.ReportSummary

	if err := json.Unmarshal(data, &result); err != nil {
		c.runtime.metrics.ops[reportGet].errors.Add(1)
		return result, false, err
	}

	if result.From != from || result.To != to || result.Items == nil {
		c.runtime.metrics.ops[reportGet].errors.Add(1)
		return domain.ReportSummary{}, false, errors.New(
			"некорректное содержимое кэша",
		)
	}

	c.runtime.lookup(reportGet, true)
	return result, true, nil
}

func (c *Reports) Set(
	ctx context.Context,
	result domain.ReportSummary,
	ttl time.Duration,
) error {
	data, err := json.Marshal(result)
	if err != nil {
		return err
	}

	return c.runtime.set(ctx, reportSet, key(ctx, result.From, result.To), data, ttl)
}
