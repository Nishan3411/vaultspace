/** Starts the real binary on a private data directory and gives each client its own cookie jar. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Api } from "../src/lib/api";
import type { KdfParams } from "../src/lib/crypto/keys";
import { MapMemory } from "../src/lib/memory";
import { registerAccount, type FileSource, type Vault } from "../src/lib/vault";

export const FAST_KDF: KdfParams = { alg: "argon2id13", ops: 2, memKiB: 19 * 1024 }; // the client's floor, to keep tests quick
export const PASSWORD = "correct horse battery staple";

const BIN = resolve(import.meta.dirname, "../../bin/vaultspace-test");

export interface Captured { method: string; url: string; headers: string; body: Buffer }

export class TestServer {
  private child: ChildProcess | null = null;
  readonly dir = mkdtempSync(join(tmpdir(), "vaultspace-test-"));
  readonly origin: string;
  /** Every request any client sent, exactly as handed to fetch. */
  readonly captured: Captured[] = [];
  log = "";

  constructor(readonly port: number, private readonly env: Record<string, string> = {}) {
    this.origin = `http://localhost:${port}`;
  }

  async start(): Promise<void> {
    this.child = spawn(BIN, ["serve"], {
      env: { PATH: process.env.PATH!, VAULTSPACE_ADDR: `127.0.0.1:${this.port}`, VAULTSPACE_PUBLIC_ORIGIN: this.origin, VAULTSPACE_DATA_DIR: this.dir, ...this.env } as unknown as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child.stdout!.on("data", (d: Buffer) => (this.log += d.toString()));
    this.child.stderr!.on("data", (d: Buffer) => (this.log += d.toString()));
    for (let i = 0; i < 100; i++) {
      if (this.child.exitCode !== null) throw new Error(`server exited early:\n${this.log}`);
      if (await fetch(`http://127.0.0.1:${this.port}/healthz`).then((r) => r.ok, () => false)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`server did not start:\n${this.log}`);
  }

  /** SIGTERM, then wait; returns the exit code. */
  async stop(): Promise<number | null> {
    const c = this.child;
    if (!c || c.exitCode !== null) return c?.exitCode ?? null;
    const exited = new Promise<number | null>((r) => c.once("exit", (code) => r(code)));
    c.kill("SIGTERM");
    this.child = null;
    return exited;
  }

  async destroy(): Promise<void> {
    await this.stop();
    rmSync(this.dir, { recursive: true, force: true });
  }

  client(): Client {
    return new Client(this);
  }

  async user(email: string): Promise<User> {
    const c = this.client();
    const { vault, recoveryKey } = await registerAccount(c.api, email, PASSWORD, { memory: c.memory, kdf: FAST_KDF });
    return { ...c, api: c.api, memory: c.memory, client: c, vault, recoveryKey, email };
  }

  blobPath(content: string, index: number): string {
    return join(this.dir, "blobs", content.slice(0, 2), content, String(index));
  }

  files(): string[] {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    return walk(this.dir);
  }

  read(path: string): Buffer {
    return readFileSync(path);
  }
}

export interface User { api: Api; memory: MapMemory; client: Client; vault: Vault; recoveryKey: string; email: string }

/** Rewrites an answer on its way to the client, playing a malicious server. */
export type Tamper = (url: string, res: Response) => Promise<Response> | Response;

export class Client {
  private readonly jar = new Map<string, string>();
  readonly memory = new MapMemory();
  readonly api: Api;
  tamper: Tamper | null = null;
  /** Return true to drop the connection before the request is sent. */
  drop: ((method: string, url: string) => boolean) | null = null;

  constructor(private readonly server: TestServer) {
    this.api = new Api(server.origin, (url, init) => this.fetch(url, init));
  }

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const method = init.method ?? "GET";
    if (this.drop?.(method, url)) throw new TypeError("connection dropped by test");
    const headers = new Headers(init.headers);
    if (this.jar.size) headers.set("Cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const body = init.body === undefined || init.body === null ? Buffer.alloc(0) : Buffer.from(typeof init.body === "string" ? init.body : (init.body as Uint8Array));
    this.server.captured.push({ method, url, headers: JSON.stringify([...headers]), body });
    const res = await fetch(url.replace("//localhost:", "//127.0.0.1:"), { ...init, headers });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const eq = pair.indexOf("=");
      if (/max-age=0/i.test(c) || pair.slice(eq + 1) === "") this.jar.delete(pair.slice(0, eq));
      else this.jar.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    return this.tamper ? this.tamper(url, res) : res;
  }
}

export function fileOf(name: string, data: Uint8Array<ArrayBuffer> | string): FileSource {
  return new File([data], name, { type: "text/plain", lastModified: 1_700_000_000_000 });
}

/** Repeatable pseudo-random bytes, so a failing test can be replayed. */
export function sampleBytes(n: number, seed = 1): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    out[i] = x & 255;
  }
  return out;
}

export async function bytesOf(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}
