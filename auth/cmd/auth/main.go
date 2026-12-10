package main

import (
	"context"
	"database/sql"
	"log"
	"net"
	"os"
	"time"

	"example.com/finance-services/auth/internal/account"
	pb "example.com/finance-services/common/auth/v1"
	"example.com/finance-services/common/session"
	_ "github.com/jackc/pgx/v5/stdlib"
	"google.golang.org/grpc"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
)

func main() {
	tokens, err := session.FromEnv()
	if err != nil {
		log.Fatal(err)
	}

	db, err := sql.Open("pgx", os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err = db.PingContext(ctx); err != nil {
		log.Fatal(err)
	}

	addr := os.Getenv("AUTH_LISTEN")
	if addr == "" {
		addr = ":50052"
	}

	listener, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatal(err)
	}

	server := grpc.NewServer()

	pb.RegisterAuthServiceServer(server, &account.Service{
		Store:  account.Postgres{DB: db},
		Tokens: tokens,
	})

	healthpb.RegisterHealthServer(server, health.NewServer())

	log.Printf("Auth gRPC listening on %s", addr)
	log.Fatal(server.Serve(listener))
}