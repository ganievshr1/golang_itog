package csvio

import (
	"bytes"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"example.com/finance-services/ledger/internal/domain"
)

var columns = []string{"date", "category", "description", "amount_kopecks"}

type InvalidRow struct {
	Index   int
	Message string
}

// Decode принимает два формата:
// русский CSV с рублями и технический CSV с целыми копейками.
func Decode(data []byte) ([]domain.Transaction, []int, []InvalidRow, error) {
	if !utf8.Valid(data) {
		return nil, nil, nil, errors.New("CSV must be UTF-8")
	}

	data = bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf})

	var reader *csv.Reader
	var rubles bool

	for _, delimiter := range []rune{',', ';'} {
		candidate := csv.NewReader(bytes.NewReader(data))
		candidate.Comma = delimiter
		candidate.FieldsPerRecord = -1

		header, err := candidate.Read()
		if err != nil {
			continue
		}

		if slices.Equal(header, columns) || slices.Equal(header, excelColumns) {
			reader = candidate
			rubles = slices.Equal(header, excelColumns)
			break
		}
	}

	if reader == nil {
		return nil, nil, nil, errors.New(
			"ожидается заголовок date,category,description,amount_kopecks " +
				"или Дата;Категория;Описание;Сумма, ₽",
		)
	}

	var items []domain.Transaction
	var indexes []int
	var rejected []InvalidRow

	for index := 0; ; index++ {
		row, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, nil, nil, fmt.Errorf("CSV syntax: %w", err)
		}
		if len(row) != 4 {
			rejected = append(rejected, InvalidRow{index, "expected 4 fields"})
			continue
		}

		var amount int
		if rubles {
			amount, err = parseRubles(row[3])
		} else {
			amount, err = strconv.Atoi(row[3])
		}

		if err != nil {
			message := "amount_kopecks must be an integer"
			if rubles {
				message = "Введите сумму в рублях, например 250,50"
			}
			rejected = append(rejected, InvalidRow{index, message})
			continue
		}

		items = append(items, domain.Transaction{
			Date:        row[0],
			Category:    unquoteCell(row[1]),
			Description: unquoteCell(row[2]),
			Amount:      amount,
		})
		indexes = append(indexes, index)
	}

	return items, indexes, rejected, nil
}

func risky(value string) bool {
	trimmed := strings.TrimLeftFunc(value, unicode.IsSpace)

	return strings.HasPrefix(value, "\t") ||
		strings.HasPrefix(value, "\r") ||
		strings.HasPrefix(value, "\n") ||
		(len(trimmed) > 0 && strings.ContainsRune("=+-@", rune(trimmed[0])))
}

func quoteCell(value string) string {
	if risky(value) || strings.HasPrefix(value, "'") {
		return "'" + value
	}
	return value
}

func unquoteCell(value string) string {
	if strings.HasPrefix(value, "'") &&
		(risky(value[1:]) || strings.HasPrefix(value[1:], "'")) {
		return value[1:]
	}
	return value
}

// Encode сохраняет технический формат для ?format=api:
// UTF-8 без BOM, запятые, целые копейки.
func Encode(items []domain.Transaction) ([]byte, error) {
	var buf bytes.Buffer
	writer := csv.NewWriter(&buf)

	if err := writer.Write(columns); err != nil {
		return nil, err
	}

	for _, tx := range items {
		row := []string{
			tx.Date,
			quoteCell(tx.Category),
			quoteCell(tx.Description),
			strconv.Itoa(tx.Amount),
		}

		if err := writer.Write(row); err != nil {
			return nil, err
		}
	}

	writer.Flush()
	return buf.Bytes(), writer.Error()
}
