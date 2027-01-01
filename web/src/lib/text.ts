/** Splits CSV or TSV, with quoted cells. Stops after `max` rows. */
export function parseTable(text: string, sep: string, max = 500): { rows: string[][]; more: boolean } {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n") {
      row.push(cell.replace(/\r$/, "")); cell = "";
      rows.push(row); row = [];
      if (rows.length >= max) return { rows, more: i < text.length - 1 };
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return { rows, more: false };
}

export interface DiffLine { kind: "same" | "added" | "removed"; text: string; a?: number; b?: number }

/** A line-by-line comparison (longest common subsequence). Null when the texts are too long for it. */
export function diffLines(before: string, after: string, limit = 4_000_000): DiffLine[] | null {
  const a = before.split(/\r?\n/), b = after.split(/\r?\n/);
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail, m = b.length - head - tail;
  if (n * m > limit) return null;
  const len = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i][j] = a[head + i] === b[head + j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out: DiffLine[] = [];
  for (let i = 0; i < head; i++) out.push({ kind: "same", text: a[i], a: i + 1, b: i + 1 });
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[head + i] === b[head + j]) { out.push({ kind: "same", text: a[head + i], a: head + ++i, b: head + ++j }); }
    else if (i < n && (j >= m || len[i + 1][j] >= len[i][j + 1])) out.push({ kind: "removed", text: a[head + i], a: head + ++i });
    else out.push({ kind: "added", text: b[head + j], b: head + ++j });
  }
  for (let k = tail; k > 0; k--) out.push({ kind: "same", text: a[a.length - k], a: a.length - k + 1, b: b.length - k + 1 });
  return out;
}
