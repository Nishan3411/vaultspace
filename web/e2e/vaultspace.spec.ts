import { expect, test } from "@playwright/test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { findLeaks } from "../test/scan";
import { action, downloadBytes, PASSWORD, signIn, World } from "./world";

const world = new World(7352);
test.beforeAll(() => world.start());
test.afterAll(() => world.stop());
test.afterEach(() => {
  expect(world.complaints, "console errors or blocked resources").toEqual([]);
});

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

test("two people: register, upload, share, download, compare, revoke", async ({ browser }) => {
  const MARKER = "E2E-PLAINTEXT-MARKER-do-not-find-me-on-the-server", FILE = "salary-negotiation-notes.bin", FOLDER = "Offer letters", LINK_PW = "link-pass-5521";
  const data = Buffer.concat([Buffer.from(MARKER), randomBytes(2_600_000), Buffer.from(MARKER)]); // three chunks
  const alice = await world.register(browser, "alice@example.com");
  const bob = await world.register(browser, "bob@example.com");

  await alice.page.getByRole("button", { name: "New folder" }).click();
  await alice.page.getByLabel("Folder name").fill(FOLDER);
  await alice.page.getByRole("button", { name: "Create folder" }).click();
  await alice.page.getByRole("link", { name: FOLDER }).click();
  await expect(alice.page.getByText("Nothing here yet")).toBeVisible();
  await alice.page.getByTestId("upload-input").setInputFiles({ name: FILE, mimeType: "application/octet-stream", buffer: data });
  await expect(alice.page.getByRole("button", { name: FILE, exact: true })).toBeVisible();

  // Bob reads his fingerprint out; Alice compares it with what the server gave her.
  await bob.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  const bobsDigits = await bob.page.locator("section", { hasText: "Your fingerprint" }).getByRole("img").getAttribute("aria-label");
  await alice.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Files" }).click();
  await action(alice.page, FOLDER, "Share with people");
  const dialog = alice.page.getByRole("dialog");
  await dialog.getByLabel("Email of the person").fill("bob@example.com");
  await dialog.getByRole("button", { name: "Find person" }).click();
  await expect(dialog.getByRole("img", { name: /^Fingerprint/ })).toHaveAttribute("aria-label", bobsDigits!);
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(dialog.getByText("Can view, fingerprint compared")).toBeVisible();
  await alice.page.keyboard.press("Escape");
  await expect(alice.page.getByText("1 person")).toBeVisible();

  await bob.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Shared" }).click();
  await expect(bob.page.getByText("alice@example.com")).toBeVisible();
  await bob.page.getByRole("link", { name: FOLDER }).click();
  await expect(bob.page.getByRole("button", { name: "Upload files" })).toHaveCount(0); // viewer
  const got = await downloadBytes(bob.page, () => bob.page.getByRole("button", { name: FILE, exact: true }).click());
  expect(got.name).toBe(FILE);
  expect(sha(got.data)).toBe(sha(data));

  // A link with a password, opened by someone without an account.
  await alice.page.getByRole("link", { name: FOLDER }).click();
  await action(alice.page, FILE, "Create a link");
  await dialog.getByLabel("Password (optional)").fill(LINK_PW);
  await dialog.getByLabel("Download limit (optional)").fill("1");
  await dialog.getByRole("button", { name: "Create link" }).click();
  const url = await dialog.getByTestId("link-url").innerText();
  await dialog.getByRole("button", { name: "Done" }).click();
  const guest = await world.visit(browser);
  await guest.page.goto(url);
  await guest.page.getByLabel("Link password").fill("not this");
  await guest.page.getByRole("button", { name: "Open" }).click();
  await expect(guest.page.getByRole("alert").filter({ hasText: "does not open this link" })).toBeVisible();
  await guest.page.getByLabel("Link password").fill(LINK_PW);
  await guest.page.getByRole("button", { name: "Open" }).click();
  await expect(guest.page.getByTestId("shared-name")).toHaveText(FILE);
  const viaLink = await downloadBytes(guest.page, () => guest.page.getByRole("button", { name: "Decrypt and download" }).click());
  expect(sha(viaLink.data)).toBe(sha(data));
  await guest.page.reload();
  await expect(guest.page.getByText("reached its download limit")).toBeVisible();

  await alice.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Activity" }).click();
  await expect(alice.page.getByRole("row", { name: `Failed Link password for ${FILE}` })).toBeVisible(); // the wrong guess above

  // Revoke. Bob is refused even with the page still open.
  await alice.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Files" }).click();
  await action(alice.page, FOLDER, "Share with people");
  await dialog.getByRole("button", { name: "Stop sharing with bob@example.com" }).click();
  await expect(dialog.getByText("This cannot take back what they already had")).toBeVisible();
  await dialog.getByRole("button", { name: "Stop sharing" }).click();
  await expect(alice.page.getByText("bob@example.com no longer has access")).toBeVisible();
  await bob.page.getByRole("button", { name: FILE, exact: true }).click();
  await expect(bob.page.getByRole("region", { name: "Transfers" }).getByRole("alert")).toContainText("you do not have access");
  await bob.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Shared" }).click();
  await expect(bob.page.getByText("Nothing has been shared with you")).toBeVisible();
  // Alice still can, after the key rotation that came with revoking.
  await alice.page.keyboard.press("Escape");
  await alice.page.getByRole("link", { name: FOLDER }).click();
  expect(sha((await downloadBytes(alice.page, () => alice.page.getByRole("button", { name: FILE, exact: true }).click())).data)).toBe(sha(data));

  const places = world.places();
  const secret = url.split(".").at(-1)!;
  expect(world.chunksSent()).toBe(3); // the search below really covers the uploaded bytes
  expect(findLeaks({ email: "alice@example.com" }, places).length).toBeGreaterThan(0); // the search works
  expect(findLeaks({
    marker: MARKER, "file name": FILE, "folder name": FOLDER, password: PASSWORD, "link password": LINK_PW, "link secret": secret,
    "link secret bytes": Buffer.from(secret, "base64url"), "recovery key": alice.recoveryKey, "recovery key without dashes": alice.recoveryKey.replaceAll("-", ""),
    "random content": data.subarray(1_000_000, 1_000_048),
  }, places)).toEqual([]);
  // Nothing readable was left in the browser's own storage either.
  const stored = await alice.page.evaluate(async () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, (await indexedDB.databases()).map((d) => d.name)]));
  expect(findLeaks({ marker: MARKER, "file name": FILE, password: PASSWORD, "recovery key": alice.recoveryKey }, { storage: Buffer.from(stored) })).toEqual([]);
});

test("a damaged chunk on the server's disk stops the download", async ({ browser }) => {
  const { page } = await world.register(browser, "tamper@example.com");
  const before = new Set(world.blobs());
  const data = randomBytes(1_500_000);
  await page.getByTestId("upload-input").setInputFiles({ name: "evidence.bin", mimeType: "application/octet-stream", buffer: data });
  await expect(page.getByRole("button", { name: "evidence.bin", exact: true })).toBeVisible();
  const blob = world.blobs().find((b) => !before.has(b) && b.endsWith("/1"))!;
  const good = readFileSync(blob), bad = Buffer.from(good);
  bad[1000] ^= 1;
  writeFileSync(blob, bad);
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.getByRole("button", { name: "evidence.bin", exact: true }).click();
  await expect(page.getByRole("region", { name: "Transfers" }).getByRole("alert")).toContainText("chunk 2 of 2: authentication failed");
  expect(downloads).toBe(0);
  await action(page, "evidence.bin", "Versions and integrity");
  await page.getByRole("button", { name: "Check integrity" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("authentication failed");
  writeFileSync(blob, good);
  await page.getByRole("button", { name: "Check integrity" }).click();
  await expect(page.getByText("are intact")).toBeVisible();
});

test("versions: upload a new one, restore the first", async ({ browser }) => {
  const { page } = await world.register(browser, "versions@example.com");
  const put = (id: string, text: string) => page.getByTestId(id).setInputFiles({ name: "essay.txt", mimeType: "text/plain", buffer: Buffer.from(text) });
  await put("upload-input", "first draft");
  await expect(page.getByRole("button", { name: "essay.txt", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Actions for essay.txt" }).focus();
  await page.keyboard.press("Enter"); // the menu works from the keyboard
  await expect(page.getByRole("menuitem", { name: "Download" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Upload new version" })).toBeFocused();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.keyboard.press("Enter")]);
  await chooser.setFiles({ name: "essay.txt", mimeType: "text/plain", buffer: Buffer.from("second draft, longer") });
  await expect(page.getByText("20 B")).toBeVisible();
  await action(page, "essay.txt", "Versions and integrity");
  await page.getByRole("button", { name: "Restore version 1" }).click();
  await expect(page.getByText("restored from version 1")).toBeVisible();
  await page.keyboard.press("Escape");
  expect((await downloadBytes(page, () => page.getByRole("button", { name: "essay.txt", exact: true }).click())).data.toString()).toBe("first draft");
});

test("an upload survives a reload and continues where it stopped", async ({ browser }) => {
  const { page } = await world.register(browser, "resume@example.com");
  const file = { name: "holiday.bin", mimeType: "application/octet-stream", buffer: randomBytes(8 * 1024 * 1024) };
  world.slow = { match: /^PUT .*chunks/, ms: 2000 };
  await page.getByTestId("upload-input").setInputFiles(file);
  await expect.poll(() => page.getByRole("progressbar", { name: "Progress of holiday.bin" }).evaluate((p) => (p as HTMLProgressElement).value)).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Paused holiday.bin")).toBeVisible();
  world.slow = null;
  await page.reload(); // the keys are gone with the page
  await expect(page.getByRole("heading", { name: "Unlock your vault" })).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill("wrong");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByText("does not unlock this account")).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  const note = await page.getByText(/\d of 8 chunks are on the server/).innerText();
  const have = Number(note.match(/(\d) of 8/)![1]);
  const before = world.chunksSent();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Continue holiday.bin" }).click()]);
  await chooser.setFiles(file);
  await expect(page.getByRole("button", { name: "holiday.bin", exact: true })).toBeVisible();
  expect(have).toBeGreaterThanOrEqual(2);
  expect(world.chunksSent() - before).toBe(8 - have);
  expect(sha((await downloadBytes(page, () => page.getByRole("button", { name: "holiday.bin", exact: true }).click())).data)).toBe(sha(file.buffer));
});

function totp(secret: string, step = Math.floor(Date.now() / 30_000)): string {
  const bits = [...secret].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", key).update(msg).digest(), at = h[19] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("second factors: authenticator app, recovery code and passkey", async ({ browser }) => {
  const EMAIL = "mfa@example.com";
  const { page, context } = await world.register(browser, EMAIL);
  const confirm = async (cta: string) => {
    await page.getByLabel("Your current password").fill(PASSWORD);
    await page.getByRole("dialog").getByRole("button", { name: cta }).click();
  };
  const signOut = async () => {
    await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  };
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Set up" }).click();
  await confirm("Continue");
  const secret = await page.getByTestId("totp-secret").innerText();
  await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
  await page.getByLabel("Six-digit code from the app").fill(totp(secret, Math.floor(Date.now() / 30_000) - 1));
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("recovery-codes").locator("li")).toHaveCount(10);
  const codes = await page.getByTestId("recovery-codes").locator("li").allInnerTexts();
  await page.getByRole("button", { name: "I saved them" }).click();

  await signOut();
  await signIn(page, EMAIL);
  await page.getByLabel("Six-digit code").fill(totp(secret));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/drive$/);
  await signOut();
  await signIn(page, EMAIL);
  await page.getByRole("button", { name: "Recovery code" }).click();
  await page.getByLabel("Recovery code").fill(codes[0]);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/drive$/);

  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await page.getByLabel("Name for this passkey").fill("Test laptop");
  await confirm("Create passkey");
  await expect(page.getByText("Test laptop")).toBeVisible();
  await signOut();
  await signIn(page, EMAIL);
  await page.getByRole("button", { name: "Use passkey" }).click();
  await expect(page).toHaveURL(/\/drive$/);
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  expect(credentials[0].signCount).toBeGreaterThan(0);

  // Without the authenticator, the passkey route is closed.
  await signOut();
  await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true });
  await cdp.send("WebAuthn.clearCredentials", { authenticatorId });
  await signIn(page, EMAIL);
  await page.getByRole("button", { name: "Use passkey" }).click();
  await expect(page.getByRole("alert").filter({ hasText: /cancelled|did not work/ })).toBeVisible({ timeout: 60_000 });
  expect((await context.request.get("/api/session")).status()).toBe(401);
});

test("recovery key resets the password and signs out other devices", async ({ browser }) => {
  const EMAIL = "recover@example.com", NEXT = "a fresh and longer password";
  const { page, recoveryKey } = await world.register(browser, EMAIL);
  await page.getByTestId("upload-input").setInputFiles({ name: "will.txt", mimeType: "text/plain", buffer: Buffer.from("to my cat") });
  await expect(page.getByRole("button", { name: "will.txt", exact: true })).toBeVisible();
  const other = await world.visit(browser);
  await other.page.goto("/recover");
  await other.page.getByLabel("Email").fill(EMAIL);
  await other.page.getByLabel("Recovery key").fill(recoveryKey.toLowerCase());
  await other.page.getByLabel("New password").fill(NEXT);
  await other.page.getByRole("button", { name: "Set new password" }).click();
  await expect(other.page.getByRole("heading", { name: "Password changed" })).toBeVisible();
  expect((await other.page.getByTestId("recovery-key").innerText()).replace(/\s/g, "")).not.toBe(recoveryKey);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Trash" }).click(); // the old device notices
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await signIn(other.page, EMAIL, NEXT);
  expect((await downloadBytes(other.page, () => other.page.getByRole("button", { name: "will.txt", exact: true }).click())).data.toString()).toBe("to my cat");
});

test("devices, activity log and trash", async ({ browser }) => {
  const EMAIL = "daily@example.com";
  const { page } = await world.register(browser, EMAIL);
  const phone = await world.visit(browser);
  await signIn(phone.page, EMAIL);
  await expect(phone.page).toHaveURL(/\/drive$/);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  await page.getByRole("region", { name: "Devices" }).getByRole("button", { name: /^Sign out/ }).first().click();
  await expect(page.getByText("Device signed out")).toBeVisible();
  await phone.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Trash" }).click();
  await expect(phone.page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Files" }).click();
  await page.getByTestId("upload-input").setInputFiles({ name: "old.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await action(page, "old.txt", "Move to trash");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Trash" }).click();
  await page.getByRole("button", { name: "Restore old.txt" }).click();
  await expect(page.getByText("The trash is empty")).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Activity" }).click();
  await expect(page.getByText("The log is intact.")).toBeVisible();
  await expect(page.getByRole("cell", { name: "old.txt moved to the trash" })).toBeVisible();
  await page.getByText("Sharing", { exact: true }).click();
  await expect(page.getByText("No events of this kind yet.")).toBeVisible();
  await page.goto("/drive?f=00000000-0000-4000-8000-000000000000");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "does not exist, or you do not have access" })).toBeVisible();
});

test("fits a phone screen without sideways scrolling", async ({ browser }) => {
  const { page } = await world.register(browser, "small@example.com");
  await page.setViewportSize({ width: 375, height: 740 });
  await page.getByTestId("upload-input").setInputFiles({ name: "a-rather-long-file-name-that-needs-to-wrap-somewhere-2026-final-final.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") });
  for (const name of ["Files", "Shared", "Links", "Trash", "Activity", "Settings"]) {
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(375);
  }
});

test("pages carry a strict policy and block framing", async ({ request }) => {
  for (const path of ["/", "/drive", "/s"]) {
    const h = (await request.get(world.origin + path)).headers();
    expect(h["content-security-policy"]).toContain("default-src 'none'");
    expect(h["content-security-policy"]).not.toMatch(/unsafe-inline|'unsafe-eval'/);
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["referrer-policy"]).toBe("no-referrer");
  }
});
