"use client";

import { useSyncExternalStore } from "react";

/**
 * Small pictures of files that were decrypted or uploaded in this session. They
 * live in memory only and go when the vault locks. Storing them with the file
 * would tell the server which files are pictures.
 */
const urls = new Map<string, string>();
const watchers = new Set<() => void>();
let stamp = 0;
const changed = () => { stamp++; for (const w of watchers) w(); };
const key = (id: string, version: number) => `${id}:${version}`;

export async function keepThumb(id: string, version: number, picture: Blob): Promise<void> {
  if (urls.has(key(id, version))) return;
  try {
    const full = await createImageBitmap(picture);
    const k = Math.min(1, 480 / Math.max(full.width, full.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(full.width * k));
    c.height = Math.max(1, Math.round(full.height * k));
    c.getContext("2d")!.drawImage(full, 0, 0, c.width, c.height);
    full.close();
    const small = await new Promise<Blob | null>((r) => c.toBlob(r, "image/webp", 0.82));
    if (small) urls.set(key(id, version), URL.createObjectURL(small));
    changed();
  } catch {
    /* not a picture this browser can read: the drawn icon stays */
  }
}

export function dropThumbs(): void {
  for (const u of urls.values()) URL.revokeObjectURL(u);
  urls.clear();
  changed();
}

export function useThumb(id: string, version: number): string | undefined {
  useSyncExternalStore((w) => { watchers.add(w); return () => watchers.delete(w); }, () => stamp, () => 0);
  return urls.get(key(id, version));
}
export const hasThumb = (id: string, version: number) => urls.has(key(id, version));
