// Package server is the HTTP API. It authenticates people, decides who may
// touch which record, and moves ciphertext; it has no code that decrypts user
// data because it never holds a key that could.
package server

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/Nishan3411/vaultspace/internal/audit"
	"github.com/Nishan3411/vaultspace/internal/authn"
	"github.com/Nishan3411/vaultspace/internal/blob"
	"github.com/Nishan3411/vaultspace/internal/config"
	"github.com/Nishan3411/vaultspace/internal/db"
)

type Server struct {
	cfg      config.Config
	db       *db.DB
	blobs    blob.Store
	keys     *authn.Keyring
	limits   *authn.Limiter
	forward  *audit.Forwarder
	passkeys *webauthn.WebAuthn
	pending  *ttlMap[*pendingLogin]
	ceremony *ttlMap[*webauthn.SessionData]
	reads    *ttlMap[bool] // de-duplicates "file read" audit events
	uploads  keyedMutex
	handler  http.Handler
}

func New(cfg config.Config, d *db.DB, blobs blob.Store, keys *authn.Keyring, fwd *audit.Forwarder, ui http.Handler) (*Server, error) {
	wa, err := webauthn.New(&webauthn.Config{
		RPID: cfg.Host(), RPDisplayName: "VaultSpace", RPOrigins: []string{cfg.PublicOrigin},
	})
	if err != nil {
		return nil, err
	}
	s := &Server{
		cfg: cfg, db: d, blobs: blobs, keys: keys, limits: authn.NewLimiter(), forward: fwd, passkeys: wa,
		pending: newTTLMap[*pendingLogin](), ceremony: newTTLMap[*webauthn.SessionData](), reads: newTTLMap[bool](),
	}
	mux := http.NewServeMux()
	for _, r := range s.routes() {
		mux.Handle(r.Method+" "+r.Pattern, s.guard(r))
	}
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) { writeErr(w, errNotFound) })
	mux.HandleFunc("GET /healthz", s.health)
	if ui != nil {
		mux.Handle("/", ui)
	}
	s.handler = s.outer(mux)
	return s, nil
}

func (s *Server) Handler() http.Handler { return s.handler }

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.db.Read().PingContext(ctx); err != nil {
		http.Error(w, "database unavailable", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// ---------------------------------------------------------------- routes

// Access says what a route demands before its handler runs. Per-object checks
// (is this your file?) happen inside the handler through access().
type Access int

const (
	Public  Access = iota // no session needed
	Account               // valid session; unsafe methods also need the CSRF token
)

type Route struct {
	Method, Pattern string
	Access          Access
	Handler         func(http.ResponseWriter, *http.Request, *Session) error
}

// routes is the single source of truth for the API surface. The authorisation
// matrix test walks this table and fails when a route has no expectations.
func (s *Server) routes() []Route {
	return []Route{
		{"POST", "/api/auth/params", Public, s.authParams},
		{"POST", "/api/auth/register", Public, s.register},
		{"POST", "/api/auth/login", Public, s.login},
		{"POST", "/api/auth/mfa/totp", Public, s.mfaTOTP},
		{"POST", "/api/auth/mfa/recovery-code", Public, s.mfaRecoveryCode},
		{"POST", "/api/auth/mfa/passkey/begin", Public, s.mfaPasskeyBegin},
		{"POST", "/api/auth/mfa/passkey/finish", Public, s.mfaPasskeyFinish},
		{"POST", "/api/auth/recover/start", Public, s.recoverStart},
		{"POST", "/api/auth/recover/finish", Public, s.recoverFinish},
		{"POST", "/api/auth/logout", Account, s.logout},
		{"GET", "/api/session", Account, s.session},

		{"POST", "/api/account/password", Account, s.changePassword},
		{"POST", "/api/account/recovery-key", Account, s.changeRecoveryKey},
		{"PUT", "/api/account/state", Account, s.putState},
		{"GET", "/api/account/mfa", Account, s.mfaStatus},
		{"POST", "/api/account/mfa/totp/begin", Account, s.totpBegin},
		{"POST", "/api/account/mfa/totp/confirm", Account, s.totpConfirm},
		{"POST", "/api/account/mfa/totp/disable", Account, s.totpDisable},
		{"POST", "/api/account/mfa/recovery-codes", Account, s.newRecoveryCodes},
		{"POST", "/api/account/mfa/passkeys/begin", Account, s.passkeyBegin},
		{"POST", "/api/account/mfa/passkeys/finish", Account, s.passkeyFinish},
		{"POST", "/api/account/mfa/passkeys/{id}/remove", Account, s.passkeyRemove},
		{"GET", "/api/devices", Account, s.devices},
		{"DELETE", "/api/devices/{id}", Account, s.revokeDevice},
		{"POST", "/api/devices/revoke-others", Account, s.revokeOtherDevices},
		{"GET", "/api/audit", Account, s.auditList},

		{"POST", "/api/folders", Account, s.createFolder},
		{"GET", "/api/nodes/{id}", Account, s.getNode},
		{"GET", "/api/nodes/{id}/children", Account, s.children},
		{"POST", "/api/nodes/{id}/rename", Account, s.rename},
		{"POST", "/api/nodes/{id}/move", Account, s.move},
		{"POST", "/api/nodes/{id}/trash", Account, s.trash},
		{"POST", "/api/nodes/{id}/restore", Account, s.restore},
		{"DELETE", "/api/nodes/{id}", Account, s.purge},
		{"GET", "/api/trash", Account, s.listTrash},
		{"GET", "/api/index", Account, s.index},
		{"GET", "/api/nodes/{id}/subtree", Account, s.subtree},
		{"POST", "/api/nodes/{id}/rotate", Account, s.rotate},

		{"GET", "/api/files/{id}/versions", Account, s.versions},
		{"POST", "/api/files/{id}/versions/restore", Account, s.restoreVersion},
		{"GET", "/api/files/{id}/contents/{content}/chunks/{index}", Account, s.getChunk},
		{"GET", "/api/uploads", Account, s.listUploads},
		{"POST", "/api/uploads", Account, s.createUpload},
		{"GET", "/api/uploads/{id}", Account, s.getUpload},
		{"PUT", "/api/uploads/{id}/chunks/{index}", Account, s.putChunk},
		{"POST", "/api/uploads/{id}/complete", Account, s.completeUpload},
		{"DELETE", "/api/uploads/{id}", Account, s.abortUpload},

		{"GET", "/api/users/lookup", Account, s.lookupUser},
		{"GET", "/api/shared", Account, s.sharedWithMe},
		{"GET", "/api/nodes/{id}/grants", Account, s.listGrants},
		{"PUT", "/api/nodes/{id}/grants/{user}", Account, s.putGrant},
		{"DELETE", "/api/nodes/{id}/grants/{user}", Account, s.deleteGrant},
		{"GET", "/api/links", Account, s.listLinks},
		{"POST", "/api/nodes/{id}/links", Account, s.createLink},
		{"DELETE", "/api/links/{id}", Account, s.revokeLink},

		{"GET", "/api/public/links/{id}", Public, s.linkInfo},
		{"POST", "/api/public/links/{id}/open", Public, s.linkOpen},
		{"POST", "/api/public/links/{id}/download", Public, s.linkDownload},
		{"GET", "/api/public/links/{id}/chunks/{index}", Public, s.linkChunk},
	}
}

// ---------------------------------------------------------------- middleware

func (s *Server) outer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if s.cfg.Secure() {
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Cache-Control", "no-store")
			h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		}
		rec := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			if p := recover(); p != nil {
				slog.Error("panic", "path", r.URL.Path, "err", p, "stack", string(debug.Stack()))
				if !rec.wrote {
					writeErr(rec, errors.New("panic"))
				}
			}
			if strings.HasPrefix(r.URL.Path, "/api/") {
				// Paths carry random ids only. Query strings and bodies are never logged.
				slog.Info("request", "method", r.Method, "path", r.URL.Path, "status", rec.status, "ms", time.Since(start).Milliseconds())
			}
		}()
		next.ServeHTTP(rec, r)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (w *statusWriter) WriteHeader(code int) {
	if !w.wrote {
		w.status, w.wrote = code, true
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	w.wrote = true
	return w.ResponseWriter.Write(b)
}

func unsafeMethod(m string) bool { return m != http.MethodGet && m != http.MethodHead }

// sameOrigin rejects cross-site writes using the headers browsers set and pages
// cannot forge. Non-browser clients send neither header and are covered by the
// session + CSRF token pair instead.
func (s *Server) sameOrigin(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "", "same-origin", "none":
	default:
		return false
	}
	o := r.Header.Get("Origin")
	return o == "" || o == s.cfg.PublicOrigin
}

func (s *Server) guard(rt Route) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if unsafeMethod(r.Method) && !s.sameOrigin(r) {
			writeErr(w, fail(http.StatusForbidden, "cross_origin", "This request came from another site."))
			return
		}
		var sess *Session
		if rt.Access == Account {
			var err error
			if sess, err = s.authenticate(r); err != nil {
				writeErr(w, err)
				return
			}
			if unsafeMethod(r.Method) && !authn.Equal(r.Header.Get("X-CSRF-Token"), sess.CSRF) {
				writeErr(w, fail(http.StatusForbidden, "csrf", "The security token is missing or out of date. Reload the page."))
				return
			}
		}
		if err := rt.Handler(w, r, sess); err != nil {
			writeErr(w, err)
		}
	})
}

// clientIP uses the socket address unless the operator says a reverse proxy
// sets X-Forwarded-For; then the last entry is the one that proxy added.
func (s *Server) clientIP(r *http.Request) string {
	if s.cfg.TrustProxy {
		if xs := strings.Split(r.Header.Get("X-Forwarded-For"), ","); len(xs) > 0 {
			if ip := net.ParseIP(strings.TrimSpace(xs[len(xs)-1])); ip != nil {
				return ip.String()
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// txn is a write transaction that remembers which audit events to forward once
// it has committed, so the collector never hears about work that rolled back.
type txn struct {
	*sql.Tx
	events []audit.Event
}

func (s *Server) tx(ctx context.Context, fn func(*txn) error) error {
	t := &txn{}
	if err := s.db.Tx(ctx, func(raw *sql.Tx) error {
		t.Tx = raw
		return fn(t)
	}); err != nil {
		return err
	}
	for _, e := range t.events {
		s.forward.Send(e)
	}
	return nil
}

// record appends the event to the audit chain of every listed account.
func (s *Server) record(ctx context.Context, tx *txn, e audit.Event, accounts ...string) error {
	seen := map[string]bool{}
	for _, id := range accounts {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out, err := audit.Append(ctx, tx.Tx, id, e)
		if err != nil {
			return err
		}
		if len(seen) == 1 {
			tx.events = append(tx.events, out)
		}
	}
	return nil
}

func (s *Server) event(r *http.Request, sess *Session, action, target string, detail map[string]string) audit.Event {
	e := audit.Event{Action: action, Target: target, IP: s.clientIP(r), Detail: detail, Actor: "unknown"}
	if sess != nil {
		e.Actor, e.Session = sess.Email, sess.ID
	}
	return e
}

// ---------------------------------------------------------------- small helpers

// ttlMap holds short-lived state: half-finished logins and WebAuthn ceremonies.
type ttlMap[V any] struct {
	mu sync.Mutex
	m  map[string]ttlEntry[V]
}

type ttlEntry[V any] struct {
	v   V
	exp time.Time
}

func newTTLMap[V any]() *ttlMap[V] { return &ttlMap[V]{m: map[string]ttlEntry[V]{}} }

func (t *ttlMap[V]) put(k string, v V, ttl time.Duration) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	if len(t.m) > 10_000 {
		for k, e := range t.m {
			if now.After(e.exp) {
				delete(t.m, k)
			}
		}
	}
	t.m[k] = ttlEntry[V]{v, now.Add(ttl)}
}

func (t *ttlMap[V]) get(k string) (V, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	e, ok := t.m[k]
	if !ok || time.Now().After(e.exp) {
		delete(t.m, k)
		var zero V
		return zero, false
	}
	return e.v, true
}

// take returns the value and removes it, so it can be used only once.
func (t *ttlMap[V]) take(k string) (V, bool) {
	v, ok := t.get(k)
	t.mu.Lock()
	delete(t.m, k)
	t.mu.Unlock()
	return v, ok
}

// keyedMutex serialises work on one upload without blocking the others.
type keyedMutex struct {
	mu sync.Mutex
	m  map[string]*keyLock
}

type keyLock struct {
	sync.Mutex
	users int
}

func (k *keyedMutex) lock(key string) (unlock func()) {
	k.mu.Lock()
	if k.m == nil {
		k.m = map[string]*keyLock{}
	}
	l := k.m[key]
	if l == nil {
		l = &keyLock{}
		k.m[key] = l
	}
	l.users++
	k.mu.Unlock()
	l.Lock()
	return func() {
		l.Unlock()
		k.mu.Lock()
		if l.users--; l.users == 0 {
			delete(k.m, key)
		}
		k.mu.Unlock()
	}
}

const timeLayout = "2006-01-02T15:04:05.000Z"

// stamp formats times so that string comparison in SQL is chronological.
func stamp(t time.Time) string { return t.UTC().Format(timeLayout) }
func now() string              { return stamp(time.Now()) }
