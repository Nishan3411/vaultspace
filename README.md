# VaultSpace

End-to-end encrypted file storage and sharing, in one Go binary: files, names and keys are encrypted in the browser, and the server only ever holds ciphertext.

![Four parts of the site: the closed vault door, the door with its covers lifted, a text as a board of encrypted bytes with one changed and refused, and three deposit boxes of which one is open](docs/images/site.webp)

> This is a portfolio project. Nobody independent has reviewed its security. Do not put real confidential files in it yet; the [threat model](docs/THREAT_MODEL.md) explains what it does and does not protect against.

## What it is, and why

Services such as Proton Drive and Tresorit promise that the provider cannot read your files. VaultSpace explores what it takes to keep that promise once you add the features people expect: folders, sharing with other people, links, versions, resumable uploads, password changes and account recovery. Each of them is a way to leak a key if done carelessly.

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

## What it looks like

| | |
|---|---|
| ![Overview](docs/images/home.png) | ![Pictures in a grid, with who can open one of them](docs/images/grid.png) |
| ![The same files as the server sees them](docs/images/files-server.png) | ![Two versions compared](docs/images/versions.png) |
| ![Comparing a fingerprint before sharing](docs/images/share.png) | ![Activity log](docs/images/activity.png) |

All people and files in the pictures are made up. [docs/DESIGN.md](docs/DESIGN.md) explains the interface and the site.

## Features

- **Encrypted files and names.** A random key per version, 1 MiB chunks with XChaCha20-Poly1305. Each chunk is bound to its file, version and position.
- **Tampering is detected.** Signed version manifests, per-chunk authentication, and a local memory of what was seen before. A changed, reordered, missing or outdated chunk stops the download.
- **Resumable uploads.** They continue after a dropped connection, a reload or on another device, and check that it is still the same file.
- **Sharing with people** as viewer or editor, with fingerprints to compare. Removing someone replaces the keys.
- **Share links** with the key after the `#`, an optional password, an expiry date, a download limit and revocation.
- **A file manager** with list and grid, drag and drop, keyboard selection, undo, filters that can be saved, a command palette, and folders as ZIP archives.
- **Previews** of pictures, PDF, text, tables, sound and video, shown only after every check has passed.
- **Search in the browser.** The server never learns what you look for.
- **"See as the server"** replaces every name on the page with what the server holds for it.
- **Who can open this?** answered for every item, including people who get in through a folder further up.
- **Versions** with history, comparison of texts, restore and an integrity check.
- **Sign-in** with a password that never leaves the browser, authenticator app, passkeys and one-time recovery codes. Devices can be signed out one by one.
- **Recovery key**, made in the browser. Without it and the password, the files are gone.
- **Activity log** as a hash chain that the browser verifies on every visit. Events can be forwarded to a SentinelX collector (off by default; the tests use a fake receiver, and it was run once against a real SentinelX).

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

Open <http://localhost:7350> and create an account. Use `localhost`, not `127.0.0.1`: passkeys and the cross-site check are tied to that name. Data goes to `./data`. To look around first, `make demo` starts a disposable server with three made-up people and their files, and prints how to sign in. Settings are environment variables, listed in [`.env.example`](.env.example).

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

Everything below ran on an Apple M5 (10 cores, 16 GB) on 30 and 31 December 2026.

| Command | What it does | Result |
|---|---|---|
| `make test-go` | `go vet` and Go tests with the race detector | 36 tests pass |
| `make test-web` | Type check, then the client library against the real server binary | 80 tests pass |
| `make e2e` | Chromium against the built binary, through a proxy that records every request | 9 tests pass |
| `make check` | Every view of a filled vault at 11 sizes, accessibility rules in both themes, and the main tasks | 33 views, 22 tasks, no problems |
| `make site` | Builds the site and checks its pages in the same way | 3 pages, no problems |

What they show:

- **Two people, end to end.** Register, upload, share, download, compare bytes, open a password link without an account, revoke, get refused.
- **The server learns nothing it should not.** File contents, names, passwords, recovery keys and link secrets are searched for in every request, every file on disk and the server log, in several encodings. A positive control proves that the search finds planted text.
- **Tampering fails closed.** Flipped bits, swapped chunks, truncation, an old version in place of a new one, exchanged names, false public keys and a rewritten log are all refused.
- **Who may do what.** 59 routes are called in every role, 483 checks in total. A route without stated expectations fails the test.
- **The checks matter.** In a scratch copy, 30 security checks were removed or weakened one at a time, 25 in the server and 5 in the client, and the tests were run against each change. That was before the current interface and the route `/api/index` were added. At first 11 changes went unnoticed. Seven were gaps in the tests, now closed. The other four are redundant: a neighbouring check already implies them.
- **Second factors.** Authenticator codes with replay protection, recovery codes, and passkeys through Chromium's virtual authenticator. No physical security key has been tried.

What encryption costs, from `make bench` (about 30 seconds). It runs the client library under Node against the server on the same machine, so there is no network in these numbers. Medians of 5 runs with 64 MiB files, or as stated. Nothing else heavy was running. The range covers three separate runs of the benchmark:

| Step | Three runs |
|---|---|
| Stretch a password (Argon2id, 3 passes, 64 MiB) | 77 to 78 ms |
| Encrypt in memory | 429 to 430 MiB/s |
| Decrypt in memory | 655 to 657 MiB/s |
| Encrypt, upload and commit a file | 224 to 226 MiB/s |
| Download, verify and decrypt a file | 325 to 331 MiB/s |
| Upload a 1 KiB file (50 runs) | 6 ms |
| List and decrypt a folder of 55 names (20 runs) | 3 ms |

Earlier runs on a busy machine were slower in every step, at worst about eight times. Browsers were not benchmarked. The cryptography runs on the page's main thread.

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
web/src/lib/metal   3D doors, wall, tiles and boxes (three.js), shared with the site
web/src/app         pages
web/src/views       what the pages show
web/src/styles      colours, type and components, shared with the site
web/test, web/e2e   library tests, browser tests
web/scripts         sample vault, check of the interface
site                public site (static, Next.js and three.js)
docs                architecture, threat model, deployment, design
```

## Limitations

- No independent security review, no fuzzing, no load test.
- The server sees metadata: tree structure, sizes, times, who shares with whom.
- Links are for single files and stay on the version they were made for. Folders cannot be shared by link.
- Email addresses are not verified, because nothing sends mail.
- Accounts and single old versions cannot be deleted yet. Deleting a file for good removes all its versions.
- Downloads are assembled in memory, which limits file size on small devices.
- Rate limits are in memory, for one instance, and reset on restart.
- Tested in Chromium only, and not with a screen reader.
- A preview downloads and decrypts the whole file. There is no streaming of video.
- The browser loads the list of the whole drive for search and overview. This was not tried with very large drives.
- Storage is local disk only. There is no S3 adapter.

## Roadmap

1. A desktop client with Tauri. A signed application would close the delivery gap described above.
2. An S3 implementation of the storage interface.
3. Deleting accounts and single versions.
4. Streaming downloads to disk.
5. Sign-in through OAuth providers. The encryption password would stay separate.

## Licence

MIT, see [LICENSE](LICENSE). Copyright 2026 Nishant Panchal.
