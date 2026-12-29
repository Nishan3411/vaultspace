/**
 * The central claim: nothing the server receives, stores or logs contains file
 * contents, names, passwords, or keys. This test uses every feature with known
 * markers and then searches the data directory, the logs and all requests.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseRecoveryKey } from "../src/lib/crypto/keys";
import { parseLinkFragment } from "../src/lib/crypto/links";
import { signIn, ReceivedLink, unlock } from "../src/lib/vault";
import { bytesOf, FAST_KDF, fileOf, PASSWORD, sampleBytes, TestServer } from "./harness";
import { findLeaks, needles } from "./scan";

const BIN = resolve(import.meta.dirname, "../../bin/vaultspace-test");
const server = new TestServer(7361);
beforeAll(() => server.start());
afterAll(() => server.destroy());

const CONTENT = "PLAINTEXT-MARKER-the-merger-closes-on-friday";
const NEXT = "SECOND-MARKER-revised-price-is-forty-two";
const FILE = "acquisition-plan-ümlaut.txt", FOLDER = "Project Nightingale", RENAMED = "innocuous-new-title.txt";
const LINK_PASSWORD = "link-password-9431";

it("finds a planted secret in every encoding (so a clean scan means something)", () => {
  for (const [enc, n] of needles(FILE)) {
    const place = { p: Buffer.concat([Buffer.from("xx"), n, Buffer.from("yy")]) };
    expect(findLeaks({ s: FILE }, place).join(), enc).toContain(enc);
  }
  for (const pad of ["", "a", "ab"]) {
    const b64 = Buffer.from(pad + CONTENT + "tail").toString("base64url");
    expect(findLeaks({ s: CONTENT }, { p: Buffer.from(b64) })).not.toHaveLength(0);
  }
});

it("leaves no trace of plaintext or keys on the server", async () => {
  const alice = await server.user("alice@example.com"), bob = await server.user("bob@example.com");
  const folder = await alice.vault.createFolder(alice.vault.rootId, FOLDER);
  const body = `${CONTENT}\n`.repeat(40_000); // spans two chunks
  const file = await alice.vault.uploadNew(folder, fileOf(FILE, body));
  await alice.vault.uploadVersion(file, fileOf(FILE, NEXT));
  await alice.vault.share(folder, (await alice.vault.findPerson(bob.email)).person, "editor");
  expect((await bob.vault.list(folder))[0].name).toBe(FILE);
  expect(await (await bob.vault.download(file)).blob.text()).toBe(NEXT);
  expect(await (await bob.vault.download(file, 1)).blob.text()).toBe(body);
  const url = await alice.vault.createLink(file, server.origin, { days: 1, password: LINK_PASSWORD, kdf: FAST_KDF });
  const link = await ReceivedLink.open(server.client().api, new URL(url).hash, LINK_PASSWORD);
  await link.download();
  await alice.vault.rename(file, RENAMED);
  await alice.vault.revoke(folder, bob.vault.me.id);
  await alice.vault.trash(file);
  await alice.vault.restore(file);
  // An upload left unfinished keeps its encrypted resume record on the server.
  const stop = new AbortController();
  await alice.vault.uploadNew(folder, fileOf("unfinished-" + FILE, body), () => stop.abort(new Error("stop")), stop.signal).catch(() => undefined);
  expect(await alice.vault.pendingUploads()).toHaveLength(1);
  const c = server.client();
  await signIn(c.api, alice.email, PASSWORD);

  const inside = alice.vault as unknown as { accountKey: Uint8Array; identity: { signSecret: Uint8Array; boxSecret: Uint8Array }; nodeKeys: Map<string, Uint8Array> };
  const secrets: Record<string, string | Uint8Array> = {
    "file content v1": CONTENT, "file content v2": NEXT, "file name": FILE, "folder name": FOLDER, "new name": RENAMED,
    "account password": PASSWORD, "link password": LINK_PASSWORD, "link secret": parseLinkFragment(new URL(url).hash).secret,
    "recovery key": alice.recoveryKey, "recovery secret": parseRecoveryKey(alice.recoveryKey),
    "account key": inside.accountKey, "signing secret": inside.identity.signSecret.slice(0, 32), "box secret": inside.identity.boxSecret,
  };
  for (const [id, key] of inside.nodeKeys) secrets[`node key ${id}`] = key;

  const places: Record<string, Buffer> = { "server log": Buffer.from(server.log) };
  for (const f of server.files()) places[f.slice(server.dir.length)] = server.read(f);
  server.captured.forEach((r, i) => (places[`request ${i} ${r.method} ${r.url}`] = Buffer.concat([Buffer.from(`${r.method} ${r.url} ${r.headers}\n`), r.body])));

  expect(Object.keys(places).filter((p) => p.startsWith("/blobs/")).length).toBeGreaterThanOrEqual(3);
  expect(Object.keys(places)).toContain("/vaultspace.db");
  expect(server.captured.length).toBeGreaterThan(40);
  expect(server.log).toContain("/api/uploads"); // the log is really being captured
  // Control: data the server is allowed to know is found, so the search does reach these places.
  expect(findLeaks({ email: alice.email }, places).join("\n")).toMatch(/vaultspace\.db/);
  expect(findLeaks({ email: alice.email }, places).join("\n")).toMatch(/request \d+ POST/);

  expect(findLeaks(secrets, places)).toEqual([]);
});

it("keeps everything across a restart, and stops cleanly on SIGTERM", async () => {
  const u = await server.user("restart@example.com");
  const data = sampleBytes(1_500_000, 5);
  const id = await u.vault.uploadNew(u.vault.rootId, fileOf("durable.bin", data));
  expect(await server.stop()).toBe(0);
  expect(server.log).toContain("shutting down");
  await expect(u.api.session()).rejects.toThrow(/cannot be reached/);
  await server.start();
  await u.api.session(); // the session cookie is still good
  expect(await bytesOf((await u.vault.download(id)).blob)).toEqual(data);
  const c = server.client();
  await signIn(c.api, u.email, PASSWORD);
  const v = await unlock(c.api, PASSWORD, { memory: c.memory });
  expect((await v.list(v.rootId)).map((i) => i.name)).toEqual(["durable.bin"]);
  await v.audit();
});

it("backs up while running, and the copy passes verification and serves the files", async () => {
  const u = await server.user("backup@example.com");
  const id = await u.vault.uploadNew(u.vault.rootId, fileOf("precious.txt", "do not lose me"));
  const parent = mkdtempSync(join(tmpdir(), "vaultspace-backup-")), dest = join(parent, "copy");
  const env = { ...process.env, VAULTSPACE_DATA_DIR: server.dir };
  execFileSync(BIN, ["backup", dest], { env });
  const verify = () => spawnSync(BIN, ["verify"], { env: { ...env, VAULTSPACE_DATA_DIR: dest }, encoding: "utf8" });
  expect(verify()).toMatchObject({ status: 0, stdout: expect.stringContaining("no problems found") as string });

  const copy = new TestServer(7362, { VAULTSPACE_DATA_DIR: dest });
  await copy.start();
  const c = copy.client();
  await signIn(c.api, u.email, PASSWORD);
  expect(await (await (await unlock(c.api, PASSWORD, { memory: c.memory })).download(id)).blob.text()).toBe("do not lose me");
  await copy.destroy();

  const content = (await u.api.versions(id))[0].content.id;
  const blob = join(dest, "blobs", content.slice(0, 2), content, "0");
  writeFileSync(blob, Buffer.from("damaged"));
  const bad = verify();
  expect(bad.status).toBe(1);
  expect(bad.stdout).toContain(content);
  rmSync(parent, { recursive: true });
});
