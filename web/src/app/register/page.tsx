"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Door } from "@/components/door";
import { useSession } from "@/components/session";
import { Button, Field, newPasswordProblem, Notice, RecoveryKeyCard, useAction } from "@/components/ui";
import { registerAccount, type Vault } from "@/lib/vault";

export default function RegisterPage() {
  const { api, options, open } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [tried, setTried] = useState(false);
  const [made, setMade] = useState<{ vault: Vault; recoveryKey: string } | null>(null);
  const { busy, error, run } = useAction();
  const weak = newPasswordProblem(password), differ = again !== password ? "The two passwords are different." : "";

  if (made) {
    return (
      <Door title="One key to keep" text="This recovery key was made on your device. The server only has a hash that can recognise it, not the key itself.">
        <div className="door-form">
          <h2>Save your recovery key</h2>
          <RecoveryKeyCard value={made.recoveryKey} email={made.vault.me.email} cta="Open my vault" onSaved={() => void open(made.vault).then(() => router.replace("/home"))} />
        </div>
      </Door>
    );
  }
  return (
    <Door busy={busy} title="Keys are made here, not there" text="Your browser stretches the password with Argon2id and creates your encryption and signing keys. They leave this device only in encrypted form.">
      <form className="door-form" noValidate onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!weak && !differ && e.currentTarget.reportValidity()) void run(async () => setMade(await registerAccount(api, email, password, options)));
      }}>
        <h2>Create an account</h2>
        <Field label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} hint="Used to sign in and so others can share with you. It is not verified by mail." />
        <Field label="Password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} error={tried ? weak : ""} hint={tried && weak ? undefined : "At least 10 characters. It protects every key you have, so make it a strong one."} />
        <Field label="Password again" type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} error={tried ? differ : ""} />
        {error && <Notice kind="bad"><p>{error}</p></Notice>}
        <Button type="submit" className="primary wide" busy={busy}>Create account</Button>
        <p>Already have one? <Link href="/">Sign in</Link></p>
      </form>
    </Door>
  );
}
