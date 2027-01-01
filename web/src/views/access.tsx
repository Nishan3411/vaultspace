"use client";

import { RefreshCw, TriangleAlert, UsersRound } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ShareDialog } from "@/components/dialogs";
import { folderLink, inUse, placeOf, useDrive } from "@/components/drive";
import { Glyph } from "@/components/glyph";
import { useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, count, Empty, Fingerprint, formatDay, Loading, LoadError, Notice, PageHead, Seal, useAction } from "@/components/ui";
import { fingerprint, type PublicIdentity } from "@/lib/crypto/keys";
import type { IndexedItem, Known } from "@/lib/vault";

const SAYS: Record<Known, [string, string]> = { compared: ["good", "Fingerprint compared"], seen: ["warn", "Not compared"], new: ["warn", "Never seen here"], changed: ["bad", "Different key"] };

export function Access() {
  const vault = useVault();
  const drive = useDrive();
  const toast = useToast();
  const [open, setOpen] = useState<IndexedItem | null>(null);
  const [compare, setCompare] = useState("");
  const { busy, error, run } = useAction();
  const items = drive.items ? inUse(drive.items) : null;
  const people = new Map<string, { user: PublicIdentity; known: Known; items: { item: IndexedItem; role: string; since: string }[] }>();
  for (const c of vault.contacts()) people.set(c.id, { user: c, known: vault.known(c), items: [] });
  for (const i of items ?? []) for (const g of i.grants) {
    if (!people.has(g.user.id)) people.set(g.user.id, { user: g.user, known: g.known, items: [] });
    people.get(g.user.id)!.items.push({ item: i, role: g.role, since: g.createdAt });
  }
  const list = [...people.values()].sort((a, b) => b.items.length - a.items.length || a.user.email.localeCompare(b.user.email));
  const due = (items ?? []).filter((i) => i.rotationDue), shared = (items ?? []).filter((i) => i.grants.length > 0);
  return (
    <>
      <PageHead title="Access">{list.length ? `${count(shared.length, "item")} shared with ${count(list.filter((p) => p.items.length).length, "person", "people")}. Whoever can open a folder can open everything in it.` : "Who can open what, and whose keys you have checked."}</PageHead>
      {error && <Notice kind="bad"><p>{error}</p></Notice>}
      {due.length > 0 && (
        <Notice kind="warn">
          <p><strong>{count(due.length, "item")} should get new keys.</strong> Somebody lost access, and until the keys are replaced they still know the old ones.</p>
          <Button className="small" icon={<RefreshCw size={15} />} busy={busy} onClick={() => void run(async () => { for (const i of due) await vault.rotate(i.id); toast.say("Keys replaced"); drive.changed(); })}>Replace keys now</Button>
        </Notice>
      )}
      {drive.error && !items ? <LoadError error={drive.error} retry={drive.changed} /> : !items ? <Loading what="Looking through your shares" /> : list.length === 0
        ? <Empty icon={<UsersRound size={34} strokeWidth={1.4} aria-hidden />} title="You share with nobody"><p>Open the menu next to a file or folder and choose “Share with people”. They show up here with everything they can open.</p><Link className="btn" href="/drive">Go to Files</Link></Empty>
        : (
          <ul className="people">
            {list.map((p) => {
              const fp = fingerprint(p.user), [cls, says] = SAYS[p.known], on = compare === p.user.id;
              return (
                <li key={p.user.id}>
                  <div className="people-who">
                    <Seal fingerprint={fp} size={58} />
                    <div className="grow"><h2 className="wrap">{p.user.email}</h2><span className={`tag ${cls}`}>{p.known === "changed" && <TriangleAlert size={12} aria-hidden />}{says}</span></div>
                    <Button className="small" aria-expanded={on} aria-label={`Fingerprint of ${p.user.email}`} onClick={() => setCompare(on ? "" : p.user.id)}>{on ? "Hide digits" : p.known === "compared" ? "Show digits" : "Compare"}</Button>
                  </div>
                  {on && (
                    <div className="people-digits">
                      <Fingerprint value={fp} />
                      <p className="small soft">Read these to each other by phone or in person. They see their own digits under Security. If they differ, the server gave you a wrong key.</p>
                      {p.known === "changed" ? <Notice kind="bad"><p>This is not the key you knew before. Do not share anything until you have asked them.</p></Notice>
                        : <div><Button className="small" onClick={() => void vault.markVerified(p.user.id, p.known !== "compared").then(() => { drive.changed(); setCompare(""); }, toast.fail)}>{p.known === "compared" ? "Mark as not compared" : "The digits match theirs"}</Button></div>}
                    </div>
                  )}
                  {p.items.length === 0 ? <p className="small soft people-none">You know their key, but share nothing with them.</p> : (
                    <ul className="people-items">
                      {p.items.map(({ item, role, since }) => (
                        <li key={item.id}><Glyph item={item} size={26} /><span className="grow"><Link className="name-link" href={item.kind === "folder" ? folderLink(item.id, vault.rootId) : `/view?f=${item.id}`}>{item.name}</Link><span className="under">{placeOf(item)}, since {formatDay(since)}</span></span><span className="tag">{role === "editor" ? "Can edit" : "Can view"}</span><Button className="small plain" aria-label={`Manage access to ${item.name}`} onClick={() => setOpen(item)}>Manage</Button></li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      {open && <ShareDialog item={open} onClose={() => { setOpen(null); drive.changed(); }} />}
    </>
  );
}
