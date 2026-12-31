"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Door } from "@/components/door";
import { useSession } from "@/components/session";
import { Button, Field, newPasswordProblem, Notice, RecoveryKeyCard, useAction } from "@/components/ui";
import { recoverAccount } from "@/lib/vault";

export default function RecoverPage() {
  const { api } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [key, setKey] = useState("");
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState(false);
  const [fresh, setFresh] = useState("");
  const { busy, error, run } = useAction();
  const weak = newPasswordProblem(password);
  return (
    <Door busy={busy} title="Back in with your recovery key" text="The key unwraps your account key in this browser. The server checks that you hold it, but could not have used it for you.">
      {fresh ? (
        <div className="door-form">
          <h2>Password changed</h2>
          <Notice kind="good"><p>Every device was signed out. The old recovery key no longer works; this is the new one.</p></Notice>
          <RecoveryKeyCard value={fresh} email={email} cta="Go to sign in" onSaved={() => router.replace("/")} />
        </div>
      ) : (
        <form className="door-form" onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!weak) void run(async () => setFresh((await recoverAccount(api, email, key, password)).recoveryKey));
        }}>
          <h2>Recover your account</h2>
          <Field label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Field label="Recovery key" className="mono" autoComplete="off" spellCheck={false} required value={key} onChange={(e) => setKey(e.target.value)} hint="36 characters. Dashes, spaces and letter case do not matter." />
          <Field label="New password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} error={tried ? weak : ""} />
          {error && <Notice kind="bad"><p>{error}</p></Notice>}
          <Button type="submit" className="primary wide" busy={busy}>Set new password</Button>
          <p><Link href="/">Back to sign in</Link></p>
        </form>
      )}
    </Door>
  );
}
