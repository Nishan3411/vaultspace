"use client";

import { Download, ExternalLink, FileUp, FolderInput, History, Link2, LogOut, PanelRight, Pencil, Pin, PinOff, RefreshCw, Trash2, UserRoundPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import type { Item } from "@/lib/vault";
import { zip, ZIP_MAX_BYTES, type ZipEntry } from "@/lib/zip";
import { LinkDialog, MoveDialog, NameDialog, ShareDialog } from "./dialogs";
import { folderLink, useDrive } from "./drive";
import type { MenuItem } from "./menu";
import { useVault } from "./session";
import { useToast } from "./toast";
import { useTransfers } from "./transfers";
import { count, formatBytes, saveBlob } from "./ui";

export function useDownload() {
  const vault = useVault();
  const { start } = useTransfers();
  const one = (id: string, name: string, version?: number, size?: number) =>
    start("down", version === undefined ? name : `${name}, version ${version}`, async (p, s) => {
      const f = await vault.download(id, version, p, s);
      saveBlob(f.blob, version === undefined ? f.name : f.name.replace(/(\.[^.]*)?$/, (ext) => ` (version ${version})${ext}`));
    }, size);
  /** Several items, or a folder, become one archive that is put together in this browser. */
  const many = (items: Item[]) => {
    const name = items.length === 1 ? `${items[0].name}.zip` : `VaultSpace ${new Date().toISOString().slice(0, 10)}.zip`;
    return start("down", name, async (p, s) => {
      const files: { item: Item; path: string }[] = [], used = new Set<string>();
      const walk = async (list: Item[], at: string): Promise<void> => {
        for (const i of list) {
          s.throwIfAborted();
          if (i.problem) throw new Error(`${i.name}: ${i.problem}`);
          if (i.kind === "folder") await walk(await vault.list(i.id), `${at}${i.name}/`);
          else { let path = at + i.name; for (let n = 2; used.has(path); n++) path = `${at}${n} ${i.name}`; used.add(path); files.push({ item: i, path }); }
        }
      };
      await walk(items, "");
      const total = files.reduce((n, f) => n + f.item.size, 0);
      if (!files.length) throw new Error("There are no files in there.");
      if (total > ZIP_MAX_BYTES) throw new Error(`Together these files have ${formatBytes(total)}. An archive is put together in memory, so the limit is ${formatBytes(ZIP_MAX_BYTES)}.`);
      const chunks = files.reduce((n, f) => n + f.item.sealed.chunks, 0), out: ZipEntry[] = [];
      let before = 0;
      for (const f of files) {
        const d = await vault.download(f.item.id, undefined, (n) => p(before + n, chunks), s);
        before += f.item.sealed.chunks;
        out.push({ path: f.path, data: d.blob, at: new Date(f.item.updatedAt) });
      }
      saveBlob(await zip(out), name);
    });
  };
  return { one, many };
}

type Open = { kind: "rename" | "share" | "link"; item: Item } | { kind: "move"; items: Item[] } | null;

/** Everything that can be done with items, the same from a menu, the keyboard, the details and the viewer. */
export function useActions({ onDetails, onGone }: { onDetails?: (i: Item) => void; onGone?: () => void } = {}) {
  const vault = useVault();
  const drive = useDrive();
  const toast = useToast();
  const router = useRouter();
  const { start } = useTransfers();
  const download = useDownload();
  const [open, setOpen] = useState<Open>(null);
  const [, redraw] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const target = useRef<Item | null>(null);

  const attempt = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast.fail(e);
    }
    drive.changed();
  };
  const what = (l: Item[]) => (l.length === 1 ? l[0].name : count(l.length, "item"));

  const trash = (items: Item[]) => attempt(async () => {
    for (const i of items) await vault.trash(i.id);
    toast.say(`Moved ${what(items)} to the trash`, () => void attempt(async () => { for (const i of items) await vault.restore(i.id); toast.say(`Restored ${what(items)}`); }));
    onGone?.();
  });
  const move = async (items: Item[], to: string, name: string) => {
    const going = items.filter((i) => i.id !== to && i.parentId !== to), from = new Map(going.map((i) => [i.id, i.parentId]));
    if (!going.length) return;
    try {
      for (const i of going) await vault.move(i.id, to);
    } finally {
      drive.changed();
    }
    toast.say(`Moved ${what(going)} to ${name}`, () => void attempt(async () => { for (const i of going) await vault.move(i.id, from.get(i.id)!); toast.say(`Moved ${what(going)} back`); }));
  };
  const save = (items: Item[]) => void (items.length === 1 && items[0].kind === "file" ? download.one(items[0].id, items[0].name, undefined, items[0].size) : download.many(items));
  const pin = (i: Item, on: boolean) => vault.setPin(i.id, on).then(() => { toast.say(on ? `Pinned ${i.name} to your vault` : `Unpinned ${i.name}`); redraw((n) => n + 1); drive.changed(); }, toast.fail);
  const see = (i: Item) => router.push(i.kind === "folder" ? folderLink(i.id, vault.rootId) : `/view?f=${i.id}`);

  /** `top` marks an item in the list of things shared with you, where it can be left but not moved. */
  const menuFor = (items: Item[], { top, here }: { top?: boolean; here?: boolean } = {}): MenuItem[] => {
    const s = 17, out: MenuItem[] = [];
    const clean = items.every((i) => !i.problem), edit = items.every((i) => i.role !== "viewer");
    const group = (...l: (MenuItem | false | undefined)[]) => { const have = l.filter((x): x is MenuItem => !!x); if (have.length) { if (out.length) out.push("divider"); out.push(...have); } };
    if (items.length > 1) {
      group(clean && { label: `Download ${items.length} as ZIP`, icon: <Download size={s} />, run: () => save(items) });
      group(edit && clean && !top && { label: "Move", icon: <FolderInput size={s} />, run: () => setOpen({ kind: "move", items }) },
        edit && !top && { label: "Move to trash", icon: <Trash2 size={s} />, keys: "Del", bad: true, run: () => void trash(items) });
      return out;
    }
    const it = items[0], owner = it.role === "owner", guestTop = top && !owner, file = it.kind === "file";
    if (clean) {
      group(!here && { label: "Open", icon: <ExternalLink size={s} />, keys: "Enter", run: () => see(it) }, onDetails && { label: "Details", icon: <PanelRight size={s} />, run: () => onDetails(it) });
      group({ label: file ? "Download" : "Download as ZIP", icon: <Download size={s} />, run: () => save(items) },
        file && edit && { label: "Upload new version", icon: <FileUp size={s} />, run: () => { target.current = it; picker.current?.click(); } },
        file && { label: "Versions and integrity", icon: <History size={s} />, run: () => router.push(`/versions?f=${it.id}`) });
      if (owner) {
        const on = vault.pins().includes(it.id);
        group({ label: "Share with people", icon: <UserRoundPlus size={s} />, run: () => setOpen({ kind: "share", item: it }) },
          file && { label: "Create a link", icon: <Link2 size={s} />, run: () => setOpen({ kind: "link", item: it }) },
          it.rotationDue && { label: "Replace keys now", icon: <RefreshCw size={s} />, run: () => void attempt(async () => { await vault.rotate(it.id); toast.say("Keys replaced"); }) },
          { label: on ? "Unpin" : "Pin to your vault", icon: on ? <PinOff size={s} /> : <Pin size={s} />, run: () => void pin(it, !on) });
      }
    }
    group(edit && clean && { label: "Rename", icon: <Pencil size={s} />, keys: "F2", run: () => setOpen({ kind: "rename", item: it }) },
      edit && clean && !guestTop && { label: "Move", icon: <FolderInput size={s} />, run: () => setOpen({ kind: "move", items }) },
      edit && !guestTop && { label: "Move to trash", icon: <Trash2 size={s} />, keys: "Del", bad: true, run: () => void trash(items) },
      guestTop && { label: "Leave this share", icon: <LogOut size={s} />, bad: true, run: () => void attempt(async () => { await vault.leave(it.id); toast.say(`You no longer have access to ${it.name}`); onGone?.(); }) });
    return out;
  };

  const shut = () => { setOpen(null); drive.changed(); };
  const parts: ReactNode = (
    <>
      <input ref={picker} type="file" hidden data-testid="version-input" onChange={(e) => {
        const f = e.target.files?.[0], it = target.current;
        e.target.value = "";
        if (f && it) void start("up", it.name, (p, s) => vault.uploadVersion(it.id, f, p, s), f.size).then(drive.changed);
      }} />
      {open?.kind === "rename" && <NameDialog title={`Rename ${open.item.name}`} label="Name" initial={open.item.name} cta="Rename" onClose={() => setOpen(null)} submit={async (n) => {
        const { id, name } = open.item;
        await vault.rename(id, n);
        toast.say(`Renamed to ${n.trim()}`, () => void attempt(() => vault.rename(id, name)));
        shut();
      }} />}
      {open?.kind === "move" && <MoveDialog items={open.items} onClose={() => setOpen(null)} onDone={async (to, name) => { await move(open.items, to, name); setOpen(null); }} />}
      {open?.kind === "share" && <ShareDialog item={open.item} onClose={shut} />}
      {open?.kind === "link" && <LinkDialog item={open.item} onClose={shut} />}
    </>
  );
  return {
    parts, menuFor, trash, move: (items: Item[], to: string, name: string) => move(items, to, name).catch(toast.fail), save, see,
    rename: (item: Item) => setOpen({ kind: "rename", item }), share: (item: Item) => setOpen({ kind: "share", item }), link: (item: Item) => setOpen({ kind: "link", item }), moveTo: (items: Item[]) => setOpen({ kind: "move", items }),
  };
}
