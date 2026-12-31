"use client";

import { Link2, LockKeyhole } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useDrive } from "@/components/drive";
import { useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, count, CopyButton, Dialog, Empty, formatWhen, Loading, LoadError, PageHead, useAction, useLoad } from "@/components/ui";
import type { LinkView } from "@/lib/vault";

const LEFT = (iso: string) => { const h = (Date.parse(iso) - Date.now()) / 3_600_000; return h < 0 ? "" : h < 48 ? `${Math.max(1, Math.round(h))} h left` : `${Math.round(h / 24)} days left`; };

export function Links() {
  const vault = useVault();
  const drive = useDrive();
  const toast = useToast();
  const [show, setShow] = useState<"active" | "all">("active");
  const [ending, setEnding] = useState<LinkView | null>(null);
  const end = useAction();
  const { data, error, reload } = useLoad(() => vault.links(location.origin), `links${drive.tick}`);
  const active = data?.filter((l) => l.state === "active") ?? [], list = show === "active" ? active : data ?? [];
  return (
    <>
      <PageHead title="Links" actions={data && data.length > active.length && <fieldset className="segments" aria-label="Show"><label><input type="radio" name="show" checked={show === "active"} onChange={() => setShow("active")} />Active</label><label><input type="radio" name="show" checked={show === "all"} onChange={() => setShow("all")} />All {data.length}</label></fieldset>}>
        A link opens one version of one file for whoever has the whole address. The key is the part after the #, and only you can see it here.
      </PageHead>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <Loading what="Opening links" /> : list.length === 0
        ? <Empty icon={<Link2 size={34} strokeWidth={1.4} aria-hidden />} title={data.length ? "No active links" : "No links yet"}><p>Create one from the menu next to a file. The person who gets it needs no account.</p>{data.length > 0 && show === "active" && <Button onClick={() => setShow("all")}>Show {count(data.length, "ended link")}</Button>}</Empty>
        : (
          <ul className="keys">
            {list.map((l) => (
              <li key={l.id} data-state={l.state}>
                <div className="keys-name"><strong className="wrap">{l.name === "Deleted file" ? l.name : <Link className="name-link" href={`/view?f=${l.nodeId}`}>{l.name}</Link>}</strong><span className={`tag ${l.state === "active" ? "good" : ""}`}>{l.state[0].toUpperCase() + l.state.slice(1)}</span>{l.hasPassword ? <span className="tag key"><LockKeyhole size={12} aria-hidden />Password</span> : l.state === "active" && <span className="tag warn">No password</span>}</div>
                <p className="keys-url mono cut" aria-hidden>{l.url && <>{l.url.split("#")[0]}<b>#{l.url.split("#")[1]}</b></>}</p>
                <dl><div><dt>Downloads</dt><dd className="num">{l.downloads}{l.maxDownloads ? ` of ${l.maxDownloads}` : ""}</dd></div><div><dt>Expires</dt><dd>{formatWhen(l.expiresAt)}{l.state === "active" && <span className="soft"> ({LEFT(l.expiresAt)})</span>}</dd></div><div><dt>Created</dt><dd>{formatWhen(l.createdAt)}</dd></div></dl>
                {l.state === "active" && <div className="row"><CopyButton text={l.url} label="Copy link" /><Button className="small danger" aria-label={`Revoke link to ${l.name}`} onClick={() => setEnding(l)}>Revoke</Button></div>}
              </li>
            ))}
          </ul>
        )}
      {ending && (
        <Dialog title={`Revoke the link to ${ending.name}?`} onClose={() => setEnding(null)}>
          <p>The address stops working at once, for everyone who has it. Copies that were already downloaded stay where they are.</p>
          {end.error && <p className="err">{end.error}</p>}
          <div className="row end"><Button onClick={() => setEnding(null)}>Keep it</Button><Button className="danger" busy={end.busy} onClick={() => void end.run(async () => { await vault.api.revokeLink(ending.id); toast.say("The link no longer works"); setEnding(null); drive.changed(); })}>Revoke link</Button></div>
        </Dialog>
      )}
    </>
  );
}
