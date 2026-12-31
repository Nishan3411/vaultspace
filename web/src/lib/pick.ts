import type { FileSource } from "./vault";

export interface Picked { file: FileSource & { blob?: Blob }; dirs: string[] }

export const picked = (list: Iterable<File>): Picked[] =>
  [...list].map((f) => ({ file: named(f, f.name), dirs: (f.webkitRelativePath || "").split("/").slice(0, -1).filter(Boolean) }));

export function named(f: File, name: string): FileSource & { blob: Blob } {
  return { name, size: f.size, type: f.type, lastModified: f.lastModified, slice: (a, b) => f.slice(a, b), blob: f };
}

/** Reads dropped files and whole folders. The entries must be taken before the first await. */
export async function dropped(d: DataTransfer): Promise<Picked[]> {
  const entries = [...d.items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
  if (!entries.length) return picked(d.files);
  const out: Picked[] = [];
  const walk = async (e: FileSystemEntry, dirs: string[]): Promise<void> => {
    if (e.isFile) {
      const f = await new Promise<File>((ok, no) => (e as FileSystemFileEntry).file(ok, no));
      if (f.name !== ".DS_Store") out.push({ file: named(f, f.name), dirs });
      return;
    }
    const reader = (e as FileSystemDirectoryEntry).createReader();
    for (;;) { // answers come in batches of at most 100
      const part = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (!part.length) return;
      for (const x of part) await walk(x, [...dirs, e.name]);
    }
  };
  for (const e of entries) await walk(e, []);
  return out;
}

/** "Letter.pdf" becomes "Letter (2).pdf", or the next free number. */
export function freeName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) if (!taken.has(`${stem} (${n})${ext}`)) return `${stem} (${n})${ext}`;
}
