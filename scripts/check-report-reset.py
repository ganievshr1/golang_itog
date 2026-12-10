"""Проверка удаления и пересчёта по HTTP только на новых учебных аккаунтах."""
import argparse
import json
import secrets
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener, ProxyHandler, Request

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--base", default="http://127.0.0.1:8088")
base = parser.parse_args().base.rstrip("/")
client = build_opener(ProxyHandler({}))

def call(method, path, status, token=None, body=None):
    headers = {"Content-Type": "application/json"}
    if token: headers["Authorization"] = "Bearer " + token
    req = Request(base + path, method=method, headers=headers,
                  data=json.dumps(body).encode() if body is not None else None)
    try: resp = client.open(req, timeout=10)
    except HTTPError as exc: resp = exc
    with resp:
        data = resp.read()
        if resp.status != status: raise RuntimeError(f"{method} {path}: {resp.status}, expected {status}")
        return json.loads(data) if data else None

def check(ok, label):
    if not ok: raise RuntimeError(label)
    print("[OK]", label)

def account():
    return call("POST", "/auth/register", 201, body={
        "email":"report-"+secrets.token_hex(8)+"@example.test","password":secrets.token_urlsafe(24)
    })["access_token"]

bp, tx = "/api/budgets", "/api/transactions"
rp = "/api/reports/summary?from=2026-12-01&to=2026-12-31"
def deletion(name, limit):
    return bp+"?"+urlencode({"category":name,"expected_limit":limit})
def report(t): return call("GET",rp,200,t)
def bycategory(r): return {x["category"]:x for x in r["items"]}
def add(t, name, amount):
    return call("POST", tx, 201, t, {"date":"2026-12-10","category":name,"amount":amount,"description":"Проверка"})["id"]

a,b=account(),account()
for t in (a,b): call("POST",bp,201,t,{"category":"Еда","limit":100000})
call("POST",bp,201,a,{"category":"Проезд","limit":20000})
x=add(a,"Еда",25000)
report(a);call("GET",bp,200,a);report(a)
d=deletion("Еда",100000)
call("DELETE",d,401);call("DELETE",deletion("Проезд",20000),404,b)
call("DELETE",deletion("Еда",99999),409,a)
check(len(call("GET",bp,200,a))==2,"Чужой аккаунт и устаревший лимит не удаляют бюджет")
call("DELETE",d,204,a)
r=report(a); rows=bycategory(r)
check(r["total"]==25000 and rows["Еда"]["budget_limit"] == 0 and rows["Еда"]["budget_percent"] is None,"Удаление бюджета сохраняет трату, лимит сразу 0, процент пуст")
check(rows["Проезд"]["budget_limit"]==20000 and len(call("GET",bp,200,b))==1,"Другие категории и одноимённый бюджет другого пользователя сохранены")
call("DELETE",tx+"/"+str(x),204,a)
r=report(a)
check(r["total"]==0 and set(bycategory(r))=={"Проезд"},"После удаления траты остался только действующий бюджет")
y=add(a,"Проезд",3000)
call("DELETE",tx+"/"+str(y),204,a)
check(bycategory(report(a))["Проезд"]["amount"]==0,"При удалении траты до бюджета активный лимит остаётся")
call("DELETE",deletion("Проезд",20000),204,a)
r=report(a);check(r["total"]==0 and r["items"]==[] and call("GET",bp,200,a)==[],"При удалении последнего бюджета и траты раздел пуст, итог ноль")
call("DELETE",deletion("Проезд",20000),404,a)

# Даты ограничивают сумму отчёта, но не список категорий пользователя.
older = call("POST", tx, 201, a, {
    "date":"2026-11-30", "category":"Книги", "amount":30000, "description":"Ноябрь"
})["id"]
rows = bycategory(report(a))
check(rows["Книги"]["amount"] == 0 and rows["Книги"]["budget_limit"] == 0
      and rows["Книги"]["budget_percent"] is None, "Трата вне периода сохраняет категорию, расход за период и лимит равны нулю")
call("DELETE",tx+"/"+str(older),204,a)
check(report(a)["items"]==[] and report(a)["total"]==0,"После удаления единственной траты вне периода категория исчезает")
