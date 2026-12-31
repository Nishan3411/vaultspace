import type { ReactNode } from "react";
import { Doorway } from "./doorway";
import { Mark } from "./mark";

/** Entry pages: the closed door on one side, what to do on the other. The works move while keys are derived. */
export function Door({ title, text, extra, busy, children }: { title: string; text: string; extra?: ReactNode; busy?: boolean; children: ReactNode }) {
  return (
    <main className="door" data-busy={busy || undefined}>
      <section className="door-side">
        {/* A plain anchor: a full load also clears anything left in memory. */}
        <a className="wordmark" href="/"><Mark size={26} />VaultSpace</a>
        <Doorway busy={!!busy} />
        <div className="door-words"><h1>{title}</h1><p>{text}</p>{extra}</div>
      </section>
      <section className="door-main">
        {children}
        <p className="small soft fine">A portfolio project without an independent security review. Do not store real confidential files in it yet.</p>
      </section>
    </main>
  );
}
