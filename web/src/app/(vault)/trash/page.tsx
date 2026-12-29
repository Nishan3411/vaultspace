"use client";

import { RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { useSession, useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, Dialog, Empty, formatBytes, formatWhen, Loading, LoadError, Notice, useAction, useLoad } from "@/components/ui";
import type { Item } from "@/lib/vault";

export default function TrashPage() {
  const vault = useVault();
  const { refresh } = useSession();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => vault.trashList(), "trash");
  const [doomed, setDoomed] = useState<Item[] | null>(null);
  const del = useAction();
  const restore = async (it: Item) => {
    try {
      toast.say(`Restored ${it.name}${(await vault.restore(it.id)) === "top folder" ? " to My files, because its folder is in the trash" : ""}`);
    } catch (e) {
      toast.fail(e);
    }
    reload();
  };
  return (
    <>
      <div className="page-head">
        <div><h1>Trash</h1><p>Items here still use storage. People you shared them with cannot open them, and their links do not work.</p></div>
        {data && data.length > 0 && <Button className="danger" onClick={() => setDoomed(data)}>Empty trash</Button>}
      </div>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <Loading what="Opening trash" /> : (
        <section className="sheet" aria-label="Trashed items">
          {data.length === 0 ? <Empty icon={<Trash2 size={36} aria-hidden />} title="The trash is empty" /> : (
            <table className="list">
              <thead><tr><th scope="col">Name</th><th scope="col">Trashed</th><th scope="col" className="num">Size</th><th scope="col"><span className="sr">Actions</span></th></tr></thead>
              <tbody>
                {data.map((it) => (
                  <tr key={it.id}>
                    <td><span className="name-cell"><strong className="wrap">{it.name}</strong></span></td>
                    <td className="when meta">{it.trashedAt ? formatWhen(it.trashedAt) : ""}</td>
                    <td className="num meta">{it.kind === "file" ? formatBytes(it.size) : ""}</td>
                    <td className="meta"><span className="row end"><Button className="small" icon={<RotateCcw size={16} />} aria-label={`Restore ${it.name}`} onClick={() => void restore(it)}>Restore</Button><Button className="small danger" aria-label={`Delete ${it.name}`} onClick={() => setDoomed([it])}>Delete</Button></span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      {doomed && (
        <Dialog title={doomed.length === 1 ? `Delete ${doomed[0].name} for good?` : `Delete ${doomed.length} items for good?`} onClose={() => setDoomed(null)}>
          <p>This removes the encrypted data and all versions from the server. It cannot be undone.</p>
          {del.error && <Notice kind="bad"><p>{del.error}</p></Notice>}
          <div className="row end">
            <Button onClick={() => setDoomed(null)}>Cancel</Button>
            <Button className="danger" busy={del.busy} onClick={() => void del.run(async () => {
              // A trashed folder takes its trashed contents with it, so "already gone" is fine.
              for (const it of doomed) await vault.purge(it.id).catch((e: unknown) => { if (!(e instanceof Error && "status" in e && e.status === 404)) throw e; });
              toast.say("Deleted"); setDoomed(null); reload(); void refresh();
            })}>Delete for good</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
