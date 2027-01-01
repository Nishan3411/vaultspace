"use client";

import { FileClock, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useDownload } from "@/components/actions";
import { Browser } from "@/components/browser";
import { IntegrityCheck } from "@/components/details";
import { folderLink, inUse, placeOf, useDrive } from "@/components/drive";
import { useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, count, Empty, formatBytes, formatWhen, Loading, LoadError, Notice, PageHead, useAction, useLoad } from "@/components/ui";
import { safeType, viewerOf } from "@/lib/kinds";
import { diffLines } from "@/lib/text";
import type { Item, VersionView } from "@/lib/vault";

export function Versions() {
  const id = useSearchParams().get("f");
  return id ? <History key={id} id={id} /> : <All />;
}

function All() {
  const { items } = useDrive();
  const list = items && inUse(items).filter((i) => i.versions > 1).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <>
      <PageHead title="Versions">Files with an earlier state you can look at or bring back. Uploading a changed file keeps the old one.</PageHead>
      {!list ? <Loading what="Looking through your files" /> : list.length === 0
        ? <Empty icon={<FileClock size={34} strokeWidth={1.4} aria-hidden />} title="Every file has one version"><p>Upload a file under a name that is already there, or choose “Upload new version” from its menu.</p></Empty>
        : <Browser label="Files with versions" items={list} place={placeOf} column={{ head: "History", cell: (i) => <Link className="textlink" href={`/versions?f=${i.id}`}>{count(i.versions, "version")}<span className="sr"> of {i.name}</span></Link> }} />}
    </>
  );
}

function History({ id }: { id: string }) {
  const vault = useVault();
  const toast = useToast();
  const drive = useDrive();
  const download = useDownload();
  const restore = useAction();
  const { data, error, reload } = useLoad(async () => { const { item, path } = await vault.load(id); return { item, path, list: await vault.versions(id) }; }, `${id}`);
  const [pair, setPair] = useState<[number, number] | null>(null);
  if (error) return <><h1 className="sr">Versions</h1><LoadError error={error} retry={reload} /></>;
  if (!data) return <Loading what="Checking the history" />;
  const { item, path, list } = data, up = path.at(-2);
  const [from, to] = pair ?? [Math.max(1, list[0].number - 1), list[0].number];
  return (
    <>
      <nav aria-label="Folder path"><ol className="crumbs"><li><Link href="/versions">Versions</Link></li>{up && <li><span aria-hidden>·</span><Link href={folderLink(up.id, vault.rootId)}>{up.name}</Link></li>}</ol></nav>
      <PageHead title={item.name} actions={<Link className="btn" href={`/view?f=${id}`}>Open</Link>}>
        {count(list.length, "version")}. Each one is signed and names the one before it, so none can be changed or left out unnoticed.
      </PageHead>
      {restore.error && <Notice kind="bad"><p>{restore.error}</p></Notice>}
      <div className="history">
        <ol className="timeline" aria-label="Versions">
          {list.map((v, i) => (
            <li key={v.number} data-now={i === 0 || undefined} data-in={v.number === from || v.number === to || undefined}>
              <h2>Version {v.number} {i === 0 && <span className="tag good">Current</span>}</h2>
              <p className="small soft">{formatWhen(v.createdAt)}, {formatBytes(v.size)}<br />by <span className="wrap">{v.author === vault.me.email ? "you" : v.author}</span>{v.restoredFrom ? `, restored from version ${v.restoredFrom}` : ""}</p>
              <div className="row">
                {i < list.length - 1 && <Button className="small plain" aria-label={`Compare version ${v.number} with version ${v.number - 1}`} aria-pressed={v.number === to && from === v.number - 1} onClick={() => setPair([v.number - 1, v.number])}>Compare</Button>}
                <Button className="small plain" aria-label={`Download version ${v.number}`} onClick={() => void download.one(id, item.name, v.number, v.size)}>Download</Button>
                {i > 0 && item.role !== "viewer" && <Button className="small plain" icon={<RotateCcw size={15} />} aria-label={`Restore version ${v.number}`} busy={restore.busy} onClick={() => void restore.run(async () => { await vault.restoreVersion(id, v.number); toast.say(`Version ${v.number} is current again`); setPair(null); reload(); drive.changed(); })}>Restore</Button>}
              </div>
            </li>
          ))}
        </ol>
        <div className="history-main">
          {list.length > 1 && <Compare key={`${from}-${to}-${list.length}`} item={item} a={list.find((v) => v.number === from)!} b={list.find((v) => v.number === to)!} list={list} onPair={setPair} />}
          <section className="history-check"><h2>Integrity</h2><p className="soft">Reads every version back from the server and checks each chunk, the signatures, and the chain that links one version to the next.</p><IntegrityCheck item={item} /></section>
        </div>
      </div>
    </>
  );
}

const LIMIT = 8e6;

function Compare({ item, a, b, list, onPair }: { item: Item; a: VersionView; b: VersionView; list: VersionView[]; onPair: (p: [number, number]) => void }) {
  const vault = useVault();
  const how = viewerOf(item), text = how === "text" || how === "markdown" || how === "csv", able = (text || how === "image") && a.size < LIMIT && b.size < LIMIT;
  const { data, error, reload } = useLoad(async () => {
    if (!able) return null;
    const [x, y] = [await vault.download(item.id, a.number), await vault.download(item.id, b.number)];
    return text ? { lines: diffLines(await x.blob.text(), await y.blob.text()) } : { pictures: [x, y].map((f) => new Blob([f.blob], { type: safeType("image", item.name) })) };
  }, `${item.id}:${a.number}:${b.number}`);
  const urls = useMemo(() => data?.pictures?.map((p) => URL.createObjectURL(p)), [data]);
  useEffect(() => () => urls?.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  const added = data?.lines?.filter((l) => l.kind === "added").length ?? 0, removed = data?.lines?.filter((l) => l.kind === "removed").length ?? 0;
  const pick = (label: string, value: number, set: (n: number) => void) => <select aria-label={label} className="input" value={value} onChange={(e) => set(Number(e.target.value))}>{list.map((v) => <option key={v.number} value={v.number}>Version {v.number}</option>)}</select>;
  return (
    <section className="compare" aria-labelledby="cmp-h">
      <div className="row between"><h2 id="cmp-h">What changed</h2><div className="row tight">{pick("Earlier version", a.number, (n) => onPair([n, b.number]))}<span aria-hidden>→</span>{pick("Later version", b.number, (n) => onPair([a.number, n]))}</div></div>
      {error ? <LoadError error={error} retry={reload} /> : !able ? <p className="soft">{b.size === a.size ? "Both have the same size." : `${formatBytes(Math.abs(b.size - a.size))} ${b.size > a.size ? "larger" : "smaller"}.`} Text and pictures up to {formatBytes(LIMIT)} can be compared here. For anything else, download both.</p>
        : !data ? <p className="soft" role="status">Decrypting both versions</p>
        : urls ? <div className="compare-pictures">{urls.map((u, i) => <figure key={u}><img src={u} alt={`${item.name}, version ${[a, b][i].number}`} /><figcaption>Version {[a, b][i].number}</figcaption></figure>)}</div>
        : !data.lines ? <p className="soft">These texts are too long to compare line by line here.</p>
        : added + removed === 0 ? <p className="soft">Both versions have the same text.</p> : (
          <>
            <p className="soft num">{count(added, "line")} added, {count(removed, "line")} removed</p>
            <div className="diff" tabIndex={0} role="region" aria-label="Changed lines"><table><tbody>
              {near(data.lines).map((l, i) => l === null ? <tr key={i} className="gap"><td colSpan={4}>…</td></tr> : (
                <tr key={i} data-kind={l.kind}><td className="num">{l.a}</td><td className="num">{l.b}</td><td>{l.kind === "added" ? "+" : l.kind === "removed" ? "−" : ""}<span className="sr">{l.kind === "same" ? "" : l.kind}</span></td><td>{l.text}</td></tr>
              ))}
            </tbody></table></div>
          </>
        )}
    </section>
  );
}

/** Changed lines with three lines around them; null marks what was left out. */
function near(lines: NonNullable<ReturnType<typeof diffLines>>) {
  const keep = new Set<number>();
  lines.forEach((l, i) => { if (l.kind !== "same") for (let k = i - 3; k <= i + 3; k++) keep.add(k); });
  const out: ((typeof lines)[number] | null)[] = [];
  lines.forEach((l, i) => { if (keep.has(i)) out.push(l); else if (out.length ? out.at(-1) !== null : true) out.push(null); });
  return out.slice(0, 2000);
}
