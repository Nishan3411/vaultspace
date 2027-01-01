# Architecture

One Go binary serves a static web application and a JSON API. All cryptography that protects user data runs in the browser, in `web/src/lib`. The server stores ciphertext, decides who may fetch or change it, and keeps an activity log.

```
web/src/lib/crypto    pure functions: keys, chunks, manifests, links, audit chain
web/src/lib/vault.ts  the client: key tree, uploads, sharing, rotation, verification
web/src/lib/api.ts    typed HTTP calls
web/src/app           pages
web/src/views         what the pages show; they only ever talk to vault.ts and api.ts
site                  public site; uses the crypto code, components and colours of web
internal/server       routes, sessions, authorisation, uploads, links
internal/audit        hash chain and SentinelX forwarding
internal/blob         storage interface and the disk implementation
internal/ops          open, verify, backup
```

## Keys

```
password --Argon2id--> master --+--> login secret  (sent; the server hashes it again)
                                +--> password KEK
recovery key (160 random bits) -+--> recovery login secret
                                +--> recovery KEK

account key (random)      wrapped by the password KEK and, separately, by the recovery KEK
  |-- identity: Ed25519 signing key, X25519 encryption key
  |-- contacts, pins and saved filters, link secrets (encrypted state)
  `-- root folder key
        `-- folder key, wrapped by its parent folder's key
              `-- file key, wrapped by its folder's key
                    `-- content key, one per version
                          `-- chunks
```

Why this shape:

- **Changing the password rewraps one key.** No file is touched.
- **Sharing a folder means handing over one key.** Everything beneath is reachable from it, including files added later, and nothing above it is.
- **A share link gets a content key**, not the file key. It opens that version and no other.
- **The two values derived from a password are independent.** The login secret goes to the server and says nothing about the KEK, except through guessing the password.

Every wrapped value carries associated data that says what it is and where it belongs: purpose, item id, parent id, version. `aad()` in `primitives.ts` length-prefixes each field, so `("ab","c")` and `("a","bc")` differ. This is what makes swapping two valid ciphertexts fail.

The primitives come from libsodium 0.9.0 (pinned): XChaCha20-Poly1305, Ed25519, X25519 sealed boxes, BLAKE2b, Argon2id. SHA-256 comes from Web Crypto, because the server must compute the same hashes.

## A file on the wire

A file is cut into 1 MiB chunks. Chunk *i* becomes

```
nonce(24) || XChaCha20-Poly1305(data key, chunk, aad = file id, content id, i, is-last)
```

**The nonce is a keyed hash of the chunk and its position**, not a random number. Encrypting the same chunk with the same content key gives the same bytes. That is safe because the content key is used for one content only, so equal ciphertext would only reveal that the same chunk sits at the same place in the same upload. It buys two things: a weak random generator cannot cause a nonce to repeat on different data, and an upload can be resumed safely.

**Resuming.** The upload record holds the content key and the file name, encrypted for the uploader. After a reload the person selects the file again. The client encrypts each chunk and compares its SHA-256 with what the server says it has. Equal means already uploaded; different means the file changed, so the chunk is sent again. Files are never mixed from two states.

**The manifest.** Finishing an upload signs a small JSON text with the author's Ed25519 key:

```
file id, version number, content id, chunk size and count, ciphertext size,
digest over all chunk hashes, hash of the encrypted metadata,
hash of the previous manifest, author, time
```

The exact text is stored and verified, so there is no canonical form to get wrong. The previous-hash field makes the versions a chain. Restoring an old version adds a new manifest that points to the old content; it does not rewrite history.

**Downloading** verifies in this order: signatures and chain of the history, rollback memory, manifest against metadata, tag of every chunk, digest over all chunks, size and hash of the plaintext. The file is handed to the browser's download only after the last check. The price is that a download is held in memory.

## Sharing

A grant is the item's key in a sealed box to the recipient's X25519 key, plus the owner's Ed25519 signature over item, key generation, owner, recipient, role and box. The recipient checks the signature against the pinned key of the owner, so the server cannot invent shares or change a role.

Keys of other people come from the server, so they are pinned at first sight inside the encrypted account state and shown as a 60-digit fingerprint. A changed key stops the operation with a warning.

**Removing someone** has two steps. The server deletes the grant, which ends access at once. Then the owner's client gives new keys to the item and everything below: it decrypts names and content keys, wraps them under fresh keys, and seals the new item key for the people who remain. The server accepts the result only if it covers exactly the current subtree at the expected key generations; otherwise the client starts over. If the browser is closed in between, the item stays marked `rotation_due`; the interface shows "Keys need replacing" with an action that finishes the job. Moving an item out of a shared folder replaces its keys in the same way.

Chunks are not encrypted again. [The threat model](THREAT_MODEL.md) says what that means.

## Search and overview

`GET /api/index` returns the caller's whole drive in one answer: every item with its encrypted name and wrapped keys, its grants, the number of its versions and the space they take. The browser walks the tree from the root, unwraps each key with that of the folder above, and keeps the names in memory. Search, filters, storage figures and the overview are computed from that list. The server learns that the list was fetched, not what somebody looked for.

"Who can open it" follows the access rule of the server: a grant on a folder reaches everything below it, and if somebody has several, the strongest counts. `readers` in `vault.ts` computes this for every item and names the folder through which a person gets in.

The list covers the caller's own drive. Items of other people are listed folder by folder, as before.

## Previews

A preview is a complete download with all its checks. Only then does the page get an address (`blob:`) for the bytes. What can appear is limited to kinds that cannot run anything; the [threat model](THREAT_MODEL.md) lists the rules. Small pictures for the grid are made in the browser and kept in memory until the vault locks. They are not stored on the server, because that would tell it which files are pictures.

## Concurrency

- SQLite runs in WAL mode with a pool of readers and one writer. Write transactions start `IMMEDIATE`, so they queue instead of failing halfway.
- Two people saving the same file at once: a manifest names its version number and predecessor, so the second one no longer fits. The server answers `version_conflict`, and the client reads the new history and signs again. The chunks remain valid because they are bound to the content id, not to the version number.
- Key generations do the same job for rotation: a write made with an old key gets `key_rotated`.
- Chunk writes to one upload are serialised by a lock per upload id. The blob is written to a temporary file, synced and renamed; the row follows. A crash in between leaves an orphan, which is removed at the next start.

## Authorisation

`routes()` in `server.go` is the only list of endpoints. Each entry says whether it needs a session. `guard` checks origin, session and CSRF token. Then each handler calls `access(user, item, needed role)`, which walks from the item up to the root in one recursive query and returns the strongest role found. Being unable to see an item and the item not existing give the same 404. An insufficient role gives 403, because that person already knows the item exists.

The matrix test iterates over `routes()`. A new endpoint without expectations fails the test.

## Activity log

Each account has its own chain: `hash = SHA-256(previous hash + "\n" + payload)`. The event is written in the same transaction as the change it describes, so neither can exist without the other. A database trigger refuses updates to events. The browser recomputes the whole chain on each visit and compares it with the last head it saw.

The log holds item ids, never names. The page fills in names with the keys it has, which is why a deleted item appears as one "you can no longer open".

A chain shows that nothing was altered since a browser last looked. It does not show that the server recorded everything.

## Storage

`blob.Store` has a handful of methods and one implementation, on local disk. An S3 implementation would fit behind it. None is written, so none is claimed.

## Decisions and what they cost

| Decision | Reason | Cost |
|---|---|---|
| One folder tree of keys | Cheap sharing and moves | Revoking is proportional to the size of the subtree |
| Same key for viewers and editors | Simple | The server, not the cryptography, stops a viewer from writing |
| Client picks ids | Ids are inside the ciphertext, so they must exist before encryption | The server must check that they are free |
| Plaintext tree structure | The server can list, count and authorise | It sees the shape of the tree |
| SQLite and one process | Nothing else to run or back up | One instance |
| Static export, served by Go | One artefact, one origin, a strict policy per page | No server rendering |
| Argon2id on both sides | A stolen database cannot be replayed as a login | About 19 MiB per sign-in on the server; at most four run at once |
| Local memory against rollback | Works without another trusted party | A new browser has none |

## Questions worth asking

**Why not Web Crypto alone?** It has neither Argon2id nor XChaCha20. AES-GCM with its 96-bit nonce would work with synthetic nonces too, but it leaves less room for error.

**Why hash the login secret on the server again?** Otherwise the stored value would be the credential itself, and a stolen database would allow signing in.

**Why is the last-chunk flag needed when the manifest has a count?** The flag makes truncation fail inside the cipher, before any signature is considered. A share link does not carry a signature, only the manifest text inside its authenticated payload. Two independent checks are cheap.

**Why does a wrong final hash matter if every chunk is authenticated?** It should never happen. If it does, the client that uploaded the file was faulty, and it is better to say so than to deliver a broken file.
