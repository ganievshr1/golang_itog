package session

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestBearer(t *testing.T) {
	t.Setenv("JWT_SECRET", "a-test-only-key-with-32-bytes-or-more")
	keys, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}

	good, err := keys.Issue(7)
	if err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name   string
		iss    string
		aud    string
		expiry time.Time
		ok     bool
	}{
		{"expired", issuer, audience, time.Now().Add(-time.Hour), false},
		{"issuer", "another", audience, time.Now().Add(time.Hour), false},
		{"audience", issuer, "other", time.Now().Add(time.Hour), false},
		{"valid", issuer, audience, time.Now().Add(time.Hour), true},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			claims := jwt.RegisteredClaims{
				Issuer:    test.iss,
				Subject:   "7",
				Audience:  jwt.ClaimStrings{test.aud},
				ExpiresAt: jwt.NewNumericDate(test.expiry),
			}

			raw, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).
				SignedString(keys.key)
			if err != nil {
				t.Fatal(err)
			}

			_, err = keys.Owner("Bearer " + raw)
			if (err == nil) != test.ok {
				t.Fatalf("accepted=%v, want %v, err=%v", err == nil, test.ok, err)
			}
		})
	}

	for _, header := range []string{
		"",
		"Bearer x",
		"Basic " + good,
		"Bearer " + good + "x",
	} {
		if _, err := keys.Owner(header); err == nil {
			t.Fatal("invalid header accepted")
		}
	}

	id, err := keys.Owner("Bearer " + good)
	if err != nil || id != 7 {
		t.Fatalf("id=%d, err=%v", id, err)
	}
}
