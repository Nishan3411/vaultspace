"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { calm } from "@/lib/metal/able";

/** The picture of the app stands behind two leaves of steel. Scrolling turns the wheel and opens them. */
export function Leaves({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const e = root.current!;
    if (calm()) return;
    let goal = 0, now = 0, frame = 0, last = 0;
    const tick = (t: number) => {
      now += (goal - now) * (1 - Math.exp(-Math.min(0.05, (t - last) / 1000) * 7));
      last = t;
      if (Math.abs(goal - now) < 0.001) now = goal;
      e.style.setProperty("--p", now.toFixed(4));
      frame = now === goal ? 0 : requestAnimationFrame(tick);
    };
    const update = () => {
      const r = e.getBoundingClientRect(), high = Math.min(r.height, innerHeight);
      goal = Math.max(0, Math.min(1, (innerHeight - r.top - high * 0.3) / (high * 0.75)));
      if (!frame && goal !== now) { last = performance.now(); frame = requestAnimationFrame(tick); }
    };
    addEventListener("scroll", update, { passive: true });
    addEventListener("resize", update);
    update();
    return () => { cancelAnimationFrame(frame); removeEventListener("scroll", update); removeEventListener("resize", update); };
  }, []);
  const leaf = (side: string) => <div className={`leaf leaf-${side}`} aria-hidden="true"><i /><b /><b /><b /><b /></div>;
  return <div className="leaves" ref={root}>{children}{leaf("left")}{leaf("right")}</div>;
}
