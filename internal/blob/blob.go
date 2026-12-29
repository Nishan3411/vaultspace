// Package blob stores ciphertext chunks. The server treats them as opaque
// bytes; everything that gives them meaning lives in the client.
package blob

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
)

var ErrNotFound = errors.New("blob: not found")

// Store is the storage seam. A chunk is addressed by (content id, index).
type Store interface {
	Put(ctx context.Context, content string, index int, data []byte) error
	Get(ctx context.Context, content string, index int) ([]byte, error)
	// Delete removes every chunk of a content. Deleting an absent content is not an error.
	Delete(ctx context.Context, content string) error
	// List returns every content id that has data, for orphan collection.
	List(ctx context.Context) ([]string, error)
}

// Disk keeps chunks at root/ab/<content>/<index>.
type Disk struct{ root string }

func NewDisk(root string) (*Disk, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, err
	}
	return &Disk{root: root}, nil
}

var idPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// dir refuses anything that is not a canonical UUID, so an id can never escape root.
func (d *Disk) dir(content string) (string, error) {
	if !idPattern.MatchString(content) {
		return "", fmt.Errorf("blob: invalid content id %q", content)
	}
	return filepath.Join(d.root, content[:2], content), nil
}

func (d *Disk) Path(content string, index int) (string, error) {
	dir, err := d.dir(content)
	return filepath.Join(dir, strconv.Itoa(index)), err
}

// Put writes to a temporary file, syncs it and renames it into place, so a
// crash never leaves a half-written chunk under its final name.
func (d *Disk) Put(_ context.Context, content string, index int, data []byte) error {
	dir, err := d.dir(content)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.Write(data); err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(dir, strconv.Itoa(index)))
}

func (d *Disk) Get(_ context.Context, content string, index int) ([]byte, error) {
	p, err := d.Path(content, index)
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, ErrNotFound
	}
	return b, err
}

func (d *Disk) Delete(_ context.Context, content string) error {
	dir, err := d.dir(content)
	if err != nil {
		return err
	}
	return os.RemoveAll(dir)
}

func (d *Disk) List(_ context.Context) ([]string, error) {
	var out []string
	shards, err := os.ReadDir(d.root)
	if err != nil {
		return nil, err
	}
	for _, s := range shards {
		if !s.IsDir() || len(s.Name()) != 2 {
			continue
		}
		entries, err := os.ReadDir(filepath.Join(d.root, s.Name()))
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			if e.IsDir() && idPattern.MatchString(e.Name()) {
				out = append(out, e.Name())
			}
		}
	}
	return out, nil
}
