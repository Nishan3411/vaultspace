import Link from "next/link";
import { Door } from "@/components/door";

export default function NotFound() {
  return (
    <Door title="Nothing behind this door" text="No page has this address. It may have moved, or a part of the address was lost on the way.">
      <div className="door-form">
        <h2>Where to now?</h2>
        <p>If you followed a share link, ask the sender to copy the whole address again, with everything after the #.</p>
        <Link className="btn primary wide" href="/">Go to VaultSpace</Link>
      </div>
    </Door>
  );
}
