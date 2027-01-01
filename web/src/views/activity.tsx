"use client";

import { useMemo, useState } from "react";
import { useVault } from "@/components/session";
import { Button, Dialog, formatWhen, Loading, LoadError, Notice, PageHead, saveBlob, useLoad } from "@/components/ui";
import type { AuditRow } from "@/lib/crypto/audit";

interface Event extends AuditRow {
  at: string; action: string; outcome: string; actor: string; target?: string; ip?: string; detail?: Record<string, string>;
}

const GROUPS = { all: "Everything", access: "Sign-ins", sharing: "Sharing", files: "Files", security: "Security" } as const;
type Group = keyof typeof GROUPS;

function groupOf(a: string): Group {
  if (a.startsWith("auth.") || a.startsWith("device.")) return "access";
  if (a.startsWith("share.") || a.startsWith("link.")) return "sharing";
  if (a.startsWith("account.") || a.startsWith("mfa.") || a.startsWith("keys.")) return "security";
  return "files";
}

/** Turns an event into a sentence. Names are filled in from keys this browser holds; the log itself has none. */
function describe(e: Event, name: (id?: string) => string): string {
  const d = e.detail ?? {}, it = name(e.target);
  const what: Record<string, string> = {
    "account.create": "Account created", "account.password": "Password changed", "account.recovery_key": "Recovery key replaced", "account.recover": "Account recovered with the recovery key",
    "auth.login": d.method === "registration" ? "First sign-in, right after registering" : `Signed in with ${(d.method ?? "").replaceAll("+", " and ").replaceAll("-", " ")}`, "auth.logout": "Signed out", "auth.mfa": `Second step with ${d.method}`, "auth.reauth": "Password check for a security change",
    "device.revoke": "Device signed out", "device.revoke_others": `${d.count} other devices signed out`,
    "mfa.enable": `Second factor added: ${d.method}`, "mfa.disable": `Second factor removed: ${d.method}`, "mfa.recovery_codes": "New recovery codes made",
    "folder.create": `Folder ${it} created`, "file.create": `${it} uploaded`, "version.create": `${it}: version ${d.version} saved`, "version.restore": `${it}: older version restored as version ${d.version}`, "file.read": `${it} downloaded`,
    "item.rename": `${it} renamed`, "item.move": `${it} moved`, "item.trash": `${it} moved to the trash`, "item.restore": `${it} restored`, "item.delete": `${it} deleted for good`,
    "share.grant": `${it} shared with ${d.with} (${d.role})`, "share.revoke": `${it} no longer shared with ${d.with}`, "keys.rotate": `Keys replaced for ${it}${Number(d.items) > 1 ? ` and ${Number(d.items) - 1} more` : ""}`,
    "link.create": `Link to ${it} created`, "link.revoke": `Link to ${it} revoked`, "link.download": `${it} downloaded through a link`, "link.open": `Link password for ${it}`,
  };
  const text = what[e.action] ?? e.action;
  return e.outcome === "failure" ? `Failed: ${text}` : text;
}

const DAYS = 14;
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

function PerDay({ events }: { events: Event[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const days = useMemo(() => {
    const by = new Map<string, { ok: number; failed: number }>();
    for (const e of events) {
      const k = dayKey(new Date(e.at)), v = by.get(k) ?? { ok: 0, failed: 0 };
      if (e.outcome === "failure") v.failed++; else v.ok++;
      by.set(k, v);
    }
    return Array.from({ length: DAYS }, (_, i) => {
      const date = new Date();
      date.setDate(date.getDate() - (DAYS - 1 - i));
      return { date, ...(by.get(dayKey(date)) ?? { ok: 0, failed: 0 }) };
    });
  }, [events]);
  const W = 720, H = 170, L = 34, B = 24, T = 10, slot = (W - L) / DAYS, bar = 24;
  const peak = Math.max(4, ...days.map((d) => d.ok + d.failed));
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 5000, 10000].find((s) => peak / s <= 4) ?? peak;
  const top = Math.ceil(peak / step) * step, y = (v: number) => T + (H - B - T) * (1 - v / top);
  const cap = (x: number, y0: number, y1: number) => { // rounded top, square bottom
    const r = Math.min(4, y1 - y0);
    return `M${x} ${y1}V${y0 + r}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}V${y1}Z`;
  };
  const fmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
  const now = hover === null ? null : days[hover];
  return (
    <figure className="perday" aria-labelledby="perday">
      <figcaption className="row between"><h2 id="perday">Last {DAYS} days</h2><span className="legend"><span><i />Succeeded</span><span className="failed"><i />Failed</span></span></figcaption>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Events per day">
        {Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((v) => (
          <g key={v}><line className={v === 0 ? "axis" : "grid"} x1={L} x2={W} y1={y(v)} y2={y(v)} /><text x={L - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>
        ))}
        {days.map((d, i) => {
          const x = L + slot * i + (slot - bar) / 2, okTop = y(d.ok), label = fmt.format(d.date);
          return (
            <g key={i} className="day" tabIndex={0} role="img" aria-label={`${label}: ${d.ok} succeeded, ${d.failed} failed`} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
              <rect className="hit" x={L + slot * i} y={T} width={slot} height={H - B - T} />
              {d.ok > 0 && (d.failed > 0 ? <rect className="ok" x={x} y={okTop} width={bar} height={y(0) - okTop} /> : <path className="ok" d={cap(x, okTop, y(0))} />)}
              {d.failed > 0 && <path className="failed" d={cap(x, y(d.ok + d.failed), okTop - (d.ok > 0 ? 2 : 0))} />}
              {(DAYS - 1 - i) % 2 === 0 && <text x={x + bar / 2} y={H - 6} textAnchor="middle">{label}</text>}
            </g>
          );
        })}
      </svg>
      <p className="small soft" aria-hidden>{now ? `${fmt.format(now.date)}: ${now.ok} succeeded, ${now.failed} failed` : "Point at a day for its numbers. The table below lists every event."}</p>
    </figure>
  );
}

const PAGE = 50;

export function Activity() {
  const vault = useVault();
  const [group, setGroup] = useState<Group>("all");
  const [shown, setShown] = useState(PAGE);
  const [detail, setDetail] = useState<Event | null>(null);
  const { data, error, reload } = useLoad(async () => {
    const log = await vault.audit();
    const events = log.rows.map((r) => ({ ...r, ...(JSON.parse(r.payload) as Omit<Event, keyof AuditRow>), seq: r.seq })).reverse();
    // Deleted items can no longer be named; asking once per id is enough.
    await Promise.all([...new Set(events.slice(0, 200).map((e) => e.target).filter((t): t is string => !!t))].map((t) => vault.resolveName(t)));
    return { ...log, events };
  }, "audit");
  const name = (id?: string) => (id && vault.knownName(id)) || "an item you can no longer open";

  const save = () => {
    const cell = (v: string | number) => `"${String(v).replaceAll('"', '""')}"`;
    // A leading = + - @ would run as a formula in a spreadsheet, so such cells get an apostrophe.
    const safe = (v: string) => (/^[=+\-@]/.test(v) ? `'${v}` : v);
    const rows = data!.events.map((e) => [e.seq, e.at, safe(describe(e, name)), e.outcome, e.actor, e.ip ?? "", e.hash].map(cell).join(","));
    saveBlob(new Blob([["Number,Time,Event,Outcome,By,From,Hash", ...rows].join("\r\n") + "\r\n"], { type: "text/csv" }), "vaultspace-activity.csv");
  };
  const head = <PageHead title="Activity" actions={data && <Button onClick={save}>Save as CSV</Button>}>Each event includes a hash of the one before it. This page recomputes the whole chain and compares it with what this browser saw last time.</PageHead>;
  if (error) return <>{head}<LoadError error={error} retry={reload} /></>;
  if (!data) return <>{head}<Loading what="Checking the log" /></>;
  const list = data.events.filter((e) => group === "all" || groupOf(e.action) === group);
  const week = data.events.filter((e) => Date.now() - Date.parse(e.at) < 7 * 86_400_000);
  const figures: [string, number][] = [
    ["Failed attempts, 7 days", week.filter((e) => e.outcome === "failure").length],
    ["Sign-ins, 7 days", week.filter((e) => e.action === "auth.login" && e.outcome === "success").length],
    ["Shares changed, 7 days", week.filter((e) => groupOf(e.action) === "sharing" && !["link.download", "link.open"].includes(e.action)).length],
    ["Downloads, 7 days", week.filter((e) => e.action === "file.read" || e.action === "link.download").length],
  ];
  return (
    <>
      {head}
      <Notice kind="good">
        <p><strong>The log is intact.</strong> {data.head.seq} events verified{data.previous ? `, including all ${data.previous.seq} this browser had already seen` : ". This is the first check from this browser, so there is nothing earlier to compare with"}.</p>
        <p className="hash">Newest hash {data.head.hash}</p>
      </Notice>
      <dl className="figures num">{figures.map(([label, n]) => <div key={label}><dd>{n}</dd><dt>{label}</dt></div>)}</dl>
      <PerDay events={data.events} />
      <fieldset className="segments" aria-label="Show">
        {(Object.keys(GROUPS) as Group[]).map((g) => <label key={g}><input type="radio" name="group" checked={group === g} onChange={() => { setGroup(g); setShown(PAGE); }} />{GROUPS[g]}</label>)}
      </fieldset>
      <section aria-label="Events">
        {list.length === 0 ? <div className="empty"><p>No events of this kind yet.</p></div> : (
          <table className="list">
            <thead><tr><th scope="col">Event</th><th scope="col">By</th><th scope="col">From</th><th scope="col">When</th><th scope="col"><span className="sr">Details</span></th></tr></thead>
            <tbody>
              {list.slice(0, shown).map((e) => (
                <tr key={e.seq}>
                  <td><span className="tags">{e.outcome === "failure" && <span className="tag bad">Failed</span>}<span className="wrap">{describe(e, name).replace(/^Failed: /, "")}</span></span></td>
                  <td className="meta">{e.actor.startsWith("link:") ? "Someone with the link" : e.actor === vault.me.email ? "You" : e.actor}</td>
                  <td className="meta mono">{e.ip}</td>
                  <td className="when meta">{formatWhen(e.at)}</td>
                  <td className="act"><Button className="small plain" aria-label={`Details of event ${e.seq}`} onClick={() => setDetail(e)}>#{e.seq}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {list.length > shown && <div className="row"><Button onClick={() => setShown(shown + PAGE)}>Show older events</Button></div>}
      {detail && (
        <Dialog title={`Event ${detail.seq}`} onClose={() => setDetail(null)}>
          <p>{describe(detail, name)}</p>
          <div className="stack close"><h3>Recorded text</h3><p className="hash">{detail.payload}</p></div>
          <div className="stack close"><h3>Previous hash</h3><p className="hash">{detail.prevHash}</p></div>
          <div className="stack close"><h3>Hash of both</h3><p className="hash">{detail.hash}</p></div>
        </Dialog>
      )}
    </>
  );
}
