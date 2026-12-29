package server

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/mail"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// apiError is an expected failure with a stable code for the client and a
// sentence for the person.
type apiError struct {
	Status  int    `json:"-"`
	Code    string `json:"code"`
	Message string `json:"message"`
	Retry   int    `json:"retryAfter,omitempty"`
}

func (e *apiError) Error() string { return e.Code + ": " + e.Message }

func fail(status int, code, msg string) *apiError {
	return &apiError{Status: status, Code: code, Message: msg}
}

func invalid(format string, a ...any) *apiError {
	return fail(http.StatusBadRequest, "invalid", fmt.Sprintf(format, a...))
}

func conflict(code, msg string) *apiError { return fail(http.StatusConflict, code, msg) }

func tooMany(wait time.Duration) *apiError {
	e := fail(http.StatusTooManyRequests, "rate_limited", "Too many attempts. Wait a while and try again.")
	e.Retry = int(wait.Seconds()) + 1
	return e
}

var (
	errNotFound = fail(http.StatusNotFound, "not_found", "That item does not exist, or you do not have access to it.")
	errNoAuth   = fail(http.StatusUnauthorized, "unauthenticated", "Please sign in.")
	errReadOnly = fail(http.StatusForbidden, "forbidden", "Your access to this item does not allow that.")
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Debug("response not delivered", "err", err)
	}
}

func ok(w http.ResponseWriter, v any) error {
	writeJSON(w, http.StatusOK, v)
	return nil
}

func done(w http.ResponseWriter) error {
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func writeErr(w http.ResponseWriter, err error) {
	var e *apiError
	if !errors.As(err, &e) {
		slog.Error("internal error", "err", err)
		e = fail(http.StatusInternalServerError, "internal", "Something went wrong on the server.")
	}
	if e.Retry > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(e.Retry))
	}
	writeJSON(w, e.Status, map[string]any{"error": e})
}

const (
	bodyDefault = 256 << 10
	bodyLarge   = 32 << 20
)

// readJSON is strict: right content type, bounded size, no unknown fields, one value.
func readJSON(w http.ResponseWriter, r *http.Request, limit int64, into any) error {
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		return fail(http.StatusUnsupportedMediaType, "content_type", "Send application/json.")
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	d.DisallowUnknownFields()
	if err := d.Decode(into); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return fail(http.StatusRequestEntityTooLarge, "too_large", "The request is too large.")
		}
		return invalid("The request body is not valid: %v", err)
	}
	if _, err := d.Token(); err != io.EOF {
		return invalid("The request body has trailing data.")
	}
	return nil
}

// ---------------------------------------------------------------- validation

var uuidRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func checkID(names ...string) error {
	for _, v := range names {
		if !uuidRe.MatchString(v) {
			return invalid("Malformed id.")
		}
	}
	return nil
}

func normEmail(s string) (string, error) {
	s = strings.ToLower(strings.TrimSpace(s))
	a, err := mail.ParseAddress(s)
	if err != nil || a.Address != s || len(s) > 254 {
		return "", invalid("That email address is not valid.")
	}
	return s, nil
}

// checkBox checks that a value is base64url with a plausible decoded size. It
// is all the server can say about ciphertext.
func checkBox(what, v string, min, max int) error {
	b, err := base64.RawURLEncoding.DecodeString(v)
	if err != nil || len(b) < min || len(b) > max {
		return invalid("%s has the wrong format or size.", what)
	}
	return nil
}

const (
	boxOverhead = 24 + 16                 // XChaCha20-Poly1305 nonce and tag
	wrappedKey  = 32 + boxOverhead        // a wrapped 256-bit key
	nameMin     = 32 + boxOverhead        // names are padded to 32-byte steps
	nameMax     = 4096 + 32 + boxOverhead // about 1000 characters of any script
	metaMax     = 4096
	sealedKey   = 32 + 48 // crypto_box_seal of a 256-bit key
)

func checkWrapped(what, v string) error { return checkBox(what, v, wrappedKey, wrappedKey) }
