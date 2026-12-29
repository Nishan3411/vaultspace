package authn

import (
	"sync"
	"time"
)

// Limiter counts attempts per key in a fixed window. An attempt is counted
// before it is checked, so parallel guesses cannot slip past the limit; a
// successful login resets its own key. State is in memory: a restart clears it,
// and several server instances would each keep their own count.
type Limiter struct {
	mu   sync.Mutex
	keys map[string]*window
	now  func() time.Time
}

type window struct {
	count int
	reset time.Time
}

func NewLimiter() *Limiter { return &Limiter{keys: map[string]*window{}, now: time.Now} }

// Take records an attempt. When the key is over max it returns false and how
// long until the window resets.
func (l *Limiter) Take(key string, max int, per time.Duration) (retry time.Duration, ok bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	w := l.keys[key]
	if w == nil || !now.Before(w.reset) {
		if len(l.keys) > 50_000 {
			l.sweep(now)
		}
		w = &window{reset: now.Add(per)}
		l.keys[key] = w
	}
	if w.count >= max {
		return w.reset.Sub(now), false
	}
	w.count++
	return 0, true
}

func (l *Limiter) Reset(key string) {
	l.mu.Lock()
	delete(l.keys, key)
	l.mu.Unlock()
}

func (l *Limiter) sweep(now time.Time) {
	for k, w := range l.keys {
		if !now.Before(w.reset) {
			delete(l.keys, k)
		}
	}
}
