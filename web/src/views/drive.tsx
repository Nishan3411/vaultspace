"use client";

import { ChevronRight, Eye, EyeOff, FolderOpen, FolderPlus, FolderUp, Grid2x2, Image as ImageIcon, List, PanelRight, Rows3, Search, Star, Upload, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useActions } from "@/components/actions";
import { accepts, Browser, DRAG, kindsIn, sortItems, takeDragged, type Sort, type SortKey } from "@/components/browser";
import { DetailsOf, DetailsOfMany, Side } from "@/components/details";
import { NameDialog } from "@/components/dialogs";
import { folderLink, inUse, placeOf, useDrive } from "@/components/drive";
import { Menu } from "@/components/menu";
import { useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { useTransfers } from "@/components/transfers";
import { Button, Empty, LoadError, Loading, useLoad } from "@/components/ui";
import { kindOf } from "@/lib/kinds";
import { dropped, picked } from "@/lib/pick";
import { setPrefs, usePrefs } from "@/lib/prefs";
import type { IndexedItem, Item, PendingUpload } from "@/lib/vault";

const DAY = 86_400_000;
const FILTERS = ["q", "kind", "with", "days", "min"] as const;

export function Drive() {
  const vault = useVault();
  const drive = useDrive();
  const { start, upload } = useTransfers();
  const toast = useToast();
  const router = useRouter();
  const query = useSearchParams();
  const prefs = usePrefs();
  const id = query.get("f") ?? vault.rootId;
  const { data, error, reload } = useLoad(async () => {
    const [folder, items, pending] = await Promise.all([vault.load(id), vault.list(id), vault.pendingUploads()]);
    return { ...folder, items, pending };
  }, id);
  const [chosen, setChosen] = useState<Item[]>([]);
  const [focus, setFocus] = useState<Item | null>(null);
  const [naming, setNaming] = useState(query.get("new") === "1");
  const [saving, setSaving] = useState(false);
  const [sealed, setSealed] = useState(false);
  const [over, setOver] = useState("");
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const resume = useRef<HTMLInputElement>(null);
  const resuming = useRef<PendingUpload | null>(null);
  const actions = useActions({ onDetails: (i) => { setFocus(i); setPrefs({ details: true }); } });

  const reloadRef = useRef(reload);
  useEffect(() => { reloadRef.current = reload; });
  useEffect(() => { if (drive.tick) reloadRef.current(); }, [drive.tick]);
  useEffect(() => { setChosen([]); setFocus(null); }, [id]);

  const set = (change: Record<string, string | null>) => {
    const p = new URLSearchParams(query);
    p.delete("new");
    for (const [k, v] of Object.entries(change)) if (v) p.set(k, v); else p.delete(k);
    router.replace(`/drive${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  const sort: Sort = { by: (query.get("sort") as SortKey) ?? "name", down: query.get("down") === "1" };
  const filter = Object.fromEntries(FILTERS.map((k) => [k, query.get(k) ?? ""])) as Record<(typeof FILTERS)[number], string>;
  const on = FILTERS.some((k) => filter[k]);
  // The field answers at once; the address follows. It only takes over from the address when that changed elsewhere.
  const [text, setText] = useState(filter.q);
  const field = useRef<HTMLInputElement>(null);
  const typed = useRef(0);
  useEffect(() => {
    if (document.activeElement !== field.current) return setText(filter.q);
    // A page change that was still under way may arrive after the first letters. What was typed counts.
    if (filter.q !== text && Date.now() - typed.current < 2000) set({ q: text });
  }, [filter.q]);
  const words = useDeferredValue(text.toLowerCase().trim());

  const mine = data?.item.role === "owner";
  const readers = (i: Item) => drive.at(i.id)?.readers.length ?? i.grantCount;
  const list = useMemo(() => {
    if (!data) return [];
    if (!on) return sortItems(data.items, sort);
    // A filter looks through everything below this folder. In a folder of someone else only its own list is known.
    const from: Item[] = mine ? inUse(drive.items ?? []).filter((i) => i.path.some((p) => p.id === id)) : data.items;
    const parts = words.split(/\s+/).filter(Boolean);
    return sortItems(from.filter((i) => parts.every((w) => i.name.toLowerCase().includes(w))
      && (!filter.kind || (i.kind === "file" && kindOf(i) === filter.kind))
      && (!filter.with || (filter.with === "people" ? readers(i) > 0 : filter.with === "links" ? i.linkCount > 0 : readers(i) === 0 && i.linkCount === 0))
      && (!filter.days || Date.now() - Date.parse(i.updatedAt) < Number(filter.days) * DAY)
      && (!filter.min || i.size >= Number(filter.min))), sort);
  }, [data, on, mine, drive.items, id, words, filter.kind, filter.with, filter.days, filter.min, sort.by, sort.down]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = !!data && data.item.role !== "viewer";
  const act = useRef({ edit, layout: prefs.layout, details: prefs.details });
  useEffect(() => { act.current = { edit, layout: prefs.layout, details: prefs.details }; });
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest?.("input, textarea, select, dialog, [role=menu]")) return;
      const k = e.key.toLowerCase(), a = act.current;
      if (k === "n" && a.edit) { e.preventDefault(); setNaming(true); }
      else if (k === "u" && a.edit) files.current?.click();
      else if (k === "v") setPrefs({ layout: a.layout === "grid" ? "list" : "grid" });
      else if (k === "i") setPrefs({ details: !a.details });
      else if (k === "c") setSealed((s) => !s);
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, []);

  if (error) return <><h1 className="sr">Files</h1><LoadError error={error} retry={reload} /></>;
  if (!data) return <Loading what="Opening folder" />;
  const { path, item, pending } = data;
  const take = (to: string, d: DataTransfer) => void dropped(d).then((l) => upload(to, l), toast.fail);
  const target = (to: { id: string; name: string }) => ({
    "data-over": over === to.id || undefined,
    onDragOver: (e: DragEvent) => { if (edit && accepts(e, to.id)) { e.preventDefault(); e.stopPropagation(); setOver(to.id); } },
    onDragLeave: () => setOver(""),
    onDrop: (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); setOver(""); if (e.dataTransfer.types.includes(DRAG)) void actions.move(takeDragged(), to.id, to.name); else take(to.id, e.dataTransfer); },
  });
  const shownItem = chosen.length === 1 ? chosen[0] : focus ?? item;
  const views = vault.views();

  return (
    <div className="split" data-side={prefs.details || undefined}>
      <div className="drive">
        <header className="drive-head">
          <div className="grow">
            {(path.length > 1 || item.role !== "owner") && (
              <nav aria-label="Folder path"><ol className="crumbs">
                {item.role !== "owner" && <li><Link href="/shared">Shared with me</Link><ChevronRight size={14} aria-hidden /></li>}
                {path.slice(0, -1).map((p) => <li key={p.id}><Link href={folderLink(p.id, vault.rootId)} {...target(p)}>{p.name}</Link><ChevronRight size={14} aria-hidden /></li>)}
              </ol></nav>
            )}
            <h1 className="wrap">{item.name}</h1>
          </div>
          {edit && (
            <div className="row">
              <Button icon={<FolderPlus size={16} />} onClick={() => setNaming(true)}>New folder</Button>
              <Button className="primary" icon={<Upload size={16} />} onClick={() => files.current?.click()}>Upload files</Button>
              <Menu label="More ways to add" items={[{ label: "Upload a folder", icon: <FolderUp size={17} />, run: () => folder.current?.click() }]} />
            </div>
          )}
        </header>

        <div className="tools" role="group" aria-label="Filter and view">
          <label className="filter-text"><Search size={16} aria-hidden /><input type="search" aria-label={`Filter ${item.name}`} placeholder={mine ? "Filter this folder and all below" : "Filter this folder"} ref={field} value={text} onChange={(e) => { typed.current = Date.now(); setText(e.target.value); set({ q: e.target.value }); }} /></label>
          <select aria-label="Kind" value={filter.kind} onChange={(e) => set({ kind: e.target.value })}><option value="">Any kind</option>{kindsIn(mine ? inUse(drive.items ?? []) : data.items).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
          {mine && <select aria-label="Access" value={filter.with} onChange={(e) => set({ with: e.target.value })}><option value="">Any access</option><option value="people">Shared with people</option><option value="links">Has a link</option><option value="me">Only me</option></select>}
          <select aria-label="Changed" value={filter.days} onChange={(e) => set({ days: e.target.value })}><option value="">Any time</option><option value="1">Last 24 hours</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option></select>
          <select aria-label="Size" value={filter.min} onChange={(e) => set({ min: e.target.value })}><option value="">Any size</option><option value="1000000">Over 1 MB</option><option value="10000000">Over 10 MB</option><option value="100000000">Over 100 MB</option></select>
          {mine && (views.length > 0 || on) && <Menu label="Saved filters" icon={<Star size={17} />} items={[
            ...(on ? [{ label: "Save this filter", icon: <Star size={17} />, run: () => setSaving(true) }] : []),
            ...(on && views.length ? ["divider" as const] : []),
            ...views.map((v) => ({ label: v.name, icon: <Search size={17} />, run: () => router.push(`/drive?${v.query}`) })),
            ...(views.length ? ["divider" as const, ...views.map((v) => ({ label: `Forget ${v.name}`, icon: <X size={17} />, run: () => void vault.dropView(v.name).then(() => toast.say(`Forgot the filter ${v.name}`), toast.fail) }))] : []),
          ]} />}
          <span className="tools-gap" />
          <button type="button" className="seal-switch" aria-pressed={sealed} onClick={() => setSealed(!sealed)}>{sealed ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}<span>{sealed ? "Show my view" : "See as the server"}</span></button>
          <fieldset className="segments icons" aria-label="Layout">
            <label title="List"><input type="radio" name="layout" aria-label="List" checked={prefs.layout === "list"} onChange={() => setPrefs({ layout: "list" })} /><List size={16} aria-hidden /></label>
            <label title="Grid"><input type="radio" name="layout" aria-label="Grid" checked={prefs.layout === "grid"} onChange={() => setPrefs({ layout: "grid" })} /><Grid2x2 size={16} aria-hidden /></label>
          </fieldset>
          {prefs.layout === "grid"
            ? <button type="button" className="icon-btn" aria-label="Show pictures" title="Decrypt pictures under 8 MB to show them here. Each one counts as a download in your activity." aria-pressed={prefs.pictures} onClick={() => setPrefs({ pictures: !prefs.pictures })}><ImageIcon size={17} /></button>
            : <button type="button" className="icon-btn" aria-label="Tight rows" title="Tight rows" aria-pressed={prefs.density === "tight"} onClick={() => setPrefs({ density: prefs.density === "tight" ? "roomy" : "tight" })}><Rows3 size={17} /></button>}
          <button type="button" className="icon-btn side-switch" aria-label="Details" title="Details" aria-pressed={prefs.details} onClick={() => setPrefs({ details: !prefs.details })}><PanelRight size={17} /></button>
        </div>
        {on && <p className="found" role="status">{list.length === 0 ? "Nothing matches." : `${list.length} ${list.length === 1 ? "match" : "matches"} in ${item.name}${mine ? " and below" : ""}.`} <button type="button" className="textlink" onClick={() => { setText(""); set(Object.fromEntries(FILTERS.map((k) => [k, null]))); }}>Clear filter</button></p>}
        {sealed && <p className="found sealed-note" role="status">This is all the server has: encrypted names, sizes in bytes, and times. Your browser holds the keys that turn it back.</p>}

        {pending.length > 0 && (
          <section className="unfinished" aria-label="Unfinished uploads">
            <h2>Unfinished uploads</h2>
            <ul className="divided">
              {pending.map((u) => (
                <li key={u.id} className="row between">
                  <span className="grow"><strong className="wrap">{u.name}</strong><br /><span className="small soft">{u.done} of {u.total} chunks are on the server. Choose the same file to send the rest.</span></span>
                  <span className="row">
                    <Button className="small" aria-label={`Continue ${u.name}`} onClick={() => { resuming.current = u; resume.current?.click(); }}>Choose file</Button>
                    <Button className="small plain" aria-label={`Discard ${u.name}`} onClick={() => void vault.discardUpload(u.id).then(reload, toast.fail)}>Discard</Button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="sheet" aria-label={`Contents of ${item.name}`} data-density={prefs.density} {...target(item)} data-over={over === id || undefined}>
          {list.length > 0 ? (
            <Browser label={`Items in ${item.name}`} items={list} sort={sort} onSort={(s) => set({ sort: s.by === "name" ? null : s.by, down: s.down ? "1" : null })} sealed={sealed} canDrop={edit} onSelect={setChosen}
              place={on && mine ? (i) => placeOf(i as IndexedItem) : undefined} onDetails={(i) => { setFocus(i); setPrefs({ details: true }); }} onDropFiles={(f, d) => take(f.id, d)} />
          ) : on ? <Empty title="No match"><p>Try fewer words, or clear the filter.</p></Empty> : (
            <Empty icon={<FolderOpen size={34} strokeWidth={1.4} aria-hidden />} title={edit ? "Nothing here yet" : "This folder is empty"}>
              {edit && <><p>Drop files or folders here, or choose them from your device. They are encrypted before the first byte leaves this browser.</p><Button className="primary" icon={<Upload size={16} />} onClick={() => files.current?.click()}>Choose files</Button></>}
            </Empty>
          )}
        </section>
      </div>

      {prefs.details && (
        <Side label="Details" onClose={() => setPrefs({ details: false })}>
          {chosen.length > 1 ? <DetailsOfMany items={chosen} /> : <DetailsOf key={shownItem.id} item={shownItem} onShare={actions.share} />}
        </Side>
      )}

      <input ref={files} type="file" multiple hidden data-testid="upload-input" onChange={(e) => { const l = picked(e.target.files ?? []); e.target.value = ""; void upload(id, l.map((x) => ({ ...x, dirs: [] }))); }} />
      <input ref={(n) => { folder.current = n; n?.setAttribute("webkitdirectory", ""); }} type="file" hidden data-testid="folder-input" onChange={(e) => { const l = picked(e.target.files ?? []); e.target.value = ""; void upload(id, l); }} />
      <input ref={resume} type="file" hidden data-testid="resume-input" onChange={(e) => {
        const f = e.target.files?.[0], u = resuming.current;
        e.target.value = "";
        if (f && u) void start("up", u.name, (p, s) => vault.resumeUpload(u.id, f, p, s), f.size).then(drive.changed);
      }} />
      {naming && <NameDialog title="New folder" label="Folder name" cta="Create folder" onClose={() => { setNaming(false); set({}); }} submit={async (n) => { await vault.createFolder(id, n); setNaming(false); set({}); drive.changed(); }} />}
      {saving && <NameDialog title="Save this filter" label="Name" cta="Save filter" onClose={() => setSaving(false)} submit={async (n) => { const p = new URLSearchParams(query); await vault.saveView({ name: n.trim(), query: p.toString() }); toast.say(`Saved the filter ${n.trim()}`); setSaving(false); }} />}
      {actions.parts}
    </div>
  );
}
