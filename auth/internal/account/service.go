package account

import (
	"context"
	"database/sql"
	"errors"
	"net/mail"
	"strings"

	pb "example.com/finance-services/common/auth/v1"
	"example.com/finance-services/common/session"
	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/crypto/bcrypt"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type Store interface {
	Create(context.Context, string, string) (int64, error)
	Find(context.Context, string) (int64, string, error)
}

type Postgres struct {
	DB *sql.DB
}

func (p Postgres) Create(ctx context.Context, email, hash string) (int64, error) {
	var id int64
	err := p.DB.QueryRowContext(
		ctx,
		"INSERT INTO finance_users(email,password_hash) VALUES($1,$2) RETURNING id",
		email,
		hash,
	).Scan(&id)

	return id, err
}

func (p Postgres) Find(ctx context.Context, email string) (int64, string, error) {
	var id int64
	var hash string

	err := p.DB.QueryRowContext(
		ctx,
		"SELECT id,password_hash FROM finance_users WHERE email=$1",
		email,
	).Scan(&id, &hash)

	return id, hash, err
}

type Service struct {
	pb.UnimplementedAuthServiceServer
	Store  Store
	Tokens *session.Tokens
}

func credentials(in *pb.Credentials) (string, string, error) {
	email := strings.ToLower(strings.TrimSpace(in.GetEmail()))
	password := in.GetPassword()

	addr, err := mail.ParseAddress(email)
	if err != nil || addr.Address != email || len(email) > 254 ||
		len(password) < 10 || len(password) > 72 {
		return "", "", status.Error(
			codes.InvalidArgument,
			"valid email and password of 10–72 bytes required",
		)
	}

	return email, password, nil
}

func (s *Service) result(id int64) (*pb.Token, error) {
	token, err := s.Tokens.Issue(id)
	if err != nil {
		return nil, status.Error(codes.Internal, "could not issue token")
	}

	return &pb.Token{
		AccessToken: token,
		ExpiresIn:   int64(s.Tokens.TTL.Seconds()),
	}, nil
}

func (s *Service) Register(ctx context.Context, in *pb.Credentials) (*pb.Token, error) {
	email, password, err := credentials(in)
	if err != nil {
		return nil, err
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return nil, status.Error(codes.Internal, "password processing failed")
	}

	id, err := s.Store.Create(ctx, email, string(hash))

	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return nil, status.Error(codes.AlreadyExists, "email already registered")
	}
	if err != nil {
		return nil, status.Error(codes.Internal, "registration failed")
	}

	return s.result(id)
}

// Для неизвестного email тоже выполняем одно сравнение bcrypt.
var dummyHash, _ = bcrypt.GenerateFromPassword(
	[]byte("dummy-sign-in-password"),
	bcrypt.DefaultCost,
)

func (s *Service) Login(ctx context.Context, in *pb.Credentials) (*pb.Token, error) {
	email, password, err := credentials(in)
	if err != nil {
		return nil, err
	}

	id, hash, err := s.Store.Find(ctx, email)
	missing := errors.Is(err, sql.ErrNoRows)

	if missing {
		hash = string(dummyHash)
	} else if err != nil {
		return nil, status.Error(codes.Internal, "login failed")
	}

	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) != nil || missing {
		return nil, status.Error(codes.Unauthenticated, "invalid credentials")
	}

	return s.result(id)
}
