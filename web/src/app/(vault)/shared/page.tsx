"use client";

import { Users } from "lucide-react";
import { ItemTable } from "@/components/items";
import { useVault } from "@/components/session";
import { Empty, Loading, LoadError, useLoad } from "@/components/ui";

export default function SharedPage() {
  const vault = useVault();
  const { data, error, reload } = useLoad(() => vault.shared(), "shared");
  return (
    <>
      <div className="page-head"><div><h1>Shared with you</h1><p>Each item came with a key sealed to you and signed by its owner. Both are checked before it is shown.</p></div></div>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <Loading what="Opening shared items" /> : (
        <section className="sheet" aria-label="Shared items">
          {data.length ? <ItemTable items={data} reload={reload} shared /> : <Empty icon={<Users size={36} aria-hidden />} title="Nothing has been shared with you"><p>When someone shares a file or folder with {vault.me.email}, it shows up here.</p></Empty>}
        </section>
      )}
    </>
  );
}
