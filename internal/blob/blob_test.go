package blob

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestDisk(t *testing.T) {
	ctx, root := context.Background(), t.TempDir()
	d, err := NewDisk(filepath.Join(root, "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	const id = "0a1b2c3d-0000-4000-8000-000000000001"
	if _, err := d.Get(ctx, id, 0); !errors.Is(err, ErrNotFound) {
		t.Errorf("absent chunk: %v", err)
	}
	for i, v := range []string{"zero", "one", "zero again"} {
		if err := d.Put(ctx, id, i%2, []byte(v)); err != nil {
			t.Fatal(err)
		}
	}
	if b, err := d.Get(ctx, id, 0); err != nil || !bytes.Equal(b, []byte("zero again")) {
		t.Errorf("got %q, %v", b, err)
	}
	if ids, err := d.List(ctx); err != nil || len(ids) != 1 || ids[0] != id {
		t.Errorf("list %v, %v", ids, err)
	}
	if left, _ := filepath.Glob(filepath.Join(root, "blobs", "*", "*", ".tmp-*")); len(left) != 0 {
		t.Errorf("temporary files left: %v", left)
	}
	if err := d.Delete(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err := d.Delete(ctx, id); err != nil {
		t.Errorf("second delete: %v", err)
	}
}

func TestDiskRefusesPathsAsIDs(t *testing.T) {
	ctx, root := context.Background(), t.TempDir()
	victim := filepath.Join(root, "victim")
	if err := os.WriteFile(victim, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	d, _ := NewDisk(filepath.Join(root, "blobs"))
	for _, id := range []string{"", "..", "../victim", "../../victim", "/etc/passwd", "0a1b2c3d-0000-4000-8000-00000000000/", "0A1B2C3D-0000-4000-8000-000000000001"} {
		if d.Put(ctx, id, 0, nil) == nil || d.Delete(ctx, id) == nil {
			t.Errorf("id %q accepted", id)
		}
		if _, err := d.Get(ctx, id, 0); err == nil {
			t.Errorf("id %q readable", id)
		}
	}
	if _, err := os.Stat(victim); err != nil {
		t.Error(err)
	}
}
