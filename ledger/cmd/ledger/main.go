package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"example.com/finance-services/common/session"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"example.com/finance-services/ledger/internal/app"
	"example.com/finance-services/ledger/internal/cache"
	"example.com/finance-services/ledger/internal/grpcserver"
	pb "example.com/finance-services/ledger/ledger/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(
		context.Background(),
		os.Interrupt,
		syscall.SIGTERM,
	)
	defer stop()

	metrics := &cache.Metrics{}
	svc, closeFn, err := app.NewWithMetrics(ctx, metrics)
	if err != nil {
		return err
	}
	defer closeFn()

	port := os.Getenv("LEDGER_PORT")
	if port == "" {
		port = "50051"
	}

	listener, err := net.Listen("tcp", net.JoinHostPort("0.0.0.0", port))
	if err != nil {
		return err
	}

	defer listener.Close()
	tokens, err := session.FromEnv()
	if err != nil {
		return err
	}
	addr := os.Getenv("LEDGER_METRICS_ADDR")
	if addr == "" {
		addr = "127.0.0.1:9091"
	}
	ml, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	httpServer := &http.Server{Handler: metrics, ReadHeaderTimeout: 2 * time.Second, WriteTimeout: 3 * time.Second, IdleTimeout: 30 * time.Second}
	defer httpServer.Close()
	metricsDone := make(chan error, 1)
	go func() { metricsDone <- httpServer.Serve(ml) }()
	server := grpc.NewServer(grpc.UnaryInterceptor(func(ctx context.Context, req any, info *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
		if strings.HasPrefix(info.FullMethod, "/grpc.health.v1.Health/") {
			return next(ctx, req)
		}
		headers := metadata.ValueFromIncomingContext(ctx, "authorization")
		if len(headers) != 1 {
			return nil, status.Error(codes.Unauthenticated, "bearer token required")
		}
		id, err := tokens.Owner(headers[0])
		if err != nil {
			return nil, status.Error(codes.Unauthenticated, "invalid token")
		}
		return next(session.WithOwner(ctx, id), req)
	}))
	pb.RegisterLedgerServiceServer(server, grpcserver.New(svc))
	healthpb.RegisterHealthServer(server, health.NewServer())

	done := make(chan error, 1)
	go func() {
		done <- server.Serve(listener)
	}()

	log.Printf("Ledger: gRPC listening on :%s", port)

	select {
	case err := <-metricsDone:
		server.Stop()
		<-done
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case err := <-done:
		return err

	case <-ctx.Done():
		timer := time.AfterFunc(5*time.Second, server.Stop)
		server.GracefulStop()
		timer.Stop()
		return <-done
	}
}
