"use client";

import { Activity, Folder, Link2, Lock, LogOut, Settings, Trash2, Users } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { Door } from "./door";
import { useSession } from "./session";
import { TransferProvider } from "./transfers";
import { Button, Field, formatBytes, Loading, LoadError, Notice, useAction } from "./ui";

const NAV = [
  { href: "/drive", label: "Files", icon: Folder },
  { href: "/shared", label: "Shared", icon: Users },
  { href: "/links", label: "Links", icon: Link2 },
  { href: "/trash", label: "Trash", icon: Trash2 },
  { href: "/activity", label: "Activity", icon: Activity },
  { href: "/settings", label: "Settings", icon: Settings },
];

function Unlock() {
  const { info, unlock, signOut } = useSession();
  const { busy, error, run } = useAction();
  return (
    <Door title="Locked" text="Your keys are only kept in memory. After a reload or 15 idle minutes they are gone, and your password derives them again on this device.">
      <form className="door-form" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void run(() => unlock(String(f.get("password")))); }}>
        <h2>Unlock your vault</h2>
        <p className="soft">Signed in as {info?.email}</p>
        <input type="hidden" name="username" autoComplete="username" value={info?.email ?? ""} readOnly />
        <Field label="Password" name="password" type="password" autoComplete="current-password" required autoFocus />
        {error && <Notice kind="bad"><p>{error}</p></Notice>}
        <Button type="submit" className="primary wide" busy={busy}>Unlock</Button>
        <Button className="plain" onClick={() => void signOut()}>Sign in as someone else</Button>
      </form>
    </Door>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { status, info, lock, signOut, refresh } = useSession();
  const path = usePathname();
  const router = useRouter();
  useEffect(() => { if (status === "out") router.replace("/"); }, [status, router]);

  if (status === "offline") return <main className="solo"><div className="solo-card"><LoadError error="The server cannot be reached." retry={() => void refresh()} /></div></main>;
  if (status === "locked") return <Unlock />;
  if (status !== "open") return <main className="solo"><Loading what="Opening VaultSpace" /></main>;
  return (
    <TransferProvider>
      <div className="shell">
        <header className="rail">
          <Link className="brand" href="/drive"><img src="/icon.svg" alt="" />VaultSpace</Link>
          <nav aria-label="Main">
            {NAV.map(({ href, label, icon: Icon }) => (
              <Link key={href} href={href} aria-current={path.startsWith(href) ? "page" : undefined}><Icon size={19} aria-hidden />{label}</Link>
            ))}
          </nav>
          <div className="rail-foot">
            {info && (
              <div className="stack tight">
                <progress className="meter" value={info.usedBytes} max={info.quotaBytes} aria-label="Storage used" />
                <span>{formatBytes(info.usedBytes)} of {formatBytes(info.quotaBytes)} used</span>
              </div>
            )}
            <span className="who" title={info?.email}>{info?.email}</span>
            <div className="row rail-actions">
              <button type="button" className="rail-btn" onClick={lock}><Lock size={15} aria-hidden />Lock</button>
              <button type="button" className="rail-btn" onClick={() => void signOut()}><LogOut size={15} aria-hidden />Sign out</button>
            </div>
          </div>
        </header>
        <main className="main">{children}</main>
      </div>
    </TransferProvider>
  );
}
