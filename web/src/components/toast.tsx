"use client";

import { CircleAlert, CircleCheck } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

interface Toast { id: number; text: string; bad: boolean }
interface ToastApi { say(text: string): void; fail(e: unknown): void }

const Ctx = createContext<ToastApi>({ say: () => undefined, fail: () => undefined });
export const useToast = () => useContext(Ctx);

export function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : "Something went wrong.";
}

let next = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const add = useCallback((text: string, bad: boolean) => {
    const id = next++;
    setList((l) => [...l.slice(-2), { id, text, bad }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), bad ? 9000 : 4500);
  }, []);
  const api = useMemo(() => ({ say: (t: string) => add(t, false), fail: (e: unknown) => add(messageOf(e), true) }), [add]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {list.map((t) => (
          <div key={t.id} className="toast">
            {t.bad ? <CircleAlert size={20} aria-label="Problem" /> : <CircleCheck size={20} aria-label="Done" />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
