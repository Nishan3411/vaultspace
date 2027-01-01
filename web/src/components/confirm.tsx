"use client";

import { useState, type ReactNode } from "react";
import { useVault } from "./session";
import { Button, CopyButton, Dialog, Field, Notice, saveBlob, useAction } from "./ui";

/** Asks for the current password and passes on the derived secret, never the password. */
export function Confirm({ title, children, cta, onClose, run: job }: { title: string; children?: ReactNode; cta: string; onClose: () => void; run: (secret: string, password: string) => Promise<void> }) {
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

export function CodesDialog({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const text = codes.join("\n");
  return (
    <Dialog title="Save your recovery codes" onClose={onClose}>
      <p>Each code signs you in once if you lose your second factor. They are shown only now.</p>
      <ul className="codes" data-testid="recovery-codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="row end"><CopyButton text={text} /><Button className="small" onClick={() => saveBlob(new Blob([text + "\n"], { type: "text/plain" }), "vaultspace-recovery-codes.txt")}>Save as text file</Button><Button className="primary small" onClick={onClose}>I saved them</Button></div>
    </Dialog>
  );
}
