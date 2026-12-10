#!/usr/bin/env bash
# Push into the existing bound Apps Script project. Never creates a new spreadsheet.
set -euo pipefail
umask 077
mode=${1:-full}
if [[ "$mode" != full && "$mode" != --report-reset-only ]]; then echo "Допустимый аргумент: --report-reset-only"; exit 2; fi
root=$(cd "$(dirname "$0")/.." && pwd)
state="${XDG_STATE_HOME:-$HOME/.local/state}/finance-sheet-update"; mkdir -p "$state"
target=${FINANCE_SCRIPT_ID:-}
if [[ -z "$target" ]]; then
  printf '%s\n' 'Откройте нужную таблицу → Расширения → Apps Script и скопируйте URL редактора или ID скрипта из Настроек проекта.'
  read -rp 'URL редактора / ID скрипта (Enter — обновить таблицу позже): ' target </dev/tty
fi
if [[ -z "$target" ]]; then echo 'Сервисы обновлены. Чтобы обновить таблицу, выполните bash scripts/update-existing-sheet.sh'; exit 0; fi
id=$(python3 - "$target" <<'PY'
import re,sys
s=sys.argv[1].strip()
m=re.fullmatch(r'https://script\.google\.com/(?:u/\d+/)?(?:home/projects/|d/)([\w-]{20,})(?:/edit)?/?(?:[?#].*)?',s)
if m: print(m.group(1))
elif re.fullmatch(r'[A-Za-z0-9_-]{20,}',s):print(s)
else: sys.exit('Нужен URL редактора Apps Script или ID скрипта. Ссылка на саму таблицу не подходит.')
PY
)
work=$(mktemp -d "$state/update.XXXXXXXX"); mkdir -p "$work/project"; cd "$work/project"
if command -v npx >/dev/null && node -e 'process.exit(Number(process.versions.node.split(".")[0])>=22?0:1)' 2>/dev/null && [[ "$(node -p process.platform)" == linux ]]; then
  clasp(){ npx --yes --package=@google/clasp@3 clasp "$@"; }
  auth="$HOME/.clasprc.json"
else
  mkdir -p "$state/container-home"; auth="$state/container-home/.clasprc.json"
  clasp(){ docker run --rm -i -u "$(id -u):$(id -g)" -e HOME=/home/node -v "$state/container-home:/home/node" -v "$PWD:/work" -w /work node:22-bookworm npx --yes --package=@google/clasp@3 clasp "$@"; }
fi
if [[ ! -s "$auth" ]]; then
  echo 'Войдите в Google по адресу от clasp. Если понадобится, включите Apps Script API в https://script.google.com/home/usersettings'
  clasp login --no-localhost </dev/tty
fi
clasp clone-script "$id"
cp -a "$work/project" "$work/before"
if [[ "$mode" == --report-reset-only ]]; then
  python3 "$root/scripts/merge-report-sheet.py" "$root/sheets" "$id"
else
python3 - "$root/sheets" "$id" <<'PY'
from pathlib import Path
import json,re,sys,shutil
src=Path(sys.argv[1]); conf=json.loads(Path('.clasp.json').read_text())
if conf.get('scriptId')!=sys.argv[2]:sys.exit('Не совпал ID проекта.')
dst=Path(conf.get('rootDir') or '.').resolve()
if not dst.is_relative_to(Path.cwd()):sys.exit('Неверный каталог проекта.')
files=[p for p in dst.rglob('*') if p.suffix.lower() in ('.js','.gs')]
mains=[p for p in files if re.search(r'function\s+sendRow_\s*\(',p.read_text()) and re.search(r'function\s+refreshReport\s*\(',p.read_text())]
if len(mains)!=1:sys.exit('В проекте не найден однозначный основной скрипт учёта трат. Проверьте URL. Облако не изменено.')
main=mains[0]; ext=main.suffix
shutil.copyfile(src/'Code.gs',main)
for name in ['FinanceCsv','ExpenseSync']:
    destname='FinanceCsvActions' if name=='FinanceCsv' else name
    existing=[p for p in files if p.stem in (name,destname)]
    if len(existing)>1:sys.exit('Дублирующееся имя '+name)
    dest=(existing[0].parent if existing else dst)/(destname+ext)
    if existing and existing[0]!=dest: existing[0].unlink()
    shutil.copyfile(src/(name+'.gs'),dest)
html=[p for p in dst.rglob('*.html') if p.stem=='FinanceCsv']
if len(html)>1:sys.exit('Дублирующееся имя FinanceCsv.html')
shutil.copyfile(src/'FinanceCsv.html',html[0] if html else dst/'FinanceCsv.html')
mf=dst/'appsscript.json'; manifest=json.loads(mf.read_text()); required=json.loads((src/'appsscript.json').read_text())['oauthScopes']
if 'oauthScopes' in manifest: 
    manifest['oauthScopes']=list(dict.fromkeys(manifest['oauthScopes']+required)); mf.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
PY
fi
clasp push --force
printf '%s\n' "Предыдущая версия Apps Script сохранена в $work/before" 'Теперь обновите страницу таблицы и нажмите «Личные финансы → Подключить синхронизацию трат и бюджетов».'
