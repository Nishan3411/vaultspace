"use client";

import { KeyRound, ScanFace, Smartphone } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Door } from "@/components/door";
import { useSession } from "@/components/session";
import { Button, Field, Loading, Notice, useAction } from "@/components/ui";
import type { LoginAnswer, MfaMethod } from "@/lib/api";
import { getPasskey } from "@/lib/passkey";
import { signIn } from "@/lib/vault";

const LEDGER = [
  ["File contents", "Encrypted chunks", "q7Zk…9fXw"],
  ["File and folder names", "Encrypted, padded", "Lr0t…aB2c"],
  ["Your password", "A derived login secret, hashed again", "mV83…Qe1u"],
  ["Share link keys", "Nothing: they stay in the address", ""],
];

function WhatTheServerHolds() {
  return (
    <table className="ledger">
      <caption>What this server receives</caption>
      <thead><tr><th scope="col">You have</th><th scope="col">The server gets</th></tr></thead>
      <tbody>
        {LEDGER.map(([yours, theirs, sample]) => (
          <tr key={yours}><td>{yours}</td><td>{theirs}{sample && <><br /><span className="cipher" aria-hidden>{sample}</span></>}</td></tr>
        ))}
        <tr><td>Sizes, times, who shares with whom</td><td>Visible to the server</td></tr>
      </tbody>
    </table>
  );
}

export default function SignInPage() {
  const { status, info, api, unlock } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfa, setMfa] = useState<{ token: string; methods: MfaMethod[] } | null>(null);
  const { busy, error, run, setError } = useAction();

  useEffect(() => { if (status === "open" || status === "locked") router.replace("/home"); }, [status, router]);

  const finish = async (a: LoginAnswer) => {
    if (a.status === "mfa") {
      setMfa({ token: a.mfaToken, methods: a.methods });
      return;
    }
    await unlock(password);
    router.replace("/home");
  };

  return (
    <Door busy={busy} title="Files the server cannot read" text="VaultSpace encrypts files, names and keys in this browser before anything is uploaded." extra={<WhatTheServerHolds />}>
      {status === "loading" || info ? <Loading what="Checking your session" /> : mfa ? (
        <SecondStep methods={mfa.methods} busy={busy} error={error} clear={() => setError("")} back={() => { setMfa(null); setError(""); }}
          passkey={() => run(async () => {
            const { publicKey } = await api.mfaPasskeyBegin(mfa.token);
            await finish(await api.mfaPasskeyFinish(mfa.token, await getPasskey(publicKey)));
          })}
          code={(m, c) => run(async () => finish(await (m === "totp" ? api.mfaTotp(mfa.token, c) : api.mfaRecoveryCode(mfa.token, c))))} />
      ) : (
        <form className="door-form" onSubmit={(e) => { e.preventDefault(); void run(async () => finish(await signIn(api, email, password))); }}>
          <h2>Sign in</h2>
          {status === "offline" && <Notice kind="bad"><p>The server cannot be reached right now.</p></Notice>}
          <Field label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          {error && <Notice kind="bad"><p>{error}</p></Notice>}
          <Button type="submit" className="primary wide" busy={busy}>Sign in</Button>
          <p className="row between"><Link href="/register">Create an account</Link><Link href="/recover">Use recovery key</Link></p>
        </form>
      )}
    </Door>
  );
}

const LABEL: Record<MfaMethod, string> = { passkey: "Passkey", totp: "Authenticator app", "recovery-code": "Recovery code" };

function SecondStep({ methods, busy, error, passkey, code, back, clear }: {
  methods: MfaMethod[]; busy: boolean; error: string; passkey: () => void; code: (m: MfaMethod, c: string) => void; back: () => void; clear: () => void;
}) {
  const [method, setMethod] = useState(methods[0]);
  const [value, setValue] = useState("");
  return (
    <form className="door-form" onSubmit={(e) => { e.preventDefault(); if (method === "passkey") passkey(); else code(method, value); }}>
      <h2>Confirm it is you</h2>
      {method === "passkey" && <p className="soft">Use the passkey saved on this device, your phone or a security key.</p>}
      {method === "totp" && <Field key="t" label="Six-digit code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required autoFocus value={value} onChange={(e) => setValue(e.target.value)} hint="From your authenticator app. Each code works once." />}
      {method === "recovery-code" && <Field key="r" label="Recovery code" autoComplete="off" required autoFocus value={value} onChange={(e) => setValue(e.target.value)} hint="One of the ten codes you saved when you set up the second factor." />}
      {error && <Notice kind="bad"><p>{error}</p></Notice>}
      <Button type="submit" className="primary wide" busy={busy}>{method === "passkey" ? "Use passkey" : "Continue"}</Button>
      <div className="stack close">
        {methods.filter((m) => m !== method).map((m) => (
          <Button key={m} className="wide" icon={m === "passkey" ? <ScanFace size={18} /> : m === "totp" ? <Smartphone size={18} /> : <KeyRound size={18} />} onClick={() => { setMethod(m); setValue(""); clear(); }}>{LABEL[m]}</Button>
        ))}
        <Button className="plain" onClick={back}>Back</Button>
      </div>
    </form>
  );
}
