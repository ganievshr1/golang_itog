package csvio

import (
	"bytes"
	"testing"

	"example.com/finance-services/ledger/internal/domain"
)

func TestExcelCSVEncoding(t *testing.T) {
	tx := domain.Transaction{
		Date:        "2026-12-09",
		Category:    "Еда",
		Description: `Обед, чай; 125,50 ₽ и "ёж"`,
		Amount:      12550,
	}

	items := []domain.Transaction{tx}

	excel, err := EncodeExcel(items)
	if err != nil {
		t.Fatal(err)
	}

	if !bytes.HasPrefix(excel, []byte("\uFEFFДата;Категория;Описание;Сумма, ₽\r\n")) {
		t.Fatalf("Некорректный заголовок Excel: %q", excel)
	}

	if !bytes.Contains(excel, []byte(";125,50\r\n")) {
		t.Fatalf("В Excel ожидалась сумма 125,50: %q", excel)
	}

	api, err := Encode(items)
	if err != nil {
		t.Fatal(err)
	}

	if !bytes.HasPrefix(api, []byte("date,category,description,amount_kopecks\n")) {
		t.Fatalf("Некорректный технический заголовок: %q", api)
	}

	for _, data := range [][]byte{
		excel,
		api,
		append([]byte("\uFEFF"), api...),
	} {
		got, _, invalid, err := Decode(data)
		if err != nil || len(invalid) != 0 || len(got) != 1 || got[0] != tx {
			t.Fatalf("Повторный импорт: got=%v invalid=%v err=%v", got, invalid, err)
		}
	}
}
