import Link from "next/link";

export default function NotFound() {
  return (
    <main className="solo">
      <div className="solo-card">
        <h1>There is nothing at this address</h1>
        <p>The page may have moved. If you followed a share link, ask the sender to copy the whole address again.</p>
        <p><Link className="btn primary" href="/">Go to VaultSpace</Link></p>
      </div>
    </main>
  );
}
