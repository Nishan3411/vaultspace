package server

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/Nishan3411/vaultspace/internal/authn"
)

// Session is the authenticated caller.
type Session struct {
	ID, UserID, Email, CSRF, RootID string
}

func (s *Server) cookieName() string {
	if s.cfg.Secure() {
		return "__Host-vs_session" // the prefix makes browsers insist on Secure, Path=/ and no Domain
	}
	return "vs_session"
}

func (s *Server) setCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: s.cookieName(), Value: value, Path: "/", MaxAge: maxAge,
		HttpOnly: true, Secure: s.cfg.Secure(), SameSite: http.SameSiteStrictMode,
	})
}

func (s *Server) authenticate(r *http.Request) (*Session, error) {
	c, err := r.Cookie(s.cookieName())
	if err != nil || len(c.Value) != 43 {
		return nil, errNoAuth
	}
	var sess Session
	var lastSeen string
	t := time.Now()
	hash := authn.HashToken(c.Value)
	err = s.db.Read().QueryRowContext(r.Context(), `
		SELECT s.id, s.user_id, u.email, s.csrf, u.root_id, s.last_seen
		FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ? AND s.expires_at > ? AND s.last_seen > ?`,
		hash, stamp(t), stamp(t.Add(-s.cfg.SessionIdle))).
		Scan(&sess.ID, &sess.UserID, &sess.Email, &sess.CSRF, &sess.RootID, &lastSeen)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNoAuth
	}
	if err != nil {
		return nil, err
	}
	if lastSeen < stamp(t.Add(-time.Minute)) {
		err = s.tx(r.Context(), func(tx *txn) error {
			_, err := tx.ExecContext(r.Context(), `UPDATE sessions SET last_seen = ?, ip = ? WHERE id = ?`, stamp(t), s.clientIP(r), sess.ID)
			return err
		})
	}
	return &sess, err
}

func (s *Server) startSession(w http.ResponseWriter, r *http.Request, tx *txn, userID, email, method string) error {
	token := authn.Token()
	id := uuid.NewString()
	t := time.Now()
	ua := r.UserAgent()
	if len(ua) > 300 {
		ua = ua[:300]
	}
	if _, err := tx.ExecContext(r.Context(), `
		INSERT INTO sessions(id, token_hash, user_id, csrf, user_agent, ip, method, created_at, last_seen, expires_at)
		VALUES (?,?,?,?,?,?,?,?,?,?)`,
		id, authn.HashToken(token), userID, authn.Token(), ua, s.clientIP(r), method, stamp(t), stamp(t), stamp(t.Add(s.cfg.SessionTTL))); err != nil {
		return err
	}
	e := s.event(r, &Session{ID: id, Email: email}, "auth.login", "", map[string]string{"method": method})
	if err := s.record(r.Context(), tx, e, userID); err != nil {
		return err
	}
	s.setCookie(w, token, int(s.cfg.SessionTTL.Seconds()))
	return nil
}

// ---------------------------------------------------------------- registration

type kdfParams struct {
	Alg    string `json:"alg"`
	Ops    int    `json:"ops"`
	MemKiB int    `json:"memKiB"`
}

func (k kdfParams) check() error {
	if k.Alg != "argon2id13" || k.Ops < 2 || k.Ops > 10 || k.MemKiB < 19*1024 || k.MemKiB > 1024*1024 {
		return invalid("Unsupported password hashing parameters.")
	}
	return nil
}

// passwordPack is everything derived from a password on the client.
type passwordPack struct {
	Salt       string    `json:"salt"`
	KDF        kdfParams `json:"kdf"`
	AuthSecret string    `json:"authSecret"`
	WrappedKey string    `json:"wrappedKey"`
}

func (p passwordPack) check() error {
	return errors.Join(p.KDF.check(), checkBox("Salt", p.Salt, 16, 16), checkBox("Auth secret", p.AuthSecret, 32, 32), checkWrapped("Account key", p.WrappedKey))
}

type recoveryPack struct {
	AuthSecret string `json:"authSecret"`
	WrappedKey string `json:"wrappedKey"`
}

func (p recoveryPack) check() error {
	return errors.Join(checkBox("Recovery secret", p.AuthSecret, 32, 32), checkWrapped("Recovery-wrapped key", p.WrappedKey))
}

type rootPack struct {
	ID         string `json:"id"`
	EncName    string `json:"encName"`
	WrappedKey string `json:"wrappedKey"`
}

func (s *Server) register(w http.ResponseWriter, r *http.Request, _ *Session) error {
	if !s.cfg.OpenRegistration {
		return fail(http.StatusForbidden, "registration_closed", "This server is not accepting new accounts.")
	}
	var in struct {
		UserID     string       `json:"userId"`
		Email      string       `json:"email"`
		Password   passwordPack `json:"password"`
		Recovery   recoveryPack `json:"recovery"`
		Identity   string       `json:"identity"`
		SignPublic string       `json:"signPublic"`
		BoxPublic  string       `json:"boxPublic"`
		Root       rootPack     `json:"root"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if wait, ok := s.limits.Take("register:"+s.clientIP(r), 60, time.Hour); !ok {
		return tooMany(wait)
	}
	email, err := normEmail(in.Email)
	if err != nil {
		return err
	}
	if err := firstErr(
		checkID(in.UserID, in.Root.ID), in.Password.check(), in.Recovery.check(),
		checkBox("Identity", in.Identity, 64+boxOverhead, 64+boxOverhead),
		checkBox("Signing key", in.SignPublic, 32, 32), checkBox("Encryption key", in.BoxPublic, 32, 32),
		checkWrapped("Root key", in.Root.WrappedKey), checkBox("Root name", in.Root.EncName, nameMin, nameMax),
	); err != nil {
		return err
	}
	authHash, recHash := authn.HashSecret(in.Password.AuthSecret), authn.HashSecret(in.Recovery.AuthSecret)
	err = s.tx(r.Context(), func(tx *txn) error {
		var n int
		if err := tx.QueryRowContext(r.Context(), `SELECT (SELECT COUNT(*) FROM users WHERE email = ? OR id = ?) + (SELECT COUNT(*) FROM nodes WHERE id = ?)`,
			email, in.UserID, in.Root.ID).Scan(&n); err != nil {
			return err
		}
		if n > 0 {
			return conflict("email_taken", "An account with that email already exists.")
		}
		t := now()
		if _, err := tx.ExecContext(r.Context(), `
			INSERT INTO users(id, email, created_at, kdf_salt, kdf_ops, kdf_mem, auth_hash, wrapped_pw, recovery_hash, wrapped_rec, identity, sign_public, box_public, root_id)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			in.UserID, email, t, in.Password.Salt, in.Password.KDF.Ops, in.Password.KDF.MemKiB, authHash, in.Password.WrappedKey,
			recHash, in.Recovery.WrappedKey, in.Identity, in.SignPublic, in.BoxPublic, in.Root.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO nodes(id, owner_id, kind, enc_name, wrapped_key, created_at, updated_at) VALUES (?,?,'folder',?,?,?,?)`,
			in.Root.ID, in.UserID, in.Root.EncName, in.Root.WrappedKey, t, t); err != nil {
			return err
		}
		if err := s.record(r.Context(), tx, s.event(r, &Session{Email: email}, "account.create", "", nil), in.UserID); err != nil {
			return err
		}
		return s.startSession(w, r, tx, in.UserID, email, "registration")
	})
	if err != nil {
		w.Header().Del("Set-Cookie")
		return err
	}
	return ok(w, map[string]string{"status": "ok"})
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			// errors.Join results carry several apiErrors; errors.As finds the first.
			var a *apiError
			if errors.As(e, &a) {
				return a
			}
			return e
		}
	}
	return nil
}

// ---------------------------------------------------------------- login

// authParams returns the salt for an address. Unknown addresses get a stable
// fake salt, so this endpoint does not reveal who has an account.
func (s *Server) authParams(w http.ResponseWriter, r *http.Request, _ *Session) error {
	var in struct {
		Email string `json:"email"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	email, err := normEmail(in.Email)
	if err != nil {
		return err
	}
	if wait, ok := s.limits.Take("params:"+s.clientIP(r), 300, 15*time.Minute); !ok {
		return tooMany(wait)
	}
	salt := base64.RawURLEncoding.EncodeToString(s.keys.MAC("fake-salt", email)[:16])
	k := kdfParams{Alg: "argon2id13", Ops: 3, MemKiB: 64 * 1024}
	err = s.db.Read().QueryRowContext(r.Context(), `SELECT kdf_salt, kdf_ops, kdf_mem FROM users WHERE email = ?`, email).Scan(&salt, &k.Ops, &k.MemKiB)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return ok(w, map[string]any{"salt": salt, "kdf": k})
}

const loginWindow = 15 * time.Minute

// takeLogin applies three limits: per account and address, per address, and a
// looser per-account one against distributed guessing.
func (s *Server) takeLogin(r *http.Request, email string) error {
	ip := s.clientIP(r)
	for _, l := range []struct {
		key string
		max int
	}{{"login:" + email + "|" + ip, 10}, {"login-ip:" + ip, 300}, {"login-account:" + email, 100}} {
		if wait, ok := s.limits.Take(l.key, l.max, loginWindow); !ok {
			return tooMany(wait)
		}
	}
	return nil
}

var dummyHash = authn.HashSecret("no such account")

// pendingLogin remembers which stored hash was checked. If the password (or
// recovery key) changes before the second step, the pending login is void.
type pendingLogin struct {
	userID, email, secretHash string
}

func (s *Server) login(w http.ResponseWriter, r *http.Request, _ *Session) error {
	var in struct {
		Email      string `json:"email"`
		AuthSecret string `json:"authSecret"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	email, err := normEmail(in.Email)
	if err != nil {
		return err
	}
	if err := s.takeLogin(r, email); err != nil {
		return err
	}
	var id, hash string
	err = s.db.Read().QueryRowContext(r.Context(), `SELECT id, auth_hash FROM users WHERE email = ?`, email).Scan(&id, &hash)
	if errors.Is(err, sql.ErrNoRows) {
		hash = dummyHash // spend the same time for unknown accounts
	} else if err != nil {
		return err
	}
	if !authn.CheckSecret(hash, in.AuthSecret) || id == "" {
		s.recordFailure(r, id, email, "auth.login", "password")
		return fail(http.StatusUnauthorized, "bad_credentials", "Email or password is incorrect.")
	}
	s.limits.Reset("login:" + email + "|" + s.clientIP(r))
	methods, err := s.mfaMethods(r.Context(), id)
	if err != nil {
		return err
	}
	if len(methods) > 0 {
		token := authn.Token()
		s.pending.put(token, &pendingLogin{userID: id, email: email, secretHash: hash}, 5*time.Minute)
		return ok(w, map[string]any{"status": "mfa", "mfaToken": token, "methods": methods})
	}
	if err := s.tx(r.Context(), func(tx *txn) error { return s.startSession(w, r, tx, id, email, "password") }); err != nil {
		w.Header().Del("Set-Cookie")
		return err
	}
	return ok(w, map[string]string{"status": "ok"})
}

func (s *Server) recordFailure(r *http.Request, userID, email, action, method string) {
	e := s.event(r, nil, action, "", map[string]string{"method": method})
	e.Actor, e.Outcome = email, "failure"
	ctx := context.WithoutCancel(r.Context())
	if userID == "" {
		s.forward.Send(e)
		return
	}
	if err := s.tx(ctx, func(tx *txn) error { return s.record(ctx, tx, e, userID) }); err != nil {
		writeLogErr("audit login failure", err)
	}
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request, sess *Session) error {
	err := s.tx(r.Context(), func(tx *txn) error {
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM sessions WHERE id = ?`, sess.ID); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "auth.logout", "", nil), sess.UserID)
	})
	if err != nil {
		return err
	}
	s.setCookie(w, "", -1)
	return done(w)
}

// session returns what a signed-in client needs to unlock itself. Every secret
// in it is wrapped by a key the server does not have.
func (s *Server) session(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var o struct {
		UserID       string    `json:"userId"`
		Email        string    `json:"email"`
		SessionID    string    `json:"sessionId"`
		CSRF         string    `json:"csrf"`
		Salt         string    `json:"salt"`
		KDF          kdfParams `json:"kdf"`
		WrappedKey   string    `json:"wrappedKey"`
		Identity     string    `json:"identity"`
		SignPublic   string    `json:"signPublic"`
		BoxPublic    string    `json:"boxPublic"`
		RootID       string    `json:"rootId"`
		State        string    `json:"state"`
		StateVersion int64     `json:"stateVersion"`
		Used         int64     `json:"usedBytes"`
		Quota        int64     `json:"quotaBytes"`
	}
	o.UserID, o.Email, o.SessionID, o.CSRF, o.RootID, o.Quota, o.KDF.Alg = sess.UserID, sess.Email, sess.ID, sess.CSRF, sess.RootID, s.cfg.QuotaBytes, "argon2id13"
	err := s.db.Read().QueryRowContext(r.Context(), `SELECT kdf_salt, kdf_ops, kdf_mem, wrapped_pw, identity, sign_public, box_public, state, state_version FROM users WHERE id = ?`, sess.UserID).
		Scan(&o.Salt, &o.KDF.Ops, &o.KDF.MemKiB, &o.WrappedKey, &o.Identity, &o.SignPublic, &o.BoxPublic, &o.State, &o.StateVersion)
	if err != nil {
		return err
	}
	if o.Used, err = usedBytes(r.Context(), s.db.Read(), sess.UserID); err != nil {
		return err
	}
	return ok(w, o)
}

// ---------------------------------------------------------------- recovery

// recoverStart proves possession of the recovery key and hands back the account
// key wrapped under it. The server cannot do this step for anyone.
func (s *Server) recoverStart(w http.ResponseWriter, r *http.Request, _ *Session) error {
	var in struct {
		Email      string `json:"email"`
		AuthSecret string `json:"authSecret"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	email, err := normEmail(in.Email)
	if err != nil {
		return err
	}
	if err := s.takeLogin(r, email); err != nil {
		return err
	}
	var id, hash, wrapped string
	err = s.db.Read().QueryRowContext(r.Context(), `SELECT id, recovery_hash, wrapped_rec FROM users WHERE email = ?`, email).Scan(&id, &hash, &wrapped)
	if errors.Is(err, sql.ErrNoRows) {
		hash = dummyHash
	} else if err != nil {
		return err
	}
	if !authn.CheckSecret(hash, in.AuthSecret) || id == "" {
		s.recordFailure(r, id, email, "account.recover", "recovery-key")
		return fail(http.StatusUnauthorized, "bad_credentials", "That email and recovery key do not match.")
	}
	token := "recover:" + authn.Token()
	s.pending.put(token, &pendingLogin{userID: id, email: email, secretHash: hash}, 15*time.Minute)
	return ok(w, map[string]string{"recoveryToken": token, "userId": id, "wrappedKey": wrapped})
}

// recoverFinish sets a new password and a new recovery key and signs out every
// device. It does not sign in: a second factor, if enabled, is still required.
func (s *Server) recoverFinish(w http.ResponseWriter, r *http.Request, _ *Session) error {
	var in struct {
		Token    string       `json:"recoveryToken"`
		Password passwordPack `json:"password"`
		Recovery recoveryPack `json:"recovery"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := firstErr(in.Password.check(), in.Recovery.check()); err != nil {
		return err
	}
	if len(in.Token) < 8 || in.Token[:8] != "recover:" {
		return errNoAuth
	}
	p, found := s.pending.take(in.Token)
	if !found {
		return fail(http.StatusUnauthorized, "expired", "The recovery session expired. Start again.")
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		var hash string
		if err := tx.QueryRowContext(r.Context(), `SELECT recovery_hash FROM users WHERE id = ?`, p.userID).Scan(&hash); err != nil {
			return err
		}
		if hash != p.secretHash {
			return fail(http.StatusUnauthorized, "expired", "The recovery key changed meanwhile.")
		}
		if err := setPassword(r.Context(), tx, p.userID, in.Password); err != nil {
			return err
		}
		if err := setRecovery(r.Context(), tx, p.userID, in.Recovery); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM sessions WHERE user_id = ?`, p.userID); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, &Session{Email: p.email}, "account.recover", "", nil), p.userID)
	})
	if err != nil {
		return err
	}
	s.limits.Reset("login:" + p.email + "|" + s.clientIP(r))
	return done(w)
}

func setPassword(ctx context.Context, tx *txn, userID string, p passwordPack) error {
	_, err := tx.ExecContext(ctx, `UPDATE users SET kdf_salt=?, kdf_ops=?, kdf_mem=?, auth_hash=?, wrapped_pw=? WHERE id=?`,
		p.Salt, p.KDF.Ops, p.KDF.MemKiB, authn.HashSecret(p.AuthSecret), p.WrappedKey, userID)
	return err
}

func setRecovery(ctx context.Context, tx *txn, userID string, p recoveryPack) error {
	_, err := tx.ExecContext(ctx, `UPDATE users SET recovery_hash=?, wrapped_rec=? WHERE id=?`, authn.HashSecret(p.AuthSecret), p.WrappedKey, userID)
	return err
}
