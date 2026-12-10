package session

import (
	"context"
	"errors"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const issuer = "finance-auth"
const audience = "finance-api"

type Tokens struct {
	key []byte
	TTL time.Duration
}

func FromEnv() (*Tokens, error) {
	key := os.Getenv("JWT_SECRET")
	if len(key) < 32 {
		return nil, errors.New("JWT_SECRET must contain at least 32 bytes")
	}

	ttl := time.Hour
	if value := os.Getenv("JWT_TTL"); value != "" {
		parsed, err := time.ParseDuration(value)
		if err != nil || parsed < time.Minute || parsed > 24*time.Hour {
			return nil, errors.New("JWT_TTL must be between 1m and 24h")
		}
		ttl = parsed
	}

	return &Tokens{key: []byte(key), TTL: ttl}, nil
}

func (t *Tokens) Issue(id int64) (string, error) {
	now := time.Now()

	claims := jwt.RegisteredClaims{
		Issuer:    issuer,
		Subject:   strconv.FormatInt(id, 10),
		Audience:  jwt.ClaimStrings{audience},
		IssuedAt:  jwt.NewNumericDate(now),
		ExpiresAt: jwt.NewNumericDate(now.Add(t.TTL)),
	}

	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(t.key)
}

func (t *Tokens) Owner(header string) (int64, error) {
	parts := strings.Fields(header)
	invalid := errors.New("invalid or expired bearer token")

	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || len(parts[1]) > 4096 {
		return 0, invalid
	}

	var claims jwt.RegisteredClaims
	token, err := jwt.ParseWithClaims(
		parts[1],
		&claims,
		func(*jwt.Token) (any, error) {
			return t.key, nil
		},
		jwt.WithValidMethods([]string{"HS256"}),
		jwt.WithIssuer(issuer),
		jwt.WithAudience(audience),
		jwt.WithExpirationRequired(),
		jwt.WithIssuedAt(),
	)

	if err != nil || !token.Valid {
		return 0, invalid
	}

	id, err := strconv.ParseInt(claims.Subject, 10, 64)
	if err != nil || id <= 0 {
		return 0, invalid
	}

	return id, nil
}

type ownerKey struct{}

func WithOwner(ctx context.Context, id int64) context.Context {
	return context.WithValue(ctx, ownerKey{}, id)
}

func OwnerID(ctx context.Context) int64 {
	id, _ := ctx.Value(ownerKey{}).(int64)
	return id
}
