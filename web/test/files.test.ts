import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { kindOf, safeType, viewerOf } from "../src/lib/kinds";
import { freeName } from "../src/lib/pick";
import { diffLines, parseTable } from "../src/lib/text";
import { crc32, zip } from "../src/lib/zip";

describe("ZIP archives", () => {
  it("are read by the system's own unzip, with folders and names beyond ASCII", async () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const at = new Date(2026, 4, 17, 13, 45, 8), dir = mkdtempSync(join(tmpdir(), "vaultspace-zip-"));
    try {
      const file = join(dir, "a.zip");
      writeFileSync(file, Buffer.from(await (await zip([
        { path: "House/Mietvertrag für Zoë.txt", data: new Blob(["first"]), at }, { path: "House/empty", data: new Blob([]), at }, { path: "top.bin", data: new Blob([Uint8Array.from({ length: 70_000 }, (_, i) => i * 7)]), at },
      ])).arrayBuffer()));
      expect(execFileSync("unzip", ["-t", file]).toString()).toContain("No errors detected");
      const py = "import sys,zipfile,json\nz=zipfile.ZipFile(sys.argv[1])\nprint(json.dumps([[i.filename,i.file_size,list(i.date_time)] for i in z.infolist()]))";
      const list = JSON.parse(execFileSync("python3", ["-I", "-c", py, file]).toString()) as unknown[];
      expect(list).toEqual([["House/Mietvertrag für Zoë.txt", 5, [2026, 5, 17, 13, 45, 8]], ["House/empty", 0, [2026, 5, 17, 13, 45, 8]], ["top.bin", 70_000, [2026, 5, 17, 13, 45, 8]]]);
      expect(readFileSync(file).length).toBeGreaterThan(70_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("tables", () => {
  it("reads quotes, separators and line ends inside cells", () => {
    expect(parseTable('a,b\r\n"x, y","he said ""no"""\r\n"two\nlines",', ",")).toEqual({ rows: [["a", "b"], ["x, y", 'he said "no"'], ["two\nlines", ""]], more: false });
    expect(parseTable("a\tb\n1\t2\n", "\t").rows).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseTable("", ",")).toEqual({ rows: [], more: false });
  });
  it("stops at the limit and says so", () => {
    expect(parseTable("1\n2\n3\n", ",", 2)).toEqual({ rows: [["1"], ["2"]], more: true });
    expect(parseTable("1\n2\n", ",", 2).more).toBe(false);
  });
});

describe("comparing two texts", () => {
  const short = (a: string, b: string) => diffLines(a, b)!.map((l) => ({ same: " ", added: "+", removed: "-" })[l.kind] + l.text);
  it("marks lines, with their numbers on both sides", () => {
    expect(short("one\ntwo\nthree", "one\n2\nthree\nfour")).toEqual([" one", "-two", "+2", " three", "+four"]);
    expect(diffLines("a\nb", "b")).toEqual([{ kind: "removed", text: "a", a: 1 }, { kind: "same", text: "b", a: 2, b: 1 }]);
    expect(short("x\r\ny", "x\ny")).toEqual([" x", " y"]); // only the line ends differ
  });
  it("rebuilds both sides from any result", () => {
    let seed = 7;
    const r = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (let k = 0; k < 60; k++) {
      const make = () => Array.from({ length: r(12) + 1 }, () => "abcd"[r(4)]).join("\n");
      const a = make(), b = make(), d = diffLines(a, b)!;
      expect(d.filter((l) => l.kind !== "added").map((l) => l.text).join("\n")).toBe(a);
      expect(d.filter((l) => l.kind !== "removed").map((l) => l.text).join("\n")).toBe(b);
      expect(d.filter((l) => l.a).map((l) => l.a)).toEqual(a.split("\n").map((_, i) => i + 1));
      expect(d.filter((l) => l.b).map((l) => l.b)).toEqual(b.split("\n").map((_, i) => i + 1));
    }
  });
  it("gives up on texts that would take too long", () => expect(diffLines("a\nb\nc", "d\ne\nf", 8)).toBeNull());
});

describe("kinds of files", () => {
  it("goes by the name first, then by the type", () => {
    expect(["a.JPG", "b.pdf", "c.csv", "d.go", "e.mp3", "f.mov", "g.tar", "h"].map((name) => kindOf({ name, mime: "" }))).toEqual(["picture", "document", "sheet", "text", "sound", "video", "archive", "other"]);
    expect(kindOf({ name: "scan", mime: "image/png" })).toBe("picture");
  });
  it("never shows a page as a page, whatever the file claims", () => {
    for (const name of ["x.html", "x.js", "x.xml", "x.htm", "x.exe", "x.pdf.html"]) {
      const v = viewerOf({ name, mime: "text/html" });
      if (v) expect(safeType(v, name)).toBe("text/plain");
    }
    expect(safeType("image", "x.png")).toBe("image/png");
    expect(viewerOf({ name: "x.docx", mime: "text/html" })).toBeNull();
  });
});

it("finds a free name", () => {
  expect(freeName("Letter.pdf", new Set(["Letter.pdf", "Letter (2).pdf"]))).toBe("Letter (3).pdf");
  expect(freeName(".env", new Set())).toBe(".env (2)");
  expect(freeName("notes", new Set())).toBe("notes (2)");
});
