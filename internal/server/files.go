package server

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"

	"github.com/Nishan3411/vaultspace/internal/blob"
)

const (
	chunkSizeMin  = 64 << 10
	chunkSizeMax  = 4 << 20
	chunkCountMax = 100_000
	uploadTTL     = 7 * 24 * time.Hour
)

// ---------------------------------------------------------------- signatures

// signedMessage mirrors aad() in the client: length-prefixed fields after a context label.
func signedMessage(context string, fields ...any) []byte {
	var out []byte
	add := func(b []byte) {
		out = binary.BigEndian.AppendUint32(out, uint32(len(b)))
		out = append(out, b...)
	}
	add([]byte("vaultspace/" + context + "/v1"))
	for _, f := range fields {
		switch v := f.(type) {
		case string:
			add([]byte(v))
		case int64:
			add(binary.BigEndian.AppendUint32(nil, uint32(v)))
		}
	}
	return out
}

func verifySig(public, sig string, msg []byte) bool {
	pk, err1 := base64.RawURLEncoding.DecodeString(public)
	sg, err2 := base64.RawURLEncoding.DecodeString(sig)
	return err1 == nil && err2 == nil && len(pk) == ed25519.PublicKeySize && ed25519.Verify(pk, msg, sg)
}

// ---------------------------------------------------------------- versions

type manifest struct {
	T           string `json:"t"`
	File        string `json:"file"`
	Number      int    `json:"number"`
	Content     string `json:"content"`
	ChunkSize   int    `json:"chunkSize"`
	ChunkCount  int    `json:"chunkCount"`
	CipherBytes int64  `json:"cipherBytes"`
	Digest      string `json:"digest"`
	MetaHash    string `json:"metaHash"`
	Prev        string `json:"prev"`
	Author      string `json:"author"`
	At          string `json:"at"`
}

func sha256Hex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// checkManifest verifies what the server can: the signature, that the manifest
// extends the current history, and that it describes the bytes on disk. Clients
// verify all of it again; this only keeps broken uploads out.
func (s *Server) checkManifest(ctx context.Context, tx *txn, userID, nodeID, contentID, encMeta, text, sig string) (*manifest, error) {
	var m manifest
	if len(text) > 4096 || json.Unmarshal([]byte(text), &m) != nil || m.T != "vaultspace/manifest/v1" {
		return nil, invalid("The version manifest is not readable.")
	}
	var public string
	if err := tx.QueryRowContext(ctx, `SELECT sign_public FROM users WHERE id = ?`, userID).Scan(&public); err != nil {
		return nil, err
	}
	if !verifySig(public, sig, signedMessage("manifest-signature", text)) {
		return nil, invalid("The version manifest signature is not valid.")
	}
	head, prevText := 0, ""
	err := tx.QueryRowContext(ctx, `SELECT number, manifest FROM versions WHERE node_id = ? ORDER BY number DESC LIMIT 1`, nodeID).Scan(&head, &prevText)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	prev := ""
	if head > 0 {
		prev = sha256Hex([]byte(prevText))
	}
	if m.Number != head+1 || m.Prev != prev {
		return nil, conflict("version_conflict", "Someone else saved a new version meanwhile.")
	}
	if m.File != nodeID || m.Content != contentID || m.Author != userID || m.MetaHash != sha256Hex([]byte(encMeta)) {
		return nil, invalid("The version manifest does not describe this upload.")
	}
	rows, err := tx.QueryContext(ctx, `SELECT idx, sha256, size FROM chunks WHERE content_id = ? ORDER BY idx`, contentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	h := sha256.New()
	var count int
	var total int64
	for rows.Next() {
		var idx, size int
		var sum string
		if err := rows.Scan(&idx, &sum, &size); err != nil {
			return nil, err
		}
		if idx != count {
			return nil, conflict("incomplete", "Some chunks have not been uploaded yet.")
		}
		raw, err := hex.DecodeString(sum)
		if err != nil {
			return nil, err
		}
		h.Write(raw)
		count++
		total += int64(size)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if count != m.ChunkCount {
		return nil, conflict("incomplete", "Some chunks have not been uploaded yet.")
	}
	if total != m.CipherBytes || hex.EncodeToString(h.Sum(nil)) != m.Digest {
		return nil, invalid("The version manifest does not match the uploaded chunks.")
	}
	return &m, nil
}

func (s *Server) versions(w http.ResponseWriter, r *http.Request, sess *Session) error {
	a, err := s.access(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"), Viewer)
	if err != nil {
		return err
	}
	rows, err := s.db.Read().QueryContext(r.Context(), `SELECT `+versionCols+versionFrom+`WHERE v.node_id = ? ORDER BY v.number`, a.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []versionJSON{}
	for rows.Next() {
		var v versionJSON
		if err := rows.Scan(v.dest()...); err != nil {
			return err
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return ok(w, map[string]any{"versions": out})
}

// restoreVersion appends a new version that points at an older content. History
// is never rewritten and nothing is re-encrypted.
func (s *Server) restoreVersion(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		ContentID string `json:"contentId"`
		Manifest  string `json:"manifest"`
		Signature string `json:"signature"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	err := s.tx(r.Context(), func(tx *txn) error {
		a, err := s.access(r.Context(), tx, sess.UserID, r.PathValue("id"), Editor)
		if err != nil {
			return err
		}
		var encMeta string
		err = tx.QueryRowContext(r.Context(), `SELECT enc_meta FROM contents WHERE id = ? AND node_id = ?`, in.ContentID, a.ID).Scan(&encMeta)
		if errors.Is(err, sql.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		m, err := s.checkManifest(r.Context(), tx, sess.UserID, a.ID, in.ContentID, encMeta, in.Manifest, in.Signature)
		if err != nil {
			return err
		}
		return s.addVersion(r, tx, sess, a.OwnerID, a.ID, m, in.Manifest, in.Signature, "version.restore")
	})
	if err != nil {
		return err
	}
	return done(w)
}

func (s *Server) addVersion(r *http.Request, tx *txn, sess *Session, ownerID, nodeID string, m *manifest, text, sig, action string) error {
	t := now()
	if _, err := tx.ExecContext(r.Context(), `INSERT INTO versions(node_id, number, content_id, manifest, signature, author_id, created_at) VALUES (?,?,?,?,?,?,?)`,
		nodeID, m.Number, m.Content, text, sig, sess.UserID, t); err != nil {
		return err
	}
	if _, err := tx.ExecContext(r.Context(), `UPDATE nodes SET updated_at = ? WHERE id = ?`, t, nodeID); err != nil {
		return err
	}
	return s.record(r.Context(), tx, s.event(r, sess, action, nodeID, map[string]string{"version": strconv.Itoa(m.Number)}), ownerID, sess.UserID)
}

// ---------------------------------------------------------------- download

func (s *Server) getChunk(w http.ResponseWriter, r *http.Request, sess *Session) error {
	a, err := s.access(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"), Viewer)
	if err != nil {
		return err
	}
	// The content must belong to this very file, or access to one file would open any other.
	content := r.PathValue("content")
	var one int
	err = s.db.Read().QueryRowContext(r.Context(), `SELECT 1 FROM contents WHERE id = ? AND node_id = ?`, content, a.ID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if err := s.sendChunk(w, r, content); err != nil {
		return err
	}
	key := sess.ID + content
	if _, seen := s.reads.get(key); !seen {
		s.reads.put(key, true, 10*time.Minute)
		ctx := context.WithoutCancel(r.Context())
		if err := s.tx(ctx, func(tx *txn) error {
			return s.record(ctx, tx, s.event(r, sess, "file.read", a.ID, map[string]string{"content": content}), a.OwnerID, sess.UserID)
		}); err != nil {
			writeLogErr("audit file.read", err)
		}
	}
	return nil
}

func (s *Server) sendChunk(w http.ResponseWriter, r *http.Request, content string) error {
	idx, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || idx < 0 || idx > chunkCountMax {
		return invalid("Malformed chunk index.")
	}
	b, err := s.blobs.Get(r.Context(), content, idx)
	if errors.Is(err, blob.ErrNotFound) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	_, _ = w.Write(b)
	return nil
}

// ---------------------------------------------------------------- upload

type upload struct {
	ID          string `json:"id"`
	NodeID      string `json:"nodeId"`
	ParentID    string `json:"parentId"`
	ContentID   string `json:"contentId"`
	ChunkSize   int    `json:"chunkSize"`
	ChunkCount  int    `json:"chunkCount"`
	CipherBytes int64  `json:"cipherBytes"`
	ResumeState string `json:"resumeState"`
	CreatedAt   string `json:"createdAt"`
	ExpiresAt   string `json:"expiresAt"`
	// Received maps chunk index to the SHA-256 of the stored ciphertext.
	Received map[int]string `json:"received"`
}

const uploadCols = `id, node_id, parent_id, content_id, chunk_size, chunk_count, cipher_bytes, resume_state, created_at, expires_at`

func (u *upload) dest() []any {
	return []any{&u.ID, &u.NodeID, &u.ParentID, &u.ContentID, &u.ChunkSize, &u.ChunkCount, &u.CipherBytes, &u.ResumeState, &u.CreatedAt, &u.ExpiresAt}
}

// loadUpload only ever finds the caller's own uploads.
func loadUpload(ctx context.Context, q querier, userID, id string) (*upload, error) {
	var u upload
	err := q.QueryRowContext(ctx, `SELECT `+uploadCols+` FROM uploads WHERE id = ? AND user_id = ? AND expires_at > ?`, id, userID, now()).Scan(u.dest()...)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	}
	return &u, err
}

func (u *upload) loadReceived(ctx context.Context, q querier) error {
	rows, err := q.QueryContext(ctx, `SELECT idx, sha256 FROM chunks WHERE content_id = ?`, u.ContentID)
	if err != nil {
		return err
	}
	defer rows.Close()
	u.Received = map[int]string{}
	for rows.Next() {
		var i int
		var h string
		if err := rows.Scan(&i, &h); err != nil {
			return err
		}
		u.Received[i] = h
	}
	return rows.Err()
}

func (s *Server) createUpload(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		NodeID      string `json:"nodeId"`
		ParentID    string `json:"parentId"`
		ContentID   string `json:"contentId"`
		ChunkSize   int    `json:"chunkSize"`
		ChunkCount  int    `json:"chunkCount"`
		CipherBytes int64  `json:"cipherBytes"`
		ResumeState string `json:"resumeState"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := firstErr(checkID(in.NodeID, in.ContentID), checkBox("Resume state", in.ResumeState, boxOverhead, 16<<10)); err != nil {
		return err
	}
	full := int64(in.ChunkSize + boxOverhead)
	if in.ChunkSize < chunkSizeMin || in.ChunkSize > chunkSizeMax || in.ChunkCount < 1 || in.ChunkCount > chunkCountMax ||
		in.CipherBytes < full*int64(in.ChunkCount-1)+boxOverhead || in.CipherBytes > full*int64(in.ChunkCount) {
		return invalid("The chunk layout is not valid.")
	}
	id := uuid.NewString()
	err := s.tx(r.Context(), func(tx *txn) error {
		var ownerID string
		if in.ParentID != "" {
			p, err := s.folder(r.Context(), tx, sess.UserID, in.ParentID, Editor)
			if err != nil {
				return err
			}
			if err := newIDFree(r.Context(), tx, in.NodeID); err != nil {
				return err
			}
			ownerID = p.OwnerID
		} else {
			a, err := s.access(r.Context(), tx, sess.UserID, in.NodeID, Editor)
			if err != nil {
				return err
			}
			if a.Kind != "file" {
				return invalid("That is not a file.")
			}
			ownerID = a.OwnerID
		}
		// A reused content id would let one upload overwrite another's chunks.
		var taken int
		if err := tx.QueryRowContext(r.Context(), `SELECT (SELECT COUNT(*) FROM contents WHERE id = ?) + (SELECT COUNT(*) FROM uploads WHERE content_id = ?)`, in.ContentID, in.ContentID).Scan(&taken); err != nil {
			return err
		}
		if taken > 0 {
			return conflict("id_taken", "That id is already in use.")
		}
		used, err := usedBytes(r.Context(), tx, ownerID)
		if err != nil {
			return err
		}
		var open int64
		var mine int
		if err := tx.QueryRowContext(r.Context(), `SELECT COALESCE(SUM(cipher_bytes), 0), (SELECT COUNT(*) FROM uploads WHERE user_id = ?) FROM uploads WHERE owner_id = ?`, sess.UserID, ownerID).Scan(&open, &mine); err != nil {
			return err
		}
		if used+open+in.CipherBytes > s.cfg.QuotaBytes {
			return fail(http.StatusInsufficientStorage, "quota", "There is not enough storage left for this file.")
		}
		if mine >= 100 {
			return conflict("too_many_uploads", "Finish or discard some of your unfinished uploads first.")
		}
		t := time.Now()
		_, err = tx.ExecContext(r.Context(), `INSERT INTO uploads(id, user_id, owner_id, node_id, parent_id, content_id, chunk_size, chunk_count, cipher_bytes, resume_state, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
			id, sess.UserID, ownerID, in.NodeID, in.ParentID, in.ContentID, in.ChunkSize, in.ChunkCount, in.CipherBytes, in.ResumeState, stamp(t), stamp(t.Add(uploadTTL)))
		return err
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]string{"id": id})
}

func (s *Server) listUploads(w http.ResponseWriter, r *http.Request, sess *Session) error {
	rows, err := s.db.Read().QueryContext(r.Context(), `SELECT `+uploadCols+` FROM uploads WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC`, sess.UserID, now())
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []*upload{}
	for rows.Next() {
		u := &upload{}
		if err := rows.Scan(u.dest()...); err != nil {
			return err
		}
		out = append(out, u)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, u := range out {
		if err := u.loadReceived(r.Context(), s.db.Read()); err != nil {
			return err
		}
	}
	return ok(w, map[string]any{"uploads": out})
}

func (s *Server) getUpload(w http.ResponseWriter, r *http.Request, sess *Session) error {
	u, err := loadUpload(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"))
	if err != nil {
		return err
	}
	if err := u.loadReceived(r.Context(), s.db.Read()); err != nil {
		return err
	}
	return ok(w, u)
}

// putChunk is idempotent: sending the same index again replaces it, until the
// upload is completed. The per-upload lock keeps a late retry from replacing a
// chunk after its hash went into a committed manifest.
func (s *Server) putChunk(w http.ResponseWriter, r *http.Request, sess *Session) error {
	u, err := loadUpload(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"))
	if err != nil {
		return err
	}
	idx, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || idx < 0 || idx >= u.ChunkCount {
		return invalid("Malformed chunk index.")
	}
	want := int64(u.ChunkSize + boxOverhead)
	if idx == u.ChunkCount-1 {
		want = u.CipherBytes - want*int64(u.ChunkCount-1)
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, want))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return fail(http.StatusRequestEntityTooLarge, "too_large", "The chunk is larger than declared.")
		}
		return invalid("The chunk did not arrive completely.")
	}
	if int64(len(body)) != want {
		return invalid("The chunk has the wrong size.")
	}
	sum := sha256Hex(body)
	if got := r.Header.Get("X-Chunk-SHA256"); got != "" && got != sum {
		return invalid("The chunk was damaged in transit.")
	}
	unlock := s.uploads.lock(u.ID)
	defer unlock()
	if _, err := loadUpload(r.Context(), s.db.Read(), sess.UserID, u.ID); err != nil {
		return err
	}
	if err := s.blobs.Put(r.Context(), u.ContentID, idx, body); err != nil {
		return err
	}
	if err := s.tx(r.Context(), func(tx *txn) error {
		_, err := tx.ExecContext(r.Context(), `INSERT INTO chunks(content_id, idx, sha256, size) VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET sha256 = excluded.sha256, size = excluded.size`, u.ContentID, idx, sum, len(body))
		return err
	}); err != nil {
		return err
	}
	return done(w)
}

func (s *Server) completeUpload(w http.ResponseWriter, r *http.Request, sess *Session) error {
	var in struct {
		Manifest   string `json:"manifest"`
		Signature  string `json:"signature"`
		ContentKey string `json:"wrappedContentKey"`
		EncMeta    string `json:"encMeta"`
		KeyGen     int64  `json:"keyGen"` // of the parent folder for a new file, of the file for a new version
		EncName    string `json:"encName"`
		NodeKey    string `json:"wrappedNodeKey"`
	}
	if err := readJSON(w, r, bodyDefault, &in); err != nil {
		return err
	}
	if err := firstErr(checkWrapped("Content key", in.ContentKey), checkBox("File details", in.EncMeta, boxOverhead, metaMax)); err != nil {
		return err
	}
	unlock := s.uploads.lock(r.PathValue("id"))
	defer unlock()
	var nodeID string
	err := s.tx(r.Context(), func(tx *txn) error {
		u, err := loadUpload(r.Context(), tx, sess.UserID, r.PathValue("id"))
		if err != nil {
			return err
		}
		nodeID = u.NodeID
		t, action := now(), "version.create"
		var ownerID string
		if u.ParentID != "" { // access is checked again: it may have been revoked during the upload
			action = "file.create"
			if err := firstErr(checkBox("Name", in.EncName, nameMin, nameMax), checkWrapped("File key", in.NodeKey)); err != nil {
				return err
			}
			p, err := s.folder(r.Context(), tx, sess.UserID, u.ParentID, Editor)
			if err != nil {
				return err
			}
			if err := checkGen(p.KeyGen, in.KeyGen); err != nil {
				return err
			}
			ownerID = p.OwnerID
			if _, err := tx.ExecContext(r.Context(), `INSERT INTO nodes(id, owner_id, parent_id, kind, enc_name, wrapped_key, created_at, updated_at) VALUES (?,?,?,'file',?,?,?,?)`,
				u.NodeID, ownerID, u.ParentID, in.EncName, in.NodeKey, t, t); err != nil {
				return err
			}
		} else {
			a, err := s.access(r.Context(), tx, sess.UserID, u.NodeID, Editor)
			if err != nil {
				return err
			}
			if err := checkGen(a.KeyGen, in.KeyGen); err != nil {
				return err
			}
			ownerID = a.OwnerID
		}
		m, err := s.checkManifest(r.Context(), tx, sess.UserID, u.NodeID, u.ContentID, in.EncMeta, in.Manifest, in.Signature)
		if err != nil {
			return err
		}
		if m.ChunkCount != u.ChunkCount || m.ChunkSize != u.ChunkSize || m.CipherBytes != u.CipherBytes {
			return invalid("The version manifest does not describe this upload.")
		}
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO contents(id, node_id, wrapped_key, enc_meta, chunk_size, chunk_count, cipher_bytes, created_at) VALUES (?,?,?,?,?,?,?,?)`,
			u.ContentID, u.NodeID, in.ContentKey, in.EncMeta, u.ChunkSize, u.ChunkCount, u.CipherBytes, t); err != nil {
			return err
		}
		if _, err := tx.ExecContext(r.Context(), `DELETE FROM uploads WHERE id = ?`, u.ID); err != nil {
			return err
		}
		return s.addVersion(r, tx, sess, ownerID, u.NodeID, m, in.Manifest, in.Signature, action)
	})
	if err != nil {
		return err
	}
	return ok(w, map[string]string{"nodeId": nodeID})
}

func (s *Server) abortUpload(w http.ResponseWriter, r *http.Request, sess *Session) error {
	unlock := s.uploads.lock(r.PathValue("id"))
	defer unlock()
	u, err := loadUpload(r.Context(), s.db.Read(), sess.UserID, r.PathValue("id"))
	if err != nil {
		return err
	}
	if err := s.dropUpload(r.Context(), u.ID, u.ContentID); err != nil {
		return err
	}
	return done(w)
}

func (s *Server) dropUpload(ctx context.Context, id, content string) error {
	err := s.tx(ctx, func(tx *txn) error {
		if err := mustHit(tx.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, id)); err != nil {
			return errNotFound
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM chunks WHERE content_id = ?`, content)
		return err
	})
	if err != nil {
		return err
	}
	return s.blobs.Delete(context.WithoutCancel(ctx), content)
}

// ---------------------------------------------------------------- housekeeping

// Janitor removes expired uploads, sessions and tickets every interval until ctx ends.
func (s *Server) Janitor(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if err := s.sweep(ctx); err != nil && ctx.Err() == nil {
			writeLogErr("janitor", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *Server) sweep(ctx context.Context) error {
	rows, err := s.db.Read().QueryContext(ctx, `SELECT id, content_id FROM uploads WHERE expires_at <= ?`, now())
	if err != nil {
		return err
	}
	var expired [][2]string
	for rows.Next() {
		var e [2]string
		if err := rows.Scan(&e[0], &e[1]); err != nil {
			rows.Close()
			return err
		}
		expired = append(expired, e)
	}
	rows.Close()
	for _, e := range expired {
		unlock := s.uploads.lock(e[0])
		err := s.dropUpload(ctx, e[0], e[1])
		unlock()
		if err != nil {
			return err
		}
	}
	return s.tx(ctx, func(tx *txn) error {
		t := time.Now()
		if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at <= ? OR last_seen <= ?`, stamp(t), stamp(t.Add(-s.cfg.SessionIdle))); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM link_tickets WHERE expires_at <= ?`, stamp(t))
		return err
	})
}

// SweepOrphans deletes blobs that no row refers to: the leftovers of a crash
// between committing a deletion and removing the files. Run it before serving.
func (s *Server) SweepOrphans(ctx context.Context) (int, error) {
	ids, err := s.blobs.List(ctx)
	if err != nil {
		return 0, err
	}
	n := 0
	for _, id := range ids {
		var known int
		if err := s.db.Read().QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM contents WHERE id = ?) + (SELECT COUNT(*) FROM uploads WHERE content_id = ?)`, id, id).Scan(&known); err != nil {
			return n, err
		}
		if known == 0 {
			if err := s.blobs.Delete(ctx, id); err != nil {
				return n, err
			}
			n++
		}
	}
	return n, nil
}
