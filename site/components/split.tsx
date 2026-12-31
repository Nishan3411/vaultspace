"use client";

import { useRef, useState } from "react";
import { Glyph } from "@/components/glyph";

export interface Row { name: string; kind: "folder" | "file"; size: number; sealed: string; bytes: number; when: string }
const size = (n: number) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1000).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`);

/** The same folder twice, one over the other, and a door edge to pull across. */
export function Split({ rows }: { rows: Row[] }) {
  const [at, setAt] = useState(56);
  const box = useRef<HTMLDivElement>(null);
  const to = (x: number) => { const r = box.current!.getBoundingClientRect(); setAt(Math.round(Math.max(0, Math.min(100, ((x - r.left) / r.width) * 100)))); };
  const list = (server: boolean) => (
    <table aria-label={server ? "What the server stores" : "What you see"}>
      <thead><tr><th scope="col">Name</th><th scope="col" className="num">{server ? "Bytes" : "Size"}</th><th scope="col" className="when">Changed</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.name}><td><span className="split-name"><Glyph item={{ kind: r.kind, name: r.name, mime: "", problem: undefined }} size={30} sealed={server} /><span className={server ? "cut mono" : "cut"}>{server ? r.sealed : r.name}</span></span></td><td className="num">{r.kind === "folder" ? "" : server ? r.bytes.toLocaleString("en") : size(r.size)}</td><td className="when num">{r.when}</td></tr>
      ))}</tbody>
    </table>
  );
  return (
    <div className="split-site" style={{ "--at": `${at}%` } as React.CSSProperties}>
      <div className="split-box" ref={box} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); to(e.clientX); }} onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) to(e.clientX); }}>
        <div className="split-you">{list(false)}</div>
        <div className="split-server" data-theme="dark">{list(true)}</div>
        <i className="split-edge" aria-hidden="true">{Array.from({ length: 5 }, (_, i) => <b key={i} />)}</i>
      </div>
      <label><span>You</span><input type="range" min={0} max={100} value={at} aria-label="How much of the folder you see with your keys" aria-valuetext={`${at} percent with your keys`} onChange={(e) => setAt(Number(e.target.value))} /><span>The server</span></label>
    </div>
  );
}
