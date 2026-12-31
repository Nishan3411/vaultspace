/** What a file is, judged from its decrypted name and type. The server knows neither. */
export const KINDS = ["picture", "document", "sheet", "text", "sound", "video", "archive", "other"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_NAME: Record<Kind, string> = {
  picture: "Pictures", document: "Documents", sheet: "Spreadsheets", text: "Text and code", sound: "Sound", video: "Video", archive: "Archives", other: "Other",
};
export type Viewer = "image" | "pdf" | "markdown" | "csv" | "text" | "audio" | "video";

const EXT: Record<string, Kind> = {};
const put = (k: Kind, list: string) => { for (const e of list.split(" ")) EXT[e] = k; };
put("picture", "png jpg jpeg gif webp avif bmp svg heic tif tiff ico raw");
put("document", "pdf doc docx odt rtf pages epub ppt pptx odp key");
put("sheet", "xls xlsx ods csv tsv numbers");
put("text", "txt md log json yaml yml toml ini xml html css js ts tsx jsx go py rb rs java c h cpp sh sql env tex ics vcf");
put("sound", "mp3 m4a wav flac ogg oga opus aac");
put("video", "mp4 mov webm mkv m4v avi");
put("archive", "zip tar gz tgz 7z rar bz2 xz iso dmg");

export const extOf = (name: string): string => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toLowerCase() ?? "";

export function kindOf(f: { name: string; mime: string }): Kind {
  const by = EXT[extOf(f.name)];
  if (by) return by;
  const top = f.mime.split("/")[0];
  return top === "image" ? "picture" : top === "audio" ? "sound" : top === "video" ? "video" : top === "text" ? "text" : "other";
}

/** How this browser can show a file, or null when it should only be saved. */
export function viewerOf(f: { name: string; mime: string }): Viewer | null {
  const e = extOf(f.name), k = kindOf(f);
  if (e === "pdf") return "pdf";
  if (e === "md") return "markdown";
  if (e === "csv" || e === "tsv") return "csv";
  if (k === "text") return "text";
  if (k === "picture") return ["heic", "tif", "tiff", "raw"].includes(e) ? null : "image";
  if (k === "sound") return "audio";
  if (k === "video") return ["mkv", "avi"].includes(e) ? null : "video";
  return null;
}

/**
 * The type given to a preview. It follows from how the file is shown, never from
 * what the file claims to be, so a page can not pass itself off as a picture.
 */
export function safeType(v: Viewer, name: string): string {
  const e = extOf(name);
  if (v === "image") return e === "svg" ? "image/svg+xml" : e === "jpg" || e === "jpeg" ? "image/jpeg" : `image/${e || "png"}`;
  if (v === "audio") return ({ mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", flac: "audio/flac" } as Record<string, string>)[e] ?? "audio/ogg";
  if (v === "video") return e === "webm" ? "video/webm" : "video/mp4";
  return "text/plain";
}
