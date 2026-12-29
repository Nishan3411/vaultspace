package server

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"
)

type grantJSON struct {
	NodeID    string     `json:"nodeId"`
	User      personJSON `json:"user"`
	Owner     personJSON `json:"owner"`
	Role      string     `json:"role"`
	KeyGen    int64      `json:"keyGen"`
	SealedKey string     `json:"sealedKey"`
	Signature string     `json:"signature"`
	CreatedAt string     `json:"createdAt"`
}

const grantSelect = `SELECT g.node_id, g.role, g.key_gen, g.sealed_key, g.signature, g.created_at,
	u.id, u.email, u.sign_public, u.box_public, o.id, o.email, o.sign_public, o.box_public
	FROM grants g JOIN nodes n ON n.id = g.node_id JOIN users u ON u.id = g.user_id JOIN users o ON o.id = n.owner_id `

func (g *grantJSON) dest() []any {
	return []any{&g.NodeID, &g.Role, &g.KeyGen, &g.SealedKey, &g.Signature, &g.CreatedAt,
		&g.User.ID, &g.User.Email, &g.User.SignPublic, &g.User.BoxPublic, &g.Owner.ID, &g.Owner.Email, &g.Owner.SignPublic, &g.Owner.BoxPublic}
}

func scanGrants(rows *sql.Rows, err error) ([]grantJSON, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []grantJSON{}
	for rows.Next() {
		var g grantJSON
		if err := rows.Scan(g.dest()...); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func loadGrants(ctx context.Context, q querier, nodeID string) ([]grantJSON, error) {
	return scanGrants(q.QueryContext(ctx, grantSelect+`WHERE g.node_id = ? ORDER BY u.email`, nodeID))
}

func (s *Server) loadGrant(ctx context.Context, nodeID, userID string) (*grantJSON, error) {
	var g grantJSON
	err := s.db.Read().QueryRowContext(ctx, grantSelect+`WHERE g.node_id = ? AND g.user_id = ?`, nodeID, userID).Scan(g.dest()...)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	}
	return &g, err
}

// lookupUser returns public keys for an exact address. It does tell a signed-in
// person whether an address has an account; the limit keeps that from scaling.
func (s *Server) lookupUser(w http.ResponseWriter, r *http.Request, sess *Session) error {
	if wait, ok := s.limits.Take("lookup:"+sess.UserID, 60, time.Hour); !ok {
		return tooMany(wait)
	}
	email, err := normEmail(r.URL.Query().Get("email"))
	if err != nil {
		return err
	}
	var p personJSON
	err = s.db.Read().QueryRowContext(r.Context(), `SELECT id, email, sign_public, box_public FROM users WHERE email = ?`, email).Scan(&p.ID, &p.Email, &p.SignPublic, &p.BoxPublic)
	if errors.Is(err, sql.ErrNoRows) {
		return fail(http.StatusNotFound, "no_such_user", "Nobody with that email uses this server.")
	}
	if err != nil {
		return err
	}
	return ok(w, p)
}

func (s *Server) sharedWithMe(w http.ResponseWriter, r *http.Request, sess *Session) error {
	grants, err := scanGrants(s.db.Read().QueryContext(r.Context(), grantSelect+`WHERE g.user_id = ? ORDER BY g.created_at DESC`, sess.UserID))
	if err != nil {
		return err
	}
	type item struct {
		Node  nodeJSON  `json:"node"`
		Grant grantJSON `json:"grant"`
	}
	out := []item{}
	for _, g := range grants {
		a, err := s.access(r.Context(), s.db.Read(), sess.UserID, g.NodeID, Viewer)
		if errors.Is(err, errNotFound) {
			continue // in the owner's trash
		}
		if err != nil {
			return err
		}
		list := []nodeJSON{a.node.json(a.Role)}
		if err := s.decorate(r.Context(), list); err != nil {
			return err
		}
		list[0].ParentID = ""
		out = append(out, item{list[0], g})
	}
	return ok(w, map[string]any{"items": out})
}

func (s *Server) listGrants(w http.ResponseWriter, r *http.Request, sess *Session) error {
	a, err := s.access(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"), Owner)
	if err != nil {
		return err
	}
	out, err := loadGrants(r.Context(), s.db.Read(), a.ID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"grants": out})
}

// checkGrant verifies the owner's signature over the grant. The recipient does
// the same with the owner's pinned key, which is the check that matters.
func (s *Server) checkGrant(ctx context.Context, tx *txn, ownerID, nodeID string, gen int64, granteeID, role, sealed, sig string) error {
	if err := checkBox("Shared key", sealed, sealedKey, sealedKey); err != nil {
		return err
	}
	var public string
	if err := tx.QueryRowContext(ctx, `SELECT sign_public FROM users WHERE id = ?`, ownerID).Scan(&public); err != nil {
		return err
	}
	if !verifySig(public, sig, signedMessage("grant", nodeID, gen, ownerID, granteeID, role, sealed)) {
		return invalid("The share signature is not valid.")
	}
	return nil
}

func (s *Server) putGrant(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Role      string `json:"role"`
		KeyGen    int64  `json:"keyGen"`
		SealedKey string `json:"sealedKey"`
		Signature string `json:"signature"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if parseRole(in.Role) == None {
		return invalid("The role must be viewer or editor.")
	}
	grantee := r.PathValue("user")
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Owner)
		if err != nil {
			return err
		}
		if a.isRoot() {
			return invalid("Share a folder or file, not your whole drive.")
		}
		if a.Trashed {
			return conflict("trashed", "That item is in the trash.")
		}
		if grantee == sess.UserID {
			return invalid("You already own this.")
		}
		if err := checkGen(a.KeyGen, in.KeyGen); err != nil {
			return err
		}
		var email string
		err = tx.QueryRowContext(r.Context(), `SELECT email FROM users WHERE id = ?`, grantee).Scan(&email)
		if errors.Is(err, sql.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		if err := s.checkGrant(r.Context(), tx, sess.UserID, a.ID, a.KeyGen, grantee, in.Role, in.SealedKey, in.Signature); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO grants(node_id, user_id, role, key_gen, sealed_key, signature, created_at) VALUES (?,?,?,?,?,?,?)
			ON CONFLICT DO UPDATE SET role = excluded.role, key_gen = excluded.key_gen, sealed_key = excluded.sealed_key, signature = excluded.signature`,
			a.ID, grantee, in.Role, a.KeyGen, in.SealedKey, in.Signature, now()); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "share.grant", a.ID, map[string]string{"with": email, "role": in.Role}), a.OwnerID, grantee)
	})
	if err != nil {
		return err
	}
	return done(w)
}

// deleteGrant ends access at once. The owner can remove anyone; a guest can
// remove themselves. Either way the item is flagged for key rotation, because
// the former guest still knows the current key.
func (s *Server) deleteGrant(w http.ResponseWriter, r *http.Request, sess *Session) error {
	nodeID, grantee := r.PathValue("id"), r.PathValue("user")
	err := s.tx(r.Context(), func(tx *txn) error {
		need := Owner
		if grantee == sess.UserID {
			need = Viewer
		}
		a, err := s.access(r.Context(), tx, sess.UserID, nodeID, need)
		if err != nil {
			return err
		}
		if err := mustHit(tx.ExecContext(r.Context(), `DELETE FROM grants WHERE node_id = ? AND user_id = ?`, a.ID, grantee)); err != nil {
			return errNotFound
		}
		if _, err := tx.ExecContext(r.Context(), `UPDATE nodes SET rotation_due = 1 WHERE id = ?`, a.ID); err != nil {
			return err
		}
		var email string
		if err := tx.QueryRowContext(r.Context(), `SELECT email FROM users WHERE id = ?`, grantee).Scan(&email); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "share.revoke", a.ID, map[string]string{"with": email}), a.OwnerID, grantee)
	})
	if err != nil {
		return err
	}
	return done(w)
}
