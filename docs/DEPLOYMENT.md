# Deployment

Read the [threat model](THREAT_MODEL.md) first. This project has had no independent security review. What follows gets it running correctly; it does not make it fit for real confidential files.

## Settings

All settings are environment variables, listed with their defaults in [`.env.example`](../.env.example). The binary does not read a `.env` file by itself. Docker Compose does; in a shell use `set -a; . ./.env; set +a`.

The one that matters most is `VAULTSPACE_PUBLIC_ORIGIN`: the exact address people type, such as `https://files.example.com`. Passkeys, the `Secure` cookie flag, the cross-site check and share links depend on it. Browsers only allow the cryptography used here on `https://` addresses and on `localhost`.

## Run it locally

Needs Go 1.27 and Node 26.

```sh
make build
./bin/vaultspace          # http://localhost:7350, data in ./data
```

`Ctrl-C` or `SIGTERM` stops it cleanly: requests in progress get up to 20 seconds to finish. All state is in the data directory. A test uploads a file, stops the server with `SIGTERM`, starts it again, and checks that the session, the file, its name and the activity log are intact.

To look around with made-up data, run `make demo`. It starts a second server on port 7354 with its own temporary data, prints how to sign in, and deletes everything when you stop it.

## The public site

`site/` is a static site and separate from the application. It needs no server of its own.

```sh
make site                                   # installs, builds and checks; result in site/out
cd site && SITE_BASE=/vaultspace npm run build   # if it will live below a path
```

It uses components and the crypto code of `web/`, so both folders need their packages. The site has not been deployed anywhere yet.

## Run it in a container

> Built and run once on linux/arm64: the page loads, the health check passes, and it restarts and stops cleanly. The browser tests have not been run against the container, and linux/amd64 has not been tried.

```sh
cp .env.example .env      # then edit it
docker compose up --build -d
docker compose ps         # should become "healthy"
```

The image contains one static binary, runs as uid 65532 with a read-only root filesystem and no capabilities, and keeps its data in the named volume `vaultspace-data`. Inside the container it listens on all interfaces; Compose publishes it on the host's loopback address only.

## TLS through a reverse proxy

VaultSpace speaks plain HTTP and expects a proxy for TLS. With Caddy, which obtains certificates itself:

```
files.example.com {
	reverse_proxy 127.0.0.1:7350
}
```

With nginx, inside a `server` block that already has certificates:

```nginx
client_max_body_size 6m;               # chunks are up to 4 MiB
location / {
    proxy_pass http://127.0.0.1:7350;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_request_buffering off;
}
```

Then set:

```sh
VAULTSPACE_PUBLIC_ORIGIN=https://files.example.com
VAULTSPACE_TRUST_PROXY=true
```

`VAULTSPACE_TRUST_PROXY` makes rate limits and the activity log use the last address in `X-Forwarded-For`. Turn it on only when the server can be reached through the proxy alone; otherwise anyone can invent an address.

These proxy examples have not been run as part of this project.

## Back up and restore

```sh
./bin/vaultspace backup /backups/vaultspace-2026-12-30
```

This works while the server is running. It takes a consistent snapshot of the database, then copies every encrypted chunk the snapshot refers to, and `server.key`. The target directory must not exist yet. In the container: `docker compose exec vaultspace /vaultspace backup /data/backup-1`, then copy that directory out of the volume.

A backup holds no key that opens files, but it has all the metadata, password hashes and `server.key`. Store it as you would store the original.

Check a backup before you rely on it:

```sh
VAULTSPACE_DATA_DIR=/backups/vaultspace-2026-12-30 ./bin/vaultspace verify
```

`verify` recomputes every audit chain and hashes every stored chunk. It exits with status 1 and lists each problem if something is wrong.

To restore: stop the server, move the damaged data directory aside, copy the backup into its place, and start the server. Browsers that saw something newer than the backup will report a rollback for the files and log entries concerned. That is the detection working; there is no switch to silence it. The remedy is to clear the site data in that browser.

If you set `VAULTSPACE_SERVER_KEY` yourself, back it up separately: `backup` does not include it. Losing the server key breaks existing authenticator apps. People then sign in with a recovery code or passkey and set the app up again. No files are lost.

## Upgrade

1. Make a backup and verify it.
2. Build the new version.
3. Stop the old process, start the new one.

Database migrations run at start, in order, each in a transaction. There is no way back to an older schema except the backup. Open browser tabs keep the old interface until they are reloaded.

## Watch it

- `GET /healthz` answers `200 {"status":"ok"}` when the database responds. `./bin/vaultspace healthcheck` does the same request and sets the exit code.
- Logs are lines on standard error with method, path, status and duration. Paths contain random ids only; query strings and bodies are not logged.
- To send audit events to a SentinelX collector, set `SENTINELX_URL` and `SENTINELX_TOKEN`. Delivery is best effort: a dead collector never blocks file access, and events that cannot be delivered are counted in the log. The tests use a fake receiver; sign-ins were also forwarded once to a real SentinelX.

## Limits to plan for

- One instance only. SQLite, rate limits and half-finished sign-ins live on that machine.
- Free disk space is not checked, only the quota per account (`VAULTSPACE_QUOTA_BYTES`).
- Browsers assemble a download in memory, so very large files can fail on small devices.
- Accounts cannot be deleted through the interface or API yet.

## Before real use

1. Get the design and code reviewed by someone qualified and independent.
2. Decide whether you accept that the server delivers the client code. See "An operator who changes the web application" in the threat model.
3. Build and test the container on your own machine.
4. Create the accounts, then set `VAULTSPACE_OPEN_REGISTRATION=false`.
5. Schedule backups, copy them to another machine, and practise a restore.
6. Have everyone turn on a second factor, store their recovery key offline and compare fingerprints.
7. Keep the Go and npm dependencies up to date. They are pinned, so nothing updates by itself.
