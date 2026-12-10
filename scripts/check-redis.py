"""Проверка кешей бюджетов и отчётов через HTTP API Gateway."""

import argparse
import json
import secrets
from urllib.request import ProxyHandler, Request, build_opener


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--base", default="http://127.0.0.1:8088")
base = parser.parse_args().base.rstrip("/")
client = build_opener(ProxyHandler({}))


def api(path, token=None, data=None, expected=200):
    headers = {"Accept": "application/json"}

    if token:
        headers["Authorization"] = "Bearer " + token

    body = None
    if data is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(data).encode()

    request = Request(base + path, data=body, headers=headers)

    with client.open(request, timeout=12) as response:
        if response.status != expected:
            raise RuntimeError(
                f"{path}: HTTP {response.status}, ожидался {expected}"
            )
        return json.load(response)


def account():
    user = {
        "email": f"redis-{secrets.token_hex(8)}@example.test",
        "password": secrets.token_urlsafe(24),
    }
    return api("/auth/register", data=user, expected=201)["access_token"]


def check(value, expected, message):
    if value != expected:
        raise RuntimeError(
            f"{message}: получено {value!r}, ожидалось {expected!r}"
        )
    print("[OK]", message)


a, b = account(), account()

budgets = "/api/budgets"
report = "/api/reports/summary?from=2026-12-01&to=2026-12-31"

first = {"category": "Еда", "limit": 100000}
second = {"category": "Еда", "limit": 125000}

api(budgets, a, first, 201)

api(
    "/api/transactions",
    a,
    {
        "category": "Еда",
        "amount": 25000,
        "date": "2026-12-01",
        "description": "Проверка Redis",
    },
    201,
)

check(api(budgets, a), [first], "Первое чтение бюджета A: 1000 ₽")
check(api(budgets, a), [first], "Повторное чтение бюджета A: 1000 ₽")

result = api(report, a)
check(result["total"], 25000, "Первый отчёт A: 250 ₽")
check(api(report, a), result, "Повторный отчёт A совпадает")

check(api(budgets, b), [], "У B список бюджетов пуст")
check(api(report, b)["total"], 0, "У B в отчёте 0 ₽")

api(budgets, a, second, 201)

check(
    api(budgets, a),
    [second],
    "Сразу после изменения лимит A равен 1250 ₽",
)
check(
    api(budgets, b),
    [],
    "Изменение у A сохранило пустой список B",
)

print("Откройте /metrics Ledger и проверьте ledger_cache_lookups_total для report и budgets.")