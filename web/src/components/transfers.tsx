"use client";

import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, CircleAlert, CircleCheck, Clock3, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NetworkError } from "@/lib/api";
import { kindOf } from "@/lib/kinds";
import { freeName, type Picked } from "@/lib/pick";
import { keepThumb } from "@/lib/thumbs";
import type { FileSource, Item, Progress } from "@/lib/vault";
import { useDrive } from "./drive";
import { useVault } from "./session";
import { messageOf, useToast } from "./toast";
import { Button, count, Dialog, formatBytes } from "./ui";

export interface Transfer {
  id: number; dir: "up" | "down"; name: string; size?: number; done: number; total: number;
  /** Chunks already encrypted; for downloads the same as done. */
  sealed: number; signing: boolean; state: "queued" | "running" | "done" | "failed"; error?: string; from: number; to: number;
}
type Job = (progress: Progress, signal: AbortSignal) => Promise<unknown>;

interface TransferApi {
  list: Transfer[];
  start(dir: Transfer["dir"], name: string, job: Job, size?: number): Promise<boolean>;
  /** Encrypts and uploads files into a folder, asking first when names are taken. */
  upload(folder: string, files: Picked[]): Promise<void>;
  stop(id: number): void;
  drop(id: number): void;
  clear(): void;
}

const Ctx = createContext<TransferApi | null>(null);
export function useTransfers(): TransferApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useTransfers needs TransferProvider");
  return v;
}

let nextId = 1;
type Choice = "version" | "both" | "skip" | null;

/** Keeps uploads and downloads running, and visible, while the person moves between pages. */
export function TransferProvider({ children }: { children: ReactNode }) {
  const vault = useVault();
  const drive = useDrive();
  const toast = useToast();
  const [list, setList] = useState<Transfer[]>([]);
  const [clash, setClash] = useState<{ names: string[]; pick: (c: Choice) => void } | null>(null);
  const stops = useRef(new Map<number, AbortController>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const patch = useCallback((id: number, p: Partial<Transfer>) => setList((l) => l.map((t) => (t.id === id ? { ...t, ...p } : t))), []);
  const drop = useCallback((id: number) => setList((l) => l.filter((t) => t.id !== id)), []);
  const add = useCallback((dir: Transfer["dir"], name: string, size: number | undefined, state: Transfer["state"]) => {
    const id = nextId++;
    stops.current.set(id, new AbortController());
    setList((l) => [...l, { id, dir, name, size, done: 0, total: 1, sealed: 0, signing: false, state, from: Date.now(), to: 0 }]);
    return id;
  }, []);

  const run = useCallback(async (id: number, dir: Transfer["dir"], name: string, job: Job) => {
    const stop = stops.current.get(id)!;
    try {
      stop.signal.throwIfAborted();
      patch(id, { state: "running", from: Date.now() });
      await job((done, total, more) => patch(id, { done, total, sealed: more?.sealed ?? done, signing: !!more?.signing }), stop.signal);
      patch(id, { state: "done", to: Date.now() });
      return true;
    } catch (e) {
      if (stop.signal.aborted) {
        drop(id);
        toast.say(dir === "up" ? `Paused ${name}. Continue it from Files.` : `Stopped ${name}.`);
      } else {
        patch(id, { state: "failed", error: messageOf(e) + (e instanceof NetworkError ? " What was already transferred is kept." : "") });
      }
      return false;
    } finally {
      stops.current.delete(id);
    }
  }, [drop, patch, toast]);

  const start = useCallback<TransferApi["start"]>((dir, name, job, size) => run(add(dir, name, size, "running"), dir, name, job), [add, run]);

  const { changed } = drive;
  const upload = useCallback<TransferApi["upload"]>(async (folder, files) => {
    if (!files.length) return;
    // Folders first. One that already exists under the same name is used, not doubled.
    const folders = new Map<string, string>([["", folder]]), inside = new Map<string, Item[]>();
    const items = async (id: string) => { if (!inside.has(id)) inside.set(id, await vault.list(id)); return inside.get(id)!; };
    const jobs: { file: Picked["file"]; to: string; over?: string }[] = [];
    try {
      for (const { file, dirs } of files) {
        let path = "", at = folder;
        for (const d of dirs) {
          path += `/${d}`;
          if (!folders.has(path)) {
            const have = (await items(at)).find((i) => i.kind === "folder" && i.name === d);
            const id = have?.id ?? await vault.createFolder(at, d);
            if (!have) inside.set(id, []);
            folders.set(path, id);
          }
          at = folders.get(path)!;
        }
        jobs.push({ file, to: at, over: (await items(at)).find((i) => i.kind === "file" && i.name === file.name.trim().normalize("NFC"))?.id });
      }
    } catch (e) {
      toast.fail(e);
      changed();
      return;
    }
    const taken = jobs.filter((j) => j.over);
    let choice: Choice = "version";
    if (taken.length) choice = await new Promise<Choice>((pick) => setClash({ names: taken.map((j) => j.file.name), pick }));
    setClash(null);
    if (choice === null) { changed(); return; }
    const ready = jobs.filter((j) => !j.over || choice !== "skip").map((j) => {
      let f: FileSource & { blob?: Blob } = j.file;
      if (j.over && choice === "both") { const names = new Set(inside.get(j.to)!.map((i) => i.name)); f = { ...f, name: freeName(f.name, names) }; }
      return { ...j, file: f, over: choice === "both" ? undefined : j.over, id: add("up", f.name, f.size, "queued") };
    });
    // One file at a time: chunks of one file already go out three at once.
    const mine = queue.current.then(async () => {
      for (const j of ready) {
        let id = "";
        const fine = await run(j.id, "up", j.file.name, async (p, s) => { id = j.over ? await vault.uploadVersion(j.over, j.file, p, s) : await vault.uploadNew(j.to, j.file, p, s); });
        if (fine && !j.over && j.file.blob && j.file.size < 30e6 && kindOf({ name: j.file.name, mime: j.file.type }) === "picture") void keepThumb(id, 1, j.file.blob);
        changed();
      }
    });
    queue.current = mine;
    await mine;
  }, [vault, toast, changed, add, run]);

  const stop = useCallback((id: number) => {
    stops.current.get(id)?.abort(new Error("stopped"));
    setList((l) => l.filter((t) => !(t.id === id && t.state === "queued")));
  }, []);
  const clear = useCallback(() => setList((l) => l.filter((t) => t.state === "running" || t.state === "queued")), []);
  const running = list.some((t) => t.state === "running" || t.state === "queued");
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [running]);

  const value = useMemo(() => ({ list, start, upload, stop, drop, clear }), [list, start, upload, stop, drop, clear]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <Tray />
      {clash && (
        <Dialog title={clash.names.length === 1 ? `${clash.names[0]} is already here` : `${clash.names.length} files are already here`} onClose={() => clash.pick(null)}>
          {clash.names.length > 1 && <ul className="small soft wrap">{clash.names.slice(0, 6).map((n) => <li key={n}>{n}</li>)}{clash.names.length > 6 && <li>and {clash.names.length - 6} more</li>}</ul>}
          <p>A new version keeps the old one in the history, so nothing is lost.</p>
          <div className="row end">
            <Button onClick={() => clash.pick("skip")}>Skip</Button>
            <Button onClick={() => clash.pick("both")}>Keep both</Button>
            <Button className="primary" onClick={() => clash.pick("version")}>Save as new version</Button>
          </div>
        </Dialog>
      )}
    </Ctx.Provider>
  );
}

/** The step a transfer is in, in words. */
export function stepOf(t: Transfer): string {
  if (t.state === "queued") return "Waiting";
  if (t.state === "failed") return "Failed";
  if (t.state === "done") return t.dir === "up" ? "Encrypted and stored" : "Checked and saved";
  if (t.dir === "down") return t.done === 0 ? "Fetching" : "Checking and decrypting";
  if (t.signing) return "Signing";
  if (t.done === 0) return "Encrypting";
  return t.sealed < t.total ? "Encrypting and uploading" : "Uploading";
}

/** One cell per chunk: empty, encrypted, on the server. */
export function ChunkStrip({ t }: { t: Transfer }) {
  const n = Math.min(t.total, 80), at = (v: number) => (t.state === "done" ? 100 : (v / t.total) * 100);
  return (
    <div className="strip" data-state={t.state}>
      <span className="strip-sealed" style={{ width: `${at(t.sealed)}%` }} />
      <span className="strip-sent" style={{ width: `${at(t.done)}%` }} />
      {n > 1 && <span className="strip-cells" style={{ backgroundSize: `${100 / n}% 100%` }} />}
      <progress className="sr" value={t.done} max={t.total} aria-label={`Progress of ${t.name}`} />
    </div>
  );
}

export function TransferRow({ t, full }: { t: Transfer; full?: boolean }) {
  const { stop, drop } = useTransfers();
  const Icon = t.state === "failed" ? CircleAlert : t.state === "done" ? CircleCheck : t.state === "queued" ? Clock3 : t.dir === "up" ? ArrowUp : ArrowDown;
  const secs = Math.max(0.05, (t.to - t.from) / 1000);
  return (
    <li className="transfer" data-state={t.state}>
      <Icon size={17} aria-hidden />
      <span className="transfer-name wrap">{t.name}</span>
      {t.state === "running" || t.state === "queued"
        ? <button type="button" className="btn small plain" aria-label={`${t.dir === "up" && t.state === "running" ? "Pause" : "Stop"} ${t.name}`} onClick={() => stop(t.id)}>{t.dir === "up" && t.state === "running" ? "Pause" : "Stop"}</button>
        : <button type="button" className="icon-btn" aria-label={`Dismiss ${t.name}`} onClick={() => drop(t.id)}><X size={16} /></button>}
      {t.state === "failed" ? <span className="transfer-say" role="alert">{t.error}</span> : (
        <>
          <ChunkStrip t={t} />
          <span className="transfer-say num">
            <b>{stepOf(t)}</b>
            {t.state === "running" && (t.dir === "up" ? ` ${t.sealed} of ${count(t.total, "chunk")} encrypted, ${t.done} on the server` : ` ${t.done} of ${count(t.total, "chunk")}`)}
            {t.state === "done" && t.size !== undefined && ` ${formatBytes(t.size)}${full ? ` in ${secs < 10 ? secs.toFixed(1) : Math.round(secs)} s` : ""}`}
          </span>
        </>
      )}
    </li>
  );
}

function Tray() {
  const { list, clear } = useTransfers();
  const [small, setSmall] = useState(false);
  const path = usePathname();
  const busy = list.filter((t) => t.state === "running" || t.state === "queued").length;
  // Finished transfers leave the tray by themselves; failures stay until they are read.
  const calm = busy === 0 && list.length > 0 && list.every((t) => t.state === "done");
  useEffect(() => {
    if (!calm || path === "/upload") return;
    const t = setTimeout(clear, 6000);
    return () => clearTimeout(t);
  }, [calm, clear, path]);
  if (!list.length || path === "/upload") return null;
  return (
    <section className="tray" aria-label="Transfers">
      <div className="tray-head">
        <h2>{busy ? `${count(busy, "transfer")} in progress` : "Transfers"}</h2>
        <button type="button" className="icon-btn" aria-label={small ? "Show transfers" : "Fold transfers"} aria-expanded={!small} onClick={() => setSmall(!small)}>{small ? <ChevronUp size={17} /> : <ChevronDown size={17} />}</button>
        {!busy && <button type="button" className="icon-btn" aria-label="Close transfers" onClick={clear}><X size={17} /></button>}
      </div>
      {!small && <ul>{list.map((t) => <TransferRow key={t.id} t={t} />)}</ul>}
    </section>
  );
}
