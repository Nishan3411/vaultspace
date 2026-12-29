"use client";

import { Fingerprint as FingerprintIcon, Laptop, Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { useState, type ReactNode } from "react";
import { useSession, useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, CopyButton, Dialog, Field, Fingerprint, formatWhen, LoadError, newPasswordProblem, Notice, RecoveryKeyCard, saveBlob, Seal, useAction, useLoad } from "@/components/ui";
import { fingerprint } from "@/lib/crypto/keys";
import { createPasskey } from "@/lib/passkey";

export default function SettingsPage() {
  return (
    <>
      <div className="page-head"><h1>Settings</h1></div>
      <div className="panels"><IdentityPanel /><SecondFactor /><PasswordPanel /><Devices /><People /></div>
    </>
  );
}

function IdentityPanel() {
  const vault = useVault();
  return (
    <section className="panel" aria-labelledby="id-h">
      <h2 id="id-h">Your fingerprint</h2>
      <div className="person"><Seal fingerprint={vault.fingerprint} size={64} /><div className="grow"><strong>{vault.me.email}</strong><p className="soft small">Read these digits to someone who shares with you. If theirs differ, the server gave them a wrong key.</p></div></div>
      <Fingerprint value={vault.fingerprint} />
      <div><CopyButton text={vault.fingerprint} /></div>
    </section>
  );
}

/** Asks for the current password and passes on the derived secret, never the password. */
function Confirm({ title, children, cta, onClose, run: job }: { title: string; children?: ReactNode; cta: string; onClose: () => void; run: (secret: string, password: string) => Promise<void> }) {
  const vault = useVault();
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Dialog title={title} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => job(await vault.confirm(password), password)); }}>
        {children}
        <Field label="Your current password" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Notice kind="bad"><p>{error}</p></Notice>}
        <div className="row end"><Button onClick={onClose}>Cancel</Button><Button type="submit" className="primary" busy={busy}>{cta}</Button></div>
      </form>
    </Dialog>
  );
}

function CodesDialog({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const text = codes.join("\n");
  return (
    <Dialog title="Save your recovery codes" onClose={onClose}>
      <p>Each code signs you in once if you lose your second factor. They are shown only now.</p>
      <ul className="codes" data-testid="recovery-codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="row end"><CopyButton text={text} /><Button className="small" onClick={() => saveBlob(new Blob([text + "\n"], { type: "text/plain" }), "vaultspace-recovery-codes.txt")}>Save as text file</Button><Button className="primary small" onClick={onClose}>I saved them</Button></div>
    </Dialog>
  );
}

type Step = { is: "totp" | "passkey" | "codes" | "totp-off" } | { is: "scan"; secret: string; qr: string } | { is: "show"; codes: string[] } | { is: "passkey-off"; id: string; name: string } | null;

function SecondFactor() {
  const { api } = useSession();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.mfa(), "mfa");
  const [step, setStep] = useState<Step>(null);
  const [name, setName] = useState("This device");
  const [code, setCode] = useState("");
  const confirm = useAction();
  const close = () => { setStep(null); setCode(""); reload(); };
  const after = (codes: string[] | null, said: string) => { toast.say(said); reload(); setCode(""); setStep(codes ? { is: "show", codes } : null); };
  const on = data && (data.totp || data.passkeys.length > 0);
  return (
    <section className="panel" aria-labelledby="mfa-h">
      <h2 id="mfa-h">Second factor</h2>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <p className="soft">Loading</p> : (
        <>
          {!on && <Notice kind="warn"><p>Only your password protects your sign-in. Add a passkey or an authenticator app.</p></Notice>}
          <ul className="divided">
            {data.passkeys.map((p) => (
              <li key={p.id} className="row between"><span className="row grow"><FingerprintIcon size={20} aria-hidden /><span>{p.name}<br /><span className="small soft">Passkey, {p.lastUsed ? `last used: ${formatWhen(p.lastUsed)}` : "not used yet"}</span></span></span>
                <Button className="small" aria-label={`Remove passkey ${p.name}`} onClick={() => setStep({ is: "passkey-off", id: p.id, name: p.name })}>Remove</Button></li>
            ))}
            <li className="row between"><span className="row grow"><Smartphone size={20} aria-hidden /><span>Authenticator app<br /><span className="small soft">{data.totp ? "On" : "Off"}</span></span></span>
              {data.totp ? <Button className="small" onClick={() => setStep({ is: "totp-off" })}>Turn off</Button> : <Button className="small" onClick={() => setStep({ is: "totp" })}>Set up</Button>}</li>
          </ul>
          <div className="row"><Button icon={<FingerprintIcon size={18} />} onClick={() => setStep({ is: "passkey" })}>Add a passkey</Button></div>
          {on && <div className="row between"><span className="soft">{data.recoveryCodesLeft} recovery codes left</span><Button className="small" onClick={() => setStep({ is: "codes" })}>Make new codes</Button></div>}
          <p className="soft small">A second factor guards the sign-in. It is not part of your encryption keys.</p>
        </>
      )}
      {step?.is === "totp" && <Confirm title="Set up an authenticator app" cta="Continue" onClose={close} run={async (s) => { const { secret, uri } = await api.totpBegin(s); setStep({ is: "scan", secret, qr: await QRCode.toDataURL(uri, { width: 360, margin: 0 }) }); }} />}
      {step?.is === "scan" && (
        <Dialog title="Scan with your app" onClose={close}>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void confirm.run(async () => after((await api.totpConfirm(code)).recoveryCodes, "Authenticator app is on")); }}>
            <img className="qr" src={step.qr} width={200} height={200} alt="QR code for your authenticator app" />
            <div className="stack tight"><span className="small soft">Or type this key into the app</span><code className="wrap" data-testid="totp-secret">{step.secret}</code></div>
            <Field label="Six-digit code from the app" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} error={confirm.error} />
            <div className="row end"><Button onClick={close}>Cancel</Button><Button type="submit" className="primary" busy={confirm.busy}>Turn on</Button></div>
          </form>
        </Dialog>
      )}
      {step?.is === "passkey" && (
        <Confirm title="Add a passkey" cta="Create passkey" onClose={close} run={async (s) => { const { publicKey } = await api.passkeyBegin(s); after((await api.passkeyFinish(name, await createPasskey(publicKey))).recoveryCodes, "Passkey added"); }}>
          <Field label="Name for this passkey" value={name} maxLength={60} required onChange={(e) => setName(e.target.value)} />
        </Confirm>
      )}
      {step?.is === "codes" && <Confirm title="Make new recovery codes" cta="Make new codes" onClose={close} run={async (s) => after((await api.newRecoveryCodes(s)).recoveryCodes, "The old codes no longer work")} />}
      {step?.is === "totp-off" && <Confirm title="Turn off the authenticator app" cta="Turn off" onClose={close} run={async (s) => { await api.totpDisable(s); after(null, "Authenticator app is off"); }} />}
      {step?.is === "passkey-off" && <Confirm title={`Remove passkey ${step.name}`} cta="Remove" onClose={close} run={async (s) => { await api.passkeyRemove(step.id, s); after(null, "Passkey removed"); }} />}
      {step?.is === "show" && <CodesDialog codes={step.codes} onClose={close} />}
    </section>
  );
}

function PasswordPanel() {
  const vault = useVault();
  const toast = useToast();
  const [open, setOpen] = useState<"password" | "recovery" | null>(null);
  const [next, setNext] = useState("");
  const [key, setKey] = useState("");
  const close = () => { setOpen(null); setNext(""); setKey(""); };
  return (
    <section className="panel" aria-labelledby="pw-h">
      <h2 id="pw-h">Password and recovery</h2>
      <p className="soft">Changing the password locks your account key again under the new one. No file has to be re-encrypted, and your other devices are signed out.</p>
      <div className="row"><Button onClick={() => setOpen("password")}>Change password</Button><Button onClick={() => setOpen("recovery")}>Replace recovery key</Button></div>
      {open === "password" && (
        <Confirm title="Change password" cta="Change password" onClose={close} run={async (_s, current) => { const bad = newPasswordProblem(next); if (bad) throw new Error(bad); await vault.changePassword(current, next); toast.say("Password changed. Other devices were signed out."); close(); }}>
          <Field label="New password" type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} hint="At least 10 characters." />
        </Confirm>
      )}
      {open === "recovery" && (key
        ? <Dialog title="Your new recovery key" onClose={close}><RecoveryKeyCard value={key} email={vault.me.email} cta="Done" onSaved={close} /></Dialog>
        : <Confirm title="Replace recovery key" cta="Make a new key" onClose={close} run={async (_s, current) => setKey(await vault.replaceRecoveryKey(current))}><p>The old key stops working as soon as the new one is made.</p></Confirm>)}
    </section>
  );
}

function browserName(ua: string): string {
  const b = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrom(e|ium)\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Unknown browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
}

function Devices() {
  const { api } = useSession();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.devices(), "devices");
  return (
    <section className="panel" aria-labelledby="dev-h">
      <h2 id="dev-h">Devices</h2>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <p className="soft">Loading</p> : (
        <>
          <ul className="divided">
            {data.map((d) => (
              <li key={d.id} className="row between"><span className="row grow"><Laptop size={20} aria-hidden /><span>{browserName(d.userAgent)} {d.current && <span className="tag good">This device</span>}<br /><span className="small soft">{d.ip}, last active: {formatWhen(d.lastSeen)}</span></span></span>
                {!d.current && <Button className="small" aria-label={`Sign out ${browserName(d.userAgent)}`} onClick={() => void api.revokeDevice(d.id).then(() => { toast.say("Device signed out"); reload(); }, toast.fail)}>Sign out</Button>}</li>
            ))}
          </ul>
          {data.length > 1 && <div><Button className="danger small" onClick={() => void api.revokeOtherDevices().then((r) => { toast.say(`${r.revoked} other ${r.revoked === 1 ? "device" : "devices"} signed out`); reload(); }, toast.fail)}>Sign out all others</Button></div>}
        </>
      )}
    </section>
  );
}

function People() {
  const vault = useVault();
  const toast = useToast();
  const [, redraw] = useState(0);
  const people = vault.contacts();
  return (
    <section className="panel" aria-labelledby="ppl-h">
      <h2 id="ppl-h">People you know</h2>
      <p className="soft">The first key seen for each person is remembered in your encrypted vault. If the server ever shows a different one, sharing stops with a warning.</p>
      {people.length === 0 ? <p className="soft">Nobody yet.</p> : (
        <ul className="divided">
          {people.map((p) => {
            const fp = fingerprint(p);
            return (
              <li key={p.id} className="stack tight">
                <span className="person"><Seal fingerprint={fp} /><span className="grow">{p.email}<br /><span className={`tag ${p.verified ? "good" : "warn"}`}>{p.verified ? "Fingerprint compared" : "Not compared"}</span></span></span>
                <Fingerprint value={fp} />
                <div><Button className="small" onClick={() => void vault.markVerified(p.id, !p.verified).then(() => redraw((n) => n + 1), toast.fail)}>{p.verified ? "Mark as not compared" : "The digits match theirs"}</Button></div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
