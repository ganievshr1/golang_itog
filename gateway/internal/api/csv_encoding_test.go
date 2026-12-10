package api

import (
	"bytes"
	"net/http/httptest"
	"testing"

	"golang.org/x/text/encoding/charmap"
)

func TestCSVCharsets(t *testing.T) {
	legacy, _ := charmap.Windows1251.NewEncoder().Bytes([]byte("Чай, ёж"))
	for _, tc := range []struct {
		name, query, ct string
		in              []byte
		want            string
		ok              bool
	}{
		{"UTF8", "", "text/csv", []byte("Чай, ₽"), "Чай, ₽", true},
		{"legacy parameter", "?encoding=windows-1251", "application/octet-stream", legacy, "Чай, ёж", true},
		{"legacy content type", "", "text/csv; charset=windows-1251", legacy, "Чай, ёж", true},
		{"undeclared legacy", "", "text/csv", legacy, "", false},
		{"BOM mismatch", "?encoding=cp1251", "text/csv", []byte("\uFEFFЕда"), "", false},
		{"charset mismatch", "?encoding=utf-8", "text/csv; charset=cp1251", legacy, "", false},
		{"utf16", "", "text/csv", []byte{0xff, 0xfe, 0x65, 0}, "", false},
		{"invalid cp1251", "?encoding=windows-1251", "text/csv", []byte{0x98}, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("POST", "/import"+tc.query, nil)
			r.Header.Set("Content-Type", tc.ct)
			got, err := importCSVBytes(r, tc.in)
			if (err == nil) != tc.ok || tc.ok && !bytes.Equal(got, []byte(tc.want)) {
				t.Fatal(string(got), err)
			}
		})
	}
}
func TestCSVDownloadNegotiation(t *testing.T) {
	for accept, want := range map[string]bool{"": false, "*/*": false, "text/csv": false, "application/octet-stream": true, "application/octet-stream;q=0, text/csv": false, "application/octet-stream;q=0.1,text/csv;q=0.9": false} {
		if binaryCSVRequested(accept) != want {
			t.Error(accept)
		}
	}
}
