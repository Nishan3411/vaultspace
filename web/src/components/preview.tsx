"use client";

import { Download, EyeOff, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { extOf, safeType, viewerOf, type Viewer } from "@/lib/kinds";
import { parseTable } from "@/lib/text";
import { keepThumb } from "@/lib/thumbs";
import type { Item } from "@/lib/vault";
import { useVault } from "./session";
import { messageOf } from "./toast";
import { Button, count, formatBytes, Notice } from "./ui";

/** Larger files wait for a click: a preview downloads and decrypts all of the file. */
const AUTO = 25e6;
const TEXT_MAX = 400_000;

type Got = { url: string; text?: string; blob: Blob };

/**
 * Shows a file inside the page. Nothing appears before the last chunk has
 * passed every check, and what appears is limited to kinds that cannot run
 * anything: pictures as <img>, text as text, PDF pages painted on a canvas.
 */
export function Preview({ item, onReady, onDownload }: { item: Item; onReady?: (chunks: number) => void; onDownload: () => void }) {
  const vault = useVault();
  const how = viewerOf(item);
  const [go, setGo] = useState(item.size <= AUTO);
  const [at, setAt] = useState<[number, number]>([0, item.sealed.chunks]);
  const [got, setGot] = useState<Got | null>(null);
  const [error, setError] = useState("");
  const ready = useRef(onReady);
  useEffect(() => { ready.current = onReady; });

  useEffect(() => {
    if (!how || !go) return;
    const stop = new AbortController();
    let url = "";
    void (async () => {
      try {
        const f = await vault.download(item.id, undefined, (a, b) => setAt([a, b]), stop.signal);
        const blob = new Blob([f.blob], { type: safeType(how, item.name) });
        url = URL.createObjectURL(blob);
        const text = how === "text" || how === "markdown" || how === "csv" ? await blob.slice(0, TEXT_MAX).text() : undefined;
        if (stop.signal.aborted) return;
        if (how === "image") void keepThumb(item.id, item.version, blob);
        setGot({ url, text, blob });
        ready.current?.(item.sealed.chunks);
      } catch (e) {
        if (!stop.signal.aborted) setError(messageOf(e));
      }
    })();
    return () => { stop.abort(); if (url) URL.revokeObjectURL(url); };
  }, [vault, item.id, item.version, item.name, item.sealed.chunks, how, go]);

  if (error) return <div className="pv-wait"><Notice kind="bad"><p>{error}</p><p>Nothing is shown, because a file that fails a check may have been altered.</p></Notice></div>;
  if (!how || !go) {
    return (
      <div className="pv-wait">
        <EyeOff size={30} aria-hidden />
        <h2>{how ? `${formatBytes(item.size)} to decrypt first` : "No preview for this kind of file"}</h2>
        <p className="soft">{how ? "A preview has to download, check and decrypt the whole file in this tab." : `VaultSpace shows pictures, PDF, text, tables, sound and video. ${extOf(item.name) ? `.${extOf(item.name)} files` : "Others"} open in their own program after the download.`}</p>
        <div className="row">{how && <Button className="primary" onClick={() => setGo(true)}>Open preview</Button>}<Button icon={<Download size={17} />} onClick={onDownload}>Download</Button></div>
      </div>
    );
  }
  if (!got) {
    return (
      <div className="pv-wait" role="status">
        <progress className="meter" value={at[0]} max={at[1]} aria-label="Decrypting" />
        <p className="num">Checking and decrypting, {at[0]} of {count(at[1], "chunk")}</p>
      </div>
    );
  }
  return <Show how={how} got={got} name={item.name} size={item.size} />;
}

function Show({ how, got, name, size }: { how: Viewer; got: Got; name: string; size: number }) {
  if (how === "image") return <Picture url={got.url} name={name} />;
  if (how === "audio") return <div className="pv-wait"><audio controls src={got.url} aria-label={name} /></div>;
  if (how === "video") return <video className="pv-video" controls src={got.url} aria-label={name} />;
  if (how === "pdf") return <Pdf blob={got.blob} name={name} />;
  const cut = size > TEXT_MAX && <p className="pv-note">Only the first {formatBytes(TEXT_MAX)} are shown.</p>;
  if (how === "csv") {
    const { rows, more } = parseTable(got.text!, extOf(name) === "tsv" ? "\t" : ",");
    const [head = [], ...body] = rows, numeric = head.map((_, i) => body.length > 0 && body.every((r) => !r[i] || /^-?[\d.,\s%€$£₹]+$/.test(r[i])));
    return (
      <div className="pv-sheet" tabIndex={0} role="region" aria-label={`Table ${name}`}>
        <table><thead><tr><th scope="col"><span className="sr">Row</span></th>{head.map((h, i) => <th key={i} scope="col" className={numeric[i] ? "num" : undefined}>{h}</th>)}</tr></thead>
          <tbody>{body.map((r, n) => <tr key={n}><th scope="row">{n + 2}</th>{head.map((_, i) => <td key={i} className={numeric[i] ? "num" : undefined}>{r[i]}</td>)}</tr>)}</tbody></table>
        {(more || cut) && <p className="pv-note">Only the first {rows.length} rows are shown.</p>}
      </div>
    );
  }
  if (how === "markdown") return <article className="pv-page">{markdown(got.text!)}{cut}</article>;
  const lines = got.text!.split(/\r?\n/);
  return (
    <div className="pv-code" tabIndex={0} role="region" aria-label={`Text of ${name}`}>
      <pre>{lines.slice(0, 5000).map((l, i) => <span key={i}><i aria-hidden>{i + 1}</i>{l}{"\n"}</span>)}</pre>
      {lines.length > 5000 ? <p className="pv-note">Only the first 5,000 lines are shown.</p> : cut}
    </div>
  );
}

function Picture({ url, name }: { url: string; name: string }) {
  const [zoom, setZoom] = useState(0); // 0 fits the window
  const [real, setReal] = useState<[number, number]>([0, 0]);
  const step = (d: number) => setZoom((z) => Math.max(0, Math.min(4, z === 0 ? (d > 0 ? 1 : 0) : z + d < 0.5 ? 0 : z + d)));
  return (
    <>
      <div className="pv-picture" data-zoom={zoom || undefined} tabIndex={0} role="region" aria-label={`Picture ${name}`}>
        <img src={url} alt={name} onLoad={(e) => setReal([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])} style={zoom ? { width: real[0] * zoom } : undefined} onDoubleClick={() => setZoom(zoom ? 0 : 1)} />
      </div>
      <div className="pv-tools">
        <button type="button" className="icon-btn" aria-label="Zoom out" disabled={!zoom} onClick={() => step(-0.5)}><ZoomOut size={18} /></button>
        <span className="num">{zoom ? `${zoom * 100} %` : "Fit"}</span>
        <button type="button" className="icon-btn" aria-label="Zoom in" disabled={zoom >= 4} onClick={() => step(0.5)}><ZoomIn size={18} /></button>
        <span className="soft num">{real[0]} × {real[1]}</span>
      </div>
    </>
  );
}

/** PDF pages painted by pdf.js. Scripts and forms inside the file stay dead: only pictures of pages come out. */
function Pdf({ blob, name }: { blob: Blob; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true, close = () => {};
    void (async () => {
      try {
        const pdf = await import("pdfjs-dist");
        pdf.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
        const task = pdf.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), enableXfa: false, disableAutoFetch: true });
        const doc = await task.promise;
        close = () => void task.destroy();
        if (!live) return close();
        setPages(doc.numPages);
        await new Promise((r) => requestAnimationFrame(r));
        const paint = async (c: HTMLCanvasElement) => {
          const page = await doc.getPage(Number(c.dataset.page)), one = page.getViewport({ scale: 1 }), k = Math.min(devicePixelRatio, 2);
          const view = page.getViewport({ scale: (c.parentElement!.clientWidth / one.width) * k });
          c.width = view.width; c.height = view.height;
          await page.render({ canvas: c, viewport: view }).promise;
          c.dataset.done = "true";
        };
        const look = new IntersectionObserver((l) => { for (const e of l) if (e.isIntersecting) { look.unobserve(e.target); void paint(e.target as HTMLCanvasElement).catch((x: unknown) => { if (live) setError(messageOf(x)); }); } }, { rootMargin: "600px" });
        const first = (await doc.getPage(1)).getViewport({ scale: 1 });
        for (const c of box.current?.querySelectorAll("canvas") ?? []) { c.style.aspectRatio = `${first.width} / ${first.height}`; look.observe(c); }
        const end = close;
        close = () => { look.disconnect(); end(); };
      } catch (e) {
        if (live) setError(messageOf(e));
      }
    })();
    return () => { live = false; close(); };
  }, [blob]);
  if (error) return <div className="pv-wait"><Notice kind="bad"><p>This PDF cannot be shown: {error}</p></Notice></div>;
  return (
    <div className="pv-pdf" ref={box} tabIndex={0} role="region" aria-label={`Pages of ${name}`}>
      {Array.from({ length: pages }, (_, i) => <figure key={i}><canvas data-page={i + 1} role="img" aria-label={`Page ${i + 1} of ${pages}`} /><figcaption>{i + 1} / {pages}</figcaption></figure>)}
    </div>
  );
}

/** Enough Markdown for notes: headings, lists, quotes, code, emphasis. Links are shown, not followed. */
function markdown(text: string): ReactNode[] {
  const inline = (s: string): ReactNode[] => s.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|\[[^\]]+\]\([^)]+\))/).map((p, i) => {
    if (p.startsWith("**") && p.length > 4) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (p.startsWith("`") && p.length > 2) return <code key={i}>{p.slice(1, -1)}</code>;
    if (p.startsWith("*") && p.length > 2) return <em key={i}>{p.slice(1, -1)}</em>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(p);
    return link ? <span key={i} title={link[2]}>{link[1]} <span className="soft">({link[2]})</span></span> : p;
  });
  const out: ReactNode[] = [], lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], h = /^(#{1,4})\s+(.*)/.exec(l), take = (re: RegExp) => { const got: string[] = []; while (i < lines.length && re.test(lines[i])) got.push(lines[i++].replace(re, "")); i--; return got; };
    if (!l.trim()) continue;
    if (h) { const T = (["h2", "h3", "h4", "h5"] as const)[h[1].length - 1]; out.push(<T key={i}>{inline(h[2])}</T>); }
    else if (/^```/.test(l)) { const code: string[] = []; while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]); out.push(<pre key={i}>{code.join("\n")}</pre>); }
    else if (/^\s*[-*]\s+/.test(l)) out.push(<ul key={i}>{take(/^\s*[-*]\s+/).map((x, k) => <li key={k}>{inline(x)}</li>)}</ul>);
    else if (/^\s*\d+[.)]\s+/.test(l)) out.push(<ol key={i}>{take(/^\s*\d+[.)]\s+/).map((x, k) => <li key={k}>{inline(x)}</li>)}</ol>);
    else if (/^>\s?/.test(l)) out.push(<blockquote key={i}>{inline(take(/^>\s?/).join(" "))}</blockquote>);
    else if (/^(-{3,}|\*{3,})$/.test(l.trim())) out.push(<hr key={i} />);
    else { const p = [l]; while (i + 1 < lines.length && lines[i + 1].trim() && !/^(#|```|\s*[-*]\s|\s*\d+[.)]\s|>)/.test(lines[i + 1])) p.push(lines[++i]); out.push(<p key={i}>{inline(p.join(" "))}</p>); }
  }
  return out;
}
