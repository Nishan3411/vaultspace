"use client";

import { Ellipsis } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type MenuItem = { label: string; icon: ReactNode; run: () => void } | "divider";

/** Menu button following the ARIA pattern: arrows move, Escape closes, focus returns. */
export function Menu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = () => [...(wrap.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];

  useEffect(() => {
    if (!open) return;
    list()[0]?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("pointerdown", away);
    return () => removeEventListener("pointerdown", away);
  }, [open]);

  const show = () => {
    const r = button.current!.getBoundingClientRect();
    setUp(r.bottom + 44 * items.length + 24 > innerHeight && r.top > innerHeight / 2);
    setOpen(true);
  };
  const close = () => { setOpen(false); button.current?.focus(); };
  const keys = (e: KeyboardEvent) => {
    const all = list(), at = all.indexOf(document.activeElement as HTMLButtonElement);
    const go: Record<string, number> = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 };
    if (e.key in go) { e.preventDefault(); all[go[e.key]].focus(); }
    else if (e.key === "Escape") { e.stopPropagation(); close(); }
    else if (e.key === "Tab") setOpen(false);
  };

  return (
    <div className="menu-wrap" ref={wrap}>
      <button ref={button} type="button" className="icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => (open ? close() : show())}>
        <Ellipsis size={20} />
      </button>
      {open && (
        <div className={`menu ${up ? "up" : ""}`} role="menu" aria-label={label} onKeyDown={keys}>
          {items.map((it, i) => it === "divider" ? <hr key={i} /> : (
            <button key={it.label} type="button" role="menuitem" tabIndex={-1} onClick={() => { close(); it.run(); }}>{it.icon}{it.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
