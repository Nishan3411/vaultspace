"use client";

import { Lock, LockOpen, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { spot, useSpace } from "@/components/space";
import type { Boxes } from "@/lib/metal/boxes";

type State = "shut" | "open" | "partly";
interface Case { who: string; short: string; rows: [State, string][]; text: string; weak?: boolean }
const ASSETS = ["What is in your files", "Names of files and folders", "Sizes, times, who shares with whom"];
const CASES: Case[] = [
  { who: "A thief with the server’s disk", short: "or a stolen backup", rows: [["shut", "Locked pieces"], ["shut", "Locked names"], ["open", "Readable"]], text: "They can try passwords, at the price of two Argon2id runs per guess. A weak password can still be guessed, and then that account opens." },
  { who: "An operator who reads along", short: "every request, every log", rows: [["shut", "Locked pieces"], ["shut", "Locked names"], ["open", "Readable"]], text: "Tests search every request, every stored file and the log for planted names, contents, passwords and keys. They find none." },
  { who: "A server that lies", short: "swaps, cuts, rewinds", rows: [["shut", "Changes are noticed"], ["partly", "An old name can be shown"], ["open", "Readable"]], text: "Altered, swapped or missing pieces stop the download. It can still withhold things, or leave an item out of a list without a trace." },
  { who: "A stranger with your link", short: "forwarded, or found", rows: [["partly", "One version of one file"], ["partly", "The name of that file"], ["shut", "Nothing else"]], text: "Give links a password, an end date or a limit. You can revoke one at any time. A copy that was downloaded stays where it is." },
  { who: "Somebody who knows your password", short: "read over your shoulder", rows: [["open", "Everything"], ["open", "Everything"], ["open", "Everything"]], text: "A second factor stops them at the sign-in. It is not part of the keys, so it does not help if they also have the server’s disk." },
  { who: "A server that changes the app", short: "the weak point", rows: [["open", "Everything"], ["open", "Everything"], ["open", "Everything"]], text: "Your browser gets the locking code from the server it should distrust. A hostile server could send you a page that passes your password on. No web app of this kind can rule that out, and this one does not claim to.", weak: true },
];
const WORD: Record<State, string> = { shut: "Safe", open: "Exposed", partly: "Partly" };

export function Who() {
  const [at, setAt] = useState(0), c = CASES[at];
  const fates = c.rows.map(([s]) => s);
  const of = useSpace<Boxes>(async (canvas, o) => (await import("@/lib/metal/boxes")).boxes(canvas, [fates, !!c.weak], o));
  useEffect(() => { of.space.current?.set(fates, !!c.weak); }, [at, of.depth]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="who" id="who" aria-labelledby="who-h">
      <header><h2 id="who-h">Who gets what, if it goes wrong.</h2><p className="lede">A lock is only worth as much as the honesty about where it ends.</p></header>
      <div className="who-body">
        <fieldset><legend className="sr">Who it is</legend>{CASES.map((k, i) => <label key={k.who} data-weak={k.weak}><input type="radio" name="who" checked={i === at} onChange={() => setAt(i)} /><b>{k.who}</b><span>{k.short}</span></label>)}</fieldset>
        <div className="who-says" data-flat={of.depth === "flat" || undefined}>
          {of.depth !== "flat" && <canvas key={of.id} ref={of.canvas} className="boxes3" data-depth={of.depth} aria-hidden="true" onPointerMove={(e) => { if (e.pointerType !== "mouse") return; const [x, y, w, h] = spot(e); of.space.current?.pointer((x / w) * 2 - 1, (y / h) * 2 - 1); }} onPointerLeave={() => of.space.current?.pointer(0, 0)} />}
          <div role="status">
          <dl>{ASSETS.map((a, i) => { const [s, t] = c.rows[i]; return <div key={a} data-state={s}><dt>{a}</dt><dd>{s === "shut" ? <Lock size={26} aria-hidden /> : s === "open" ? <LockOpen size={26} aria-hidden /> : <TriangleAlert size={26} aria-hidden />}<b>{WORD[s]}</b><span>{t}</span></dd></div>; })}</dl>
          <p>{c.text}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
