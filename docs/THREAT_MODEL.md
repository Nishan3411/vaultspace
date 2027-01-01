# Threat model

**Status.** VaultSpace is a portfolio project. No independent person has reviewed its cryptography or its code. Its tests show that specific attacks fail; they do not show that no attack works. Do not keep real confidential files in it yet.

## What it protects

| Asset | Where it exists in clear |
|---|---|
| File contents | The browser of the owner, of people it is shared with, and of link holders |
| File and folder names, MIME type, modification time, plaintext hash | Same |
| Password | The browser, while it is being typed and stretched |
| Recovery key | Shown once in the browser; wherever the owner stores it |
| Account key, identity keys, folder, file and content keys | Browser memory while the vault is open |
| Link secret | The link itself, after the `#`; an encrypted copy the owner can open again |

## What the server does learn

This is not hidden, and a design that hid it would be a different product:

- email addresses, sign-in times, IP addresses and browser names
- who shares what with whom, and with which role
- the shape of the folder tree, including which items are files and which are folders
- the approximate size of every file (exact ciphertext size), the number of versions, and when each changed
- the length of names, rounded up to 32 bytes
- when a file is downloaded, and by whom. A preview, and a picture in the grid, is a download.
- TOTP secrets. The server has to compute the code. They are encrypted with a server key that the server holds.

## Attackers considered

### Someone who steals the disk, the database or a backup

They get ciphertext, the metadata above, and Argon2id hashes. The stored login hash is a hash of a secret that is itself derived with Argon2id (3 passes, 64 MiB) from the password. Guessing a password offline therefore costs two Argon2id computations per guess. A weak password can still be guessed, and then everything in that account opens. The only rule is a minimum of 10 characters.

If `server.key` is stolen as well, TOTP secrets are readable. That weakens the second factor, not the encryption.

### An operator who only looks

They see what crosses the wire and what is on disk. `web/test/zero-knowledge.test.ts` and `web/e2e/vaultspace.spec.ts` search every request, every file in the data directory and the server log for planted contents, names, passwords, recovery keys, link secrets and raw keys. The search covers several encodings, and a positive control proves it can find things. It finds none.

### An operator who changes stored data or lies in responses

The client treats every answer as untrusted.

| Attack | What stops it |
|---|---|
| Flip a bit in a chunk | Poly1305 tag |
| Reorder, duplicate, or swap chunks between files or versions | File id, content id and index are authenticated with each chunk |
| Drop the last chunk and edit the counts | The final flag in the associated data, and the signed chunk count |
| Replace a version, or renumber the history | Ed25519 signature over a manifest that contains the hash of the previous manifest |
| Serve version 1 as the newest | Each browser remembers the highest version it has seen of each file |
| Exchange two items' names or places | Names and keys are bound to the item id, and keys to the parent id |
| Hand out weak password-hashing settings | The client refuses anything below 2 passes and 19 MiB |
| Rewrite the audit log | Hash chain, plus the last head this browser saw |
| Hand out a false public key for a contact | Fingerprints compared by the people; the first key seen is pinned |

What still works for such an operator:

- **Withholding.** The server can refuse to answer or delete everything. Encryption does not give availability.
- **Rollback towards a new browser.** The memory of what was seen is per browser. A browser that has never opened the account has nothing to compare with.
- **Stale names.** Names are encrypted and bound to their item, but not versioned. The server can show an old name of the same item.
- **First contact.** If people do not compare fingerprints, the server can hand out its own key for a new contact and read what is shared with them. The interface says this at the moment of sharing.
- **Omissions.** A folder listing with one item missing is not detected. The tree itself is not signed.
- **Audit entries it never writes.** The chain proves that recorded events were not altered. It cannot prove that everything was recorded. The server writes the log.

### An operator who changes the web application

**This is the main limit of the design.** The browser loads the encryption code from the same server it is meant to distrust. A malicious or compromised server can send one user, once, a page that forwards the password. A strict Content-Security-Policy and pinned dependencies reduce the chance of someone *else* injecting code; they do nothing against the server itself.

So the honest claim is: VaultSpace protects data against theft of stored data, against curious operators, and against tampering with stored data and API responses. It does **not** protect against a server that actively serves malicious code. Fixing that needs code that reaches the user another way, such as a signed desktop application or a browser extension that checks published hashes. Neither exists here.

### Another user

Every object-level decision goes through one function, `access()` in `internal/server/access.go`. A caller without access gets the same 404 as for an id that does not exist. `internal/server/authz_test.go` walks the route table itself: a route without stated expectations fails the test. Each route is called as anonymous visitor, stranger, viewer, editor, owner and signed-out session.

An **editor** may add, change and trash things inside what was shared; each version is signed with the editor's own key, so the owner can see who made it. A **viewer** holds the same key as an editor, because one key opens the item. Only the server stops a viewer from writing. If a viewer and the server worked together they could add a version, but it would carry the viewer's signature.

### Someone whose access was removed

The server refuses them at once, and the item gets new keys together with everything beneath it. What this cannot do:

- take back files they already downloaded, or names they already saw
- change the content keys of versions that already existed. Those are wrapped again under the new keys, but the chunks are not encrypted again. Someone who kept a content key **and** obtained the ciphertext from the server or a stolen disk could still read those versions. Anything uploaded afterwards is out of reach.

The interface says the first point before revoking.

### Someone who finds a share link

A link gives one version of one file to whoever holds the whole address. The secret is after the `#`, which browsers do not send. It does end up in browser history, and in whatever chat or mail carried it. An optional password is mixed into the key, so the address alone is not enough. Links expire after at most 90 days, can be limited in downloads and revoked, and wrong passwords are limited to 10 per address in 15 minutes and shown in the owner's log. Someone who can use many addresses gets more guesses, so use a real password.

### Attacks through the browser

- **Cross-site scripting:** no `dangerouslySetInnerHTML`, no inline scripts beyond those whose hashes are in the policy, `default-src 'none'`, no third-party origins. `wasm-unsafe-eval` is allowed because libsodium is WebAssembly.
- **Cross-site requests:** `SameSite=Strict` cookie, a CSRF token on every state-changing request, and a check of `Origin` and `Sec-Fetch-Site`.
- **Session theft:** `HttpOnly` cookie, only a hash of the token is stored, sessions expire and can be signed out per device. A stolen session shows ciphertext; the keys need the password.
- **An opened laptop:** keys live only in memory. Reload, 15 idle minutes, or Lock removes them. JavaScript cannot guarantee that no copy remains in memory.
- **Files from strangers:** a preview shows a file inside the page, so it is limited to kinds that cannot run anything. The type is taken from a fixed list and not from the file. Pictures, SVG included, appear as `<img>`, where scripts do not run. PDF pages are painted on a canvas by pdf.js, without forms and without scripts. Text, tables and Markdown become plain elements; HTML in them is shown as text. The policy allows `blob:` for pictures, sound and video, not for scripts, frames or documents. Everything else can only be downloaded. A flaw in the browser's picture or video decoder, or in pdf.js, would still be reached this way.

### Guessing passwords online

Per account and address: 10 attempts in 15 minutes. Per address: 300. Per account from anywhere: 100. The counters are in memory, so they reset when the server restarts and are not shared between instances. Someone could use the per-account limit to lock a person out for a while.

A second factor (TOTP or passkey) guards sign-in only. It is not part of the encryption keys, so it does not help against a stolen database.

## Out of scope

- Malware or a hostile extension on the user's device
- Traffic analysis: sizes and timing are visible to the network too
- Proof that a person owns their email address. Nothing is mailed. Trust between people comes from fingerprints.
- Hiding whether an account exists. Registration and the search for people to share with both reveal it. The sign-in form does not.
- Losing both the password and the recovery key. The data is then gone, by design.

## Before trusting it with real files

1. An independent review of the protocol in `docs/ARCHITECTURE.md` and of the code in `web/src/lib`.
2. A way to deliver the client that the server cannot change per user.
3. A fuzzing and load campaign. Neither has been done.
