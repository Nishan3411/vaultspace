package audit

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

// SentinelEvent is the ingest format of SentinelX.
type SentinelEvent struct {
	Timestamp  string            `json:"timestamp"`
	Source     string            `json:"source"`
	Host       string            `json:"host"`
	User       string            `json:"user"`
	Action     string            `json:"action"`
	Outcome    string            `json:"outcome"`
	Severity   string            `json:"severity"`
	SrcIP      string            `json:"src_ip"`
	Message    string            `json:"message"`
	Attributes map[string]string `json:"attributes"`
}

// Forwarder ships events in the background. It is best effort by design: a slow
// or dead collector must not slow down or block file access. Undeliverable
// events are counted and logged; the local chain stays the source of truth.
type Forwarder struct {
	url, token, host string
	client           *http.Client
	queue            chan SentinelEvent
	done             chan struct{}
	closeOnce        sync.Once
	dropped          atomic.Int64
	backoff          time.Duration
}

const (
	batchMax    = 100
	batchWait   = 500 * time.Millisecond
	sendRetries = 4
)

// NewForwarder returns nil when url is empty; a nil Forwarder ignores events.
func NewForwarder(url, token string) *Forwarder {
	if url == "" {
		return nil
	}
	host, _ := os.Hostname()
	f := &Forwarder{
		url: url + "/api/v1/ingest/events", token: token, host: host,
		client: &http.Client{Timeout: 5 * time.Second},
		queue:  make(chan SentinelEvent, 2048),
		done:   make(chan struct{}), backoff: 250 * time.Millisecond,
	}
	go f.run()
	return f
}

func severity(e Event) string {
	switch {
	case e.Outcome == "failure":
		return "medium"
	case e.Action == "mfa.disable" || e.Action == "account.recover" || e.Action == "account.password":
		return "medium"
	default:
		return "info"
	}
}

func (f *Forwarder) Send(e Event) {
	if f == nil {
		return
	}
	attrs := map[string]string{}
	for k, v := range e.Detail {
		attrs[k] = v
	}
	if e.Target != "" {
		attrs["target"] = e.Target
	}
	if e.Session != "" {
		attrs["session"] = e.Session
	}
	ts := e.At
	if ts == "" {
		ts = time.Now().UTC().Format(time.RFC3339Nano)
	}
	s := SentinelEvent{
		Timestamp: ts, Source: "vaultspace", Host: f.host, User: e.Actor, Action: e.Action, Outcome: e.Outcome,
		Severity: severity(e), SrcIP: e.IP, Message: fmt.Sprintf("%s %s", e.Action, e.Outcome), Attributes: attrs,
	}
	select {
	case f.queue <- s:
	default:
		f.dropped.Add(1)
	}
}

func (f *Forwarder) Dropped() int64 {
	if f == nil {
		return 0
	}
	return f.dropped.Load()
}

// Close flushes what is queued. Send must not be called afterwards.
func (f *Forwarder) Close(ctx context.Context) {
	if f == nil {
		return
	}
	f.closeOnce.Do(func() { close(f.queue) })
	select {
	case <-f.done:
	case <-ctx.Done():
	}
}

func (f *Forwarder) run() {
	defer close(f.done)
	for first := range f.queue {
		batch := []SentinelEvent{first}
		timer := time.NewTimer(batchWait)
	collect:
		for len(batch) < batchMax {
			select {
			case e, ok := <-f.queue:
				if !ok {
					break collect
				}
				batch = append(batch, e)
			case <-timer.C:
				break collect
			}
		}
		timer.Stop()
		if err := f.post(batch); err != nil {
			f.dropped.Add(int64(len(batch)))
			slog.Warn("audit forwarding failed", "events", len(batch), "dropped_total", f.dropped.Load(), "err", err)
		}
	}
}

func (f *Forwarder) post(batch []SentinelEvent) error {
	body, err := json.Marshal(batch)
	if err != nil {
		return err
	}
	wait := f.backoff
	for attempt := 1; ; attempt++ {
		req, err := http.NewRequest(http.MethodPost, f.url, bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+f.token)
		res, err := f.client.Do(req)
		if err == nil {
			io.Copy(io.Discard, io.LimitReader(res.Body, 1<<16))
			res.Body.Close()
			if res.StatusCode < 300 {
				return nil
			}
			err = fmt.Errorf("collector answered %s", res.Status)
			if res.StatusCode < 500 && res.StatusCode != http.StatusTooManyRequests {
				return err // our request is wrong; retrying cannot fix it
			}
		}
		if attempt == sendRetries {
			return err
		}
		time.Sleep(wait)
		wait *= 2
	}
}
