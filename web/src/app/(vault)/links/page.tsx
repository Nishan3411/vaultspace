"use client";

import { Link2 } from "lucide-react";
import { useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, CopyButton, Empty, formatWhen, Loading, LoadError, useLoad } from "@/components/ui";

export default function LinksPage() {
  const vault = useVault();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => vault.links(location.origin), "links");
  return (
    <>
      <div className="page-head"><div><h1>Share links</h1><p>Create a link from the menu next to a file. The key of each link is stored here only in a form that you can open.</p></div></div>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <Loading what="Opening links" /> : (
        <section className="sheet" aria-label="Links">
          {data.length === 0 ? <Empty icon={<Link2 size={36} aria-hidden />} title="No links yet"><p>Links let someone without an account download one version of a file.</p></Empty> : (
            <table className="list">
              <thead><tr><th scope="col">File</th><th scope="col">State</th><th scope="col">Downloads</th><th scope="col">Expires</th><th scope="col"><span className="sr">Actions</span></th></tr></thead>
              <tbody>
                {data.map((l) => (
                  <tr key={l.id}>
                    <td><span className="name-cell"><strong className="wrap">{l.name}</strong></span></td>
                    <td className="meta"><span className="row"><span className={`tag ${l.state === "active" ? "good" : ""}`}>{l.state[0].toUpperCase() + l.state.slice(1)}</span>{l.hasPassword && <span className="tag">Password</span>}</span></td>
                    <td className="meta">{l.downloads}{l.maxDownloads ? ` of ${l.maxDownloads}` : ""}<span className="sr"> downloads</span></td>
                    <td className="when meta">{formatWhen(l.expiresAt)}</td>
                    <td className="meta">{l.state === "active" && <span className="row end"><CopyButton text={l.url} label="Copy link" /><Button className="small danger" aria-label={`Revoke link to ${l.name}`} onClick={() => void vault.api.revokeLink(l.id).then(() => { toast.say("The link no longer works"); reload(); }, toast.fail)}>Revoke</Button></span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </>
  );
}
