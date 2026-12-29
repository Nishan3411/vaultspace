package server

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/Nishan3411/vaultspace/internal/config"
)

func newRecorder(t *testing.T, bodies chan<- string) string {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		bodies <- string(b)
	}))
	t.Cleanup(ts.Close)
	return ts.URL
}

func TestUploadChecks(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	f := &file{id: newUUID(), content: newUUID(), chunks: randomChunks(testChunk+boxOverhead, 100)}
	good := uploadBody(f.id, a.root, f.content, f.chunks)
	for name, change := range map[string]obj{
		"tiny chunks": {"chunkSize": 100}, "huge chunks": {"chunkSize": chunkSizeMax + 1}, "no chunks": {"chunkCount": 0},
		"size too small for the count": {"cipherBytes": 100}, "size too large for the count": {"cipherBytes": 10 << 20}, "bad id": {"nodeId": "../../x"},
	} {
		b := obj{}
		for k, v := range good {
			b[k] = v
		}
		for k, v := range change {
			b[k] = v
		}
		if got, _ := a.do("POST", "/api/uploads", b); got != 400 {
			t.Errorf("%s: %d", name, got)
		}
	}
	id := a.must(200, "POST", "/api/uploads", good)["id"].(string)
	chunk := func(i int) string { return fmt.Sprintf("/api/uploads/%s/chunks/%d", id, i) }
	a.must(413, "PUT", chunk(1), append(f.chunks[1], 0))
	a.must(400, "PUT", chunk(1), f.chunks[1][:99])
	a.must(400, "PUT", chunk(2), f.chunks[1])
	a.must(400, "PUT", chunk(-1), f.chunks[1])
	a.must(400, "PUT", chunk(1), f.chunks[1], "X-Chunk-SHA256", sha256Hex([]byte("other")))
	a.must(204, "PUT", chunk(1), f.chunks[1])
	if got, out := a.do("POST", "/api/uploads/"+id+"/complete", a.completeBody(f, 1, "")); got != 409 || code(out) != "incomplete" {
		t.Errorf("incomplete upload: %d %s", got, code(out))
	}
	a.must(204, "PUT", chunk(0), f.chunks[0])

	complete := func(edit func(obj)) (int, string) {
		b := a.completeBody(f, 1, "")
		edit(b)
		got, out := a.do("POST", "/api/uploads/"+id+"/complete", b)
		return got, code(out)
	}
	other := &file{id: f.id, content: f.content, chunks: randomChunks(testChunk+boxOverhead, 100)}
	for name, edit := range map[string]func(obj){
		"unsigned edit":     func(b obj) { b["manifest"] = b["manifest"].(string) + " " },
		"other chunks":      func(b obj) { b["manifest"], b["signature"] = a.manifest(other, 1, "", b["encMeta"].(string)) },
		"other metadata":    func(b obj) { b["encMeta"] = box(120) },
		"missing file key":  func(b obj) { b["wrappedNodeKey"] = "" },
		"oversized details": func(b obj) { b["encMeta"] = box(metaMax + 1) },
	} {
		if got, _ := complete(edit); got != 400 {
			t.Errorf("%s: %d", name, got)
		}
	}
	if got, c := complete(func(b obj) { b["manifest"], b["signature"] = a.manifest(f, 2, "", b["encMeta"].(string)) }); got != 409 || c != "version_conflict" {
		t.Errorf("wrong number: %d %s", got, c)
	}
	if got, c := complete(func(b obj) { b["keyGen"] = 7 }); got != 409 || c != "key_rotated" {
		t.Errorf("stale key: %d %s", got, c)
	}
	if got, c := complete(func(obj) {}); got != 200 {
		t.Fatalf("valid upload refused: %d %s", got, c)
	}
	a.must(404, "PUT", chunk(0), f.chunks[0]) // a late retry cannot touch a finished file
}

func TestQuotaCountsOpenUploads(t *testing.T) {
	w := newWorld(t, func(c *config.Config) { c.QuotaBytes = 2*(testChunk+boxOverhead) + 150 })
	a := w.register("a@example.com")
	a.upload(a.root)
	id, _ := func() (string, *file) {
		f := &file{id: newUUID(), content: newUUID(), chunks: randomChunks(testChunk + boxOverhead)}
		return a.must(200, "POST", "/api/uploads", uploadBody(f.id, a.root, f.content, f.chunks))["id"].(string), f
	}()
	big := uploadBody(newUUID(), a.root, newUUID(), randomChunks(100))
	a.must(507, "POST", "/api/uploads", big)
	a.must(204, "DELETE", "/api/uploads/"+id, nil)
	a.must(200, "POST", "/api/uploads", big)
}

func TestConcurrentVersionsGetDistinctNumbers(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	f := a.upload(a.root)
	prev := sha256Hex([]byte(f.text))
	type job struct {
		id   string
		body obj
	}
	var jobs []job
	for range 6 {
		id, v := a.open(f.id, "")
		jobs = append(jobs, job{id, a.completeBody(v, 2, prev)})
	}
	var wg sync.WaitGroup
	codes := make([]int, len(jobs))
	for i, j := range jobs {
		wg.Add(1)
		go func() { defer wg.Done(); codes[i], _ = a.do("POST", "/api/uploads/"+j.id+"/complete", j.body) }()
	}
	wg.Wait()
	won := 0
	for _, c := range codes {
		if c == 200 {
			won++
		} else if c != 409 {
			t.Errorf("unexpected status %d", c)
		}
	}
	if won != 1 {
		t.Errorf("%d writers claimed version 2", won)
	}
}

func TestRotationMustCoverEverything(t *testing.T) {
	w := newWorld(t)
	a, b := w.register("a@example.com"), w.register("b@example.com")
	top := a.folder(a.root)
	a.upload(top)
	a.share(top, b, "viewer")
	body := a.rotateBody(top)
	a.upload(top) // arrives between reading the tree and rotating it
	if got, out := a.do("POST", "/api/nodes/"+top+"/rotate", body); got != 409 || code(out) != "stale" {
		t.Errorf("rotation missed a new file: %d %s", got, code(out))
	}
	body = a.rotateBody(top)
	body["nodes"].([]obj)[0]["grants"] = []obj{}
	a.must(409, "POST", "/api/nodes/"+top+"/rotate", body)
	a.must(204, "POST", "/api/nodes/"+top+"/rotate", a.rotateBody(top))
	a.must(409, "POST", "/api/nodes/"+top+"/rename", obj{"encName": encName(), "keyGen": 1})
	a.must(204, "POST", "/api/nodes/"+top+"/rename", obj{"encName": encName(), "keyGen": 2})
	a.must(400, "POST", "/api/nodes/"+a.root+"/rotate", obj{"keyGens": obj{}, "nodes": []obj{}})
}

func TestGrantSignatureIsChecked(t *testing.T) {
	w := newWorld(t)
	a, b := w.register("a@example.com"), w.register("b@example.com")
	f := a.folder(a.root)
	body := a.grantBody(f, 1, b, "viewer")
	body["role"] = "editor" // signed as viewer
	a.must(400, "PUT", "/api/nodes/"+f+"/grants/"+b.id, body)
	a.must(400, "PUT", "/api/nodes/"+a.root+"/grants/"+b.id, a.grantBody(a.root, 1, b, "viewer"))
	a.must(404, "PUT", "/api/nodes/"+f+"/grants/"+newUUID(), a.grantBody(f, 1, b, "viewer"))
}

func TestOrphanSweep(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	f := a.upload(a.root)
	_, open := a.open(newUUID(), a.root)
	ghost := newUUID()
	if err := w.s.blobs.Put(context.Background(), ghost, 0, []byte("left over")); err != nil {
		t.Fatal(err)
	}
	if n, err := w.s.SweepOrphans(context.Background()); err != nil || n != 1 {
		t.Fatalf("removed %d, %v", n, err)
	}
	for _, c := range []string{f.content, open.content} {
		if _, err := w.s.blobs.Get(context.Background(), c, 0); err != nil {
			t.Errorf("live content removed: %v", err)
		}
	}
}
