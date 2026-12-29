// Package ops holds offline maintenance: opening the data directory, integrity
// checks that need no keys, and backups.
package ops

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/Nishan3411/vaultspace/internal/audit"
	"github.com/Nishan3411/vaultspace/internal/authn"
	"github.com/Nishan3411/vaultspace/internal/blob"
	"github.com/Nishan3411/vaultspace/internal/config"
	"github.com/Nishan3411/vaultspace/internal/db"
)

const (
	dbName  = "vaultspace.db"
	keyName = "server.key"
	blobDir = "blobs"
)

// Data is an open data directory.
type Data struct {
	DB    *db.DB
	Blobs *blob.Disk
	Keys  *authn.Keyring
}

func (d *Data) Close() error { return d.DB.Close() }

func Open(cfg config.Config) (*Data, error) {
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, err
	}
	key := cfg.ServerKey
	if key == nil {
		var err error
		if key, err = loadOrCreateKey(filepath.Join(cfg.DataDir, keyName)); err != nil {
			return nil, err
		}
	}
	keys, err := authn.NewKeyring(key)
	if err != nil {
		return nil, err
	}
	blobs, err := blob.NewDisk(filepath.Join(cfg.DataDir, blobDir))
	if err != nil {
		return nil, err
	}
	d, err := db.Open(filepath.Join(cfg.DataDir, dbName))
	if err != nil {
		return nil, err
	}
	return &Data{DB: d, Blobs: blobs, Keys: keys}, nil
}

// loadOrCreateKey keeps the key that protects TOTP secrets at rest. It cannot
// decrypt files; losing it only means people must set up their authenticator again.
func loadOrCreateKey(path string) ([]byte, error) {
	b, err := os.ReadFile(path)
	if err == nil {
		if len(b) != 32 {
			return nil, fmt.Errorf("%s is damaged: want 32 bytes, have %d", path, len(b))
		}
		return b, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	b = authn.RandomBytes(32)
	return b, os.WriteFile(path, b, 0o600)
}

// Report is the outcome of Verify.
type Report struct {
	Accounts, Events, Contents, Chunks int
	Problems                           []string
}

// Verify checks every audit chain and re-hashes every stored chunk. It detects
// disk damage and clumsy tampering without any key; clients detect the rest.
func Verify(ctx context.Context, d *Data) (*Report, error) {
	rep := &Report{}
	users, err := queryStrings(ctx, d, `SELECT id FROM users ORDER BY id`)
	if err != nil {
		return nil, err
	}
	for _, u := range users {
		rows, err := audit.List(ctx, d.DB.Read(), u, 0, -1)
		if err != nil {
			return nil, err
		}
		rep.Accounts++
		rep.Events += len(rows)
		if err := audit.Verify(rows); err != nil {
			rep.Problems = append(rep.Problems, fmt.Sprintf("audit log of account %s: %v", u, err))
		}
	}
	contents, err := queryStrings(ctx, d, `SELECT id FROM contents ORDER BY id`)
	if err != nil {
		return nil, err
	}
	for _, c := range contents {
		rep.Contents++
		if err := verifyContent(ctx, d, c, rep); err != nil {
			return nil, err
		}
	}
	return rep, nil
}

func verifyContent(ctx context.Context, d *Data, id string, rep *Report) error {
	var want int
	if err := d.DB.Read().QueryRowContext(ctx, `SELECT chunk_count FROM contents WHERE id = ?`, id).Scan(&want); err != nil {
		return err
	}
	rows, err := d.DB.Read().QueryContext(ctx, `SELECT idx, sha256 FROM chunks WHERE content_id = ? ORDER BY idx`, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	n := 0
	for rows.Next() {
		var idx int
		var sum string
		if err := rows.Scan(&idx, &sum); err != nil {
			return err
		}
		n++
		rep.Chunks++
		b, err := d.Blobs.Get(ctx, id, idx)
		if err != nil {
			rep.Problems = append(rep.Problems, fmt.Sprintf("content %s chunk %d: %v", id, idx, err))
			continue
		}
		h := sha256.Sum256(b)
		if hex.EncodeToString(h[:]) != sum {
			rep.Problems = append(rep.Problems, fmt.Sprintf("content %s chunk %d: bytes on disk do not match the recorded hash", id, idx))
		}
	}
	if n != want {
		rep.Problems = append(rep.Problems, fmt.Sprintf("content %s: %d of %d chunks recorded", id, n, want))
	}
	return rows.Err()
}

func queryStrings(ctx context.Context, d *Data, q string) ([]string, error) {
	rows, err := d.DB.Read().QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// Backup writes a consistent copy to dest while the server keeps running. The
// database snapshot is taken first; committed blobs never change, so every blob
// the snapshot refers to is still there (or was deleted by its owner since,
// which is reported).
func Backup(ctx context.Context, cfg config.Config, d *Data, dest string) (missing int, err error) {
	if _, err := os.Stat(dest); !errors.Is(err, fs.ErrNotExist) {
		return 0, fmt.Errorf("%s already exists; choose a new directory", dest)
	}
	if err := os.MkdirAll(dest, 0o700); err != nil {
		return 0, err
	}
	if err := d.DB.Snapshot(ctx, filepath.Join(dest, dbName)); err != nil {
		return 0, err
	}
	if err := os.Chmod(filepath.Join(dest, dbName), 0o600); err != nil {
		return 0, err
	}
	if cfg.ServerKey == nil {
		k, err := os.ReadFile(filepath.Join(cfg.DataDir, keyName))
		if err != nil {
			return 0, err
		}
		if err := os.WriteFile(filepath.Join(dest, keyName), k, 0o600); err != nil {
			return 0, err
		}
	}
	snap, err := db.Open(filepath.Join(dest, dbName))
	if err != nil {
		return 0, err
	}
	defer snap.Close()
	out, err := blob.NewDisk(filepath.Join(dest, blobDir))
	if err != nil {
		return 0, err
	}
	rows, err := snap.Read().QueryContext(ctx, `SELECT content_id, idx FROM chunks`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var idx int
		if err := rows.Scan(&id, &idx); err != nil {
			return missing, err
		}
		b, err := d.Blobs.Get(ctx, id, idx)
		if errors.Is(err, blob.ErrNotFound) {
			missing++
			continue
		}
		if err != nil {
			return missing, err
		}
		if err := out.Put(ctx, id, idx, b); err != nil {
			return missing, err
		}
	}
	return missing, rows.Err()
}
