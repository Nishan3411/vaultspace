import Link from "next/link";

export default function Missing() {
  return (
    <article className="page">
      <header><h1>Nothing behind this door.</h1><p className="lede">There is no page at this address.</p><p className="after"><Link className="btn primary" href="/">To the start</Link></p></header>
    </article>
  );
}
