"use client";

import { Trash2, Users } from "lucide-react";
import { useState } from "react";
import { Browser, sortItems, type Sort } from "@/components/browser";
import { inUse, placeOf, useDrive } from "@/components/drive";
import { Glyph } from "@/components/glyph";
import { useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, count, Dialog, Empty, formatBytes, formatDay, formatWhen, Loading, LoadError, Notice, PageHead, useAction, useLoad } from "@/components/ui";
import type { IndexedItem, Item } from "@/lib/vault";

const DAY = 86_400_000;
const spans: [string, (t: number) => boolean][] = [
  ["Today", (t) => new Date(t).toDateString() === new Date().toDateString()], ["This week", (t) => Date.now() - t < 7 * DAY], ["This month", (t) => Date.now() - t < 30 * DAY], ["Earlier", () => true],
];

/** By change, or by when you last opened something. The second comes from the activity log, so it covers all your devices. */
export function Recent() {
  const vault = useVault();
  const drive = useDrive();
  const [by, setBy] = useState<"changed" | "opened">("changed");
  const { data: opened, error, reload } = useLoad(async () => {
    const seen = new Map<string, string>();
    for (const r of (await vault.audit()).rows) {
      const e = JSON.parse(r.payload) as { action: string; actor: string; target?: string; at: string };
      if (e.action === "file.read" && e.actor === vault.me.email && e.target) seen.set(e.target, e.at);
    }
    return seen;
  }, `opened${drive.tick}`);
  const files = drive.items ? inUse(drive.items).filter((i) => i.kind === "file") : null;
  const when = (i: IndexedItem) => (by === "changed" ? i.updatedAt : opened?.get(i.id) ?? "");
  const list = (files ?? []).filter(when).sort((a, b) => when(b).localeCompare(when(a))).slice(0, 200);
  const groups = spans.map(([name, fits]) => ({ name, fits, items: [] as IndexedItem[] }));
  for (const i of list) groups.find((g) => g.fits(Date.parse(when(i))))!.items.push(i);
  return (
    <>
      <PageHead title="Recent" actions={<fieldset className="segments" aria-label="Order"><label><input type="radio" name="by" checked={by === "changed"} onChange={() => setBy("changed")} />Changed</label><label><input type="radio" name="by" checked={by === "opened"} onChange={() => setBy("opened")} />Opened by you</label></fieldset>}>
        {by === "changed" ? "Your files, newest change first." : "Files you downloaded or previewed, on any of your devices."}
      </PageHead>
      {by === "opened" && error ? <LoadError error={error} retry={reload} /> : !files || (by === "opened" && !opened) ? <Loading what="Looking through your files" /> : list.length === 0 ? <Empty title={by === "changed" ? "No files yet" : "Nothing opened yet"} /> :
        groups.filter((g) => g.items.length).map((g) => (
          <section key={g.name} className="span" aria-labelledby={`s-${g.name}`}>
            <h2 id={`s-${g.name}`}>{g.name}</h2>
            <Browser label={g.name} items={g.items} place={placeOf} column={by === "opened" ? { head: "Opened", cell: (i) => <time dateTime={when(i)}>{formatDay(when(i))}</time> } : undefined} />
          </section>
        ))}
    </>
  );
}

export function Shared() {
  const vault = useVault();
  const { tick } = useDrive();
  const [sort, setSort] = useState<Sort>({ by: "name", down: false });
  const { data, error, reload } = useLoad(() => vault.shared(), `shared${tick}`);
  return (
    <>
      <PageHead title="Shared with me">Each item came with a key sealed to you and signed by its owner. Both are checked before it is shown.</PageHead>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <Loading what="Opening shared items" /> : data.length
        ? <Browser label="Items shared with you" items={sortItems(data, sort)} sort={sort} onSort={setSort} top column={{ head: "Shared by", cell: (i) => <span className="tags"><span className="cut">{i.sharedBy}</span> <span className="tag">{i.role === "editor" ? "Can edit" : "Can view"}</span></span> }} />
        : <Empty icon={<Users size={34} strokeWidth={1.4} aria-hidden />} title="Nothing has been shared with you"><p>When someone shares a file or folder with <span className="wrap">{vault.me.email}</span>, it shows up here.</p></Empty>}
    </>
  );
}

export function Trash() {
  const vault = useVault();
  const drive = useDrive();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => vault.trashList(), `trash${drive.tick}`);
  const [doomed, setDoomed] = useState<Item[] | null>(null);
  const del = useAction();
  const restore = async (it: Item) => {
    try {
      toast.say(`Restored ${it.name}${(await vault.restore(it.id)) === "top folder" ? " to My files, because its folder is in the trash" : ""}`);
    } catch (e) {
      toast.fail(e);
    }
    drive.changed();
  };
  const space = (drive.items ?? []).filter((i) => i.trashed).reduce((n, i) => n + i.storedBytes, 0);
  return (
    <>
      <PageHead title="Trash" actions={data && data.length > 0 && <Button className="danger" onClick={() => setDoomed(data)}>Empty trash</Button>}>
        {space > 0 ? `These items still take up ${formatBytes(space)}. ` : ""}People you shared them with cannot open them, and their links do not work.
      </PageHead>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <Loading what="Opening trash" /> : data.length === 0 ? <Empty icon={<Trash2 size={34} strokeWidth={1.4} aria-hidden />} title="The trash is empty" /> : (
        <table className="list files free" aria-label="Trashed items">
          <thead><tr><th scope="col">Name</th><th scope="col">Trashed</th><th scope="col" className="num">Size</th><th scope="col"><span className="sr">Actions</span></th></tr></thead>
          <tbody>
            {data.map((it) => (
              <tr key={it.id}>
                <td className="name"><span className="name-cell"><Glyph item={it} size={28} /><strong className="wrap">{it.name}</strong></span></td>
                <td className="when">{it.trashedAt ? formatWhen(it.trashedAt) : ""}</td>
                <td className="num">{it.kind === "file" ? formatBytes(it.size) : ""}</td>
                <td className="act"><Button className="small" aria-label={`Restore ${it.name}`} onClick={() => void restore(it)}>Restore</Button> <Button className="small plain" aria-label={`Delete ${it.name}`} onClick={() => setDoomed([it])}>Delete</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {doomed && (
        <Dialog title={doomed.length === 1 ? `Delete ${doomed[0].name} for good?` : `Delete ${count(doomed.length, "item")} for good?`} onClose={() => setDoomed(null)}>
          <p>This removes the encrypted data and all versions from the server. It cannot be undone.</p>
          {del.error && <Notice kind="bad"><p>{del.error}</p></Notice>}
          <div className="row end">
            <Button onClick={() => setDoomed(null)}>Cancel</Button>
            <Button className="danger" busy={del.busy} onClick={() => void del.run(async () => {
              // A trashed folder takes its trashed contents with it, so "already gone" is fine.
              for (const it of doomed) await vault.purge(it.id).catch((e: unknown) => { if (!(e instanceof Error && "status" in e && e.status === 404)) throw e; });
              toast.say("Deleted"); setDoomed(null); drive.changed();
            })}>Delete for good</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
