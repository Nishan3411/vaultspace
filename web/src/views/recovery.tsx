"use client";

import { useState } from "react";
import { CodesDialog, Confirm } from "@/components/confirm";
import { useSession, useVault } from "@/components/session";
import { More } from "@/components/shell";
import { useToast } from "@/components/toast";
import { Button, Dialog, Field, formatWhen, Notice, PageHead, RecoveryKeyCard, useAction, useLoad } from "@/components/ui";
import { recoveryChecked } from "./home";

export function Recovery() {
  const vault = useVault();
  const { api } = useSession();
  const toast = useToast();
  const [typed, setTyped] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [asking, setAsking] = useState<"key" | "codes" | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [checked, setChecked] = useState(() => recoveryChecked(vault.me.id));
  const check = useAction();
  const { data: mfa, reload } = useLoad(() => api.mfa(), "mfa");
  // The log knows when the key was made; the key itself is stored nowhere.
  const { data: made } = useLoad(async () => {
    let at = "";
    for (const r of (await vault.audit()).rows) { const e = JSON.parse(r.payload) as { action: string; at: string; outcome: string }; if (e.outcome !== "failure" && ["account.create", "account.recovery_key", "account.recover"].includes(e.action)) at = e.at; }
    return at;
  }, `made${fresh}`);
  const second = mfa && (mfa.totp || mfa.passkeys.length > 0);
  return (
    <>
      <PageHead title="Recovery">Two different things can go missing: your password, and your second factor. Each has its own way back.</PageHead>
      <div className="papers">
        <section className="panel" aria-labelledby="rk-h">
          <h2 id="rk-h">If you forget your password: the recovery key</h2>
          <p>36 characters that open your account key without the password. {made && <>Last made: {formatWhen(made)}. </>}VaultSpace cannot show it again, because it was never stored.</p>
          {checked && !check.error && <Notice kind="good"><p>You typed it in correctly on {formatWhen(checked)}, from this browser.</p></Notice>}
          <form className="stack close" onSubmit={(e) => { e.preventDefault(); void check.run(async () => {
            await vault.checkRecoveryKey(typed);
            const now = new Date().toISOString();
            localStorage.setItem(`vaultspace:${vault.me.id}:recovery-checked`, now);
            setChecked(now); setTyped(""); toast.say("The key opens your account");
          }); }}>
            <Field label="Check that your copy works" className="mono" autoComplete="off" spellCheck={false} required value={typed} onChange={(e) => setTyped(e.target.value)} hint="Type it from where you stored it. This does not use it up, and the key itself is not sent." error={check.error} />
            <div className="row"><Button type="submit" className="primary" busy={check.busy}>Check key</Button><Button onClick={() => setAsking("key")}>Replace recovery key</Button></div>
          </form>
        </section>
        <section className="panel" aria-labelledby="rc-h">
          <h2 id="rc-h">If you lose your phone or passkey: recovery codes</h2>
          {!mfa ? <p className="soft">Loading</p> : second ? (
            <>
              <p>{mfa.recoveryCodesLeft} of 10 codes are left. Each one replaces the second step once. You still need your password.</p>
              <div className="codes-left" aria-hidden>{Array.from({ length: 10 }, (_, i) => <i key={i} data-left={i < mfa.recoveryCodesLeft || undefined} />)}</div>
              <div><Button onClick={() => setAsking("codes")}>Make new codes</Button></div>
            </>
          ) : <><p>You have no second factor, so there are no codes to keep.</p><div><More href="/security">Add a second factor</More></div></>}
        </section>
        <section className="panel wide" aria-labelledby="what-h">
          <h2 id="what-h">What happens if</h2>
          <table className="list what"><thead><tr><th scope="col">You lost</th><th scope="col">You still have</th><th scope="col">Then</th></tr></thead><tbody>
            <tr><td>Password</td><td>Recovery key</td><td>Set a new password with it on the sign-in page. All devices are signed out.</td></tr>
            <tr><td>Phone or passkey</td><td>Password and a recovery code</td><td>Sign in with a code, then set up the new device.</td></tr>
            <tr><td>Recovery key</td><td>Password</td><td>Replace it here. The old one stops working.</td></tr>
            <tr><td>Password and recovery key</td><td>An unlocked tab</td><td>Download your files now. The tab cannot make a new key without the password.</td></tr>
            <tr><td>Password and recovery key</td><td>Nothing</td><td><strong>Your files are gone.</strong> Nobody can open them, and that includes whoever runs the server.</td></tr>
          </tbody></table>
        </section>
      </div>
      {asking === "key" && (fresh
        ? <Dialog title="Your new recovery key" onClose={() => { setAsking(null); setFresh(null); }}><RecoveryKeyCard value={fresh} email={vault.me.email} cta="Done" onSaved={() => { setAsking(null); setFresh(null); }} /></Dialog>
        : <Confirm title="Replace recovery key" cta="Make a new key" onClose={() => setAsking(null)} run={async (_s, current) => { setFresh(await vault.replaceRecoveryKey(current)); localStorage.removeItem(`vaultspace:${vault.me.id}:recovery-checked`); setChecked(null); }}><p>The old key stops working as soon as the new one is made.</p></Confirm>)}
      {asking === "codes" && <Confirm title="Make new recovery codes" cta="Make new codes" onClose={() => setAsking(null)} run={async (s) => { setCodes((await api.newRecoveryCodes(s)).recoveryCodes); setAsking(null); reload(); }}><p>All codes you have now stop working.</p></Confirm>}
      {codes && <CodesDialog codes={codes} onClose={() => setCodes(null)} />}
    </>
  );
}
