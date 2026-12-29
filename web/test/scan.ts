/** Looks for a secret in raw bytes in every encoding it could plausibly leak in. */
export function needles(secret: string | Uint8Array): Map<string, Buffer> {
  const raw = Buffer.from(secret as string);
  const out = new Map<string, Buffer>([["raw", raw]]);
  if (typeof secret === "string") {
    out.set("utf-16le", Buffer.from(secret, "utf16le"));
    out.set("utf-16be", Buffer.from(secret, "utf16le").swap16());
    const pct = encodeURIComponent(secret);
    if (pct !== secret) out.set("percent-encoded", Buffer.from(pct));
    const js = JSON.stringify(secret).slice(1, -1);
    if (js !== secret) out.set("json-escaped", Buffer.from(js));
  }
  out.set("hex", Buffer.from(raw.toString("hex")));
  out.set("HEX", Buffer.from(raw.toString("hex").toUpperCase()));
  // In base64 the text depends on the position modulo 3; cut the ends that depend on neighbours.
  for (let shift = 0; shift < 3; shift++) {
    for (const enc of ["base64", "base64url"] as const) {
      const s = Buffer.concat([Buffer.alloc(shift), raw]).toString(enc).replace(/=+$/, "");
      out.set(`${enc}+${shift}`, Buffer.from(s.slice(shift ? 4 : 0, s.length - (s.length % 4 || 4))));
    }
  }
  return out;
}

export function findLeaks(secrets: Record<string, string | Uint8Array>, places: Record<string, Buffer>): string[] {
  const hits: string[] = [];
  for (const [label, secret] of Object.entries(secrets)) {
    for (const [enc, n] of needles(secret)) {
      if (n.length < 5) throw new Error(`${label} is too short to search for reliably as ${enc}`);
      for (const [place, data] of Object.entries(places)) if (data.includes(n)) hits.push(`${label} (${enc}) in ${place}`);
    }
  }
  return hits;
}
