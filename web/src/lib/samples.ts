import type { Picked } from "./pick";
import { named } from "./pick";

/** A few harmless files to try things with. They are the same every time and say that they are samples. */
export const SAMPLE_FOLDER = "Sample files";

/** One page of Helvetica text, written by hand so that no PDF library has to be loaded. */
function pdf(lines: string[]): Blob {
  const esc = (t: string) => t.replace(/[\\()]/g, "\\$&");
  const text = lines.map((l, i) => `BT /F1 ${i === 0 ? 22 : 11} Tf 72 ${i === 0 ? 740 : 716 - i * 18} Td (${esc(l)}) Tj ET`).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => { const here = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return here; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Blob([out], { type: "application/pdf" });
}

/** A coast in the evening, drawn with a fixed random sequence. */
async function picture(seed: number, sky: string[], hill: string): Promise<Blob> {
  const c = document.createElement("canvas"), g = c.getContext("2d")!, w = (c.width = 1440), h = (c.height = 960);
  let x = seed;
  const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647;
  const s = g.createLinearGradient(0, 0, 0, h * 0.62);
  sky.forEach((k, i) => s.addColorStop(i / (sky.length - 1), k));
  g.fillStyle = s; g.fillRect(0, 0, w, h);
  g.fillStyle = "#fff4dc"; g.beginPath(); g.arc(w * (0.3 + rnd() * 0.4), h * 0.44, 46, 0, 7); g.fill();
  for (let layer = 0; layer < 4; layer++) {
    g.fillStyle = hill; g.globalAlpha = 0.28 + layer * 0.2; g.beginPath(); g.moveTo(0, h);
    const a = rnd() * 9, b = rnd() * 9;
    for (let i = 0; i <= w; i += 6) g.lineTo(i, h * (0.5 + layer * 0.055) + Math.sin(i / 210 + a) * 44 + Math.sin(i / 67 + b) * 13 - (layer === 0 ? 36 : 0));
    g.lineTo(w, h); g.fill();
  }
  g.globalAlpha = 1;
  const sea = g.createLinearGradient(0, h * 0.7, 0, h);
  sea.addColorStop(0, sky[sky.length - 1]); sea.addColorStop(1, hill);
  g.fillStyle = sea; g.fillRect(0, h * 0.72, w, h);
  g.fillStyle = "#fff4dc";
  for (let i = 0; i < 260; i++) { const y = h * 0.725 + rnd() ** 2 * h * 0.27; g.globalAlpha = 0.05 + rnd() * 0.22; g.fillRect(rnd() * w, y, 30 + rnd() * 160, 1 + ((y - h * 0.7) / h) * 9); }
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("The picture could not be drawn."))), "image/png"));
}

export async function samples(): Promise<Picked[]> {
  const text = (t: string, type: string) => new Blob([t], { type });
  const list: [string, Blob, string[]][] = [
    ["Read me first.md", text("# Sample files\n\nThese files were made in **your browser** just now. They went to the server encrypted, like anything you upload.\n\n## Things to try\n\n- Press **See as the server** above the list\n- Open the picture, the letter or the table\n- Upload a changed `Packing list.txt` and compare the versions\n- Create a link and open it in a private window\n\nWhen you are done, move this folder to the trash.\n", "text/markdown"), []],
    ["Packing list.txt", text("Passport\nPhone charger\nRain jacket\nTwo books\nPlug adapter\nToothbrush\n", "text/plain"), []],
    ["Household budget (sample).csv", text(["Month,Rent,Food,Travel,Total", ...["January", "February", "March", "April", "May", "June"].map((m, i) => { const f = 310 + ((i * 47) % 90), t = 60 + ((i * 83) % 140); return `${m},900,${f},${t},${900 + f + t}`; })].join("\n") + "\n", "text/csv"), []],
    ["Letter (sample).pdf", pdf(["Sample letter", "This page was written by your browser, to have something to look at.", "", "It is not a real letter and nobody sent it.", "", "Before it was uploaded it was cut into chunks of 1 MiB, each one encrypted", "with a key that only you hold. The preview you are reading was put back", "together after every chunk had passed its check."]), []],
    ["Coast at dusk.png", await picture(41, ["#22344e", "#7c6a7e", "#e0a27a"], "#1c2b33"), ["Pictures"]],
    ["Coast in the morning.png", await picture(977, ["#7ea3b8", "#c9d6d2", "#f1e3c8"], "#40595a"), ["Pictures"]],
  ];
  return list.map(([name, data, dirs]) => ({ file: named(new File([data], name, { type: data.type, lastModified: Date.now() }), name), dirs: [SAMPLE_FOLDER, ...dirs] }));
}
