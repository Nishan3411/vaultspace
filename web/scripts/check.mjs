// Opens every page of a disposable, filled VaultSpace in a real browser: errors, blocked resources, overflow at every
// supported size, accessibility rules in both themes, and the main tasks.
//   npm run check            (needs bin/vaultspace from `make build`)
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fill, PASSWORD, PEOPLE, serve } from "./demo.mjs";

const problems = [];
const sizes = [[1920, 1080], [1728, 1117], [1512, 982], [1440, 900], [1366, 768], [1280, 800], [1024, 768], [768, 1024], [430, 932], [390, 844], [375, 812]];
const server = await serve({ port: Number(process.env.PORT ?? 7356), bin: process.env.VAULTSPACE_BIN });
const { recoveryKey, ids, folders } = await fill(server);
const browser = await chromium.launch({ args: process.platform === "darwin" && !process.env.NO_GPU ? ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] : [], executablePath: process.env.CHROMIUM || undefined });
const base = server.origin;

const watch = (page, where) => {
  page.on("pageerror", (e) => problems.push(`${where()}: ${e.message}`));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type()) && !/Failed to load resource.* 4\d\d /.test(m.text())) problems.push(`${where()}: ${m.text().slice(0, 300)}`); });
};
/** The session cookie of a person, so that pages only have to be unlocked. */
const enter = async (email) => {
  const c = await browser.newContext(), p = await c.newPage();
  await p.goto(base);
  await p.getByLabel("Email").fill(email);
  await p.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.waitForURL(/\/home$/);
  const state = await c.storageState({ indexedDB: true });
  await c.close();
  return state;
};
const states = { demo: await enter(PEOPLE.demo), mira: await enter(PEOPLE.mira) };
const settle = async (page) => {
  await page.waitForFunction(() => document.querySelector("h1") && !document.querySelector(".loading"), null, { timeout: 20_000 });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(80);
};
const unlock = async (page) => {
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await page.locator("#content h1").first().waitFor({ state: "attached" });
};
const open = async (path, { as = "demo", ...options } = {}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", baseURL: base, storageState: as ? states[as] : undefined, permissions: ["clipboard-read", "clipboard-write"], ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  watch(page, () => path);
  await page.goto(path);
  if (as) await unlock(page);
  await settle(page).catch(() => problems.push(`${path}: still loading after 20 seconds`));
  return page;
};
const axe = async (page, where) => {
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(80); // with reduced motion, colours still take a frame to change
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  for (const v of violations) problems.push(`${where}: ${v.id}, ${v.help}: ${v.nodes.slice(0, 3).map((n) => `${n.target.join(" ")} ${n.any[0]?.message ?? n.all[0]?.message ?? ""}`).join(" | ")}`);
};

const at = (name) => ids.get(name);
const pages = ["/home", "/drive", `/drive?f=${folders.get("Flat")}`, "/drive?q=coast", "/drive?q=zzzz", "/drive?f=00000000-0000-4000-8000-000000000000", "/recent", "/upload", "/shared", "/links", "/access", "/versions", `/versions?f=${at("Reading list.txt")}`, "/storage", "/trash", "/activity", "/devices", "/security", "/recovery", "/settings",
  ...["Coast 02.png", "Rental agreement (sample).pdf", "Household budget.csv", "Read me first.md", "backup.sh", "Doorbell idea.wav", "Certificates.zip", "Floor plan.svg"].map((n) => `/view?f=${at(n)}`)];
const doors = ["/", "/register", "/recover", "/s", "/nowhere"];
const queue = [...pages.map((p) => [p, true]), ...doors.map((p) => [p, false])];
const looks = async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [path, inside] = next, page = await open(path, { as: inside ? "demo" : null });
    try {
      if (await page.locator("h1").count() !== 1) problems.push(`${path}: ${await page.locator("h1").count()} main headings`);
      await axe(page, path);
      await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
      await page.waitForTimeout(60);
      await axe(page, `${path} dark`);
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(60);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) problems.push(`${path} at ${width}: ${over}px too wide`);
      }
      await axe(page, `${path} phone`);
    } catch (e) { problems.push(`${path}: ${e.message.split("\n")[0]}`); }
    await page.context().close();
  }
};

let done = 0;
const step = async (name, run) => {
  try { await run(); done++; } catch (e) { problems.push(`${name}: ${e.message.split("\n").slice(0, Number(process.env.LINES ?? 4)).join(" ")}`); }
};
const expect = (ok, text) => { if (!ok) throw new Error(text); };
const go = (p, name) => p.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true }).click();
const row = (p, name) => p.getByRole("row").filter({ has: p.getByRole("link", { name, exact: true }) });
const said = (p, text) => p.getByText(text, { exact: false }).first().waitFor();
const act = async (p, item, name) => { await p.getByRole("button", { name: `Actions for ${item}`, exact: true }).click(); await p.getByRole("menuitem", { name, exact: true }).click(); };
const save = async (p, run) => { const [d] = await Promise.all([p.waitForEvent("download"), run()]); return { name: d.suggestedFilename(), data: readFileSync(await d.path()) }; };
const text = (name, body) => ({ name, mimeType: "text/plain", buffer: Buffer.from(body) });

const manager = async () => {
  const p = await open("/drive");
  await step("files: new folder, upload, the same name again as a version", async () => {
    await p.getByRole("button", { name: "New folder" }).click();
    await p.getByLabel("Folder name").fill("Check");
    await p.getByRole("button", { name: "Create folder" }).click();
    await p.getByRole("link", { name: "Check", exact: true }).click();
    await said(p, "Nothing here yet");
    await axe(p, "an empty folder");
    await p.getByTestId("upload-input").setInputFiles([text("one.txt", "first"), text("two.txt", "second"), text("three.txt", "third")]);
    await row(p, "three.txt").waitFor();
    await p.getByRole("region", { name: "Transfers" }).waitFor();
    await axe(p, "transfers");
    await p.getByTestId("upload-input").setInputFiles(text("one.txt", "first, longer"));
    await p.getByRole("dialog").waitFor();
    await axe(p, "the question about a name that is taken");
    await p.getByRole("button", { name: "Save as new version" }).click();
    await row(p, "one.txt").getByText("13 B").waitFor();
    await p.getByTestId("upload-input").setInputFiles(text("one.txt", "another"));
    await p.getByRole("button", { name: "Keep both" }).click();
    await row(p, "one (2).txt").waitFor();
  });
  await step("files: keyboard selection, rename with F2, delete and undo", async () => {
    const first = p.getByRole("table").getByRole("link").first();
    await first.focus();
    await p.keyboard.press("Space");
    await p.keyboard.press("Shift+ArrowDown");
    await p.getByRole("region", { name: "Selection" }).or(p.getByLabel("Selection")).getByText("2").first().waitFor();
    await axe(p, "a selection");
    await p.keyboard.press("Escape");
    await row(p, "two.txt").getByRole("link").focus();
    await p.keyboard.press("F2");
    await p.getByRole("dialog").getByLabel("Name").fill("zwei"); // the ending stays
    await p.keyboard.press("Enter");
    await row(p, "zwei.txt").waitFor();
    await row(p, "zwei.txt").getByRole("link").focus();
    await p.keyboard.press("Delete");
    await row(p, "zwei.txt").waitFor({ state: "detached" });
    await said(p, "zwei.txt to the trash");
    await p.getByRole("button", { name: "Undo" }).last().click();
    await row(p, "zwei.txt").waitFor();
  });
  await step("files: drag into a folder, move back with the dialog", async () => {
    await p.getByRole("button", { name: "New folder" }).click();
    await p.getByLabel("Folder name").fill("Inner");
    await p.getByRole("button", { name: "Create folder" }).click();
    await row(p, "Inner").waitFor();
    await row(p, "three.txt").dragTo(row(p, "Inner"));
    await row(p, "three.txt").waitFor({ state: "detached" });
    await row(p, "Inner").getByRole("link").click();
    await row(p, "three.txt").waitFor();
    await act(p, "three.txt", "Move");
    const d = p.getByRole("dialog");
    await axe(p, "the move dialog");
    await d.getByRole("button", { name: /^(Up|Back|Check)/ }).first().click();
    await d.getByRole("button", { name: /^Move/ }).last().click();
    await row(p, "three.txt").waitFor({ state: "detached" });
    await p.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "Check" }).click();
    await row(p, "three.txt").waitFor();
  });
  await step("files: a folder as a ZIP archive", async () => {
    await go(p, "Files");
    await row(p, "Check").waitFor();
    const z = await save(p, () => act(p, "Check", "Download as ZIP"));
    expect(z.name === "Check.zip" && z.data.includes("Check/one.txt") && z.data.includes("first, longer"), `${z.name}, ${z.data.length} bytes`);
  });
  await step("files: see as the server", async () => {
    await p.keyboard.press("Shift+C");
    await said(p, "This is all the server has");
    const seen = await p.locator("table.files tbody").innerText();
    expect(!/Flat|Papers|Reading/.test(seen), "a name is still readable");
    await axe(p, "the view of the server");
    await p.getByRole("button", { name: "Show my view" }).click();
    await row(p, "Papers").waitFor();
  });
  await step("files: grid with pictures, details by keyboard", async () => {
    await p.goto(`/drive?f=${folders.get("Pictures/Coast walk")}`);
    await unlock(p);
    await p.getByRole("radio", { name: "Grid" }).check({ force: true });
    await p.getByRole("button", { name: "Show pictures" }).click();
    await p.waitForFunction(() => document.querySelectorAll(".tiles img").length === 9);
    await axe(p, "the grid");
    await p.locator(".tiles a").first().focus();
    await p.keyboard.press("ArrowRight");
    await p.keyboard.press("Space");
    await p.getByRole("heading", { name: "Coast 02.png" }).waitFor();
    const bar = p.getByRole("separator", { name: "Width of the details" }), before = await bar.getAttribute("aria-valuenow");
    await bar.focus();
    await p.keyboard.press("ArrowLeft");
    expect(await bar.getAttribute("aria-valuenow") !== before, "the width did not change");
  });
  await step("files: filter below a folder, save the filter, use it", async () => {
    await p.getByRole("radio", { name: "List" }).check({ force: true });
    await go(p, "Files");
    await p.getByLabel("Filter My files").fill("bud");
    await said(p, "1 match in My files and below");
    await p.getByRole("button", { name: "Saved filters" }).click();
    await p.getByRole("menuitem", { name: "Save this filter" }).click();
    await p.getByRole("dialog").getByLabel("Name").fill("Money");
    await p.keyboard.press("Enter");
    await said(p, "Saved the filter Money");
    await go(p, "Files");
    await p.getByRole("button", { name: "Saved filters" }).click();
    await p.getByRole("menuitem", { name: "Money", exact: true }).click();
    await row(p, "Household budget.csv").waitFor();
    await p.getByLabel("Filter My files").fill("");
    await p.getByLabel("Access", { exact: true }).selectOption("people");
    await said(p, "matches in My files and below");
    await row(p, "Water 2025.pdf").getByText("1 person").waitFor(); // only its grandparent is shared
  });
  await step("files: context menu with the right button and the palette", async () => {
    await row(p, "Garden plan.md").click({ button: "right" });
    await p.getByRole("menu").waitFor();
    await axe(p, "a context menu");
    await p.keyboard.press("Escape");
    await p.keyboard.press("ControlOrMeta+k");
    await p.keyboard.type("tax");
    await p.getByRole("option", { name: /Tax notes/ }).waitFor();
    await axe(p, "the search");
    await p.keyboard.press("Enter");
    await p.getByRole("heading", { name: "Notes for the tax return" }).waitFor();
    await p.goBack();
    await p.keyboard.press("?");
    await p.getByRole("dialog").waitFor();
    await axe(p, "the list of shortcuts");
  });
  await p.context().close();
};

const viewer = async () => {
  const p = await open(`/view?f=${at("Rental agreement (sample).pdf")}`);
  const ready = (sel) => p.locator(sel).first().waitFor();
  await step("preview: a PDF is drawn, not only loaded", async () => {
    await ready("canvas");
    await p.waitForFunction(() => { const c = document.querySelector("canvas"); if (!c?.width) return false; const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i] < 90 && d[i + 3] > 200) return true; return false; });
  });
  await step("preview: the next and the previous file, sound and pictures", async () => {
    await p.keyboard.press("ArrowLeft");
    await p.getByRole("heading", { level: 1, name: "Household budget.csv" }).waitFor();
    await p.getByRole("cell", { name: "October" }).waitFor();
    await p.keyboard.press("Escape");
    await p.getByRole("heading", { level: 1, name: "Flat" }).waitFor();
    await go(p, "Files");
    await row(p, "Recordings").getByRole("link").click();
    await row(p, "Doorbell idea.wav").getByRole("link").click();
    await p.waitForFunction(() => Math.abs(document.querySelector("audio")?.duration - 1) < 0.1);
  });
  await step("versions: compare and restore", async () => {
    await go(p, "Versions");
    await p.getByRole("link", { name: "3 versions of Reading list.txt" }).click();
    await said(p, "2 lines added, 1 line removed");
    await p.getByLabel("Earlier version").selectOption("1");
    await said(p, "4 lines added, 2 lines removed").catch(async () => { throw new Error(await p.locator(".compare").innerText()); });
    await p.getByRole("button", { name: "Check integrity" }).click();
    await said(p, "are intact");
    await axe(p, "a checked history");
    await p.getByRole("button", { name: "Restore version 1" }).click();
    await said(p, "restored from version 1");
  });
  await p.context().close();
};

const people = async () => {
  const p = await open("/links");
  await step("links: make one, open it as a stranger, revoke it", async () => {
    await go(p, "Files");
    await act(p, "Read me first.md", "Create a link");
    await axe(p, "the link dialog");
    await p.getByRole("dialog").getByLabel("Password (optional)").fill("a guest password");
    await p.getByRole("button", { name: "Create link" }).click();
    const url = await p.getByTestId("link-url").innerText();
    await axe(p, "a made link");
    await p.getByRole("button", { name: "Done" }).click();
    const guest = await open(url.replace(base, ""), { as: null });
    await guest.getByLabel("Link password").fill("a guest password");
    await guest.getByRole("button", { name: "Open", exact: true }).click();
    await guest.getByTestId("shared-name").waitFor();
    await axe(guest, "an open link");
    await go(p, "Links");
    await p.getByRole("button", { name: "Revoke link to Read me first.md" }).click();
    await p.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
    await said(p, "The link no longer works");
    await guest.reload();
    await guest.getByLabel("Link password").waitFor({ state: "detached" });
    await guest.context().close();
  });
  await step("access: through a folder, changed and taken away", async () => {
    await go(p, "Files");
    await row(p, "Flat").getByRole("link").click();
    await act(p, "Household budget.csv", "Share with people");
    await said(p, "mira@example.com (can edit, through the folder Flat)");
    await axe(p, "the share dialog");
    await p.keyboard.press("Escape");
    await go(p, "Access");
    await p.getByRole("button", { name: "Manage access to Shared projects" }).first().click();
    await p.getByRole("button", { name: "Stop sharing with jonas@example.com" }).click();
    await axe(p, "the question before access ends");
    await p.getByRole("dialog").getByRole("button", { name: "Stop sharing" }).click();
    await said(p, "jonas@example.com no longer has access");
  });
  const m = await open("/shared", { as: "mira" });
  await step("shared with me: an editor may add files, a viewer may not", async () => {
    await m.getByRole("link", { name: "Shared projects" }).click();
    await row(m, "Garden plan.md").waitFor();
    expect(await m.getByRole("button", { name: "Upload files" }).count() === 0, "a viewer can upload");
    await go(m, "Shared with me");
    await m.getByRole("link", { name: "Flat", exact: true }).click();
    await m.getByRole("button", { name: "Upload files" }).waitFor();
    await m.getByTestId("upload-input").setInputFiles(text("from Mira.txt", "hello"));
    await row(m, "from Mira.txt").waitFor();
  });
  await m.context().close();
  await p.context().close();
};

const account = async () => {
  const p = await open("/recovery");
  await step("recovery: a wrong and the right key", async () => {
    await p.getByLabel("Check that your copy works").fill(recoveryKey.replace(/^./, (c) => (c === "A" ? "B" : "A")));
    await p.getByRole("button", { name: "Check key" }).click();
    await p.getByRole("alert").first().waitFor();
    await p.getByLabel("Check that your copy works").fill(recoveryKey.toLowerCase());
    await p.getByRole("button", { name: "Check key" }).click();
    await said(p, "The key opens your account");
    await axe(p, "a checked key");
  });
  await step("activity: the chain holds, a file with every event", async () => {
    await go(p, "Activity");
    await said(p, "The log is intact.");
    const csv = await save(p, () => p.getByRole("button", { name: "Save as CSV" }).click());
    expect(csv.data.toString().split("\n").length > 60, "too few lines");
  });
  await step("storage: a kind and its largest files", async () => {
    await go(p, "Storage");
    await p.getByRole("button", { name: "Sound" }).click();
    await p.getByRole("heading", { name: "Sound, largest first" }).waitFor();
    await row(p, "Interview, part 1.mp3").waitFor();
  });
  await step("trash: bring back and delete for good", async () => {
    await go(p, "Trash");
    await p.getByRole("button", { name: "Restore Draft letter.txt" }).click();
    await said(p, "Restored Draft letter.txt");
    await p.getByRole("button", { name: "Empty trash" }).click();
    await axe(p, "the question before deleting");
    await p.getByRole("dialog").getByRole("button", { name: /Delete/ }).click();
    await said(p, "The trash is empty");
  });
  await step("settings: a theme is kept, and the vault locks itself", async () => {
    await go(p, "Settings");
    await p.getByText("Dark", { exact: true }).click();
    await p.getByText("5 min", { exact: true }).click();
    await p.clock.install();
    await p.reload();
    expect(await p.evaluate(() => document.documentElement.dataset.theme) === "dark", "the theme is not kept");
    await unlock(p);
    await p.clock.runFor(5 * 60_000 + 20_000);
    await p.getByRole("heading", { name: "Unlock your vault" }).waitFor();
    await axe(p, "the locked door");
  });
  await p.context().close();
};

const start = async () => {
  const p = await open("/register", { as: null });
  await step("a new account: key, empty vault, sample files, sign out", async () => {
    await p.getByLabel("Email").fill("new@example.com");
    await p.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await p.getByLabel("Password again").fill(PASSWORD);
    await p.getByRole("button", { name: "Create account" }).click();
    await p.getByTestId("recovery-key").waitFor();
    await axe(p, "the recovery key");
    await p.getByRole("checkbox").check();
    await p.getByRole("button", { name: "Open my vault" }).click();
    await said(p, "Your vault is empty");
    await axe(p, "an empty vault");
    for (const name of ["Recent", "Shared with me", "Links", "Access", "Versions", "Storage", "Trash"]) { await go(p, name); await settle(p); await axe(p, `${name}, empty`); }
    await go(p, "Overview");
    await p.getByRole("button", { name: "Add sample files" }).click();
    await p.getByRole("heading", { level: 1, name: "Sample files" }).waitFor();
    await p.getByRole("table").getByRole("link").first().waitFor();
    await p.getByRole("button", { name: "Sign out", exact: true }).click();
    await p.getByRole("heading", { name: "Sign in" }).waitFor();
  });
  await step("with movement: the door opens once, and a small door leads to its file", async () => {
    const m = await open("/", { as: null, reducedMotion: "no-preference" });
    // Without a graphics card the app shows its flat door and wall on purpose. With one, this check insists on 3D.
    const name3 = await m.evaluate(() => { const gl = document.createElement("canvas").getContext("webgl2"); if (!gl) return "none"; const info = gl.getExtension("WEBGL_debug_renderer_info"); return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)); });
    const solid = !/^none$|swiftshader|llvmpipe|softpipe|software|basic render/i.test(name3), wall = `.wall[data-depth="${solid ? "deep" : "flat"}"]`;
    if (solid) await m.locator('.doorway[data-deep] canvas').waitFor();
    else console.log("No graphics card: the flat door and wall are checked, the 3D ones are not.");
    await m.getByLabel("Email").fill(PEOPLE.demo);
    await m.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await m.getByRole("button", { name: "Sign in", exact: true }).click();
    await m.locator(solid ? '.opening[data-deep] canvas' : '.opening-leaf').waitFor();
    await m.locator(".opening").waitFor({ state: "detached" });
    await m.locator(wall).waitFor();
    await go(m, "Storage");
    await m.getByRole("heading", { level: 1, name: "Storage" }).waitFor();
    expect(await m.locator(".opening").count() === 0, "the door opened again");
    await go(m, "Overview");
    await m.locator(wall).waitFor();
    await m.locator(".wall [data-box]").nth(3).hover();
    const name = await m.locator(".wall-say strong").innerText();
    await m.locator(".wall [data-box]").nth(3).click();
    await m.getByRole("heading", { level: 1, name }).waitFor();
    await m.context().close();
  });
  await step("the menu on a phone", async () => {
    const m = await open("/home", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await m.getByRole("button", { name: "Menu", exact: true }).click();
    await m.waitForTimeout(200);
    await axe(m, "the menu on a phone");
    await go(m, "Storage");
    await m.getByRole("heading", { level: 1, name: "Storage" }).waitFor();
    await m.context().close();
  });
  await p.context().close();
};

const began = Date.now();
await Promise.all([looks(), looks(), looks(), (async () => { await manager(); await viewer(); })(), (async () => { await start(); })()]);
await Promise.all([people(), account()]); // these change what the pages above show
await browser.close();
await server.end();
if (problems.length) { console.error(problems.join("\n")); console.error(`\n${problems.length} problems, ${done} tasks passed`); process.exit(1); }
console.log(`${pages.length + doors.length} views at ${sizes.length} sizes in both themes and ${done} tasks: no problems (${Math.round((Date.now() - began) / 1000)} s)`);
