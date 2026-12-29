// Package db opens the SQLite metadata store and applies migrations.
package db

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"net/url"
	"sort"

	_ "modernc.org/sqlite" // pure-Go driver, no cgo
)

//go:embed migrations/*.sql
var migrations embed.FS

// DB separates readers from the single writer. SQLite in WAL mode lets readers
// proceed during a write; write transactions start IMMEDIATE so two of them
// queue up instead of failing halfway with a lock upgrade error.
type DB struct {
	read  *sql.DB
	write *sql.DB
}

func Open(path string) (*DB, error) {
	dsn := func(extra string) string {
		p := url.PathEscape(path)
		return "file:" + p + "?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)" +
			"&_pragma=foreign_keys(1)&_pragma=secure_delete(1)" + extra
	}
	w, err := sql.Open("sqlite", dsn("&_txlock=immediate"))
	if err != nil {
		return nil, err
	}
	w.SetMaxOpenConns(1)
	if err := migrate(w); err != nil {
		w.Close()
		return nil, err
	}
	r, err := sql.Open("sqlite", dsn("&_pragma=query_only(1)"))
	if err != nil {
		w.Close()
		return nil, err
	}
	r.SetMaxOpenConns(4)
	return &DB{read: r, write: w}, nil
}

func (d *DB) Close() error {
	rerr := d.read.Close()
	if err := d.write.Close(); err != nil {
		return err
	}
	return rerr
}

// Read is for queries outside a transaction.
func (d *DB) Read() *sql.DB { return d.read }

// Tx runs fn in the write transaction and rolls back on any error.
func (d *DB) Tx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := d.write.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// Snapshot writes a consistent copy of the live database.
func (d *DB) Snapshot(ctx context.Context, dest string) error {
	_, err := d.write.ExecContext(ctx, "VACUUM INTO ?", dest)
	return err
}

func migrate(db *sql.DB) error {
	var have int
	if err := db.QueryRow("PRAGMA user_version").Scan(&have); err != nil {
		return err
	}
	files, err := migrations.ReadDir("migrations")
	if err != nil {
		return err
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Name() < files[j].Name() })
	if have > len(files) {
		return fmt.Errorf("database schema %d is newer than this binary (%d); refusing to open it", have, len(files))
	}
	for i := have; i < len(files); i++ {
		body, err := migrations.ReadFile("migrations/" + files[i].Name())
		if err != nil {
			return err
		}
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		if _, err = tx.Exec(string(body)); err == nil {
			_, err = tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", i+1))
		}
		if err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %s: %w", files[i].Name(), err)
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}
