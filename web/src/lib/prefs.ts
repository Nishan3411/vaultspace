"use client";

import { useSyncExternalStore } from "react";

/** How this browser shows things. Nothing here says anything about the files. */
export interface Prefs {
  theme: "system" | "light" | "dark";
  density: "roomy" | "tight";
  layout: "list" | "grid";
  /** Idle minutes until the keys are wiped. */
  idle: 5 | 15 | 30 | 60;
  details: boolean;
  detailsWidth: number;
  /** Decrypt pictures to show them in the grid. */
  pictures: boolean;
  hintsSeen: boolean;
}
const DEFAULTS: Prefs = { theme: "system", density: "roomy", layout: "list", idle: 15, details: true, detailsWidth: 320, pictures: false, hintsSeen: false };
const KEY = "vaultspace:prefs";
const watchers = new Set<() => void>();
let now: Prefs | null = null;

/** On a small screen the details cover the list, so there they wait until they are asked for. */
const small = () => typeof innerWidth === "number" && innerWidth < 1000;

function read(): Prefs {
  if (!now) {
    try {
      now = { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>) };
    } catch {
      now = DEFAULTS;
    }
    if (small()) now = { ...now, details: false };
  }
  return now;
}

export function setPrefs(p: Partial<Prefs>): void {
  const { details } = read();
  now = { ...read(), ...p };
  try {
    localStorage.setItem(KEY, JSON.stringify(small() ? { ...now, details: details || DEFAULTS.details } : now));
  } catch {
    /* it still applies until the page is closed */
  }
  if (now.theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = now.theme;
  for (const w of watchers) w();
}

export const resetPrefs = () => setPrefs(DEFAULTS);

export function usePrefs(): Prefs {
  return useSyncExternalStore((w) => { watchers.add(w); return () => watchers.delete(w); }, read, () => DEFAULTS);
}
