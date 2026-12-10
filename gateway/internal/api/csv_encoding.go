package api

import (
	"bytes"
	"errors"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
)

// Use binary only when the caller explicitly prefers it; keep the usual CSV contract for */*.
func binaryCSVRequested(accept string) bool {
	binary, text := 0.0, 0.0
	for _, token := range strings.Split(accept, ",") {
		mt, params, err := mime.ParseMediaType(strings.TrimSpace(token))
		if err != nil {
			continue
		}
		q := 1.0
		if s, ok := params["q"]; ok {
			q, err = strconv.ParseFloat(s, 64)
			if err != nil || !(q >= 0 && q <= 1) {
				continue
			}
		}
		switch mt {
		case "application/octet-stream":
			binary = max(q, binary)
		case "text/csv":
			text = max(q, text)
		}
	}
	return binary > 0 && binary >= text
}

func importCSVBytes(r *http.Request, data []byte) ([]byte, error) {
	normalize := func(s string) string {
		switch strings.ToLower(strings.TrimSpace(s)) {
		case "utf8", "utf-8":
			return "utf-8"
		case "cp1251", "windows-1251":
			return "windows-1251"
		default:
			return strings.ToLower(strings.TrimSpace(s))
		}
	}
	encoding := normalize(r.URL.Query().Get("encoding"))
	if ct := r.Header.Get("Content-Type"); ct != "" {
		mt, params, err := mime.ParseMediaType(ct)
		if err != nil {
			return nil, errors.New("некорректный Content-Type")
		}
		if strings.HasPrefix(mt, "multipart/") {
			return nil, errors.New("передайте сам CSV-файл в теле запроса")
		}
		charset := normalize(params["charset"])
		if encoding != "" && charset != "" && encoding != charset {
			return nil, errors.New("кодировка в параметре encoding и в Content-Type различается")
		}
		if encoding == "" {
			encoding = charset
		}
	}
	if bytes.Contains(data, []byte{0}) || bytes.HasPrefix(data, []byte{0xff, 0xfe}) || bytes.HasPrefix(data, []byte{0xfe, 0xff}) {
		return nil, errors.New("ожидается текстовый CSV в UTF-8 или Windows-1251")
	}
	switch encoding {
	case "", "utf-8":
		if !utf8.Valid(data) {
			return nil, errors.New("CSV не в UTF-8. Для файла из старого Excel выберите Windows-1251")
		}
		return data, nil
	case "windows-1251":
		if bytes.HasPrefix(data, []byte{0xef, 0xbb, 0xbf}) {
			return nil, errors.New("файл содержит метку UTF-8. Выберите UTF-8")
		}
		if bytes.IndexByte(data, 0x98) >= 0 {
			return nil, errors.New("в CSV есть байт, не определённый в Windows-1251")
		}
		return charmap.Windows1251.NewDecoder().Bytes(data)
	default:
		return nil, errors.New("поддерживаются только UTF-8 и Windows-1251")
	}
}
