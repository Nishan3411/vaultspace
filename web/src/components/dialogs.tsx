"use client";

import { ChevronRight, CornerLeftUp, Folder, UserMinus } from "lucide-react";
import { useState } from "react";
import type { Role } from "@/lib/crypto/keys";
import { ContactChangedError, type Contact, type GrantView, type Item } from "@/lib/vault";
import { useDrive } from "./drive";
import { useVault } from "./session";
import { useToast } from "./toast";
import { Button, CopyButton, Dialog, Field, count, Fingerprint, Loading, LoadError, Notice, Seal, useAction, useLoad } from "./ui";

export function NameDialog({ title, label, initial = "", cta, submit, onClose }: { title: string; label: string; initial?: string; cta: string; submit: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const { busy, error, run } = useAction();
  return (
    <Dialog title={title} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(() => submit(name)); }}>
        <Field label={label} value={name} required autoFocus maxLength={250} autoComplete="off" onChange={(e) => setName(e.target.value)} onFocus={(e) => { const dot = initial.lastIndexOf("."); e.target.setSelectionRange(0, dot > 0 ? dot : initial.length); }} error={error} hint="Encrypted before it is saved." />
        <div className="row end"><Button onClick={onClose}>Cancel</Button><Button type="submit" className="primary" busy={busy}>{cta}</Button></div>
      </form>
    </Dialog>
  );
}

/** Walks through your folders and hands back the one that was chosen. */
export function FolderPicker({ from, without = [], cta, title, busy, error, onPick, onClose, same }: {
  from: string; without?: string[]; cta: string; title: string; busy?: boolean; error?: string; onPick: (id: string, name: string) => void; onClose: () => void; same?: string;
}) {
  const vault = useVault();
  const [at, setAt] = useState(from);
  const { data, error: loadError, reload } = useLoad(async () => {
    const [{ path }, items] = await Promise.all([vault.load(at), vault.list(at)]);
    return { path, folders: items.filter((i) => i.kind === "folder" && !without.includes(i.id) && !i.problem) };
  }, at);
  const here = data?.path.at(-1), up = data?.path.at(-2);
  return (
    <Dialog title={title} onClose={onClose}>
      {loadError ? <LoadError error={loadError} retry={reload} /> : !data ? <Loading what="Opening folder" /> : (
        <div className="picker">
          <p className="picker-here"><Folder size={18} aria-hidden /><strong className="wrap">{here?.name}</strong></p>
          <ul>
            {up && <li><button type="button" onClick={() => setAt(up.id)}><CornerLeftUp size={17} aria-hidden />Up to {up.name}</button></li>}
            {data.folders.map((f) => <li key={f.id}><button type="button" onClick={() => setAt(f.id)}><Folder size={17} aria-hidden /><span className="grow wrap">{f.name}</span><ChevronRight size={16} aria-hidden /></button></li>)}
            {data.folders.length === 0 && <li className="soft small">No folders in here.</li>}
          </ul>
        </div>
      )}
      {error && <Notice kind="bad"><p>{error}</p></Notice>}
      <div className="row end">
        <Button onClick={onClose}>Cancel</Button>
        <Button className="primary" busy={busy} disabled={!data || at === same} onClick={() => onPick(at, here?.name ?? "")}>{cta}</Button>
      </div>
    </Dialog>
  );
}

export function MoveDialog({ items, onClose, onDone }: { items: Item[]; onClose: () => void; onDone: (to: string, name: string) => Promise<void> }) {
  const { busy, error, run } = useAction();
  const from = items[0].parentId;
  return (
    <FolderPicker title={`Move ${items.length === 1 ? items[0].name : count(items.length, "item")}`} cta="Move here" from={from} same={items.every((i) => i.parentId === from) ? from : undefined}
      without={items.map((i) => i.id)} busy={busy} error={error} onClose={onClose} onPick={(id, name) => void run(() => onDone(id, name))} />
  );
}

// ---------------------------------------------------------------- people

export function RoleChoice({ value, onChange }: { value: Role; onChange: (r: Role) => void }) {
  return (
    <fieldset className="segments" aria-label="Permission">
      {(["viewer", "editor"] as const).map((r) => (
        <label key={r}><input type="radio" name="role" checked={value === r} onChange={() => onChange(r)} />{r === "viewer" ? "Can view" : "Can edit"}</label>
      ))}
    </fieldset>
  );
}

export function ShareDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const vault = useVault();
  const toast = useToast();
  const { data, error: loadError, reload } = useLoad(() => vault.grants(item.id), item.id);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [found, setFound] = useState<{ person: Contact; fingerprint: string } | null>(null);
  const [changed, setChanged] = useState("");
  const [compared, setCompared] = useState(false);
  const [removing, setRemoving] = useState<GrantView | null>(null);
  const { busy, error, run } = useAction();
  const through = (useDrive().at(item.id)?.readers ?? []).filter((r) => r.via);

  const look = () => run(async () => {
    setChanged("");
    try {
      const f = await vault.findPerson(email);
      setFound(f);
      setCompared(f.person.verified);
    } catch (e) {
      if (e instanceof ContactChangedError) setChanged(e.email);
      throw e;
    }
  });

  if (removing) {
    return (
      <Dialog title={`Stop sharing with ${removing.user.email}?`} onClose={() => setRemoving(null)}>
        <p>From now on the server refuses them, and {item.name}{item.kind === "folder" ? " and everything in it" : ""} gets new keys. They cannot open anything that is added or changed later.</p>
        <Notice kind="warn"><p>This cannot take back what they already had. Files they downloaded stay with them, and a copy of the encrypted data made before today would still open with the keys they were given.</p></Notice>
        {error && <Notice kind="bad"><p>{error}</p></Notice>}
        <div className="row end">
          <Button onClick={() => setRemoving(null)}>Keep sharing</Button>
          <Button className="danger" busy={busy} onClick={() => void run(async () => { await vault.revoke(item.id, removing.user.id); toast.say(`${removing.user.email} no longer has access`); setRemoving(null); reload(); })}>Stop sharing</Button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title={`Share ${item.name}`} onClose={onClose}>
      {!found ? (
        <form className="stack close" onSubmit={(e) => { e.preventDefault(); void look(); }}>
          <Field label="Email of the person" type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} hint="They need an account on this server." />
          {error && <Notice kind="bad"><p>{error}</p>
            {changed && <><p>Call them and compare the fingerprint in their settings. Only if they confirm that it changed:</p><div><Button className="small danger" onClick={() => void run(async () => { await vault.forgetContact(changed); await look(); })}>Accept the new fingerprint</Button></div></>}
          </Notice>}
          <div className="row end"><Button type="submit" className="primary" busy={busy}>Find person</Button></div>
        </form>
      ) : (
        <div className="stack">
          <div className="person"><Seal fingerprint={found.fingerprint} size={56} /><div className="grow"><strong>{found.person.email}</strong><p className="soft small">{found.person.verified ? "You compared this fingerprint before." : "Compare these digits with the ones in their settings, by phone or in person."}</p></div></div>
          <Fingerprint value={found.fingerprint} />
          {!found.person.verified && (
            <label className="check"><input type="checkbox" checked={compared} onChange={(e) => setCompared(e.target.checked)} /><span>I compared the digits and they match. <span className="soft">You can share without this, but then you are trusting the server to have given you the right key.</span></span></label>
          )}
          <RoleChoice value={role} onChange={setRole} />
          {error && <Notice kind="bad"><p>{error}</p></Notice>}
          <div className="row end">
            <Button onClick={() => setFound(null)}>Back</Button>
            <Button className="primary" busy={busy} onClick={() => void run(async () => {
              if (compared !== found.person.verified) await vault.markVerified(found.person.id, compared);
              await vault.share(item.id, found.person, role);
              toast.say(`Shared with ${found.person.email}`);
              setFound(null); setEmail(""); reload();
            })}>Share</Button>
          </div>
        </div>
      )}
      <div className="stack close">
        <h3>People with access</h3>
        {loadError ? <LoadError error={loadError} retry={reload} /> : !data ? <p className="soft">Loading</p> : data.length === 0 ? (through.length === 0 && <p className="soft">Only you.</p>) : (
          <ul className="divided">
            {data.map((g) => (
              <li key={g.user.id} className="row between">
                <span className="person grow"><Seal fingerprint={g.fingerprint} size={36} /><span className="grow">{g.user.email}<br /><span className="small soft">{g.role === "editor" ? "Can edit" : "Can view"}, {g.verified ? "fingerprint compared" : "fingerprint not compared"}</span></span></span>
                <Button className="small plain" busy={busy} aria-label={`Let ${g.user.email} ${g.role === "editor" ? "view only" : "edit"}`} onClick={() => void run(async () => { await vault.share(item.id, g.user, g.role === "editor" ? "viewer" : "editor"); toast.say(`${g.user.email} ${g.role === "editor" ? "can now only view" : "can now edit"} ${item.name}`); reload(); })}>{g.role === "editor" ? "View only" : "Let edit"}</Button>
                <Button className="small" icon={<UserMinus size={16} />} aria-label={`Stop sharing with ${g.user.email}`} onClick={() => setRemoving(g)}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
        {through.length > 0 && <p className="small">Also open to {through.map((r, i) => <span key={r.user.id}>{i > 0 && ", "}{r.user.email} ({r.role === "editor" ? "can edit" : "can view"}, through the folder {r.via!.name})</span>)}. To change that, change the folder.</p>}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- links

export function LinkDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const vault = useVault();
  const [days, setDays] = useState(7);
  const [password, setPassword] = useState("");
  const [limit, setLimit] = useState("");
  const [url, setUrl] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Dialog title={url ? "Link ready" : `Create a link to ${item.name}`} onClose={onClose}>
      {url ? (
        <>
          <div className="keycard"><span className="label">Anyone with this address {password ? "and the password " : ""}can download version {item.version}</span><span className="mono wrap" data-testid="link-url">{url}</span></div>
          <p className="soft">The part after # is the key. Send the whole address, and send the password separately if you set one.</p>
          <div className="row end"><CopyButton text={url} label="Copy link" /><Button className="primary" onClick={onClose}>Done</Button></div>
        </>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => setUrl(await vault.createLink(item.id, location.origin, { days, password: password || undefined, maxDownloads: limit ? Number(limit) : 0 }))); }}>
          <div className="field">
            <span className="label" id="exp">Works for</span>
            <fieldset className="segments" aria-labelledby="exp">
              {[[1, "1 day"], [7, "7 days"], [30, "30 days"], [90, "90 days"]].map(([d, l]) => <label key={d}><input type="radio" name="days" checked={days === d} onChange={() => setDays(d as number)} />{l}</label>)}
            </fieldset>
          </div>
          <Field label="Password (optional)" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} hint="Mixed into the key, so the link alone is not enough." />
          <Field label="Download limit (optional)" type="number" min={1} max={1000000} inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} hint="The link stops working after this many downloads." />
          <p className="soft small">The link shows the file as it is now. Later versions are not included.</p>
          {error && <Notice kind="bad"><p>{error}</p></Notice>}
          <div className="row end"><Button onClick={onClose}>Cancel</Button><Button type="submit" className="primary" busy={busy}>Create link</Button></div>
        </form>
      )}
    </Dialog>
  );
}
