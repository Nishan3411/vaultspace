// A disposable VaultSpace full of sample files, made with the real client
// library: everything on that server is as encrypted as it would be for you.
//   node scripts/demo.mjs [port]      starts it and prints how to sign in
// The data sits in a temporary folder and is deleted when the script ends.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { createServer } from "vite";

const web = resolve(import.meta.dirname, "..");
export const PASSWORD = "sample harbour lantern";
export const PEOPLE = { demo: "demo@example.com", mira: "mira@example.com", jonas: "jonas@example.com" };

/** A small random sequence, the same on every run. */
const dice = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

function png(w, h, colour) {
  const crcs = Int32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
  const crc = (b) => { let c = -1; for (const x of b) c = crcs[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const part = (name, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length); b.write(name, 4, "latin1"); data.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0, i = 0; y < h; y++) { i++; for (let x = 0; x < w; x++) for (const v of colour(x / w, y / h)) raw[i++] = Math.max(0, Math.min(255, v)); }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part("IHDR", head), part("IDAT", deflateSync(raw)), part("IEND", Buffer.alloc(0))]);
}

/** Hills, a low sun and water, in three colours. */
function coast(seed, top, low, hill) {
  const r = dice(seed), sun = [0.25 + r() * 0.5, 0.4 + r() * 0.08], waves = Array.from({ length: 4 }, () => [r() * 9, r() * 9]);
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  return png(900, 600, (x, y) => {
    if (y > 0.72) { const t = (y - 0.72) / 0.28, glow = Math.exp(-(((x - sun[0]) / (0.05 + t * 0.12)) ** 2)) * (0.5 + 0.5 * Math.sin(y * 420 + Math.sin(x * 60) * 2)); return mix(mix(low, hill, 0.25 + t * 0.6), [255, 244, 220], glow * 0.55); }
    let c = mix(top, low, Math.min(1, (y / 0.62) ** 1.4));
    const d = Math.hypot((x - sun[0]) * 1.5, y - sun[1]);
    c = d < 0.045 ? [255, 246, 226] : mix(c, [255, 236, 200], Math.exp(-d * 7) * 0.5);
    for (let k = 0; k < 4; k++) if (y > 0.5 + k * 0.055 - (k === 0 ? 0.04 : 0) + Math.sin(x * 6.8 + waves[k][0]) * 0.045 + Math.sin(x * 21 + waves[k][1]) * 0.014) c = mix(c, hill, 0.34 + k * 0.14);
    return c;
  });
}

function pdf(title, lines) {
  const esc = (t) => t.replace(/[\\()]/g, "\\$&"), text = [title, ...lines].map((l, i) => `BT /F1 ${i ? 11 : 22} Tf 72 ${i ? 716 - i * 18 : 740} Td (${esc(l)}) Tj ET`).join("\n");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"];
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => { const here = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return here; }), xref = out.length;
  return Buffer.from(`${out}xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1");
}

/** One second of a quiet tone. */
function wav() {
  const n = 16000, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF"); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.sin((i / 16000) * 2 * Math.PI * 330) * 6000 * Math.exp(-i / 6000), 44 + i * 2);
  return b;
}

const noise = (n, seed) => { const b = Buffer.alloc(n), r = dice(seed); for (let i = 0; i < n; i += 4) b.writeUInt32LE(Math.floor(r() * 4294967295), Math.min(i, n - 4)); return b; };
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const table = (seed, rows) => { const r = dice(seed); return Buffer.from(["Month,Rent,Food,Travel,Total", ...months.slice(0, rows).map((m) => { const f = 280 + Math.round(r() * 120), t = 40 + Math.round(r() * 180); return `${m},900,${f},${t},${900 + f + t}`; })].join("\n") + "\n"); };

/** Folder, name, content, days ago. */
function files() {
  const dusk = [[34, 52, 78], [224, 162, 122], [28, 43, 51]], morning = [[126, 163, 184], [241, 227, 200], [64, 89, 90]], night = [[14, 20, 38], [74, 84, 122], [12, 18, 28]];
  const list = [
    ["", "Read me first.md", Buffer.from("# Sample vault\n\nEverything in here is **made up**. The files were encrypted by the same code that would encrypt yours.\n\n## Try this\n\n- Press *See as the server* in Files\n- Compare the versions of `Reading list.txt`\n- Look at who can open the folder *Flat*\n\n> Two people share this vault's flat. They do not exist either.\n"), 0.1],
    ["", "Reading list.txt", Buffer.from("The Summer Book\nA Month in the Country\nInvisible Cities\nThe Living Mountain\n"), 21],
    ["Flat", "Rental agreement (sample).pdf", pdf("Rental agreement", ["This is a made-up document for a sample vault.", "", "It has no parties, no address and no meaning.", "It is here so that a preview has a page to show."]), 160],
    ["Flat", "Household budget.csv", table(7, 9), 3], ["Flat", "Floor plan.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 560"><rect width="800" height="560" fill="#fdfcfa"/><g fill="none" stroke="#242725" stroke-width="10"><path d="M60 60h680v440H60zM60 280h300M360 60v320M360 440v60M560 280v220M560 280h180M360 200h90M530 200h210"/></g><g font-family="Helvetica,Arial" font-size="24" fill="#555a56"><text x="150" y="180">Living room</text><text x="150" y="400">Bedroom</text><text x="420" y="140">Kitchen</text><text x="400" y="380">Hall</text><text x="610" y="400">Bath</text></g></svg>'), 158],
    ["Flat/Bills", "Electricity 2025.pdf", pdf("Electricity, sample bill", ["Made up. Nothing is owed."]), 95], ["Flat/Bills", "Internet 2025.pdf", pdf("Internet, sample bill", ["Made up. Nothing is owed."]), 88], ["Flat/Bills", "Water 2025.pdf", pdf("Water, sample bill", ["Made up. Nothing is owed."]), 60],
    ["Papers", "Passport scan (sample).png", coast(5, ...morning), 230], ["Papers", "Insurance letter (sample).pdf", pdf("Insurance letter", ["A sample letter. It insures nothing."]), 44], ["Papers", "Tax notes.md", Buffer.from("# Notes for the tax return\n\n1. Collect receipts\n2. Ask about the desk\n3. Send it before the end of **July**\n"), 12], ["Papers", "Certificates.zip", noise(1_900_000, 77), 300],
    ["Code", "backup.sh", Buffer.from("#!/bin/sh\n# Copies a folder and keeps the last seven days.\nset -eu\nfrom=${1:?folder to copy}\nto=${2:?where to}\nday=$(date +%u)\nrsync -a --delete \"$from/\" \"$to/day-$day/\"\necho \"copied to day-$day\"\n"), 33], ["Code", "settings.json", Buffer.from('{\n  "theme": "dark",\n  "fontSize": 14,\n  "wrap": true\n}\n'), 31],
    ["Recordings", "Doorbell idea.wav", wav(), 9], ["Recordings", "Interview, part 1.mp3", noise(3_400_000, 5), 70], ["Recordings", "Interview, part 2.mp3", noise(2_700_000, 6), 70],
    ["Shared projects", "Garden plan.md", Buffer.from("# Garden plan\n\n- Beans along the wall\n- Tomatoes in pots\n- One bench, facing west\n"), 2], ["Shared projects", "Seeds.csv", Buffer.from("Plant,Packets,Sow in\nBeans,3,May\nTomatoes,2,March\nBasil,1,April\nSunflowers,4,April\n"), 5],
  ];
  const skies = [dusk, morning, night];
  for (let i = 0; i < 14; i++) list.push([i < 9 ? "Pictures/Coast walk" : "Pictures", `${i < 9 ? "Coast" : "Evening"} ${String(i + 1).padStart(2, "0")}.png`, coast(101 + i * 37, ...skies[i % 3]), 30 + i * 2.4]);
  return list;
}

const TYPES = { md: "text/markdown", txt: "text/plain", csv: "text/csv", pdf: "application/pdf", png: "image/png", svg: "image/svg+xml", wav: "audio/wav", mp3: "audio/mpeg", zip: "application/zip", json: "application/json", sh: "text/x-sh" };
const file = (name, data) => new File([data], name, { type: TYPES[name.split(".").pop()] ?? "", lastModified: 1_760_000_000_000 });

/** Starts the binary on an empty folder. Resolves once it answers. */
export async function serve({ port, bin = process.env.VAULTSPACE_BIN ?? resolve(web, "../bin/vaultspace"), dir = mkdtempSync(join(tmpdir(), "vaultspace-demo-")) }) {
  const origin = `http://localhost:${port}`;
  const start = async () => {
    const child = spawn(bin, [], { env: { PATH: process.env.PATH, VAULTSPACE_ADDR: `127.0.0.1:${port}`, VAULTSPACE_PUBLIC_ORIGIN: origin, VAULTSPACE_DATA_DIR: dir }, stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    child.stderr.on("data", (d) => (said += d));
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`The server stopped: ${said}`);
      if (await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false)) return child;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("The server does not answer.");
  };
  let child = await start();
  const stop = () => new Promise((r) => { child.once("exit", r); child.kill("SIGTERM"); });
  return { origin, dir, stop, restart: async (between) => { await stop(); between(); child = await start(); }, end: async () => { await stop(); rmSync(dir, { recursive: true, force: true }); } };
}

/** Fills a running server with three people and what they keep and share. */
export async function fill(server) {
  const vite = await createServer({ root: web, configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true } });
  try {
    const { Api } = await vite.ssrLoadModule("/src/lib/api.ts"), { MapMemory } = await vite.ssrLoadModule("/src/lib/memory.ts"), { registerAccount } = await vite.ssrLoadModule("/src/lib/vault.ts");
    const join = async (email) => {
      const jar = new Map();
      const api = new Api(server.origin, async (url, init = {}) => {
        const headers = new Headers(init.headers);
        if (jar.size) headers.set("Cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
        headers.set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36");
        const res = await fetch(url.replace("//localhost:", "//127.0.0.1:"), { ...init, headers });
        for (const c of res.headers.getSetCookie()) { const [k, ...v] = c.split(";")[0].split("="); jar.set(k, v.join("=")); }
        return res;
      });
      return registerAccount(api, email, PASSWORD, { memory: new MapMemory() });
    };
    const [{ vault: v, recoveryKey }, { vault: mira }, { vault: jonas }] = [await join(PEOPLE.demo), await join(PEOPLE.mira), await join(PEOPLE.jonas)];
    const folders = new Map([["", v.rootId]]), ids = new Map(), ages = [];
    const folder = async (path) => {
      if (!folders.has(path)) { const cut = path.lastIndexOf("/"); folders.set(path, await v.createFolder(await folder(cut < 0 ? "" : path.slice(0, cut)), path.slice(cut + 1))); }
      return folders.get(path);
    };
    for (const [where, name, data, days] of files()) { const id = await v.uploadNew(await folder(where), file(name, data)); ids.set(name, id); ages.push([id, days]); }
    const list = ids.get("Reading list.txt");
    await v.uploadVersion(list, file("Reading list.txt", "The Summer Book\nA Month in the Country (read)\nInvisible Cities\nThe Living Mountain\nThe Peregrine\n"));
    await v.uploadVersion(list, file("Reading list.txt", "The Summer Book (read)\nA Month in the Country (read)\nInvisible Cities\nThe Living Mountain\nThe Peregrine\nTrain Dreams\n"));
    await v.uploadVersion(ids.get("Household budget.csv"), file("Household budget.csv", table(7, 10)));
    const know = async (who, email, compared) => { const { person } = await who.findPerson(email); if (compared) await who.markVerified(person.id, true); return person; };
    const m = await know(v, PEOPLE.mira, true), j = await know(v, PEOPLE.jonas, false);
    await v.share(folders.get("Flat"), m, "editor"); await v.share(folders.get("Shared projects"), m, "viewer"); await v.share(folders.get("Shared projects"), j, "editor"); await v.share(ids.get("Coast 03.png"), j, "viewer");
    const kitchen = await mira.createFolder(mira.rootId, "Recipes");
    await mira.uploadNew(kitchen, file("Lentil soup.md", "# Lentil soup\n\n- 200 g red lentils\n- 1 onion\n- 1 lemon\n\nSoften the onion, add the lentils and a litre of water, and wait 25 minutes.\n"));
    await mira.uploadNew(kitchen, file("Flatbread.txt", "Flour, water, salt, oil. Rest 20 minutes. Hot pan.\n"));
    await mira.share(kitchen, await know(mira, PEOPLE.demo, true), "viewer");
    const map = await jonas.uploadNew(jonas.rootId, file("Trail map.png", coast(4242, [150, 178, 170], [236, 226, 200], [70, 94, 76])));
    await jonas.share(map, await know(jonas, PEOPLE.demo, false), "editor");
    await v.createLink(ids.get("Coast 01.png"), server.origin, { days: 7, password: "a sample password" });
    await v.createLink(ids.get("Garden plan.md"), server.origin, { days: 30, maxDownloads: 5 });
    await v.createLink(ids.get("Seeds.csv"), server.origin, { days: 1 });
    await v.setPin(folders.get("Flat"), true); await v.setPin(list, true);
    const old = await v.uploadNew(v.rootId, file("Old phone backup.zip", noise(1_200_000, 9)));
    await v.trash(old);
    await v.trash(await v.uploadNew(await folder("Papers"), file("Draft letter.txt", "Dear nobody,\n")));
    await v.download(ids.get("Coast 02.png")); await v.download(ids.get("Tax notes.md"));
    // Everything was made a second ago. The dates shown in lists are plain columns, so they can be set back.
    await server.restart(() => {
      const db = new DatabaseSync(join2(server.dir, "vaultspace.db")), back = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
      for (const [id, days] of ages) { db.prepare("UPDATE nodes SET created_at = ?, updated_at = ? WHERE id = ?").run(back(days), back(days), id); db.prepare("UPDATE versions SET created_at = ? WHERE node_id = ?").run(back(days), id); }
      db.prepare("UPDATE nodes SET updated_at = ? WHERE id = ?").run(back(1.2), list);
      for (const [n, d] of [[1, 21], [2, 8], [3, 1.2]]) db.prepare("UPDATE versions SET created_at = ? WHERE node_id = ? AND number = ?").run(back(d), list, n);
      for (let i = 0; i < 3; i++) db.prepare("UPDATE nodes AS f SET updated_at = COALESCE((SELECT MAX(c.updated_at) FROM nodes c WHERE c.parent_id = f.id), f.updated_at), created_at = COALESCE((SELECT MIN(c.created_at) FROM nodes c WHERE c.parent_id = f.id), f.created_at) WHERE f.id IN (SELECT parent_id FROM nodes)").run();
      db.prepare("UPDATE grants SET created_at = ?").run(back(40));
      db.close();
    });
    return { recoveryKey, ids, folders };
  } finally {
    await vite.close();
  }
}
const join2 = (...a) => resolve(...a);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await serve({ port: Number(process.argv[2] ?? 7354) });
  const { recoveryKey } = await fill(server);
  console.log(`${server.origin}\n  email         ${PEOPLE.demo}   (also ${PEOPLE.mira}, ${PEOPLE.jonas})\n  password      ${PASSWORD}\n  recovery key  ${recoveryKey}\n\nCtrl-C stops it and deletes the data.`);
  for (const s of ["SIGINT", "SIGTERM"]) process.once(s, () => void server.end().then(() => process.exit(0)));
}
