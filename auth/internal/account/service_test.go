package account

import (
	"context"
	"database/sql"
	"testing"

	pb "example.com/finance-services/common/auth/v1"
	"example.com/finance-services/common/session"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type memory struct {
	email string
	hash  string
}

func (m *memory) Create(_ context.Context, email, hash string) (int64, error) {
	m.email = email
	m.hash = hash
	return 7, nil
}

func (m *memory) Find(_ context.Context, email string) (int64, string, error) {
	if email != m.email {
		return 0, "", sql.ErrNoRows
	}
	return 7, m.hash, nil
}

func TestRegistrationAndLogin(t *testing.T) {
	t.Setenv("JWT_SECRET", "only-for-tests-012345678901234567890")

	tokens, err := session.FromEnv()
	if err != nil {
		t.Fatal(err)
	}

	store := &memory{}
	svc := Service{Store: store, Tokens: tokens}
	ctx := context.Background()

	input := &pb.Credentials{
		Email:    "User@example.test",
		Password: "a demo password",
	}

	result, err := svc.Register(ctx, input)
	if err != nil {
		t.Fatal("register:", err)
	}
	if result.GetAccessToken() == "" {
		t.Fatal("registration returned an empty token")
	}
	if store.hash == input.Password {
		t.Fatal("password was stored without hashing")
	}

	if _, err := svc.Login(ctx, input); err != nil {
		t.Fatal("login:", err)
	}

	input.Password = "wrong password"
	_, err = svc.Login(ctx, input)
	if status.Code(err) != codes.Unauthenticated {
		t.Fatalf("wrong password: got %v, want Unauthenticated", err)
	}
}
