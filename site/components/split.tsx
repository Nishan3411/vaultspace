"use client";

import { useEffect, useRef, useState } from "react";
import { Glyph } from "@/components/glyph";
import { calm } from "@/lib/metal/able";

export interface Row { name: string; kind: "folder" | "file"; size: number; sealed: string; bytes: number; when: string }
const size = (n: number) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1000).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`);

/** One folder as a heavy plate that turns. Your side of it is on the front, the side of the server on the back. */
export function Split({ rows }: { rows: Row[] }) {
  const [at, setAt] = useState(100);
  const box = useRef<HTMLDivElement>(null), from = useRef<{ x: number; at: number } | null>(null), touched = useRef(false), frame = useRef(0), now = useRef(100);
  const put = (v: number) => { now.current = v; setAt(v); };
  const roll = (to: number) => {
    cancelAnimationFrame(frame.current);
    if (calm()) return put(to);
    const a = now.current, long = 500 + Math.abs(to - a) * 13, start = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - start) / long)), e = k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2;
      put(k < 1 ? a + (to - a) * e : to);
      if (k < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };
  const go = (to: number, gently: boolean) => { touched.current = true; if (gently) return roll(to); cancelAnimationFrame(frame.current); put(Math.round(Math.max(0, Math.min(100, to)))); };
  // It comes in with the back to the front and turns round once.
  useEffect(() => {
    if (calm()) { put(0); return; }
    const seen = new IntersectionObserver(([e]) => { if (e?.isIntersecting && !touched.current) { seen.disconnect(); roll(6); } }, { threshold: 0.35 });
    seen.observe(box.current!);
    return () => { seen.disconnect(); cancelAnimationFrame(frame.current); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const list = (server: boolean) => (
    <table aria-label={server ? "What the server stores" : "What you see"}>
      <thead><tr><th scope="col">Name</th><th scope="col" className="num">{server ? "Bytes" : "Size"}</th><th scope="col" className="when">Changed</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.name}><td><span className="split-name"><Glyph item={{ kind: r.kind, name: r.name, mime: "", problem: undefined }} size={30} sealed={server} /><span className={server ? "cut mono" : "cut"}>{server ? r.sealed : r.name}</span></span></td><td className="num">{r.kind === "folder" ? "" : server ? r.bytes.toLocaleString("en") : size(r.size)}</td><td className="when num">{r.when}</td></tr>
      ))}</tbody>
    </table>
  );
  const bolts = Array.from({ length: 6 }, (_, i) => <b key={i} />);
  return (
    <div className="split-site" style={{ "--at": `${at}%`, "--turn": `${-1.8 * at}deg`, "--back": Math.sin((at / 100) * Math.PI).toFixed(3) } as React.CSSProperties}>
      <div className="slab-room" ref={box}
        onPointerDown={(e) => { if (e.button) return; from.current = { x: e.clientX, at }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { const f = from.current; if (f) go(f.at - ((e.clientX - f.x) / e.currentTarget.clientWidth) * 115, false); }}
        onPointerUp={() => { from.current = null; }} onPointerCancel={() => { from.current = null; }}>
        <div className="slab">
          <div className="slab-face">{list(false)}</div>
          <div className="slab-face slab-rear" data-theme="dark">{list(true)}</div>
          <i className="slab-edge" aria-hidden="true">{bolts}</i><i className="slab-edge slab-left" aria-hidden="true">{bolts}</i>
          <i className="slab-lid" aria-hidden="true" />
        </div>
      </div>
      <div className="slab-do">
        <button type="button" className="btn" aria-pressed={at < 50} onClick={() => go(0, true)}>Your side</button>
        <input type="range" min={0} max={100} value={Math.round(at)} aria-label="Turn the folder" aria-valuetext={at < 50 ? "your side" : "the side of the server"} onChange={(e) => go(Number(e.target.value), false)} />
        <button type="button" className="btn" aria-pressed={at >= 50} onClick={() => go(100, true)}>The server’s side</button>
      </div>
    </div>
  );
}
