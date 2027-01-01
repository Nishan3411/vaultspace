"use client";

import { ArrowDown, ArrowUp, CircleAlert, FolderInput, Download, Link2, Trash2, Users, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { KIND_NAME, KINDS, kindOf } from "@/lib/kinds";
import { usePrefs } from "@/lib/prefs";
import { hasThumb, keepThumb } from "@/lib/thumbs";
import type { Item } from "@/lib/vault";
import { useActions } from "./actions";
import { folderLink, useDrive } from "./drive";
import { Glyph, Plate } from "./glyph";
import { Menu, MenuList, type Point } from "./menu";
import { useVault } from "./session";
import { Button, count, formatBytes, formatDay, formatWhen } from "./ui";

export type SortKey = "name" | "size" | "changed" | "kind";
export interface Sort { by: SortKey; down: boolean }
export const DRAG = "application/x-vaultspace-items";

export function sortItems<T extends Item>(items: T[], { by, down }: Sort): T[] {
  const name = (a: Item, b: Item) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const cmp: Record<SortKey, (a: Item, b: Item) => number> = {
    name, size: (a, b) => a.size - b.size || name(a, b), changed: (a, b) => a.updatedAt.localeCompare(b.updatedAt), kind: (a, b) => KINDS.indexOf(kindOf(a)) - KINDS.indexOf(kindOf(b)) || name(a, b),
  };
  // Folders stay on top whichever way the rest is sorted.
  return [...items].sort((a, b) => (a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : (down ? -1 : 1) * cmp[by](a, b)));
}

const STEP = 200;

/**
 * The list of files used by every page that shows some. Click selects, double
 * click opens, and everything also works from the keyboard and by dragging.
 */
export function Browser<T extends Item>({ items, sort, onSort, column, place, sealed, top, onDetails, onSelect, onDropFiles, canDrop, label }: {
  items: T[];
  sort?: Sort;
  onSort?: (s: Sort) => void;
  /** A third column in place of "Access". */
  column?: { head: string; cell: (i: T) => ReactNode };
  /** Where the item is, shown under its name. */
  place?: (i: T) => string;
  /** Show the ciphertext the server holds instead of names. */
  sealed?: boolean;
  top?: boolean;
  onDetails?: (i: Item) => void;
  onSelect?: (l: T[]) => void;
  onDropFiles?: (folder: Item, d: DataTransfer) => void;
  canDrop?: boolean;
  label: string;
}) {
  const vault = useVault();
  const { layout, pictures } = usePrefs();
  const actions = useActions({ onDetails });
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(STEP);
  const [at, setAt] = useState<(Point & { items: T[] }) | null>(null);
  const [over, setOver] = useState("");
  const anchor = useRef("");
  const box = useRef<HTMLDivElement>(null);

  const picked = useMemo(() => items.filter((i) => chosen.has(i.id)), [items, chosen]);
  const tell = useRef(onSelect);
  useEffect(() => { tell.current = onSelect; });
  useEffect(() => { tell.current?.(picked); }, [picked]);

  // Pictures for the grid are decrypted one by one, small ones only, and only if asked for.
  useEffect(() => {
    if (!pictures || layout !== "grid" || sealed) return;
    let live = true;
    void (async () => {
      for (const i of items.slice(0, shown)) {
        if (!live) return;
        if (i.kind === "file" && !i.problem && kindOf(i) === "picture" && i.size < 8e6 && !hasThumb(i.id, i.version)) {
          const got = await vault.download(i.id).catch(() => null);
          if (live && got) await keepThumb(i.id, i.version, got.blob);
        }
      }
    })();
    return () => { live = false; };
  }, [items, shown, pictures, layout, sealed, vault]);

  const pick = (i: T, how: { add?: boolean; range?: boolean }) => {
    const next = new Set(how.add || how.range ? chosen : []);
    if (how.range && anchor.current) {
      const a = items.findIndex((x) => x.id === anchor.current), b = items.indexOf(i);
      for (const x of items.slice(Math.min(a < 0 ? b : a, b), Math.max(a, b) + 1)) next.add(x.id);
    } else {
      if (how.add && next.has(i.id)) next.delete(i.id); else next.add(i.id);
      anchor.current = i.id;
    }
    setChosen(next);
  };
  const click = (i: T) => (e: MouseEvent) => {
    if ((e.target as Element).closest("a, button, input, label")) return;
    e.preventDefault();
    pick(i, { add: e.metaKey || e.ctrlKey, range: e.shiftKey });
  };
  const context = (i: T) => (e: MouseEvent) => {
    e.preventDefault();
    const l = chosen.has(i.id) ? picked : [i];
    if (!chosen.has(i.id)) pick(i, {});
    const r = (e.target as Element).getBoundingClientRect();
    setAt({ x: e.clientX || r.left + 20, y: e.clientY || r.bottom, items: l });
  };

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest("[role=menu], dialog")) return;
    const links = [...box.current!.querySelectorAll<HTMLElement>("[data-open]")];
    const here = links.findIndex((l) => l.closest("[data-id]")!.contains(e.target as Node));
    const now = items[here];
    const go = (n: number) => {
      const to = Math.max(0, Math.min(links.length - 1, n));
      e.preventDefault();
      links[to]?.focus();
      if (e.shiftKey && items[to]) { if (!anchor.current && now) anchor.current = now.id; pick(items[to], { range: true }); }
    };
    let across = 1;
    if (layout === "grid" && links.length) { const y = links[0].closest("[data-id]")!.getBoundingClientRect().top; across = Math.max(1, links.findIndex((l) => l.closest("[data-id]")!.getBoundingClientRect().top > y + 4)); }
    const act = picked.length && now && chosen.has(now.id) ? picked : now ? [now] : picked;
    if (e.key === "ArrowDown") go(here + across);
    else if (e.key === "ArrowUp") go(here - across);
    else if (e.key === "ArrowRight" && layout === "grid") go(here + 1);
    else if (e.key === "ArrowLeft" && layout === "grid") go(here - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(links.length - 1);
    else if (e.key === " " && now && !(e.target as Element).closest("button, input")) { e.preventDefault(); pick(now, { add: true }); }
    else if (e.key.toLowerCase() === "a" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setChosen(new Set(items.map((i) => i.id))); }
    else if (e.key === "Escape" && chosen.size) { e.preventDefault(); setChosen(new Set()); }
    else if (e.key === "F2" && act.length === 1 && act[0].role !== "viewer" && !act[0].problem) { e.preventDefault(); actions.rename(act[0]); }
    else if ((e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || e.ctrlKey))) && act.length && !top && act.every((i) => i.role !== "viewer")) { e.preventDefault(); void actions.trash(act).then(() => setChosen(new Set())); }
  };

  const drag = (i: T) => ({
    draggable: !sealed && i.role !== "viewer" && !top && !i.problem,
    onDragStart: (e: DragEvent) => {
      const l = chosen.has(i.id) ? picked : [i];
      e.dataTransfer.setData(DRAG, JSON.stringify(l.map((x) => x.id)));
      e.dataTransfer.effectAllowed = "move";
      dragged = l;
    },
    onDragEnd: () => { dragged = []; },
    ...(i.kind === "folder" && i.role !== "viewer" && canDrop ? {
      onDragOver: (e: DragEvent) => { if (accepts(e, i.id)) { e.preventDefault(); e.stopPropagation(); setOver(i.id); } },
      onDragLeave: () => setOver(""),
      onDrop: (e: DragEvent) => {
        e.preventDefault(); e.stopPropagation(); setOver("");
        if (e.dataTransfer.types.includes(DRAG)) { void actions.move(dragged, i.id, i.name); setChosen(new Set()); }
        else onDropFiles?.(i, e.dataTransfer);
      },
    } : {}),
  });

  // Each change of the view turns every row over. Two names for one animation, so that it starts again.
  const turns = useRef<"" | "a" | "b">(""), was = useRef(sealed);
  if (was.current !== sealed) { was.current = sealed; turns.current = turns.current === "a" ? "b" : "a"; }

  const open = (i: T) => {
    const inner = sealed ? <span className="cipher" key="c">{i.sealed.name.slice(0, 44)}</span> : i.name;
    if (i.problem) return <strong className="wrap" data-open tabIndex={-1}>{i.name}</strong>;
    return <Link data-open className="name-link" draggable={false} href={i.kind === "folder" ? folderLink(i.id, vault.rootId) : `/view?f=${i.id}`} aria-label={sealed ? `${i.name}, as ciphertext` : undefined}>{inner}</Link>;
  };
  const box1 = (i: T) => (
    <label className="tick"><input type="checkbox" checked={chosen.has(i.id)} aria-label={`Select ${i.name}`} onChange={() => undefined} onClick={(e) => pick(i, { add: true, range: e.shiftKey })} /></label>
  );
  const menu = (i: T) => <Menu label={`Actions for ${i.name}`} items={() => actions.menuFor([i], { top })} />;
  const head = (by: SortKey, text: string, cls?: string) => (
    <th scope="col" className={cls} aria-sort={sort?.by === by ? (sort.down ? "descending" : "ascending") : undefined}>
      {onSort && sort ? <button type="button" className="sort" onClick={() => onSort({ by, down: sort.by === by ? !sort.down : by !== "name" && by !== "kind" })}>{text}{sort.by === by && (sort.down ? <ArrowDown size={13} aria-hidden /> : <ArrowUp size={13} aria-hidden />)}</button> : text}
    </th>
  );
  const page = items.slice(0, shown);
  const all = picked.length > 0 && picked.length === items.length;
  const size = picked.reduce((n, i) => n + i.size, 0);

  return (
    <div className="browser" ref={box} onKeyDown={keys} data-sealed={sealed || undefined} data-turn={turns.current || undefined}>
      {layout === "list" ? (
        <table className="list files" aria-label={label}>
          <thead><tr>
            <th scope="col" className="pick"><label className="tick"><input type="checkbox" aria-label="Select all" checked={all} ref={(n) => { if (n) n.indeterminate = picked.length > 0 && !all; }} onChange={() => setChosen(all ? new Set() : new Set(items.map((i) => i.id)))} /></label></th>
            {head("name", "Name")}<th scope="col">{column?.head ?? "Access"}</th>{head("size", "Size", "num")}{head("changed", "Changed")}<th scope="col" className="act"><span className="sr">Actions</span></th>
          </tr></thead>
          <tbody>
            {page.map((i, n) => (
              <tr key={i.id} data-id={i.id} style={{ "--n": Math.min(n, 24) } as CSSProperties} aria-selected={chosen.has(i.id)} data-over={over === i.id || undefined} onClick={click(i)} onDoubleClick={(e) => { if (!i.problem && !(e.target as Element).closest("button, input, label")) actions.see(i); }} onContextMenu={context(i)} {...drag(i)}>
                <td className="pick">{box1(i)}</td>
                <td className="name"><span className="name-cell">{i.problem ? <CircleAlert size={26} className="glyph bad" aria-hidden /> : <Glyph item={i} size={28} sealed={sealed} />}<span className="grow">{open(i)}{i.problem ? <span className="under">{i.problem}</span> : place && !sealed && <span className="under">{place(i)}</span>}</span></span></td>
                <td className="mid">{column ? column.cell(i) : <Access item={i} />}</td>
                <td className="num">{i.kind === "file" && !i.problem ? (sealed ? i.sealed.bytes.toLocaleString() : formatBytes(i.size)) : ""}</td>
                <td className="when"><time dateTime={i.updatedAt} title={formatWhen(i.updatedAt)}>{formatDay(i.updatedAt)}</time></td>
                <td className="act">{menu(i)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul className="tiles" aria-label={label}>
          {page.map((i, n) => (
            <li key={i.id} data-id={i.id} style={{ "--n": Math.min(n, 24) } as CSSProperties} data-chosen={chosen.has(i.id) || undefined} data-over={over === i.id || undefined} onClick={click(i)} onDoubleClick={(e) => { if (!i.problem && !(e.target as Element).closest("button, input, label")) actions.see(i); }} onContextMenu={context(i)} {...drag(i)}>
              <Plate item={i} sealed={sealed} />
              {box1(i)}
              <div className="tile-name">{open(i)}<span className="under">{i.problem ? "Cannot be decrypted" : place ? place(i) : i.kind === "file" ? (sealed ? `${i.sealed.bytes.toLocaleString()} bytes` : formatBytes(i.size)) : "Folder"}</span></div>
              {menu(i)}
            </li>
          ))}
        </ul>
      )}
      {items.length > shown && <div className="more"><Button onClick={() => setShown(shown + STEP)}>Show {Math.min(STEP, items.length - shown)} more of {items.length - shown}</Button></div>}
      {picked.length > 1 && (
        <div className="bulk" role="region" aria-label="Selection">
          <b className="num">{picked.length} selected{size > 0 && `, ${formatBytes(size)}`}</b>
          <Button className="small" icon={<Download size={16} />} onClick={() => actions.save(picked)}>Download</Button>
          {!top && picked.every((i) => i.role !== "viewer") && <><Button className="small" icon={<FolderInput size={16} />} onClick={() => actions.moveTo(picked)}>Move</Button><Button className="small" icon={<Trash2 size={16} />} onClick={() => void actions.trash(picked).then(() => setChosen(new Set()))}>Trash</Button></>}
          <button type="button" className="icon-btn" aria-label="Clear selection" onClick={() => setChosen(new Set())}><X size={17} /></button>
        </div>
      )}
      {at && <MenuList label={at.items.length === 1 ? `Actions for ${at.items[0].name}` : `Actions for ${count(at.items.length, "item")}`} at={at} items={actions.menuFor(at.items, { top })} onClose={() => setAt(null)} />}
      {actions.parts}
    </div>
  );
}

/** What is being dragged. Browsers hide the data until the drop, but targets must know before that. */
let dragged: Item[] = [];
export const takeDragged = () => dragged;
export function accepts(e: DragEvent, folder: string): boolean {
  if (e.dataTransfer.types.includes("Files")) return true;
  return e.dataTransfer.types.includes(DRAG) && dragged.length > 0 && dragged.every((d) => d.id !== folder && d.parentId !== folder);
}

export function Access({ item }: { item: Item }) {
  // A file in a shared folder is not shared itself, but its readers are just as real.
  const readers = useDrive().at(item.id)?.readers ?? [], people = Math.max(readers.length, item.grantCount), via = readers.find((r) => r.via)?.via;
  const tags: ReactNode[] = [];
  if (item.role !== "owner") tags.push(<span key="r" className="tag">{item.role === "editor" ? "Can edit" : "Can view"}</span>);
  if (people > 0) tags.push(<span key="g" className="tag good" title={via && item.grantCount === 0 ? `Through the folder ${via.name}` : undefined}><Users size={12} aria-hidden />{people} {people === 1 ? "person" : "people"}</span>);
  if (item.linkCount > 0) tags.push(<span key="l" className="tag key"><Link2 size={12} aria-hidden />{count(item.linkCount, "link")}</span>);
  if (item.rotationDue) tags.push(<span key="k" className="tag warn">Keys need replacing</span>);
  return tags.length ? <span className="tags">{tags}</span> : <span className="soft">Only you</span>;
}

/** Kinds that occur in a list, for the filter. */
export const kindsIn = (items: Item[]) => KINDS.filter((k) => items.some((i) => i.kind === "file" && kindOf(i) === k)).map((k) => [k, KIND_NAME[k]] as const);
