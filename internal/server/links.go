package server

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/Nishan3411/vaultspace/internal/authn"
)

const (
	linkMaxTTL = 90 * 24 * time.Hour
	ticketTTL  = 6 * time.Hour
)

type linkJSON struct {
	ID           string  `json:"id"`
	NodeID       string  `json:"nodeId"`
	ContentID    string  `json:"contentId"`
	OwnerBlob    string  `json:"ownerBlob"`
	HasPassword  bool    `json:"hasPassword"`
	MaxDownloads int     `json:"maxDownloads"`
	Downloads    int     `json:"downloads"`
	CreatedAt    string  `json:"createdAt"`
	ExpiresAt    string  `json:"expiresAt"`
	RevokedAt    *string `json:"revokedAt"`
}

func (s *Server) createLink(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		ID           string     `json:"id"`
		ContentID    string     `json:"contentId"`
		AuthSecret   string     `json:"authSecret"`
		Payload      string     `json:"payload"`
		OwnerBlob    string     `json:"ownerBlob"`
		Salt         string     `json:"passwordSalt"`
		KDF          *kdfParams `json:"kdf"`
		MaxDownloads int        `json:"maxDownloads"`
		ExpiresAt    time.Time  `json:"expiresAt"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := firstErr(checkID(in.ID), checkBox("Link secret", in.AuthSecret, 32, 32), checkBox("Link payload", in.Payload, boxOverhead, 16<<10), checkBox("Link record", in.OwnerBlob, boxOverhead, 1<<10)); err != nil {
		return err
	}
	if left := time.Until(in.ExpiresAt); left <= 0 || left > linkMaxTTL+time.Minute {
		return invalid("A link must expire within 90 days.")
	}
	if in.MaxDownloads < 0 || in.MaxDownloads > 1_000_000 {
		return invalid("The download limit is not valid.")
	}
	var kdf kdfParams
	if in.Salt != "" {
		if in.KDF == nil {
			return invalid("Password hashing parameters are missing.")
		}
		kdf = *in.KDF
		if err := firstErr(kdf.check(), checkBox("Salt", in.Salt, 16, 16)); err != nil {
			return err
		}
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Owner)
		if err != nil {
			return err
		}
		if a.Trashed {
			return conflict("trashed", "That item is in the trash.")
		}
		var one int
		err = tx.QueryRowContext(r.Context(), `SELECT 1 FROM contents WHERE id = ? AND node_id = ?`, in.ContentID, a.ID).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		if err := tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM links WHERE id = ?`, in.ID).Scan(&one); err != nil {
			return err
		}
		if one > 0 {
			return conflict("id_taken", "That id is already in use.")
		}
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO links(id, owner_id, node_id, content_id, auth_hash, payload, owner_blob, pw_salt, kdf_ops, kdf_mem, max_downloads, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			in.ID, sess.UserID, a.ID, in.ContentID, authn.HashToken(in.AuthSecret), in.Payload, in.OwnerBlob, in.Salt, kdf.Ops, kdf.MemKiB, in.MaxDownloads, now(), stamp(in.ExpiresAt)); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "link.create", a.ID, map[string]string{"link": in.ID, "password": strconv.FormatBool(in.Salt != "")}), sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

func (s *Server) listLinks(w http.ResponseWriter, r *http.Request, sess *Session) error {
	rows, err := s.db.Read().QueryContext(r.Context(), `SELECT id, node_id, content_id, owner_blob, pw_salt <> '', max_downloads, downloads, created_at, expires_at, revoked_at FROM links WHERE owner_id = ? ORDER BY created_at DESC`, sess.UserID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []linkJSON{}
	for rows.Next() {
		var l linkJSON
		if err := rows.Scan(&l.ID, &l.NodeID, &l.ContentID, &l.OwnerBlob, &l.HasPassword, &l.MaxDownloads, &l.Downloads, &l.CreatedAt, &l.ExpiresAt, &l.RevokedAt); err != nil {
			return err
		}
		out = append(out, l)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, map[string]any{"links": out})
}

func (s *Server) revokeLink(w http.ResponseWriter, r *http.Request, sess *Session) error {
	id := r.PathValue("id")
	err := s.tx(r.Context(), func(tx *txn) error {
		var nodeID string
		err := tx.QueryRowContext(r.Context(), `SELECT node_id FROM links WHERE id = ? AND owner_id = ?`, id, sess.UserID).Scan(&nodeID)
		if errors.Is(err, sql.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `UPDATE links SET revoked_at = COALESCE(revoked_at, ?), payload = '' WHERE id = ?`, now(), id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM link_tickets WHERE link_id = ?`, id); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "link.revoke", nodeID, map[string]string{"link": id}), sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

// ---------------------------------------------------------------- the public side

type liveLink struct {
	id, ownerID, nodeID, contentID, authHash, payload, salt string
	kdf                                                     kdfParams
	max, used                                               int
}

var errLinkGone = fail(http.StatusGone, "link_gone", "This link has expired, was revoked, or reached its download limit.")

// loadLink returns a link that can still be used. Expired, revoked, used-up and
// trashed all look the same from outside.
func (s *Server) loadLink(ctx context.Context, q querier, id string) (*liveLink, error) {
	if checkID(id) != nil {
		return nil, errLinkGone
	}
	l := liveLink{id: id, kdf: kdfParams{Alg: "argon2id13"}}
	var revoked *string
	var expires string
	err := q.QueryRowContext(ctx, `SELECT owner_id, node_id, content_id, auth_hash, payload, pw_salt, kdf_ops, kdf_mem, max_downloads, downloads, expires_at, revoked_at FROM links WHERE id = ?`, id).
		Scan(&l.ownerID, &l.nodeID, &l.contentID, &l.authHash, &l.payload, &l.salt, &l.kdf.Ops, &l.kdf.MemKiB, &l.max, &l.used, &expires, &revoked)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errLinkGone
	}
	if err != nil {
		return nil, err
	}
	if revoked != nil || expires <= now() {
		return nil, errLinkGone
	}
	a, err := s.access(ctx, q, l.ownerID, l.nodeID, Owner)
	if err != nil || a.Trashed {
		return nil, errLinkGone
	}
	return &l, nil
}

func (l *liveLink) spent() bool { return l.max > 0 && l.used >= l.max }

func (s *Server) linkInfo(w http.ResponseWriter, r *http.Request, _ *Session) error {
	l, err := s.loadLink(r.Context(), s.db.Read(), r.PathValue("id"))
	if err != nil {
		return err
	}
	if l.spent() {
		return errLinkGone
	}
	out := map[string]any{"hasPassword": l.salt != ""}
	if l.salt != "" {
		out["passwordSalt"], out["kdf"] = l.salt, l.kdf
	}
	return ok(w, out)
}

func (s *Server) linkAuth(w http.ResponseWriter, r *http.Request) (*liveLink, error) {
	var in struct {
		AuthSecret string `json:"authSecret"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return nil, err
	}
	l, err := s.loadLink(r.Context(), s.db.Read(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if l.spent() {
		return nil, errLinkGone
	}
	key := "link:" + l.id + "|" + s.clientIP(r)
	if wait, ok := s.limits.Take(key, 10, loginWindow); !ok {
		return nil, tooMany(wait)
	}
	if !authn.Equal(authn.HashToken(in.AuthSecret), l.authHash) {
		if l.salt != "" {
			// The owner should see guessing. The limiter above bounds how many events this can add.
			e := s.event(r, nil, "link.open", l.nodeID, map[string]string{"link": l.id})
			e.Actor, e.Outcome = "link:"+l.id, "failure"
			ctx := context.WithoutCancel(r.Context()) // hanging up must not avoid the entry
			if err := s.tx(ctx, func(tx *txn) error { return s.record(ctx, tx, e, l.ownerID) }); err != nil {
				return nil, err
			}
			return nil, fail(http.StatusForbidden, "bad_password", "That password does not open this link.")
		}
		return nil, fail(http.StatusForbidden, "bad_link", "This link is incomplete or was changed.")
	}
	s.limits.Reset(key)
	return l, nil
}

// linkOpen hands out the encrypted details. It does not count as a download.
func (s *Server) linkOpen(w http.ResponseWriter, r *http.Request, _ *Session) error {
	l, err := s.linkAuth(w, r)
	if err != nil {
		return err
	}
	out := map[string]any{"payload": l.payload}
	if l.max > 0 {
		out["downloadsLeft"] = l.max - l.used
	}
	return ok(w, out)
}

// linkDownload spends one download and returns a ticket that is good for the
// chunks of this one content, so a retry after a dropped connection is free.
func (s *Server) linkDownload(w http.ResponseWriter, r *http.Request, _ *Session) error {
	l, err := s.linkAuth(w, r)
	if err != nil {
		return err
	}
	ticket := authn.Token()
	err = s.tx(r.Context(), func(tx *txn) error {
		if err := mustHit(tx.ExecContext(r.Context(), `UPDATE links SET downloads = downloads + 1 WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND (max_downloads = 0 OR downloads < max_downloads)`, l.id, now())); err != nil {
			return errLinkGone
		}
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO link_tickets(token_hash, link_id, expires_at) VALUES (?,?,?)`, authn.HashToken(ticket), l.id, stamp(time.Now().Add(ticketTTL))); err != nil {
			return err
		}
		e := s.event(r, nil, "link.download", l.nodeID, map[string]string{"link": l.id})
		e.Actor = "link:" + l.id
		return s.record(r.Context(), tx, e, l.ownerID)
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]string{"ticket": ticket})
}

func (s *Server) linkChunk(w http.ResponseWriter, r *http.Request, _ *Session) error {
	l, err := s.loadLink(r.Context(), s.db.Read(), r.PathValue("id"))
	if err != nil {
		return err
	}
	var one int
	err = s.db.Read().QueryRowContext(r.Context(), `SELECT 1 FROM link_tickets WHERE token_hash = ? AND link_id = ? AND expires_at > ?`, authn.HashToken(r.Header.Get("X-Link-Ticket")), l.id, now()).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return fail(http.StatusForbidden, "bad_ticket", "The download permission is missing or has expired.")
	}
	if err != nil {
		return err
	}
	return s.sendChunk(w, r, l.contentID)
}
