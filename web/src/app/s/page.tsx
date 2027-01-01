"use client";

import { Download, FileLock2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Door } from "@/components/door";
import { messageOf } from "@/components/toast";
import { Button, Field, formatBytes, Loading, Notice, saveBlob, useAction } from "@/components/ui";
import { Api } from "@/lib/api";
import { ReceivedLink } from "@/lib/vault";

const api = new Api();

export default function SharedLinkPage() {
  const [fragment, setFragment] = useState<string | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [link, setLink] = useState<ReceivedLink | null>(null);
  const [broken, setBroken] = useState("");
  const [password, setPassword] = useState("");
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();

  useEffect(() => {
    const load = async () => {
      const f = location.hash;
      setLink(null); setBroken(""); setSaved(false); setNeedsPassword(false); setFragment(f);
      try {
        const info = await ReceivedLink.info(api, f);
        if (info.needsPassword) setNeedsPassword(true);
        else setLink(await ReceivedLink.open(api, f));
      } catch (e) {
        setBroken(messageOf(e));
      }
    };
    void load();
    addEventListener("hashchange", load);
    return () => removeEventListener("hashchange", load);
  }, []);

  const get = () => run(async () => {
    try {
      const blob = await link!.download((a, b) => setProgress([a, b]));
      saveBlob(blob, link!.payload.name);
      setSaved(true);
    } finally {
      setProgress(null);
    }
  });

  return (
    <Door busy={busy} title="Someone shared a file with you" text="The key is in the part of the address after the # sign, which browsers do not send. This page decrypts and checks the file here.">
      <div className="door-form">
        {broken ? (
          <><h2>This link does not work</h2><Notice kind="bad"><p>{broken}</p></Notice></>
        ) : link ? (
          <>
            <div className="person">
              <FileLock2 size={40} aria-hidden />
              <div className="grow">
                <h2 data-testid="shared-name">{link.payload.name}</h2>
                <p className="soft">{formatBytes(link.payload.meta.size)}, from {link.payload.sharedBy}</p>
              </div>
            </div>
            <Notice kind="warn"><p>The sender’s address is what the sender’s account says. Only open files you expected to get.</p></Notice>
            {progress && <progress className="meter" value={progress[0]} max={progress[1]} aria-label="Download progress" />}
            {saved && <Notice kind="good"><p>Decrypted and checked against the sender’s manifest. Look in your downloads.</p></Notice>}
            {error && <Notice kind="bad"><p>{error}</p></Notice>}
            <Button className="primary wide" icon={<Download size={18} />} busy={busy} onClick={() => void get()}>{saved ? "Download again" : "Decrypt and download"}</Button>
            {link.downloadsLeft !== null && <p className="soft small">This link had {link.downloadsLeft} {link.downloadsLeft === 1 ? "download" : "downloads"} left when you opened it.</p>}
          </>
        ) : needsPassword ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => setLink(await ReceivedLink.open(api, fragment!, password))); }}>
            <h2>This link has a password</h2>
            <Field label="Link password" type="password" autoComplete="off" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} hint="Ask the sender if you do not have it." />
            {error && <Notice kind="bad"><p>{error}</p></Notice>}
            <Button type="submit" className="primary wide" busy={busy}>Open</Button>
          </form>
        ) : <Loading what="Opening the link" />}
      </div>
    </Door>
  );
}
