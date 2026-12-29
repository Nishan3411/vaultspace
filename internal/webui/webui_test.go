package webui

import (
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestPagesAndPolicy(t *testing.T) {
	h, err := New(fstest.MapFS{
		"index.html":            {Data: []byte(`<script src="/a.js"></script><script>go()</script>`)},
		"drive.html":            {Data: []byte("drive")},
		"404.html":              {Data: []byte("nope")},
		"_next/static/chunk.js": {Data: []byte("js")},
	})
	if err != nil {
		t.Fatal(err)
	}
	get := func(method, p string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(method, p, nil))
		return w
	}
	sum := sha256.Sum256([]byte("go()"))
	csp := get("GET", "/").Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'") || strings.Contains(csp, "unsafe-inline") || strings.Contains(csp, "'unsafe-eval'") {
		t.Errorf("policy %q", csp)
	}
	for p, want := range map[string]struct {
		code int
		body string
	}{"/drive": {200, "drive"}, "/drive.html": {200, "drive"}, "/missing": {404, "nope"}, "/_next/static/chunk.js": {200, "js"}, "/../../etc/passwd": {404, "nope"}, "/_next/static/": {404, "nope"}} {
		if w := get("GET", p); w.Code != want.code || w.Body.String() != want.body {
			t.Errorf("%s: %d %q", p, w.Code, w.Body.String())
		}
	}
	if !strings.Contains(get("GET", "/_next/static/chunk.js").Header().Get("Cache-Control"), "immutable") {
		t.Error("hashed assets should be cached")
	}
	if get("POST", "/").Code != http.StatusMethodNotAllowed {
		t.Error("POST to a page")
	}
}
