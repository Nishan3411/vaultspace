// Package webui serves the static Next.js export that is embedded in the binary.
package webui

import (
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
)

//go:embed all:dist
var dist embed.FS

type page struct {
	body []byte
	csp  string
}

var inlineScript = regexp.MustCompile(`(?s)<script(?:\s[^>]*)?>(.*?)</script>`)

// policy allows scripts from this origin plus exactly the inline scripts that
// the build produced, by hash. There is no 'unsafe-inline' and no 'unsafe-eval';
// 'wasm-unsafe-eval' only permits compiling libsodium's WebAssembly. Pictures,
// sound and video may come from blob: addresses, which is where a preview puts
// bytes that this page decrypted and checked itself; documents and frames may not.
func policy(html []byte) string {
	hashes := map[string]bool{}
	for _, m := range inlineScript.FindAllSubmatch(html, -1) {
		if len(m[1]) > 0 {
			sum := sha256.Sum256(m[1])
			hashes["'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'"] = true
		}
	}
	list := make([]string, 0, len(hashes))
	for h := range hashes {
		list = append(list, h)
	}
	sort.Strings(list)
	script := strings.TrimSpace("script-src 'self' 'wasm-unsafe-eval' " + strings.Join(list, " "))
	return "default-src 'none'; " + script + "; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src blob:; " +
		"connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'"
}

const notBuilt = `<!doctype html><title>VaultSpace</title><p>The API is running, but the web interface was not built into this binary. Run <code>make build</code>.</p>`

// Handler serves the embedded export.
func Handler() (http.Handler, error) {
	root, err := fs.Sub(dist, "dist")
	if err != nil {
		return nil, err
	}
	return New(root)
}

// New serves any exported site. HTML is read once and its policy computed up front.
func New(root fs.FS) (http.Handler, error) {
	pages := map[string]page{}
	err := fs.WalkDir(root, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".html") {
			return err
		}
		b, err := fs.ReadFile(root, p)
		if err != nil {
			return err
		}
		pages["/"+strings.TrimSuffix(p, ".html")] = page{b, policy(b)}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if _, ok := pages["/index"]; !ok {
		pages["/index"] = page{[]byte(notBuilt), policy([]byte(notBuilt))}
	}
	files := http.FileServerFS(root)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		clean := path.Clean("/" + r.URL.Path)
		name := strings.TrimSuffix(clean, ".html")
		if name == "/" {
			name = "/index"
		}
		pg, ok := pages[name]
		status := http.StatusOK
		if !ok {
			if st, err := fs.Stat(root, strings.TrimPrefix(clean, "/")); err == nil && !st.IsDir() {
				if strings.HasPrefix(clean, "/_next/static/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "no-cache")
				}
				w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
				files.ServeHTTP(w, r)
				return
			}
			status = http.StatusNotFound
			if pg, ok = pages["/404"]; !ok {
				http.NotFound(w, r)
				return
			}
		}
		h := w.Header()
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Cache-Control", "no-cache")
		h.Set("Content-Security-Policy", pg.csp)
		w.WriteHeader(status)
		if r.Method != http.MethodHead {
			_, _ = w.Write(pg.body)
		}
	}), nil
}
