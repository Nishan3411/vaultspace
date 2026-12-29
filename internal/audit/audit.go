// Package audit keeps one tamper-evident hash chain per account and can
// forward events to an external collector.
package audit

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

var Genesis = strings.Repeat("0", 64)

// Event is the part of the payload that callers supply. It must never contain
// anything the server is not supposed to know; file names are not available here
// in the first place.
type Event struct {
	Seq     int64             `json:"seq"`
	At      string            `json:"at"`
	Action  string            `json:"action"`
	Outcome string            `json:"outcome"`
	Actor   string            `json:"actor"` // email, or "link:<id>" / "unknown"
	Target  string            `json:"target,omitempty"`
	IP      string            `json:"ip,omitempty"`
	Session string            `json:"session,omitempty"`
	Detail  map[string]string `json:"detail,omitempty"`
}

type Row struct {
	Seq      int64  `json:"seq"`
	Payload  string `json:"payload"`
	PrevHash string `json:"prevHash"`
	Hash     string `json:"hash"`
}

// Hash links one payload to everything before it.
func Hash(prev, payload string) string {
	h := sha256.Sum256([]byte(prev + "\n" + payload))
	return hex.EncodeToString(h[:])
}

// Append adds an event to userID's chain inside the caller's transaction, so an
// action and its audit record commit or fail together.
func Append(ctx context.Context, tx *sql.Tx, userID string, e Event) (Event, error) {
	var seq int64
	prev := Genesis
	err := tx.QueryRowContext(ctx, `SELECT seq, hash FROM audit_events WHERE user_id = ? ORDER BY seq DESC LIMIT 1`, userID).Scan(&seq, &prev)
	if err != nil && err != sql.ErrNoRows {
		return e, err
	}
	e.Seq = seq + 1
	e.At = time.Now().UTC().Format(time.RFC3339Nano)
	if e.Outcome == "" {
		e.Outcome = "success"
	}
	payload, err := json.Marshal(e)
	if err != nil {
		return e, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO audit_events(user_id, seq, payload, prev_hash, hash) VALUES (?,?,?,?,?)`,
		userID, e.Seq, string(payload), prev, Hash(prev, string(payload)))
	return e, err
}

type querier interface {
	QueryContext(ctx context.Context, q string, args ...any) (*sql.Rows, error)
}

func List(ctx context.Context, q querier, userID string, after int64, limit int) ([]Row, error) {
	rows, err := q.QueryContext(ctx, `SELECT seq, payload, prev_hash, hash FROM audit_events WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`, userID, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Row{}
	for rows.Next() {
		var r Row
		if err := rows.Scan(&r.Seq, &r.Payload, &r.PrevHash, &r.Hash); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Verify recomputes a chain from its first event and reports the first break.
func Verify(rows []Row) error {
	prev := Genesis
	for i, r := range rows {
		if r.Seq != int64(i+1) {
			return fmt.Errorf("event %d is missing", i+1)
		}
		if r.PrevHash != prev || Hash(prev, r.Payload) != r.Hash {
			return fmt.Errorf("event %d was altered", r.Seq)
		}
		prev = r.Hash
	}
	return nil
}
