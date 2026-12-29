// Package authn holds the authentication building blocks: secret hashing,
// opaque tokens, TOTP, encryption of server-held secrets, and rate limiting.
package authn

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"golang.org/x/crypto/argon2"
)

// ---------------------------------------------------------------- secret hashing

const (
	argonTime    = 2
	argonMemory  = 19 * 1024 // KiB, the OWASP baseline
	argonThreads = 1
)

// hashSlots bounds how many Argon2 computations run at once, so a burst of
// logins cannot exhaust memory.
var hashSlots = make(chan struct{}, 4)

func argon(secret string, salt []byte) []byte {
	hashSlots <- struct{}{}
	defer func() { <-hashSlots }()
	return argon2.IDKey([]byte(secret), salt, argonTime, argonMemory, argonThreads, 32)
}

// HashSecret hashes a client-derived auth secret for storage. The client already
// stretched the password; hashing again means a stolen database cannot be
// replayed as a login.
func HashSecret(secret string) string {
	salt := RandomBytes(16)
	return base64.RawStdEncoding.EncodeToString(salt) + "$" + base64.RawStdEncoding.EncodeToString(argon(secret, salt))
}

func CheckSecret(stored, secret string) bool {
	s, h, ok := strings.Cut(stored, "$")
	salt, err1 := base64.RawStdEncoding.DecodeString(s)
	want, err2 := base64.RawStdEncoding.DecodeString(h)
	if !ok || err1 != nil || err2 != nil || len(want) != 32 {
		return false
	}
	return subtle.ConstantTimeCompare(argon(secret, salt), want) == 1
}

// ---------------------------------------------------------------- tokens

func RandomBytes(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err) // the OS random source failing is not recoverable
	}
	return b
}

func Token() string { return base64.RawURLEncoding.EncodeToString(RandomBytes(32)) }

// HashToken is a plain SHA-256: tokens are 256 random bits, so no stretching is needed.
func HashToken(t string) string {
	h := sha256.Sum256([]byte(t))
	return hex.EncodeToString(h[:])
}

func Equal(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// ---------------------------------------------------------------- server-held secrets

// Keyring derives independent keys from the server key.
type Keyring struct{ master []byte }

func NewKeyring(master []byte) (*Keyring, error) {
	if len(master) != 32 {
		return nil, errors.New("server key must be 32 bytes")
	}
	return &Keyring{master: master}, nil
}

func (k *Keyring) MAC(purpose, msg string) []byte {
	m := hmac.New(sha256.New, k.master)
	fmt.Fprintf(m, "%s\x00%s", purpose, msg)
	return m.Sum(nil)
}

func (k *Keyring) aead(purpose string) cipher.AEAD {
	block, err := aes.NewCipher(k.MAC("key", purpose))
	if err != nil {
		panic(err)
	}
	g, err := cipher.NewGCM(block)
	if err != nil {
		panic(err)
	}
	return g
}

func (k *Keyring) Seal(purpose, bind string, plain []byte) []byte {
	g := k.aead(purpose)
	nonce := RandomBytes(g.NonceSize())
	return g.Seal(nonce, nonce, plain, []byte(bind))
}

func (k *Keyring) Open(purpose, bind string, box []byte) ([]byte, error) {
	g := k.aead(purpose)
	if len(box) < g.NonceSize() {
		return nil, errors.New("sealed value too short")
	}
	return g.Open(nil, box[:g.NonceSize()], box[g.NonceSize():], []byte(bind))
}

// ---------------------------------------------------------------- TOTP (RFC 6238, SHA-1, 30 s, 6 digits)

const totpStep = 30

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

func NewTOTPSecret() []byte { return RandomBytes(20) }

func TOTPSecretText(secret []byte) string { return b32.EncodeToString(secret) }

func TOTPCode(secret []byte, step int64) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(step))
	m := hmac.New(sha1.New, secret)
	m.Write(msg[:])
	sum := m.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	n := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", n%1_000_000)
}

// CheckTOTP accepts the current step and one either side, but only steps after
// lastStep. The caller stores the returned step, so each code works once.
func CheckTOTP(secret []byte, code string, now time.Time, lastStep int64) (step int64, ok bool) {
	cur := now.Unix() / totpStep
	for s := cur - 1; s <= cur+1; s++ {
		if Equal(TOTPCode(secret, s), code) && s > lastStep {
			step, ok = s, true
		}
	}
	return step, ok
}

// RecoveryCodes returns n single-use codes with 80 bits each.
func RecoveryCodes(n int) []string {
	out := make([]string, n)
	for i := range out {
		s := strings.ToLower(b32.EncodeToString(RandomBytes(10)))
		out[i] = s[:4] + "-" + s[4:8] + "-" + s[8:12] + "-" + s[12:]
	}
	return out
}

func NormalizeRecoveryCode(s string) string {
	return strings.ToLower(strings.NewReplacer("-", "", " ", "").Replace(s))
}
