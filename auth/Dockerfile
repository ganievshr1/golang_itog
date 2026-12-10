FROM golang:1.26-alpine AS builder

WORKDIR /src
COPY common/ ./common/
COPY auth/go.mod auth/go.sum ./auth/

WORKDIR /src/auth
RUN go mod download

COPY auth/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/auth ./cmd/auth

FROM alpine:3.23

WORKDIR /app
COPY --from=builder /out/auth ./auth

USER nobody
CMD ["./auth"]