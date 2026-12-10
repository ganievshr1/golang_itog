"""Проверка двух форматов CSV на учебных аккаунтах."""

import argparse
import csv
import io
import json
import secrets
from collections import Counter
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="http://127.0.0.1:8088")
    base = parser.parse_args().base.rstrip("/")

    client = build_opener(ProxyHandler({}))
    root = Path(__file__).resolve().parents[1]

    imp = "/api/transactions/import.csv"
    exp = "/api/transactions/export.csv"
    report = "/api/reports/summary?from=2026-12-01&to=2026-12-31"

    def request(path, token="", data=None, expected=200, accept="*/*"):
        headers = {"Accept": accept}

        if token:
            headers["Authorization"] = "Bearer " + token

        if isinstance(data, dict):
            headers["Content-Type"] = "application/json"
            data = json.dumps(data).encode("utf-8")
        elif isinstance(data, bytes):
            headers["Content-Type"] = "text/csv"

        req = Request(base + path, data=data, headers=headers)

        try:
            res = client.open(req, timeout=12)
        except HTTPError as exc:
            res = exc

        with res:
            body = res.read()

            if res.status != expected:
                raise RuntimeError(
                    f"{path}: HTTP {res.status}, ожидался {expected}, "
                    f"ответ {body[:180]!r}"
                )

            if res.headers.get_content_type() == "application/json":
                return json.loads(body)

            return body, res.headers

    def account():
        data = {
            "email": "csv-" + secrets.token_hex(8) + "@example.test",
            "password": secrets.token_urlsafe(24),
        }
        return request("/auth/register", data=data, expected=201)["access_token"]

    def check(value, label):
        if not value:
            raise RuntimeError(label)
        print("[OK]", label, flush=True)

    a, b = account(), account()

    request(exp, expected=401)
    request(imp, data=b"x", expected=401)
    request(exp + "?format=bad", a, expected=400)

    fixture = (root / "examples" / "import-excel.csv").read_bytes()
    result = request(imp, a, fixture)

    check(
        (result["accepted"], result["rejected"]) == (4, 0),
        "Четыре учебных расхода приняты",
    )

    data, headers = request(exp, a)

    check(
        data.startswith(b"\xef\xbb\xbf")
        and b"\r\n" in data
        and headers.get_content_type() == "text/csv"
        and 'filename="transactions-excel.csv"'
        in headers.get("Content-Disposition", ""),
        "Excel: UTF-8 BOM, CRLF и имя скачиваемого файла",
    )

    rows = csv.DictReader(
        io.StringIO(data.decode("utf-8-sig"), newline=""),
        delimiter=";",
    )

    actual = Counter(
        (r["Дата"], r["Категория"], r["Описание"], r["Сумма, ₽"])
        for r in rows
    )

    expected_rows = Counter({
        ("2026-12-02", "Еда", "Завтрак", "45,50"): 2,
        ("2026-12-01", "Еда", "Обед", "20,00"): 1,
        ("2026-12-01", "Еда", "Ужин", "20,00"): 1,
    })

    check(
        rows.fieldnames == ["Дата", "Категория", "Описание", "Сумма, ₽"]
        and actual == expected_rows,
        "Два завтрака по 45,50 ₽, ужин и обед по 20,00 ₽",
    )

    check(request(report, a)["total"] == 13100, "Отчёт 131,00 ₽")

    binary, binary_headers = request(
        exp + "?format=excel",
        a,
        accept="application/octet-stream",
    )

    check(
        binary == data
        and binary_headers.get_content_type() == "application/octet-stream",
        "Swagger скачивает те же байты",
    )

    machine, machine_headers = request(exp + "?format=api", a)
    machine_rows = csv.DictReader(io.StringIO(machine.decode("utf-8")))

    check(
        machine.startswith(b"date,category,description,amount_kopecks\n")
        and 'filename="transactions.csv"'
        in machine_headers.get("Content-Disposition", "")
        and sorted(int(r["amount_kopecks"]) for r in machine_rows)
        == [2000, 2000, 4550, 4550],
        "Технический CSV: запятые, копейки, без BOM",
    )

    check(
        request(report, b)["total"] == 0,
        "Данные двух пользователей изолированы",
    )

    restored = request(imp, b, data)

    check(
        restored["accepted"] == 4
        and restored["rejected"] == 0
        and request(report, b)["total"] == 13100,
        "Скачанный файл повторно импортирован в пустой аккаунт",
    )

    legacy = (
        "date;category;description;amount_kopecks\r\n"
        "2026-12-01;Еда;Чай;500\r\n"
    ).encode("cp1251")

    request(imp, b, legacy, expected=400)

    check(
        request(imp + "?encoding=windows-1251", b, legacy)["accepted"] == 1,
        "Явный импорт Windows-1251",
    )


if __name__ == "__main__":
    main()