FROM golang:1.26-alpine AS builder
WORKDIR /src
COPY common/ ./common/
COPY ledger/go.mod ledger/go.sum ./ledger/
WORKDIR /src/ledger
RUN go mod download
COPY ledger/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ledger ./cmd/ledger

FROM alpine:3.23
WORKDIR /app
COPY --from=builder /out/ledger ./ledger
USER nobody
CMD ["./ledger"]