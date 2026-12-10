#!/usr/bin/env bash
set -euo pipefail
bundle=$(cd "$(dirname "$0")/.." && pwd)
root=${1:-$PWD}; cd "$root"; root=$PWD
[[ -f docker-compose.yml && -f gateway/go.mod && -f ledger/go.mod ]] || { echo 'Запустите из корня finance-services'; exit 1; }
umask 077
cache="${XDG_STATE_HOME:-$HOME/.local/state}/finance-app-updates"
mkdir -p "$cache"; backup=$(mktemp -d "$cache/source.XXXXXXXX")
while IFS= read -r n; do
  if [[ -f "$n" ]]; then mkdir -p "$backup/$(dirname "$n")"; cp -p "$n" "$backup/$n"; fi
  mkdir -p "$(dirname "$n")"; cp "$bundle/$n" "$n"
done < "$bundle/update-files.txt"
printf 'Резервная копия заменённых файлов: %s\n' "$backup"
if [[ ! -s .env ]];then sh scripts/init-env.sh;fi
docker compose up -d --build --wait gateway
addr=$(docker compose port gateway 8080 | head -1); port=${addr##*:}
curl --noproxy '*' -fsS --max-time 8 "http://127.0.0.1:$port/ready"
python3 scripts/check-delete.py "http://127.0.0.1:$port"
swagger=$(python3 - <<'PY'
import socket
for p in range(8090,8190):
 with socket.socket() as s:
  try:s.bind(('127.0.0.1',p))
  except OSError:continue
  print(p);break
else:raise SystemExit('Нет свободного порта для Swagger в диапазоне 8090–8189')
PY
)
nohup python3 tools/Finance-Swagger-CSV.zip --port "$swagger" --gateway-port "$port" >"$backup/swagger.log" 2>&1 < /dev/null &
pid=$!
for i in {1..30}; do curl --noproxy '*' -fsS "http://127.0.0.1:$swagger/openapi.yaml" 2>/dev/null | grep -F '/api/transactions/{id}' >/dev/null && break; sleep .2; done
if kill -0 "$pid" 2>/dev/null; then echo "Swagger с удалением: http://127.0.0.1:$swagger/docs/";else cat "$backup/swagger.log";fi
echo 'PostgreSQL, существующие учётные записи и .env сохранены.'
bash scripts/update-existing-sheet.sh
