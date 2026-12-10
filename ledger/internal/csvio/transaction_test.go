package csvio

import (
	"testing"

	"example.com/finance-services/ledger/internal/domain"
)

func TestRoundtrip(t *testing.T) {
	tx := domain.Transaction{Date: "2026-12-01", Amount: 450, Category: "=еда", Description: "сок, \"яблоко\"\nбутылка"}
	data, e := Encode([]domain.Transaction{tx})
	if e != nil {
		t.Fatal(e)
	}
	items, indexes, invalid, e := Decode(append(data, []byte("bad,row\n")...))
	if e != nil || len(items) != 1 || items[0] != tx || indexes[0] != 0 || len(invalid) != 1 || invalid[0].Index != 1 {
		t.Fatal(items, invalid, e)
	}
}
