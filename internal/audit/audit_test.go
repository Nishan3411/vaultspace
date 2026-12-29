package audit

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/Nishan3411/vaultspace/internal/db"
)

func testDB(t *testing.T) *db.DB {
	t.Helper()
	d, err := db.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	err = d.Tx(context.Background(), func(tx *sql.Tx) error {
		for _, id := range []string{"a", "b"} {
			if _, err := tx.Exec(`INSERT INTO users(id,email,created_at,kdf_salt,kdf_ops,kdf_mem,auth_hash,wrapped_pw,recovery_hash,wrapped_rec,identity,sign_public,box_public,root_id) VALUES (?,?,'','',0,0,'','','','','','','','')`, id, id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestChainDetectsTampering(t *testing.T) {
	d, ctx := testDB(t), context.Background()
	for i := range 6 {
		user := []string{"a", "b"}[i%2]
		if err := d.Tx(ctx, func(tx *sql.Tx) error { _, err := Append(ctx, tx, user, Event{Action: "x"}); return err }); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := List(ctx, d.Read(), "a", 0, -1)
	if err != nil || len(rows) != 3 {
		t.Fatalf("rows=%d err=%v", len(rows), err)
	}
	if err := Verify(rows); err != nil {
		t.Fatal(err)
	}
	edit := append([]Row{}, rows...)
	edit[1].Payload += " "
	if Verify(edit) == nil {
		t.Error("edited payload passed")
	}
	if Verify([]Row{rows[0], rows[2]}) == nil {
		t.Error("missing event passed")
	}
	if Verify([]Row{rows[1], rows[0], rows[2]}) == nil {
		t.Error("reordered events passed")
	}
	if err := d.Tx(ctx, func(tx *sql.Tx) error { _, err := tx.Exec(`UPDATE audit_events SET payload = ''`); return err }); err == nil {
		t.Error("the database allowed an update")
	}
}

type fakeSentinel struct {
	*httptest.Server
	mu     sync.Mutex
	events []SentinelEvent
	fails  int
	calls  int
}

func newFake(t *testing.T, fails int) *fakeSentinel {
	f := &fakeSentinel{fails: fails}
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.calls++
		if r.Method != "POST" || r.URL.Path != "/api/v1/ingest/events" || r.Header.Get("Authorization") != "Bearer tok" || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("unexpected request %s %s %v", r.Method, r.URL, r.Header)
		}
		if f.calls <= f.fails {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		var batch []SentinelEvent
		d := json.NewDecoder(r.Body)
		d.DisallowUnknownFields()
		if err := d.Decode(&batch); err != nil {
			t.Errorf("body: %v", err)
		}
		f.events = append(f.events, batch...)
		w.WriteHeader(http.StatusAccepted)
	}))
	t.Cleanup(f.Close)
	return f
}

func TestForwarderDeliversAndRetries(t *testing.T) {
	fake := newFake(t, 2)
	f := NewForwarder(fake.URL, "tok")
	f.backoff = time.Millisecond
	for range 150 {
		f.Send(Event{At: "2026-01-02T03:04:05Z", Action: "auth.login", Outcome: "failure", Actor: "a@b.c", IP: "10.0.0.9", Target: "node", Detail: map[string]string{"method": "password"}})
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	f.Close(ctx)
	if len(fake.events) != 150 || f.Dropped() != 0 {
		t.Fatalf("delivered %d, dropped %d", len(fake.events), f.Dropped())
	}
	e := fake.events[0]
	if e.Timestamp != "2026-01-02T03:04:05Z" || e.Source != "vaultspace" || e.User != "a@b.c" || e.Action != "auth.login" || e.Outcome != "failure" ||
		e.Severity != "medium" || e.SrcIP != "10.0.0.9" || e.Message == "" || e.Attributes["method"] != "password" || e.Attributes["target"] != "node" {
		t.Errorf("wrong event %+v", e)
	}
}

func TestForwarderGivesUpWithoutBlocking(t *testing.T) {
	fake := newFake(t, 1000)
	f := NewForwarder(fake.URL, "tok")
	f.backoff = time.Millisecond
	start := time.Now()
	for range 5000 {
		f.Send(Event{Action: "x"})
	}
	if d := time.Since(start); d > time.Second {
		t.Errorf("Send blocked for %v", d)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	f.Close(ctx)
	if f.Dropped() != 5000 {
		t.Errorf("dropped %d, want all 5000 counted", f.Dropped())
	}
	NewForwarder("", "").Send(Event{}) // off by default: a nil forwarder is safe
}
