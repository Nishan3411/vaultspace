// Package config reads every setting from environment variables.
package config

import (
	"encoding/base64"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Addr             string        // VAULTSPACE_ADDR
	DataDir          string        // VAULTSPACE_DATA_DIR
	PublicOrigin     string        // VAULTSPACE_PUBLIC_ORIGIN, scheme://host[:port] as typed in the browser
	QuotaBytes       int64         // VAULTSPACE_QUOTA_BYTES, per account
	SessionTTL       time.Duration // VAULTSPACE_SESSION_HOURS
	SessionIdle      time.Duration // VAULTSPACE_SESSION_IDLE_HOURS
	OpenRegistration bool          // VAULTSPACE_OPEN_REGISTRATION
	TrustProxy       bool          // VAULTSPACE_TRUST_PROXY, honour X-Forwarded-For from the reverse proxy
	ServerKey        []byte        // VAULTSPACE_SERVER_KEY, base64 of 32 bytes; else DataDir/server.key
	SentinelURL      string        // SENTINELX_URL
	SentinelToken    string        // SENTINELX_TOKEN
}

// Secure reports whether the site is reached over HTTPS.
func (c Config) Secure() bool { return strings.HasPrefix(c.PublicOrigin, "https://") }

func (c Config) Host() string {
	u, _ := url.Parse(c.PublicOrigin)
	return u.Hostname()
}

func Load() (Config, error) {
	c := Config{
		Addr:          env("VAULTSPACE_ADDR", "127.0.0.1:7350"),
		DataDir:       env("VAULTSPACE_DATA_DIR", "./data"),
		PublicOrigin:  strings.TrimRight(env("VAULTSPACE_PUBLIC_ORIGIN", "http://localhost:7350"), "/"),
		SentinelURL:   strings.TrimRight(os.Getenv("SENTINELX_URL"), "/"),
		SentinelToken: os.Getenv("SENTINELX_TOKEN"),
	}
	u, err := url.Parse(c.PublicOrigin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.Path != "" {
		return c, fmt.Errorf("VAULTSPACE_PUBLIC_ORIGIN must look like https://files.example.com, got %q", c.PublicOrigin)
	}
	if c.QuotaBytes, err = envInt("VAULTSPACE_QUOTA_BYTES", 5<<30); err != nil {
		return c, err
	}
	hours, err := envInt("VAULTSPACE_SESSION_HOURS", 24*14)
	if err != nil {
		return c, err
	}
	idle, err := envInt("VAULTSPACE_SESSION_IDLE_HOURS", 24*3)
	if err != nil {
		return c, err
	}
	c.SessionTTL, c.SessionIdle = time.Duration(hours)*time.Hour, time.Duration(idle)*time.Hour
	if c.OpenRegistration, err = envBool("VAULTSPACE_OPEN_REGISTRATION", true); err != nil {
		return c, err
	}
	if c.TrustProxy, err = envBool("VAULTSPACE_TRUST_PROXY", false); err != nil {
		return c, err
	}
	if k := os.Getenv("VAULTSPACE_SERVER_KEY"); k != "" {
		if c.ServerKey, err = base64.StdEncoding.DecodeString(k); err != nil || len(c.ServerKey) != 32 {
			return c, fmt.Errorf("VAULTSPACE_SERVER_KEY must be 32 bytes in standard base64")
		}
	}
	if c.SentinelURL != "" && c.SentinelToken == "" {
		return c, fmt.Errorf("SENTINELX_URL is set but SENTINELX_TOKEN is empty")
	}
	return c, nil
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func envInt(k string, def int64) (int64, error) {
	v := os.Getenv(k)
	if v == "" {
		return def, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("%s must be a positive integer, got %q", k, v)
	}
	return n, nil
}

func envBool(k string, def bool) (bool, error) {
	v := os.Getenv(k)
	if v == "" {
		return def, nil
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf("%s must be true or false, got %q", k, v)
	}
	return b, nil
}
