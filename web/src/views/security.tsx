"use client";

import { Fingerprint as FingerprintIcon, Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { useState } from "react";
import { CodesDialog, Confirm } from "@/components/confirm";
import { useSession, useVault } from "@/components/session";
import { More } from "@/components/shell";
import { useToast } from "@/components/toast";
import { Button, CopyButton, Dialog, Field, Fingerprint, formatWhen, LoadError, newPasswordProblem, Notice, PageHead, Seal, useAction, useLoad } from "@/components/ui";
import { createPasskey } from "@/lib/passkey";

export function Security() {
  const { info } = useSession();
  return (
    <>
      <PageHead title="Security">What proves that you are you, to this server and to the people you share with.</PageHead>
      <div className="papers">
        <Identity /><SecondFactor /><PasswordPanel />
        <section className="panel" aria-labelledby="how-h">
          <h2 id="how-h">How your keys are kept</h2>
          <dl className="facts">
            <div><dt>Password stretching</dt><dd>Argon2id, {info?.kdf.ops} passes over {Math.round((info?.kdf.memKiB ?? 0) / 1024)} MiB</dd></div>
            <div><dt>Your account key</dt><dd>made in your browser, stored on the server only locked, once under your password and once under your recovery key</dd></div>
            <div><dt>Right now</dt><dd>unlocked in the memory of this tab, gone after a reload or a lock</dd></div>
          </dl>
          <p className="soft small">The page that does this comes from the server too. If somebody took over the server, they could send you a different page. Nothing on this page can rule that out.</p>
        </section>
      </div>
    </>
  );
}

function Identity() {
  const vault = useVault();
  return (
    <section className="panel" aria-labelledby="id-h">
      <h2 id="id-h">Your fingerprint</h2>
      <div className="person"><Seal fingerprint={vault.fingerprint} size={72} /><div className="grow"><strong>{vault.me.email}</strong><p className="soft small">Read these digits to someone who shares with you. If theirs differ, the server gave them a wrong key.</p></div></div>
      <Fingerprint value={vault.fingerprint} />
      <div className="row"><CopyButton text={vault.fingerprint} /><More href="/access">People you know</More></div>
    </section>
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
            <div className="stack close"><span className="small soft">Or type this key into the app</span><code className="wrap" data-testid="totp-secret">{step.secret}</code></div>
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
  const [open, setOpen] = useState<"password" | null>(null);
  const [next, setNext] = useState("");
  const close = () => { setOpen(null); setNext(""); };
  return (
    <section className="panel" aria-labelledby="pw-h">
      <h2 id="pw-h">Password</h2>
      <p className="soft">Changing the password locks your account key again under the new one. No file has to be re-encrypted, and your other devices are signed out.</p>
      <div className="row"><Button onClick={() => setOpen("password")}>Change password</Button></div>
      {open === "password" && (
        <Confirm title="Change password" cta="Change password" onClose={close} run={async (_s, current) => { const bad = newPasswordProblem(next); if (bad) throw new Error(bad); await vault.changePassword(current, next); toast.say("Password changed. Other devices were signed out."); close(); }}>
          <Field label="New password" type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} hint="At least 10 characters." />
        </Confirm>
      )}
    </section>
  );
}
