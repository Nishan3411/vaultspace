"use client";

import { ArrowLeft, ChevronLeft, ChevronRight, Download, PanelRight, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useActions } from "@/components/actions";
import { DetailsOf, Side } from "@/components/details";
import { folderLink, useDrive } from "@/components/drive";
import { Menu } from "@/components/menu";
import { Preview } from "@/components/preview";
import { useVault } from "@/components/session";
import { Button, count, LoadError, Loading, useLoad } from "@/components/ui";
import { setPrefs, usePrefs } from "@/lib/prefs";

/** One file, large, with the way to its neighbours in the folder. */
export function View() {
  const vault = useVault();
  const drive = useDrive();
  const router = useRouter();
  const id = useSearchParams().get("f") ?? "";
  const { details } = usePrefs();
  const [checked, setChecked] = useState(0);
  const { data, error, reload } = useLoad(async () => {
    const { item, path } = await vault.load(id);
    const up = path.at(-2);
    const files = up ? (await vault.list(up.id)).filter((i) => i.kind === "file" && !i.problem) : [item];
    return { item, up, files };
  }, id);
  const again = useRef(reload);
  useEffect(() => { again.current = reload; });
  useEffect(() => { if (drive.tick) again.current(); }, [drive.tick]);
  useEffect(() => { setChecked(0); }, [id]);
  const back = data?.up ? folderLink(data.up.id, vault.rootId) : "/shared";
  const actions = useActions({ onDetails: () => setPrefs({ details: true }), onGone: () => router.push(back) });
  const at = data ? data.files.findIndex((f) => f.id === id) : -1, before = data?.files[at - 1], after = data?.files[at + 1];
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest?.("input, textarea, select, dialog, [role=menu], [role=separator], audio, video, .pv-picture[data-zoom]")) return;
      if (e.key === "ArrowLeft" && before) router.replace(`/view?f=${before.id}`);
      else if (e.key === "ArrowRight" && after) router.replace(`/view?f=${after.id}`);
      else if (e.key === "Escape") router.push(back);
      else if (e.key.toLowerCase() === "i") setPrefs({ details: !details });
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, [before, after, back, router, details]);

  if (error) return <><h1 className="sr">Preview</h1><LoadError error={error} retry={reload} /></>;
  if (!data) return <Loading what="Opening file" />;
  const { item, files } = data;
  return (
    <div className="split viewer" data-side={details || undefined}>
      <div className="viewer-main">
        <header className="viewer-head">
          <Link className="icon-btn" href={back} aria-label={`Back to ${data.up?.name ?? "Shared with me"}`}><ArrowLeft size={19} /></Link>
          <div className="grow"><h1 className="wrap">{item.name}</h1></div>
          <span className="viewer-ok" role="status">{checked > 0 && <><ShieldCheck size={16} aria-hidden />{count(checked, "chunk")} checked</>}</span>
          {files.length > 1 && (
            <span className="row tight viewer-step">
              <button type="button" className="icon-btn" aria-label="Previous file" disabled={!before} onClick={() => router.replace(`/view?f=${before!.id}`)}><ChevronLeft size={19} /></button>
              <span className="num small soft">{at + 1} of {files.length}</span>
              <button type="button" className="icon-btn" aria-label="Next file" disabled={!after} onClick={() => router.replace(`/view?f=${after!.id}`)}><ChevronRight size={19} /></button>
            </span>
          )}
          <Button icon={<Download size={16} />} onClick={() => actions.save([item])}>Download</Button>
          <Menu label={`Actions for ${item.name}`} items={() => actions.menuFor([item], { here: true, top: !data.up })} />
          <button type="button" className="icon-btn side-switch" aria-label="Details" aria-pressed={details} onClick={() => setPrefs({ details: !details })}><PanelRight size={17} /></button>
        </header>
        <div className="viewer-body"><Preview key={`${item.id}:${item.version}`} item={item} onReady={setChecked} onDownload={() => actions.save([item])} /></div>
      </div>
      {details && <Side label="Details" onClose={() => setPrefs({ details: false })}><DetailsOf key={item.id} item={item} onShare={actions.share} plain /></Side>}
      {actions.parts}
    </div>
  );
}
