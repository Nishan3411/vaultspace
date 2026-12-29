"use client";

import {
  CircleAlert, Download, File, FileUp, Folder, FolderInput, History, Link2, LogOut, Pencil, RefreshCw, Trash2, UserRoundPlus, Users,
} from "lucide-react";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import type { Item } from "@/lib/vault";
import { LinkDialog, MoveDialog, NameDialog, ShareDialog, VersionsDialog } from "./dialogs";
import { Menu, type MenuItem } from "./menu";
import { useSession, useVault } from "./session";
import { useToast } from "./toast";
import { useTransfers } from "./transfers";
import { formatBytes, formatWhen, saveBlob } from "./ui";

type Open = { kind: "rename" | "move" | "share" | "link" | "versions"; item: Item } | null;

export function useDownload() {
  const vault = useVault();
  const { start } = useTransfers();
  return (id: string, name: string, version?: number) =>
    start("down", name, async (p, s) => {
      const f = await vault.download(id, version, p, s);
      saveBlob(f.blob, version === undefined ? f.name : f.name.replace(/(\.[^.]*)?$/, (ext) => ` (version ${version})${ext}`));
    });
}

export function ItemTable({ items, reload, shared }: { items: Item[]; reload: () => void; shared?: boolean }) {
  const vault = useVault();
  const { refresh } = useSession();
  const toast = useToast();
  const { start } = useTransfers();
  const download = useDownload();
  const [open, setOpen] = useState<Open>(null);
  const picker = useRef<HTMLInputElement>(null);
  const target = useRef<Item | null>(null);

  const act = (fn: () => Promise<unknown>, said: string) => async () => {
    try {
      await fn();
      toast.say(said);
    } catch (e) {
      toast.fail(e);
    }
    reload();
  };

  const menu = (it: Item): MenuItem[] => {
    const s = 18, owner = it.role === "owner", edit = it.role !== "viewer", top = shared && !owner;
    const out: MenuItem[] = [];
    if (it.kind === "file" && !it.problem) {
      out.push({ label: "Download", icon: <Download size={s} />, run: () => void download(it.id, it.name) });
      if (edit) out.push({ label: "Upload new version", icon: <FileUp size={s} />, run: () => { target.current = it; picker.current?.click(); } });
      out.push({ label: "Versions and integrity", icon: <History size={s} />, run: () => setOpen({ kind: "versions", item: it }) });
    }
    if (owner && !it.problem) {
      if (out.length) out.push("divider");
      out.push({ label: "Share with people", icon: <UserRoundPlus size={s} />, run: () => setOpen({ kind: "share", item: it }) });
      if (it.kind === "file") out.push({ label: "Create a link", icon: <Link2 size={s} />, run: () => setOpen({ kind: "link", item: it }) });
      if (it.rotationDue) out.push({ label: "Replace keys now", icon: <RefreshCw size={s} />, run: () => void act(() => vault.rotate(it.id), "Keys replaced")() });
    }
    if (edit) {
      if (out.length) out.push("divider");
      if (!it.problem) out.push({ label: "Rename", icon: <Pencil size={s} />, run: () => setOpen({ kind: "rename", item: it }) });
      if (!top) {
        if (!it.problem) out.push({ label: "Move", icon: <FolderInput size={s} />, run: () => setOpen({ kind: "move", item: it }) });
        out.push({ label: "Move to trash", icon: <Trash2 size={s} />, run: () => void act(() => vault.trash(it.id), `Moved ${it.name} to the trash`)() });
      }
    }
    if (top) out.push({ label: "Leave this share", icon: <LogOut size={s} />, run: () => void act(() => vault.leave(it.id), `You no longer have access to ${it.name}`)() });
    return out;
  };

  const done = () => { setOpen(null); reload(); };
  return (
    <>
      <table className="list">
        <thead><tr><th scope="col">Name</th><th scope="col">{shared ? "Shared by" : "Access"}</th><th scope="col" className="num">Size</th><th scope="col">Changed</th><th scope="col" className="act"><span className="sr">Actions</span></th></tr></thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.id}>
              <td><ItemName item={it} open={() => void download(it.id, it.name)} /></td>
              <td className="meta"><Access item={it} shared={shared} /></td>
              <td className="num meta">{it.kind === "file" && !it.problem ? formatBytes(it.size) : ""}</td>
              <td className="when meta">{formatWhen(it.updatedAt)}</td>
              <td className="act"><Menu label={`Actions for ${it.name}`} items={menu(it)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <input ref={picker} type="file" hidden data-testid="version-input" onChange={(e) => {
        const f = e.target.files?.[0], it = target.current;
        e.target.value = "";
        if (f && it) void start("up", it.name, (p, s) => vault.uploadVersion(it.id, f, p, s)).then(() => { reload(); void refresh(); });
      }} />
      {open?.kind === "rename" && <NameDialog title={`Rename ${open.item.name}`} label="Name" initial={open.item.name} cta="Rename" onClose={() => setOpen(null)} submit={async (n) => { await vault.rename(open.item.id, n); done(); }} />}
      {open?.kind === "move" && <MoveDialog item={open.item} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === "share" && <ShareDialog item={open.item} onClose={done} />}
      {open?.kind === "link" && <LinkDialog item={open.item} onClose={done} />}
      {open?.kind === "versions" && <VersionsDialog item={open.item} onClose={done} />}
    </>
  );
}

function ItemName({ item, open }: { item: Item; open: () => void }) {
  if (item.problem) {
    return <span className="name-cell"><CircleAlert size={22} aria-hidden /><span><strong>{item.name}</strong><br /><span className="small soft">{item.problem}</span></span></span>;
  }
  return (
    <span className="name-cell">
      {item.kind === "folder" ? <Folder size={22} className="folder" aria-hidden /> : <File size={22} className="file" aria-hidden />}
      {item.kind === "folder"
        ? <Link className="name-link" href={`/drive?f=${item.id}`}>{item.name}</Link>
        : <button type="button" className="name-link" onClick={open} title="Download">{item.name}</button>}
    </span>
  );
}

function Access({ item, shared }: { item: Item; shared?: boolean }) {
  const tags: ReactNode[] = [];
  if (shared) tags.push(<span key="by">{item.sharedBy} </span>);
  if (item.role !== "owner") tags.push(<span key="r" className="tag">{item.role === "editor" ? "Can edit" : "Can view"}</span>);
  if (item.grantCount > 0) tags.push(<span key="g" className="tag good"><Users size={13} aria-hidden />{item.grantCount} {item.grantCount === 1 ? "person" : "people"}</span>);
  if (item.linkCount > 0) tags.push(<span key="l" className="tag"><Link2 size={13} aria-hidden />{item.linkCount} {item.linkCount === 1 ? "link" : "links"}</span>);
  if (item.rotationDue) tags.push(<span key="k" className="tag warn">Keys need replacing</span>);
  return tags.length ? <span className="row">{tags}</span> : null;
}
