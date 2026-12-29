package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/Nishan3411/vaultspace/internal/authn"
)

const recoveryCodeCount = 10

type querier interface {
	QueryRowContext(ctx context.Context, q string, args ...any) *sql.Row
	QueryContext(ctx context.Context, q string, args ...any) (*sql.Rows, error)
}

type mfaState struct {
	TOTP          bool      `json:"totp"`
	Passkeys      []passkey `json:"passkeys"`
	RecoveryCodes int       `json:"recoveryCodesLeft"`
}

type passkey struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	CreatedAt string  `json:"createdAt"`
	LastUsed  *string `json:"lastUsed"`
}

func (s *Server) loadMFA(ctx context.Context, q querier, userID string) (m mfaState, err error) {
	if err = q.QueryRowContext(ctx, `SELECT totp_enabled, (SELECT COUNT(*) FROM recovery_codes WHERE user_id = users.id AND used_at IS NULL) FROM users WHERE id = ?`, userID).
		Scan(&m.TOTP, &m.RecoveryCodes); err != nil {
		return m, err
	}
	rows, err := q.QueryContext(ctx, `SELECT id, name, created_at, last_used FROM passkeys WHERE user_id = ? ORDER BY created_at`, userID)
	if err != nil {
		return m, err
	}
	defer rows.Close()
	m.Passkeys = []passkey{}
	for rows.Next() {
		var p passkey
		if err := rows.Scan(&p.ID, &p.Name, &p.CreatedAt, &p.LastUsed); err != nil {
			return m, err
		}
		m.Passkeys = append(m.Passkeys, p)
	}
	return m, rows.Err()
}

// mfaMethods lists the second factors a login must choose from; empty means none is set up.
func (s *Server) mfaMethods(ctx context.Context, userID string) ([]string, error) {
	m, err := s.loadMFA(ctx, s.db.Read(), userID)
	if err != nil {
		return nil, err
	}
	var out []string
	if len(m.Passkeys) > 0 {
		out = append(out, "passkey")
	}
	if m.TOTP {
		out = append(out, "totp")
	}
	if len(out) > 0 && m.RecoveryCodes > 0 {
		out = append(out, "recovery-code")
	}
	return out, nil
}

// ---------------------------------------------------------------- second step of login

// pendingFor resolves the token from the password step and counts the attempt.
func (s *Server) pendingFor(token string) (*pendingLogin, error) {
	p, ok := s.pending.get(token)
	if !ok || strings.HasPrefix(token, "recover:") {
		return nil, fail(http.StatusUnauthorized, "expired", "The sign-in took too long. Enter your password again.")
	}
	if wait, ok := s.limits.Take("mfa:"+p.userID, 10, loginWindow); !ok {
		return nil, tooMany(wait)
	}
	return p, nil
}

func (s *Server) mfaFailed(r *http.Request, p *pendingLogin, method string) error {
	s.recordFailure(r, p.userID, p.email, "auth.mfa", method)
	return fail(http.StatusUnauthorized, "bad_code", "That did not work. Check it and try again.")
}

// finishLogin consumes the pending token and opens the session in the same
// transaction that marks the factor as used.
func (s *Server) finishLogin(w http.ResponseWriter, r *http.Request, token string, p *pendingLogin, method string, consume func(*txn) (bool, error)) error {
	used := false
	err := s.tx(r.Context(), func(tx *txn) error {
		var hash string
		if err := tx.QueryRowContext(r.Context(), `SELECT auth_hash FROM users WHERE id = ?`, p.userID).Scan(&hash); err != nil {
			return err
		}
		if hash != p.secretHash {
			return fail(http.StatusUnauthorized, "expired", "The password changed meanwhile. Sign in again.")
		}
		ok, err := consume(tx)
		if err != nil || !ok {
			return err
		}
		if _, still := s.pending.take(token); !still {
			return errNoAuth
		}
		used = true
		return s.startSession(w, r, tx, p.userID, p.email, "password+"+method)
	})
	if err != nil {
		w.Header().Del("Set-Cookie")
		return err
	}
	if !used {
		return s.mfaFailed(r, p, method)
	}
	s.limits.Reset("mfa:" + p.userID)
	return ok(w, map[string]string{"status": "ok"})
}

type mfaCode struct {
	Token string `json:"mfaToken"`
	Code  string `json:"code"`
}

func (s *Server) mfaTOTP(w http.ResponseWriter, r *http.Request, _ *Session) error {
	var in mfaCode
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	p, err := s.pendingFor(in.Token)
	if err != nil {
		return err
	}
	return s.finishLogin(w, r, in.Token, p, "totp", func(tx *txn) (bool, error) {
		return s.useTOTP(r.Context(), tx, p.userID, in.Code, true)
	})
}

// useTOTP checks a code and burns its time step, so the same code cannot be replayed.
func (s *Server) useTOTP(ctx context.Context, tx *txn, userID, code string, enabled bool) (bool, error) {
	var box []byte
	var last int64
	err := tx.QueryRowContext(ctx, `SELECT totp_secret, totp_last_step FROM users WHERE id = ? AND totp_enabled = ? AND totp_secret IS NOT NULL`, userID, enabled).Scan(&box, &last)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	secret, err := s.keys.Open("totp", userID, box)
	if err != nil {
		return false, err
	}
	step, ok := authn.CheckTOTP(secret, strings.ReplaceAll(code, " ", ""), time.Now(), last)
	if !ok {
		return false, nil
	}
	_, err = tx.ExecContext(ctx, `UPDATE users SET totp_last_step = ? WHERE id = ?`, step, userID)
	return err == nil, err
}

func (s *Server) mfaRecoveryCode(w http.ResponseWriter, r *http.Request, _ *Session) error {
	var in mfaCode
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	p, err := s.pendingFor(in.Token)
	if err != nil {
		return err
	}
	return s.finishLogin(w, r, in.Token, p, "recovery-code", func(tx *txn) (bool, error) {
		res, err := tx.ExecContext(r.Context(), `UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND hash = ? AND used_at IS NULL`,
			now(), p.userID, authn.HashToken(authn.NormalizeRecoveryCode(in.Code)))
		if err != nil {
			return false, err
		}
		n, _ := res.RowsAffected()
		return n == 1, nil
	})
}

// ---------------------------------------------------------------- passkeys

type waUser struct {
	id, email string
	creds     []webauthn.Credential
}

func (u waUser) WebAuthnID() []byte                         { return []byte(u.id) }
func (u waUser) WebAuthnName() string                       { return u.email }
func (u waUser) WebAuthnDisplayName() string                { return u.email }
func (u waUser) WebAuthnCredentials() []webauthn.Credential { return u.creds }

func loadWAUser(ctx context.Context, q querier, userID, email string) (waUser, error) {
	u := waUser{id: userID, email: email}
	rows, err := q.QueryContext(ctx, `SELECT credential FROM passkeys WHERE user_id = ?`, userID)
	if err != nil {
		return u, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw string
		var c webauthn.Credential
		if err := rows.Scan(&raw); err != nil {
			return u, err
		}
		if err := json.Unmarshal([]byte(raw), &c); err != nil {
			return u, err
		}
		u.creds = append(u.creds, c)
	}
	return u, rows.Err()
}

func credentialID(c *webauthn.Credential) string { return authn.HashToken(string(c.ID))[:32] }

func (s *Server) mfaPasskeyBegin(w http.ResponseWriter, r *http.Request, _ *Session) error {
	var in struct {
		Token string `json:"mfaToken"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	p, err := s.pendingFor(in.Token)
	if err != nil {
		return err
	}
	u, err := loadWAUser(r.Context(), s.db.Read(), p.userID, p.email)
	if err != nil {
		return err
	}
	if len(u.creds) == 0 {
		return invalid("No passkey is registered.")
	}
	opts, sd, err := s.passkeys.BeginLogin(u, webauthn.WithUserVerification(protocol.VerificationPreferred))
	if err != nil {
		return err
	}
	s.ceremony.put("login:"+in.Token, sd, 5*time.Minute)
	return ok(w, opts)
}

func (s *Server) mfaPasskeyFinish(w http.ResponseWriter, r *http.Request, _ *Session) error {
	var in struct {
		Token      string          `json:"mfaToken"`
		Credential json.RawMessage `json:"credential"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	p, err := s.pendingFor(in.Token)
	if err != nil {
		return err
	}
	sd, found := s.ceremony.take("login:" + in.Token)
	if !found {
		return fail(http.StatusUnauthorized, "expired", "The passkey request expired. Try again.")
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(in.Credential)
	if err != nil {
		return s.mfaFailed(r, p, "passkey")
	}
	return s.finishLogin(w, r, in.Token, p, "passkey", func(tx *txn) (bool, error) {
		u, err := loadWAUser(r.Context(), tx, p.userID, p.email)
		if err != nil {
			return false, err
		}
		cred, err := s.passkeys.ValidateLogin(u, *sd, parsed)
		if err != nil || cred.Authenticator.CloneWarning {
			return false, nil
		}
		raw, err := json.Marshal(cred)
		if err != nil {
			return false, err
		}
		_, err = tx.ExecContext(r.Context(), `UPDATE passkeys SET credential = ?, last_used = ? WHERE id = ? AND user_id = ?`, string(raw), now(), credentialID(cred), p.userID)
		return err == nil, err
	})
}

func (s *Server) passkeyBegin(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Current string `json:"current"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := s.reauth(r, sess, in.Current); err != nil {
		return err
	}
	u, err := loadWAUser(r.Context(), s.db.Read(), sess.UserID, sess.Email)
	if err != nil {
		return err
	}
	if len(u.creds) >= 10 {
		return invalid("Ten passkeys is the limit.")
	}
	opts, sd, err := s.passkeys.BeginRegistration(u, webauthn.WithExclusions(webauthn.Credentials(u.creds).CredentialDescriptors()))
	if err != nil {
		return err
	}
	s.ceremony.put("register:"+sess.ID, sd, 5*time.Minute)
	return ok(w, opts)
}

func (s *Server) passkeyFinish(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Name       string          `json:"name"`
		Credential json.RawMessage `json:"credential"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 60 {
		return invalid("Give the passkey a name of up to 60 characters.")
	}
	sd, found := s.ceremony.take("register:" + sess.ID)
	if !found {
		return fail(http.StatusBadRequest, "expired", "The passkey request expired. Try again.")
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(in.Credential)
	if err != nil {
		return invalid("The passkey response could not be read.")
	}
	var codes []string
	err = s.tx(r.Context(), func(tx *txn) error {
		u, err := loadWAUser(r.Context(), tx, sess.UserID, sess.Email)
		if err != nil {
			return err
		}
		cred, err := s.passkeys.CreateCredential(u, *sd, parsed)
		if err != nil {
			return invalid("The passkey could not be verified.")
		}
		raw, err := json.Marshal(cred)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO passkeys(id, user_id, name, credential, created_at) VALUES (?,?,?,?,?)`,
			credentialID(cred), sess.UserID, in.Name, string(raw), now()); err != nil {
			return err
		}
		if codes, err = s.ensureRecoveryCodes(r.Context(), tx, sess.UserID, false); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "mfa.enable", "", map[string]string{"method": "passkey"}), sess.UserID)
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"recoveryCodes": codes})
}

func (s *Server) passkeyRemove(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Current string `json:"current"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := s.reauth(r, sess, in.Current); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		res, err := tx.ExecContext(r.Context(), `DELETE FROM passkeys WHERE id = ? AND user_id = ?`, r.PathValue("id"), sess.UserID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return errNotFound
		}
		return s.factorRemoved(r, tx, sess, "passkey")
	})
	if err != nil {
		return err
	}
	return done(w)
}

// ---------------------------------------------------------------- TOTP enrolment

func (s *Server) mfaStatus(w http.ResponseWriter, r *http.Request, sess *Session) error {
	m, err := s.loadMFA(r.Context(), s.db.Read(), sess.UserID)
	if err != nil {
		return err
	}
	return ok(w, m)
}

func (s *Server) totpBegin(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Current string `json:"current"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := s.reauth(r, sess, in.Current); err != nil {
		return err
	}
	secret := authn.NewTOTPSecret()
	err := s.tx(r.Context(), func(tx *txn) error {
		res, err := tx.ExecContext(r.Context(), `UPDATE users SET totp_secret = ?, totp_last_step = 0 WHERE id = ? AND totp_enabled = 0`, s.keys.Seal("totp", sess.UserID, secret), sess.UserID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return conflict("totp_enabled", "An authenticator app is already set up.")
		}
		return nil
	})
	if err != nil {
		return err
	}
	text := authn.TOTPSecretText(secret)
	uri := "otpauth://totp/" + url.PathEscape("VaultSpace:"+sess.Email) + "?secret=" + text + "&issuer=VaultSpace&algorithm=SHA1&digits=6&period=30"
	return ok(w, map[string]string{"secret": text, "uri": uri})
}

func (s *Server) totpConfirm(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Code string `json:"code"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if wait, ok := s.limits.Take("mfa:"+sess.UserID, 10, loginWindow); !ok {
		return tooMany(wait)
	}
	var codes []string
	err := s.tx(r.Context(), func(tx *txn) error {
		good, err := s.useTOTP(r.Context(), tx, sess.UserID, in.Code, false)
		if err != nil {
			return err
		}
		if !good {
			return fail(http.StatusBadRequest, "bad_code", "That code is not right. Check the clock on your phone and try the next one.")
		}
		if _, err := tx.ExecContext(r.Context(), `UPDATE users SET totp_enabled = 1 WHERE id = ?`, sess.UserID); err != nil {
			return err
		}
		if codes, err = s.ensureRecoveryCodes(r.Context(), tx, sess.UserID, false); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "mfa.enable", "", map[string]string{"method": "totp"}), sess.UserID)
	})
	if err != nil {
		return err
	}
	s.limits.Reset("mfa:" + sess.UserID)
	return ok(w, map[string]any{"recoveryCodes": codes})
}

func (s *Server) totpDisable(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Current string `json:"current"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := s.reauth(r, sess, in.Current); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		if _, err := tx.ExecContext(r.Context(), `UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?`, sess.UserID); err != nil {
			return err
		}
		return s.factorRemoved(r, tx, sess, "totp")
	})
	if err != nil {
		return err
	}
	return done(w)
}

func (s *Server) factorRemoved(r *http.Request, tx *txn, sess *Session, method string) error {
	m, err := s.loadMFA(r.Context(), tx, sess.UserID)
	if err != nil {
		return err
	}
	if !m.TOTP && len(m.Passkeys) == 0 {
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM recovery_codes WHERE user_id = ?`, sess.UserID); err != nil {
			return err
		}
	}
	return s.record(r.Context(), tx, s.event(r, sess, "mfa.disable", "", map[string]string{"method": method}), sess.UserID)
}

// ensureRecoveryCodes returns fresh codes when none exist (or when forced) and
// nil when the person still has some. Codes are shown once and stored hashed.
func (s *Server) ensureRecoveryCodes(ctx context.Context, tx *txn, userID string, force bool) ([]string, error) {
	var left int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM recovery_codes WHERE user_id = ? AND used_at IS NULL`, userID).Scan(&left); err != nil {
		return nil, err
	}
	if left > 0 && !force {
		return nil, nil
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM recovery_codes WHERE user_id = ?`, userID); err != nil {
		return nil, err
	}
	codes := authn.RecoveryCodes(recoveryCodeCount)
	for _, c := range codes {
		if _, err := tx.ExecContext(ctx, `INSERT INTO recovery_codes(user_id, hash) VALUES (?,?)`, userID, authn.HashToken(authn.NormalizeRecoveryCode(c))); err != nil {
			return nil, err
		}
	}
	return codes, nil
}

func (s *Server) newRecoveryCodes(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Current string `json:"current"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := s.reauth(r, sess, in.Current); err != nil {
		return err
	}
	var codes []string
	err := s.tx(r.Context(), func(tx *txn) error {
		m, err := s.loadMFA(r.Context(), tx, sess.UserID)
		if err != nil {
			return err
		}
		if !m.TOTP && len(m.Passkeys) == 0 {
			return invalid("Set up a second factor first.")
		}
		if codes, err = s.ensureRecoveryCodes(r.Context(), tx, sess.UserID, true); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "mfa.recovery_codes", "", nil), sess.UserID)
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"recoveryCodes": codes})
}
