"use client";

import { ArrowUpRight, CircleHelp, LogOut, Menu as MenuIcon, Search, Upload, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { GROUPS, PAGES } from "@/lib/pages";
import { usePrefs } from "@/lib/prefs";
import { Door } from "./door";
import { DriveProvider } from "./drive";
import { DoorFace, Mark } from "./mark";
import { Palette } from "./palette";
import { useSession } from "./session";
import { TransferProvider } from "./transfers";
import { Button, Dialog, Field, formatBytes, Loading, LoadError, Notice, useAction } from "./ui";

function Unlock() {
  const { info, unlock, signOut } = useSession();
  const { idle } = usePrefs();
  const { busy, error, run } = useAction();
  return (
    <Door title="Locked" busy={busy} text={`Your keys are only kept in memory. After a reload or ${idle} idle minutes they are gone, and your password derives them again on this device.`}>
      <form className="door-form" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void run(() => unlock(String(f.get("password")))); }}>
        <h2>Unlock your vault</h2>
        <p className="soft wrap">Signed in as {info?.email}</p>
        <input type="hidden" name="username" autoComplete="username" value={info?.email ?? ""} readOnly />
        <Field label="Password" name="password" type="password" autoComplete="current-password" required autoFocus />
        {error && <Notice kind="bad"><p>{error}</p></Notice>}
        <Button type="submit" className="primary wide" busy={busy}>Unlock</Button>
        <Button className="plain" onClick={() => void signOut()}>Sign in as someone else</Button>
      </form>
    </Door>
  );
}

/** The wheel at the top left. Its ring runs down while nothing happens; one press locks. */
function Dial() {
  const { lock, awake } = useSession();
  const { idle } = usePrefs();
  const [left, setLeft] = useState(1);
  useEffect(() => {
    const look = () => setLeft(Math.max(0, 1 - (Date.now() - awake.current) / (idle * 60_000)));
    look();
    const t = setInterval(look, 5000);
    return () => clearInterval(t);
  }, [idle, awake]);
  const minutes = Math.max(1, Math.ceil(left * idle)), round = 2 * Math.PI * 21;
  return (
    <button type="button" className="dial" onClick={lock} aria-label={`Lock now. Locks by itself in ${minutes} ${minutes === 1 ? "minute" : "minutes"} without activity`} title={`Lock now. Locks by itself after ${idle} idle minutes.`}>
      <svg width="46" height="46" viewBox="0 0 46 46" aria-hidden><circle cx="23" cy="23" r="21" className="dial-back" /><circle cx="23" cy="23" r="21" className="dial-left" strokeDasharray={`${left * round} ${round}`} transform="rotate(-90 23 23)" /></svg>
      <Mark size={28} />
    </button>
  );
}

const SHORTCUTS: [string, [string, string][]][] = [
  ["Anywhere", [["⌘K or /", "Search and commands"], ["G, then a letter", "Go to a page: F files, U upload, A access"], ["?", "This list"]]],
  ["In a list of files", [["↑ ↓", "Move"], ["Enter", "Open"], ["Space", "Select"], ["⇧ with ↑ ↓", "Select a range"], ["⌘A", "Select all"], ["F2", "Rename"], ["Del or ⌘⌫", "Move to trash"], ["Esc", "Clear the selection"]]],
  ["In Files", [["N", "New folder"], ["U", "Upload files"], ["V", "List or grid"], ["I", "Details"], ["C", "See names as the server does"]]],
];

/** Once after unlocking: the door swings to the side, and its edge with the bolts stays in view. */
let opened = false;
function Opening() {
  const [on, setOn] = useState(() => !opened);
  useEffect(() => {
    opened = true;
    if (!on) return;
    const t = setTimeout(() => setOn(false), 1250);
    return () => clearTimeout(t);
  }, [on]);
  return on ? <div className="opening" aria-hidden><DoorFace open /></div> : null;
}

export function Shell({ children }: { children: ReactNode }) {
  const { status, info, signOut, refresh } = useSession();
  const path = usePathname();
  const router = useRouter();
  const [menu, setMenu] = useState(false);
  const [ask, setAsk] = useState(false);
  const [help, setHelp] = useState(false);
  const going = useRef(0);
  const isOpen = status === "open";
  useEffect(() => { if (status === "out") router.replace("/"); if (status !== "open") opened = false; }, [status, router]);
  useEffect(() => { setMenu(false); }, [path]);
  useEffect(() => {
    if (!isOpen) return;
    const keys = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setAsk((v) => !v); return; }
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest?.("input, textarea, select, dialog, [role=menu]")) return;
      if (e.key === "/") { e.preventDefault(); setAsk(true); }
      else if (e.key === "?") setHelp(true);
      else if (Date.now() - going.current < 1500) {
        going.current = 0;
        const p = PAGES.find((x) => x.key === e.key.toLowerCase());
        if (p) { e.preventDefault(); e.stopImmediatePropagation(); router.push(p.href); }
      } else if (e.key.toLowerCase() === "g") going.current = Date.now();
    };
    addEventListener("keydown", keys, true);
    return () => removeEventListener("keydown", keys, true);
  }, [isOpen, router]);

  if (status === "offline") return <main className="solo"><LoadError error="The server cannot be reached." retry={() => void refresh()} /></main>;
  if (status === "locked") return <Unlock />;
  if (!isOpen) return <main className="solo"><Loading what="Opening VaultSpace" /></main>;
  return (
    <DriveProvider>
      <TransferProvider>
        <Opening />
        <a className="skip" href="#content">Skip to content</a>
        <div className="shell">
          <div className="jamb" aria-hidden>{Array.from({ length: 7 }, (_, i) => <i key={i} />)}</div>
          <header className="rail" data-open={menu || undefined}>
            <div className="rail-head"><Dial /><Link className="wordmark" href="/home">VaultSpace</Link><button type="button" className="icon-btn rail-close" aria-label="Close menu" onClick={() => setMenu(false)}><X size={20} /></button></div>
            <nav aria-label="Main">
              {GROUPS.map((g) => (
                <div key={g.name}>
                  <h2>{g.name}</h2>
                  {g.pages.map(({ href, name, icon: Icon }) => <Link key={href} href={href} aria-current={path.startsWith(href) || (href === "/drive" && path === "/view") ? "page" : undefined}><Icon size={17} aria-hidden />{name}</Link>)}
                </div>
              ))}
            </nav>
            <div className="rail-foot">
              {info && <Link className="quota" href="/storage"><progress className="meter" value={info.usedBytes} max={info.quotaBytes} aria-label="Storage used" /><span className="num">{formatBytes(info.usedBytes)} of {formatBytes(info.quotaBytes)}</span></Link>}
              <div className="row tight"><span className="who cut grow" title={info?.email}>{info?.email}</span><button type="button" className="icon-btn" aria-label="Sign out" title="Sign out" onClick={() => void signOut()}><LogOut size={16} /></button></div>
            </div>
          </header>
          {menu && <button type="button" className="rail-veil" aria-label="Close menu" tabIndex={-1} onClick={() => setMenu(false)} />}
          <div className="room">
            <div className="topbar">
              <button type="button" className="icon-btn menu-open" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(true)}><MenuIcon size={21} /></button>
              <button type="button" className="find" onClick={() => setAsk(true)}><Search size={16} aria-hidden /><span>Search your vault</span><kbd className="kbd" aria-hidden>⌘K</kbd></button>
              <button type="button" className="icon-btn help-open" aria-label="Keyboard shortcuts" title="Keyboard shortcuts" onClick={() => setHelp(true)}><CircleHelp size={18} /></button>
              <Link className="btn primary" href="/upload"><Upload size={16} aria-hidden />Upload</Link>
            </div>
            <main className="main" id="content" tabIndex={-1}>{children}</main>
          </div>
        </div>
        {ask && <Palette onClose={() => setAsk(false)} onHelp={() => setHelp(true)} />}
        {help && (
          <Dialog title="Keyboard shortcuts" wide onClose={() => setHelp(false)}>
            <div className="shortcuts">{SHORTCUTS.map(([name, keys]) => <section key={name}><h3>{name}</h3><dl>{keys.map(([k, v]) => <div key={k}><dt><kbd className="kbd">{k}</kbd></dt><dd>{v}</dd></div>)}</dl></section>)}</div>
            <p className="small soft">On Windows and Linux, use Ctrl in place of ⌘.</p>
          </Dialog>
        )}
      </TransferProvider>
    </DriveProvider>
  );
}

export const More = ({ href, children }: { href: string; children: ReactNode }) => <Link className="textlink more-link" href={href}>{children}<ArrowUpRight size={14} aria-hidden /></Link>;
