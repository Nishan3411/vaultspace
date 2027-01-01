/** The real client library against the real server binary, over HTTP. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { ApiError, type VersionInfo } from "../src/lib/api";
import { createIdentity, fingerprint, passwordKeys, unwrapNodeKey, decryptName } from "../src/lib/crypto/keys";
import { CHUNK_SIZE, unwrapContentKey } from "../src/lib/crypto/content";
import { b64, IntegrityError, newId, randomBytes } from "../src/lib/crypto/primitives";
import type { ChunkCache } from "../src/lib/memory";
import { ContactChangedError, ReceivedLink, recoverAccount, signIn, unlock, type Vault } from "../src/lib/vault";
import { bytesOf, FAST_KDF, fileOf, PASSWORD, sampleBytes, TestServer, type Client, type User } from "./harness";

const server = new TestServer(7360);
let alice: User, bob: User, carol: User;

beforeAll(async () => {
  await server.start();
  [alice, bob, carol] = [await server.user("alice@example.com"), await server.user("bob@example.com"), await server.user("carol@example.com")];
});
afterAll(() => server.destroy());

const denied = (p: Promise<unknown>, status: number) => expect(p).rejects.toMatchObject({ name: "ApiError", status });
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

/** Runs fn while the client's answers for matching URLs are rewritten. */
async function lying<T>(c: Client, match: RegExp, edit: (body: never) => unknown, fn: () => Promise<T>): Promise<T> {
  c.tamper = async (url, res) => (match.test(url) && res.ok ? json(edit((await res.json()) as never)) : res);
  try {
    return await fn();
  } finally {
    c.tamper = null;
  }
}

async function put(v: Vault, name: string, data: Uint8Array<ArrayBuffer> | string, folder = v.rootId) {
  return v.uploadNew(folder, fileOf(name, data));
}
const text = async (v: Vault, id: string, n?: number) => (await v.download(id, n)).blob.text();
const contentOf = async (u: User, id: string, i = 0) => (await u.api.versions(id))[i].content.id;

describe("accounts", () => {
  it("signs in with the password, not without it, and unlocks locally", async () => {
    const c = server.client();
    await denied(signIn(c.api, alice.email, "wrong password"), 401);
    expect(await signIn(c.api, alice.email, PASSWORD)).toEqual({ status: "ok" });
    await expect(unlock(c.api, "wrong password", { memory: c.memory })).rejects.toThrow(/does not unlock/);
    const v = await unlock(c.api, PASSWORD, { memory: c.memory });
    expect(v.fingerprint).toBe(alice.vault.fingerprint);
  });

  it("does not reveal through salts whether an account exists", async () => {
    const c = server.client();
    const a = await c.api.authParams("nobody@example.com"), b = await c.api.authParams("nobody@example.com");
    expect(a).toEqual(b);
    expect(a.salt).toHaveLength((await c.api.authParams(alice.email)).salt.length);
  });

  it("changes the password without touching files and signs out other devices", async () => {
    const u = await server.user("changer@example.com");
    const id = await put(u.vault, "keep.txt", "still here");
    const other = server.client();
    await signIn(other.api, u.email, PASSWORD);
    await denied(u.vault.changePassword("not it", "new password 123"), 403);
    await u.vault.changePassword(PASSWORD, "new password 123");
    await denied(other.api.session(), 401);
    const c = server.client();
    await denied(signIn(c.api, u.email, PASSWORD), 401);
    await signIn(c.api, u.email, "new password 123");
    expect(await text(await unlock(c.api, "new password 123", { memory: c.memory }), id)).toBe("still here");
  });

  it("recovers with the recovery key only, and that key works once", async () => {
    const u = await server.user("forgetful@example.com");
    const id = await put(u.vault, "memo.txt", "recovered");
    const c = server.client();
    await denied(recoverAccount(c.api, u.email, bob.recoveryKey, "brand new pass", FAST_KDF), 401);
    const { recoveryKey } = await recoverAccount(c.api, u.email, u.recoveryKey, "brand new pass", FAST_KDF);
    expect(recoveryKey).not.toBe(u.recoveryKey);
    await denied(u.api.session(), 401);
    await denied(recoverAccount(c.api, u.email, u.recoveryKey, "again", FAST_KDF), 401);
    await signIn(c.api, u.email, "brand new pass");
    expect(await text(await unlock(c.api, "brand new pass", { memory: c.memory }), id)).toBe("recovered");
  });

  it("checks a recovery key without using it up", async () => {
    const u = await server.user("checks-key@example.com"), other = await server.user("other-key@example.com");
    await u.vault.checkRecoveryKey(u.recoveryKey.toLowerCase());
    await u.vault.checkRecoveryKey(u.recoveryKey);
    await denied(u.vault.checkRecoveryKey(other.recoveryKey), 401);
    await recoverAccount(u.api, u.email, u.recoveryKey, "the key still works after checks", FAST_KDF);
  });

  it("revokes a single device", async () => {
    const c = server.client();
    await signIn(c.api, carol.email, PASSWORD);
    const mine = (await c.api.session()).sessionId;
    expect((await carol.api.devices()).map((d) => d.id)).toContain(mine);
    await carol.api.revokeDevice(mine);
    await denied(c.api.session(), 401);
    await carol.api.session();
  });
});

describe("files and folders", () => {
  it("round-trips a multi-chunk file byte for byte", async () => {
    const data = sampleBytes(3 * CHUNK_SIZE + 12_345, 7);
    const id = await put(alice.vault, "Résumé final (3).bin", data);
    const back = await alice.vault.download(id);
    expect(back.name).toBe("Résumé final (3).bin");
    expect(await bytesOf(back.blob)).toEqual(data);
    const r = await alice.vault.verifyFile(id);
    expect(r).toMatchObject({ versions: 1, chunks: 4, bytes: data.length });
  });

  it("renames, moves, trashes and restores", async () => {
    const v = alice.vault;
    const a = await v.createFolder(v.rootId, "A"), b = await v.createFolder(a, "B");
    const f = await put(v, "x.txt", "x", b);
    await v.rename(f, "y.txt");
    await v.move(f, a);
    expect((await v.list(a)).map((i) => i.name)).toEqual(["B", "y.txt"]);
    await denied(v.move(a, b), 400); // into its own child
    await v.trash(f);
    await v.trash(a);
    expect((await v.trashList()).map((i) => i.name).sort()).toEqual(["A", "y.txt"]);
    expect(await v.restore(f)).toBe("top folder"); // its folder is still in the trash
    expect(await text(v, f)).toBe("x");
    expect(await v.restore(a)).toBe("in place");
    const blob = server.blobPath(await contentOf(alice, f), 0);
    expect(server.files()).toContain(blob);
    await denied(v.purge(f), 409);
    await v.trash(f);
    await v.purge(f);
    await denied(alice.api.node(f), 404);
    expect(server.files()).not.toContain(blob);
  });

  it("rejects names that would be unsafe on disk", async () => {
    for (const n of ["", "  ", "a/b", "a\\b", "..", "a\u0000b"]) await expect(alice.vault.createFolder(alice.vault.rootId, n)).rejects.toThrow();
  });

  it("keeps versions and restores an old one as a new one", async () => {
    const v = alice.vault;
    const id = await put(v, "notes.txt", "one");
    await v.uploadVersion(id, fileOf("notes.txt", "two"));
    await v.restoreVersion(id, 1);
    expect(await text(v, id)).toBe("one");
    expect(await text(v, id, 2)).toBe("two");
    expect((await v.versions(id)).map((x) => [x.number, x.restoredFrom])).toEqual([[3, 1], [2, null], [1, null]]);
    expect(await v.verifyFile(id)).toMatchObject({ versions: 3, chunks: 2 });
  });
});

describe("the index of a drive", () => {
  it("lists everything with its place, versions, space and readers, and nothing of anyone else", async () => {
    const dora = await server.user("dora@example.com"), emil = await server.user("emil@example.com");
    const v = dora.vault;
    const outer = await v.createFolder(v.rootId, "House"), inner = await v.createFolder(outer, "Papers");
    const file = await put(v, "deed.txt", "first", inner);
    await v.uploadVersion(file, fileOf("deed.txt", "second, longer"));
    const gone = await v.createFolder(v.rootId, "Old");
    const below = await put(v, "below.txt", "x", gone);
    await v.trash(gone);
    await v.share(outer, (await v.findPerson(emil.email)).person, "editor");
    const all = await v.index(), at = (id: string) => all.find((i) => i.id === id)!;
    expect(all.map((i) => i.name).sort()).toEqual(["House", "Old", "Papers", "below.txt", "deed.txt"]);
    expect(at(file)).toMatchObject({ kind: "file", size: 14, version: 2, versions: 2, storedBytes: 5 + 14 + 2 * 40, trashed: false });
    expect(at(file).path.map((p) => p.name)).toEqual(["My files", "House", "Papers"]);
    expect(at(outer).grants).toMatchObject([{ user: { email: emil.email }, role: "editor", known: "seen" }]);
    // Sharing a folder opens what is in it, and the strongest right on the way down counts.
    expect(at(outer).readers).toMatchObject([{ user: { email: emil.email }, role: "editor", via: null }]);
    expect(at(file).grants).toEqual([]);
    expect(at(file).readers).toMatchObject([{ user: { email: emil.email }, role: "editor", via: { id: outer, name: "House" } }]);
    await v.share(file, (await v.findPerson(emil.email)).person, "viewer");
    expect((await v.index()).find((i) => i.id === file)!.readers).toMatchObject([{ role: "editor", via: { name: "House" } }]);
    expect(at(below).readers).toEqual([]);
    expect(at(below)).toMatchObject({ trashed: true, trashedAt: null });
    expect(await emil.vault.index()).toEqual([]);
    // A second unlock starts without any keys and gets the same list.
    expect((await (await unlock(dora.api, PASSWORD, { memory: dora.memory })).index()).map((i) => i.name)).toEqual(all.map((i) => i.name));
  });

  it("marks what the server altered and flags a changed public key", async () => {
    const fay = await server.user("fay@example.com"), gus = await server.user("gus@example.com");
    const a = await put(fay.vault, "a.txt", "a"), b = await put(fay.vault, "b.txt", "b");
    await fay.vault.share(a, (await fay.vault.findPerson(gus.email)).person, "viewer");
    type Answer = { nodes: { id: string; encName: string; grants: { user: { boxPublic: string } }[] }[] };
    const swap = (body: Answer) => {
      const [x, y] = [body.nodes.find((n) => n.id === a)!, body.nodes.find((n) => n.id === b)!];
      [x.encName, y.encName] = [y.encName, x.encName];
      x.grants[0].user.boxPublic = b64(randomBytes(32));
      return body;
    };
    const seen = await lying(fay.client, /\/api\/index$/, swap, () => fay.vault.index());
    expect(seen.map((i) => !!i.problem)).toEqual([true, true]);
    expect(seen.find((i) => i.id === a)!.grants[0].known).toBe("changed");
    // Items that hang below each other in a circle are left out instead of looping for ever.
    const loop = (body: { nodes: { id: string; parentId: string }[] }) => ({ nodes: body.nodes.map((n) => (n.id === a ? { ...n, parentId: b } : n.id === b ? { ...n, parentId: a } : n)) });
    expect(await lying(fay.client, /\/api\/index$/, loop as never, () => fay.vault.index())).toEqual([]);
  });

  it("keeps pinned items and saved filters in the encrypted state, next to the contacts", async () => {
    const { vault: v, api, memory } = bob;
    const before = v.contacts().length;
    await v.setPin("one", true);
    await v.setPin("two", true);
    await v.setPin("one", false);
    await v.saveView({ name: "Big ones", query: "min=1000000" });
    const again = await unlock(api, PASSWORD, { memory });
    expect(again.pins()).toEqual(["two"]);
    expect(again.views()).toEqual([{ name: "Big ones", query: "min=1000000" }]);
    expect(again.contacts()).toHaveLength(before);
    await again.dropView("Big ones");
    expect(again.views()).toEqual([]);
    expect(JSON.stringify(server.captured.filter((c) => c.url.endsWith("/state")).map((c) => c.body.toString()))).not.toContain("Big ones");
  });
});

describe("resuming", () => {
  const data = sampleBytes(5 * CHUNK_SIZE + 9, 3);

  async function interrupted(name: string, afterChunks: number): Promise<string> {
    let sent = 0;
    const stop = new AbortController();
    alice.client.drop = (m) => {
      if (m === "PUT" && ++sent > afterChunks) stop.abort(new Error("interrupted"));
      return false;
    };
    await expect(alice.vault.uploadNew(alice.vault.rootId, fileOf(name, data), undefined, stop.signal)).rejects.toThrow();
    alice.client.drop = null;
    return (await alice.vault.pendingUploads()).find((u) => u.name === name)!.id;
  }

  it("continues an upload from another device and sends only what is missing", async () => {
    const id = await interrupted("big.bin", 3);
    const c = server.client();
    await signIn(c.api, alice.email, PASSWORD);
    const v = await unlock(c.api, PASSWORD, { memory: c.memory });
    const p = (await v.pendingUploads()).find((u) => u.id === id)!;
    expect(p).toMatchObject({ name: "big.bin", total: 6 });
    expect(p.done).toBeGreaterThan(0);
    const before = server.captured.length;
    const file = await v.resumeUpload(id, fileOf("whatever.bin", data));
    expect(server.captured.slice(before).filter((r) => r.method === "PUT")).toHaveLength(6 - p.done);
    expect(await bytesOf((await v.download(file)).blob)).toEqual(data);
  });

  it("replaces chunks that no longer match when the file changed in between", async () => {
    const id = await interrupted("edited.bin", 4);
    const changed = data.slice();
    changed[5] ^= 0xff;
    const file = await alice.vault.resumeUpload(id, fileOf("edited.bin", changed));
    expect(await bytesOf((await alice.vault.download(file)).blob)).toEqual(changed);
    const again = await interrupted("other.bin", 2);
    await expect(alice.vault.resumeUpload(again, fileOf("other.bin", "short"))).rejects.toThrow(/not the same file/);
    await alice.vault.discardUpload(again);
    expect((await alice.vault.pendingUploads()).map((u) => u.id)).not.toContain(again);
  });

  it("rides out dropped connections by itself", async () => {
    let n = 0;
    alice.client.drop = (_m, url) => /chunks/.test(url) && ++n % 3 === 0;
    const id = await put(alice.vault, "flaky.bin", data);
    const back = await alice.vault.download(id);
    alice.client.drop = null;
    expect(n).toBeGreaterThan(12);
    expect(await bytesOf(back.blob)).toEqual(data);
  });

  it("continues an interrupted download from the encrypted cache", async () => {
    const store = new Map<string, Uint8Array<ArrayBuffer>>();
    const cache: ChunkCache = {
      get: async (c, i) => store.get(`${c}:${i}`) ?? null,
      put: async (c, i, b) => void store.set(`${c}:${i}`, b),
      drop: async () => store.clear(),
    };
    const id = await put(alice.vault, "down.bin", data);
    const c = server.client();
    await signIn(c.api, alice.email, PASSWORD);
    const v = await unlock(c.api, PASSWORD, { memory: c.memory, cache });
    const stop = new AbortController();
    await expect(v.download(id, undefined, (done) => { if (done === 2) stop.abort(new Error("interrupted")); }, stop.signal)).rejects.toThrow();
    const have = store.size;
    expect(have).toBeGreaterThanOrEqual(2);
    for (const b of store.values()) expect(Buffer.from(data).includes(Buffer.from(b.subarray(24, 88)))).toBe(false);
    const before = server.captured.length;
    expect(await bytesOf((await v.download(id)).blob)).toEqual(data);
    expect(server.captured.slice(before).filter((r) => /chunks/.test(r.url))).toHaveLength(6 - have);
    expect(store.size).toBe(0);
  });
});

describe("tampering on the server's disk fails closed", () => {
  const data = sampleBytes(2 * CHUNK_SIZE + 100, 11);
  const setup = async () => {
    const id = await put(alice.vault, `t-${newId()}.bin`, data);
    const content = await contentOf(alice, id);
    const paths = [0, 1, 2].map((i) => server.blobPath(content, i));
    return { id, paths, chunks: paths.map((p) => server.read(p)) };
  };
  const refused = (id: string) => expect(alice.vault.download(id)).rejects.toThrow(IntegrityError);

  it("one flipped bit", async () => {
    const { id, paths, chunks } = await setup();
    const bad = Buffer.from(chunks[1]);
    bad[500_000] ^= 1;
    writeFileSync(paths[1], bad);
    await refused(id);
    await expect(alice.vault.verifyFile(id)).rejects.toThrow(IntegrityError);
    writeFileSync(paths[1], chunks[1]);
    expect(await bytesOf((await alice.vault.download(id)).blob)).toEqual(data);
  });

  it("two chunks exchanged", async () => {
    const { id, paths, chunks } = await setup();
    writeFileSync(paths[0], chunks[1]);
    writeFileSync(paths[1], chunks[0]);
    await refused(id);
  });

  it("a shortened chunk", async () => {
    const { id, paths, chunks } = await setup();
    writeFileSync(paths[2], chunks[2].subarray(0, 60));
    await refused(id);
  });

  it("the last chunk replaced by an earlier one", async () => {
    const { id, paths, chunks } = await setup();
    writeFileSync(paths[2], chunks[1]);
    await refused(id);
  });

  it("a chunk of an older version in place of the current one", async () => {
    const id = await put(alice.vault, "swap.txt", "old text");
    await alice.vault.uploadVersion(id, fileOf("swap.txt", "new text"));
    const [v1, v2] = (await alice.api.versions(id)).map((v) => server.blobPath(v.content.id, 0));
    writeFileSync(v2, server.read(v1));
    await refused(id);
  });
});

describe("a server that lies fails closed", () => {
  it("dropping the last chunk and editing the counts to match", async () => {
    const id = await put(alice.vault, "cut.bin", sampleBytes(2 * CHUNK_SIZE));
    type V = { versions: VersionInfo[] };
    await expect(lying(alice.client, /versions$/, (b: V) => {
      const v = b.versions[0];
      v.content.chunkCount = 1;
      v.manifest = v.manifest.replace('"chunkCount":2', '"chunkCount":1');
      return b;
    }, () => alice.vault.download(id))).rejects.toThrow(/signature/);
  });

  it("serving version 1 as if it were the newest", async () => {
    const id = await put(alice.vault, "roll.txt", "v1");
    await alice.vault.uploadVersion(id, fileOf("roll.txt", "v2"));
    type V = { versions: VersionInfo[] };
    await expect(lying(alice.client, /versions$/, (b: V) => ({ versions: b.versions.slice(0, 1) }), () => alice.vault.download(id))).rejects.toThrow(/hiding or replacing version 2/);
    await expect(lying(alice.client, /versions$/, (b: V) => ({ versions: [b.versions[0], { ...b.versions[0], number: 2 }] }), () => alice.vault.download(id))).rejects.toThrow(/out of order/);
    // The right manifest with the other version's content behind it.
    await expect(lying(alice.client, /versions$/, (b: V) => ({ versions: [b.versions[0], { ...b.versions[1], content: b.versions[0].content }] }), () => alice.vault.download(id))).rejects.toThrow(/swapped/);
    expect(await text(alice.vault, id)).toBe("v2");
  });

  it("exchanging the names or places of two items", async () => {
    const f = await alice.vault.createFolder(alice.vault.rootId, "Lies");
    const a = await put(alice.vault, "a.txt", "a", f);
    await put(alice.vault, "b.txt", "b", f);
    type C = { children: { id: string; encName: string; wrappedKey: string }[] };
    const items = await lying(alice.client, /children$/, (b: C) => {
      const [x, y] = b.children;
      [x.encName, y.encName] = [y.encName, x.encName];
      return b;
    }, () => alice.vault.list(f));
    expect(items.every((i) => i.problem)).toBe(true);
    const honest = (await alice.vault.list(f)).find((i) => i.id === a)!;
    expect([honest.name, honest.problem]).toEqual(["a.txt", undefined]);
  });

  it("substituting public keys: at first contact visible in the fingerprint, later refused", async () => {
    const dan = await server.user("dan@example.com");
    const evil = createIdentity(randomBytes(32), dan.vault.me.id).identity;
    const swap = (p: object) => ({ ...p, boxPublic: b64(evil.boxPublic) });
    const real = await alice.vault.findPerson(dan.email);
    expect(real.fingerprint).toBe(dan.vault.fingerprint);
    await expect(lying(alice.client, /lookup/, swap, () => alice.vault.findPerson(dan.email))).rejects.toThrow(ContactChangedError);
    const fooled = await lying(carol.client, /lookup/, swap, () => carol.vault.findPerson(dan.email));
    expect(fooled.fingerprint).not.toBe(dan.vault.fingerprint);
    await expect(carol.vault.findPerson(dan.email)).rejects.toThrow(ContactChangedError); // the truth now looks like a change
    await carol.vault.forgetContact(dan.email);
    expect((await carol.vault.findPerson(dan.email)).fingerprint).toBe(dan.vault.fingerprint);
  });

  it("publishing false keys for myself", async () => {
    const c = server.client();
    await signIn(c.api, alice.email, PASSWORD);
    await expect(lying(c, /api\/session$/, (s: object) => ({ ...s, boxPublic: b64(randomBytes(32)) }), () => unlock(c.api, PASSWORD, { memory: c.memory }))).rejects.toThrow(/not yours/);
  });

  it("weakening the password hash to harvest the login secret", async () => {
    const c = server.client();
    await expect(lying(c, /auth\/params$/, (p: object) => ({ ...p, kdf: { alg: "argon2id13", ops: 1, memKiB: 8 } }), () => signIn(c.api, alice.email, PASSWORD))).rejects.toThrow(/unsafe/);
  });

  it("rewriting the audit log", async () => {
    const { head } = await alice.vault.audit();
    expect(head.seq).toBeGreaterThan(5);
    type A = { events: { payload: string }[]; more: boolean };
    await expect(lying(alice.client, /api\/audit/, (b: A) => {
      b.events[2].payload = b.events[2].payload.replace("127.0.0.1", "10.9.9.9");
      return b;
    }, () => alice.vault.audit())).rejects.toThrow(/Event 3 was altered/);
    await expect(lying(alice.client, /api\/audit/, (b: A) => ({ ...b, events: b.events.slice(0, 3) }), () => alice.vault.audit())).rejects.toThrow(/shorter/);
    await alice.vault.audit();
  });
});

describe("sharing with people", () => {
  it("gives a viewer read access to everything in a folder and nothing else", async () => {
    const folder = await alice.vault.createFolder(alice.vault.rootId, "Trip"), inner = await alice.vault.createFolder(folder, "Tickets");
    const file = await put(alice.vault, "train.txt", "seat 14A", inner);
    const secret = await put(alice.vault, "private.txt", "not for bob");
    const { person, fingerprint: fp } = await alice.vault.findPerson(bob.email);
    expect(fp).toBe(fingerprint(bob.vault.me));
    await alice.vault.share(folder, person, "viewer");
    const seen = await bob.vault.shared();
    expect(seen.find((i) => i.id === folder)).toMatchObject({ name: "Trip", sharedBy: alice.email, role: "viewer" });
    expect((await bob.vault.list(inner)).map((i) => i.name)).toEqual(["train.txt"]);
    expect(await text(bob.vault, file)).toBe("seat 14A");
    await denied(bob.api.node(secret), 404);
    await denied(bob.api.node(alice.vault.rootId), 404);
    await denied(bob.vault.uploadVersion(file, fileOf("train.txt", "seat 1")), 403);
    await denied(bob.vault.rename(file, "bus.txt"), 403);
    await denied(carol.api.node(file), 404);
    // The guest is not told where the folder sits in the owner's drive.
    expect((await bob.api.node(folder)).path).toHaveLength(1);
    expect(JSON.stringify(await bob.api.node(file))).not.toContain(alice.vault.rootId);
  });

  it("lets an editor add and change files, attributed to them", async () => {
    const folder = await alice.vault.createFolder(alice.vault.rootId, "Project");
    const file = await put(alice.vault, "plan.txt", "draft", folder);
    await alice.vault.share(folder, (await alice.vault.findPerson(bob.email)).person, "editor");
    await bob.vault.uploadVersion(file, fileOf("plan.txt", "bob's edit"));
    const added = await put(bob.vault, "from-bob.txt", "hi", folder);
    expect(await text(alice.vault, added)).toBe("hi");
    expect((await alice.vault.versions(file))[0]).toMatchObject({ number: 2, author: bob.email });
    await denied(bob.vault.trash(folder), 403); // the shared item itself stays the owner's
    await bob.vault.trash(added);
    await denied(bob.api.grants(folder), 403);
  });

  it("re-signs instead of overwriting when two people save at once", async () => {
    const file = await put(alice.vault, "race.txt", "0");
    await alice.vault.share(file, (await alice.vault.findPerson(bob.email)).person, "editor");
    await Promise.all([alice.vault.uploadVersion(file, fileOf("race.txt", "alice")), bob.vault.uploadVersion(file, fileOf("race.txt", "bob"))]);
    const all = await alice.vault.versions(file);
    expect(all.map((v) => v.number)).toEqual([3, 2, 1]);
    expect(new Set([await text(alice.vault, file, 2), await text(alice.vault, file, 3)])).toEqual(new Set(["alice", "bob"]));
  });

  it("on revocation cuts access at once and makes kept keys useless for anything new", async () => {
    const folder = await alice.vault.createFolder(alice.vault.rootId, "Board");
    const file = await put(alice.vault, "minutes.txt", "january", folder);
    for (const u of [bob, carol]) await alice.vault.share(folder, (await alice.vault.findPerson(u.email)).person, "viewer");
    await bob.vault.list(folder);
    // Bob keeps the keys he legitimately had.
    const kept = (bob.vault as unknown as { nodeKeys: Map<string, Uint8Array> }).nodeKeys;
    const folderKey = kept.get(folder)!.slice(), fileKey = kept.get(file)!.slice();
    const oldCiphertext = await bob.api.node(file);

    await alice.vault.revoke(folder, bob.vault.me.id);
    await denied(bob.api.node(folder), 404);
    await denied(bob.vault.download(file), 404);
    expect((await bob.vault.shared()).map((i) => i.id)).not.toContain(folder);
    expect(await text(carol.vault, file)).toBe("january"); // others keep working

    await alice.vault.uploadVersion(file, fileOf("minutes.txt", "february"));
    // Even if the server handed Bob all current ciphertext, his old keys do not open it.
    const now = (await alice.api.node(file)).node;
    expect(() => unwrapNodeKey(folderKey, now.wrappedKey, file, folder)).toThrow(IntegrityError);
    expect(() => decryptName(fileKey, now.encName, file, "file")).toThrow(IntegrityError);
    expect(() => unwrapContentKey(fileKey, now.current!.content.wrappedKey, file, now.current!.content.id)).toThrow(IntegrityError);
    // What revocation cannot do: the key of a version he could already read still works on a kept copy.
    const v1 = oldCiphertext.node.current!.content;
    expect(unwrapContentKey(fileKey, v1.wrappedKey, file, v1.id)).toHaveLength(32);
  });

  it("rotates keys when an item leaves a shared folder", async () => {
    const folder = await alice.vault.createFolder(alice.vault.rootId, "Shared box");
    const file = await put(alice.vault, "leaving.txt", "bye", folder);
    await alice.vault.share(folder, (await alice.vault.findPerson(bob.email)).person, "viewer");
    const before = (await alice.api.node(file)).node.keyGen;
    await alice.vault.move(file, alice.vault.rootId);
    const { node } = await alice.api.node(file);
    expect(node).toMatchObject({ keyGen: before + 1, rotationDue: false });
    await denied(bob.api.node(file), 404);
    expect(await text(alice.vault, file)).toBe("bye");
  });

  it("lets a guest leave", async () => {
    const f = await put(alice.vault, "leave.txt", "x");
    await alice.vault.share(f, (await alice.vault.findPerson(carol.email)).person, "viewer");
    await carol.vault.leave(f);
    await denied(carol.api.node(f), 404);
    expect((await alice.api.node(f)).node.rotationDue).toBe(true);
  });
});

describe("share links", () => {
  const visit = () => server.client().api;
  const frag = (url: string) => new URL(url).hash;

  it("opens without an account and shows one pinned version", async () => {
    const id = await put(alice.vault, "flyer.txt", "come along");
    const url = await alice.vault.createLink(id, server.origin, { days: 7 });
    await alice.vault.uploadVersion(id, fileOf("flyer.txt", "secret second draft"));
    const l = await ReceivedLink.open(visit(), frag(url));
    expect(l.payload).toMatchObject({ name: "flyer.txt", sharedBy: alice.email });
    expect(await (await l.download()).text()).toBe("come along");
    const listed = (await alice.vault.links(server.origin)).find((x) => x.nodeId === id)!;
    expect(listed).toMatchObject({ url, downloads: 1, state: "active", name: "flyer.txt" });
  });

  it("enforces password, download limit, revocation and expiry", async () => {
    const id = await put(alice.vault, "limited.txt", "twice only");
    const url = await alice.vault.createLink(id, server.origin, { days: 1, password: "hunter2", maxDownloads: 2, kdf: FAST_KDF });
    const f = frag(url);
    expect(await ReceivedLink.info(visit(), f)).toEqual({ needsPassword: true });
    await denied(ReceivedLink.open(visit(), f, "wrong"), 403);
    await denied(ReceivedLink.open(visit(), f.slice(0, -2) + (f.at(-2) === "A" ? "B" : "A") + f.at(-1), "hunter2"), 403);
    const l = await ReceivedLink.open(visit(), f, "hunter2");
    expect(l.downloadsLeft).toBe(2);
    // Both at once, plus one too many: exactly two may win.
    const results = await Promise.allSettled([l.download(), l.download(), l.download()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    await denied(ReceivedLink.open(visit(), f, "hunter2"), 410);

    const second = await alice.vault.createLink(id, server.origin, { days: 1 });
    const open = await ReceivedLink.open(visit(), frag(second));
    const { ticket } = await visit().linkDownload(second.split("#")[1].slice(0, 36), (open as unknown as { authSecret: string }).authSecret);
    await alice.api.revokeLink(second.split("#")[1].slice(0, 36));
    await denied(open.download(), 410);
    await denied(visit().linkChunk(second.split("#")[1].slice(0, 36), 0, ticket), 410);

    const brief = await alice.vault.createLink(id, server.origin, { days: 1.5 / 86_400 });
    await ReceivedLink.open(visit(), frag(brief));
    await new Promise((r) => setTimeout(r, 1700));
    await denied(ReceivedLink.open(visit(), frag(brief)), 410);
    await denied(alice.vault.createLink(id, server.origin, { days: 365 }), 400);
  });

  it("goes dark while the file is in the trash", async () => {
    const id = await put(alice.vault, "gone.txt", "x");
    const url = await alice.vault.createLink(id, server.origin, { days: 1 });
    await alice.vault.trash(id);
    await denied(ReceivedLink.open(visit(), frag(url)), 410);
  });

  it("limits password guessing and shows it to the owner", async () => {
    const id = await put(alice.vault, "guess.txt", "x");
    const linkId = (await alice.vault.createLink(id, server.origin, { days: 1, password: "pw", kdf: FAST_KDF })).split("#")[1].slice(0, 36);
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push(await visit().linkOpen(linkId, b64(randomBytes(32))).catch((e: ApiError) => e.status));
    expect(codes.slice(0, 10)).toEqual(Array(10).fill(403));
    expect(codes.slice(10)).toEqual([429, 429]);
    const failures = (await alice.vault.audit()).rows.map((r) => JSON.parse(r.payload) as Record<string, unknown>).filter((e) => e.action === "link.open" && e.target === id);
    expect(failures).toHaveLength(10); // one per guess that was checked, none for the ones turned away
    expect(failures[0]).toMatchObject({ outcome: "failure", actor: `link:${linkId}`, target: id });
  });
});

it("sends the server only a derived secret at sign-in", async () => {
  const s = await alice.api.session();
  const k = passwordKeys(PASSWORD, s.salt, s.kdf);
  const c = server.client();
  const from = server.captured.length;
  await signIn(c.api, alice.email, PASSWORD);
  const sent = server.captured.slice(from).map((r) => r.body.toString()).join("\n");
  expect(sent).toContain(k.authSecret);
  expect(sent).not.toContain(b64(k.kek));
  expect(sent).not.toContain(PASSWORD);
});
