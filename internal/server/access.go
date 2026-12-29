package server

import (
	"context"
	"database/sql"
	"errors"
)

// Role is what the caller may do with one node.
type Role int

const (
	None Role = iota
	Viewer
	Editor
	Owner
)

func (r Role) String() string { return [...]string{"none", "viewer", "editor", "owner"}[r] }

func parseRole(s string) Role {
	switch s {
	case "viewer":
		return Viewer
	case "editor":
		return Editor
	}
	return None
}

type node struct {
	ID, OwnerID, ParentID, Kind, EncName, WrappedKey string
	KeyGen                                           int64
	RotationDue                                      bool
	CreatedAt, UpdatedAt                             string
	TrashedAt                                        *string
}

const nodeCols = `n.id, n.owner_id, COALESCE(n.parent_id, ''), n.kind, n.enc_name, n.wrapped_key, n.key_gen, n.rotation_due, n.created_at, n.updated_at, n.trashed_at`

func (n *node) dest() []any {
	return []any{&n.ID, &n.OwnerID, &n.ParentID, &n.Kind, &n.EncName, &n.WrappedKey, &n.KeyGen, &n.RotationDue, &n.CreatedAt, &n.UpdatedAt, &n.TrashedAt}
}

// access describes the caller's relation to a node.
type access struct {
	node
	Role    Role
	Trashed bool // the node or any folder above it is in the trash
	// Path runs from the highest node the caller may open down to this one. For
	// an owner that is the account root; for a guest, the topmost shared item.
	Path []node
	// GrantNode is the shared item through which a guest gets the key ("" for the owner).
	GrantNode string
}

func (a *access) isRoot() bool { return a.ParentID == "" }

// access is the one place where object-level authorisation is decided. A caller
// who may not see the node gets the same answer as for a node that does not
// exist, so ids cannot be probed.
func (s *Server) access(ctx context.Context, q querier, userID, nodeID string, need Role) (*access, error) {
	rows, err := q.QueryContext(ctx, `
		WITH RECURSIVE up(id, depth) AS (
			SELECT ?, 0
			UNION ALL
			SELECT n.parent_id, up.depth + 1 FROM nodes n JOIN up ON n.id = up.id WHERE n.parent_id IS NOT NULL
		)
		SELECT `+nodeCols+`, COALESCE(g.role, '')
		FROM up JOIN nodes n ON n.id = up.id
		LEFT JOIN grants g ON g.node_id = n.id AND g.user_id = ?
		ORDER BY up.depth DESC`, nodeID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	a := &access{}
	for rows.Next() {
		var n node
		var granted string
		if err := rows.Scan(append(n.dest(), &granted)...); err != nil {
			return nil, err
		}
		if n.OwnerID == userID {
			a.Role = Owner
		} else if role := parseRole(granted); role > a.Role {
			a.Role = role
		}
		if a.Role > None {
			if len(a.Path) == 0 && a.Role != Owner {
				a.GrantNode = n.ID
			}
			a.Path = append(a.Path, n)
		}
		a.Trashed = a.Trashed || n.TrashedAt != nil
		a.node = n
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if a.ID != nodeID || a.Role == None || (a.Role != Owner && a.Trashed) {
		return nil, errNotFound
	}
	if a.Role < need {
		return nil, errReadOnly
	}
	return a, nil
}

// folder is access() for a node that must be a live folder: a place to put things.
func (s *Server) folder(ctx context.Context, q querier, userID, id string, need Role) (*access, error) {
	a, err := s.access(ctx, q, userID, id, need)
	if err != nil {
		return nil, err
	}
	if a.Kind != "folder" {
		return nil, invalid("The destination is not a folder.")
	}
	if a.Trashed {
		return nil, conflict("trashed", "That folder is in the trash.")
	}
	return a, nil
}

func usedBytes(ctx context.Context, q querier, ownerID string) (n int64, err error) {
	err = q.QueryRowContext(ctx, `SELECT COALESCE(SUM(c.cipher_bytes), 0) FROM contents c JOIN nodes n ON n.id = c.node_id WHERE n.owner_id = ?`, ownerID).Scan(&n)
	return n, err
}

// newIDFree checks a client-chosen id. Ids are bound into the ciphertext, so
// the client must pick them before it encrypts.
func newIDFree(ctx context.Context, q querier, id string) error {
	var one int
	err := q.QueryRowContext(ctx, `SELECT 1 FROM nodes WHERE id = ? UNION SELECT 1 FROM uploads WHERE node_id = ? AND parent_id <> ''`, id, id).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return conflict("id_taken", "That id is already in use.")
}
