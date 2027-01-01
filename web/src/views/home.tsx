"use client";

import { ArrowRight, Check, CircleDashed, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { folderLink, inUse, placeOf, useDrive } from "@/components/drive";
import { Glyph } from "@/components/glyph";
import { useSession, useVault } from "@/components/session";
import { More } from "@/components/shell";
import { spot, useSpace } from "@/components/space";
import { useToast } from "@/components/toast";
import { useTransfers } from "@/components/transfers";
import { Button, count, formatBytes, formatDay, LoadError, Loading, useLoad } from "@/components/ui";
import { arrange } from "@/lib/doors";
import { KIND_NAME, KINDS, kindOf } from "@/lib/kinds";
import type { Wall as Space } from "@/lib/metal/wall";
import { SAMPLE_FOLDER, samples } from "@/lib/samples";
import type { IndexedItem } from "@/lib/vault";

export const recoveryChecked = (userId: string): string | null => localStorage.getItem(`vaultspace:${userId}:recovery-checked`);

export function Home() {
  const vault = useVault();
  const { info, api } = useSession();
  const drive = useDrive();
  const { data: mfa } = useLoad(() => api.mfa(), "mfa");
  const { data: links } = useLoad(() => vault.links(location.origin), `links${drive.tick}`);
  const { data: pending } = useLoad(() => vault.pendingUploads(), `pending${drive.tick}`);
  if (drive.error && !drive.items) return <><h1 className="sr">Overview</h1><LoadError error={drive.error} retry={drive.changed} /></>;
  if (!drive.items) return <Loading what="Decrypting names" />;
  const items = inUse(drive.items), files = items.filter((i) => i.kind === "file");
  const people = new Map(items.flatMap((i) => i.grants.map((g) => [g.user.id, g] as const)));
  const strangers = [...people.values()].filter((g) => g.known !== "compared"), due = items.filter((i) => i.rotationDue);
  const live = (links ?? []).filter((l) => l.state === "active"), bare = live.filter((l) => !l.hasPassword);
  const second = !!mfa && (mfa.totp || mfa.passkeys.length > 0), checked = recoveryChecked(vault.me.id);

  if (files.length === 0) return <Start second={second} checked={!!checked} />;

  const tasks: { ok: boolean; name: string; note: string; href: string; cta: string }[] = [
    ...(mfa ? [{ ok: second, name: "Second factor", note: second ? "Signing in takes more than your password" : "Only your password protects the sign-in", href: "/security", cta: "Add one" }] : []),
    { ok: !!checked, name: "Recovery key", note: checked ? `You checked it on ${formatDay(checked)}` : "Not checked from this browser yet. Without it, a forgotten password means lost files", href: "/recovery", cta: "Check it" },
    ...(people.size ? [{ ok: strangers.length === 0, name: "People", note: strangers.length ? `${count(strangers.length, "person has a fingerprint", "people have fingerprints")} you did not compare` : `All ${people.size} fingerprints compared`, href: "/access", cta: "Compare" }] : []),
    ...(live.length ? [{ ok: bare.length === 0, name: "Links", note: bare.length ? `${count(bare.length, "active link works", "active links work")} without a password` : `${count(live.length, "active link")}, all with a password`, href: "/links", cta: "Review" }] : []),
    ...(due.length ? [{ ok: false, name: "Keys", note: `${count(due.length, "item")} should get new keys after a change of access`, href: "/access", cta: "Replace" }] : []),
    ...(pending?.length ? [{ ok: false, name: "Uploads", note: `${count(pending.length, "upload")} waiting to be continued`, href: "/upload", cta: "Continue" }] : []),
  ];
  const pins = vault.pins().map((id) => drive.at(id)).filter((i): i is IndexedItem => !!i && !i.trashed);
  const recent = [...files].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 7);
  return (
    <div className="home">
      <header className="home-head">
        <h1>{count(files.length, "file")}, and only you hold the keys.</h1>
        <p>{people.size ? `${count(people.size, "person", "people")} can open some of them because you shared the key. ` : "Nobody else can open any of them. "}The server stores {formatBytes(info?.usedBytes ?? 0)} it cannot read.</p>
      </header>
      <Wall files={files} />
      <div className="home-two">
        <section aria-labelledby="recent-h">
          <div className="row between"><h2 id="recent-h">{pins.length ? "Pinned and recent" : "Recently changed"}</h2><More href="/recent">All recent</More></div>
          <ul className="lines">
            {pins.map((i) => <Line key={`p${i.id}`} item={i} tag="Pinned" />)}
            {recent.filter((i) => !pins.includes(i)).map((i) => <Line key={i.id} item={i} />)}
          </ul>
        </section>
        <section aria-labelledby="care-h">
          <h2 id="care-h">Keep it safe</h2>
          <ul className="care">
            {tasks.map((t) => (
              <li key={t.name} data-ok={t.ok || undefined}>
                {t.ok ? <Check size={18} aria-label="Done" /> : <CircleDashed size={18} aria-label="To do" />}
                <span><strong>{t.name}</strong><br /><span className="small soft">{t.note}</span></span>
                {!t.ok && <Link className="btn small" href={t.href}>{t.cta}<span className="sr"> ({t.name})</span></Link>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function Line({ item, tag }: { item: IndexedItem; tag?: string }) {
  const vault = useVault();
  return (
    <li><Glyph item={item} size={28} /><span className="grow"><Link className="name-link" href={item.kind === "folder" ? folderLink(item.id, vault.rootId) : `/view?f=${item.id}`}>{item.name}</Link><span className="under cut">{placeOf(item)}</span></span>{tag && <span className="tag">{tag}</span>}<time className="soft small num" dateTime={item.updatedAt}>{formatDay(item.updatedAt)}</time></li>
  );
}

const WALL = 420;

/** One small door per file, in blocks by top folder. An overview for the eye; Files lists the same for everybody. */
function Wall({ files }: { files: IndexedItem[] }) {
  const router = useRouter();
  const vault = useVault();
  const [at, setAt] = useState<IndexedItem | null>(null);
  const blocks = useMemo(() => {
    const by = new Map<string, { id: string; name: string; files: IndexedItem[] }>();
    for (const f of files) {
      const top = f.path[1] ?? { id: vault.rootId, name: "Top folder" };
      if (!by.has(top.id)) by.set(top.id, { ...top, files: [] });
      by.get(top.id)!.files.push(f);
    }
    const rank = (f: IndexedItem) => KINDS.indexOf(kindOf(f));
    return [...by.values()].map((b) => ({ ...b, files: b.files.sort((x, y) => rank(x) - rank(y)) })).sort((a, b) => b.files.length - a.files.length);
  }, [files, vault.rootId]);
  const find = (e: React.PointerEvent | React.MouseEvent) => { const id = (e.target as HTMLElement).dataset.box; return id ? files.find((f) => f.id === id) ?? null : null; };
  const kinds = KINDS.filter((k) => files.some((f) => kindOf(f) === k));
  // The page lays the doors out as plain boxes. The picture puts a door in 3D over each of them.
  const field = useRef<HTMLDivElement>(null), seen = useRef(false);
  const [width, setWidth] = useState(0);
  const { door, rows } = arrange(blocks.map((b) => b.files.length), width);
  useLayoutEffect(() => {
    const box = field.current!, look = () => setWidth(box.clientWidth), size = new ResizeObserver(look);
    look();
    size.observe(box);
    return () => size.disconnect();
  }, []);
  const key = `${blocks.flatMap((b) => b.files.map((f) => `${f.id}${f.readers.length > 0 ? "p" : ""}${f.linkCount > 0 ? "l" : ""}`)).join()}`;
  const { canvas, space, depth, id } = useSpace<Space>(async (c, o) => {
    const { wall } = await import("@/lib/metal/wall");
    const read = () => {
      // The page may still be coming forward, so its measures are brought back to full size.
      const from = c.getBoundingClientRect(), k = c.clientWidth / (from.width || 1);
      return [...field.current!.querySelectorAll<HTMLElement>("[data-box]")].map((e) => { const b = e.getBoundingClientRect(); return { x: (b.left + b.width / 2 - from.left) * k, y: (b.top + b.height / 2 - from.top) * k, w: e.offsetWidth, h: e.offsetHeight, tint: getComputedStyle(e).getPropertyValue("--c"), shared: "people" in e.dataset, link: "link" in e.dataset }; });
    };
    const arrive = !seen.current;
    seen.current = true;
    return wall(c, read, getComputedStyle(field.current!.parentElement!).backgroundColor, { ...o, arrive });
  }, key);
  useEffect(() => { space.current?.fit(); }, [space, door, rows]);
  const point = (f: IndexedItem | null) => { setAt(f); space.current?.point(f ? order.indexOf(f.id) : -1); };
  const order = useMemo(() => blocks.flatMap((b) => b.files.map((f) => f.id)), [blocks]);
  let left = WALL;
  return (
    <section className="wall" aria-labelledby="wall-h" data-depth={depth} data-rows={rows || undefined} style={{ "--bw": `${door[0]}px`, "--bh": `${door[1]}px`, "--rows": rows } as CSSProperties} onPointerMove={(e) => { const [x, y, w, h] = spot(e); space.current?.pointer((x / w) * 2 - 1, (y / h) * 2 - 1); }} onPointerLeave={() => space.current?.pointer(0, 0)}>
      {depth !== "flat" && <canvas key={id} ref={canvas} aria-hidden />}
      <div className="row between"><h2 id="wall-h" className="sr">Every file as a small door</h2>
        <p className="wall-say num" aria-hidden>{at ? <><strong>{at.name}</strong> {formatBytes(at.size)}, {placeOf(at)}</> : <>Each door is one file. Point at one to read its name.</>}</p>
        <ul className="legend">{kinds.map((k) => <li key={k}><i data-kind={k} />{KIND_NAME[k]}</li>)}<li><i className="has-people" />Shared</li><li><i className="has-link" />Has a link</li></ul>
      </div>
      <div className="wall-blocks" ref={field} onPointerOver={(e) => point(find(e))} onPointerLeave={() => point(null)} onClick={(e) => { const f = find(e); if (f) router.push(`/view?f=${f.id}`); }}>
        {blocks.map((b) => {
          const show = b.files.slice(0, Math.max(0, left)), more = b.files.length - show.length;
          left -= show.length;
          return (
            <div key={b.id} className="block">
              <Link className="block-name cut" href={folderLink(b.id, vault.rootId)}>{b.name}<span className="soft num"> {b.files.length}</span></Link>
              <div className="boxes" aria-hidden>{show.map((f) => <span key={f.id} data-box={f.id} data-kind={kindOf(f)} data-people={f.readers.length > 0 || undefined} data-link={f.linkCount > 0 || undefined} />)}{more > 0 && <em>+{more}</em>}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Start({ second, checked }: { second: boolean; checked: boolean }) {
  const vault = useVault();
  const router = useRouter();
  const toast = useToast();
  const { upload } = useTransfers();
  const [busy, setBusy] = useState(false);
  const fill = async () => {
    setBusy(true);
    try {
      await upload(vault.rootId, await samples());
      const made = (await vault.list(vault.rootId)).find((i) => i.name === SAMPLE_FOLDER);
      router.push(made ? `/drive?f=${made.id}` : "/drive");
    } catch (e) {
      toast.fail(e);
      setBusy(false);
    }
  };
  const step = (n: number, done: boolean, title: string, text: string, action: ReactNode) => (
    <li data-ok={done || undefined}><span className="step-no" aria-hidden>{done ? <Check size={22} /> : n}</span><div><h2>{title}{done && <span className="sr"> (done)</span>}</h2><p>{text}</p>{!done && <div className="row">{action}</div>}</div></li>
  );
  return (
    <div className="home start">
      <header className="home-head"><h1>Your vault is empty, and already locked to everyone else.</h1><p>Three things make it useful and keep it that way.</p></header>
      <ol className="steps">
        {step(1, false, "Put something in", "Each file is encrypted in this browser, then uploaded. The sample files are harmless and show what you can do with them.", <><Link className="btn primary" href="/upload"><Upload size={16} aria-hidden />Upload files</Link><Button busy={busy} onClick={() => void fill()}>Add sample files</Button></>)}
        {step(2, second, "Add a second factor", "A passkey or an authenticator app, so that a stolen password is not enough to sign in.", <Link className="btn" href="/security">Set it up<ArrowRight size={16} aria-hidden /></Link>)}
        {step(3, checked, "Make sure your recovery key works", "Type it in once more from where you stored it. Nobody can reset your password for you.", <Link className="btn" href="/recovery">Check the key<ArrowRight size={16} aria-hidden /></Link>)}
      </ol>
    </div>
  );
}
