#!/usr/bin/env bash
# Run from WSL. This script creates a separate Compose project and synthetic data.
set -euo pipefail
cd "$(dirname "$0")/.."
step(){ printf '\n=== %s ===\n' "$1"; if [[ ${mode:-} == --step ]]; then read -rp 'Enter — показать этот этап ' </dev/tty; fi; }
mode=${1:-}; tmp=$(mktemp -d); project="finredis-$(date +%s)-$$"
umask 077
python3 - "$tmp/demo.env" <<'PY'
import pathlib,secrets,sys
pathlib.Path(sys.argv[1]).write_text(f"JWT_SECRET={secrets.token_hex(32)}\nPOSTGRES_PASSWORD={secrets.token_hex(24)}\n")
PY
# Override any project settings inherited from a regular WSL session.
unset DATABASE_URL REDIS_ADDR REDIS_PASSWORD REDIS_DB POSTGRES_USER POSTGRES_DB JWT_SECRET POSTGRES_PASSWORD
export GATEWAY_HOST_PORT=0 LEDGER_METRICS_PORT=0 BUDGET_VERSION_MODE=single REDIS_TRACE=false REDIS_TIMEOUT=250ms REDIS_BREAKER_COOLDOWN=3s
dc(){ docker compose --env-file "$tmp/demo.env" -p "$project" -f docker-compose.yml "$@"; }
cleanup(){ dc unpause redis >/dev/null 2>&1 || :; dc down -v >/dev/null || :; rm -rf "$tmp"; }
trap cleanup EXIT
step '1. Пустая тестовая база. Запуск Ledger без Redis'
dc up -d --wait db
dc run --rm --build migrate up
dc up -d --build --no-deps auth ledger gateway
base="http://$(dc port gateway 8080)"; metrics="http://$(dc port ledger 9091)/metrics"
for i in {1..100}; do if curl --noproxy '*' -fsS "$base/ready" > /dev/null 2>&1;then break;fi;sleep .25;done
curl --noproxy '*' -fsS "$base/ready";echo
dc logs --no-color ledger | grep -E 'Redis unavailable|PostgreSQL'
token=$(curl --noproxy '*' -fsS -H 'Content-Type: application/json' --data '{"email":"demo@example.test","password":"Demo-Temporary-Only-823!"}' "$base/auth/register"|python3 -c 'import json,sys;print(json.load(sys.stdin)["access_token"])')
api(){ curl --noproxy '*' -fsS --max-time 6 -H "Authorization: Bearer $token" -H 'Content-Type: application/json' "$@";echo; }
stats(){ curl --noproxy '*' -fsS "$metrics" | awk '/^ledger_(cache_|redis_)/ && $NF+0>0'; }
url="$base/api/reports/summary?from=2026-12-01&to=2026-12-31"
reads(){ api "$url"; api "$base/api/budgets"; }
api --data '{"category":"Еда","limit":100000}' "$base/api/budgets"
api --data '{"category":"Еда","amount":25000,"description":"Обед","date":"2026-12-10"}' "$base/api/transactions"
reads
step '2. Redis запущен. Промах, попадание, время операций и TTL'
dc up -d --wait redis; sleep 3.2; reads; reads; stats
dc exec -T redis sh -c 'for k in $(redis-cli --raw --scan); do printf "%s TTL=" "$k"; redis-cli --raw TTL "$k"; done'
step '3. Redis заморожен. Один таймаут, следующие обращения пропускаются'
dc pause redis
time reads
time reads
stats
step '4. Восстановление без перезапуска Ledger'
dc unpause redis;sleep 3.2;reads;reads;stats
step '5. Redis полностью остановлен. Новая трата сохраняется в PostgreSQL'
dc stop redis
api --data '{"category":"Еда","amount":5000,"description":"Чай","date":"2026-12-10"}' "$base/api/transactions"
reads
dc start redis;sleep 3.2;reads;reads
step '6. Две принятые строки bulk дают одно увеличение версии'
version(){ dc exec -T db psql -U postgres -d cashapp -Atc "select report_version from finance_users where email='demo@example.test'"; }
v=$(version);echo "Версия до bulk: $v"
api --data '[{"category":"Еда","amount":100,"date":"2026-12-10"},{"category":"Еда","amount":200,"date":"2026-12-10"},{"category":"Еда","amount":-1,"date":"2026-12-10"}]' "$base/api/transactions/bulk?workers=4"
after=$(version);echo "Версия после bulk: $after"; test "$after" -eq "$((v+1))"; reads
echo 'Демонстрация завершена. Удаляется только созданный этим запуском учебный стенд.'
