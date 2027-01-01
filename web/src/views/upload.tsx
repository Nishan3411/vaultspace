"use client";

import { Folder, FolderUp, Upload as UploadIcon } from "lucide-react";
import { useRef, useState } from "react";
import { FolderPicker } from "@/components/dialogs";
import { useDrive } from "@/components/drive";
import { useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { TransferRow, useTransfers } from "@/components/transfers";
import { Button, PageHead, useLoad } from "@/components/ui";
import { dropped, picked, type Picked } from "@/lib/pick";
import type { PendingUpload } from "@/lib/vault";

const STEPS: [string, string][] = [
  ["Encrypting", "Your browser cuts the file into chunks of 1 MiB and locks each one with a new key."],
  ["Uploading", "The locked chunks go out, three at a time. If the connection drops, they are sent again."],
  ["Signing", "A list of all chunks is signed with your key, so nobody can swap or drop one later."],
  ["Encrypted and stored", "The server has counted and compared every chunk. It still cannot read one."],
];

export function Upload() {
  const vault = useVault();
  const drive = useDrive();
  const toast = useToast();
  const { list, upload, start, clear } = useTransfers();
  const [to, setTo] = useState({ id: vault.rootId, name: "My files" });
  const [choosing, setChoosing] = useState(false);
  const [over, setOver] = useState(false);
  const { data: pending, reload } = useLoad(() => vault.pendingUploads(), `pending${drive.tick}`);
  const files = useRef<HTMLInputElement>(null), folder = useRef<HTMLInputElement>(null), resume = useRef<HTMLInputElement>(null);
  const resuming = useRef<PendingUpload | null>(null);
  const ups = list.filter((t) => t.dir === "up");
  const now = ups.find((t) => t.state === "running");
  const step = now ? (now.signing ? 2 : now.done > 0 ? 1 : 0) : ups.length && ups.every((t) => t.state === "done") ? 3 : -1;
  const send = (l: Picked[]) => void upload(to.id, l);
  return (
    <>
      <PageHead title="Upload">Files are encrypted before the first byte leaves this browser.</PageHead>
      <div className="upload">
        <div>
          <div className="drop" data-over={over || undefined} onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
            onDrop={(e) => { e.preventDefault(); setOver(false); void dropped(e.dataTransfer).then(send, toast.fail); }}>
            <p className="drop-say">Drop files or folders here</p>
            <div className="row"><Button className="primary" icon={<UploadIcon size={16} />} onClick={() => files.current?.click()}>Choose files</Button><Button icon={<FolderUp size={16} />} onClick={() => folder.current?.click()}>Choose a folder</Button></div>
            <p className="drop-to"><Folder size={16} aria-hidden />Into <button type="button" className="textlink" onClick={() => setChoosing(true)}>{to.name}</button></p>
          </div>
          {ups.length > 0 && (
            <section aria-labelledby="now-h" className="uploads">
              <div className="row between"><h2 id="now-h">This session</h2>{ups.some((t) => t.state === "done" || t.state === "failed") && <Button className="small plain" onClick={clear}>Clear finished</Button>}</div>
              <ul>{ups.map((t) => <TransferRow key={t.id} t={t} full />)}</ul>
            </section>
          )}
          {pending && pending.filter((p) => !now || p.name !== now.name).length > 0 && (
            <section aria-label="Unfinished uploads" className="uploads">
              <h2>Unfinished uploads</h2>
              <p className="soft small">Choose the same file again, on this or another device. Only what is missing will be sent.</p>
              <ul className="divided">{pending.filter((p) => !now || p.name !== now.name).map((u) => (
                <li key={u.id} className="row between"><span className="grow"><strong className="wrap">{u.name}</strong><br /><span className="small soft num">{u.done} of {u.total} chunks are on the server</span></span>
                  <span className="row"><Button className="small" aria-label={`Continue ${u.name}`} onClick={() => { resuming.current = u; resume.current?.click(); }}>Choose file</Button><Button className="small plain" aria-label={`Discard ${u.name}`} onClick={() => void vault.discardUpload(u.id).then(reload, toast.fail)}>Discard</Button></span></li>
              ))}</ul>
            </section>
          )}
        </div>
        <ol className="upload-steps" aria-label="What happens to a file">
          {STEPS.map(([name, text], i) => <li key={name} data-on={step === i || undefined} data-past={(step > i || step === 3) || undefined}><h2>{name}</h2><p>{text}</p></li>)}
        </ol>
      </div>
      <input ref={files} type="file" multiple hidden data-testid="upload-input" onChange={(e) => { const l = picked(e.target.files ?? []).map((x) => ({ ...x, dirs: [] })); e.target.value = ""; send(l); }} />
      <input ref={(n) => { folder.current = n; n?.setAttribute("webkitdirectory", ""); }} type="file" hidden onChange={(e) => { const l = picked(e.target.files ?? []); e.target.value = ""; send(l); }} />
      <input ref={resume} type="file" hidden data-testid="resume-input" onChange={(e) => {
        const f = e.target.files?.[0], u = resuming.current;
        e.target.value = "";
        if (f && u) void start("up", u.name, (p, s) => vault.resumeUpload(u.id, f, p, s), f.size).then(drive.changed);
      }} />
      {choosing && <FolderPicker title="Upload into" cta="Use this folder" from={to.id} onClose={() => setChoosing(false)} onPick={(id, name) => { setTo({ id, name }); setChoosing(false); }} />}
    </>
  );
}
