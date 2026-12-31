"use client";

import { extOf, kindOf, type Kind } from "@/lib/kinds";
import { useThumb } from "@/lib/thumbs";
import type { Item } from "@/lib/vault";

const LINES: Record<Kind, string> = {
  picture: "M9 30l7-8 5 5 4-4 6 7M25 17.5a2 2 0 1 0 .01 0",
  document: "M10 17h14M10 21.500h20M10 26h20M10 30.500h12",
  sheet: "M10 17h20v14H10zM10 21.700h20M10 26.300h20M17 17v14",
  text: "M10 17.500h9M13 22h14M13 26.500h10M10 31h6",
  sound: "M10 24v2M14 20v10M18 17v16M22 21v8M26 19v12M30 24v2",
  video: "M15 18v13l12-6.500z",
  archive: "M20 5v4M20 11v3M20 16v3M17.500 21h5v6h-5z",
  other: "M14 24h.01M20 24h.01M26 24h.01",
};

/** A folder, or a sheet of paper that shows what kind of file it is. Sealed items show neither. */
export function Glyph({ item, size = 30, sealed }: { item: Pick<Item, "kind" | "name" | "mime" | "problem">; size?: number; sealed?: boolean }) {
  if (sealed) {
    return (
      <svg className="glyph sealed" width={size} height={size} viewBox="0 0 40 40" aria-hidden>
        <rect x="6" y="6" width="28" height="28" rx="2" /><path d="M11 13h7M21 13h8M11 18h4M18 18h11M11 23h9M23 23h6M11 28h5M19 28h9" />
      </svg>
    );
  }
  if (item.kind === "folder") {
    return <svg className="glyph folder" width={size} height={size} viewBox="0 0 40 40" aria-hidden><path className="back" d="M4 10.500a2 2 0 0 1 2-2h9l3.500 4H34a2 2 0 0 1 2 2V31a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><path className="front" d="M4 17h32v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /></svg>;
  }
  const kind = kindOf(item);
  return (
    <svg className="glyph sheetglyph" data-kind={kind} width={size} height={size} viewBox="0 0 40 40" aria-hidden>
      <path className="paper" d="M7 3.500h18.500L34 12v23a1.500 1.500 0 0 1-1.500 1.500h-25A1.500 1.500 0 0 1 6 35V5a1.500 1.500 0 0 1 1-1.500z" />
      <path className="fold" d="M25.500 3.500V12H34" /><path className="lines" d={LINES[kind]} />
    </svg>
  );
}

/** The large form for tiles, details and previews: a real picture if this session has one. */
export function Plate({ item, sealed }: { item: Item; sealed?: boolean }) {
  const thumb = useThumb(item.id, item.version);
  const ext = extOf(item.name);
  return (
    <div className="plate" data-thumb={(!!thumb && !sealed) || undefined}>
      {thumb && !sealed ? <img src={thumb} alt="" draggable={false} /> : <Glyph item={item} size={76} sealed={sealed} />}
      {!thumb && !sealed && item.kind === "file" && ext && !item.problem && <span>{ext}</span>}
    </div>
  );
}
