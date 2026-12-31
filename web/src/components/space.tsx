"use client";

import { useEffect, useRef, useState } from "react";
import { calm, webgl } from "@/lib/metal/able";

export type Depth = "wait" | "deep" | "flat";

/**
 * A canvas for one 3D scene. The scene is built when it comes near the window, and again when `key` changes.
 * Without WebGL `depth` becomes "flat", and the page shows its flat picture. Give the canvas `key={id}`.
 */
export function useSpace<T extends { dispose(): void }>(make: (canvas: HTMLCanvasElement, o: { still: boolean; onLost(): void }) => Promise<T>, key = "") {
  const canvas = useRef<HTMLCanvasElement>(null), space = useRef<T>(undefined), latest = useRef(make);
  const [depth, setDepth] = useState<Depth>("wait");
  latest.current = make;
  useEffect(() => {
    if (!webgl()) return setDepth("flat");
    let gone = false;
    const flat = () => { if (!gone) setDepth("flat"); };
    const near = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting) return;
      near.disconnect();
      latest.current(canvas.current!, { still: calm(), onLost: flat }).then((made) => {
        if (gone) return made.dispose();
        space.current = made;
        setDepth("deep");
      }).catch(flat);
    }, { rootMargin: "400px" });
    near.observe(canvas.current!);
    return () => { gone = true; near.disconnect(); space.current?.dispose(); space.current = undefined; };
  }, [key]);
  return { canvas, space, depth, id: key };
}
/** Where the pointer is on an element, in pixels, and the size of the element. */
export const spot = (e: { clientX: number; clientY: number; currentTarget: Element }) => { const b = e.currentTarget.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top, b.width, b.height] as const; };
