"use client";

import { useVault } from "@/components/session";
import { useToast } from "@/components/toast";
import { Button, PageHead } from "@/components/ui";
import { resetPrefs, setPrefs, usePrefs, type Prefs } from "@/lib/prefs";

function Choice<K extends keyof Prefs>({ name, k, options, hint }: { name: string; k: K; options: [Prefs[K], string][]; hint?: string }) {
  const now = usePrefs()[k];
  return (
    <div className="setting">
      <div><h2 id={`set-${k}`}>{name}</h2>{hint && <p className="small soft">{hint}</p>}</div>
      <fieldset className="segments" aria-labelledby={`set-${k}`}>{options.map(([v, label]) => <label key={label}><input type="radio" name={k} checked={now === v} onChange={() => setPrefs({ [k]: v })} />{label}</label>)}</fieldset>
    </div>
  );
}

export function Settings() {
  const vault = useVault();
  const toast = useToast();
  return (
    <>
      <PageHead title="Settings">These apply to this browser only.</PageHead>
      <div className="settings">
        <Choice name="Appearance" k="theme" options={[["system", "As the system"], ["light", "Light"], ["dark", "Dark"]]} />
        <Choice name="Lock by itself" k="idle" hint="After this long without a click, a key or scrolling, the keys are wiped from memory. The wheel at the top left counts down." options={[[5, "5 min"], [15, "15 min"], [30, "30 min"], [60, "1 hour"]]} />
        <Choice name="Files as" k="layout" options={[["list", "List"], ["grid", "Grid"]]} />
        <Choice name="Rows" k="density" options={[["roomy", "Roomy"], ["tight", "Tight"]]} />
        <Choice name="Pictures in the grid" k="pictures" hint="Decrypts pictures under 8 MB to show them small. Each one counts as a download in your activity. The small copies stay in memory and are never stored." options={[[false, "Off"], [true, "On"]]} />
        <div className="setting"><div><h2>Start over</h2><p className="small soft">Puts these settings back. Your files, keys and account stay as they are.</p></div><Button onClick={() => { resetPrefs(); toast.say("Settings are back to normal"); }}>Reset settings</Button></div>
        <div className="setting"><div><h2>Account</h2><p className="small soft wrap">{vault.me.email}. Accounts cannot be deleted from here yet; whoever runs the server can remove the data.</p></div></div>
      </div>
    </>
  );
}
