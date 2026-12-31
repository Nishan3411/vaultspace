/** Pages for the floating files, drawn once into two pictures: what you see, and what the server sees. */
export type Kind = "photo" | "paper" | "table" | "sound" | "code" | "plan" | "note";
export interface Doc { name: string; kind: Kind; seed: number }
export const DOCS: Doc[] = [
  { name: "Coast 01.png", kind: "photo", seed: 3 }, { name: "Rental agreement.pdf", kind: "paper", seed: 5 }, { name: "Coast 04.png", kind: "photo", seed: 8 },
  { name: "Budget.csv", kind: "table", seed: 11 }, { name: "Evening 10.png", kind: "photo", seed: 13 }, { name: "Garden plan.md", kind: "note", seed: 17 },
  { name: "Floor plan.svg", kind: "plan", seed: 19 }, { name: "Coast 07.png", kind: "photo", seed: 23 }, { name: "Interview.mp3", kind: "sound", seed: 29 },
  { name: "Insurance.pdf", kind: "paper", seed: 31 }, { name: "Evening 12.png", kind: "photo", seed: 37 }, { name: "backup.sh", kind: "code", seed: 41 },
  { name: "Seeds.csv", kind: "table", seed: 43 }, { name: "Coast 09.png", kind: "photo", seed: 47 }, { name: "Reading list.txt", kind: "note", seed: 53 },
  { name: "Evening 14.png", kind: "photo", seed: 59 }, { name: "Tax notes.md", kind: "note", seed: 61 }, { name: "Certificate.pdf", kind: "paper", seed: 67 },
];
export const COLS = 5, ROWS = 4;
const W = 400, H = 500;
const dice = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const INK = "#2a2e2b", SOFT = "#b9b6ae", PAPER = "#fffefb";
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

type G = CanvasRenderingContext2D;
const lines = (g: G, r: () => number, y: number, n: number, x = 44, w = W - 88) => { g.fillStyle = SOFT; for (let i = 0; i < n; i++) g.fillRect(x, y + i * 17, i % 5 === 4 ? w * (0.3 + r() * 0.4) : w * (0.9 + r() * 0.1), 5); };

const draw: Record<Kind, (g: G, r: () => number, name: string) => void> = {
  photo(g, r) {
    const [top, low, hill] = [["#22344e", "#e0a27a", "#1c2b33"], ["#7ea3b8", "#f1e3c8", "#40595a"], ["#0e1426", "#4a547a", "#0c121c"], ["#5b6f86", "#f3c9a0", "#33474d"]][Math.floor(r() * 4)];
    const sky = g.createLinearGradient(0, 0, 0, H * 0.7);
    sky.addColorStop(0, top); sky.addColorStop(1, low);
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    const sx = W * (0.25 + r() * 0.5), sy = H * 0.42, glow = g.createRadialGradient(sx, sy, 0, sx, sy, 190);
    glow.addColorStop(0, "rgba(255,236,204,.85)"); glow.addColorStop(1, "rgba(255,230,190,0)");
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
    g.fillStyle = "#fff4de"; g.beginPath(); g.arc(sx, sy, 24, 0, 7); g.fill();
    for (let k = 0; k < 4; k++) {
      g.globalAlpha = 0.4 + k * 0.18; g.fillStyle = hill; g.beginPath(); g.moveTo(0, H);
      const a = r() * 9, b = r() * 9, base = H * (0.5 + k * 0.06);
      for (let x = 0; x <= W; x += 8) g.lineTo(x, base + Math.sin((x / W) * 6 + a) * 24 + Math.sin((x / W) * 19 + b) * 8);
      g.lineTo(W, H); g.fill();
    }
    g.globalAlpha = 1;
    const sea = g.createLinearGradient(0, H * 0.76, 0, H);
    sea.addColorStop(0, low); sea.addColorStop(1, hill);
    g.fillStyle = sea; g.fillRect(0, H * 0.76, W, H);
    g.fillStyle = "rgba(255,240,214,.5)";
    for (let i = 0; i < 26; i++) { const y = H * 0.77 + i * 4.4, w = (12 + i * 2.4) * (0.4 + r()); g.fillRect(sx - w / 2 + (r() - 0.5) * 12, y, w, 1.8); }
  },
  paper(g, r, name) {
    g.fillStyle = INK; g.font = '500 34px "Bodoni Moda Variable", Didot, serif'; g.fillText(name.replace(/\.\w+$/, ""), 44, 92);
    lines(g, r, 126, 9); lines(g, r, 300, 5);
    g.strokeStyle = INK; g.lineWidth = 2; g.beginPath(); g.moveTo(44, 440);
    for (let x = 0; x < 110; x += 5) g.lineTo(44 + x, 432 + Math.sin(x * 0.22) * 9 * Math.cos(x * 0.05));
    g.stroke();
  },
  table(g, r) {
    g.fillStyle = "#e9ede0"; g.fillRect(0, 0, W, 60);
    g.font = '500 17px "Manrope Variable", sans-serif';
    for (let y = 0; y < 13; y++) { g.fillStyle = "#e4e1d9"; g.fillRect(0, 60 + y * 36, W, 1); for (let x = 0; x < 4; x++) { g.fillStyle = INK; g.globalAlpha = y ? 0.78 : 1; g.fillText(y ? (x ? String(40 + Math.round(r() * 900)) : ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][y - 1] ?? "") : ["", "Rent", "Food", "Travel"][x], 26 + x * 94, 40 + y * 36 + (y ? 8 : 0)); } }
    g.globalAlpha = 1; g.fillStyle = "#e4e1d9"; for (let x = 1; x < 4; x++) g.fillRect(8 + x * 94, 0, 1, H);
  },
  sound(g, r) {
    g.fillStyle = "#f3e9ee"; g.fillRect(0, 0, W, H); g.fillStyle = "#8a4f6f";
    for (let i = 0; i < 44; i++) { const h = (0.12 + r() * 0.88) * 190 * Math.sin(((i + 3) / 50) * Math.PI); g.beginPath(); g.roundRect(34 + i * 7.6, H / 2 - h / 2, 4, h, 2); g.fill(); }
  },
  code(g, r) {
    g.fillStyle = "#1c1f1d"; g.fillRect(0, 0, W, H); g.font = '400 17px "IBM Plex Mono", monospace';
    ["#!/bin/sh", "set -eu", "", "from=$1", "to=$2", "day=$(date +%u)", "", "rsync -a --delete \\", '  "$from/" \\', '  "$to/day-$day/"', "", 'echo "done"'].forEach((t, i) => { g.fillStyle = i === 0 ? "#8d938f" : r() > 0.6 ? "#e2c898" : "#dfe2df"; g.fillText(t, 30, 60 + i * 30); });
  },
  plan(g) {
    g.strokeStyle = INK; g.lineWidth = 7; g.strokeRect(46, 70, W - 92, H - 140);
    g.beginPath(); for (const [a, b, c, d] of [[46, 250, 210, 250], [210, 70, 210, 330], [210, 390, 210, 430], [270, 250, 354, 250], [270, 250, 270, 430]]) { g.moveTo(a, b); g.lineTo(c, d); } g.stroke();
    g.lineWidth = 2; g.beginPath(); g.arc(210, 390, 60, -Math.PI / 2, 0); g.stroke();
  },
  note(g, r, name) {
    g.fillStyle = INK; g.font = '500 32px "Bodoni Moda Variable", Didot, serif'; g.fillText(name.replace(/\.\w+$/, ""), 40, 88);
    for (let i = 0; i < 7; i++) { const y = 140 + i * 46; g.strokeStyle = INK; g.lineWidth = 2; g.strokeRect(40, y, 17, 17); if (r() > 0.5) { g.beginPath(); g.moveTo(43, y + 9); g.lineTo(48, y + 14); g.lineTo(60, y - 2); g.stroke(); } g.fillStyle = SOFT; g.fillRect(74, y + 6, 120 + r() * 170, 6); }
  },
};

export function pages(scale: number): { clear: HTMLCanvasElement; cipher: HTMLCanvasElement } {
  const sheet = (cols: number, rows: number) => { const c = document.createElement("canvas"); c.width = cols * W * scale; c.height = rows * H * scale; const g = c.getContext("2d")!; g.scale(scale, scale); return { c, g }; };
  const a = sheet(COLS, ROWS), b = sheet(2, 2);
  DOCS.forEach((d, i) => {
    const g = a.g;
    g.save(); g.translate((i % COLS) * W, Math.floor(i / COLS) * H); g.beginPath(); g.rect(0, 0, W, H); g.clip(); g.fillStyle = PAPER; g.fillRect(0, 0, W, H);
    draw[d.kind](g, dice(d.seed * 7919), d.name);
    g.restore();
  });
  const r = dice(97);
  b.g.font = '400 17px "IBM Plex Mono", monospace';
  for (let k = 0; k < 4; k++) {
    const x = (k % 2) * W, y = Math.floor(k / 2) * H;
    b.g.fillStyle = "#1d211f"; b.g.fillRect(x, y, W, H);
    for (let l = 0; l < 21; l++) { b.g.fillStyle = `rgba(200,206,202,${(0.5 + r() * 0.4).toFixed(2)})`; b.g.fillText(Array.from({ length: 34 }, () => B64[Math.floor(r() * 64)]).join(""), x + 26, y + 42 + l * 21.6); }
  }
  return { clear: a.c, cipher: b.c };
}
/** Names as the server stores them: random letters, the same on every visit. */
export const hidden = DOCS.map((d) => { const r = dice(d.seed * 104729); return Array.from({ length: 22 }, () => B64[Math.floor(r() * 64)]).join(""); });
