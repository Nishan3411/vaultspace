# VaultSpace

End-to-end encrypted file storage and sharing, in one Go binary: files, names and keys are encrypted in the browser, and the server only ever holds ciphertext.

![The file list](docs/images/files.png)

> This is a portfolio project. Nobody independent has reviewed its security. Do not put real confidential files in it yet; the [threat model](docs/THREAT_MODEL.md) explains what it does and does not protect against.

## What it is, and why

Services such as Proton Drive and Tresorit promise that the provider cannot read your files. I wanted to understand what it takes to keep that promise once you add the features people expect: folders, sharing with other people, links, versions, resumable uploads, password changes and account recovery. Each of them is a way to leak a key if done carelessly.

This is what the server has after one upload of a file named `salary-2026.txt`:

```
$ sqlite3 -header -column data/vaultspace.db "select kind, substr(enc_name,1,60) as enc_name from nodes"
kind    enc_name
------  ------------------------------------------------------------
folder  vfyw1faCXOmwa7wuZt0UkvZUVHNSnlBmfT6EZzrm20PYigvF8OTvP7un2mJG
file    Tl_gaV4OHnnuAkoc-WH3VA5pT23O3YSoMbwEtdfg1cxvgEg-c_rIzj_H_9ix

$ xxd data/blobs/*/*/0 | head -2
00000000: 9aad 908d 62c8 bbee e474 e96a 1b01 df29  ....b....t.j...)
00000010: 84a5 8324 c09d 8e60 67a2 b130 bd7c 43be  ...$...`g..0.|C.
```

It also sees metadata: email addresses, file sizes, times, the shape of the folder tree, and who shares with whom.

## Features

- **Encrypted files and names.** A random key per version, 1 MiB chunks with XChaCha20-Poly1305. Each chunk is bound to its file, version and position.
- **Tampering is detected.** Signed version manifests, per-chunk authentication, and a local memory of what was seen before. A changed, reordered, missing or outdated chunk stops the download.
- **Resumable uploads.** They continue after a dropped connection, a reload or on another device, and check that it is still the same file.
- **Sharing with people** as viewer or editor, with fingerprints to compare. Removing someone replaces the keys.
- **Share links** with the key after the `#`, an optional password, an expiry date, a download limit and revocation.
- **Versions** with history, restore and an integrity check.
- **Sign-in** with a password that never leaves the browser, authenticator app, passkeys and one-time recovery codes. Devices can be signed out one by one.
- **Recovery key**, made in the browser. Without it and the password, the files are gone.
- **Activity log** as a hash chain that the browser verifies on every visit. Events can be forwarded to a SentinelX collector (off by default; the tests use a fake receiver, and it was run once against a real SentinelX).

| | |
|---|---|
| ![Comparing a fingerprint before sharing](docs/images/share-fingerprint.png) | ![Versions and integrity](docs/images/versions.png) |
| ![Activity log](docs/images/activity.png) | ![Opening a share link](docs/images/link-open.png) |

All names and files in the screenshots are demo data.

## How it fits together

```mermaid
flowchart LR
  subgraph Browser["Browser (trusted)"]
    UI[Next.js pages] --> Vault[vault.ts<br/>key tree, uploads, sharing]
    Vault --> Crypto[libsodium<br/>Argon2id, XChaCha20-Poly1305,<br/>Ed25519, X25519]
    Vault --> Memory[(what this browser<br/>saw last)]
  end
  subgraph Server["Go server (not trusted with content)"]
    API[Routes, sessions, CSRF] --> Access[access:<br/>who may do what]
    Access --> DB[(SQLite<br/>encrypted names, wrapped keys)]
    Access --> Blobs[(Disk<br/>encrypted chunks)]
    API --> Audit[Hash-chained log]
  end
  Vault -- "ciphertext, over HTTPS" --> API
  Audit -. optional .-> SentinelX
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) goes through the key hierarchy, the file format, rotation and concurrency.

## Quick start

You need Go 1.27, Node 26 and `make`.

```sh
git clone https://github.com/Nishan3411/vaultspace.git
cd vaultspace
make build
./bin/vaultspace
```

Open <http://localhost:7350> and create an account. Use `localhost`, not `127.0.0.1`: passkeys and the cross-site check are tied to that name. Data goes to `./data`. Settings are environment variables, listed in [`.env.example`](.env.example).

A `Dockerfile` and `docker-compose.yml` are included. They were built and run on linux/arm64 (page, health check, restart, clean stop); the browser tests have not been run against the container. [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) covers containers, TLS, backups and upgrades.

## Using it from the command line

```
$ curl http://localhost:7350/healthz
{"status":"ok"}

$ curl -X POST http://localhost:7350/api/auth/params -H 'content-type: application/json' -d '{"email":"nobody@example.com"}'
{"kdf":{"alg":"argon2id13","ops":3,"memKiB":65536},"salt":"5Y8he9BTTPDJB2Ua0BAeQw"}

$ curl http://localhost:7350/api/nodes/4b0c5b0e-8f44-4c39-9d3e-4b8f7d1d2f10
{"error":{"code":"unauthenticated","message":"Please sign in."}}

$ ./bin/vaultspace verify
1 accounts, 3 audit events, 1 contents, 1 chunks checked
no problems found

$ ./bin/vaultspace backup /backups/vaultspace-2026-12-30
```

The second call answers with a stable, made-up salt for an address without an account, so sign-in does not reveal who is registered. (Registration and the search for people to share with do.)

There is no command-line client. Anything that reads files has to do the cryptography in `web/src/lib`.

## Design decisions

- **The server is treated as an attacker in the client code.** Every response is checked, including password-hashing settings, public keys, version history and the log. The tests include a server that lies.
- **A tree of keys.** Sharing a folder hands over one key. Changing a password rewraps one key. The cost comes on revocation, which has to replace the keys of everything beneath the folder.
- **Revoking does not re-encrypt old content.** The interface says that it cannot take back what someone already had. The threat model covers the rest.
- **Nonces are derived from the content** instead of drawn at random. That makes a resumed upload verifiable.
- **A viewer is stopped from writing by the server, not by cryptography.** Both roles hold the same key. Every version is signed, so a forged one would carry its author's name.
- **SQLite and local disk.** One process, nothing else to run, and one instance at most.
- **The weak point is delivery.** The browser gets the encryption code from the server it should distrust. A malicious server could send altered code. This holds for any web application of this kind, and no test here can remove it.

## Tests and measurements

Everything below ran on an Apple M5 (10 cores, 16 GB) on 30 December 2026.

| Command | What it does | Result |
|---|---|---|
| `make test-go` | `go vet` and Go tests with the race detector | 36 tests pass |
| `make test-web` | Type check, then the client library against the real server binary | 64 tests pass |
| `make e2e` | Chromium against the built binary, through a proxy that records every request | 9 tests pass |

What they show:

- **Two people, end to end.** Register, upload, share, download, compare bytes, open a password link without an account, revoke, get refused.
- **The server learns nothing it should not.** File contents, names, passwords, recovery keys and link secrets are searched for in every request, every file on disk and the server log, in several encodings. A positive control proves that the search finds planted text.
- **Tampering fails closed.** Flipped bits, swapped chunks, truncation, an old version in place of a new one, exchanged names, false public keys and a rewritten log are all refused.
- **Who may do what.** 58 routes are called in every role, 477 checks in total. A route without stated expectations fails the test.
- **The checks matter.** In a scratch copy I removed or weakened 30 security checks one at a time, 25 in the server and 5 in the client, and ran the tests. At first 11 changes went unnoticed. Seven were gaps in the tests, now closed. The other four are redundant: a neighbouring check already implies them.
- **Second factors.** Authenticator codes with replay protection, recovery codes, and passkeys through Chromium's virtual authenticator. No physical security key has been tried.

What encryption costs, from `make bench` (about 30 seconds). It runs the client library under Node against the server on the same machine, so there is no network in these numbers. Medians of 5 runs with 64 MiB files, or as stated. The machine was busy with other work and results varied a lot, so here are three separate runs of the benchmark:

| Step | Load average 13 | Load average 12 | Load average 21 |
|---|---|---|---|
| Stretch a password (Argon2id, 3 passes, 64 MiB) | 95 ms | 128 ms | 198 ms |
| Encrypt in memory | 333 MiB/s | 131 MiB/s | 176 MiB/s |
| Decrypt in memory | 506 MiB/s | 200 MiB/s | 167 MiB/s |
| Encrypt, upload and commit a file | 141 MiB/s | 87 MiB/s | 71 MiB/s |
| Download, verify and decrypt a file | 132 MiB/s | 104 MiB/s | 43 MiB/s |
| Upload a 1 KiB file (50 runs) | 10 ms | 7 ms | 17 ms |
| List and decrypt a folder of 55 names (20 runs) | 9 ms | 8 ms | 22 ms |

Treat them as rough figures; it has not been measured on an idle machine. Two earlier runs at load averages of 25 and 32 were erratic and slower in most steps, with uploads as low as 21 MiB/s. Browsers were not benchmarked. The cryptography runs on the page's main thread.

## Layout

```
cmd/vaultspace      serve, verify, backup, healthcheck
internal/server     HTTP API, sessions, authorisation, sharing, links
internal/authn      password hashing, TOTP, rate limits
internal/audit      hash chain, SentinelX forwarding
internal/blob       storage interface, local disk
internal/db         SQLite, migrations
internal/ops        verify and backup
internal/webui      embeds the built interface and sets its security policy
web/src/lib         client: cryptography and vault logic
web/src/app         pages
web/test, web/e2e   library tests, browser tests
docs                architecture, threat model, deployment
```

## Limitations

- No independent security review, no fuzzing, no load test.
- The server sees metadata: tree structure, sizes, times, who shares with whom.
- Links are for single files and stay on the version they were made for. Folders cannot be shared by link.
- Email addresses are not verified, because nothing sends mail.
- Accounts and single old versions cannot be deleted yet. Deleting a file for good removes all its versions.
- Downloads are assembled in memory, which limits file size on small devices.
- Rate limits are in memory, for one instance, and reset on restart.
- Tested in Chromium only.
- Storage is local disk only. There is no S3 adapter.

## Roadmap

1. A desktop client with Tauri. A signed application would close the delivery gap described above.
2. An S3 implementation of the storage interface.
3. Deleting accounts and single versions.
4. Streaming downloads to disk.
5. Sign-in through OAuth providers. The encryption password would stay separate.

## Licence

MIT, see [LICENSE](LICENSE). Copyright 2026 Nishant Panchal.
