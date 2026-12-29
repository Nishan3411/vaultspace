"use client";

import { ArrowDown, ArrowUp, CircleAlert, CircleCheck, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NetworkError } from "@/lib/api";
import type { Progress } from "@/lib/vault";
import { messageOf, useToast } from "./toast";

interface Transfer { id: number; dir: "up" | "down"; name: string; done: number; total: number; state: "running" | "done" | "failed"; error?: string }
type Job = (progress: Progress, signal: AbortSignal) => Promise<unknown>;

interface TransferApi { start(dir: Transfer["dir"], name: string, job: Job): Promise<boolean> }

const Ctx = createContext<TransferApi | null>(null);
export function useTransfers(): TransferApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useTransfers needs TransferProvider");
  return v;
}

let nextId = 1;

/** Keeps uploads and downloads running, and visible, while the person moves between pages. */
export function TransferProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [list, setList] = useState<Transfer[]>([]);
  const stops = useRef(new Map<number, AbortController>());
  const patch = useCallback((id: number, p: Partial<Transfer>) => setList((l) => l.map((t) => (t.id === id ? { ...t, ...p } : t))), []);

  const start = useCallback<TransferApi["start"]>(async (dir, name, job) => {
    const id = nextId++, stop = new AbortController();
    stops.current.set(id, stop);
    setList((l) => [...l, { id, dir, name, done: 0, total: 1, state: "running" }]);
    try {
      await job((done, total) => patch(id, { done, total }), stop.signal);
      patch(id, { state: "done" });
      setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), 5000);
      return true;
    } catch (e) {
      if (stop.signal.aborted) {
        setList((l) => l.filter((t) => t.id !== id));
        toast.say(dir === "up" ? `Paused ${name}. Continue it from Files.` : `Stopped ${name}.`);
      } else {
        patch(id, { state: "failed", error: messageOf(e) + (e instanceof NetworkError ? " What was already transferred is kept." : "") });
      }
      return false;
    } finally {
      stops.current.delete(id);
    }
  }, [patch, toast]);

  const running = list.some((t) => t.state === "running");
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [running]);

  const value = useMemo(() => ({ start }), [start]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {list.length > 0 && (
        <section className="tray" aria-label="Transfers">
          <div className="tray-head">
            <span>{running ? "Transferring" : "Transfers"}</span>
            {!running && <button type="button" className="icon-btn" aria-label="Close transfers" onClick={() => setList([])}><X size={18} /></button>}
          </div>
          <ul>
            {list.map((t) => (
              <li key={t.id}>
                <div className="row between">
                  <span className="row grow">
                    {t.state === "failed" ? <CircleAlert size={18} aria-label="Failed" /> : t.state === "done" ? <CircleCheck size={18} aria-label="Finished" /> : t.dir === "up" ? <ArrowUp size={18} aria-label="Uploading" /> : <ArrowDown size={18} aria-label="Downloading" />}
                    <span className="file-name grow">{t.name}</span>
                  </span>
                  {t.state === "running"
                    ? <button type="button" className="btn small plain" onClick={() => stops.current.get(t.id)?.abort(new Error("stopped"))}>{t.dir === "up" ? "Pause" : "Stop"}</button>
                    : t.state === "failed" && <button type="button" className="btn small plain" onClick={() => setList((l) => l.filter((x) => x.id !== t.id))}>Dismiss</button>}
                </div>
                {t.state === "failed" ? <span className="small" role="alert">{t.error}</span> : <progress className="meter" value={t.done} max={t.total} aria-label={`Progress of ${t.name}`} />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Ctx.Provider>
  );
}
