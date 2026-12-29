// Command vaultspace runs the server and its offline tools.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Nishan3411/vaultspace/internal/audit"
	"github.com/Nishan3411/vaultspace/internal/config"
	"github.com/Nishan3411/vaultspace/internal/ops"
	"github.com/Nishan3411/vaultspace/internal/server"
	"github.com/Nishan3411/vaultspace/internal/webui"
)

const usage = `usage: vaultspace [command]

  serve           run the server (default)
  verify          check every audit chain and re-hash every stored chunk
  backup <dir>    copy the data to a new directory; safe while the server runs
  healthcheck     exit 0 if the server at VAULTSPACE_ADDR answers /healthz

Settings come from environment variables; see .env.example.
`

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "vaultspace:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	cmd := "serve"
	if len(args) > 0 {
		cmd = args[0]
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	switch cmd {
	case "serve":
		return serve(cfg)
	case "verify":
		return verify(cfg)
	case "backup":
		if len(args) != 2 {
			return errors.New("backup needs one argument: the directory to create")
		}
		return backup(cfg, args[1])
	case "healthcheck":
		return healthcheck(cfg)
	case "help", "-h", "--help":
		fmt.Print(usage)
		return nil
	}
	return fmt.Errorf("unknown command %q\n%s", cmd, usage)
}

func serve(cfg config.Config) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	data, err := ops.Open(cfg)
	if err != nil {
		return err
	}
	defer data.Close()
	ui, err := webui.Handler()
	if err != nil {
		return err
	}
	fwd := audit.NewForwarder(cfg.SentinelURL, cfg.SentinelToken)
	srv, err := server.New(cfg, data.DB, data.Blobs, data.Keys, fwd, ui)
	if err != nil {
		return err
	}
	if n, err := srv.SweepOrphans(ctx); err != nil {
		return err
	} else if n > 0 {
		slog.Info("removed orphaned blobs", "contents", n)
	}
	go srv.Janitor(ctx, 10*time.Minute)

	ln, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		return err
	}
	h := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       2 * time.Minute, // one 4 MiB chunk on a slow line
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    32 << 10,
	}
	failed := make(chan error, 1)
	go func() { failed <- h.Serve(ln) }()
	slog.Info("vaultspace is running", "open", cfg.PublicOrigin, "listen", ln.Addr().String(), "data", cfg.DataDir)
	if !cfg.Secure() && cfg.Host() != "localhost" {
		slog.Warn("the public origin is not https: browsers disable Web Crypto and passkeys, and sign-ins travel in clear")
	}
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	slog.Info("shutting down")
	drain, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	err = h.Shutdown(drain)
	fwd.Close(drain)
	return err
}

func verify(cfg config.Config) error {
	data, err := ops.Open(cfg)
	if err != nil {
		return err
	}
	defer data.Close()
	rep, err := ops.Verify(context.Background(), data)
	if err != nil {
		return err
	}
	fmt.Printf("%d accounts, %d audit events, %d contents, %d chunks checked\n", rep.Accounts, rep.Events, rep.Contents, rep.Chunks)
	for _, p := range rep.Problems {
		fmt.Println("PROBLEM", p)
	}
	if len(rep.Problems) > 0 {
		return fmt.Errorf("%d problems found", len(rep.Problems))
	}
	fmt.Println("no problems found")
	return nil
}

func backup(cfg config.Config, dest string) error {
	data, err := ops.Open(cfg)
	if err != nil {
		return err
	}
	defer data.Close()
	missing, err := ops.Backup(context.Background(), cfg, data, dest)
	if err != nil {
		return err
	}
	fmt.Println("backup written to", dest)
	if missing > 0 {
		fmt.Printf("%d chunks were deleted by their owners while the backup ran\n", missing)
	}
	return nil
}

func healthcheck(cfg config.Config) error {
	addr := cfg.Addr
	if strings.HasPrefix(addr, "0.0.0.0:") || strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr[strings.LastIndex(addr, ":"):]
	}
	c := http.Client{Timeout: 3 * time.Second}
	res, err := c.Get("http://" + addr + "/healthz")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("unhealthy: %s", res.Status)
	}
	return nil
}
