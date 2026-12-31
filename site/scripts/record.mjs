// Records what a real server stores for a few sample files: data/stored.json, used by the comparison on the front page.
//   node scripts/record.mjs        (needs ../bin/vaultspace and ../web/node_modules)
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fill, serve } from "../../web/scripts/demo.mjs";

const server = await serve({ port: 7357 }), { ids, folders } = await fill(server);
const db = new DatabaseSync(join(server.dir, "vaultspace.db"), { readOnly: true });
const row = (name, id, kind, when) => {
  const n = db.prepare("SELECT enc_name FROM nodes WHERE id = ?").get(id);
  const c = kind === "file" ? db.prepare("SELECT c.cipher_bytes AS bytes, c.chunk_count AS n FROM versions v JOIN contents c ON c.id = v.content_id WHERE v.node_id = ? ORDER BY v.number DESC LIMIT 1").get(id) : { bytes: 0, n: 0 };
  return { name, kind, size: c.bytes - c.n * 40, sealed: n.enc_name, bytes: c.bytes, when };
};
const rows = [
  row("Flat", folders.get("Flat"), "folder", "28 Dec"), row("Papers", folders.get("Papers"), "folder", "19 Dec"),
  ...[["Coast 03.png", "26 Nov"], ["Household budget.csv", "28 Dec"], ["Rental agreement (sample).pdf", "24 Jul"], ["Interview, part 1.mp3", "22 Oct"], ["Tax notes.md", "19 Dec"], ["Certificates.zip", "6 Mar"]].map(([n, w]) => row(n, ids.get(n), "file", w)),
];
db.close();
await server.end();
writeFileSync(resolve(import.meta.dirname, "../data/stored.json"), `${JSON.stringify(rows, null, 1)}\n`);
console.log(`${rows.length} rows`);
