#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)

if ! command -v npx >/dev/null; then
  echo 'Установите Node.js 22 с npm или используйте ручной способ из sheets/INSTALL.md.'
  exit 1
fi

state="${XDG_STATE_HOME:-$HOME/.local/state}/finance-final-sheets"
mkdir -p "$state"
cd "$state"

clasp() {
  npx --yes --package=@google/clasp@3 clasp "$@"
}

if [[ ! -s "$HOME/.clasprc.json" ]]; then
  clasp login
fi

if [[ ! -s .clasp.json ]]; then
  clasp create-script --type sheets --title 'Система аналитики личных трат'
fi

cp \
  "$root/sheets/Code.gs" \
  "$root/sheets/CheckGateway.gs" \
  "$root/sheets/ExpenseSync.gs" \
  "$root/sheets/FinanceCsv.html" \
  "$root/sheets/Login.html" \
  "$root/sheets/appsscript.json" \
  .

if [[ -f FinanceCsv.gs ]] && ! cmp -s FinanceCsv.gs "$root/sheets/FinanceCsv.gs"; then
  cp -p FinanceCsv.gs "$state/FinanceCsv.backup-$(date +%s).txt"
fi
mv -f FinanceCsv.gs FinanceCsvActions.gs 2>/dev/null || true
cp "$root/sheets/FinanceCsv.gs" FinanceCsvActions.gs
clasp push --force
clasp open-container