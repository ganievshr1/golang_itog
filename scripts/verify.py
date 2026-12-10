"""Проверка финансового API на отдельных учебных аккаунтах."""

import argparse
import csv
import io
import json
import secrets
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener


parser = argparse.ArgumentParser()
parser.add_argument("--base", default="http://127.0.0.1:8088")
parser.add_argument(
    "--compose",
    action="store_true",
    help="Определить порт через Compose и проверить сохранность после перезапуска Ledger",
)
args = parser.parse_args()

base = args.base.rstrip("/")
if args.compose:
    addr = subprocess.check_output(
        ["docker", "compose", "port", "gateway", "8080"],
        text=True,
    ).strip()
    base = "http://" + addr

client = build_opener(ProxyHandler({}))
token = ""
steps = []


def call(method, path, status, data=None, bearer=None):
    raw = isinstance(data, bytes)

    if raw:
        payload = data
    elif data is None:
        payload = None
    else:
        payload = json.dumps(data).encode("utf-8")

    headers = {"Content-Type": "text/csv" if raw else "application/json"}
    access = token if bearer is None else bearer
    if access:
        headers["Authorization"] = "Bearer " + access

    req = Request(base + path, data=payload, headers=headers, method=method)

    try:
        res = client.open(req, timeout=12)
    except HTTPError as exc:
        res = exc

    with res:
        body = res.read().decode("utf-8")

        if res.status != status:
            raise RuntimeError(
                f"{method} {path}: ожидался HTTP {status}, "
                f"получен {res.status}: {body[:180]}"
            )

        if res.headers.get_content_type() == "application/json":
            result = json.loads(body)
        else:
            result = body

    if status >= 400:
        if not isinstance(result, dict) or not isinstance(result.get("error"), str):
            raise RuntimeError(f"{path}: нет JSON-поля error")
        if not result["error"]:
            raise RuntimeError(f"{path}: пустое сообщение об ошибке")

    steps.append(f"{method} {path} → {status}")
    return result


def require(condition, label):
    if not condition:
        raise RuntimeError(label)
    print("[OK]", label, flush=True)


def account():
    return {
        "email": "final-" + secrets.token_hex(8) + "@example.test",
        "password": secrets.token_urlsafe(24),
    }


a, b = account(), account()

tx = "/api/transactions"
bu = "/api/budgets"
rp = "/api/reports/summary?from=2026-12-01&to=2026-12-31"

item = {
    "category": "Еда",
    "amount": 25000,
    "description": "Обед",
    "date": "2026-12-01",
}

require(call("GET", "/ping", 200).strip() == "pong", "Gateway /ping")

for method, path in [
    ("GET", bu),
    ("POST", bu),
    ("GET", tx),
    ("POST", tx),
    ("GET", rp),
    ("POST", tx + "/bulk"),
    ("POST", tx + "/import.csv"),
    ("GET", tx + "/export.csv"),
]:
    call(method, path, 401)

require(True, "Восемь проверенных финансовых операций требуют JWT")

call("POST", "/auth/register", 201, a)
call("POST", "/auth/register", 409, a)
call("POST", "/auth/login", 401, dict(a, password="incorrect-password"))

token = call("POST", "/auth/login", 200, a)["access_token"]

call("POST", bu, 201, {"category": "Еда", "limit": 90000})
call("POST", bu, 201, {"category": "Еда", "limit": 100000})

require(
    call("GET", bu, 200) == [{"category": "Еда", "limit": 100000}],
    "UPSERT оставил один бюджет на 1000 ₽",
)

call("POST", tx, 400, dict(item, amount=0))
call("POST", tx, 201, item)
call("POST", tx, 409, dict(item, amount=75001))

first = call("GET", rp, 200)
require(first["total"] == 25000, "Первый отчёт 250 ₽")
require(call("GET", rp, 200) == first, "Повторный отчёт совпал")

header = "date,category,description,amount_kopecks\n"
content = (
    header
    + "2026-12-02,Еда,Завтрак,12550\n"
    + "2026-12-02,Еда,Ошибка,NaN\n"
).encode("utf-8")

imported = call("POST", tx + "/import.csv", 200, content)

require(
    (imported["accepted"], imported["rejected"], imported["errors"][0]["index"])
    == (1, 1, 1),
    "CSV принял строку 0 и отклонил строку 1",
)

call("POST", tx + "/import.csv", 400, b"bad,header\n")

bulk = call(
    "POST",
    tx + "/bulk?workers=2",
    200,
    [dict(item, category="Транспорт", amount=7500), dict(item, amount=-1)],
)

require(
    (bulk["accepted"], bulk["rejected"]) == (1, 1),
    "Bulk вернул одну принятую и одну отклонённую запись",
)

report = call("GET", rp, 200)
by_category = {row["category"]: row for row in report["items"]}

require(
    report["total"] == 45050
    and by_category["Еда"]["budget_percent"] == 37.55
    and by_category["Транспорт"]["budget_percent"] is None,
    "Отчёт 450,50 ₽, Еда 37,55%, Транспорт без лимита",
)

exported = call("GET", tx + "/export.csv", 200)
require(exported.startswith("\ufeff"), "В Excel-файле есть UTF-8 BOM")

reader = csv.DictReader(
    io.StringIO(exported.removeprefix("\ufeff")),
    delimiter=";",
)
rows = list(reader)

require(
    reader.fieldnames == ["Дата", "Категория", "Описание", "Сумма, ₽"]
    and sorted(
        (r["Категория"], r["Описание"], r["Сумма, ₽"]) for r in rows
    ) == [
        ("Еда", "Завтрак", "125,50"),
        ("Еда", "Обед", "250,00"),
        ("Транспорт", "Обед", "75,00"),
    ],
    "В Excel три расхода, рубли и кириллица совпали",
)

machine = call("GET", tx + "/export.csv?format=api", 200)

require(
    machine.startswith(header)
    and sorted(
        int(r["amount_kopecks"])
        for r in csv.DictReader(io.StringIO(machine))
    ) == [7500, 12550, 25000],
    "Технический CSV возвращает целые копейки без BOM",
)

call("GET", tx + "/export.csv?format=bad", 400)
call("GET", "/api/reports/summary?from=bad&to=bad", 400)

other = call("POST", "/auth/register", 201, b)["access_token"]

require(
    call("GET", tx, 200, bearer=other) == []
    and call("GET", bu, 200, bearer=other) == []
    and call("GET", rp, 200, bearer=other)["total"] == 0,
    "Второй пользователь изолирован",
)

call("POST", bu, 201, {"category": "Еда", "limit": 100}, bearer=other)
call("POST", tx, 201, dict(item, amount=100), bearer=other)

require(
    call("GET", rp, 200, bearer=other)["total"] == 100
    and call("GET", rp, 200)["total"] == 45050,
    "Одинаковые категория и период у двух пользователей дают разные отчёты",
)

if args.compose:
    subprocess.run(["docker", "compose", "restart", "ledger"], check=True)

    for _ in range(60):
        try:
            if call("GET", "/ready", 200).strip() == "ready":
                break
        except (RuntimeError, URLError, TimeoutError):
            pass
        time.sleep(0.5)
    else:
        raise RuntimeError("Ledger не вернулся в состояние ready после перезапуска")

    require(
        len(call("GET", tx, 200)) == 3,
        "После перезапуска Ledger записи сохранились",
    )

Path("evidence").mkdir(exist_ok=True)
Path("evidence/http-checks.txt").write_text(
    "\n".join(steps) + "\n",
    encoding="utf-8",
)

print("ИТОГ: HTTP-проверки итогового проекта прошли")