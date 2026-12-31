package server

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/Nishan3411/vaultspace/internal/config"
)

// fixture is one owner's little drive. It is rebuilt after every request that
// was allowed to change something, so no check depends on an earlier one.
//
//	root ── folder (viewer, editor have grants; revoked had one)
//	     │    ├── file
//	     │    └── sub
//	     ├── private            never shared
//	     └── trashed            in the trash
type fixture struct {
	folder, sub, trashed string
	file, private        *file
	link, linkSecret     string
	upload               string
	uploadFile           *file
}

type cast struct{ owner, editor, viewer, revoked, stranger, anon *actor }

func (c *cast) build() *fixture {
	f := &fixture{}
	o := c.owner
	// Earlier fixtures leave unfinished uploads behind, and an account may only have 100.
	if err := o.w.s.db.Tx(context.Background(), func(tx *sql.Tx) error { _, err := tx.Exec(`DELETE FROM uploads`); return err }); err != nil {
		o.w.t.Fatal(err)
	}
	f.folder = o.folder(o.root)
	f.sub = o.folder(f.folder)
	f.file = o.upload(f.folder)
	f.private = o.upload(o.root)
	f.trashed = o.folder(o.root)
	o.must(204, "POST", "/api/nodes/"+f.trashed+"/trash", obj{})
	o.share(f.folder, c.editor, "editor")
	o.share(f.folder, c.viewer, "viewer")
	o.share(f.folder, c.revoked, "editor")
	o.must(204, "DELETE", "/api/nodes/"+f.folder+"/grants/"+c.revoked.id, nil)
	f.link, f.linkSecret = newUUID(), box(32)
	o.must(204, "POST", "/api/nodes/"+f.file.id+"/links", linkBody(f.link, f.file.content, f.linkSecret))
	f.upload, f.uploadFile = o.open(newUUID(), f.folder)
	return f
}

// want lists the expected status for each role. Zero means "not applicable".
type want struct{ owner, editor, viewer, revoked, stranger, anon int }

type check struct {
	name string // empty for the main case of a route
	want want
	// req builds the request as the given actor would send it, with signatures
	// and ids that are valid for that actor, so that only authorisation can fail.
	req func(a *actor, f *fixture) (path string, body any)
}

var (
	ownerOnly200 = want{200, 403, 403, 404, 404, 401}
	ownerOnly204 = want{204, 403, 403, 404, 404, 401}
	readers200   = want{200, 200, 200, 404, 404, 401}
	writers204   = want{204, 204, 403, 404, 404, 401}
	writers200   = want{200, 200, 403, 404, 404, 401}
	ownObject204 = want{204, 404, 404, 404, 404, 401}
	ownObject200 = want{200, 404, 404, 404, 404, 401}
	anyone200    = want{200, 200, 200, 200, 200, 401} // a signed-in caller's own data
	public200    = want{200, 200, 200, 200, 200, 200}
)

func get(format string, pick func(f *fixture) []any) func(*actor, *fixture) (string, any) {
	return func(_ *actor, f *fixture) (string, any) { return fmt.Sprintf(format, pick(f)...), nil }
}

func fixed(path string) func(*actor, *fixture) (string, any) {
	return func(*actor, *fixture) (string, any) { return path, nil }
}

func post(format string, pick func(f *fixture) []any, body func(a *actor, f *fixture) any) func(*actor, *fixture) (string, any) {
	return func(a *actor, f *fixture) (string, any) { return fmt.Sprintf(format, pick(f)...), body(a, f) }
}

func empty(*actor, *fixture) any { return obj{} }

func folderOf(f *fixture) []any { return []any{f.folder} }
func subOf(f *fixture) []any    { return []any{f.sub} }
func fileOf(f *fixture) []any   { return []any{f.file.id} }
func linkOf(f *fixture) []any   { return []any{f.link} }
func uploadOf(f *fixture) []any { return []any{f.upload} }

func place(parent func(a *actor, f *fixture) string) func(*actor, *fixture) any {
	return func(a *actor, f *fixture) any {
		return obj{"parentId": parent(a, f), "parentKeyGen": 1, "wrappedKey": wrapped()}
	}
}

// matrix has at least one entry for every route. TestMatrixCoversEveryRoute
// fails when a route is added without deciding who may use it.
var matrix = map[string][]check{
	// Sign-in routes work without a session; their own tests are in auth_test.go.
	"POST /api/auth/params": {{want: public200, req: func(a *actor, _ *fixture) (string, any) { return "/api/auth/params", obj{"email": "x@example.com"} }}},
	"POST /api/auth/register": {{want: want{409, 409, 409, 409, 409, 409}, req: func(a *actor, _ *fixture) (string, any) {
		return "/api/auth/register", obj{"userId": newUUID(), "email": "owner@example.com", "password": a.pw(box(32)), "recovery": obj{"authSecret": box(32), "wrappedKey": wrapped()},
			"identity": box(64 + boxOverhead), "signPublic": box(32), "boxPublic": box(32), "root": obj{"id": newUUID(), "encName": encName(), "wrappedKey": wrapped()}}
	}}},
	"POST /api/auth/login": {{want: want{401, 401, 401, 401, 401, 401}, req: func(*actor, *fixture) (string, any) {
		return "/api/auth/login", obj{"email": "ghost@example.com", "authSecret": box(32)}
	}}},
	"POST /api/auth/mfa/totp": {{want: want{401, 401, 401, 401, 401, 401}, req: func(*actor, *fixture) (string, any) {
		return "/api/auth/mfa/totp", obj{"mfaToken": "x", "code": "000000"}
	}}},
	"POST /api/auth/mfa/recovery-code": {{want: want{401, 401, 401, 401, 401, 401}, req: func(*actor, *fixture) (string, any) {
		return "/api/auth/mfa/recovery-code", obj{"mfaToken": "x", "code": "x"}
	}}},
	"POST /api/auth/mfa/passkey/begin": {{want: want{401, 401, 401, 401, 401, 401}, req: func(*actor, *fixture) (string, any) { return "/api/auth/mfa/passkey/begin", obj{"mfaToken": "x"} }}},
	"POST /api/auth/mfa/passkey/finish": {{want: want{401, 401, 401, 401, 401, 401}, req: func(*actor, *fixture) (string, any) {
		return "/api/auth/mfa/passkey/finish", obj{"mfaToken": "x", "credential": obj{}}
	}}},
	"POST /api/auth/recover/start": {{want: want{401, 401, 401, 401, 401, 401}, req: func(*actor, *fixture) (string, any) {
		return "/api/auth/recover/start", obj{"email": "ghost@example.com", "authSecret": box(32)}
	}}},
	"POST /api/auth/recover/finish": {{want: want{401, 401, 401, 401, 401, 401}, req: func(a *actor, _ *fixture) (string, any) {
		return "/api/auth/recover/finish", obj{"recoveryToken": "recover:x", "password": a.pw(box(32)), "recovery": obj{"authSecret": box(32), "wrappedKey": wrapped()}}
	}}},
	"POST /api/auth/logout": {{want: want{204, 204, 204, 204, 204, 401}, req: post("/api/auth/logout", func(*fixture) []any { return nil }, empty)}},

	// Account routes act on the caller only; TestAccountDataIsIsolated checks what they return.
	"GET /api/session":     {{want: anyone200, req: fixed("/api/session")}},
	"GET /api/account/mfa": {{want: anyone200, req: fixed("/api/account/mfa")}},
	"GET /api/devices":     {{want: anyone200, req: fixed("/api/devices")}},
	"GET /api/audit":       {{want: anyone200, req: fixed("/api/audit")}},
	"GET /api/trash":       {{want: anyone200, req: fixed("/api/trash")}},
	"GET /api/index":       {{want: anyone200, req: fixed("/api/index")}},
	"GET /api/uploads":     {{want: anyone200, req: fixed("/api/uploads")}},
	"GET /api/shared":      {{want: anyone200, req: fixed("/api/shared")}},
	"GET /api/links":       {{want: anyone200, req: fixed("/api/links")}},
	"PUT /api/account/state": {{want: want{409, 409, 409, 409, 409, 401}, req: func(*actor, *fixture) (string, any) {
		return "/api/account/state", obj{"state": box(100), "baseVersion": 99}
	}}},
	"POST /api/account/password": {{name: "without the current password", want: want{403, 403, 403, 403, 403, 401}, req: func(a *actor, _ *fixture) (string, any) {
		return "/api/account/password", obj{"current": box(32), "password": a.pw(box(32))}
	}}},
	"POST /api/account/recovery-key": {{name: "without the current password", want: want{403, 403, 403, 403, 403, 401}, req: func(a *actor, _ *fixture) (string, any) {
		return "/api/account/recovery-key", obj{"current": box(32), "recovery": obj{"authSecret": box(32), "wrappedKey": wrapped()}}
	}}},
	"POST /api/account/mfa/totp/begin":           {{name: "without the current password", want: want{403, 403, 403, 403, 403, 401}, req: withoutPassword("/api/account/mfa/totp/begin")}},
	"POST /api/account/mfa/totp/disable":         {{name: "without the current password", want: want{403, 403, 403, 403, 403, 401}, req: withoutPassword("/api/account/mfa/totp/disable")}},
	"POST /api/account/mfa/recovery-codes":       {{name: "without the current password", want: want{403, 403, 403, 403, 403, 401}, req: withoutPassword("/api/account/mfa/recovery-codes")}},
	"POST /api/account/mfa/passkeys/begin":       {{name: "without the current password", want: want{403, 403, 403, 403, 403, 401}, req: withoutPassword("/api/account/mfa/passkeys/begin")}},
	"POST /api/account/mfa/passkeys/{id}/remove": {{name: "without the current password", want: want{403, 403, 403, 403, 403, 401}, req: withoutPassword("/api/account/mfa/passkeys/x/remove")}},
	"POST /api/account/mfa/totp/confirm":         {{name: "nothing to confirm", want: want{400, 400, 400, 400, 400, 401}, req: func(*actor, *fixture) (string, any) { return "/api/account/mfa/totp/confirm", obj{"code": "000000"} }}},
	"POST /api/account/mfa/passkeys/finish": {{name: "no ceremony", want: want{400, 400, 400, 400, 400, 401}, req: func(*actor, *fixture) (string, any) {
		return "/api/account/mfa/passkeys/finish", obj{"name": "k", "credential": obj{}}
	}}},
	"POST /api/devices/revoke-others": {{want: anyone200, req: post("/api/devices/revoke-others", func(*fixture) []any { return nil }, empty)}},
	"DELETE /api/devices/{id}":        {{want: ownObject204}}, // request needs the owner's session id; filled in by the test

	"GET /api/nodes/{id}": {
		{want: readers200, req: get("/api/nodes/%s", folderOf)},
		{name: "file below the share", want: readers200, req: get("/api/nodes/%s", fileOf)},
		{name: "unshared sibling", want: ownObject200, req: func(_ *actor, f *fixture) (string, any) { return "/api/nodes/" + f.private.id, nil }},
		{name: "account root", want: ownObject200, req: nil},
		{name: "trashed", want: ownObject200, req: func(_ *actor, f *fixture) (string, any) { return "/api/nodes/" + f.trashed, nil }},
	},
	"GET /api/nodes/{id}/children": {{want: readers200, req: get("/api/nodes/%s/children", folderOf)}},
	"POST /api/folders": {
		{want: writers204, req: func(a *actor, f *fixture) (string, any) { return "/api/folders", a.folderBody(newUUID(), f.folder) }},
		{name: "in the owner's trash", want: want{409, 404, 404, 404, 404, 401}, req: func(a *actor, f *fixture) (string, any) { return "/api/folders", a.folderBody(newUUID(), f.trashed) }},
		{name: "reusing an existing id", want: want{409, 409, 403, 404, 404, 401}, req: func(a *actor, f *fixture) (string, any) { return "/api/folders", a.folderBody(f.private.id, f.folder) }},
	},
	"POST /api/nodes/{id}/rename": {{want: writers204, req: post("/api/nodes/%s/rename", fileOf, func(*actor, *fixture) any { return obj{"encName": encName(), "keyGen": 1} })}},
	"POST /api/nodes/{id}/move": {
		{want: writers204, req: post("/api/nodes/%s/move", fileOf, place(func(_ *actor, f *fixture) string { return f.sub }))},
		{name: "into the caller's own drive", want: want{204, 400, 403, 404, 404, 401}, req: post("/api/nodes/%s/move", fileOf, place(func(a *actor, _ *fixture) string {
			if a.root == "" {
				return newUUID()
			}
			return a.root
		}))},
		{name: "the shared item itself", want: want{204, 403, 403, 404, 404, 401}, req: func(a *actor, f *fixture) (string, any) {
			return "/api/nodes/" + f.folder + "/move", nil // body needs the owner's root; filled in by the test
		}},
	},
	"POST /api/nodes/{id}/trash": {
		{want: writers204, req: post("/api/nodes/%s/trash", fileOf, empty)},
		{name: "the shared item itself", want: ownerOnly204, req: post("/api/nodes/%s/trash", folderOf, empty)},
	},
	"POST /api/nodes/{id}/restore": {
		{want: ownObject204, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/nodes/" + f.trashed + "/restore", obj{"to": nil}
		}},
		{name: "not trashed", want: want{400, 403, 403, 404, 404, 401}, req: post("/api/nodes/%s/restore", fileOf, func(*actor, *fixture) any { return obj{"to": nil} })},
	},
	"DELETE /api/nodes/{id}": {
		{want: ownObject204, req: func(_ *actor, f *fixture) (string, any) { return "/api/nodes/" + f.trashed, nil }},
		{name: "not trashed", want: want{409, 403, 403, 404, 404, 401}, req: get("/api/nodes/%s", fileOf)},
	},
	"GET /api/nodes/{id}/subtree": {{want: ownerOnly200, req: get("/api/nodes/%s/subtree", folderOf)}},
	"POST /api/nodes/{id}/rotate": {{want: ownerOnly204, req: func(a *actor, f *fixture) (string, any) {
		if a.sign == nil {
			return "/api/nodes/" + f.folder + "/rotate", obj{}
		}
		return "/api/nodes/" + f.folder + "/rotate", a.rotateBody(f.folder)
	}}},

	"GET /api/files/{id}/versions": {{want: readers200, req: get("/api/files/%s/versions", fileOf)}},
	"POST /api/files/{id}/versions/restore": {
		{want: writers204, req: restoreReq(func(f *fixture) *file { return f.file })},
		{name: "content of another file", want: want{404, 404, 403, 404, 404, 401}, req: restoreReq(func(f *fixture) *file { return f.private })},
	},
	"GET /api/files/{id}/contents/{content}/chunks/{index}": {
		{want: readers200, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/files/" + f.file.id + "/contents/" + f.file.content + "/chunks/0", nil
		}},
		{name: "another file's content through a shared one", want: want{404, 404, 404, 404, 404, 401}, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/files/" + f.file.id + "/contents/" + f.private.content + "/chunks/0", nil
		}},
		{name: "unshared file", want: ownObject200, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/files/" + f.private.id + "/contents/" + f.private.content + "/chunks/0", nil
		}},
	},
	"POST /api/uploads": {
		{want: writers200, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/uploads", uploadBody(newUUID(), f.folder, newUUID(), randomChunks(100))
		}},
		{name: "new version", want: writers200, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/uploads", uploadBody(f.file.id, "", newUUID(), randomChunks(100))
		}},
		{name: "new version of an unshared file", want: ownObject200, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/uploads", uploadBody(f.private.id, "", newUUID(), randomChunks(100))
		}},
		{name: "overwriting another file's content id", want: want{409, 409, 403, 404, 404, 401}, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/uploads", uploadBody(newUUID(), f.folder, f.private.content, randomChunks(100))
		}},
	},
	"GET /api/uploads/{id}": {{want: ownObject200, req: get("/api/uploads/%s", uploadOf)}},
	"PUT /api/uploads/{id}/chunks/{index}": {{want: ownObject204, req: func(_ *actor, f *fixture) (string, any) {
		return "/api/uploads/" + f.upload + "/chunks/0", f.uploadFile.chunks[0]
	}}},
	"POST /api/uploads/{id}/complete": {{want: ownObject200, req: func(a *actor, f *fixture) (string, any) {
		if a.sign == nil {
			return "/api/uploads/" + f.upload + "/complete", obj{}
		}
		return "/api/uploads/" + f.upload + "/complete", a.completeBody(f.uploadFile, 1, "")
	}}},
	"DELETE /api/uploads/{id}": {{want: ownObject204, req: get("/api/uploads/%s", uploadOf)}},

	"GET /api/users/lookup":      {{want: anyone200, req: fixed("/api/users/lookup?email=owner@example.com")}},
	"GET /api/nodes/{id}/grants": {{want: ownerOnly200, req: get("/api/nodes/%s/grants", folderOf)}},
	"PUT /api/nodes/{id}/grants/{user}": {
		{want: ownerOnly204, req: nil}, // share with the stranger
		{name: "raising one's own role", want: want{0, 403, 403, 404, 404, 0}, req: nil}, // grant to self as editor
	},
	"DELETE /api/nodes/{id}/grants/{user}": {
		{want: ownerOnly204, req: nil},                                      // remove the viewer (or, as the viewer, the editor)
		{name: "leaving", want: want{404, 204, 204, 404, 404, 0}, req: nil}, // remove oneself
	},
	"POST /api/nodes/{id}/links": {
		{want: ownerOnly204, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/nodes/" + f.file.id + "/links", linkBody(newUUID(), f.file.content, box(32))
		}},
		{name: "content of another file", want: want{404, 403, 403, 404, 404, 401}, req: func(_ *actor, f *fixture) (string, any) {
			return "/api/nodes/" + f.file.id + "/links", linkBody(newUUID(), f.private.content, box(32))
		}},
	},
	"DELETE /api/links/{id}": {{want: ownObject204, req: get("/api/links/%s", linkOf)}},

	"GET /api/public/links/{id}": {{want: public200, req: get("/api/public/links/%s", linkOf)}},
	"POST /api/public/links/{id}/open": {
		{want: public200, req: post("/api/public/links/%s/open", linkOf, func(_ *actor, f *fixture) any { return obj{"authSecret": f.linkSecret} })},
		{name: "wrong secret", want: want{403, 403, 403, 403, 403, 403}, req: post("/api/public/links/%s/open", linkOf, func(*actor, *fixture) any { return obj{"authSecret": box(32)} })},
	},
	"POST /api/public/links/{id}/download": {
		{want: public200, req: post("/api/public/links/%s/download", linkOf, func(_ *actor, f *fixture) any { return obj{"authSecret": f.linkSecret} })},
		{name: "wrong secret", want: want{403, 403, 403, 403, 403, 403}, req: post("/api/public/links/%s/download", linkOf, func(*actor, *fixture) any { return obj{"authSecret": box(32)} })},
	},
	"GET /api/public/links/{id}/chunks/{index}": {{name: "without a ticket", want: want{403, 403, 403, 403, 403, 403}, req: get("/api/public/links/%s/chunks/0", linkOf)}},
}

func withoutPassword(path string) func(*actor, *fixture) (string, any) {
	return func(*actor, *fixture) (string, any) { return path, obj{"current": box(32)} }
}

func restoreReq(pick func(*fixture) *file) func(*actor, *fixture) (string, any) {
	return func(a *actor, f *fixture) (string, any) {
		path := "/api/files/" + f.file.id + "/versions/restore"
		if a.sign == nil {
			return path, obj{}
		}
		src := *pick(f)
		meta := ""
		if err := a.w.s.db.Read().QueryRow(`SELECT enc_meta FROM contents WHERE id = ?`, src.content).Scan(&meta); err != nil {
			a.w.t.Fatal(err)
		}
		src.id = f.file.id
		text, sig := a.manifest(&src, 2, sha256Hex([]byte(f.file.text)), meta)
		return path, obj{"contentId": src.content, "manifest": text, "signature": sig}
	}
}

func TestMatrixCoversEveryRoute(t *testing.T) {
	routes := map[string]bool{}
	for _, r := range newWorld(t).s.routes() {
		key := r.Method + " " + r.Pattern
		routes[key] = true
		if len(matrix[key]) == 0 {
			t.Errorf("%s has no authorisation expectations", key)
		}
		if r.Access == Public && !strings.HasPrefix(r.Pattern, "/api/auth/") && !strings.HasPrefix(r.Pattern, "/api/public/") {
			t.Errorf("%s is public but not under a public prefix", key)
		}
	}
	for key := range matrix {
		if !routes[key] {
			t.Errorf("matrix describes %s, which does not exist", key)
		}
	}
}

func TestAuthorisationMatrix(t *testing.T) {
	w := newWorld(t, func(c *config.Config) { c.QuotaBytes = 1 << 40 })
	c := &cast{owner: w.register("owner@example.com"), editor: w.register("editor@example.com"), viewer: w.register("viewer@example.com"),
		revoked: w.register("revoked@example.com"), stranger: w.register("stranger@example.com"), anon: w.anon()}
	keys := make([]string, 0, len(matrix))
	for k := range matrix {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	checks := 0
	var f *fixture
	for _, key := range keys {
		method, pattern, _ := strings.Cut(key, " ")
		for i, ck := range matrix[key] {
			for _, who := range []struct {
				role string
				a    *actor
				want int
			}{{"owner", c.owner, ck.want.owner}, {"editor", c.editor, ck.want.editor}, {"viewer", c.viewer, ck.want.viewer},
				{"revoked", c.revoked, ck.want.revoked}, {"stranger", c.stranger, ck.want.stranger}, {"anonymous", c.anon, ck.want.anon}} {
				if who.want == 0 {
					continue
				}
				if f == nil {
					f = c.build()
				}
				a := who.a
				if key == "POST /api/auth/logout" && a.id != "" {
					a, _ = a.login() // do not sign the shared actor out
				}
				path, body := "", any(nil)
				switch {
				case key == "DELETE /api/devices/{id}":
					other, _ := c.owner.login()
					path = "/api/devices/" + other.must(200, "GET", "/api/session", nil)["sessionId"].(string)
				case key == "GET /api/nodes/{id}" && ck.name == "account root":
					path = "/api/nodes/" + c.owner.root
				case pattern == "/api/nodes/{id}/grants/{user}" && method == "PUT":
					target, role := c.stranger, "viewer"
					if ck.name != "" {
						target, role = a, "editor"
					}
					path = "/api/nodes/" + f.folder + "/grants/" + target.id
					body = obj{}
					if a.sign != nil {
						body = a.grantBody(f.folder, 1, target, role)
					}
				case pattern == "/api/nodes/{id}/grants/{user}":
					target := c.viewer
					if a == c.viewer {
						target = c.editor
					}
					if ck.name != "" {
						target = a
					}
					path = "/api/nodes/" + f.folder + "/grants/" + target.id
				default:
					path, body = ck.req(a, f)
					if ck.name == "the shared item itself" && strings.HasSuffix(pattern, "/move") {
						dest := c.owner.root
						if a != c.owner {
							dest = f.sub
						}
						if a == c.owner {
							dest = c.owner.folder(c.owner.root)
						}
						body = obj{"parentId": dest, "parentKeyGen": 1, "wrappedKey": wrapped()}
					}
				}
				got, out := a.do(method, path, body)
				checks++
				if got < 400 && method != "GET" {
					f = nil
				}
				if got != who.want {
					t.Errorf("%s #%d %s as %s: got %d (%s), want %d", key, i, ck.name, who.role, got, code(out), who.want)
				}
			}
			w.resetLimits() // the failed attempts above are deliberate
		}
	}
	t.Logf("%d routes, %d role checks", len(keys), checks)
}

// Every state-changing route must refuse a missing or foreign CSRF token and a
// request that another site triggered, whoever is signed in.
func TestCSRFOnEveryUnsafeRoute(t *testing.T) {
	w := newWorld(t)
	owner, other := w.register("owner@example.com"), w.register("other@example.com")
	for _, r := range w.s.routes() {
		if !unsafeMethod(r.Method) {
			continue
		}
		path := strings.NewReplacer("{id}", newUUID(), "{user}", newUUID(), "{index}", "0").Replace(r.Pattern)
		for name, h := range map[string][]string{"foreign Origin": {"Origin", "https://evil.example"}, "cross-site fetch": {"Sec-Fetch-Site", "cross-site"}, "sibling subdomain": {"Sec-Fetch-Site", "same-site"}} {
			if got, out := owner.do(r.Method, path, obj{}, h...); got != 403 || code(out) != "cross_origin" {
				t.Errorf("%s %s with %s: %d %s", r.Method, path, name, got, code(out))
			}
		}
		if r.Access != Account {
			continue
		}
		for name, tok := range map[string]string{"no token": "", "another session's token": other.csrf} {
			if got, out := owner.do(r.Method, path, obj{}, "X-CSRF-Token", tok); got != 403 || code(out) != "csrf" {
				t.Errorf("%s %s with %s: %d %s", r.Method, path, name, got, code(out))
			}
		}
	}
}

func TestAccountDataIsIsolated(t *testing.T) {
	w := newWorld(t)
	c := &cast{owner: w.register("owner@example.com"), editor: w.register("editor@example.com"), viewer: w.register("viewer@example.com"),
		revoked: w.register("revoked@example.com"), stranger: w.register("stranger@example.com"), anon: w.anon()}
	f := c.build()
	for _, r := range w.s.routes() {
		if r.Method != http.MethodGet || r.Access != Account || strings.Contains(r.Pattern, "{") || r.Pattern == "/api/users/lookup" {
			continue
		}
		mine := c.owner.must(200, "GET", r.Pattern, nil)["_raw"].(string)
		theirs := c.stranger.must(200, "GET", r.Pattern, nil)["_raw"].(string)
		for name, v := range map[string]string{"owner id": c.owner.id, "owner email": c.owner.email, "folder": f.folder, "file": f.file.id, "trashed": f.trashed, "link": f.link, "upload": f.upload} {
			if strings.Contains(theirs, v) {
				t.Errorf("%s shows a stranger the %s", r.Pattern, name)
			}
		}
		if len(mine) == 0 {
			t.Errorf("%s returned nothing", r.Pattern)
		}
	}
	// Guests see the item, never its place in the owner's drive.
	for _, p := range []string{"/api/nodes/" + f.folder, "/api/nodes/" + f.file.id, "/api/nodes/" + f.folder + "/children", "/api/shared"} {
		if raw := c.viewer.must(200, "GET", p, nil)["_raw"].(string); strings.Contains(raw, c.owner.root) {
			t.Errorf("%s reveals the owner's root folder id to a guest", p)
		}
	}
}

// The matrix gives each person one role everywhere. These cases mix them.
func TestMixedRolesOnNestedFolders(t *testing.T) {
	w := newWorld(t)
	alice, bob := w.register("alice@example.com"), w.register("bob@example.com")
	outer := alice.folder(alice.root)
	inner := alice.folder(outer)
	file := alice.upload(inner)
	alice.share(outer, bob, "viewer")
	alice.share(inner, bob, "editor")

	to := func(parent string) obj { return obj{"parentId": parent, "parentKeyGen": 1, "wrappedKey": wrapped()} }
	bob.must(204, "POST", "/api/nodes/"+file.id+"/rename", obj{"encName": encName(), "keyGen": 1}) // editor inside
	bob.must(403, "POST", "/api/nodes/"+file.id+"/move", to(outer))                                // viewer at the destination
	bob.must(403, "POST", "/api/nodes/"+inner+"/trash", obj{})                                     // viewer of the folder it sits in
	bob.must(403, "POST", "/api/nodes/"+inner+"/move", to(outer))
	bob.must(403, "POST", "/api/folders", bob.folderBody(newUUID(), outer))
	bob.must(204, "POST", "/api/nodes/"+file.id+"/trash", obj{})
}

func TestLosingAccessDuringAnUpload(t *testing.T) {
	w := newWorld(t)
	alice, bob := w.register("alice@example.com"), w.register("bob@example.com")
	folder := alice.folder(alice.root)
	file := alice.upload(folder)
	alice.share(folder, bob, "editor")
	prev := sha256Hex([]byte(file.text))
	newID, newFile := bob.open(newUUID(), folder)
	verID, version := bob.open(file.id, "")
	finish := func(want int) {
		t.Helper()
		bob.must(want, "POST", "/api/uploads/"+newID+"/complete", bob.completeBody(newFile, 1, ""))
		bob.must(want, "POST", "/api/uploads/"+verID+"/complete", bob.completeBody(version, 2, prev))
	}
	alice.share(folder, bob, "viewer")
	finish(403)
	alice.must(204, "DELETE", "/api/nodes/"+folder+"/grants/"+bob.id, nil)
	finish(404)
	alice.share(folder, bob, "editor") // the requests were valid all along
	finish(200)
}

func TestGuestsLoseSightOfTrashedItems(t *testing.T) {
	w := newWorld(t)
	alice, bob := w.register("alice@example.com"), w.register("bob@example.com")
	folder := alice.folder(alice.root)
	file := alice.upload(folder)
	alice.share(folder, bob, "editor")
	paths := []string{"/api/nodes/" + folder, "/api/nodes/" + file.id, "/api/files/" + file.id + "/contents/" + file.content + "/chunks/0"}
	look := func(a *actor, want int) {
		t.Helper()
		for _, p := range paths {
			if got, _ := a.do("GET", p, nil); got != want {
				t.Errorf("GET %s: %d, want %d", p, got, want)
			}
		}
	}
	look(bob, 200)
	alice.must(204, "POST", "/api/nodes/"+folder+"/trash", obj{}) // the file is in the trash through its folder
	look(bob, 404)
	look(alice, 200)
	alice.must(204, "POST", "/api/nodes/"+folder+"/restore", obj{"to": nil})
	look(bob, 200)
}
