#!/bin/sh
set -eu
mkdir -p evidence
out=$(cd evidence && pwd)
printf 'mode: atomic\n' > "$out/cover.tmp"
for m in common auth gateway ledger; do
  go -C "$m" test -race -count=1 -covermode=atomic -coverprofile="$out/$m.out" ./...
  sed '1d' "$out/$m.out" >> "$out/cover.tmp"
  go -C "$m" vet ./...
done
go -C ledger test -race -count=1 -tags=integration -v .
mv "$out/cover.tmp" "$out/cover.out"