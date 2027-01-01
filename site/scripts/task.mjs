import { expect } from "@playwright/test";

export const pages = ["/", "/security/", "/docs/"];

/** Without a graphics card the site shows flat pictures on purpose. With one, this check insists on 3D. */
const card = async (page) => {
  const name = await page.evaluate(() => { const gl = document.createElement("canvas").getContext("webgl2"); if (!gl) return "none"; const info = gl.getExtension("WEBGL_debug_renderer_info"); return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)); });
  const solid = !/^none$|swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  if (!solid) console.log("No graphics card: the flat pictures are checked, the 3D scenes are not.");
  return solid;
};

/** Go through the door, lock a text and a file, change a bit, open it again, compare both views, ask who gets what, find the installation. */
export async function task(page) {
  const sent = [];
  page.on("request", (r) => { if (r.postData() || /boat|harbour|big\.bin/.test(decodeURIComponent(r.url()) + JSON.stringify(r.headers()))) sent.push(`${r.method()} ${r.url()}`); });
  const story = page.locator("[data-story]");
  const solid = await card(page);
  await expect(story).toHaveAttribute("data-mode", solid ? "live" : "none", { timeout: 20_000 });
  const ride = (stage) => page.evaluate((k) => { document.documentElement.style.scrollBehavior = "auto"; const e = document.querySelector("[data-story]"); scrollTo(0, e.offsetTop + (k / 7) * (e.offsetHeight - innerHeight)); }, stage);
  const names = story.locator(".names-3d");
  if (solid) {
    await ride(5);
    await expect(names.locator(".cipher").first()).toBeVisible();
    await expect(names.getByText("Budget.csv")).toHaveCount(0);
    await ride(7);
    await expect(names.getByText("Budget.csv")).toBeVisible();
  } else await expect(story.locator(".poster")).toBeVisible();

  const lock = page.locator("#lock");
  await lock.scrollIntoViewIfNeeded();
  await expect(lock.locator(".lock-say")).toContainText("Stretching the password took", { timeout: 20_000 });
  await lock.getByLabel("Your text").fill("The boat leaves at four.");
  await lock.getByLabel("Your password").fill("harbour lights in june");
  await expect(lock.locator(".lock-server dl")).toContainText("1, together 64 bytes"); // 24 bytes of text, 24 of nonce and 16 of seal
  const answer = lock.locator(".lock-open p[role=status]"), open = lock.getByRole("button", { name: "Open", exact: true });
  await page.waitForTimeout(500); // the password is stretched a moment after the last key
  await lock.getByLabel("Open it again with").fill("harbour lights in july");
  await open.click();
  await expect(answer).toHaveAttribute("data-ok", "false");
  await lock.getByLabel("Open it again with").fill("harbour lights in june");
  await open.click();
  await expect(answer).toHaveText("The boat leaves at four.");
  await lock.getByRole("button", { name: "Change one bit" }).click();
  await expect(lock.locator(".lock-alarm")).toContainText("The browser refuses");
  await open.click();
  await expect(answer).toHaveAttribute("data-ok", "false");
  await lock.getByRole("button", { name: "Put it back" }).click();
  await lock.locator("input[type=file]").setInputFiles({ name: "big.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(2_500_000, 7) });
  await expect(lock.locator(".lock-server dl")).toContainText("3, together 2,500,120 bytes");
  await open.click();
  await expect(answer).toHaveText("big.bin, 2.5 MB. Every byte is the same.");

  const both = page.locator("#both"), edge = both.getByRole("slider");
  await edge.focus();
  await page.keyboard.press("Home");
  await expect(both.locator(".split-site")).toHaveAttribute("style", /--at: ?0%/);
  await page.keyboard.press("End");
  await expect(both.locator(".split-site")).toHaveAttribute("style", /--at: ?100%/);

  const who = page.locator("#who");
  await who.getByRole("radio", { name: /changes the app/ }).check({ force: true });
  await expect(who.getByRole("status")).toContainText("No web app of this kind can rule that out");

  const nav = page.getByRole("navigation", { name: "Main" });
  await nav.getByRole("link", { name: "How it is locked" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await nav.getByRole("link", { name: "Install" }).click();
  await expect(page).toHaveURL(/\/docs\/$/);
  await expect(page.getByText("make build").first()).toBeVisible();
  expect(sent).toEqual([]); // "nothing is sent anywhere"
}
