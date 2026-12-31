"use client";

import Link from "next/link";
import { useState } from "react";
import { Browser } from "@/components/browser";
import { inUse, placeOf, useDrive } from "@/components/drive";
import { useSession } from "@/components/session";
import { count, Empty, formatBytes, Loading, LoadError, PageHead } from "@/components/ui";
import { KIND_NAME, KINDS, kindOf, type Kind } from "@/lib/kinds";

type Part = Kind | "old" | "trash";

export function Storage() {
  const { info } = useSession();
  const drive = useDrive();
  const [on, setOn] = useState<Part | null>(null);
  if (drive.error && !drive.items) return <><h1 className="sr">Storage</h1><LoadError error={drive.error} retry={drive.changed} /></>;
  if (!drive.items || !info) return <Loading what="Adding up your files" />;
  const files = drive.items.filter((i) => i.kind === "file"), live = inUse(files), binned = files.filter((i) => i.trashed);
  const old = (i: (typeof files)[number]) => Math.max(0, i.storedBytes - i.sealed.bytes);
  const sum = (l: typeof files, f = (i: (typeof files)[number]) => i.sealed.bytes) => l.reduce((n, i) => n + f(i), 0);
  const parts: { id: Part; name: string; n: string; bytes: number }[] = [
    ...KINDS.map((k) => { const l = live.filter((i) => kindOf(i) === k); return { id: k as Part, name: KIND_NAME[k], n: count(l.length, "file"), bytes: sum(l) }; }),
    { id: "old" as Part, name: "Earlier versions", n: count(live.reduce((n, i) => n + Math.max(0, i.versions - 1), 0), "version"), bytes: sum(live, old) },
    { id: "trash" as Part, name: "Trash", n: count(binned.length, "file"), bytes: sum(binned, (i) => i.storedBytes) },
  ].filter((p) => p.bytes > 0);
  const known = parts.reduce((n, p) => n + p.bytes, 0), rest = Math.max(0, info.usedBytes - known);
  const list = (on === "trash" ? binned : on === "old" ? live.filter((i) => old(i) > 0).sort((a, b) => old(b) - old(a)) : live.filter((i) => !on || kindOf(i) === on).sort((a, b) => b.storedBytes - a.storedBytes)).slice(0, on ? 200 : 25);
  const now = parts.find((p) => p.id === on), share = (b: number) => `${b / info.usedBytes < 0.01 ? "<1" : Math.round((b / info.usedBytes) * 100)} %`;
  return (
    <>
      <PageHead title="Storage">{formatBytes(info.usedBytes)} of {formatBytes(info.quotaBytes)} used. Encryption itself adds 40 bytes to each chunk of 1 MiB.</PageHead>
      {files.length === 0 ? <Empty title="Nothing stored yet"><p>Files, their earlier versions and the trash will be added up here.</p></Empty> : (
        <>
          <figure className="space" aria-labelledby="space-h">
            <figcaption id="space-h" className="sr">What takes up space</figcaption>
            <div className="space-bar" aria-hidden>
              {parts.map((p) => <span key={p.id} data-kind={p.id} data-dim={(on && on !== p.id) || undefined} style={{ flexGrow: p.bytes }} title={`${p.name}: ${formatBytes(p.bytes)}`} onClick={() => setOn(on === p.id ? null : p.id)} />)}
            </div>
            <table className="space-table">
              <thead><tr><th scope="col">Kind</th><th scope="col" className="num">Files</th><th scope="col" className="num">Space</th><th scope="col" className="num">Share</th></tr></thead>
              <tbody>
                {parts.map((p) => <tr key={p.id} data-on={on === p.id || undefined}><th scope="row"><button type="button" aria-pressed={on === p.id} onClick={() => setOn(on === p.id ? null : p.id)}><i data-kind={p.id} />{p.name}</button></th><td className="num">{p.n}</td><td className="num">{formatBytes(p.bytes)}</td><td className="num">{share(p.bytes)}</td></tr>)}
                {rest > 0 && <tr><th scope="row"><span><i data-kind="rest" />Unfinished uploads and others</span></th><td /><td className="num">{formatBytes(rest)}</td><td className="num">{share(rest)}</td></tr>}
              </tbody>
            </table>
          </figure>
          <section aria-labelledby="big-h">
            <div className="row between span-head"><h2 id="big-h">{now ? `${now.name}, largest first` : "Largest files"}</h2>{on === "trash" && <Link className="btn small" href="/trash">Open the trash</Link>}</div>
            {on === "old" && <p className="soft small">Single versions cannot be deleted yet. Deleting a file for good removes all of its versions.</p>}
            <Browser key={on ?? "all"} label="Largest files" items={list} place={placeOf} top={on === "trash"} column={{ head: "With all versions", cell: (i) => <span className="num">{formatBytes(i.storedBytes)}{i.versions > 1 && <span className="soft"> in {i.versions} versions</span>}</span> }} />
          </section>
        </>
      )}
    </>
  );
}
