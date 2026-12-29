package server

import (
	"context"
	"database/sql"
	"encoding/base32"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Nishan3411/vaultspace/internal/authn"
	"github.com/Nishan3411/vaultspace/internal/config"
)

func (a *actor) enableTOTP() (secret []byte, codes []string) {
	a.w.t.Helper()
	text := a.must(200, "POST", "/api/account/mfa/totp/begin", obj{"current": a.secret})["secret"].(string)
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(text)
	if err != nil {
		a.w.t.Fatal(err)
	}
	// Confirm with the previous step so that the current one is still unused.
	out := a.must(200, "POST", "/api/account/mfa/totp/confirm", obj{"code": authn.TOTPCode(secret, time.Now().Unix()/30-1)})
	for _, c := range out["recoveryCodes"].([]any) {
		codes = append(codes, c.(string))
	}
	return secret, codes
}

func TestTOTPLogin(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	secret, codes := a.enableTOTP()
	if len(codes) != 10 {
		t.Fatalf("%d recovery codes", len(codes))
	}
	b, res := a.login()
	if res["status"] != "mfa" || strings.Contains(res["_raw"].(string), a.id) {
		t.Fatalf("login answered %v", res)
	}
	if got, _ := b.do("GET", "/api/session", nil); got != 401 {
		t.Fatal("the password alone opened a session")
	}
	tok := res["mfaToken"]
	b.must(401, "POST", "/api/auth/mfa/totp", obj{"mfaToken": tok, "code": "000000"})
	code := authn.TOTPCode(secret, time.Now().Unix()/30)
	b.must(200, "POST", "/api/auth/mfa/totp", obj{"mfaToken": tok, "code": code})
	b.refresh()
	b.must(401, "POST", "/api/auth/mfa/totp", obj{"mfaToken": tok, "code": code}) // the token is spent
	c, res := a.login()
	c.must(401, "POST", "/api/auth/mfa/totp", obj{"mfaToken": res["mfaToken"], "code": code}) // the code is spent

	c.must(200, "POST", "/api/auth/mfa/recovery-code", obj{"mfaToken": res["mfaToken"], "code": strings.ToUpper(codes[3])})
	d, res := a.login()
	d.must(401, "POST", "/api/auth/mfa/recovery-code", obj{"mfaToken": res["mfaToken"], "code": codes[3]})
	if left := a.must(200, "GET", "/api/account/mfa", nil)["recoveryCodesLeft"].(float64); left != 9 {
		t.Errorf("%v codes left", left)
	}
	// The stored secret is sealed, not readable from a copied database.
	var stored []byte
	if err := w.s.db.Read().QueryRow(`SELECT totp_secret FROM users WHERE id = ?`, a.id).Scan(&stored); err != nil || strings.Contains(string(stored), string(secret)) {
		t.Error("TOTP secret is stored in clear", err)
	}
	a.must(204, "POST", "/api/account/mfa/totp/disable", obj{"current": a.secret})
	if _, res := a.login(); res["status"] != "ok" {
		t.Error("login still asks for a code")
	}
}

func TestTOTPReplayRace(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	secret, _ := a.enableTOTP()
	code := authn.TOTPCode(secret, time.Now().Unix()/30)
	var wg sync.WaitGroup
	wins := make(chan bool, 5)
	for range 5 {
		b, res := a.login()
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, _ := b.do("POST", "/api/auth/mfa/totp", obj{"mfaToken": res["mfaToken"], "code": code})
			wins <- got == 200
		}()
	}
	wg.Wait()
	close(wins)
	n := 0
	for w := range wins {
		if w {
			n++
		}
	}
	if n != 1 {
		t.Errorf("one code opened %d sessions", n)
	}
}

func TestMFAGuessingIsLimited(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	a.enableTOTP()
	last := 0
	for range 11 {
		b, res := a.login() // a fresh token each time must not reset the count
		last, _ = b.do("POST", "/api/auth/mfa/totp", obj{"mfaToken": res["mfaToken"], "code": "000000"})
	}
	if last != 429 {
		t.Errorf("guess 11 answered %d", last)
	}
}

func TestLoginRateLimit(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	for i := range 11 {
		got, _ := w.anon().do("POST", "/api/auth/login", obj{"email": a.email, "authSecret": box(32)})
		if want := map[bool]int{true: 401, false: 429}[i < 10]; got != want {
			t.Fatalf("attempt %d: %d", i+1, got)
		}
	}
	if got, _ := w.anon().do("POST", "/api/auth/login", obj{"email": a.email, "authSecret": a.secret}); got != 429 {
		t.Errorf("the right password got through a full limit: %d", got)
	}
	// Reauthentication and recovery draw on the same budget.
	if got, _ := a.do("POST", "/api/account/mfa/totp/begin", obj{"current": a.secret}); got != 429 {
		t.Errorf("reauth: %d", got)
	}
	if got, _ := w.anon().do("POST", "/api/auth/recover/start", obj{"email": a.email, "authSecret": a.recSec}); got != 429 {
		t.Errorf("recovery: %d", got)
	}
}

func TestPasswordChangeVoidsPendingLogin(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	secret, _ := a.enableTOTP()
	thief, res := a.login()
	a.must(204, "POST", "/api/account/password", obj{"current": a.secret, "password": a.pw(box(32))})
	thief.must(401, "POST", "/api/auth/mfa/totp", obj{"mfaToken": res["mfaToken"], "code": authn.TOTPCode(secret, time.Now().Unix()/30)})
}

func TestRecoveryTokenIsNotALogin(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	secret, codes := a.enableTOTP()
	b := w.anon()
	tok := b.must(200, "POST", "/api/auth/recover/start", obj{"email": a.email, "authSecret": a.recSec})["recoveryToken"]
	b.must(401, "POST", "/api/auth/mfa/totp", obj{"mfaToken": tok, "code": authn.TOTPCode(secret, time.Now().Unix()/30)})
	b.must(401, "POST", "/api/auth/mfa/recovery-code", obj{"mfaToken": tok, "code": codes[0]})
	_, res := a.login()
	fresh := obj{"authSecret": box(32), "wrappedKey": wrapped()}
	b.must(401, "POST", "/api/auth/recover/finish", obj{"recoveryToken": res["mfaToken"], "password": a.pw(box(32)), "recovery": fresh})
	a.secret = box(32)
	b.must(204, "POST", "/api/auth/recover/finish", obj{"recoveryToken": tok, "password": a.pw(a.secret), "recovery": fresh})
	if got, _ := b.do("GET", "/api/session", nil); got != 401 {
		t.Error("recovery signed someone in")
	}
	if _, res := a.login(); res["status"] != "mfa" {
		t.Error("recovery switched the second factor off")
	}
	b.must(401, "POST", "/api/auth/recover/finish", obj{"recoveryToken": tok, "password": a.pw(box(32)), "recovery": fresh})
}

func TestSessionCookie(t *testing.T) {
	for origin, want := range map[string]struct {
		name   string
		secure bool
	}{"http://localhost:7399": {"vs_session", false}, "https://files.example.com": {"__Host-vs_session", true}} {
		w := newWorld(t, func(c *config.Config) { c.PublicOrigin = origin })
		a := w.register("a@example.com")
		res, err := http.Post(w.ts.URL+"/api/auth/login", "application/json", strings.NewReader(`{"email":"a@example.com","authSecret":"`+a.secret+`"}`))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if len(res.Cookies()) != 1 {
			t.Fatalf("%d cookies", len(res.Cookies()))
		}
		c := res.Cookies()[0]
		if c.Name != want.name || c.Secure != want.secure || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Domain != "" {
			t.Errorf("cookie for %s: %+v", origin, c)
		}
		var hash string
		if err := w.s.db.Read().QueryRow(`SELECT token_hash FROM sessions ORDER BY created_at DESC LIMIT 1`).Scan(&hash); err != nil || hash == c.Value {
			t.Error("the session token is stored in clear", err)
		}
	}
}

func TestSessionsExpire(t *testing.T) {
	w := newWorld(t)
	a := w.register("a@example.com")
	set := func(q string, args ...any) {
		if err := w.s.db.Tx(context.Background(), func(tx *sql.Tx) error { _, err := tx.Exec(q, args...); return err }); err != nil {
			t.Fatal(err)
		}
	}
	set(`UPDATE sessions SET last_seen = ?`, stamp(time.Now().Add(-2*time.Hour)))
	a.must(401, "GET", "/api/session", nil)
	b, _ := a.login()
	set(`UPDATE sessions SET expires_at = ?`, stamp(time.Now().Add(-time.Second)))
	b.must(401, "GET", "/api/session", nil)
	if err := w.s.sweep(context.Background()); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := w.s.db.Read().QueryRow(`SELECT COUNT(*) FROM sessions`).Scan(&n); err != nil || n != 0 {
		t.Errorf("%d sessions left, %v", n, err)
	}
}

func TestRegistrationInputAndClosing(t *testing.T) {
	w := newWorld(t, func(c *config.Config) { c.OpenRegistration = false })
	if got, out := w.anon().do("POST", "/api/auth/register", obj{}); got != 403 || code(out) != "registration_closed" {
		t.Errorf("%d %s", got, code(out))
	}
	w = newWorld(t)
	a := w.anon()
	a.must(415, "POST", "/api/auth/login", []byte("x"))
	a.must(400, "POST", "/api/auth/login", obj{"email": "a@example.com", "authSecret": "x", "surprise": 1})
	a.must(400, "POST", "/api/auth/login", obj{"email": "not an email", "authSecret": "x"})
	a.must(413, "POST", "/api/auth/login", obj{"email": "a@example.com", "authSecret": strings.Repeat("x", bodyDefault)})
	for _, u := range []string{"/api/nope", "/api/nodes"} {
		a.must(404, "GET", u, nil)
	}
}

func TestClientIP(t *testing.T) {
	r, _ := http.NewRequest("GET", "/", nil)
	r.RemoteAddr = "10.0.0.1:5"
	r.Header.Set("X-Forwarded-For", "6.6.6.6, 203.0.113.9")
	w := newWorld(t)
	if got := w.s.clientIP(r); got != "10.0.0.1" {
		t.Errorf("trusted a header nobody vouched for: %s", got)
	}
	w.s.cfg.TrustProxy = true
	if got := w.s.clientIP(r); got != "203.0.113.9" {
		t.Errorf("behind a proxy: %s", got)
	}
}

func TestSentinelForwarding(t *testing.T) {
	bodies := make(chan string, 10)
	fake := newRecorder(t, bodies)
	w := newWorld(t, func(c *config.Config) { c.SentinelURL, c.SentinelToken = fake, "tok" })
	w.register("a@example.com")
	w.anon().do("POST", "/api/auth/login", obj{"email": "a@example.com", "authSecret": box(32)})
	w.anon().do("POST", "/api/auth/login", obj{"email": "ghost@example.com", "authSecret": box(32)})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	w.s.forward.Close(ctx)
	close(bodies)
	all := ""
	for b := range bodies {
		all += b
	}
	for _, want := range []string{`"action":"account.create"`, `"action":"auth.login"`, `"outcome":"failure"`, `"user":"ghost@example.com"`, `"source":"vaultspace"`} {
		if !strings.Contains(all, want) {
			t.Errorf("missing %s in %s", want, all)
		}
	}
}
