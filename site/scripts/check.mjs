// Checks the built site in a real browser: errors, overflow at every supported
// size, accessibility rules, and the main task from start to finish.
// Run `npm run build` first. Needs `npx playwright install chromium` once.
import { createServer } from "node:http";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "@playwright/test";
import handler from "serve-handler";
import { pages, task } from "./task.mjs";

// NO_GPU=1 checks what computers without a graphics card see, such as those of GitHub.
const sizes = [[1920, 1080], [1728, 1117], [1512, 982], [1440, 900], [1366, 768], [1280, 800], [1024, 768], [768, 1024], [430, 932], [390, 844], [375, 812]];
const server = createServer((q, r) => handler(q, r, { public: "out", trailingSlash: true }));
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ args: process.platform === "darwin" && !process.env.NO_GPU ? ["--use-angle=metal"] : [] });
const problems = [];
const open = async (path, options) => {
  const page = await (await browser.newContext(options)).newPage();
  page.on("pageerror", (e) => problems.push(`${path}: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") problems.push(`${path}: ${m.text()}`); });
  await page.goto(base + path, { waitUntil: "load" });
  return page;
};
await Promise.all(pages.map(async (path) => {
  const page = await open(path, { reducedMotion: "reduce" });
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(120);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 0) problems.push(`${path} at ${width}: ${over}px too wide`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  for (const v of violations) problems.push(`${path}: ${v.id}, ${v.help}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ") + " " + (n.any[0]?.message ?? "")).join(" | ")}`);
}));
try { await task(await open("/", { viewport: { width: 1280, height: 800 } })); } catch (e) { problems.push(`main task: ${e.message.split("\n").slice(0, 8).join(" ")}`); }
await browser.close();
server.close();
console.log(problems.length ? problems.join("\n") : `${pages.length} pages at ${sizes.length} sizes, accessibility rules and the main task: no problems.`);
process.exit(problems.length ? 1 : 0);
