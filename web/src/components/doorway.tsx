"use client";

import { useEffect, useRef, useState } from "react";
import { calm, webgl } from "@/lib/metal/able";
import type { Entrance } from "@/lib/metal/entrance";
import { DoorFace } from "./mark";

/** A door that was just unlocked. It is kept for a moment, so that the app can open the same door and go through it. */
let kept: { canvas: HTMLCanvasElement; door: Entrance; timer: ReturnType<typeof setTimeout> } | undefined;
const letGo = () => { if (!kept) return; clearTimeout(kept.timer); kept.canvas.remove(); kept.door.dispose(); kept = undefined; };

/** The door on the entry pages, in 3D where the browser can. The flat drawing gives its place, and stays if it cannot. */
export function Doorway({ busy }: { busy: boolean }) {
  const host = useRef<HTMLDivElement>(null), door = useRef<Entrance>(undefined), worked = useRef(-1e9), now = useRef(busy);
  const [deep, setDeep] = useState(false);
  now.current = busy;
  useEffect(() => { door.current?.busy(busy); if (busy) return () => { worked.current = performance.now(); }; }, [busy]);
  useEffect(() => {
    const box = host.current!, page = box.closest("main")!;
    if (!webgl()) return;
    let gone = false;
    const canvas = document.createElement("canvas"), face = box.querySelector("svg")!;
    const spot = () => { const a = face.getBoundingClientRect(), b = canvas.getBoundingClientRect(); return { x: a.left + a.width / 2 - b.left, y: a.top + a.height / 2 - b.top, r: a.width / 2 }; };
    canvas.setAttribute("aria-hidden", "true");
    box.append(canvas);
    const flat = () => { canvas.remove(); if (!gone) setDeep(false); };
    import("@/lib/metal/entrance").then((m) => m.entrance(canvas, spot, { still: calm(), onLost: flat })).then((made) => {
      if (gone) return made.dispose();
      door.current = made;
      made.busy(now.current);
      setDeep(true);
    }).catch(flat);
    const typed = () => door.current?.nudge();
    const moved = (e: PointerEvent) => door.current?.pointer((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
    page.addEventListener("input", typed);
    page.addEventListener("pointermove", moved);
    return () => {
      gone = true;
      page.removeEventListener("input", typed);
      page.removeEventListener("pointermove", moved);
      const made = door.current;
      door.current = undefined;
      if (!made) return;
      if (!calm() && (now.current || performance.now() - worked.current < 4000)) { letGo(); kept = { canvas, door: made, timer: setTimeout(letGo, 2500) }; }
      else made.dispose();
    };
  }, []);
  return <div className="doorway" ref={host} data-deep={deep || undefined} aria-hidden><DoorFace /></div>;
}

/** Once after unlocking: the door opens, and the vault is behind it. Any key or press skips it. */
export function Opening({ onDone }: { onDone(): void }) {
  const host = useRef<HTMLDivElement>(null), end = useRef(onDone);
  const [deep, setDeep] = useState(false);
  end.current = onDone;
  useEffect(() => {
    const mine = kept, stop = () => end.current();
    kept = undefined;
    // Without the 3D door, a drawn one swings on its hinges.
    const timer = setTimeout(stop, mine ? 4000 : 1300);
    if (mine) { clearTimeout(mine.timer); host.current!.append(mine.canvas); setDeep(true); mine.door.enter(stop); }
    addEventListener("keydown", stop, true);
    addEventListener("pointerdown", stop, true);
    return () => { clearTimeout(timer); removeEventListener("keydown", stop, true); removeEventListener("pointerdown", stop, true); mine?.canvas.remove(); mine?.door.dispose(); };
  }, []);
  return <div className="opening" ref={host} data-deep={deep || undefined} aria-hidden>{!deep && <div className="opening-leaf"><DoorFace open /></div>}</div>;
}
