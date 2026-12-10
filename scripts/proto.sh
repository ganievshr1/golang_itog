#!/bin/sh
set -eu
for module in ledger gateway; do
  opt="Mledger/v1/ledger.proto=example.com/finance-services/$module/ledger/v1;ledgerv1"
  protoc -Iproto --go_out="$module" --go_opt=paths=source_relative --go_opt="$opt" \
      --go-grpc_out="$module" --go-grpc_opt=paths=source_relative --go-grpc_opt="$opt" proto/ledger/v1/ledger.proto
done
protoc -Iproto --go_out=common --go_opt=paths=source_relative --go-grpc_out=common --go-grpc_opt=paths=source_relative proto/auth/v1/auth.proto