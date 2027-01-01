"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Label, Scene } from "~/scene/scene";
import { BASE } from "./repo";
import { webgl } from "@/lib/metal/able";

const LAST = 7, LABELS = 20;
const STAGES: { title: string; text: ReactNode; dark?: boolean }[] = [
  { title: "Your password turns the wheel.", text: "It is stretched with Argon2id, in your browser. The server is never told what you typed." },
  { title: "One key moves the next.", text: "The password opens your account key, that one opens your folders, and every folder opens what is in it. The server only stores keys that are locked." },
  { title: "Every piece is bolted by itself.", text: "A file is cut into pieces of 1 MiB. Each is sealed with XChaCha20-Poly1305 and knows its place, so none can be changed, swapped or left out.", dark: true },
  { title: "It opens here, and only here.", text: "The open keys live in the memory of one tab. After a reload, or 15 quiet minutes, they are gone and the door is shut." },
  { title: "This is what the server has.", text: "Names, types and content are noise to it. It does see sizes, times, the shape of your folders, and who shares with whom.", dark: true },
  { title: "This is what you have.", text: "Your browser checks each piece before it shows you anything. If a single bit is wrong, you get an error and no file.", dark: true },
  { title: "And then they are just your files.", text: "Folders, search, previews, versions, sharing and links, the way you know them." },
];

export function Story() {
  const root = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), names = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"wait" | "live" | "none">("wait");
  const [here, setHere] = useState(0);

  useEffect(() => {
    const box = root.current!, cv = canvas.current!, calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let gone = false, visible = true, scene: Scene | undefined;
    const progress = () => { const r = box.getBoundingClientRect(); return Math.max(0, Math.min(1, -r.top / Math.max(1, r.height - innerHeight))) * LAST; };
    const update = () => { const p = progress(); setHere(Math.round(p)); scene?.set(p); };
    const run = () => scene?.run(visible && !document.hidden);
    const write = (labels: Label[]) => {
      const pool = names.current?.children;
      if (!pool) return;
      for (let i = 0; i < pool.length; i++) {
        const e = pool[i] as HTMLElement, l = labels[i];
        if (!l) { if (e.style.visibility !== "hidden") e.style.visibility = "hidden"; continue; }
        if (e.textContent !== l.text) e.textContent = l.text;
        e.className = l.tone;
        e.style.visibility = "visible";
        e.style.opacity = l.show.toFixed(2);
        e.style.maxWidth = `${l.width.toFixed(0)}px`;
        e.style.transform = `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px) translateX(-50%)`;
      }
    };
    const start = async () => {
      try {
        if (!webgl()) throw new Error("no graphics card");
        const { createScene } = await import("~/scene/scene");
        if (gone) return;
        const made = await createScene(cv, { still: calm, small: innerWidth < 760, onReady: () => setMode("live"), onFrame: write });
        if (gone) return made.dispose();
        scene = made;
        made.resize();
        made.set(progress(), true);
        run();
      } catch (e) {
        if (process.env.NODE_ENV !== "production") console.warn(e);
        if (!gone) setMode("none");
      }
    };
    const idle = "requestIdleCallback" in window ? requestIdleCallback(() => void start(), { timeout: 1200 }) : setTimeout(() => void start(), 200);
    const seen = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; run(); }, { rootMargin: "80px" });
    seen.observe(box);
    const size = new ResizeObserver(() => { scene?.resize(); update(); });
    size.observe(cv);
    const move = (e: PointerEvent) => { if (e.pointerType === "mouse") scene?.pointer((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2); };
    const lost = (e: Event) => { e.preventDefault(); setMode("none"); scene?.run(false); };
    addEventListener("scroll", update, { passive: true });
    addEventListener("pointermove", move, { passive: true });
    document.addEventListener("visibilitychange", run);
    cv.addEventListener("webglcontextlost", lost);
    update();
    return () => {
      gone = true;
      if ("cancelIdleCallback" in window) cancelIdleCallback(idle as number);
      else clearTimeout(idle);
      seen.disconnect();
      size.disconnect();
      removeEventListener("scroll", update);
      removeEventListener("pointermove", move);
      document.removeEventListener("visibilitychange", run);
      cv.removeEventListener("webglcontextlost", lost);
      scene?.dispose();
    };
  }, []);

  return (
    <div className="story" ref={root} id="top" data-story data-mode={mode} data-here={mode === "none" ? undefined : here}>
      <div className="stage">
        {mode === "none" && <img className="poster" src={`${BASE}/poster.webp`} alt="A round vault door of brushed titanium in an ivory wall. Its wheel has two spokes that form a V, with a hub of brass." />}
        <canvas ref={canvas} aria-hidden="true" />
        <i className="veil-site" />
        <div className="names-3d" ref={names} aria-hidden="true">{Array.from({ length: LABELS }, (_, i) => <span key={i} />)}</div>
      </div>
      <section className="chapter hero">
        <h1>Your files. Under your control.</h1>
        <div>
          <p className="lede">VaultSpace is file storage that locks everything in your browser before it is uploaded. The server keeps your files and cannot read them.</p>
          <p className="after"><a className="btn primary" href="#lock">Lock something now</a><a className="btn" href="#run">Run your own</a></p>
        </div>
      </section>
      {/* The still picture is light, so the text on it stays dark. */}
      {STAGES.map((s, i) => <section className="chapter" key={s.title} data-theme={s.dark && mode !== "none" ? "dark" : "light"} data-off={(mode === "live" && here !== i + 1) || undefined}><div><h2>{s.title}</h2><p>{s.text}</p></div></section>)}
    </div>
  );
}
