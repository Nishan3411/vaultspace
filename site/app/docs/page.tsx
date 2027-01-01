import type { Metadata } from "next";
import Link from "next/link";
import { REPO } from "~/components/repo";

export const metadata: Metadata = { title: "Install", description: "Build VaultSpace, start it, put it behind HTTPS, back it up." };
const SET: [string, string][] = [
  ["VAULTSPACE_PUBLIC_ORIGIN", "The exact address people type. Passkeys, cookies and share links depend on it."], ["VAULTSPACE_ADDR", "Where it listens. Only this machine, unless you change it."],
  ["VAULTSPACE_DATA_DIR", "The folder with the database and the locked pieces."], ["VAULTSPACE_TRUST_PROXY", "Set to true only when every request comes through your proxy."],
];

export default function Docs() {
  return (
    <article className="page">
      <header><h1>Install</h1><p className="lede">You need Go 1.27, Node 26 and make. It takes one command to build and one to start.</p></header>
      <section>
        <h2>On your machine</h2>
        <div>
          <pre tabIndex={0} aria-label="Commands to build and start">{`git clone ${REPO}.git
cd vaultspace
make build
./bin/vaultspace`}</pre>
          <p>Open <code>http://localhost:7350</code> and create an account. Use <code>localhost</code> and not <code>127.0.0.1</code>, because passkeys are tied to the name.</p>
          <p>Write down the recovery key you are shown. Without it, a forgotten password means lost files.</p>
        </div>
      </section>
      <section>
        <h2>With made-up files</h2>
        <div>
          <pre tabIndex={0} aria-label="Command for a sample vault">{`cd web && npm run demo`}</pre>
          <p>This starts a second, disposable server with three people, folders, shares, links and versions, and prints how to sign in. It deletes everything when you stop it.</p>
        </div>
      </section>
      <section>
        <h2>In a container</h2>
        <div>
          <pre tabIndex={0} aria-label="Commands for a container">{`cp .env.example .env
docker compose up --build -d`}</pre>
          <p>Built and run on linux/arm64. It has not been tried on linux/amd64.</p>
        </div>
      </section>
      <section>
        <h2>For other people</h2>
        <div>
          <p>Browsers allow this kind of cryptography only over HTTPS or on localhost. Put a proxy such as Caddy or nginx in front, and set these:</p>
          <dl className="pairs mono-pairs">{SET.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
          <p>The <a href={`${REPO}/blob/main/docs/DEPLOYMENT.md`}>deployment guide</a> has examples for both proxies. Those have not been run as part of this project.</p>
        </div>
      </section>
      <section>
        <h2>Back it up</h2>
        <div>
          <pre tabIndex={0} aria-label="Commands to back up and verify">{`./bin/vaultspace backup /backups/today
VAULTSPACE_DATA_DIR=/backups/today ./bin/vaultspace verify`}</pre>
          <p>A backup holds no key that opens files. It does hold e-mail addresses, sizes, times and password hashes, so keep it as carefully as the original. <code>verify</code> compares every stored piece with its checksum.</p>
        </div>
      </section>
      <section>
        <h2>What it does not do</h2>
        <div>
          <ul className="plain-list">
            <li>Accounts and single old versions cannot be deleted yet.</li>
            <li>Links work for single files, not for folders.</li>
            <li>Files are put together in memory, which limits their size on small devices.</li>
            <li>It runs as one process with a local disk, and has been tested in Chromium only.</li>
          </ul>
          <p>Before you trust it with anything, read <Link href="/security/">how it is locked</Link> and where that ends.</p>
        </div>
      </section>
    </article>
  );
}
