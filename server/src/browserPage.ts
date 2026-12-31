// ブラウザで開くページの取得。
// サーバー側で取得し、スクリプト等を除いた読み取り表示（タイトル・本文・
// 画像・リンク）の材料に分解して返す。あわせて、そのサイトが iframe への
// 埋め込み（そのまま表示）を許可しているかも返す。
// 既定を読み取り表示にする理由: 埋め込みが空白になる環境があるため
// （Space を開く側の枠が入れ子の iframe を塞ぐことがある）。
// 許可サイトでは画面側の切り替えで「そのまま表示」も選べる。

/** 安全なものだけに絞った見た目の指定（React の style にそのまま渡せる形） */
export type StyleMap = Record<string, string>;

export type ReaderSegment = {
  text: string;
  href: string | null;
  style?: StyleMap;
  /** ローカル HTML の画像。src は http(s) / data: / "item:<項目id>" のいずれか */
  img?: { src: string; alt: string; style?: StyleMap };
  /** ローカル HTML の入力欄やボタン。スクリプトが動かないので操作できない形で出す */
  field?: "input" | "button" | "checkbox" | "radio" | "textarea" | "select";
  fieldChecked?: boolean;
};

export type ReaderCell = {
  header: boolean;
  segments: ReaderSegment[];
  style?: StyleMap;
  colspan?: number;
  rowspan?: number;
};

export type ReaderBlock =
  | { type: "heading"; level: number; segments: ReaderSegment[]; style?: StyleMap }
  | { type: "text"; bullet: boolean; marker?: string; segments: ReaderSegment[]; style?: StyleMap }
  | { type: "image"; src: string; alt: string; style?: StyleMap }
  | { type: "table"; rows: { cells: ReaderCell[]; style?: StyleMap }[]; style?: StyleMap }
  | { type: "box"; blocks: ReaderBlock[]; style?: StyleMap }
  | { type: "pre"; text: string; style?: StyleMap }
  | { type: "rule"; style?: StyleMap };

export type BrowserPage = {
  mode: "reader" | "local";
  url: string;
  title: string;
  blocks: ReaderBlock[];
  /** サイト側が iframe 埋め込み（そのまま表示）を許可しているか */
  embedAllowed: boolean;
  /** ローカル HTML のときだけ。body の見た目 */
  bodyStyle?: StyleMap;
  /** ローカル HTML のときだけ。取り除いたスクリプトの数 */
  scriptsRemoved?: number;
  /** ローカル HTML のときだけ。読み込まなかった外部スタイルシートの数 */
  externalStylesSkipped?: number;
  /** ローカル HTML のときだけ。見つからなかった相対参照 */
  missingRefs?: string[];
  /** ローカル HTML のときだけ。画像など、画面側で中身を読む項目 */
  assets?: { id: string; name: string }[];
  /** ローカル HTML のときだけ。大きすぎて途中で切ったか */
  truncated?: boolean;
};

const MAX_BYTES = 2_000_000;
const MAX_BLOCKS = 500;
const TIMEOUT_MS = 12_000;
const MAX_CHARS = 150_000;

/** 内部ネットワークへの取得を防ぐ（名前解決までは見ないので、明らかなものだけ） */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (!host.includes(".") && !host.includes(":")) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a = 0, b = 0] = v4.slice(1).map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
    );
  }
  if (host.includes(":")) {
    return host === "::1" || host.startsWith("fe8") || host.startsWith("fe9") ||
      host.startsWith("fea") || host.startsWith("feb") || host.startsWith("fc") || host.startsWith("fd");
  }
  return false;
}

function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("URL の形が正しくありません。");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("http / https のページだけ開けます。");
  }
  if (isPrivateHost(url.hostname)) {
    throw new Error("内部ネットワークのアドレスは開けません。");
  }
  return url;
}

/** iframe への埋め込みがサイト側で禁止されているか */
function frameBlocked(headers: Headers): boolean {
  const xfo = headers.get("x-frame-options")?.toLowerCase() ?? "";
  if (xfo.includes("deny") || xfo.includes("sameorigin")) return true;
  const csp = headers.get("content-security-policy") ?? "";
  for (const directive of csp.split(";")) {
    const parts = directive.trim().split(/\s+/);
    if (parts[0]?.toLowerCase() === "frame-ancestors") {
      // * があればどこからでも埋め込める。それ以外はこの画面からは埋め込めない
      return !parts.slice(1).includes("*");
    }
  }
  return false;
}

async function readCapped(response: Response): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      chunks.push(value.slice(0, value.byteLength - (total - MAX_BYTES)));
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function decodeHtml(bytes: Uint8Array, contentType: string): string {
  let charset = contentType.match(/charset=([\w-]+)/i)?.[1];
  if (!charset) {
    const head = new TextDecoder("ascii").decode(bytes.slice(0, 4096));
    charset = head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  }
  try {
    const Decoder = TextDecoder as new (label?: string) => TextDecoder;
    return new Decoder(charset || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®",
  trade: "™", hellip: "…", mdash: "—", ndash: "–", laquo: "«", raquo: "»",
  middot: "·", bull: "•", yen: "¥", deg: "°", times: "×", divide: "÷", plusmn: "±",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", sbquo: "‚", bdquo: "„",
  prime: "′", Prime: "″", larr: "←", uarr: "↑", rarr: "→", darr: "↓", harr: "↔",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", pi: "π", sigma: "σ", omega: "ω",
  le: "≤", ge: "≥", ne: "≠", asymp: "≈", infin: "∞", radic: "√", prop: "∝",
  part: "∂", int: "∫", sum: "∑", prod: "∏", minus: "−", lowast: "∗", permil: "‰",
  euro: "€", pound: "£", cent: "¢", curren: "¤", sect: "§", para: "¶", dagger: "†",
  Dagger: "‡", oline: "‾", frasl: "⁄", ensp: " ", emsp: " ", thinsp: " ", zwnj: "", zwj: "",
  lrm: "", rlm: "", shy: "", macr: "¯", acute: "´", cedil: "¸", uml: "¨", ordf: "ª", ordm: "º",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

export function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value === undefined ? null : decodeEntities(value);
}

function resolveUrl(raw: string | null, base: URL): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

const SKIP_TAGS = new Set([
  "script", "style", "noscript", "svg", "iframe", "form", "button", "select",
  "textarea", "nav", "header", "footer", "aside", "template", "canvas",
  "video", "audio", "object", "map", "dialog",
]);
const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "param", "source", "track", "wbr",
]);
const BLOCK_TAGS = new Set([
  "p", "div", "section", "article", "main", "li", "ul", "ol", "tr", "td", "th",
  "blockquote", "figcaption", "figure", "pre", "table", "dl", "dt", "dd", "hr",
  "address", "details", "summary", "fieldset", "legend",
]);

function imageSrc(tagText: string, base: URL): string | null {
  const width = Number(attr(tagText, "width"));
  const height = Number(attr(tagText, "height"));
  if ((width > 0 && width <= 2) || (height > 0 && height <= 2)) return null;
  const direct = resolveUrl(attr(tagText, "src"), base) ??
    resolveUrl(attr(tagText, "data-src"), base) ??
    resolveUrl(attr(tagText, "data-original"), base) ??
    resolveUrl(attr(tagText, "data-lazy-src"), base);
  if (direct) return direct;
  const srcset = attr(tagText, "srcset") ?? attr(tagText, "data-srcset");
  if (srcset) {
    // 候補のうち一番大きい幅のものを選ぶ（URL に空白は入らない前提）
    let best: string | null = null;
    let bestWidth = -1;
    for (const candidate of srcset.split(",")) {
      const parts = candidate.trim().split(/\s+/);
      const url = resolveUrl(parts[0] ?? null, base);
      if (!url) continue;
      const w = Number((parts[1] ?? "").replace(/w$/, "")) || 0;
      if (w >= bestWidth) {
        bestWidth = w;
        best = url;
      }
    }
    return best;
  }
  return null;
}

function parseBlocks(body: string, base: URL): ReaderBlock[] {
  const blocks: ReaderBlock[] = [];
  let segments: ReaderSegment[] = [];
  let headingLevel = 0;
  let bullet = false;
  let linkHref: string | null = null;
  let skipStack: string[] = [];
  let lastText = "";
  let totalChars = 0;

  const flush = () => {
    const cleaned = segments
      .map((s) => ({ ...s, text: s.text.replace(/\s+/g, " ") }))
      .filter((s) => s.text.trim());
    segments = [];
    const text = cleaned.map((s) => s.text).join("").trim();
    const wasHeading = headingLevel;
    const wasBullet = bullet;
    headingLevel = 0;
    bullet = false;
    if (!text || text === lastText) return;
    lastText = text;
    if (blocks.length >= MAX_BLOCKS || totalChars >= MAX_CHARS) return;
    totalChars += text.length;
    cleaned[0]!.text = cleaned[0]!.text.replace(/^\s+/, "");
    cleaned[cleaned.length - 1]!.text = cleaned[cleaned.length - 1]!.text.replace(/\s+$/, "");
    if (wasHeading) blocks.push({ type: "heading", level: wasHeading, segments: cleaned });
    else blocks.push({ type: "text", bullet: wasBullet, segments: cleaned });
  };

  const pushText = (raw: string) => {
    if (skipStack.length) return;
    const text = decodeEntities(raw);
    if (!text) return;
    const last = segments[segments.length - 1];
    if (last && last.href === linkHref) last.text = (last.text + text).slice(0, 8000);
    else segments.push({ text: text.slice(0, 8000), href: linkHref });
  };

  const tokenPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(body)) !== null) {
    const [, closing, rawName, attrs, text] = match;
    if (text !== undefined) {
      pushText(text);
      continue;
    }
    const name = (rawName ?? "").toLowerCase();
    const tagText = `<${closing ?? ""}${name}${attrs ?? ""}>`;
    const selfClosing = /\/>$/.test(tagText) || VOID_TAGS.has(name);

    if (skipStack.length) {
      if (closing) {
        const at = skipStack.lastIndexOf(name);
        if (at >= 0) skipStack = skipStack.slice(0, at);
      } else if (!selfClosing) {
        skipStack.push(name);
      }
      continue;
    }
    const hidden =
      !closing &&
      (/\shidden(\s|=|>|\/)/i.test(tagText) ||
        /aria-hidden\s*=\s*["']true["']/i.test(tagText) ||
        /style\s*=\s*["'][^"']*(display\s*:\s*none|visibility\s*:\s*hidden)/i.test(tagText));
    if ((SKIP_TAGS.has(name) || hidden) && !closing) {
      if (!selfClosing) skipStack.push(name);
      continue;
    }
    if (closing && SKIP_TAGS.has(name)) continue;

    if (name === "br") {
      pushText(" ");
    } else if (name === "a") {
      linkHref = closing ? null : resolveUrl(attr(tagText, "href"), base);
    } else if (name === "img" && !closing) {
      const src = imageSrc(tagText, base);
      if (src && blocks.length < MAX_BLOCKS && totalChars < MAX_CHARS) {
        flush();
        if (!blocks.some((b) => b.type === "image" && b.src === src)) {
          blocks.push({ type: "image", src, alt: (attr(tagText, "alt") ?? "").slice(0, 200) });
        }
        lastText = "";
      }
    } else if (/^h[1-6]$/.test(name)) {
      flush();
      if (!closing) headingLevel = Number(name[1]);
    } else if (name === "li" && !closing) {
      flush();
      bullet = true;
    } else if (BLOCK_TAGS.has(name)) {
      flush();
    }
  }
  flush();
  return blocks;
}

function blocksTextLength(blocks: ReaderBlock[]): number {
  return blocks.reduce(
    (n, b) =>
      n +
      (b.type === "heading" || b.type === "text"
        ? b.segments.reduce((m, s) => m + s.text.length, 0)
        : 0),
    0,
  );
}

/** HTML を読み取り表示のブロック列に分解する。タグや属性は一切そのまま返さない */
export function parseReader(html: string, pageUrl: URL): { title: string; blocks: ReaderBlock[] } {
  const cleanTitle = (raw: string) =>
    decodeEntities(raw.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 300);
  let title = cleanTitle(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  if (!title) {
    const og = html.match(/<meta\b[^>]*property\s*=\s*["']og:title["'][^>]*>/i)?.[0] ??
      html.match(/<meta\b[^>]*name\s*=\s*["']twitter:title["'][^>]*>/i)?.[0];
    if (og) title = cleanTitle(attr(og, "content") ?? "");
  }

  const baseHref = html.match(/<base\b[^>]*>/i)?.[0];
  const base = (() => {
    const href = baseHref ? attr(baseHref, "href") : null;
    try {
      return href ? new URL(href, pageUrl) : pageUrl;
    } catch {
      return pageUrl;
    }
  })();

  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<![^>]*>/g, " ")
    .replace(/<\?[\s\S]*?\?>/g, " ")
    .replace(/<head\b[\s\S]*?<\/head>/i, " ");

  // 本文らしい <main> があればそこを優先し、メニュー類を避ける。
  // 中身が薄ければページ全体から取り直して多い方を使う。
  let blocks: ReaderBlock[] | null = null;
  const main = body.match(/<main\b[^>]*>([\s\S]*)<\/main>/i)?.[1];
  if (main) {
    const mainBlocks = parseBlocks(main, base);
    if (blocksTextLength(mainBlocks) >= 200) blocks = mainBlocks;
  }
  if (!blocks) {
    const all = parseBlocks(body, base);
    if (main) {
      const mainBlocks = parseBlocks(main, base);
      blocks = blocksTextLength(mainBlocks) > blocksTextLength(all) ? mainBlocks : all;
    } else {
      blocks = all;
    }
  }

  if (blocksTextLength(blocks) < 300) {
    const extra: ReaderBlock[] = [];
    const descTag =
      html.match(/<meta\b[^>]*property\s*=\s*["']og:description["'][^>]*>/i)?.[0] ??
      html.match(/<meta\b[^>]*name\s*=\s*["']description["'][^>]*>/i)?.[0];
    const description = descTag ? cleanTitle(attr(descTag, "content") ?? "") : "";
    if (description.length >= 20) {
      extra.push({ type: "text", bullet: false, segments: [{ text: description, href: null }] });
    }
    for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const data: unknown = JSON.parse(decodeEntities(m[1] ?? ""));
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          const bodyText =
            item && typeof item === "object" && "articleBody" in item
              ? String((item as { articleBody: unknown }).articleBody ?? "")
              : "";
          for (const para of bodyText.split(/\n+/).map((t) => t.trim()).filter((t) => t.length >= 20).slice(0, 50)) {
            extra.push({ type: "text", bullet: false, segments: [{ text: para.slice(0, 4000), href: null }] });
          }
        }
      } catch {
        // 壊れた JSON-LD は無視する
      }
    }
    if (extra.length) blocks = [...extra, ...blocks].slice(0, MAX_BLOCKS);
  }

  if (!title) {
    const heading = blocks.find((b) => b.type === "heading");
    if (heading && heading.type === "heading") {
      title = heading.segments.map((s) => s.text).join("").trim().slice(0, 300);
    }
  }
  return { title, blocks };
}

const USER_AGENTS = [
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 MuseOSBrowser/1.0",
  "Mozilla/5.0 (compatible; MuseOSBrowser/1.0)",
];

/** リダイレクトを1つずつ確かめながら取得する（内部アドレスへの転送を防ぐ） */
async function fetchFollowing(start: URL, userAgent: string): Promise<{ response: Response; finalUrl: URL }> {
  let current = start;
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetch(current.href, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        accept: "text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5",
        "accept-language": "ja,en;q=0.8",
        "user-agent": userAgent,
      },
    });
    const location = response.headers.get("location");
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      await response.body?.cancel().catch(() => undefined);
      current = checkUrl(new URL(location, current).href);
      continue;
    }
    return { response, finalUrl: current };
  }
  throw new Error("転送が多すぎてページを開けませんでした。");
}

function statusReason(status: number): string {
  if (status === 401 || status === 403) return `サイトにアクセスを拒否されました（${status}）。地域や自動取得の制限、またはログインが必要なページかもしれません。`;
  if (status === 404 || status === 410) return `ページが見つかりませんでした（${status}）。アドレスを確かめてください。`;
  if (status === 429) return "サイトが混み合っていて取得できませんでした（429）。少し待ってからお試しください。";
  if (status >= 500) return `サイト側でエラーが起きています（${status}）。少し待ってからお試しください。`;
  return `ページを取得できませんでした（${status}）。`;
}

export async function fetchBrowserPage(rawUrl: string): Promise<BrowserPage> {
  const url = checkUrl(rawUrl);
  let fetched: { response: Response; finalUrl: URL } | null = null;
  let lastError: Error | null = null;
  for (const [attempt, userAgent] of USER_AGENTS.entries()) {
    try {
      const result = await fetchFollowing(url, userAgent);
      // 拒否系の応答は、名乗りを変えてもう一度だけ試す
      if ([401, 403, 406, 429].includes(result.response.status) && attempt === 0) {
        await result.response.body?.cancel().catch(() => undefined);
        continue;
      }
      fetched = result;
      break;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (/内部ネットワーク|http \/ https|URL の形|転送が多すぎ/.test(lastError.message)) throw lastError;
    }
  }
  if (!fetched) {
    throw new Error("ページを取得できませんでした。接続を確かめて、もう一度お試しください。");
  }
  const { response, finalUrl } = fetched;
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(statusReason(response.status));
  }
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  const bytes = await readCapped(response);
  const looksHtml = /^\s*(<!doctype|<html|<head|<body|<div|<p[\s>]|<article|<main)/i.test(
    new TextDecoder("utf-8").decode(bytes.slice(0, 1024)),
  );
  if (contentType && !/text\/html|application\/xhtml|text\/plain/.test(contentType) && !looksHtml) {
    const kind = contentType.includes("pdf")
      ? "PDF"
      : contentType.startsWith("image/")
        ? "画像"
        : contentType.startsWith("video/")
          ? "動画"
          : contentType.startsWith("audio/")
            ? "音声"
            : "ファイル";
    throw new Error(`このアドレスは${kind}のため、読み取り表示にできません。`);
  }
  const text = decodeHtml(bytes, contentType);
  let title: string;
  let blocks: ReaderBlock[];
  if (/text\/plain/.test(contentType) && !looksHtml) {
    title = finalUrl.hostname;
    blocks = text
      .split(/\n{2,}/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, MAX_BLOCKS)
      .map((line) => ({ type: "text" as const, bullet: false, segments: [{ text: line.slice(0, 8000), href: null }] }));
  } else {
    ({ title, blocks } = parseReader(text, finalUrl));
  }
  const embedAllowed = !frameBlocked(response.headers);
  if (blocksTextLength(blocks) < 120) {
    // 空白や薄い表示のままにしない。理由を本文として出し、
    // 「そのまま表示」（許可サイトのみ）と「新しいタブで開く」は画面側が付ける
    blocks = [
      ...blocks,
      {
        type: "text",
        bullet: false,
        segments: [
          {
            text: embedAllowed
              ? "このページは、スクリプトで中身を作る作りか、自動取得を避ける仕組みのため、読み取り表示では本文をほとんど取り出せませんでした。「そのまま表示」に切り替えるか、「新しいタブで開く」から元のページを開いてください。"
              : "このページは、スクリプトで中身を作る作りか、自動取得を避ける仕組みのため、読み取り表示では本文をほとんど取り出せませんでした。埋め込みも禁止されているため、「新しいタブで開く」から元のページを開いてください。",
            href: null,
          },
        ],
      },
    ];
  }
  return { mode: "reader", url: finalUrl.href, title: title || finalUrl.hostname, blocks, embedAllowed };
}
