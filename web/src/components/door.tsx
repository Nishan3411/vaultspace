import type { ReactNode } from "react";

/** Two-part entry layout: what is going on, and what to do. */
export function Door({ title, text, extra, children }: { title: string; text: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <main className="door">
      <section className="door-side">
        {/* A plain anchor: a full load also clears anything left in memory. */}
        <a className="brand" href="/"><img src="/icon.svg" alt="" />VaultSpace</a>
        <div className="stack">
          <h1>{title}</h1>
          <p>{text}</p>
          {extra}
        </div>
        <p className="small fine">A portfolio project without an independent security review. Do not store real confidential files in it yet.</p>
      </section>
      <section className="door-main">{children}</section>
    </main>
  );
}
