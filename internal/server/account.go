package server

import (
	"log/slog"
	"net/http"
	"strconv"

	"github.com/Nishan3411/vaultspace/internal/audit"
	"github.com/Nishan3411/vaultspace/internal/authn"
)

func writeLogErr(what string, err error) { slog.Error(what, "err", err) }

// reauth demands the current password again for changes that a stolen, unlocked
// browser session should not be able to make.
func (s *Server) reauth(r *http.Request, sess *Session, authSecret string) error {
	if err := s.takeLogin(r, sess.Email); err != nil {
		return err
	}
	var hash string
	if err := s.db.Read().QueryRowContext(r.Context(), `SELECT auth_hash FROM users WHERE id = ?`, sess.UserID).Scan(&hash); err != nil {
		return err
	}
	if !authn.CheckSecret(hash, authSecret) {
		s.recordFailure(r, sess.UserID, sess.Email, "auth.reauth", "password")
		return fail(http.StatusForbidden, "bad_password", "That is not your current password.")
	}
	s.limits.Reset("login:" + sess.Email + "|" + s.clientIP(r))
	return nil
}

func (s *Server) changePassword(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Current  string       `json:"current"`
		Password passwordPack `json:"password"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := firstErr(in.Password.check()); err != nil {
		return err
	}
	if err := s.reauth(r, sess, in.Current); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		if err := setPassword(r.Context(), tx, sess.UserID, in.Password); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM sessions WHERE user_id = ? AND id <> ?`, sess.UserID, sess.ID); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "account.password", "", nil), sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

func (s *Server) changeRecoveryKey(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Current  string       `json:"current"`
		Recovery recoveryPack `json:"recovery"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := firstErr(in.Recovery.check()); err != nil {
		return err
	}
	if err := s.reauth(r, sess, in.Current); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		if err := setRecovery(r.Context(), tx, sess.UserID, in.Recovery); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "account.recovery_key", "", nil), sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

// putState stores the encrypted contact pins with optimistic concurrency, so
// two devices cannot silently overwrite each other's pins.
func (s *Server) putState(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		State string `json:"state"`
		Base  int64  `json:"baseVersion"`
	}
	if err := readJSON(w, r, 1<<20, &in); err != nil {
		return err
	}
	if err := checkBox("State", in.State, boxOverhead, 700<<10); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		res, err := tx.ExecContext(r.Context(), `UPDATE users SET state = ?, state_version = state_version + 1 WHERE id = ? AND state_version = ?`, in.State, sess.UserID, in.Base)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return conflict("stale", "Another device changed this first.")
		}
		return nil
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]int64{"stateVersion": in.Base + 1})
}

// ---------------------------------------------------------------- devices

type device struct {
	ID        string `json:"id"`
	UserAgent string `json:"userAgent"`
	IP        string `json:"ip"`
	Method    string `json:"method"`
	CreatedAt string `json:"createdAt"`
	LastSeen  string `json:"lastSeen"`
	Current   bool   `json:"current"`
}

func (s *Server) devices(w http.ResponseWriter, r *http.Request, sess *Session) error {
	rows, err := s.db.Read().QueryContext(r.Context(), `SELECT id, user_agent, ip, method, created_at, last_seen FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC`, sess.UserID, now())
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []device{}
	for rows.Next() {
		var d device
		if err := rows.Scan(&d.ID, &d.UserAgent, &d.IP, &d.Method, &d.CreatedAt, &d.LastSeen); err != nil {
			return err
		}
		d.Current = d.ID == sess.ID
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, map[string]any{"devices": out})
}

func (s *Server) revokeDevice(w http.ResponseWriter, r *http.Request, sess *Session) error {
	id := r.PathValue("id")
	err := s.tx(r.Context(), func(tx *txn) error {
		res, err := tx.ExecContext(r.Context(), `DELETE FROM sessions WHERE id = ? AND user_id = ?`, id, sess.UserID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return errNotFound
		}
		return s.record(r.Context(), tx, s.event(r, sess, "device.revoke", id, nil), sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

func (s *Server) revokeOtherDevices(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var n int64
	err := s.tx(r.Context(), func(tx *txn) error {
		res, err := tx.ExecContext(r.Context(), `DELETE FROM sessions WHERE user_id = ? AND id <> ?`, sess.UserID, sess.ID)
		if err != nil {
			return err
		}
		n, _ = res.RowsAffected()
		return s.record(r.Context(), tx, s.event(r, sess, "device.revoke_others", "", map[string]string{"count": strconv.FormatInt(n, 10)}), sess.UserID)
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]int64{"revoked": n})
}

// ---------------------------------------------------------------- audit

const auditPage = 1000

func (s *Server) auditList(w http.ResponseWriter, r *http.Request, sess *Session) error {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if r.URL.Query().Get("after") != "" && (err != nil || after < 0) {
		return invalid("after must be a sequence number.")
	}
	rows, err := audit.List(r.Context(), s.db.Read(), sess.UserID, after, auditPage)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"events": rows, "more": len(rows) == auditPage})
}
