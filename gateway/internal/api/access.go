package api

import (
	"context"
	"net/http"
	"time"

	auth "example.com/finance-services/common/auth/v1"
	"example.com/finance-services/common/session"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

func Protected(tokens *session.Tokens, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header := r.Header.Get("Authorization")
		if len(r.Header.Values("Authorization")) != 1 {
			header = ""
		}
		if _, err := tokens.Owner(header); err != nil {
			w.Header().Set("WWW-Authenticate", "Bearer")
			writeError(w, http.StatusUnauthorized, "invalid or missing bearer token")
			return
		}
		ctx := metadata.AppendToOutgoingContext(r.Context(), "authorization", header)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
func Credentials(client auth.AuthServiceClient, register bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			methodNotAllowed(w, "POST")
			return
		}
		var input struct {
			Email    string `json:"email"`
			Password string `json:"password"`
		}
		if err := readJSON(w, r, &input); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		call := client.Login
		code := 200
		if register {
			call = client.Register
			code = 201
		}
		out, err := call(ctx, &auth.Credentials{Email: input.Email, Password: input.Password})
		if err != nil {
			st := status.Convert(err)
			switch st.Code() {
			case codes.InvalidArgument:
				writeError(w, 400, st.Message())
			case codes.AlreadyExists:
				writeError(w, 409, st.Message())
			case codes.Unauthenticated:
				writeError(w, 401, "invalid credentials")
			case codes.DeadlineExceeded:
				writeError(w, 504, "request timeout")
			default:
				writeError(w, 500, "internal server error")
			}
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, code, map[string]any{"access_token": out.AccessToken, "token_type": "Bearer", "expires_in": out.ExpiresIn})
	}
}
