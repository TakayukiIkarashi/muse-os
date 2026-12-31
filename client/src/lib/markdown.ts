// Markdown の読み取り。依存を持たず、表示する部品の木を作る。
// 入力の長さにほぼ比例する時間で終わるように、戻り読みで膨らむ正規表現は使わない。

export type Align = "left" | "center" | "right" | null;
export type MdElement =
  | { tag: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "strong" | "em" | "del" | "code" | "blockquote" | "ul" | "thead" | "tbody" | "tr" | "table"; children: MdNode[] }
  | { tag: "ol"; start: number; children: MdNode[] }
  | { tag: "li"; task: boolean; children: MdNode[] }
  | { tag: "th" | "td"; align: Align; children: MdNode[] }
  | { tag: "pre"; text: string }
  | { tag: "link"; href: string; children: MdNode[] }
  | { tag: "image"; alt: string }
  | { tag: "checkbox"; checked: boolean }
  | { tag: "br" | "hr" };
export type MdNode = string | MdElement;

const MAX_DEPTH = 24;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©" };

// ---- 文字の扱い ----

const ENTITY = /&(#[xX][0-9a-fA-F]{1,8}|#[0-9]{1,8}|[a-zA-Z]{1,32});/;
function entity(all: string, code: string) {
  if (code[0] !== "#") return Object.hasOwn(ENTITIES, code) ? ENTITIES[code]! : all;
  const n = code[1] === "x" || code[1] === "X" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
}
const decode = (text: string) => text.replace(new RegExp(ENTITY, "g"), entity);
const PUNCT_ESCAPE = /\\([!-/:-@[-`{-~])/g;
const unescape = (text: string) => text.replace(PUNCT_ESCAPE, "$1");
const isBlank = (line: string) => /^[ \t]*$/.test(line);
const trimStart = (line: string) => line.replace(/^[ \t]+/, "");

// 行頭の空白の幅（タブは 4 の倍数まで）
function indentOf(line: string) {
  let col = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === " ") col++;
    else if (line[i] === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

// 行頭の空白を、指定の幅まで取り除く
function stripIndent(line: string, width: number) {
  let col = 0;
  let i = 0;
  while (col < width && (line[i] === " " || line[i] === "\t")) {
    col += line[i] === "\t" ? 4 - (col % 4) : 1;
    i++;
  }
  return " ".repeat(Math.max(0, col - width)) + line.slice(i);
}

// ---- 行の種類 ----

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE = /^( {0,3})(`{3,}|~{3,})/;
const QUOTE = /^ {0,3}>/;
const MARKER = /^( {0,3})([-+*]|([0-9]{1,9})[.)])(?=[ \t]|$)/;
const TASK = /^\[([ xX])\](?=[ \t])/;

function fenceOpen(line: string) {
  const m = FENCE.exec(line);
  if (!m || (m[2]![0] === "`" && line.indexOf("`", m[0].length) >= 0)) return null;
  return { indent: m[1]!.length, mark: m[2]! };
}

const BLOCK_TAGS =
  "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul";
// 始まりの形と終わりの形。終わりが null のものは、空の行まで
const HTML_BLOCKS: [RegExp, RegExp | null][] = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?=[ \t>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<![A-Za-z]/, />/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
  [new RegExp(`^ {0,3}</?(?:${BLOCK_TAGS})(?=[ \\t]|/?>|$)`, "i"), null],
];
// タグ 1 つ。長さを区切って当てるので、戻り読みは広がらない
const TAG =
  /^<(?:[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?|\/[A-Za-z][A-Za-z0-9-]*\s*)>/;
const MAX_TAG = 1_000;

function htmlBlockEnd(line: string, inParagraph: boolean): RegExp | null | undefined {
  const t = trimStart(line);
  if (t[0] !== "<") return undefined;
  for (const [start, end] of HTML_BLOCKS) if (start.test(line)) return end;
  // 1 行がタグだけのものは、段落の途中では始まらない
  if (inParagraph || indentOf(line) > 3 || t.length > MAX_TAG) return undefined;
  const m = TAG.exec(t);
  return m && isBlank(t.slice(m[0].length)) ? null : undefined;
}

function splitCells(line: string) {
  const text = line.trim();
  const cells: string[] = [];
  let cell = "";
  let from = text[0] === "|" ? 1 : 0;
  let closed = false;
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\" && text[i + 1] === "|") {
      cell += text.slice(from, i);
      from = ++i;
    } else if (text[i] === "|") {
      cells.push((cell + text.slice(from, i)).trim());
      cell = "";
      from = i + 1;
      closed = i === text.length - 1;
    }
  }
  if (!closed) cells.push((cell + text.slice(from)).trim());
  return cells;
}

function tableAlign(header: string, delimiter: string | undefined): Align[] | null {
  if (delimiter === undefined || indentOf(header) > 3 || indentOf(delimiter) > 3) return null;
  if (!/^[ \t|:-]+$/.test(delimiter) || !/[|:]/.test(delimiter) || delimiter.indexOf("-") < 0) return null;
  const marks = splitCells(delimiter);
  if (!marks.every((c) => /^:?-+:?$/.test(c)) || splitCells(header).length !== marks.length) return null;
  return marks.map((c) => {
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
}

// 続いている段落や行を切るもの
function startsBlock(line: string, inParagraph: boolean) {
  if (ATX.test(line) || HR.test(line) || QUOTE.test(line) || fenceOpen(line)) return true;
  const m = MARKER.exec(line);
  if (m && (!inParagraph || (!isBlank(line.slice(m[0].length)) && (m[3] === undefined || m[3] === "1")))) return true;
  return htmlBlockEnd(line, inParagraph) !== undefined;
}

// この行のあとに、印の無い行を段落の続きとして付けられるか
function opensParagraph(line: string) {
  const rest = line.slice(/^(?:[ \t]*>)*[ \t]*/.exec(line)![0].length);
  return rest !== "" && !ATX.test(rest) && !HR.test(rest) && !fenceOpen(rest);
}

// ---- 行のまとまり ----

type Definitions = Map<string, string>;
type Job = { into: MdNode[]; text: string; depth: number };
type Context = { defs: Definitions; jobs: Job[]; tight: { children: MdNode[] }[]; padding: number };

const normalizeLabel = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase().toUpperCase();

// 参照の定義。読めたら使った行の数を返す
function definition(lines: string[], at: number, defs: Definitions) {
  let chunk = lines[at]!;
  for (let i = at + 1; i < at + 5 && i < lines.length && !isBlank(lines[i]!); i++) chunk += `\n${lines[i]}`;
  const head = /^ {0,3}\[((?:[^\\[\]]|\\[\s\S]){1,999})\]:[ \t]*\n?[ \t]*/.exec(chunk);
  if (!head || isBlank(head[1]!)) return 0;
  const dest = /^(?:<([^<>\n]*)>|([^<\s]\S*))/.exec(chunk.slice(head[0].length));
  if (!dest) return 0;
  let end = head[0].length + dest[0].length;
  const after = chunk.slice(end);
  const title = /^(?:[ \t]+\n?|\n)[ \t]*(?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\((?:[^()\\]|\\[\s\S])*\))[ \t]*(?=\n|$)/.exec(after);
  if (title) end += title[0].length;
  else {
    const space = /^[ \t]*(?=\n|$)/.exec(after);
    if (!space) return 0;
    end += space[0].length;
  }
  const key = normalizeLabel(head[1]!);
  if (!defs.has(key)) defs.set(key, dest[1] ?? dest[2]!);
  let used = 1;
  for (let i = 0; i < end; i++) if (chunk[i] === "\n") used++;
  return used;
}

function later(ctx: Context, text: string, depth: number) {
  const into: MdNode[] = [];
  ctx.jobs.push({ into, text, depth });
  return into;
}

// 印の無い続きの行は、下線の形の見出しにしない
const lazy = (line: string) => (SETEXT.test(line) ? `    ${line}` : line);

// gap は、直下のまとまりの間に空の行があったか
function blocks(ctx: Context, lines: string[], depth: number) {
  const out: MdNode[] = [];
  let gap = false;
  let blank = false;
  let count = 0;
  let i = 0;
  // 入れ子が深すぎるものは、書いてあるままの文字にする
  const add = (node: () => MdNode, from: number) => out.push(depth > MAX_DEPTH ? lines.slice(from, i).join("\n") : node());
  while (i < lines.length) {
    const line = lines[i]!;
    const from = i;
    if (isBlank(line)) {
      blank = true;
      i++;
      continue;
    }
    if (blank && count) gap = true;
    blank = false;
    count++;

    if (indentOf(line) >= 4) {
      let end = i;
      while (i < lines.length && (isBlank(lines[i]!) || indentOf(lines[i]!) >= 4)) {
        if (!isBlank(lines[i++]!)) end = i;
      }
      i = end;
      add(() => ({ tag: "pre", text: lines.slice(from, end).map((l) => stripIndent(l, 4)).join("\n") }), from);
      continue;
    }

    const fence = fenceOpen(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length; i++) {
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i]!);
        if (close && close[1]![0] === fence.mark[0] && close[1]!.length >= fence.mark.length) {
          i++;
          break;
        }
        body.push(stripIndent(lines[i]!, fence.indent));
      }
      add(() => ({ tag: "pre", text: body.join("\n") }), from);
      continue;
    }

    const atx = ATX.exec(line);
    if (atx) {
      i++;
      let text = line.slice(atx[0].length).trimEnd();
      let k = text.length;
      while (k > 0 && text[k - 1] === "#") k--;
      if (k === 0 || text[k - 1] === " " || text[k - 1] === "\t") text = text.slice(0, k).trimEnd();
      add(() => ({ tag: `h${atx[1]!.length}` as "h1", children: later(ctx, text, depth + 1) }), from);
      continue;
    }

    if (HR.test(line)) {
      i++;
      add(() => ({ tag: "hr" }), from);
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      let fenced = false;
      let open = false;
      for (; i < lines.length; i++) {
        const l = lines[i]!;
        const m = QUOTE.exec(l);
        if (m) {
          const rest = l.slice(m[0].length);
          const inner = rest[0] === " " ? rest.slice(1) : rest[0] === "\t" ? stripIndent(rest, 1) : rest;
          body.push(inner);
          if (fenceOpen(inner)) fenced = !fenced;
          open = !fenced && opensParagraph(inner);
        } else if (open && !isBlank(l) && !startsBlock(l, true)) body.push(lazy(l));
        else break;
      }
      add(() => ({ tag: "blockquote", children: blocks(ctx, body, depth + 1).out }), from);
      continue;
    }

    if (MARKER.test(line)) {
      i = list(ctx, lines, i, depth, out);
      continue;
    }

    const htmlEnd = htmlBlockEnd(line, false);
    if (htmlEnd !== undefined) {
      if (htmlEnd === null) while (i < lines.length && !isBlank(lines[i]!)) i++;
      else while (i < lines.length && !htmlEnd.test(lines[i++]!));
      out.push(`${lines.slice(from, i).join("\n")}\n`);
      continue;
    }

    if (trimStart(line)[0] === "[") {
      const used = definition(lines, i, ctx.defs);
      if (used) {
        i += used;
        continue;
      }
    }

    const align = tableAlign(line, lines[i + 1]);
    if (align) {
      const rows: string[][] = [];
      for (i += 2; i < lines.length && !isBlank(lines[i]!) && indentOf(lines[i]!) < 4 && !startsBlock(lines[i]!, false); i++) {
        rows.push(splitCells(lines[i]!));
      }
      add(() => table(ctx, splitCells(line), rows, align, depth), from);
      continue;
    }

    // 段落と、下線の形の見出し
    const text = [trimStart(line)];
    let level = 0;
    for (i++; i < lines.length; i++) {
      const l = lines[i]!;
      if (isBlank(l)) break;
      const under = SETEXT.exec(l);
      if (under) {
        level = under[1]![0] === "=" ? 1 : 2;
        i++;
        break;
      }
      if (startsBlock(l, true) || tableAlign(l, lines[i + 1])) break;
      text.push(trimStart(l));
    }
    const body = text.join("\n").trimEnd();
    add(() => ({ tag: level ? (`h${level}` as "h1") : "p", children: later(ctx, body, depth + 1) }), from);
  }
  return { out, gap };
}

function table(ctx: Context, header: string[], rows: string[][], align: Align[], depth: number): MdElement {
  const row = (cells: string[], tag: "th" | "td"): MdElement => {
    const children: MdNode[] = [];
    for (let i = 0; i < align.length; i++) {
      const text = cells[i];
      // 足りない欄は空で埋める。埋める数が入力の長さに比べて多くなりすぎたら埋めない
      if (text === undefined && ctx.padding-- <= 0) break;
      children.push({ tag, align: align[i]!, children: text ? later(ctx, text, depth + 1) : [] });
    }
    return { tag: "tr", children };
  };
  const head: MdElement = { tag: "thead", children: [row(header, "th")] };
  return { tag: "table", children: [head, { tag: "tbody", children: rows.map((cells) => row(cells, "td")) }] };
}

function list(ctx: Context, lines: string[], start: number, depth: number, out: MdNode[]) {
  const first = MARKER.exec(lines[start]!)!;
  const ordered = first[3] !== undefined;
  const kind = first[2]!.slice(-1);
  const items: { lines: string[]; task: boolean; checked: boolean }[] = [];
  let loose = false;
  let i = start;
  let end = start;
  while (i < lines.length) {
    const m = MARKER.exec(lines[i]!);
    if (!m || m[2]!.slice(-1) !== kind || (m[3] !== undefined) !== ordered || HR.test(lines[i]!)) break;
    if (items.length && i > end) loose = true;
    const markerEnd = m[0].length;
    const rest = lines[i]!.slice(markerEnd);
    const spaces = indentOf(rest);
    const used = isBlank(rest) || spaces > 4 ? 1 : spaces;
    const width = markerEnd + used;
    const body = [stripIndent(rest, used)];
    const task = TASK.exec(body[0]!);
    if (task) body[0] = trimStart(body[0]!.slice(task[0].length));
    let fenced = fenceOpen(body[0]!) !== null;
    let open = !fenced && opensParagraph(body[0]!);
    let kept = 1;
    let blank = false;
    for (i++; i < lines.length; i++) {
      const l = lines[i]!;
      if (isBlank(l)) {
        body.push("");
        blank = true;
        continue;
      }
      if (indentOf(l) >= width) {
        const inner = stripIndent(l, width);
        body.push(inner);
        if (fenceOpen(inner)) fenced = !fenced;
        open = !fenced && opensParagraph(inner);
      } else if (!blank && open && !startsBlock(l, false)) body.push(lazy(trimStart(l)));
      else break;
      blank = false;
      kept = body.length;
    }
    // 末尾の空の行は項目に入れない
    end = i - (body.length - kept);
    body.length = kept;
    items.push({ lines: body, task: task !== null, checked: task !== null && task[1] !== " " });
  }
  if (depth > MAX_DEPTH) {
    out.push(lines.slice(start, end).join("\n"));
    return end;
  }
  const parsed = items.map((item) => ({ item, ...blocks(ctx, item.lines, depth + 1) }));
  loose ||= parsed.some((p) => p.gap);
  const children = parsed.map(({ item, out: inner }): MdElement => {
    // チェックの印は、最初の文の頭に置く
    if (item.task) {
      const box: MdElement = { tag: "checkbox", checked: item.checked };
      const head = inner[0];
      if (typeof head === "object" && head.tag === "p") head.children.unshift(box);
      else inner.unshift(box);
    }
    const li: MdElement = { tag: "li", task: item.task, children: inner };
    // 詰めた箇条書きは、中身がそろったあとで段落の枠を外す
    if (!loose) ctx.tight.push(li);
    return li;
  });
  out.push(ordered ? { tag: "ol", start: Number(first[3]), children } : { tag: "ul", children });
  return end;
}

// ---- 行の中 ----

// 読み取り中の部品。from と to は元の文字の位置
type Piece = {
  tag: "text" | "br" | "strong" | "em" | "del" | "code" | "link" | "image";
  from: number;
  to: number;
  value?: string; // 元の文字と違うときの中身（link は行き先、image は代わりの文字）
  head: Piece | null; // 中の部品の最初
  prev: Piece | null;
  next: Piece | null;
};
type Delimiter = {
  piece: Piece;
  char: string;
  at: number;
  size: number; // はじめの長さ
  length: number;
  open: boolean;
  close: boolean;
  prev: Delimiter | null;
  next: Delimiter | null;
};
type Bracket = { piece: Piece; delimiter: Delimiter | null; image: boolean; start: number };

const piece = (tag: Piece["tag"], from: number, to: number, value?: string): Piece => ({ tag, from, to, value, head: null, prev: null, next: null });

// 次に調べる所。メールの宛名は、続きの先頭だけで当てる
const SPECIAL = /[\\`*_~[\]!<&\n]|(?:https?|ftp):\/\/|www\.|(?<![A-Za-z0-9._+-])[A-Za-z0-9._+-]+@/gi;
const DOMAIN = /[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/y;
const URL_HEAD = /(?:(?:https?|ftp):\/\/|www\.)[A-Za-z0-9-]/iy;
const AUTOLINK = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\x00-\x20]*)>/y;
const MAIL_LINK = /<([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>/y;
const ENTITY_AT = new RegExp(ENTITY, "y");
const PUNCTUATION = /[!-/:-@[-`{-~]|[\p{P}\p{S}]/u;

const match = (pattern: RegExp, src: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(src);
};

function skipSpaces(src: string, i: number) {
  while (src[i] === " " || src[i] === "\t" || src[i] === "\n") i++;
  return i;
}

// `](` のあとの行き先と題。読めたら行き先と、`)` の次の位置を返す
function inlineTarget(src: string, at: number): { href: string; end: number } | null {
  let i = skipSpaces(src, at + 1);
  let href: string;
  if (src[i] === "<") {
    let j = i + 1;
    while (j < src.length && src[j] !== ">" && src[j] !== "<" && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
    if (src[j] !== ">") return null;
    href = src.slice(i + 1, j);
    i = j + 1;
  } else {
    let j = i;
    let open = 0;
    for (; j < src.length; j++) {
      const c = src[j]!;
      if (c === "\\" && j + 1 < src.length) j++;
      else if (c <= " ") break;
      else if (c === "(") {
        // かっこの入れ子はここで区切る。区切らないと長さの 2 乗の時間になる
        if (++open > 32) return null;
      } else if (c === ")") {
        if (open === 0) break;
        open--;
      }
    }
    if (open) return null;
    href = src.slice(i, j);
    i = j;
  }
  const spaced = skipSpaces(src, i);
  const quote = src[spaced];
  if (spaced > i && (quote === '"' || quote === "'" || quote === "(")) {
    const closing = quote === "(" ? ")" : quote;
    let j = spaced + 1;
    while (j < src.length && src[j] !== closing && !(quote === "(" && src[j] === "(")) j += src[j] === "\\" ? 2 : 1;
    if (src[j] !== closing) return null;
    i = skipSpaces(src, j + 1);
  } else i = spaced;
  return src[i] === ")" ? { href, end: i + 1 } : null;
}

// 裸の URL の終わり。後ろに付いた約物は含めない
function urlEnd(src: string, from: number, inBracket: boolean) {
  let end = from;
  let open = 0;
  let close = 0;
  for (; end < src.length; end++) {
    const c = src[end]!;
    if (c === "<" || /\s/.test(c) || (inBracket && c === "]")) break;
    if (c === "(") open++;
    else if (c === ")") close++;
  }
  while (end > from) {
    const c = src[end - 1]!;
    if (c === ";") {
      // 実体の形（&amp; など）は、まとめて URL の外に置く
      let at = end - 2;
      while (at > from && /[#A-Za-z0-9]/.test(src[at]!)) at--;
      if (src[at] === "&" && at < end - 2) {
        end = at;
        continue;
      }
    }
    if (c === ")") {
      if (close <= open) break;
      close--;
    } else if (!"?!.,:;*_~'\"".includes(c)) break;
    end--;
  }
  return end;
}

// 行の中を部品の並びにする。返すのは先頭の番兵
function inline(src: string, defs: Definitions): Piece {
  const root = piece("text", 0, 0);
  let tail = root;
  const push = (node: Piece) => {
    node.prev = tail;
    tail.next = node;
    tail = node;
    return node;
  };
  let textStart = 0;
  const flush = (to: number) => {
    if (to > textStart) push(piece("text", textStart, to));
  };
  const emit = (from: number, node: Piece, next: number) => {
    flush(from);
    push(node);
    textStart = next;
  };
  const link = (from: number, to: number, textFrom: number, textTo: number, href: string) => {
    const node = piece("link", from, to, href);
    node.head = piece("text", textFrom, textTo, src.slice(textFrom, textTo));
    emit(from, node, to);
  };

  let firstDelimiter: Delimiter | null = null;
  let lastDelimiter: Delimiter | null = null;
  const removeDelimiter = (d: Delimiter) => {
    if (d.prev) d.prev.next = d.next;
    else firstDelimiter = d.next;
    if (d.next) d.next.prev = d.prev;
    else lastDelimiter = d.prev;
  };

  // 強調と取り消し線。bottom より後ろの印を組にする
  const emphasis = (bottom: Delimiter | null) => {
    const floor = new Map<string, number>();
    let closer: Delimiter | null = bottom ? bottom.next : firstDelimiter;
    while (closer) {
      if (!closer.close) {
        closer = closer.next;
        continue;
      }
      const key = `${closer.char}${closer.open}${closer.char === "~" ? closer.size : closer.size % 3}`;
      const limit = floor.get(key) ?? -1;
      let opener = closer.prev;
      while (opener && opener !== bottom && opener.at > limit) {
        if (opener.char === closer.char && opener.open) {
          if (closer.char === "~") {
            if (opener.length === closer.length) break;
          } else if (!((opener.close || closer.open) && (opener.size + closer.size) % 3 === 0 && (opener.size % 3 !== 0 || closer.size % 3 !== 0))) break;
        }
        opener = opener.prev;
      }
      if (!opener || opener === bottom || opener.at <= limit) {
        floor.set(key, closer.prev ? closer.prev.at : -1);
        const next: Delimiter | null = closer.next;
        if (!closer.open) removeDelimiter(closer);
        closer = next;
        continue;
      }
      const use = closer.char === "~" ? closer.length : opener.length > 1 && closer.length > 1 ? 2 : 1;
      opener.length -= use;
      closer.length -= use;
      opener.piece.to -= use;
      closer.piece.from += use;
      const node = piece(closer.char === "~" ? "del" : use === 2 ? "strong" : "em", opener.piece.to, closer.piece.from);
      // 組の間の部品を、中身として移す
      node.head = piece("text", 0, 0);
      const first = opener.piece.next!;
      if (first !== closer.piece) {
        node.head.next = first;
        first.prev = node.head;
        closer.piece.prev!.next = null;
      }
      opener.piece.next = node;
      node.prev = opener.piece;
      node.next = closer.piece;
      closer.piece.prev = node;
      opener.next = closer;
      closer.prev = opener;
      if (!opener.length) removeDelimiter(opener);
      if (!closer.length) {
        removeDelimiter(closer);
        closer = closer.next;
      }
    }
    // 残った印は文字のまま
    if (bottom) {
      bottom.next = null;
      lastDelimiter = bottom;
    } else firstDelimiter = lastDelimiter = null;
  };

  const brackets: Bracket[] = [];
  let inactive = 0; // これより下の [ は、リンクの中にリンクを作らないため使わない

  // バッククォートの並びの位置を、長さごとに控える
  const ticks = new Map<number, { at: number[]; next: number }>();
  for (const m of src.matchAll(/`+/g)) {
    const entry = ticks.get(m[0].length) ?? { at: [], next: 0 };
    entry.at.push(m.index);
    ticks.set(m[0].length, entry);
  }

  // HTML の注記などの終わりを、何度も探し直さない
  const ends = new Map<string, number>();
  const endOf = (mark: string, from: number) => {
    let at = ends.get(mark);
    if (at === undefined || (at >= 0 && at < from)) ends.set(mark, (at = src.indexOf(mark, from)));
    return at < 0 ? 0 : at + mark.length;
  };
  const htmlLength = (at: number) => {
    const head = src.slice(at, at + 9);
    let end = 0;
    if (head.startsWith("<!--")) end = endOf("-->", at + 2);
    else if (head.startsWith("<?")) end = endOf("?>", at + 2);
    else if (head === "<![CDATA[") end = endOf("]]>", at + 9);
    else if (/^<![A-Za-z]/.test(head)) end = endOf(">", at + 2);
    else {
      const m = TAG.exec(src.slice(at, at + MAX_TAG));
      return m ? m[0].length : 0;
    }
    return end ? end - at : 0;
  };

  let i = 0;
  while (i < src.length) {
    const found = match(SPECIAL, src, i);
    if (!found) break;
    i = found.index;
    const c = src[i]!;

    if (found[0].length > 1 && found[0].endsWith("@")) {
      const at = i + found[0].length;
      const domain = match(DOMAIN, src, at);
      if (domain && !/[-_]$/.test(domain[0])) {
        const end = at + domain[0].length;
        link(i, end, i, end, `mailto:${src.slice(i, end)}`);
        i = end;
      } else i = at;
    } else if (found[0].length > 1) {
      if (match(URL_HEAD, src, i)) {
        const end = urlEnd(src, i, brackets.length > 0);
        const url = src.slice(i, end);
        link(i, end, i, end, /^www\./i.test(url) ? `http://${url}` : url);
        i = end;
      } else i += found[0].length;
    } else if (c === "\\") {
      const next = src[i + 1] ?? "";
      if (next === "\n") {
        emit(i, piece("br", i, i + 2), i + 2);
        i += 2;
      } else if (/[!-/:-@[-`{-~]/.test(next)) {
        flush(i);
        textStart = i + 1;
        i += 2;
      } else i++;
    } else if (c === "\n") {
      let end = i;
      while (end > textStart && src[end - 1] === " ") end--;
      flush(end);
      if (i - end >= 2) push(piece("br", end, i + 1));
      else push(piece("text", i, i + 1));
      textStart = ++i;
    } else if (c === "`") {
      let end = i;
      while (src[end] === "`") end++;
      const length = end - i;
      const entry = ticks.get(length);
      while (entry && entry.next < entry.at.length && entry.at[entry.next]! < end) entry.next++;
      const close = entry?.at[entry.next];
      if (close === undefined) i = end;
      else {
        let code = src.slice(end, close).replaceAll("\n", " ");
        if (code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) code = code.slice(1, -1);
        emit(i, piece("code", i, close + length, code), close + length);
        i = close + length;
      }
    } else if (c === "*" || c === "_" || c === "~") {
      let end = i;
      while (src[end] === c) end++;
      const before = i ? src[i - 1]! : " ";
      const after = src[end] ?? " ";
      const spaceBefore = /\s/.test(before);
      const spaceAfter = /\s/.test(after);
      const punctBefore = PUNCTUATION.test(before);
      const punctAfter = PUNCTUATION.test(after);
      const left = !spaceAfter && (!punctAfter || spaceBefore || punctBefore);
      const right = !spaceBefore && (!punctBefore || spaceAfter || punctAfter);
      const open = c === "_" ? left && (!right || punctBefore) : left;
      const close = c === "_" ? right && (!left || punctAfter) : right;
      if ((open || close) && (c !== "~" || end - i <= 2)) {
        const node = piece("text", i, end);
        emit(i, node, end);
        const d: Delimiter = { piece: node, char: c, at: i, size: end - i, length: end - i, open, close, prev: lastDelimiter, next: null };
        if (lastDelimiter) lastDelimiter.next = d;
        else firstDelimiter = d;
        lastDelimiter = d;
      }
      i = end;
    } else if (c === "[" || (c === "!" && src[i + 1] === "[")) {
      const image = c === "!";
      const start = i + (image ? 2 : 1);
      const node = piece("text", i, start);
      emit(i, node, start);
      brackets.push({ piece: node, delimiter: lastDelimiter, image, start });
      i = start;
    } else if (c === "]") {
      const top = brackets.pop();
      const usable = top && (top.image || brackets.length >= inactive);
      inactive = Math.min(inactive, brackets.length);
      let target: { href: string; end: number } | null = null;
      if (top && usable) {
        if (src[i + 1] === "(") target = inlineTarget(src, i + 1);
        if (!target && defs.size) {
          let label: string | null = null;
          let end = i + 1;
          const full = src[i + 1] === "[" ? /^\[((?:[^\\[\]]|\\[\s\S]){0,999})\]/.exec(src.slice(i + 1, i + 2003)) : null;
          if (full) {
            end += full[0].length;
            label = full[1] || null;
          }
          if (label === null && i - top.start <= 999) label = src.slice(top.start, i);
          const href = label === null ? undefined : defs.get(normalizeLabel(label));
          if (href !== undefined) target = { href, end };
        }
      }
      if (!top || !target) i++;
      else {
        flush(i);
        emphasis(top.delimiter);
        const node = piece(top.image ? "image" : "link", top.piece.from, target.end);
        const href = decode(unescape(target.href));
        if (top.image) {
          node.value = decode(src.slice(top.start, i).replace(/\\([[\]])/g, "$1")) || href;
        } else {
          node.value = href;
          node.head = piece("text", 0, 0);
          node.head.next = top.piece.next;
          if (node.head.next) node.head.next.prev = node.head;
          inactive = brackets.length;
        }
        tail = top.piece.prev!;
        tail.next = null;
        push(node);
        i = textStart = target.end;
      }
    } else if (c === "<") {
      const auto = match(AUTOLINK, src, i);
      const mail = auto ? null : match(MAIL_LINK, src, i);
      const found = auto ?? mail;
      if (found) {
        const end = i + found[0].length;
        link(i, end, i + 1, end - 1, mail ? `mailto:${found[1]}` : found[1]!);
        i = end;
      } else {
        // HTML のタグは、中も含めて書いてあるままの文字にする
        i += htmlLength(i) || 1;
      }
    } else if (c === "&") {
      const m = match(ENTITY_AT, src, i);
      if (m) {
        const end = i + m[0].length;
        emit(i, piece("text", i, end, entity(m[0], m[1]!)), end);
        i = end;
      } else i++;
    } else i++;
  }
  flush(src.length);
  emphasis(null);
  return root;
}

// 読み取った部品を、表示する木にする。続く文字は 1 つにまとめる
function build(src: string, first: Piece | null, depth: number, inLink: boolean, out: MdNode[]) {
  let text = "";
  const flush = () => {
    if (text) out.push(text);
    text = "";
  };
  const walk = (from: Piece | null) => {
    for (let node = from; node; node = node.next) {
      if (node.tag === "text") text += node.value ?? src.slice(node.from, node.to);
      else if (depth > MAX_DEPTH) text += src.slice(node.from, node.to);
      else if (node.tag === "link" && inLink) walk(node.head);
      else {
        flush();
        if (node.tag === "br") out.push({ tag: "br" });
        else if (node.tag === "image") out.push({ tag: "image", alt: node.value! });
        else if (node.tag === "code") out.push({ tag: "code", children: [node.value!] });
        else {
          const children: MdNode[] = [];
          build(src, node.head, depth + 1, inLink || node.tag === "link", children);
          out.push(node.tag === "link" ? { tag: "link", href: node.value!, children } : { tag: node.tag, children });
        }
      }
    }
  };
  walk(first);
  flush();
}

export function parseMarkdown(source: string): MdNode[] {
  const ctx: Context = { defs: new Map(), jobs: [], tight: [], padding: 10_000 + source.length };
  const { out } = blocks(ctx, source.replace(/\r\n?/g, "\n").split("\n"), 1);
  // 参照の定義は後ろにも書けるので、行の中は全部の行を読んだあとで読む
  for (const job of ctx.jobs) {
    build(job.text, inline(job.text, ctx.defs), job.depth, false, job.into);
  }
  for (const item of ctx.tight) {
    item.children = item.children.flatMap((n) => (typeof n === "object" && n.tag === "p" ? n.children : [n]));
  }
  return out;
}
