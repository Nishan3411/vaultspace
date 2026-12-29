package authn

import (
	"testing"
	"time"
)

// RFC 6238 appendix B, SHA-1, truncated to six digits.
func TestTOTPVectors(t *testing.T) {
	secret := []byte("12345678901234567890")
	for unix, want := range map[int64]string{59: "287082", 1111111109: "081804", 1111111111: "050471", 1234567890: "005924", 2000000000: "279037", 20000000000: "353130"} {
		if got := TOTPCode(secret, unix/30); got != want {
			t.Errorf("t=%d: got %s, want %s", unix, got, want)
		}
	}
}

func TestTOTPWindowAndReplay(t *testing.T) {
	secret := NewTOTPSecret()
	now := time.Unix(1_800_000_000, 0)
	cur := now.Unix() / 30
	for d := int64(-3); d <= 3; d++ {
		_, ok := CheckTOTP(secret, TOTPCode(secret, cur+d), now, 0)
		if want := d >= -1 && d <= 1; ok != want {
			t.Errorf("step %+d accepted=%v, want %v", d, ok, want)
		}
	}
	step, ok := CheckTOTP(secret, TOTPCode(secret, cur), now, 0)
	if !ok || step != cur {
		t.Fatal("current code refused")
	}
	if _, ok := CheckTOTP(secret, TOTPCode(secret, cur), now, step); ok {
		t.Error("a used code was accepted again")
	}
	if _, ok := CheckTOTP(secret, TOTPCode(secret, cur-1), now, step); ok {
		t.Error("a code older than the last used one was accepted")
	}
	if _, ok := CheckTOTP(secret, TOTPCode(secret, cur+1), now, step); !ok {
		t.Error("the next code was refused")
	}
}

func TestSecretHash(t *testing.T) {
	h := HashSecret("s3cret")
	if !CheckSecret(h, "s3cret") || CheckSecret(h, "s3creT") || CheckSecret("garbage", "s3cret") || CheckSecret("", "") {
		t.Error("secret check is wrong")
	}
	if h == HashSecret("s3cret") {
		t.Error("salt is not random")
	}
}

func TestKeyringBindsPurposeAndOwner(t *testing.T) {
	k, err := NewKeyring(RandomBytes(32))
	if err != nil {
		t.Fatal(err)
	}
	box := k.Seal("totp", "alice", []byte("x"))
	if got, err := k.Open("totp", "alice", box); err != nil || string(got) != "x" {
		t.Fatal("round trip failed")
	}
	for _, c := range [][2]string{{"totp", "bob"}, {"other", "alice"}} {
		if _, err := k.Open(c[0], c[1], box); err == nil {
			t.Errorf("opened under %v", c)
		}
	}
	if _, err := NewKeyring([]byte("short")); err == nil {
		t.Error("short key accepted")
	}
}

func TestLimiter(t *testing.T) {
	l := NewLimiter()
	clock := time.Unix(0, 0)
	l.now = func() time.Time { return clock }
	for i := range 3 {
		if _, ok := l.Take("k", 3, time.Minute); !ok {
			t.Fatalf("attempt %d refused", i+1)
		}
	}
	if wait, ok := l.Take("k", 3, time.Minute); ok || wait != time.Minute {
		t.Fatalf("fourth attempt: ok=%v wait=%v", ok, wait)
	}
	if _, ok := l.Take("other", 3, time.Minute); !ok {
		t.Error("keys are not independent")
	}
	clock = clock.Add(time.Minute)
	if _, ok := l.Take("k", 3, time.Minute); !ok {
		t.Error("window did not reset")
	}
}

func TestRecoveryCodes(t *testing.T) {
	seen := map[string]bool{}
	for _, c := range RecoveryCodes(10) {
		if n := NormalizeRecoveryCode(" " + c + " "); len(n) != 16 || seen[n] {
			t.Errorf("bad code %q", c)
		} else {
			seen[n] = true
		}
	}
}
