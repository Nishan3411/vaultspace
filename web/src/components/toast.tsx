"use client";

import { CircleAlert, CircleCheck } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

interface Toast { id: number; text: string; bad: boolean; undo?: () => void }
interface ToastApi { say(text: string, undo?: () => void): void; fail(e: unknown): void }

const Ctx = createContext<ToastApi>({ say: () => undefined, fail: () => undefined });
export const useToast = () => useContext(Ctx);

export function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "Something went wrong.";
}

let next = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const drop = useCallback((id: number) => setList((l) => l.filter((t) => t.id !== id)), []);
  const add = useCallback((text: string, bad: boolean, undo?: () => void) => {
    const id = next++;
    setList((l) => [...l.slice(-2), { id, text, bad, undo }]);
    setTimeout(() => drop(id), bad || undo ? 9000 : 4500);
  }, [drop]);
  const api = useMemo(() => ({ say: (t: string, undo?: () => void) => add(t, false, undo), fail: (e: unknown) => add(messageOf(e), true) }), [add]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {list.map((t) => (
          <div key={t.id} className={`toast ${t.bad ? "bad" : ""}`}>
            {t.bad ? <CircleAlert size={20} aria-label="Problem" /> : <CircleCheck size={20} aria-label="Done" />}
            <span>{t.text}</span>
            {t.undo && <button type="button" onClick={() => { drop(t.id); t.undo!(); }}>Undo</button>}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
