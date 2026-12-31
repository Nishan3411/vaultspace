"use client";

import { Laptop, Smartphone } from "lucide-react";
import { useSession } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, count, formatWhen, Loading, LoadError, PageHead, useLoad } from "@/components/ui";

function browserName(ua: string): string {
  const b = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrom(e|ium)\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Unknown browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
}

const HOW: Record<string, string> = { password: "password", registration: "registration" };

export function Devices() {
  const { api } = useSession();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.devices(), "devices");
  const others = data?.filter((d) => !d.current).length ?? 0;
  return (
    <>
      <PageHead title="Devices" actions={others > 0 && <Button className="danger" onClick={() => void api.revokeOtherDevices().then((r) => { toast.say(`${count(r.revoked, "other device")} signed out`); reload(); }, toast.fail)}>Sign out all others</Button>}>
        Browsers that are signed in. Signing one out ends its session at once. Its keys were only ever in its memory.
      </PageHead>
      {error ? <LoadError error={error} retry={reload} /> : !data ? <Loading what="Looking up devices" /> : (
        <section aria-label="Devices"><ul className="devices">
          {data.map((d) => {
            const name = browserName(d.userAgent), Icon = /iOS|Android/.test(name) ? Smartphone : Laptop;
            return (
              <li key={d.id} data-current={d.current || undefined}>
                <Icon size={30} strokeWidth={1.4} aria-hidden />
                <div className="grow"><h2>{name} {d.current && <span className="tag good">This device</span>}</h2>
                  <dl className="facts"><div><dt>Last active</dt><dd>{formatWhen(d.lastSeen)}</dd></div><div><dt>Signed in</dt><dd>{formatWhen(d.createdAt)}, with {HOW[d.method] ?? d.method.replaceAll("+", " and ").replaceAll("-", " ")}</dd></div><div><dt>Address</dt><dd className="mono">{d.ip}</dd></div></dl></div>
                {!d.current && <Button className="small" aria-label={`Sign out ${name}`} onClick={() => void api.revokeDevice(d.id).then(() => { toast.say("Device signed out"); reload(); }, toast.fail)}>Sign out</Button>}
              </li>
            );
          })}
        </ul></section>
      )}
    </>
  );
}
