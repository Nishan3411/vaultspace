"use client";

import { Ellipsis } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type MenuItem = { label: string; icon: ReactNode; run: () => void; keys?: string; bad?: boolean } | "divider";
export interface Point { x: number; y: number }

/** A list of actions at a point: arrows move, letters jump, Escape closes, focus returns. */
export function MenuList({ label, items, at, onClose }: { label: string; items: MenuItem[]; at: Point & { right?: boolean }; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  const list = () => [...(box.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];

  useLayoutEffect(() => {
    const m = box.current!, r = m.getBoundingClientRect();
    const x = at.right ? at.x - r.width : at.x;
    m.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
    m.style.top = `${at.y + r.height > innerHeight - 8 ? Math.max(8, at.y - r.height - (at.right ? 42 : 0)) : at.y}px`;
  }, [at]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    list()[0]?.focus({ preventScroll: true });
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) close.current(); };
    const gone = () => close.current();
    addEventListener("pointerdown", away, true);
    addEventListener("scroll", away, true);
    addEventListener("resize", gone);
    return () => {
      removeEventListener("pointerdown", away, true);
      removeEventListener("scroll", away, true);
      removeEventListener("resize", gone);
      if (!document.activeElement || document.activeElement === document.body) opener?.focus({ preventScroll: true });
    };
  }, []);

  const keys = (e: KeyboardEvent) => {
    const all = list(), i = all.indexOf(document.activeElement as HTMLButtonElement);
    const go: Record<string, number> = { ArrowDown: (i + 1) % all.length, ArrowUp: (i - 1 + all.length) % all.length, Home: 0, End: all.length - 1 };
    e.stopPropagation();
    if (e.key in go) { e.preventDefault(); all[go[e.key]].focus(); }
    else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); }
    else if (e.key.length === 1) all.find((b) => b.textContent!.toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
  };
  return (
    <div className="menu" role="menu" aria-label={label} ref={box} onKeyDown={keys}>
      {items.map((it, i) => it === "divider" ? <hr key={i} /> : (
        <button key={it.label} type="button" role="menuitem" tabIndex={-1} className={it.bad ? "bad" : undefined} onClick={() => { onClose(); it.run(); }}>{it.icon}{it.label}{it.keys && <kbd aria-hidden>{it.keys}</kbd>}</button>
      ))}
    </div>
  );
}

export function Menu({ label, items, icon }: { label: string; items: MenuItem[] | (() => MenuItem[]); icon?: ReactNode }) {
  const [at, setAt] = useState<(Point & { right: boolean }) | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" className="icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={!!at} onPointerDown={(e) => { if (at) e.stopPropagation(); }}
        onClick={() => { const r = button.current!.getBoundingClientRect(); setAt(at ? null : { x: r.right, y: r.bottom + 4, right: true }); }}>
        {icon ?? <Ellipsis size={18} />}
      </button>
      {at && <MenuList label={label} items={typeof items === "function" ? items() : items} at={at} onClose={() => { setAt(null); button.current?.focus({ preventScroll: true }); }} />}
    </>
  );
}
