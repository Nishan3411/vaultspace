"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Mark } from "@/components/mark";
import { REPO } from "./repo";

const LINKS: [string, string][] = [["/#lock", "Try it"], ["/#who", "Who gets what"], ["/security/", "How it is locked"], ["/docs/", "Install"]];

export function Header() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [open]);
  return (
    <header className="bar-top" data-open={open || undefined}>
      <a className="skip-site" href="#main">Skip to content</a>
      <Link href="/" className="wordmark-site" aria-label="VaultSpace, home"><Mark size={30} /><span>VaultSpace</span></Link>
      <Bolts key={path} />
      <button type="button" className="btn bar-menu" aria-expanded={open} aria-controls="nav" onClick={() => setOpen(!open)}>{open ? "Close" : "Menu"}</button>
      <nav id="nav" aria-label="Main">
        {LINKS.map(([href, name]) => <Link key={href} href={href} onClick={() => setOpen(false)} aria-current={path === href ? "page" : undefined}>{name}</Link>)}
        <a href={REPO}>Source</a>
      </nav>
    </header>
  );
}

/** How far down the page you are: twelve bolts that draw back one after the other. */
function Bolts() {
  const [at, setAt] = useState(0);
  useEffect(() => {
    const move = () => setAt(Math.round((scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight)) * 12));
    const size = new ResizeObserver(move);
    size.observe(document.body);
    addEventListener("scroll", move, { passive: true });
    return () => { size.disconnect(); removeEventListener("scroll", move); };
  }, []);
  return <div className="page-bolts" aria-hidden="true">{Array.from({ length: 12 }, (_, i) => <i key={i} data-back={i < at || undefined} />)}</div>;
}

export function Footer() {
  return (
    <footer className="foot-site" data-theme="dark">
      <Mark size={44} />
      <p>VaultSpace is an open-source portfolio project by Nishant Panchal, built with AI assistance. Nobody independent has reviewed its security. Do not put real confidential files in it yet. All files and people on this site are made up.</p>
      <ul>
        <li><Link href="/docs/">Install</Link></li>
        <li><Link href="/security/">How it is locked</Link></li>
        <li><a href={REPO}>Source code</a></li>
        <li><a href={`${REPO}/blob/main/LICENSE`}>MIT licence</a></li>
      </ul>
    </footer>
  );
}
