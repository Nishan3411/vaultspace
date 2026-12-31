/**
 * The production binary with the embedded UI, behind a recording proxy. The
 * proxy sees exactly what a server operator would: every byte browsers send.
 */
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const PASSWORD = "seven quiet otters rowing";
const BIN = process.env.VAULTSPACE_BIN ?? resolve(import.meta.dirname, "../../bin/vaultspace");

export class World {
  readonly dir = mkdtempSync(join(tmpdir(), "vaultspace-e2e-"));
  readonly origin: string;
  readonly captured: { line: string; body: Buffer }[] = [];
  /** Console errors, including anything the Content-Security-Policy blocked. */
  readonly complaints: string[] = [];
  log = "";
  /** When set, requests matching it are held for this long, so a test can act mid-transfer. */
  slow: { match: RegExp; ms: number } | null = null;
  private child!: ChildProcess;
  private proxy!: http.Server;

  constructor(private readonly port: number) {
    this.origin = `http://localhost:${port}`;
  }

  async start(): Promise<void> {
    const upstream = this.port + 1;
    this.child = spawn(BIN, [], {
      env: { ...process.env, VAULTSPACE_ADDR: `127.0.0.1:${upstream}`, VAULTSPACE_PUBLIC_ORIGIN: this.origin, VAULTSPACE_DATA_DIR: this.dir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const s of [this.child.stdout!, this.child.stderr!]) s.on("data", (d: Buffer) => (this.log += d.toString()));
    this.proxy = http.createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (d: Buffer) => parts.push(d));
      req.on("end", () => {
        const body = Buffer.concat(parts);
        this.captured.push({ line: `${req.method} ${req.url}\n${req.rawHeaders.join("\n")}`, body });
        const go = () => {
          if (res.destroyed) return; // the browser cancelled while the request was held
          const up = http.request({ host: "127.0.0.1", port: upstream, method: req.method, path: req.url, headers: req.headers }, (r) => {
            res.writeHead(r.statusCode!, r.headers);
            r.pipe(res);
          });
          up.on("error", () => res.destroy());
          up.end(body);
        };
        if (this.slow?.match.test(`${req.method} ${req.url}`)) setTimeout(go, this.slow.ms);
        else go();
      });
    });
    await new Promise<void>((r) => this.proxy.listen(this.port, "127.0.0.1", r));
    await expect.poll(() => fetch(`http://127.0.0.1:${upstream}/healthz`).then((r) => r.status, () => 0), { message: "server starts" }).toBe(200);
  }

  async stop(): Promise<void> {
    this.proxy.closeAllConnections();
    this.proxy.close();
    const gone = new Promise((r) => this.child.once("exit", r));
    this.child.kill("SIGTERM");
    await gone;
    rmSync(this.dir, { recursive: true, force: true });
  }

  chunksSent(): number {
    return this.captured.filter((c) => /^PUT \/api\/uploads\/[^/]+\/chunks\//.test(c.line)).length;
  }

  files(): string[] {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    return walk(this.dir);
  }

  blobs(): string[] {
    return this.files().filter((f) => f.includes("/blobs/"));
  }

  /** Everything the server side has: disk, log and wire. */
  places(): Record<string, Buffer> {
    const out: Record<string, Buffer> = { "server log": Buffer.from(this.log) };
    for (const f of this.files()) out[f.slice(this.dir.length)] = readFileSync(f);
    this.captured.forEach((c, i) => (out[`request ${i} ${c.line.split("\n")[0]}`] = Buffer.concat([Buffer.from(c.line + "\n"), c.body])));
    return out;
  }

  async visit(browser: Browser): Promise<{ page: Page; context: BrowserContext }> {
    const context = await browser.newContext({ baseURL: this.origin });
    const page = await context.newPage();
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) this.complaints.push(m.text()); });
    page.on("pageerror", (e) => this.complaints.push(String(e)));
    return { page, context };
  }

  async register(browser: Browser, email: string): Promise<{ page: Page; context: BrowserContext; recoveryKey: string }> {
    const { page, context } = await this.visit(browser);
    await page.goto("/register");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Password again").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    const recoveryKey = (await page.getByTestId("recovery-key").innerText()).replace(/\s/g, "");
    await expect(page.getByRole("button", { name: "Open my vault" })).toBeDisabled();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Open my vault" }).click();
    await expect(page).toHaveURL(/\/home$/);
    await go(page, "Files");
    return { page, context, recoveryKey };
  }
}

export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Follows a link of the main menu, which is behind a button on small screens. */
export async function go(page: Page, name: string): Promise<void> {
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
}

/** The name of a file in a list. */
export const listed = (page: Page, name: string) => page.getByRole("table").getByRole("link", { name, exact: true });

export const save = (page: Page, name: string) => downloadBytes(page, () => action(page, name, "Download"));

export async function action(page: Page, item: string, name: string): Promise<void> {
  await page.getByRole("button", { name: `Actions for ${item}` }).click();
  await page.getByRole("menuitem", { name }).click();
}

export async function downloadBytes(page: Page, trigger: () => Promise<unknown>): Promise<{ name: string; data: Buffer }> {
  const [d] = await Promise.all([page.waitForEvent("download"), trigger()]);
  return { name: d.suggestedFilename(), data: readFileSync(await d.path()) };
}
