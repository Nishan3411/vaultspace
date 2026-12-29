"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Api, ApiError, type SessionInfo } from "@/lib/api";
import { BrowserMemory, IdbChunkCache } from "@/lib/memory";
import { unlock as unlockVault, type Vault, type VaultOptions } from "@/lib/vault";

/**
 * out    - no session
 * locked - signed in, but the keys are not in memory (page reload, idle, or Lock)
 * open   - keys in memory; they are never written to storage
 */
export type Status = "loading" | "out" | "locked" | "open" | "offline";

interface SessionApi {
  status: Status;
  api: Api;
  info: SessionInfo | null;
  vault: Vault | null;
  options: VaultOptions;
  open(v: Vault): Promise<void>;
  unlock(password: string): Promise<void>;
  lock(): void;
  signOut(): Promise<void>;
  refresh(): Promise<void>;
}

const Ctx = createContext<SessionApi | null>(null);

export function useSession(): SessionApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession needs SessionProvider");
  return v;
}

/** The unlocked vault; only for components rendered inside the shell. */
export function useVault(): Vault {
  const { vault } = useSession();
  if (!vault) throw new Error("the vault is locked");
  return vault;
}

const IDLE_LOCK_MS = 15 * 60 * 1000;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [api] = useState(() => new Api());
  const [options] = useState<VaultOptions>(() => ({ memory: new BrowserMemory(), cache: new IdbChunkCache() }));
  const [status, setStatus] = useState<Status>("loading");
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [vault, setVault] = useState<Vault | null>(null);
  const current = useRef<Vault | null>(null);

  const drop = useCallback((to: Status) => {
    current.current?.lock();
    current.current = null;
    setVault(null);
    setStatus(to);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setInfo(await api.session());
      setStatus((s) => (s === "open" ? s : "locked"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) drop("out");
      else setStatus((s) => (s === "loading" ? "offline" : s));
    }
  }, [api, drop]);

  useEffect(() => {
    api.onSignedOut = () => {
      setInfo(null);
      drop("out");
    };
    void refresh();
  }, [api, drop, refresh]);

  const open = useCallback(async (v: Vault) => {
    current.current = v;
    setInfo(await api.session());
    setVault(v);
    setStatus("open");
  }, [api]);

  const unlock = useCallback(async (password: string) => open(await unlockVault(api, password, options)), [api, open, options]);
  const lock = useCallback(() => drop("locked"), [drop]);
  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setInfo(null);
      drop("out");
    }
  }, [api, drop]);

  useEffect(() => {
    if (status !== "open") return;
    let timer = setTimeout(lock, IDLE_LOCK_MS);
    const wake = () => {
      clearTimeout(timer);
      timer = setTimeout(lock, IDLE_LOCK_MS);
    };
    const events = ["pointerdown", "keydown", "scroll"] as const;
    for (const e of events) addEventListener(e, wake, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const e of events) removeEventListener(e, wake);
    };
  }, [status, lock]);

  const value = useMemo(
    () => ({ status, api, info, vault, options, open, unlock, lock, signOut, refresh }),
    [status, api, info, vault, options, open, unlock, lock, signOut, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
