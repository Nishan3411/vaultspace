package server

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

type personJSON struct {
	ID         string `json:"id"`
	Email      string `json:"email"`
	SignPublic string `json:"signPublic"`
	BoxPublic  string `json:"boxPublic"`
}

type contentJSON struct {
	ID          string `json:"id"`
	WrappedKey  string `json:"wrappedKey"`
	EncMeta     string `json:"encMeta"`
	ChunkCount  int    `json:"chunkCount"`
	CipherBytes int64  `json:"cipherBytes"`
}

type versionJSON struct {
	Number    int         `json:"number"`
	Manifest  string      `json:"manifest"`
	Signature string      `json:"signature"`
	Author    personJSON  `json:"author"`
	CreatedAt string      `json:"createdAt"`
	Content   contentJSON `json:"content"`
}

type nodeJSON struct {
	ID          string       `json:"id"`
	OwnerID     string       `json:"ownerId"`
	ParentID    string       `json:"parentId"`
	Kind        string       `json:"kind"`
	EncName     string       `json:"encName"`
	WrappedKey  string       `json:"wrappedKey"`
	KeyGen      int64        `json:"keyGen"`
	RotationDue bool         `json:"rotationDue"`
	CreatedAt   string       `json:"createdAt"`
	UpdatedAt   string       `json:"updatedAt"`
	TrashedAt   *string      `json:"trashedAt"`
	Role        string       `json:"role"`
	Grants      int          `json:"grantCount"`
	Links       int          `json:"linkCount"`
	Current     *versionJSON `json:"current"`
}

func (n node) json(role Role) nodeJSON {
	return nodeJSON{ID: n.ID, OwnerID: n.OwnerID, ParentID: n.ParentID, Kind: n.Kind, EncName: n.EncName, WrappedKey: n.WrappedKey,
		KeyGen: n.KeyGen, RotationDue: n.RotationDue && role == Owner, CreatedAt: n.CreatedAt, UpdatedAt: n.UpdatedAt, TrashedAt: n.TrashedAt, Role: role.String()}
}

const versionCols = `v.number, v.manifest, v.signature, v.created_at, u.id, u.email, u.sign_public, u.box_public, c.id, c.wrapped_key, c.enc_meta, c.chunk_count, c.cipher_bytes`
const versionFrom = ` FROM versions v JOIN users u ON u.id = v.author_id JOIN contents c ON c.id = v.content_id `

func (v *versionJSON) dest() []any {
	return []any{&v.Number, &v.Manifest, &v.Signature, &v.CreatedAt, &v.Author.ID, &v.Author.Email, &v.Author.SignPublic, &v.Author.BoxPublic,
		&v.Content.ID, &v.Content.WrappedKey, &v.Content.EncMeta, &v.Content.ChunkCount, &v.Content.CipherBytes}
}

// decorate adds the current version and, for owners, share counters.
func (s *Server) decorate(ctx context.Context, out []nodeJSON) error {
	for i := range out {
		n := &out[i]
		if n.Kind == "file" {
			var v versionJSON
			err := s.db.Read().QueryRowContext(ctx, `SELECT `+versionCols+versionFrom+`WHERE v.node_id = ? ORDER BY v.number DESC LIMIT 1`, n.ID).Scan(v.dest()...)
			if err != nil {
				return err
			}
			n.Current = &v
		}
		if n.Role == "owner" {
			if err := s.db.Read().QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM grants WHERE node_id = ?), (SELECT COUNT(*) FROM links WHERE node_id = ? AND revoked_at IS NULL AND expires_at > ?)`,
				n.ID, n.ID, now()).Scan(&n.Grants, &n.Links); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Server) queryNodes(ctx context.Context, role func(node) Role, where string, args ...any) ([]nodeJSON, error) {
	rows, err := s.db.Read().QueryContext(ctx, `SELECT `+nodeCols+` FROM nodes n WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []nodeJSON{}
	for rows.Next() {
		var n node
		if err := rows.Scan(n.dest()...); err != nil {
			return nil, err
		}
		out = append(out, n.json(role(n)))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	return out, s.decorate(ctx, out)
}

// getNode returns the node, the chain of wrapped keys that leads to it, and for
// guests the signed grant that opens the first key in that chain.
func (s *Server) getNode(w http.ResponseWriter, r *http.Request, sess *Session) error {
	a, err := s.access(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"), Viewer)
	if err != nil {
		return err
	}
	path := make([]nodeJSON, len(a.Path))
	for i, n := range a.Path {
		path[i] = n.json(a.Role)
	}
	if a.GrantNode != "" {
		path[0].ParentID = "" // a guest has no business knowing where the item lives above the share
	}
	if err := s.decorate(r.Context(), path[len(path)-1:]); err != nil {
		return err
	}
	out := map[string]any{"node": path[len(path)-1], "path": path, "trashed": a.Trashed}
	if a.GrantNode != "" {
		g, err := s.loadGrant(r.Context(), a.GrantNode, sess.UserID)
		if err != nil {
			return err
		}
		out["grant"] = g
	}
	return ok(w, out)
}

func (s *Server) children(w http.ResponseWriter, r *http.Request, sess *Session) error {
	a, err := s.access(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"), Viewer)
	if err != nil {
		return err
	}
	if a.Kind != "folder" {
		return invalid("That is not a folder.")
	}
	out, err := s.queryNodes(r.Context(), func(node) Role { return a.Role }, `n.parent_id = ? AND n.trashed_at IS NULL ORDER BY n.created_at, n.id`, a.ID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"children": out})
}

func (s *Server) createFolder(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		ID           string `json:"id"`
		ParentID     string `json:"parentId"`
		ParentKeyGen int64  `json:"parentKeyGen"`
		EncName      string `json:"encName"`
		WrappedKey   string `json:"wrappedKey"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := firstErr(checkID(in.ID, in.ParentID), checkBox("Name", in.EncName, nameMin, nameMax), checkWrapped("Folder key", in.WrappedKey)); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		p, err := s.folder(r.Context(), tx, sess.UserID, in.ParentID, Editor)
		if err != nil {
			return err
		}
		if err := checkGen(p.KeyGen, in.ParentKeyGen); err != nil {
			return err
		}
		if len(p.Path) > 64 {
			return invalid("Folders can be nested 64 levels deep at most.")
		}
		if err := newIDFree(r.Context(), tx, in.ID); err != nil {
			return err
		}
		t := now()
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO nodes(id, owner_id, parent_id, kind, enc_name, wrapped_key, created_at, updated_at) VALUES (?,?,?,'folder',?,?,?,?)`,
			in.ID, p.OwnerID, in.ParentID, in.EncName, in.WrappedKey, t, t); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "folder.create", in.ID, nil), p.OwnerID, sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

// checkGen makes key rotation safe against concurrent writers: whatever a client
// wrapped under an older generation of a key is refused and must be redone.
func checkGen(have, got int64) error {
	if have != got {
		return conflict("key_rotated", "The keys for this item were rotated. Reload and try again.")
	}
	return nil
}

func (s *Server) rename(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		EncName string `json:"encName"`
		KeyGen  int64  `json:"keyGen"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := checkBox("Name", in.EncName, nameMin, nameMax); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Editor)
		if err != nil {
			return err
		}
		if a.isRoot() {
			return invalid("The top folder cannot be renamed.")
		}
		if err := checkGen(a.KeyGen, in.KeyGen); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `UPDATE nodes SET enc_name = ?, updated_at = ? WHERE id = ?`, in.EncName, now(), a.ID); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "item.rename", a.ID, nil), a.OwnerID, sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

type placement struct {
	ParentID     string `json:"parentId"`
	ParentKeyGen int64  `json:"parentKeyGen"`
	WrappedKey   string `json:"wrappedKey"`
}

// relocate puts a node under another folder of the same owner. The client has
// re-wrapped the node key for the new parent.
func (s *Server) relocate(ctx context.Context, tx *txn, userID string, a *access, to placement) error {
	if err := firstErr(checkID(to.ParentID), checkWrapped("Key", to.WrappedKey)); err != nil {
		return err
	}
	dest, err := s.folder(ctx, tx, userID, to.ParentID, Editor)
	if err != nil {
		return err
	}
	if dest.OwnerID != a.OwnerID {
		return invalid("Items cannot be moved between different owners. Download and upload it instead.")
	}
	if err := checkGen(dest.KeyGen, to.ParentKeyGen); err != nil {
		return err
	}
	// The full ancestry is needed here, not just the part a guest can see.
	above, err := ancestors(ctx, tx, dest.ID)
	if err != nil {
		return err
	}
	for _, id := range above {
		if id == a.ID {
			return invalid("A folder cannot be moved into itself.")
		}
	}
	if len(above) > 64 {
		return invalid("Folders can be nested 64 levels deep at most.")
	}
	// People who could open the item through the old folder still know its key.
	// Flag it so the owner's client rotates the keys.
	before, err := ancestors(ctx, tx, a.ParentID)
	if err != nil {
		return err
	}
	lost, err := guestsLost(ctx, tx, before, above)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE nodes SET parent_id = ?, wrapped_key = ?, rotation_due = rotation_due OR ?, updated_at = ? WHERE id = ?`, dest.ID, to.WrappedKey, lost, now(), a.ID)
	return err
}

func ancestors(ctx context.Context, q querier, id string) ([]string, error) {
	rows, err := q.QueryContext(ctx, `WITH RECURSIVE up(id) AS (SELECT ? UNION SELECT n.parent_id FROM nodes n JOIN up ON n.id = up.id WHERE n.parent_id IS NOT NULL) SELECT id FROM up`, id)
	if err != nil {
		return nil, err
	}
	return collect(rows)
}

func collect(rows *sql.Rows) ([]string, error) {
	defer rows.Close()
	var out []string
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func guestsLost(ctx context.Context, q querier, before, after []string) (bool, error) {
	guests := func(ids []string) (map[string]bool, error) {
		args := make([]any, len(ids))
		for i, id := range ids {
			args[i] = id
		}
		rows, err := q.QueryContext(ctx, `SELECT DISTINCT user_id FROM grants WHERE node_id IN (?`+strings.Repeat(",?", len(ids)-1)+`)`, args...)
		if err != nil {
			return nil, err
		}
		list, err := collect(rows)
		m := map[string]bool{}
		for _, g := range list {
			m[g] = true
		}
		return m, err
	}
	b, err := guests(before)
	if err != nil {
		return false, err
	}
	a, err := guests(after)
	if err != nil {
		return false, err
	}
	for g := range b {
		if !a[g] {
			return true, nil
		}
	}
	return false, nil
}

// parentAccess checks that the caller may take the node out of its folder. The
// top item of a share belongs to the owner's folder, so a guest cannot move or
// trash it even with editor rights on it.
func (s *Server) parentAccess(ctx context.Context, q querier, userID string, a *access) error {
	if a.isRoot() {
		return invalid("The top folder cannot be moved or trashed.")
	}
	if _, err := s.access(ctx, q, userID, a.ParentID, Editor); err != nil {
		return errReadOnly
	}
	return nil
}

func (s *Server) move(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in placement
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Editor)
		if err != nil {
			return err
		}
		if err := s.parentAccess(r.Context(), tx, sess.UserID, a); err != nil {
			return err
		}
		if a.Trashed {
			return conflict("trashed", "That item is in the trash. Restore it first.")
		}
		if err := s.relocate(r.Context(), tx, sess.UserID, a, in); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "item.move", a.ID, nil), a.OwnerID, sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

func (s *Server) trash(w http.ResponseWriter, r *http.Request, sess *Session) error {
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Editor)
		if err != nil {
			return err
		}
		if err := s.parentAccess(r.Context(), tx, sess.UserID, a); err != nil {
			return err
		}
		if a.TrashedAt != nil {
			return nil
		}
		if _, err := tx.ExecContext(r.Context(), `UPDATE nodes SET trashed_at = ? WHERE id = ?`, now(), a.ID); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "item.trash", a.ID, nil), a.OwnerID, sess.UserID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

// restore puts an item back where it was. If that folder is itself in the trash
// the client gets 409 and can send a new place instead.
func (s *Server) restore(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		To *placement `json:"to"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Owner)
		if err != nil {
			return err
		}
		if a.TrashedAt == nil {
			return invalid("That item is not in the trash.")
		}
		if in.To != nil {
			if err := s.relocate(r.Context(), tx, sess.UserID, a, *in.To); err != nil {
				return err
			}
		} else if p, err := s.access(r.Context(), tx, sess.UserID, a.ParentID, Owner); err != nil {
			return err
		} else if p.Trashed {
			return conflict("parent_trashed", "The folder it was in is also in the trash.")
		}
		if _, err := tx.ExecContext(r.Context(), `UPDATE nodes SET trashed_at = NULL WHERE id = ?`, a.ID); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "item.restore", a.ID, nil), a.OwnerID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

const subtreeCTE = `WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT n.id FROM nodes n JOIN sub ON n.parent_id = sub.id) `

// purge deletes a trashed item for good: rows first, then blobs. If the process
// dies in between, the orphan sweep at the next start removes the blobs.
func (s *Server) purge(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var contents []string
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Owner)
		if err != nil {
			return err
		}
		if a.isRoot() {
			return invalid("The top folder cannot be deleted.")
		}
		if !a.Trashed {
			return conflict("not_trashed", "Move the item to the trash first.")
		}
		rows, err := tx.QueryContext(r.Context(), subtreeCTE+`SELECT c.id FROM contents c JOIN sub ON c.node_id = sub.id`, a.ID)
		if err != nil {
			return err
		}
		if contents, err = collect(rows); err != nil {
			return err
		}
		for _, c := range contents {
			if _, err := tx.ExecContext(r.Context(), `DELETE FROM chunks WHERE content_id = ?`, c); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM nodes WHERE id = ?`, a.ID); err != nil {
			return err
		}
		return s.record(r.Context(), tx, s.event(r, sess, "item.delete", a.ID, map[string]string{"contents": strconv.Itoa(len(contents))}), a.OwnerID)
	})
	if err != nil {
		return err
	}
	for _, c := range contents {
		if err := s.blobs.Delete(context.WithoutCancel(r.Context()), c); err != nil {
			writeLogErr("delete blob", err)
		}
	}
	return done(w)
}

func (s *Server) listTrash(w http.ResponseWriter, r *http.Request, sess *Session) error {
	out, err := s.queryNodes(r.Context(), func(node) Role { return Owner }, `n.owner_id = ? AND n.trashed_at IS NOT NULL ORDER BY n.trashed_at DESC`, sess.UserID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"items": out})
}

// ---------------------------------------------------------------- key rotation

type subtreeNode struct {
	nodeJSON
	Contents   []wrappedContent `json:"contents"`
	GrantsList []grantJSON      `json:"grants"`
}

type wrappedContent struct {
	ID         string `json:"id"`
	WrappedKey string `json:"wrappedKey"`
}

func (s *Server) loadSubtree(ctx context.Context, q querier, rootID string) ([]subtreeNode, error) {
	rows, err := q.QueryContext(ctx, subtreeCTE+`SELECT `+nodeCols+` FROM sub JOIN nodes n ON n.id = sub.id`, rootID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []subtreeNode
	for rows.Next() {
		var n node
		if err := rows.Scan(n.dest()...); err != nil {
			return nil, err
		}
		out = append(out, subtreeNode{nodeJSON: n.json(Owner), Contents: []wrappedContent{}, GrantsList: []grantJSON{}})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	for i := range out {
		cs, err := q.QueryContext(ctx, `SELECT id, wrapped_key FROM contents WHERE node_id = ?`, out[i].ID)
		if err != nil {
			return nil, err
		}
		for cs.Next() {
			var c wrappedContent
			if err := cs.Scan(&c.ID, &c.WrappedKey); err != nil {
				cs.Close()
				return nil, err
			}
			out[i].Contents = append(out[i].Contents, c)
		}
		cs.Close()
		if err := cs.Err(); err != nil {
			return nil, err
		}
		if out[i].GrantsList, err = loadGrants(ctx, q, out[i].ID); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *Server) subtree(w http.ResponseWriter, r *http.Request, sess *Session) error {
	a, err := s.access(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"), Owner)
	if err != nil {
		return err
	}
	out, err := s.loadSubtree(r.Context(), s.db.Read(), a.ID)
	if err != nil {
		return err
	}
	return ok(w, map[string]any{"nodes": out})
}

type rotatedNode struct {
	ID         string           `json:"id"`
	EncName    string           `json:"encName"`
	WrappedKey string           `json:"wrappedKey"`
	Contents   []wrappedContent `json:"contents"`
	Grants     []struct {
		UserID    string `json:"userId"`
		SealedKey string `json:"sealedKey"`
		Signature string `json:"signature"`
	} `json:"grants"`
}

// rotate replaces the key of an item and of everything below it in one
// transaction. The server cannot check the ciphertext, but it does insist that
// the request covers exactly the current set of nodes, contents and grants, so
// a concurrent upload or share can never be left behind under an old key.
func (s *Server) rotate(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		KeyGens map[string]int64 `json:"keyGens"`
		Nodes   []rotatedNode    `json:"nodes"`
	}
	if err := readJSON(w, r, bodyLarge, &in); err != nil {
		return err
	}
	stale := conflict("stale", "Something in this folder changed meanwhile. Try again.")
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Owner)
		if err != nil {
			return err
		}
		if a.isRoot() {
			return invalid("The top folder is never shared, so its key does not need rotating.")
		}
		cur, err := s.loadSubtree(r.Context(), tx, a.ID)
		if err != nil {
			return err
		}
		byID := map[string]rotatedNode{}
		for _, n := range in.Nodes {
			byID[n.ID] = n
		}
		if len(byID) != len(cur) || len(in.Nodes) != len(cur) {
			return stale
		}
		t := now()
		for _, c := range cur {
			n, found := byID[c.ID]
			if !found || in.KeyGens[c.ID] != c.KeyGen || len(n.Contents) != len(c.Contents) || len(n.Grants) != len(c.GrantsList) {
				return stale
			}
			if err := firstErr(checkBox("Name", n.EncName, nameMin, nameMax), checkWrapped("Key", n.WrappedKey)); err != nil {
				return err
			}
			gen := c.KeyGen + 1
			if _, err := tx.ExecContext(r.Context(), `UPDATE nodes SET enc_name = ?, wrapped_key = ?, key_gen = ?, rotation_due = 0, updated_at = ? WHERE id = ?`, n.EncName, n.WrappedKey, gen, t, c.ID); err != nil {
				return err
			}
			for _, wc := range n.Contents {
				if err := checkWrapped("Content key", wc.WrappedKey); err != nil {
					return err
				}
				if err := mustHit(tx.ExecContext(r.Context(), `UPDATE contents SET wrapped_key = ? WHERE id = ? AND node_id = ?`, wc.WrappedKey, wc.ID, c.ID)); err != nil {
					return stale
				}
			}
			roles := map[string]string{}
			for _, g := range c.GrantsList {
				roles[g.User.ID] = g.Role
			}
			for _, g := range n.Grants {
				role, found := roles[g.UserID]
				if !found {
					return stale
				}
				delete(roles, g.UserID)
				if err := s.checkGrant(r.Context(), tx, sess.UserID, c.ID, gen, g.UserID, role, g.SealedKey, g.Signature); err != nil {
					return err
				}
				if err := mustHit(tx.ExecContext(r.Context(), `UPDATE grants SET key_gen = ?, sealed_key = ?, signature = ? WHERE node_id = ? AND user_id = ?`, gen, g.SealedKey, g.Signature, c.ID, g.UserID)); err != nil {
					return stale
				}
			}
		}
		return s.record(r.Context(), tx, s.event(r, sess, "keys.rotate", a.ID, map[string]string{"items": strconv.Itoa(len(cur))}), a.OwnerID)
	})
	if err != nil {
		return err
	}
	return done(w)
}

var errMissed = errors.New("no row matched")

func mustHit(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return errMissed
	}
	return nil
}
