/**
 * What encryption costs. Runs the client library under Node against the real
 * server on the loopback interface, so there is no network in these numbers.
 */
import { randomFillSync } from "node:crypto";
import { cpus, loadavg, totalmem } from "node:os";
import { afterAll, beforeAll, expect, it } from "vitest";
import { CHUNK_SIZE, chunkCount, ChunkCipher, newContentKey } from "../src/lib/crypto/content";
import { DEFAULT_KDF, newSalt, passwordKeys } from "../src/lib/crypto/keys";
import { newId, ready } from "../src/lib/crypto/primitives";
import { fileOf, PASSWORD, TestServer, type User } from "../test/harness";

const MB = 1024 * 1024, SIZE = 64 * MB, RUNS = 5;
const server = new TestServer(7364);
let user: User;
const rows: [string, string][] = [];
const random = (n: number) => randomFillSync(new Uint8Array(n));

async function times(n: number, fn: (i: number) => unknown): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await fn(i);
    out.push(performance.now() - t);
  }
  return out.sort((a, b) => a - b);
}
const report = (name: string, ms: number[], bytes = 0) => {
  const show = bytes ? (v: number) => `${(bytes / MB / (v / 1000)).toFixed(0)} MiB/s` : (v: number) => `${v.toFixed(0)} ms`;
  rows.push([name, `median ${show(ms[ms.length >> 1])}, slowest ${show(ms.at(-1)!)}, n=${ms.length}`]);
};

beforeAll(async () => {
  await ready();
  await server.start();
  user = await server.user("bench@example.com");
});
afterAll(async () => {
  await server.destroy();
  console.log(`\n${cpus()[0].model}, ${cpus().length} cores, ${totalmem() / 1024 ** 3} GiB, Node ${process.version}, load average ${loadavg()[0].toFixed(1)}`);
  for (const [k, v] of rows) console.log(`${k.padEnd(46)} ${v}`);
});

it("password stretching with the default cost", async () => {
  const salt = newSalt();
  report("Argon2id, 3 passes, 64 MiB", await times(RUNS, () => passwordKeys(PASSWORD, salt, DEFAULT_KDF)));
});

it("chunk encryption alone", async () => {
  const data = random(SIZE), n = chunkCount(SIZE), cipher = new ChunkCipher(newContentKey(), newId(), newId(), n);
  const boxes: Uint8Array[] = [];
  report("Encrypt 64 MiB in memory", await times(RUNS, () => { for (let i = 0; i < n; i++) boxes[i] = cipher.encrypt(i, data.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)); }), SIZE);
  report("Decrypt 64 MiB in memory", await times(RUNS, () => { for (let i = 0; i < n; i++) cipher.decrypt(i, boxes[i]); }), SIZE);
});

it("whole files through the server", async () => {
  const files = Array.from({ length: RUNS }, () => random(SIZE)), ids: string[] = [];
  report("Encrypt, upload and commit a 64 MiB file", await times(RUNS, async (i) => { ids[i] = await user.vault.uploadNew(user.vault.rootId, fileOf(`f${i}`, files[i])); }), SIZE);
  report("Download, verify and decrypt a 64 MiB file", await times(RUNS, async (i) => { expect((await user.vault.download(ids[i])).blob.size).toBe(SIZE); }), SIZE);
});

it("small files", async () => {
  report("Upload one 1 KiB file", await times(50, (i) => user.vault.uploadNew(user.vault.rootId, fileOf(`s${i}`, random(1024)))));
  report("List and decrypt a folder of 55 names", await times(20, () => user.vault.list(user.vault.rootId)));
});
