package server

import (
	"context"
	"net/http"
)

// indexNode is one item of the caller's own drive together with what the
// overview pages need: who has access, how many versions there are, and how
// much space all of them take. Names and keys stay ciphertext, as everywhere.
type indexNode struct {
	nodeJSON
	GrantsList  []grantJSON `json:"grants"`
	Versions    int         `json:"versions"`
	StoredBytes int64       `json:"storedBytes"`
}

// index returns the whole drive in one answer, so the browser can decrypt it
// once and search, sort and add up without asking the server anything more.
// The server therefore never learns what somebody searches for.
func (s *Server) index(w http.ResponseWriter, r *http.Request, sess *Session) error {
	ctx := r.Context()
	nodes, err := s.queryNodes(ctx, func(node) Role { return Owner }, `n.owner_id = ?`, sess.UserID)
	if err != nil {
		return err
	}
	out := make([]indexNode, len(nodes))
	at := make(map[string]*indexNode, len(nodes))
	for i, n := range nodes {
		out[i] = indexNode{nodeJSON: n, GrantsList: []grantJSON{}}
		at[n.ID] = &out[i]
	}
	grants, err := scanGrants(s.db.Read().QueryContext(ctx, grantSelect+`WHERE n.owner_id = ? ORDER BY u.email`, sess.UserID))
	if err != nil {
		return err
	}
	for _, g := range grants {
		if n := at[g.NodeID]; n != nil {
			n.GrantsList = append(n.GrantsList, g)
		}
	}
	if err := s.addUse(ctx, sess.UserID, at); err != nil {
		return err
	}
	return ok(w, map[string]any{"nodes": out})
}

func (s *Server) addUse(ctx context.Context, userID string, at map[string]*indexNode) error {
	rows, err := s.db.Read().QueryContext(ctx, `
		SELECT n.id, (SELECT COUNT(*) FROM versions v WHERE v.node_id = n.id), (SELECT COALESCE(SUM(c.cipher_bytes), 0) FROM contents c WHERE c.node_id = n.id)
		FROM nodes n WHERE n.owner_id = ? AND n.kind = 'file'`, userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var versions int
		var bytes int64
		if err := rows.Scan(&id, &versions, &bytes); err != nil {
			return err
		}
		if n := at[id]; n != nil {
			n.Versions, n.StoredBytes = versions, bytes
		}
	}
	return rows.Err()
}
