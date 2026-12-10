package csvio

import (
	"bytes"
	"encoding/csv"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"example.com/finance-services/ledger/internal/domain"
)

var excelColumns = []string{"Дата", "Категория", "Описание", "Сумма, ₽"}

var rublePattern = regexp.MustCompile(`^[0-9]+([.,][0-9]{1,2})?$`)

// parseRubles переводит сумму из CSV в целые копейки без float64.
// Например, "45,50" превращается в 4550, а "20" — в 2000.
func parseRubles(value string) (int, error) {
	value = strings.TrimSpace(value)
	if !rublePattern.MatchString(value) {
		return 0, errors.New("некорректная сумма в рублях")
	}

	major, minor, _ := strings.Cut(strings.ReplaceAll(value, ",", "."), ".")
	return strconv.Atoi(major + (minor + "00")[:2])
}

// EncodeExcel формирует файл для русского Excel.
func EncodeExcel(items []domain.Transaction) ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteString("\uFEFF")

	writer := csv.NewWriter(&buf)
	writer.Comma = ';'
	writer.UseCRLF = true

	if err := writer.Write(excelColumns); err != nil {
		return nil, err
	}

	for _, tx := range items {
		amount := fmt.Sprintf("%d,%02d", tx.Amount/100, tx.Amount%100)

		row := []string{
			tx.Date,
			quoteCell(tx.Category),
			quoteCell(tx.Description),
			amount,
		}

		if err := writer.Write(row); err != nil {
			return nil, err
		}
	}

	writer.Flush()
	return buf.Bytes(), writer.Error()
}
