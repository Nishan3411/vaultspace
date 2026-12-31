import type { Metadata } from "next";
import { Mark } from "@/components/mark";
import { REPO } from "~/components/repo";

export const metadata: Metadata = { title: "How it is locked", description: "Which key opens which, what the server learns, what an attacker can still do, and what the locking costs." };

const CHAIN: [string, string, string][] = [
  ["Your password", "in your head", "is stretched with Argon2id: 3 passes over 64 MiB. One half of the result signs you in, the other half opens the next key."],
  ["Account key", "stored locked, twice", "once under your password and once under your recovery key. Changing the password locks it again and touches no file."],
  ["Folder keys", "stored locked", "each under the key of the folder above. Sharing a folder means locking its key for one more person."],
  ["File key", "stored locked", "under its folder. It opens the name and the keys of all versions."],
  ["Content key", "stored locked", "new for every version. It seals the pieces and their type, date and size."],
];
const PRIMITIVES: [string, string][] = [
  ["Pieces, names, keys", "XChaCha20-Poly1305, in pieces of 1 MiB"], ["Signatures on versions and shares", "Ed25519"], ["Sharing with a person", "X25519 sealed boxes"],
  ["Password", "Argon2id, 3 passes, 64 MiB"], ["Library", "libsodium 0.9.0 as WebAssembly, pinned"],
];
const COST: [string, string, number][] = [["Encrypt in memory", "429 to 430 MiB/s", 430], ["Decrypt in memory", "655 to 657 MiB/s", 656], ["Encrypt, upload, commit", "224 to 226 MiB/s", 225], ["Download, verify, decrypt", "325 to 331 MiB/s", 328]];

export default function Security() {
  return (
    <article className="page">
      <header><h1>How it is locked</h1><p className="lede">This project has had no independent review. Its tests show that specific attacks fail. They do not show that no attack works.</p></header>
      <section>
        <h2>Which key opens which</h2>
        <div>
          <ol className="chain">{CHAIN.map(([name, where, what]) => <li key={name}><Mark size={34} /><div><h3>{name}</h3><p className="where">{where}</p><p>{what}</p></div></li>)}</ol>
          <p>The top of this chain exists in clear only in the memory of an open tab. A reload, the Lock button, or 15 minutes without a click removes it.</p>
        </div>
      </section>
      <section>
        <h2>What it is made of</h2>
        <div><dl className="pairs">{PRIMITIVES.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl></div>
      </section>
      <section>
        <h2>What the server learns</h2>
        <div>
          <ul className="plain-list">
            <li>e-mail addresses, sign-in times, network addresses and browser names</li>
            <li>who shares what with whom, and whether they may edit</li>
            <li>the shape of the folder tree, without its names</li>
            <li>the size of every file, how many versions it has, and when it changed</li>
            <li>when a file is downloaded, and by whom</li>
          </ul>
          <p>What you search for stays in the browser, because the whole list of names is decrypted and searched there.</p>
        </div>
      </section>
      <section>
        <h2>What it notices</h2>
        <div>
          <p>A changed bit, a swapped or repeated piece, a missing end, a forged version, two exchanged names, a rewritten activity log, weak settings for the password: the client refuses each of these, and each has a test with a server that does it.</p>
          <p>In a scratch copy, 30 security checks were removed or weakened one at a time to see whether the tests notice. At first, 11 changes went unnoticed. Seven were gaps in the tests and are closed. The other four are implied by a neighbouring check.</p>
        </div>
      </section>
      <section>
        <h2>What it cannot stop</h2>
        <div>
          <p><strong>A server that changes the app.</strong> The browser loads the locking code from the server it should distrust. A hostile server could send one person, once, a page that passes the password on. Fixing that needs a client that arrives another way, such as a signed desktop app. There is none yet.</p>
          <p><strong>A server that withholds.</strong> It can refuse to answer, delete everything, or leave an item out of a list.</p>
          <p><strong>A first contact nobody checks.</strong> If two people never compare fingerprints, the server could hand out a key of its own. The app says so when you share.</p>
          <p><strong>What somebody already has.</strong> Taking access away replaces the keys, but it cannot take back a downloaded file.</p>
        </div>
      </section>
      <section>
        <h2>What locking costs</h2>
        <div>
          <div className="cost">{COST.map(([a, b, n]) => <div key={a}><span>{a}</span><i style={{ width: `${(n / 660) * 100}%` }} /><b className="num">{b}</b></div>)}</div>
          <p>Measured on 30 December 2026 on an Apple M5, with files of 64 MiB, client and server on the same machine, in Node instead of a browser. Medians of five runs, over three runs of the benchmark. Stretching a password takes 77 to 78 ms.</p>
        </div>
      </section>
      <section>
        <h2>In full</h2>
        <div><p>The <a href={`${REPO}/blob/main/docs/THREAT_MODEL.md`}>threat model</a> goes through every attacker, and the <a href={`${REPO}/blob/main/docs/ARCHITECTURE.md`}>architecture notes</a> describe the file format byte by byte.</p></div>
      </section>
    </article>
  );
}
