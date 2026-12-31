"use client";

import { CircleHelp, Lock, LogOut, Moon, Search, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PAGES } from "@/lib/pages";
import { setPrefs } from "@/lib/prefs";
import type { Item } from "@/lib/vault";
import { folderLink, inUse, placeOf, useDrive } from "./drive";
import { Glyph } from "./glyph";
import { useSession, useVault } from "./session";
import { useLoad } from "./ui";

interface Hit { id: string; group: string; name: string; note: string; icon: ReactNode; run: () => void }

/** Files, pages and commands in one field. File names are matched in this browser; nothing typed here is sent. */
export function Palette({ onClose, onHelp }: { onClose: () => void; onHelp: () => void }) {
  const router = useRouter();
  const vault = useVault();
  const { lock, signOut } = useSession();
  const { items } = useDrive();
  const { data: shared } = useLoad(() => vault.shared(), "shared");
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = text.trim();

  useEffect(() => {
    const d = box.current!, opener = document.activeElement as HTMLElement | null;
    d.showModal();
    return () => { d.close(); opener?.focus?.(); };
  }, []);

  const hits = useMemo(() => {
    const words = typed.toLowerCase().split(/\s+/), has = (s: string) => words.every((w) => s.toLowerCase().includes(w));
    const go = (href: string) => () => router.push(href), out: Hit[] = [];
    if (typed) {
      const file = (i: Item, note: string): Hit => ({ id: i.id, group: "In your vault", name: i.name, note, icon: <Glyph item={i} size={22} />, run: go(i.kind === "folder" ? folderLink(i.id, vault.rootId) : `/view?f=${i.id}`) });
      const mine = inUse(items ?? []).filter((i) => !i.problem && has(i.name)), start = (i: Item) => (i.name.toLowerCase().startsWith(words[0]) ? 0 : 1);
      out.push(...mine.sort((a, b) => start(a) - start(b) || b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8).map((i) => file(i, placeOf(i))));
      out.push(...(shared ?? []).filter((i) => !i.problem && has(i.name)).slice(0, 4).map((i) => ({ ...file(i, `from ${i.sharedBy}`), group: "Shared with you" })));
      if (mine.length > 8) out.push({ id: "all", group: "In your vault", name: `All ${mine.length} results`, note: "in Files", icon: <Search size={17} />, run: go(`/drive?q=${encodeURIComponent(typed)}`) });
    }
    for (const p of PAGES) if (has(`${p.name} ${p.about}`)) out.push({ id: p.href, group: "Pages", name: p.name, note: p.about, icon: <p.icon size={17} />, run: go(p.href) });
    const dark = typeof document !== "undefined" && getComputedStyle(document.documentElement).colorScheme.startsWith("dark");
    const commands: [string, string, ReactNode, () => void][] = [
      ["Lock now", "Wipe the keys from memory", <Lock key="l" size={17} />, lock],
      ["New folder", "In your top folder", <Glyph key="n" item={{ kind: "folder", name: "", mime: "" }} size={20} />, go("/drive?new=1")],
      [dark ? "Light theme" : "Dark theme", "Appearance", dark ? <Sun key="t" size={17} /> : <Moon key="t" size={17} />, () => setPrefs({ theme: dark ? "light" : "dark" })],
      ["Keyboard shortcuts", "All of them", <CircleHelp key="h" size={17} />, onHelp],
      ["Sign out", "Leave this device", <LogOut key="o" size={17} />, () => void signOut()],
    ];
    for (const [name, note, icon, run] of commands) if (has(`${name} ${note}`)) out.push({ id: name, group: "Commands", name, note, icon, run });
    return out;
  }, [typed, items, shared, vault, router, lock, signOut, onHelp]);
  const on = Math.min(at, hits.length - 1);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [on]);
  const pick = (h?: Hit) => { if (h) { onClose(); setTimeout(h.run); } };

  return (
    <dialog ref={box} className="modal palette" aria-label="Search your vault" onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => { if (e.target === box.current) onClose(); }}>
      <div className="palette-field">
        <Search size={19} aria-hidden />
        <input role="combobox" aria-label="File, folder, page or command" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={hits.length ? `hit-${on}` : undefined} autoComplete="off" spellCheck={false} autoFocus placeholder="File, folder, page or command" value={text}
          onChange={(e) => { setText(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") setAt((on + 1) % Math.max(1, hits.length));
            else if (e.key === "ArrowUp") setAt((on - 1 + hits.length) % Math.max(1, hits.length));
            else if (e.key === "Enter") pick(hits[on]);
            else return;
            e.preventDefault();
          }} />
      </div>
      <ul role="listbox" id="palette-list" aria-label="Results" ref={list}>
        {hits.map((h, i) => (
          <li key={h.group + h.id} role="option" id={`hit-${i}`} aria-selected={i === on} onClick={() => pick(h)} onPointerMove={() => setAt(i)}>
            {h.icon}<b className="cut">{h.name}</b><span className="cut">{h.note}</span>{h.group !== hits[i - 1]?.group && <i>{h.group}</i>}
          </li>
        ))}
      </ul>
      {!hits.length && <p className="palette-none">Nothing in your vault has that name.</p>}
      <p className="palette-foot">Names are searched in this browser. What you type is not sent anywhere.</p>
    </dialog>
  );
}
