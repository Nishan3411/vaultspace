"use client";

import { CircleAlert, CircleCheck, Copy, Eye, EyeOff, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { messageOf, useToast } from "./toast";

export function Button({ busy, icon, children, className = "", ...p }: ComponentProps<"button"> & { busy?: boolean; icon?: ReactNode }) {
  return (
    <button type="button" {...p} className={`btn ${className}`} disabled={p.disabled || busy} aria-busy={busy || undefined}>
      {busy ? <LoaderCircle size={16} className="spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, ...p }: Omit<ComponentProps<"input">, "id"> & { label: string; hint?: ReactNode; error?: string }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const input = (
    <input
      {...p}
      id={id}
      type={p.type === "password" && shown ? "text" : p.type}
      className={`input ${p.className ?? ""}`}
      aria-invalid={error ? true : undefined}
      aria-describedby={`${error ? `${id}-e` : ""} ${hint ? `${id}-h` : ""}`.trim() || undefined}
    />
  );
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {p.type === "password" ? (
        <div className="input-wrap">
          {input}
          <button type="button" className="icon-btn" aria-label={shown ? "Hide password" : "Show password"} aria-pressed={shown} onClick={() => setShown(!shown)}>
            {shown ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>
      ) : input}
      {error && <p className="err" id={`${id}-e`}>{error}</p>}
      {hint && <p className="hint" id={`${id}-h`}>{hint}</p>}
    </div>
  );
}

const ICONS = { good: CircleCheck, warn: TriangleAlert, bad: CircleAlert, info: Info };

export function Notice({ kind = "info", children }: { kind?: keyof typeof ICONS; children: ReactNode }) {
  const Icon = ICONS[kind];
  return (
    <div className={`notice ${kind}`} role={kind === "bad" ? "alert" : undefined}>
      <Icon size={20} aria-hidden />
      <div className="grow">{children}</div>
    </div>
  );
}

/** Native dialog: the browser traps focus, handles Escape and restores focus. */
export function Dialog({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    const opener = document.activeElement as HTMLElement | null;
    if (d && !d.open) d.showModal();
    return () => {
      d?.close();
      opener?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? "wide" : ""}`}
      aria-labelledby={id}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}
    >
      <div className="modal-head">
        <h2 id={id}>{title}</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><X size={20} /></button>
      </div>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}

/** Runs one async action at a time and keeps its error for display next to the form. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await new Promise((r) => setTimeout(r)); // let the spinner paint before key derivation blocks the thread
      await fn();
    } catch (e) {
      if (alive.current) setError(messageOf(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const toast = useToast();
  return (
    <Button className="small" icon={<Copy size={16} />} onClick={() => navigator.clipboard.writeText(text).then(() => toast.say("Copied"), () => toast.fail(new Error("The browser did not allow copying. Select the text instead.")))}>
      {label}
    </Button>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <div className="empty" role="status">
      <LoaderCircle className="spin" size={28} aria-hidden />
      <p>{what}</p>
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function LoadError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <Notice kind="bad">
      <p>{error}</p>
      <div><Button className="small" onClick={retry}>Try again</Button></div>
    </Notice>
  );
}

/** Loads data for a page and exposes loading, error and reload. */
export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key });
  const [tick, setTick] = useState(0);
  const fn = useRef(load);
  useEffect(() => { fn.current = load; });
  useEffect(() => {
    let live = true;
    fn.current().then(
      (data) => live && setState({ key, data }),
      (e: unknown) => live && setState({ key, error: messageOf(e) }),
    );
    return () => { live = false; };
  }, [key, tick]);
  const fresh = state.key === key;
  return { data: fresh ? state.data : undefined, error: fresh ? (state.error ?? "") : "", reload: () => setTick((t) => t + 1) };
}

/**
 * Draws a fingerprint as twelve spokes around a hub. It makes a changed key
 * jump out at a glance; the digits remain what people should compare.
 */
export function Seal({ fingerprint, size = 44 }: { fingerprint: string; size?: number }) {
  const spokes = fingerprint.split(" ").map((g, i) => {
    const n = Number(g), a = (i / 12) * 2 * Math.PI - Math.PI / 2;
    const from = 8 + (n % 7), to = 15 + (Math.floor(n / 7) % 8), w = 1.6 + (Math.floor(n / 56) % 5) * 0.65;
    const at = (r: number) => `${(24 + r * Math.cos(a)).toFixed(2)} ${(24 + r * Math.sin(a)).toFixed(2)}`;
    return <path key={i} d={`M${at(from)}L${at(to)}`} stroke="currentColor" strokeWidth={w} strokeLinecap="round" />;
  });
  return (
    <svg className="seal" width={size} height={size} viewBox="0 0 48 48" aria-hidden>
      <circle cx="24" cy="24" r="22.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      {spokes}
      <circle className="hub" cx="24" cy="24" r="4" />
    </svg>
  );
}

export function Fingerprint({ value, lined }: { value: string; lined?: boolean }) {
  return (
    <div className={`fingerprint ${lined ? "lined" : ""}`} role="img" aria-label={`Fingerprint ${value}`}>
      {value.split(" ").map((g, i) => <span key={i}>{g}</span>)}
    </div>
  );
}

/** Shows a secret once; the person must say they saved it before moving on. */
export function RecoveryKeyCard({ value, email, onSaved, cta }: { value: string; email: string; onSaved: () => void; cta: string }) {
  const [sure, setSure] = useState(false);
  const save = () => {
    const text = `VaultSpace recovery key\nAccount: ${email}\nCreated: ${new Date().toISOString().slice(0, 10)}\n\n${value}\n\nAnyone with this key can reset the account password. Keep it offline.\n`;
    saveBlob(new Blob([text], { type: "text/plain" }), "vaultspace-recovery-key.txt");
  };
  return (
    <div className="stack">
      <div className="keycard">
        <span className="label">Recovery key for {email}</span>
        <span className="key" data-testid="recovery-key">{value.replaceAll("-", "- ").trim()}</span>
      </div>
      <div className="row"><CopyButton text={value} label="Copy key" /><Button className="small" onClick={save}>Save as text file</Button></div>
      <Notice kind="warn">
        <p>If you forget your password, this key is the only way back in. The server cannot reset your password or read your files, so nobody can help without it.</p>
      </Notice>
      <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /><span>I stored the recovery key somewhere safe, away from this device.</span></label>
      <Button className="primary wide" disabled={!sure} onClick={onSaved}>{cta}</Button>
    </div>
  );
}

export function saveBlob(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

export function formatBytes(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1024; i++; }
  return `${i === 0 || n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

const dayFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export function formatWhen(iso: string): string {
  const d = new Date(iso);
  return new Date().toDateString() === d.toDateString() ? `Today, ${timeFmt.format(d)}` : `${dayFmt.format(d)}, ${timeFmt.format(d)}`;
}

/** Short form for lists: the time today, otherwise the day. */
export function formatDay(iso: string): string {
  const d = new Date(iso), now = new Date(), before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return `Today, ${timeFmt.format(d)}`;
  if (d.toDateString() === before.toDateString()) return `Yesterday, ${timeFmt.format(d)}`;
  return dayFmt.format(d);
}

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function PageHead({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div><h1>{title}</h1>{children && <p>{children}</p>}</div>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

export const newPasswordProblem = (p: string) => (p.length < 10 ? "Use at least 10 characters. A few unrelated words work well." : "");
