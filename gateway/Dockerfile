FROM golang:1.26-alpine AS builder
WORKDIR /src
COPY common/ ./common/
COPY gateway/go.mod gateway/go.sum ./gateway/
WORKDIR /src/gateway
RUN go mod download
COPY gateway/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/gateway .

FROM alpine:3.23
WORKDIR /app
COPY --from=builder /out/gateway ./gateway
USER nobody
CMD ["./gateway"]