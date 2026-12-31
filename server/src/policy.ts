// 名前・パス・種類・中身の決まり。純粋な関数だけを置く（クライアントの事前確認とターミナルも使う）。

export const MAX_NAME_LENGTH = 255;

export type NameCheck = { ok: true; name: string } | { ok: false; error: string };

// 制御文字（C0・DEL・C1）
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** 前後の空白と点を除いて NFC にそろえ、使えない名前は断る */
export function normalizeName(raw: string): NameCheck {
  const name = raw.normalize("NFC").replace(/^[\s.]+|[\s.]+$/g, "");
  if (!name) return { ok: false, error: "名前を入力してください（空白と点だけの名前は使えません）。" };
  if (CONTROL.test(name)) return { ok: false, error: "名前に制御文字は使えません。" };
  if (name.includes("/") || name.includes("\\")) return { ok: false, error: "名前に / と \\ は使えません。" };
  if (Array.from(name).length > MAX_NAME_LENGTH) {
    return { ok: false, error: `名前は ${MAX_NAME_LENGTH} 文字までです。` };
  }
  return { ok: true, name };
}

/** 同じ名前かどうかを比べる鍵（大文字と小文字を区別しない） */
export function nameKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

export function splitExt(name: string): [stem: string, ext: string] {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return [name, ""];
  return [name.slice(0, dot), name.slice(dot)];
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** 「名前 (1).拡張子」の形で、taken（nameKey の集まり）に無い名前を返す */
export function keepBothName(name: string, taken: ReadonlySet<string>): string {
  const [stem, ext] = splitExt(name);
  const stemChars = Array.from(stem);
  for (let n = 1; ; n++) {
    const suffix = ` (${n})`;
    const room = MAX_NAME_LENGTH - suffix.length - Array.from(ext).length;
    const candidate = `${stemChars.slice(0, Math.max(1, room)).join("")}${suffix}${ext}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}

const EXECUTABLE = new Set(
  "exe dll com scr msi msp msix appx appxbundle apk aab ipa app dmg pkg deb rpm snap flatpak appimage jar war ear class so dylib elf run cpl sys drv ocx efi".split(" "),
);
const SCRIPT = new Set("sh bash zsh fish csh ksh bat cmd ps1 psm1 vbs vbe wsf wsh command scpt".split(" "));
const SECRET_EXT = new Set("pem key p12 pfx ppk jks keystore".split(" "));
const SECRET_NAME = [
  /^\.?env(\..*)?$/,
  /\.env$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
  /^\.?(netrc|pgpass|htpasswd|git-credentials)$/,
  /^_netrc$/,
  /^(credentials|secrets?)(\.(json|ya?ml|toml|ini))?$/,
];

/** アップロードを名前で断る理由。断らないときは null。trim 前の名前も渡す */
export function blockedByName(rawName: string): string | null {
  const lower = rawName.normalize("NFC").toLowerCase().trim().replace(/[\s.]+$/, "");
  const ext = extensionOf(lower);
  if (ext === "jar") return "JAR ファイルは実行できる形式のため、アップロードできません。";
  if (EXECUTABLE.has(ext)) return "実行ファイルやインストーラーはアップロードできません。";
  if (SCRIPT.has(ext)) return "シェルやバッチのスクリプトはアップロードできません。";
  if (SECRET_EXT.has(ext) || SECRET_NAME.some((re) => re.test(lower))) {
    return "秘密鍵や認証情報のファイルはアップロードできません。";
  }
  return null;
}

/** 最初の断片の中身で断る理由。断らないときは null */
export function blockedByContent(bytes: Uint8Array): string | null {
  const [a, b, c, d] = bytes;
  if (a === 0x4d && b === 0x5a) return "中身が Windows の実行ファイルのため、アップロードできません。";
  if (a === 0x7f && b === 0x45 && c === 0x4c && d === 0x46) {
    return "中身が実行ファイル（ELF）のため、アップロードできません。";
  }
  const magic = (((a ?? 0) << 24) | ((b ?? 0) << 16) | ((c ?? 0) << 8) | (d ?? 0)) >>> 0;
  if (
    bytes.length >= 4 &&
    [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(magic)
  ) {
    return "中身が実行ファイル（Mach-O または Java クラス）のため、アップロードできません。";
  }
  const start = a === 0xef && b === 0xbb && c === 0xbf ? 3 : 0;
  if (bytes[start] === 0x23 && bytes[start + 1] === 0x21) {
    return "中身が実行スクリプト（#! で始まる）のため、アップロードできません。";
  }
  const text = new TextDecoder("latin1").decode(bytes);
  if (/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY( BLOCK)?-----/.test(text) || text.startsWith("PuTTY-User-Key-File")) {
    return "中身に秘密鍵が含まれているため、アップロードできません。";
  }
  return null;
}

/** UTF-8 の文字として扱えるならその文字列、そうでなければ null */
export function decodeText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    // 先頭の BOM も中身の一部として残す
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * DB から読んだ文字に、元のファイルの BOM を戻す。
 * DB は文字の列の先頭の BOM を落とすことがあるので、記録してある元の大きさ（バイト）との差で分かる。
 */
export function restoreBom(text: string, size: number): string {
  const missing = size - new TextEncoder().encode(text).length;
  return missing > 0 && missing <= 9 && missing % 3 === 0 ? "\uFEFF".repeat(missing / 3) + text : text;
}

export function decodeBase64(data: string): Uint8Array | null {
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return null;
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type PathCheck = { ok: true; segments: string[] } | { ok: false; error: string };

/**
 * 論理パスを v:/ からの区切りの並びにする。相対パスは cwd を起点にする。
 * v:/ の外に出る指定、ホストの場所、サーバー上の場所の指定は断る。
 */
export function normalizePath(input: string, cwd: readonly string[] = []): PathCheck {
  if (input.startsWith("host:")) return { ok: false, error: "host:/ is not available in this runtime" };
  let rest = input;
  let segments: string[] = [...cwd];
  if (rest.startsWith("v:")) {
    rest = rest.slice(2);
    segments = [];
  } else if (rest.startsWith("/") || /^[a-zA-Z]:/.test(rest)) {
    return { ok: false, error: "absolute host paths are not allowed; use v:/" };
  }
  for (const part of rest.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return { ok: false, error: "path escapes v:/" };
      segments.pop();
    } else segments.push(part.normalize("NFC"));
  }
  return { ok: true, segments };
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  bmp: "image/bmp", avif: "image/avif", ico: "image/x-icon", svg: "image/svg+xml",
  pdf: "application/pdf", zip: "application/zip",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska",
  mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", m4a: "audio/mp4", ogg: "audio/ogg", aac: "audio/aac",
  txt: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", json: "application/json",
  html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", ts: "text/typescript",
  doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  epub: "application/epub+zip",
};

/** 記録用の種類。画面はこの値をそのまま Blob の種類にしない（safeBlobType を使う） */
export function mimeForName(name: string): string {
  return MIME[extensionOf(name)] ?? "application/octet-stream";
}

export type Category =
  | "folder" | "image" | "pdf" | "markdown" | "text" | "html" | "video" | "audio" | "zip" | "other";

const RASTER = new Set("png jpg jpeg gif webp bmp avif ico".split(" "));
// DB に文字で持っていなくても（2 MiB 超など）文字として開く拡張子
const TEXT_EXT = new Set(
  "txt md markdown csv tsv json jsonl html htm xml svg css scss js mjs cjs jsx ts tsx py rb go rs java c h cpp hpp cs php swift kt sql yaml yml toml ini conf log".split(" "),
);

export function categoryOf(name: string, kind: "file" | "folder", isText: boolean): Category {
  if (kind === "folder") return "folder";
  const ext = extensionOf(name);
  if (RASTER.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  const mime = MIME[ext] ?? "";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (ext === "zip") return "zip";
  // HTML はブラウザで開くのが既定（エディターとプレビューも選べる）
  if (ext === "html" || ext === "htm") return "html";
  if (isText || TEXT_EXT.has(ext)) return ext === "md" || ext === "markdown" ? "markdown" : "text";
  return "other";
}

/** 画面で Blob を作るときの種類。スクリプトが動く種類は作らない */
export function safeBlobType(name: string): string {
  const mime = mimeForName(name);
  if (mime === "image/svg+xml") return "text/plain";
  if (/^(image|video|audio)\//.test(mime) || mime === "application/pdf") return mime;
  return "application/octet-stream";
}

// ---- 保存容量の内訳 ----

export const STORAGE_CATEGORIES = [
  "images",
  "video",
  "audio",
  "documents",
  "code",
  "archives",
  "trash",
  "other",
] as const;
export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];

const DOCUMENT_EXT = new Set("pdf doc docx xls xlsx ppt pptx odt ods odp rtf epub pages numbers key".split(" "));
const ARCHIVE_EXT = new Set("zip tar gz tgz bz2 xz 7z rar zst".split(" "));

/** ゴミ箱の中でないファイルの種類 */
export function storageCategory(name: string): Exclude<StorageCategory, "trash"> {
  const ext = extensionOf(name);
  if (ARCHIVE_EXT.has(ext)) return "archives";
  if (DOCUMENT_EXT.has(ext)) return "documents";
  const category = categoryOf(name, "file", false);
  if (category === "image") return "images";
  if (category === "video" || category === "audio") return category;
  return category === "text" || category === "markdown" || category === "html" ? "code" : "other";
}
