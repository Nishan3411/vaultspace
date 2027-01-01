"use client";

import { ShieldCheck, UserRoundPlus, X } from "lucide-react";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { KIND_NAME, kindOf } from "@/lib/kinds";
import { setPrefs, usePrefs } from "@/lib/prefs";
import type { IntegrityReport, Item } from "@/lib/vault";
import { folderLink, useDrive } from "./drive";
import { Plate } from "./glyph";
import { useVault } from "./session";
import { Button, count, formatBytes, formatWhen, Notice, useAction } from "./ui";

/** A panel at the side whose width can be dragged, or set with the arrow keys. */
export function Side({ label, children, onClose }: { label: string; children: ReactNode; onClose: () => void }) {
  const { detailsWidth: w } = usePrefs();
  const from = useRef<{ x: number; w: number } | null>(null);
  const set = (v: number) => setPrefs({ detailsWidth: Math.max(260, Math.min(520, Math.round(v))) });
  return (
    <aside className="side" aria-label={label} style={{ width: w }}>
      <div className="side-grip" role="separator" aria-orientation="vertical" aria-label="Width of the details" tabIndex={0} aria-valuenow={w} aria-valuemin={260} aria-valuemax={520}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = { x: e.clientX, w }; }}
        onPointerMove={(e) => { if (from.current) set(from.current.w + from.current.x - e.clientX); }}
        onPointerUp={() => { from.current = null; }}
        onKeyDown={(e) => { if (e.key === "ArrowLeft") set(w + 20); else if (e.key === "ArrowRight") set(w - 20); else return; e.preventDefault(); }} />
      <div className="side-body">
        <button type="button" className="icon-btn side-close" aria-label="Close details" onClick={onClose}><X size={17} /></button>
        {children}
      </div>
    </aside>
  );
}

/** Reads every version back and checks it. The result belongs to one item. */
export function IntegrityCheck({ item }: { item: Item }) {
  const vault = useVault();
  const [report, setReport] = useState<IntegrityReport | null>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const { busy, error, run } = useAction();
  return (
    <div className="stack close">
      {report && (
        <Notice kind="good">
          <p>All {count(report.chunks, "chunk")} ({formatBytes(report.bytes)}) in {count(report.versions, "version")} are intact.</p>
          <p>Signed by {report.authors.map((a) => `${a.email} (${a.email === vault.me.email ? "you" : a.verified ? "fingerprint compared" : "fingerprint not compared"})`).join(", ")}.</p>
        </Notice>
      )}
      {error && <Notice kind="bad"><p>{error}</p></Notice>}
      {busy && progress && <progress className="meter" value={progress[0]} max={progress[1]} aria-label="Checking" />}
      <div><Button className="small" icon={<ShieldCheck size={16} />} busy={busy} onClick={() => { setReport(null); void run(async () => setReport(await vault.verifyFile(item.id, (a, b) => setProgress([a, b])))); }}>Check integrity</Button></div>
    </div>
  );
}

export function DetailsOf({ item, onShare, plain }: { item: Item; onShare?: (i: Item) => void; plain?: boolean }) {
  const vault = useVault();
  const drive = useDrive();
  const more = drive.at(item.id);
  const owner = item.role === "owner";
  const facts: [string, ReactNode][] = [
    ["Kind", item.kind === "folder" ? "Folder" : KIND_NAME[kindOf(item)]],
    ...(item.kind === "file" ? [["Size", formatBytes(item.size)] as [string, ReactNode]] : []),
    ["Changed", formatWhen(item.updatedAt)],
    ...(more ? [["Added", formatWhen(more.createdAt)] as [string, ReactNode]] : []),
    ...(more ? [["In", <Link key="p" className="textlink" href={folderLink(item.parentId, vault.rootId)}>{more.path.at(-1)?.name}</Link>] as [string, ReactNode]] : []),
    ...(item.sharedBy ? [["Shared by", item.sharedBy] as [string, ReactNode]] : []),
    ...(item.kind === "file" ? [["Versions", <Link key="v" className="textlink" href={`/versions?f=${item.id}`}>{more ? count(more.versions, "version") : `Version ${item.version}`}</Link>] as [string, ReactNode]] : []),
  ];
  return (
    <div className="details">
      {!plain && <><Plate item={item} /><h2 className="wrap">{item.name}</h2></>}
      {item.problem && <Notice kind="bad"><p>{item.problem}</p></Notice>}
      <dl className="facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {owner && item.id !== vault.rootId && (
        <section>
          <h3>Who can open it</h3>
          <ul className="who-list">
            <li>You</li>
            {more?.readers.map((g) => <li key={g.user.id}><span className="wrap">{g.user.email}</span> <span className="soft">{g.role === "editor" ? "can edit" : "can view"}{g.via && <>, through <Link className="textlink" href={folderLink(g.via.id, vault.rootId)}>{g.via.name}</Link></>}</span></li>)}
            {item.linkCount > 0 && <li>Anyone with {item.linkCount === 1 ? "the link" : `one of ${item.linkCount} links`}</li>}
          </ul>
          {onShare && !item.problem && <Button className="small" icon={<UserRoundPlus size={16} />} onClick={() => onShare(item)}>Share</Button>}
        </section>
      )}
      <section className="serverside">
        <h3>What the server holds</h3>
        <dl className="facts">
          <div><dt>Name</dt><dd className="cipher">{item.sealed.name}</dd></div>
          {item.kind === "file" && <div><dt>Content</dt><dd>{count(item.sealed.chunks, "encrypted chunk")}, {item.sealed.bytes.toLocaleString()} bytes</dd></div>}
          <div><dt>In the clear</dt><dd>that it is a {item.kind}, where it sits in the tree, and when it changed</dd></div>
        </dl>
      </section>
      {item.kind === "file" && !item.problem && <section><h3>Integrity</h3><IntegrityCheck key={item.id} item={item} /></section>}
    </div>
  );
}

export function DetailsOfMany({ items }: { items: Item[] }) {
  const drive = useDrive();
  const files = items.filter((i) => i.kind === "file");
  return (
    <div className="details">
      <h2>{count(items.length, "item")} selected</h2>
      <dl className="facts">
        <div><dt>Files</dt><dd>{files.length}, {formatBytes(files.reduce((n, i) => n + i.size, 0))}</dd></div>
        <div><dt>Folders</dt><dd>{items.length - files.length}</dd></div>
        <div><dt>Shared</dt><dd>{items.filter((i) => (drive.at(i.id)?.readers.length ?? i.grantCount) > 0 || i.linkCount > 0).length}</dd></div>
      </dl>
    </div>
  );
}
