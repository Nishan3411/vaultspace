"use client";

import { ChevronRight, FolderPlus, FolderOpen, Upload } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useRef, useState } from "react";
import { NameDialog } from "@/components/dialogs";
import { ItemTable } from "@/components/items";
import { useSession, useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { useTransfers } from "@/components/transfers";
import { Button, Empty, Loading, LoadError, useLoad } from "@/components/ui";
import type { PendingUpload } from "@/lib/vault";

export default function DrivePage() {
  return <Suspense fallback={<Loading what="Opening folder" />}><Drive /></Suspense>;
}

function Drive() {
  const vault = useVault();
  const { refresh } = useSession();
  const { start } = useTransfers();
  const toast = useToast();
  const id = useSearchParams().get("f") ?? vault.rootId;
  const { data, error, reload } = useLoad(async () => {
    const [folder, items, pending] = await Promise.all([vault.load(id), vault.list(id), vault.pendingUploads()]);
    return { ...folder, items, pending };
  }, id);
  const [naming, setNaming] = useState(false);
  const [over, setOver] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const resume = useRef<HTMLInputElement>(null);
  const resuming = useRef<PendingUpload | null>(null);
  const edit = data !== undefined && data.item.role !== "viewer";

  const upload = async (list: File[]) => {
    for (const f of list) {
      await start("up", f.name, (p, s) => vault.uploadNew(id, f, p, s));
      reload();
    }
    void refresh();
  };

  if (error) return <LoadError error={error} retry={reload} />;
  if (!data) return <Loading what="Opening folder" />;
  const { path, items, item, pending } = data;
  return (
    <>
      <div className="page-head">
        <nav aria-label="Folder path" className="grow">
          <h1 className="sr">{item.name}</h1>
          <ol className="crumbs">
            {item.role !== "owner" && <li><Link href="/shared">Shared</Link><ChevronRight size={18} aria-hidden /></li>}
            {path.map((p, i) => i === path.length - 1
              ? <li key={p.id}><span aria-current="page">{p.name}</span></li>
              : <li key={p.id}><Link href={p.id === vault.rootId ? "/drive" : `/drive?f=${p.id}`}>{p.name}</Link><ChevronRight size={18} aria-hidden /></li>)}
          </ol>
        </nav>
        {edit && (
          <div className="row">
            <Button icon={<FolderPlus size={18} />} onClick={() => setNaming(true)}>New folder</Button>
            <Button className="primary" icon={<Upload size={18} />} onClick={() => files.current?.click()}>Upload files</Button>
          </div>
        )}
      </div>

      {pending.length > 0 && (
        <section className="panel" aria-label="Unfinished uploads">
          <h2>Unfinished uploads</h2>
          <ul className="divided">
            {pending.map((u) => (
              <li key={u.id} className="row between">
                <span className="grow"><strong className="wrap">{u.name}</strong><br /><span className="small soft">{u.done} of {u.total} chunks are on the server. Choose the same file to send the rest.</span></span>
                <span className="row">
                  <Button className="small" aria-label={`Continue ${u.name}`} onClick={() => { resuming.current = u; resume.current?.click(); }}>Choose file</Button>
                  <Button className="small plain" aria-label={`Discard ${u.name}`} onClick={() => void vault.discardUpload(u.id).then(reload, toast.fail)}>Discard</Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section
        className={`sheet ${over ? "drop" : ""}`}
        aria-label={`Contents of ${item.name}`}
        onDragOver={(e) => { if (edit && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (edit) void upload([...e.dataTransfer.files]); }}
      >
        {items.length > 0 ? <ItemTable items={items} reload={reload} /> : (
          <Empty icon={<FolderOpen size={36} aria-hidden />} title={edit ? "Nothing here yet" : "This folder is empty"}>
            {edit && <><p>Drop files here, or choose them from your device. They are encrypted before the first byte leaves this browser.</p><Button className="primary" icon={<Upload size={18} />} onClick={() => files.current?.click()}>Choose files</Button></>}
          </Empty>
        )}
      </section>

      <input ref={files} type="file" multiple hidden data-testid="upload-input" onChange={(e) => { const l = [...(e.target.files ?? [])]; e.target.value = ""; void upload(l); }} />
      <input ref={resume} type="file" hidden data-testid="resume-input" onChange={(e) => {
        const f = e.target.files?.[0], u = resuming.current;
        e.target.value = "";
        if (f && u) void start("up", u.name, (p, s) => vault.resumeUpload(u.id, f, p, s)).then(() => { reload(); void refresh(); });
      }} />
      {naming && <NameDialog title="New folder" label="Folder name" cta="Create folder" onClose={() => setNaming(false)} submit={async (n) => { await vault.createFolder(id, n); setNaming(false); reload(); }} />}
    </>
  );
}
