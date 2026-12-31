"use client";

import { FileUp, KeyRound, LockKeyhole, ShieldCheck, TriangleAlert, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Bench, Sealed } from "~/lib/lock";

const START = "Meet me at the north pier at nine. Bring the blue folder, and tell nobody where the key is.";
const SHOWN = 224;
const hex = (b: number) => b.toString(16).padStart(2, "0");
const size = (n: number) => (n < 1000 ? `${n} bytes` : n < 1e6 ? `${(n / 1000).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`);

export function Lock() {
  const root = useRef<HTMLElement>(null), kit = useRef<Bench | null>(null);
  const [text, setText] = useState(START), [file, setFile] = useState<{ name: string; data: Uint8Array } | null>(null);
  const [password, setPassword] = useState("a long enough secret"), [stretch, setStretch] = useState<number | null>(null);
  const [out, setOut] = useState<Sealed | null>(null), [hit, setHit] = useState<number | null>(null);
  const [state, setState] = useState<"idle" | "ready" | "broken">("idle"), [said, setSaid] = useState("");
  const [guess, setGuess] = useState(""), [opened, setOpened] = useState<{ ok: boolean; text: string } | null>(null);
  const name = file?.name ?? "pier.txt";

  const seal = useCallback(() => {
    if (!kit.current) return;
    setHit(null); setOpened(null); setSaid("");
    setOut(kit.current.seal(name, file ? file.data : new TextEncoder().encode(text)));
  }, [name, file, text]);

  // The library is only fetched when somebody comes near.
  useEffect(() => {
    const near = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting) return;
      near.disconnect();
      void import("~/lib/lock").then(async (m) => { kit.current = await m.bench(); setStretch(kit.current.setPassword("a long enough secret")); setState("ready"); }).catch(() => setState("broken"));
    }, { rootMargin: "300px" });
    near.observe(root.current!);
    return () => near.disconnect();
  }, []);
  useEffect(() => { if (state === "ready") seal(); }, [state, seal]);
  useEffect(() => {
    if (state !== "ready" || !password) return;
    const t = setTimeout(() => { setStretch(kit.current!.setPassword(password)); setOpened(null); seal(); }, 350);
    return () => clearTimeout(t);
  }, [password]); // eslint-disable-line react-hooks/exhaustive-deps

  const chunks = out && (hit === null ? out.chunks : out.chunks.map((c, i) => { if (i) return c; const x = c.slice(); x[hit] ^= 1; return x; }));
  const strike = (i: number) => {
    if (!out || !kit.current) return;
    setHit(i); setOpened(null);
    try { kit.current.check(out.chunks.map((c, k) => { if (k) return c; const x = c.slice(); x[i] ^= 1; return x; })); setSaid(""); } catch (e) { setSaid((e as Error).message); }
  };
  const open = () => {
    if (!chunks || !kit.current) return;
    try {
      const plain = kit.current.open(guess, chunks), n = plain.reduce((a, p) => a + p.length, 0);
      setOpened({ ok: true, text: file ? `${file.name}, ${size(n)}. Every byte is the same.` : new TextDecoder().decode(plain[0]) });
    } catch (e) { setOpened({ ok: false, text: (e as Error).message }); }
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    const { MOST } = await import("~/lib/lock");
    if (f.size > MOST) return setSaid("Please choose a file of at most 32 MB here. The app takes larger ones.");
    setFile({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
  };
  const first = chunks?.[0];
  return (
    <section className="lock" id="lock" ref={root} data-theme="dark" aria-labelledby="lock-h">
      <header>
        <h2 id="lock-h">Lock something.</h2>
        <p className="lede">This is the encryption code of the app, running in this page. Nothing you type or choose here is sent anywhere.</p>
      </header>
      <div className="lock-body">
        <div className="lock-you">
          <h3>On your side</h3>
          {file ? <p className="lock-file"><strong className="wrap">{file.name}</strong><span>{size(file.data.length)}</span><button type="button" className="textlink" onClick={() => setFile(null)}>Write a text instead</button></p> : (
            <label className="field"><span className="label">Your text</span><textarea className="input" rows={5} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></label>
          )}
          <label className="btn lock-pick"><FileUp size={17} aria-hidden />Choose a file<input type="file" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} /></label>
          <label className="field"><span className="label">Your password</span><input className="input" type="text" autoComplete="off" spellCheck={false} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <p className="lock-say" role="status">{state === "broken" ? "The encryption library could not be loaded in this browser." : stretch === null ? "The library loads when you get here." : <>Stretching the password took this device <b className="num">{Math.round(stretch)} ms</b>{out && <>, locking {size(out.bytes)} took <b className="num">{out.ms < 1 ? "less than 1" : Math.round(out.ms)} ms</b></>}.</>}</p>
        </div>
        <div className="lock-server">
          <h3>On the server</h3>
          <dl>
            <div><dt>Name</dt><dd className="cut">{out?.name ?? "·"}</dd></div>
            <div><dt><KeyRound size={15} aria-hidden />Account key</dt><dd className="cut">{out?.lockedKeys.account ?? "·"}</dd></div>
            <div><dt><KeyRound size={15} aria-hidden />File key</dt><dd className="cut">{out?.lockedKeys.file ?? "·"}</dd></div>
            <div><dt>Pieces</dt><dd>{out ? `${out.chunks.length}, together ${out.bytes.toLocaleString("en")} bytes` : "·"}</dd></div>
          </dl>
          {/* One stop for the keyboard; the pointer may hit any byte. */}
          <div className="bytes" data-hit={hit !== null || undefined} onClick={(e) => { const i = (e.target as HTMLElement).dataset.i; if (i) strike(Number(i)); }} aria-hidden="true">
            {first ? Array.from(first.subarray(0, SHOWN), (b, i) => <span key={i} data-i={i} data-on={i === hit || undefined}>{hex(b)}</span>) : Array.from({ length: SHOWN }, (_, i) => <span key={i}>··</span>)}
            {first && first.length > SHOWN && <em>and {(first.length - SHOWN).toLocaleString("en")} more</em>}
          </div>
          <div className="lock-do">
            {hit === null
              ? <button type="button" className="btn" disabled={!first} onClick={() => strike(Math.min(41, first!.length - 1))}><TriangleAlert size={17} aria-hidden />Change one bit</button>
              : <button type="button" className="btn" onClick={() => { setHit(null); setSaid(""); setOpened(null); }}><Undo2 size={17} aria-hidden />Put it back</button>}
            <p className="hint">{hit === null ? "Or click on any byte." : `Byte ${hit + 1} is now ${hex(first![hit])}.`}</p>
          </div>
          <p className="lock-alarm" role="status" data-on={!!said || undefined}>{said && <><TriangleAlert size={20} aria-hidden /><span>The browser refuses: <b>{said}</b></span></>}</p>
        </div>
      </div>
      <form className="lock-open" onSubmit={(e) => { e.preventDefault(); open(); }}>
        <label htmlFor="guess">Open it again with</label>
        <input id="guess" className="input" type="text" autoComplete="off" spellCheck={false} placeholder="the password, or a wrong one" value={guess} onChange={(e) => { setGuess(e.target.value); setOpened(null); }} />
        <button type="submit" className="btn primary" disabled={!out || !guess}><LockKeyhole size={17} aria-hidden />Open</button>
        <p role="status" data-ok={opened?.ok}>{opened && <>{opened.ok ? <ShieldCheck size={22} aria-label="Opened" /> : <TriangleAlert size={22} aria-label="Refused" />}<span className="wrap">{opened.text}</span></>}</p>
      </form>
    </section>
  );
}
