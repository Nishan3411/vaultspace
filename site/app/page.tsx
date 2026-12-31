import Link from "next/link";
import { Leaves } from "~/components/leaves";
import { Lock } from "~/components/lock";
import { BASE, REPO } from "~/components/repo";
import { Split, type Row } from "~/components/split";
import { Story } from "~/components/story";
import { Who } from "~/components/who";
import stored from "~/data/stored.json";

const DOES: [string, string][] = [
  ["Files", "a list or a grid, with folders, drag and drop, selection, shortcuts and undo"],
  ["See as the server", "one switch that shows any folder the way it is stored"],
  ["Previews", "pictures, PDF, text, tables, sound and video, opened in memory"],
  ["Versions", "every earlier state, compared line by line, and restored"],
  ["Sharing", "with people whose fingerprint you compare, or with a link that ends"],
  ["Uploads", "that survive a lost connection, a reload and a change of device"],
  ["Activity", "a log whose chain your browser checks on every visit"],
  ["Recovery", "a key made on your device. Without it and the password, the files are gone"],
];

export default function Home() {
  return (
    <>
      <Story />
      <Lock />
      <section className="both" id="both" aria-labelledby="both-h">
        <header><h2 id="both-h">One folder, seen twice.</h2><p className="lede">Turn it round. The front is what your keys show you. The back is what a real server had on its disk for the same files.</p></header>
        <Split rows={stored as Row[]} />
      </section>
      <Who />
      <section className="app-site" id="app" aria-labelledby="app-h">
        <header><h2 id="app-h">A file manager, not a compromise.</h2><p className="lede">Search never leaves your browser, and nothing has to be installed on it.</p></header>
        <Leaves><picture><source media="(width < 640px)" srcSet={`${BASE}/app-phone.webp`} width={780} height={1688} /><img src={`${BASE}/app.webp`} width={1600} height={1000} loading="lazy" alt="The file manager of VaultSpace. On a large screen: a folder of pictures in a grid, with a panel that shows who can open one of them and which encrypted name the server holds for it. On a phone: a list of files and folders." /></picture></Leaves>
        <dl>{DOES.map(([name, what]) => <div key={name}><dt>{name}</dt><dd>{what}</dd></div>)}</dl>
      </section>
      <section className="run-site" id="run" aria-labelledby="run-h">
        <header><h2 id="run-h">Put it on your own machine.</h2></header>
        <div className="run-body">
          <pre tabIndex={0} aria-label="Commands to build and start VaultSpace">{`git clone ${REPO}.git
cd vaultspace
make build
./bin/vaultspace`}</pre>
          <div>
            <p>One program with the interface inside, and one folder with its data. It needs Go and Node to build, and nothing else to run.</p>
            <p>It has had no independent security review. Try it with files you could afford to lose.</p>
            <p className="after"><Link className="btn primary" href="/docs/">Install it</Link><a className="btn plain" href={`${REPO}/blob/main/README.md#limitations`}>All known limits</a></p>
          </div>
        </div>
      </section>
    </>
  );
}
