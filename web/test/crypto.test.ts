import { beforeAll, describe, expect, it } from "vitest";
import { auditHash, GENESIS, verifyAudit, type AuditRow } from "../src/lib/crypto/audit";
import {
  ChunkCipher, CipherDigest, ContentVerifier, encryptMeta, newContentKey, PlainHasher, signManifest, textHash, verifyHistory, verifyManifest,
  type ContentMeta, type Manifest, type SignedVersion,
} from "../src/lib/crypto/content";
import {
  createGrant, createIdentity, decryptName, encryptName, fingerprint, formatRecoveryKey, newRecoverySecret, newSalt, openGrant, openIdentity,
  parseRecoveryKey, passwordKeys, recoveryKeys, unwrapAccountKey, unwrapNodeKey, wrapAccountKey, wrapNodeKey, type Identity,
} from "../src/lib/crypto/keys";
import { linkKeys, linkUrl, newLinkSecret, openLink, parseLinkFragment, sealLink } from "../src/lib/crypto/links";
import { aad, b64, hex, IntegrityError, newId, randomBytes, ready, unb64, type Bytes } from "../src/lib/crypto/primitives";
import { FAST_KDF, sampleBytes } from "./harness";

beforeAll(ready);

const CHUNK = 64 * 1024;

/** Encrypts data into chunks with a signed manifest, the way the uploader does. */
async function seal(data: Uint8Array<ArrayBuffer>, author: { id: string; identity: Identity }, o: { file?: string; number?: number; prev?: string } = {}) {
  const file = o.file ?? newId(), content = newId(), key = newContentKey();
  const count = Math.max(1, Math.ceil(data.length / CHUNK));
  const cipher = new ChunkCipher(key, file, content, count), digest = new CipherDigest(count), plain = new PlainHasher();
  const chunks: Bytes[] = [];
  for (let i = 0; i < count; i++) {
    const part = data.slice(i * CHUNK, (i + 1) * CHUNK);
    plain.update(part);
    chunks.push(cipher.encrypt(i, part));
    await digest.add(i, chunks[i]);
  }
  const meta: ContentMeta = { size: data.length, mime: "x/y", mtime: 0, hash: plain.digest() };
  const m: Manifest = {
    t: "vaultspace/manifest/v1", file, number: o.number ?? 1, content, chunkSize: CHUNK, chunkCount: count,
    cipherBytes: chunks.reduce((n, c) => n + c.length, 0), digest: await digest.digest(),
    metaHash: await textHash(encryptMeta(key, meta, file, content)), prev: o.prev ?? "", author: author.id, at: "2026-01-01T00:00:00Z",
  };
  return { m, key, meta, chunks, signed: signManifest(m, author.identity) };
}

async function unseal(s: Awaited<ReturnType<typeof seal>>, chunks: Bytes[]): Promise<Uint8Array> {
  const v = new ContentVerifier(s.m, s.key, s.meta);
  const out: number[] = [];
  for (const c of chunks) out.push(...(await v.push(c)));
  await v.finish();
  return new Uint8Array(out);
}

function person() {
  const id = newId();
  return { id, identity: createIdentity(randomBytes(32), id).identity };
}

describe("associated data", () => {
  it("cannot be confused by moving bytes between fields", () => {
    expect(hex(aad("x", "ab", "c"))).not.toBe(hex(aad("x", "a", "bc")));
    expect(hex(aad("x", 1))).not.toBe(hex(aad("x", "\u0000\u0000\u0000\u0001", "")));
  });
});

describe("account keys", () => {
  it("derives the same keys for the same password and different ones otherwise", () => {
    const salt = newSalt();
    const a = passwordKeys("pässword", salt, FAST_KDF);
    expect(passwordKeys("pa\u0308ssword", salt, FAST_KDF)).toEqual(a); // NFKC: composed and decomposed input agree
    expect(passwordKeys("password", salt, FAST_KDF).authSecret).not.toBe(a.authSecret);
    expect(passwordKeys("pässword", newSalt(), FAST_KDF).authSecret).not.toBe(a.authSecret);
    expect(b64(a.kek)).not.toBe(a.authSecret); // what the server sees is not what unwraps the key
  });

  it("refuses weak or absurd parameters from the server", () => {
    for (const kdf of [{ ...FAST_KDF, ops: 1 }, { ...FAST_KDF, memKiB: 8 }, { ...FAST_KDF, memKiB: 2 ** 30 }, { ...FAST_KDF, ops: Number.NaN }]) {
      expect(() => passwordKeys("x", newSalt(), kdf)).toThrow(IntegrityError);
    }
  });

  it("binds wrapped account keys to the user and the unlock path", () => {
    const kek = randomBytes(32), key = randomBytes(32), id = newId();
    const box = wrapAccountKey(kek, key, "password", id);
    expect(unwrapAccountKey(kek, box, "password", id)).toEqual(key);
    expect(() => unwrapAccountKey(kek, box, "recovery", id)).toThrow(IntegrityError);
    expect(() => unwrapAccountKey(kek, box, "password", newId())).toThrow(IntegrityError);
  });

  it("round-trips recovery keys, forgives look-alike characters and catches typos", () => {
    const secret = newRecoverySecret();
    const text = formatRecoveryKey(secret);
    expect(text).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){8}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(parseRecoveryKey(text)).toEqual(secret);
    expect(parseRecoveryKey(text.toLowerCase().replace(/-/g, " ").replace(/0/g, "o").replace(/1/g, "l"))).toEqual(secret);
    const typo = (text[0] === "7" ? "8" : "7") + text.slice(1);
    expect(() => parseRecoveryKey(typo)).toThrow(/typo/);
    expect(() => parseRecoveryKey(text.slice(0, -1))).toThrow(/36 characters/);
    expect(recoveryKeys(secret)).toEqual(recoveryKeys(parseRecoveryKey(text)));
  });

  it("restores the same identity and gives it a stable fingerprint", () => {
    const key = randomBytes(32), id = newId();
    const { identity, wrapped } = createIdentity(key, id);
    const again = openIdentity(key, wrapped, id);
    expect(again).toEqual(identity);
    const pub = { id, email: "a@example.com", signPublic: b64(identity.signPublic), boxPublic: b64(identity.boxPublic) };
    expect(fingerprint(pub)).toMatch(/^(\d{5} ){11}\d{5}$/);
    expect(fingerprint({ ...pub, email: "A@Example.com" })).toBe(fingerprint(pub));
    const other = createIdentity(key, id).identity;
    expect(fingerprint({ ...pub, boxPublic: b64(other.boxPublic) })).not.toBe(fingerprint(pub));
    expect(fingerprint({ ...pub, signPublic: b64(other.signPublic) })).not.toBe(fingerprint(pub));
  });
});

describe("names and node keys", () => {
  it("hides the exact length of names and binds them to their node", () => {
    const key = randomBytes(32), id = newId();
    const a = encryptName(key, "a.txt", id, "file"), b = encryptName(key, "a much longer name.pdf", id, "file");
    expect(a.length).toBe(b.length);
    expect(decryptName(key, b, id, "file")).toBe("a much longer name.pdf");
    expect(() => decryptName(key, a, newId(), "file")).toThrow(IntegrityError);
    expect(() => decryptName(key, a, id, "folder")).toThrow(IntegrityError);
  });

  it("binds a node key to its place in the tree", () => {
    const parent = randomBytes(32), key = randomBytes(32), id = newId(), parentId = newId();
    const box = wrapNodeKey(parent, key, id, parentId);
    expect(unwrapNodeKey(parent, box, id, parentId)).toEqual(key);
    expect(() => unwrapNodeKey(parent, box, id, newId())).toThrow(IntegrityError);
  });
});

describe("file chunks", () => {
  const me = () => person();

  it("round-trips empty, small, exact-multiple and multi-chunk files", async () => {
    for (const n of [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK, 3 * CHUNK + 7]) {
      const data = sampleBytes(n, n + 1);
      const s = await seal(data, me());
      expect(s.chunks.length).toBe(Math.max(1, Math.ceil(n / CHUNK)));
      expect(await unseal(s, s.chunks)).toEqual(data);
    }
  });

  it("re-encrypts to identical bytes under one key and to unrelated bytes under another", () => {
    const key = newContentKey(), f = newId(), c = newId(), data = sampleBytes(100);
    expect(new ChunkCipher(key, f, c, 2).encrypt(0, data)).toEqual(new ChunkCipher(key, f, c, 2).encrypt(0, data));
    expect(new ChunkCipher(newContentKey(), f, c, 2).encrypt(0, data)).not.toEqual(new ChunkCipher(key, f, c, 2).encrypt(0, data));
    const same = new ChunkCipher(key, f, c, 3); // equal plaintext at different places must not look equal
    expect(same.encrypt(0, data).slice(24)).not.toEqual(same.encrypt(1, data).slice(24));
    expect(same.encrypt(0, data).slice(0, 24)).not.toEqual(same.encrypt(1, data).slice(0, 24));
  });

  it("rejects a flipped bit anywhere in a chunk", async () => {
    const s = await seal(sampleBytes(200), me());
    for (const at of [0, 23, 24, 100, s.chunks[0].length - 1]) {
      const bad = s.chunks[0].slice();
      bad[at] ^= 1;
      await expect(unseal(s, [bad])).rejects.toThrow(IntegrityError);
    }
  });

  it("rejects reordered, duplicated, dropped, truncated and extra chunks", async () => {
    const s = await seal(sampleBytes(3 * CHUNK + 5), me());
    const [a, b, c, d] = s.chunks;
    for (const bad of [[b, a, c, d], [a, a, c, d], [a, b, d], [a, c, d], [a, b, c], [], [a, b, c, d.slice(0, -1)], [a, b, c, d, d]]) {
      await expect(unseal(s, bad)).rejects.toThrow(IntegrityError);
    }
  });

  it("does not let a shorter manifest pass off a middle chunk as the last one", async () => {
    const s = await seal(sampleBytes(3 * CHUNK), me());
    const short = { ...s, m: { ...s.m, chunkCount: 2 } };
    await expect(unseal(short, s.chunks.slice(0, 2))).rejects.toThrow(/chunk 2 of 2/);
  });

  it("rejects chunks from another file or another version, even under the same key", async () => {
    const key = newContentKey(), file = newId(), content = newId(), data = sampleBytes(10);
    const box = new ChunkCipher(key, file, content, 1).encrypt(0, data);
    expect(() => new ChunkCipher(key, newId(), content, 1).decrypt(0, box)).toThrow(IntegrityError);
    expect(() => new ChunkCipher(key, file, newId(), 1).decrypt(0, box)).toThrow(IntegrityError);
  });

  it("does not let someone who holds the content key replace a chunk under the author's signature", async () => {
    const s = await seal(sampleBytes(100), me());
    const forged = new ChunkCipher(s.key, s.m.file, s.m.content, 1).encrypt(0, sampleBytes(100, 9)); // decrypts fine
    await expect(unseal(s, [forged])).rejects.toThrow(/do not match the signed manifest/);
  });
});

describe("version history", () => {
  async function chain(n: number) {
    const author = person(), file = newId();
    const out: (SignedVersion & { m: Manifest })[] = [];
    let prev = "";
    for (let i = 1; i <= n; i++) {
      const s = await seal(sampleBytes(10, i), author, { file, number: i, prev });
      prev = await textHash(s.signed.manifest);
      out.push({ ...s.signed, m: s.m, author: { id: author.id, signPublic: b64(author.identity.signPublic) } });
    }
    return { file, author, versions: out };
  }

  it("accepts an untouched history", async () => {
    const { file, versions } = await chain(3);
    expect((await verifyHistory(file, versions)).map((m) => m.number)).toEqual([1, 2, 3]);
  });

  it("rejects swapped, missing and edited versions", async () => {
    const { file, versions: [a, b, c] } = await chain(3);
    await expect(verifyHistory(file, [b, a, c])).rejects.toThrow(IntegrityError);
    await expect(verifyHistory(file, [a, c])).rejects.toThrow(IntegrityError);
    await expect(verifyHistory(file, [b, c])).rejects.toThrow(IntegrityError);
    await expect(verifyHistory(newId(), [a, b, c])).rejects.toThrow(/different file/);
    const edited = { ...b, manifest: b.manifest.replace('"chunkCount":1', '"chunkCount":2') };
    await expect(verifyHistory(file, [a, edited, c])).rejects.toThrow(/signature/);
  });

  it("rejects a history spliced from two that were both really signed", async () => {
    const { file, author, versions: [a, b] } = await chain(2);
    const other = await seal(sampleBytes(10, 77), author, { file, number: 1 });
    await expect(verifyHistory(file, [{ ...other.signed, author: a.author }, b])).rejects.toThrow(/does not follow/);
  });

  it("rejects a manifest signed by someone other than its named author", async () => {
    const { file, versions: [a] } = await chain(1);
    const mallory = person();
    const forged = signManifest(a.m, mallory.identity);
    expect(() => verifyManifest(forged.manifest, forged.signature, a.author.signPublic, { file, author: a.m.author })).toThrow(/signature/);
    expect(() => verifyManifest(forged.manifest, forged.signature, b64(mallory.identity.signPublic), { file, author: mallory.id })).toThrow(/different author/);
  });
});

describe("grants", () => {
  it("opens for the recipient only, and only as the owner signed it", () => {
    const owner = person(), bob = person(), eve = person();
    const key = randomBytes(32), nodeId = newId();
    const base = { nodeId, keyGen: 1, ownerId: owner.id, granteeId: bob.id, role: "viewer" as const };
    const g = createGrant(owner.identity, b64(bob.identity.boxPublic), key, base);
    const body = { ...base, sealedKey: g.sealedKey }, signer = b64(owner.identity.signPublic);
    expect(openGrant(bob.identity, signer, body, g.signature)).toEqual(key);
    expect(() => openGrant(eve.identity, signer, body, g.signature)).toThrow(IntegrityError);
    expect(() => openGrant(bob.identity, signer, { ...body, role: "editor" }, g.signature)).toThrow(/not signed/);
    expect(() => openGrant(bob.identity, signer, { ...body, nodeId: newId() }, g.signature)).toThrow(/not signed/);
    // A server that knows bob's public key can seal its own key to him, but cannot sign it as the owner.
    const planted = createGrant(eve.identity, b64(bob.identity.boxPublic), randomBytes(32), base);
    expect(() => openGrant(bob.identity, signer, { ...base, sealedKey: planted.sealedKey }, planted.signature)).toThrow(/not signed/);
  });
});

describe("share links", () => {
  const payload = { name: "n", contentKey: "k", meta: { size: 1, mime: "m", mtime: 0, hash: "h" }, manifest: "{}", sharedBy: "a@b.c" };

  it("puts id and secret in the fragment and nowhere else", () => {
    const id = newId(), secret = newLinkSecret();
    const url = new URL(linkUrl("https://files.example.com", id, secret));
    expect(url.pathname + url.search).toBe("/s");
    expect(parseLinkFragment(url.hash)).toEqual({ linkId: id, secret });
    expect(() => parseLinkFragment(url.hash.slice(0, -1))).toThrow(IntegrityError);
  });

  it("needs both the secret and the password", () => {
    const id = newId(), secret = newLinkSecret(), salt = newSalt();
    const pw = (text: string) => ({ text, salt, kdf: FAST_KDF });
    const k = linkKeys(secret, id, pw("open sesame"));
    const box = sealLink(k.kek, id, payload);
    expect(openLink(linkKeys(secret, id, pw("open sesame")).kek, id, box)).toEqual(payload);
    for (const wrong of [linkKeys(secret, id), linkKeys(secret, id, pw("nope")), linkKeys(newLinkSecret(), id, pw("open sesame"))]) {
      expect(wrong.authSecret).not.toBe(k.authSecret);
      expect(() => openLink(wrong.kek, id, box)).toThrow(IntegrityError);
    }
    expect(unb64(k.authSecret)).not.toEqual(k.kek);
  });
});

describe("audit chain", () => {
  async function log(n: number): Promise<AuditRow[]> {
    const rows: AuditRow[] = [];
    let prevHash = GENESIS;
    for (let seq = 1; seq <= n; seq++) {
      const payload = JSON.stringify({ seq, action: "x" });
      const hash = await auditHash(prevHash, payload);
      rows.push({ seq, payload, prevHash, hash });
      prevHash = hash;
    }
    return rows;
  }

  it("matches the server's hash formula", async () => {
    // printf '%064d\n{"seq":1}' 0 | shasum -a 256
    expect(await auditHash(GENESIS, '{"seq":1}')).toBe("a453da8151216b5ae0a15c5377bc79da35cc4f629a9e9a3dcab70bf0b485609a");
  });

  it("detects edits, gaps, truncation and a consistent rewrite", async () => {
    const rows = await log(5);
    const head = await verifyAudit(rows, null);
    expect(head.seq).toBe(5);
    await expect(verifyAudit(rows, head)).resolves.toEqual(head);
    const edited = rows.map((r) => (r.seq === 3 ? { ...r, payload: '{"seq":3,"action":"y"}' } : r));
    await expect(verifyAudit(edited, null)).rejects.toThrow(/Event 3 was altered/);
    await expect(verifyAudit(rows.filter((r) => r.seq !== 2), null)).rejects.toThrow(/missing/);
    await expect(verifyAudit(rows.slice(0, 4), head)).rejects.toThrow(/shorter/);
    // The whole chain recomputed around a lie: only the remembered head reveals it.
    const rewritten: AuditRow[] = [];
    let prevHash = GENESIS;
    for (const r of edited) {
      const hash = await auditHash(prevHash, r.payload);
      rewritten.push({ ...r, prevHash, hash });
      prevHash = hash;
    }
    await expect(verifyAudit(rewritten, null)).resolves.toBeTruthy();
    await expect(verifyAudit(rewritten, head)).rejects.toThrow(/rewritten/);
  });
});
