/** Writes a plain ZIP archive without compression, in memory. Names are UTF-8. */
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry { path: string; data: Blob; at: Date }

/** Everything has to fit in memory anyway, so the 32-bit form of the format is enough. */
export const ZIP_MAX_BYTES = 1024 ** 3;

export async function zip(entries: ZipEntry[]): Promise<Blob> {
  if (entries.length > 65_000) throw new Error("Too many files for one archive.");
  const out: BlobPart[] = [], central: Uint8Array<ArrayBuffer>[] = [];
  let at = 0;
  for (const e of entries) {
    const name = new TextEncoder().encode(e.path), crc = crc32(new Uint8Array(await e.data.arrayBuffer())), size = e.data.size;
    const y = Math.max(1980, e.at.getFullYear());
    const date = ((y - 1980) << 9) | ((e.at.getMonth() + 1) << 5) | e.at.getDate();
    const time = (e.at.getHours() << 11) | (e.at.getMinutes() << 5) | (e.at.getSeconds() >> 1);
    // Version 2.0, UTF-8 names, stored.
    const common = (v: DataView, o: number) => {
      v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); v.setUint16(o + 4, 0, true); v.setUint16(o + 6, time, true); v.setUint16(o + 8, date, true);
      v.setUint32(o + 10, crc, true); v.setUint32(o + 14, size, true); v.setUint32(o + 18, size, true); v.setUint16(o + 22, name.length, true);
    };
    const local = new Uint8Array(30 + name.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); common(lv, 4); local.set(name, 30);
    const dir = new Uint8Array(46 + name.length), dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); common(dv, 6); dv.setUint32(42, at, true); dir.set(name, 46);
    out.push(local, e.data);
    central.push(dir);
    at += local.length + size;
  }
  const end = new Uint8Array(22), ev = new DataView(end.buffer), dirSize = central.reduce((n, c) => n + c.length, 0);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true); ev.setUint32(12, dirSize, true); ev.setUint32(16, at, true);
  return new Blob([...out, ...central, end], { type: "application/zip" });
}
