package server

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/Nishan3411/vaultspace/internal/audit"
	"github.com/Nishan3411/vaultspace/internal/authn"
	"github.com/Nishan3411/vaultspace/internal/blob"
	"github.com/Nishan3411/vaultspace/internal/config"
	"github.com/Nishan3411/vaultspace/internal/db"
)

// These tests drive the HTTP surface with well-formed but meaningless
// ciphertext: the server cannot tell the difference, which is the point.

type world struct {
	t   *testing.T
	s   *Server
	ts  *httptest.Server
	cfg config.Config
}

func newWorld(t *testing.T, edit ...func(*config.Config)) *world {
	t.Helper()
	dir := t.TempDir()
	d, err := db.Open(dir + "/t.db")
	if err != nil {
		t.Fatal(err)
	}
	blobs, err := blob.NewDisk(dir + "/blobs")
	if err != nil {
		t.Fatal(err)
	}
	keys, _ := authn.NewKeyring(authn.RandomBytes(32))
	cfg := config.Config{PublicOrigin: "http://localhost:7399", QuotaBytes: 50 << 20, SessionTTL: time.Hour, SessionIdle: time.Hour, OpenRegistration: true}
	for _, e := range edit {
		e(&cfg)
	}
	s, err := New(cfg, d, blobs, keys, audit.NewForwarder(cfg.SentinelURL, cfg.SentinelToken), nil)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s.Handler())
	t.Cleanup(func() { ts.Close(); d.Close() })
	return &world{t: t, s: s, ts: ts, cfg: cfg}
}

func box(n int) string     { return base64.RawURLEncoding.EncodeToString(authn.RandomBytes(n)) }
func wrapped() string      { return box(wrappedKey) }
func encName() string      { return box(nameMin) }
func newUUID() string      { return uuid.NewString() }
func b64u(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

type obj = map[string]any

type actor struct {
	w              *world
	http           *http.Client
	id, email      string
	csrf, root     string
	secret, recSec string
	sign           ed25519.PrivateKey
	public         string
}

func (w *world) anon() *actor {
	jar, _ := cookiejar.New(nil)
	return &actor{w: w, http: &http.Client{Jar: jar}}
}

func (w *world) register(email string) *actor {
	w.t.Helper()
	a := w.anon()
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	a.id, a.email, a.root, a.secret, a.recSec, a.sign, a.public = newUUID(), email, newUUID(), box(32), box(32), priv, b64u(pub)
	a.must(200, "POST", "/api/auth/register", obj{
		"userId": a.id, "email": email, "password": a.pw(a.secret), "recovery": obj{"authSecret": a.recSec, "wrappedKey": wrapped()},
		"identity": box(64 + boxOverhead), "signPublic": a.public, "boxPublic": box(32),
		"root": obj{"id": a.root, "encName": encName(), "wrappedKey": wrapped()},
	})
	a.refresh()
	return a
}

func (a *actor) pw(secret string) obj {
	return obj{"salt": box(16), "kdf": obj{"alg": "argon2id13", "ops": 3, "memKiB": 65536}, "authSecret": secret, "wrappedKey": wrapped()}
}

func (a *actor) refresh() {
	a.w.t.Helper()
	a.csrf = a.must(200, "GET", "/api/session", nil)["csrf"].(string)
}

// login returns a second, independent session for the same person.
func (a *actor) login() (*actor, obj) {
	a.w.t.Helper()
	b := a.w.anon()
	b.id, b.email, b.root, b.secret, b.recSec, b.sign, b.public = a.id, a.email, a.root, a.secret, a.recSec, a.sign, a.public
	res := b.must(200, "POST", "/api/auth/login", obj{"email": a.email, "authSecret": a.secret})
	if res["status"] == "ok" {
		b.refresh()
	}
	return b, res
}

func (a *actor) do(method, path string, body any, headers ...string) (int, obj) {
	a.w.t.Helper()
	var rd io.Reader
	ct := ""
	switch v := body.(type) {
	case nil:
	case []byte:
		rd, ct = bytes.NewReader(v), "application/octet-stream"
	default:
		b, err := json.Marshal(v)
		if err != nil {
			a.w.t.Fatal(err)
		}
		rd, ct = bytes.NewReader(b), "application/json"
	}
	req, err := http.NewRequest(method, a.w.ts.URL+path, rd)
	if err != nil {
		a.w.t.Fatal(err)
	}
	if ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	if a.csrf != "" {
		req.Header.Set("X-CSRF-Token", a.csrf)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	res, err := a.http.Do(req)
	if err != nil {
		a.w.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		a.w.t.Fatal(err)
	}
	out := obj{}
	if strings.HasPrefix(res.Header.Get("Content-Type"), "application/json") {
		if err := json.Unmarshal(raw, &out); err != nil {
			a.w.t.Fatalf("%s %s: %v in %q", method, path, err, raw)
		}
	}
	out["_raw"] = string(raw)
	return res.StatusCode, out
}

func code(o obj) string {
	if e, ok := o["error"].(obj); ok {
		return e["code"].(string)
	}
	return ""
}

func (a *actor) must(want int, method, path string, body any, headers ...string) obj {
	a.w.t.Helper()
	got, out := a.do(method, path, body, headers...)
	if got != want {
		a.w.t.Fatalf("%s %s as %q: got %d, want %d: %s", method, path, a.email, got, want, out["_raw"])
	}
	return out
}

func (a *actor) folder(parent string) string {
	a.w.t.Helper()
	id := newUUID()
	a.must(204, "POST", "/api/folders", a.folderBody(id, parent))
	return id
}

func (a *actor) folderBody(id, parent string) obj {
	return obj{"id": id, "parentId": parent, "parentKeyGen": 1, "encName": encName(), "wrappedKey": wrapped()}
}

type file struct {
	id, content string
	chunks      [][]byte
	manifest    obj
	text        string
}

const testChunk = chunkSizeMin

func uploadBody(node, parent, content string, chunks [][]byte) obj {
	total := 0
	for _, c := range chunks {
		total += len(c)
	}
	return obj{"nodeId": node, "parentId": parent, "contentId": content, "chunkSize": testChunk, "chunkCount": len(chunks), "cipherBytes": total, "resumeState": box(100)}
}

func (a *actor) manifest(f *file, number int, prev, encMeta string) (string, string) {
	digest, total := []byte{}, 0
	for _, c := range f.chunks {
		sum := sha256.Sum256(c)
		digest = append(digest, sum[:]...)
		total += len(c)
	}
	m := manifest{T: "vaultspace/manifest/v1", File: f.id, Number: number, Content: f.content, ChunkSize: testChunk, ChunkCount: len(f.chunks),
		CipherBytes: int64(total), Digest: sha256Hex(digest), MetaHash: sha256Hex([]byte(encMeta)), Prev: prev, Author: a.id, At: "2026-01-01T00:00:00Z"}
	text, _ := json.Marshal(m)
	return string(text), a.signText(string(text))
}

func (a *actor) signText(text string) string {
	return b64u(ed25519.Sign(a.sign, signedMessage("manifest-signature", text)))
}

func randomChunks(sizes ...int) [][]byte {
	out := make([][]byte, len(sizes))
	for i, n := range sizes {
		out[i] = authn.RandomBytes(n)
	}
	return out
}

func (a *actor) completeBody(f *file, number int, prev string) obj {
	meta := box(120)
	text, sig := a.manifest(f, number, prev, meta)
	f.text = text
	return obj{"manifest": text, "signature": sig, "wrappedContentKey": wrapped(), "encMeta": meta, "keyGen": 1, "encName": encName(), "wrappedNodeKey": wrapped()}
}

// open starts an upload and sends its chunks without completing it.
func (a *actor) open(node, parent string) (string, *file) {
	a.w.t.Helper()
	f := &file{id: node, content: newUUID(), chunks: randomChunks(testChunk+boxOverhead, 100)}
	id := a.must(200, "POST", "/api/uploads", uploadBody(node, parent, f.content, f.chunks))["id"].(string)
	for i, c := range f.chunks {
		a.must(204, "PUT", fmt.Sprintf("/api/uploads/%s/chunks/%d", id, i), c, "X-Chunk-SHA256", sha256Hex(c))
	}
	return id, f
}

func (a *actor) upload(parent string) *file {
	a.w.t.Helper()
	id, f := a.open(newUUID(), parent)
	a.must(200, "POST", "/api/uploads/"+id+"/complete", a.completeBody(f, 1, ""))
	return f
}

func (a *actor) grantBody(node string, gen int64, to *actor, role string) obj {
	sealed := box(sealedKey)
	sig := ed25519.Sign(a.sign, signedMessage("grant", node, gen, a.id, to.id, role, sealed))
	return obj{"role": role, "keyGen": gen, "sealedKey": sealed, "signature": b64u(sig)}
}

func (a *actor) share(node string, to *actor, role string) {
	a.w.t.Helper()
	a.must(204, "PUT", "/api/nodes/"+node+"/grants/"+to.id, a.grantBody(node, 1, to, role))
}

func linkBody(id, content, secret string) obj {
	return obj{"id": id, "contentId": content, "authSecret": secret, "payload": box(200), "ownerBlob": box(72), "passwordSalt": "", "kdf": nil, "maxDownloads": 0, "expiresAt": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}
}

func (a *actor) rotateBody(node string) obj {
	a.w.t.Helper()
	tree, err := a.w.s.loadSubtree(context.Background(), a.w.s.db.Read(), node)
	if err != nil {
		a.w.t.Fatal(err)
	}
	gens, nodes := obj{}, []obj{}
	for _, n := range tree {
		gens[n.ID] = n.KeyGen
		contents, grants := []obj{}, []obj{}
		for _, c := range n.Contents {
			contents = append(contents, obj{"id": c.ID, "wrappedKey": wrapped()})
		}
		for _, g := range n.GrantsList {
			sealed := box(sealedKey)
			sig := ed25519.Sign(a.sign, signedMessage("grant", n.ID, n.KeyGen+1, a.id, g.User.ID, g.Role, sealed))
			grants = append(grants, obj{"userId": g.User.ID, "sealedKey": sealed, "signature": b64u(sig)})
		}
		nodes = append(nodes, obj{"id": n.ID, "encName": encName(), "wrappedKey": wrapped(), "contents": contents, "grants": grants})
	}
	return obj{"keyGens": gens, "nodes": nodes}
}

// resetLimits clears the counters after deliberate failures. Only call it while
// no request is running.
func (w *world) resetLimits() { *w.s.limits = *authn.NewLimiter() }

// Request logs would drown the test output; errors still show.
func TestMain(m *testing.M) {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError})))
	os.Exit(m.Run())
}
