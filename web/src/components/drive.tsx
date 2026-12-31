"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { IndexedItem } from "@/lib/vault";
import { useSession, useVault } from "./session";
import { messageOf } from "./toast";

/**
 * Everything you own, decrypted once and kept while the vault is open. Search,
 * recents, storage and access all read from here; none of them asks the server.
 */
interface DriveApi {
  items: IndexedItem[] | null;
  error: string;
  /** Call after anything changed. Pages that list from the server watch `tick`. */
  changed(): void;
  tick: number;
  at(id: string): IndexedItem | undefined;
}
const Ctx = createContext<DriveApi | null>(null);
export function useDrive(): DriveApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDrive needs DriveProvider");
  return v;
}

export function DriveProvider({ children }: { children: ReactNode }) {
  const vault = useVault();
  const { refresh } = useSession();
  const [items, setItems] = useState<IndexedItem[] | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const loaded = useRef(0);
  const changed = useCallback(() => { setTick((t) => t + 1); void refresh(); }, [refresh]);

  useEffect(() => {
    let live = true;
    loaded.current = Date.now();
    vault.index().then((l) => { if (live) { setItems(l); setError(""); } }, (e: unknown) => { if (live) setError(messageOf(e)); });
    return () => { live = false; };
  }, [vault, tick]);

  // Another device may have changed things while this window was in the background.
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible" && Date.now() - loaded.current > 60_000) changed(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [changed]);

  const byId = useMemo(() => new Map((items ?? []).map((i) => [i.id, i])), [items]);
  const value = useMemo(() => ({ items, error, changed, tick, at: (id: string) => byId.get(id) }), [items, error, changed, tick, byId]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const inUse = (items: IndexedItem[]) => items.filter((i) => !i.trashed);
/** The place of an item in words, without the top folder unless that is all there is. */
export const placeOf = (i: IndexedItem) => (i.path.length > 1 ? i.path.slice(1) : i.path).map((p) => p.name).join(" / ");
export const folderLink = (id: string, rootId: string) => (id === rootId ? "/drive" : `/drive?f=${id}`);
