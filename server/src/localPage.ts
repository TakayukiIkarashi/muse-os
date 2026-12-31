// ワークスペース内の HTML を、スクリプトを実行せずに読み取り表示の
// ブロック列へ分解する（browserPage.ts の読み取り表示と同じ形）。
// 見出し・段落・表・画像・リンクに加え、style 要素・相対参照の CSS
// ファイル・style 属性の見た目（色・文字サイズ・配置など）を反映する。
// script は取り除いて数だけ返し、イベント属性や javascript: リンクは
// 一切通さない。相対参照はワークスペース内から解決する（hooks 経由）。

import {
  decodeEntities,
  type ReaderBlock,
  type ReaderCell,
  type ReaderSegment,
  type StyleMap,
} from "./browserPage";

export type LocalRef =
  | { kind: "file"; path: string; id: string; name: string }
  | { kind: "folder"; path: string }
  | { kind: "web"; url: string }
  | { kind: "missing"; ref: string; path: string | null }
  | { kind: "none" };

export interface LocalHooks {
  /** ref を fromDir（"v:/a/b/" 形式のフォルダのパス）から解決する */
  resolveRef(ref: string, fromDir: string): LocalRef;
  /** CSS ファイルの中身。文字として読めなければ null */
  readCss(id: string): Promise<string | null>;
}

export type LocalPage = {
  title: string;
  blocks: ReaderBlock[];
  bodyStyle: StyleMap;
  scriptsRemoved: number;
  externalStylesSkipped: number;
  missingRefs: string[];
  assets: { id: string; name: string }[];
  truncated: boolean;
};

const MAX_BLOCKS = 2000;
const MAX_SEGMENTS = 20000;
const MAX_CHARS = 400_000;
const MAX_CSS_CHARS = 1_000_000;
const MAX_ASSETS = 200;

// ---- HTML を木にする ----

type El = {
  tag: string;
  attrs: Map<string, string>;
  children: (El | string)[];
  parent: El | null;
  /** svg の元の文字列（画像として出すため） */
  raw?: string;
};

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "param", "source", "track", "wbr",
]);
const RAW_TAGS = new Set(["script", "style", "textarea", "title", "xmp", "noembed", "noframes"]);
/** 開始タグで自動的に閉じる要素（省略された終了タグへの対処） */
const AUTO_CLOSE: Record<string, string[]> = {
  p: ["p"], li: ["li"], dt: ["dt", "dd"], dd: ["dt", "dd"],
  td: ["td", "th"], th: ["td", "th"], tr: ["td", "th", "tr"],
  option: ["option"], optgroup: ["option", "optgroup"],
  thead: ["thead", "tbody", "tfoot"], tbody: ["thead", "tbody", "tfoot"],
  tfoot: ["thead", "tbody", "tfoot"], body: ["head"],
};
const P_CLOSERS = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hgroup", "hr", "main", "menu", "nav", "ol", "pre", "section", "table", "ul",
]);

function parseAttrs(text: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const pattern = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(text)) !== null) {
    const name = (m[1] ?? "").toLowerCase();
    if (name && !attrs.has(name)) attrs.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return attrs;
}

function parseHtml(html: string): El {
  const root: El = { tag: "#root", attrs: new Map(), children: [], parent: null };
  const stack: El[] = [root];
  const top = () => stack[stack.length - 1]!;
  const source = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<![^>]*>/g, " ").replace(/<\?[\s\S]*?\?>/g, " ");
  const token = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g;
  let m: RegExpExecArray | null;
  while ((m = token.exec(source)) !== null) {
    const [, closing, rawName, attrText, text] = m;
    if (text !== undefined || rawName === undefined) {
      top().children.push(text ?? "<");
      continue;
    }
    const name = rawName.toLowerCase();
    if (closing) {
      if (name === "br") {
        top().children.push({ tag: "br", attrs: new Map(), children: [], parent: top() });
        continue;
      }
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i]!.tag === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const selfClosing = /\/\s*$/.test(attrText ?? "") || VOID_TAGS.has(name);
    const closes = [...(AUTO_CLOSE[name] ?? []), ...(P_CLOSERS.has(name) ? ["p"] : [])];
    while (stack.length > 1 && closes.includes(top().tag)) stack.pop();
    const el: El = { tag: name, attrs: parseAttrs(attrText ?? ""), children: [], parent: top() };
    top().children.push(el);
    if (selfClosing) {
      if (name === "svg") el.raw = m[0];
      continue;
    }
    if (name === "svg" || name === "math") {
      // 中身は木にせず、元の文字列のまま取り出す（svg は画像として出す）
      const inner = new RegExp(`<${name}(?=[\\s/>])|</${name}\\s*>`, "gi");
      inner.lastIndex = token.lastIndex;
      let depth = 1;
      let end = source.length;
      let im: RegExpExecArray | null;
      while ((im = inner.exec(source)) !== null) {
        depth += im[0].startsWith("</") ? -1 : 1;
        if (depth === 0) {
          end = inner.lastIndex;
          break;
        }
      }
      el.raw = source.slice(m.index, end);
      el.children.push(source.slice(token.lastIndex, Math.max(token.lastIndex, end - name.length - 3)));
      token.lastIndex = end;
      continue;
    }
    if (RAW_TAGS.has(name)) {
      const closeAt = source.toLowerCase().indexOf(`</${name}`, token.lastIndex);
      const rawEnd = closeAt < 0 ? source.length : closeAt;
      el.children.push(source.slice(token.lastIndex, rawEnd));
      if (closeAt < 0) {
        token.lastIndex = source.length;
      } else {
        const gt = source.indexOf(">", closeAt);
        token.lastIndex = gt < 0 ? source.length : gt + 1;
      }
      continue;
    }
    stack.push(el);
  }
  return root;
}

function* walk(el: El): Generator<El> {
  for (const child of el.children) {
    if (typeof child !== "string") {
      yield child;
      yield* walk(child);
    }
  }
}

function textOf(el: El): string {
  let out = "";
  for (const child of el.children) out += typeof child === "string" ? child : textOf(child);
  return out;
}

const collapse = (text: string) =>
  decodeEntities(text.replace(/&nbsp;/gi, "\u00a0")).replace(/[ \t\r\n\f]+/g, " ");

// ---- CSS ----

type Decl = { prop: string; value: string; important: boolean };
type Compound = {
  tag: string | null;
  id: string | null;
  classes: string[];
  attrs: { name: string; op: string; value: string }[];
  pseudos: { name: string; arg: string }[];
  not: Compound | null;
};
type SelectorPart = { compound: Compound; combinator: "desc" | "child" | "adjacent" | "sibling" };
type Rule = { selectors: { parts: SelectorPart[]; specificity: [number, number, number] }[]; decls: Decl[]; order: number };

const LENGTH = /^-?\d*\.?\d+(px|em|rem|%|pt|pc|in|cm|mm|vw|vh|vmin|vmax|ch|ex|svw|svh)?$/;
const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]+\)|hsla?\([\d\s.,%/a-z]+\)|(oklch|lab|lch|color)\([\d\s.,%/a-z-]+\)|[a-z]+)$/i;

const KEYWORD_PROPS: Record<string, string[]> = {
  display: ["block", "inline", "inline-block", "flex", "inline-flex", "grid", "inline-grid", "none", "table", "table-row", "table-cell", "table-caption", "list-item", "flow-root", "contents"],
  position: ["static", "relative"],
  float: ["left", "right", "none"],
  clear: ["left", "right", "both", "none"],
  visibility: ["visible", "hidden", "collapse"],
  overflow: ["visible", "hidden", "auto", "scroll"],
  "overflow-x": ["visible", "hidden", "auto", "scroll"],
  "overflow-y": ["visible", "hidden", "auto", "scroll"],
  "text-align": ["left", "right", "center", "justify", "start", "end"],
  "font-style": ["normal", "italic", "oblique"],
  "white-space": ["normal", "pre", "pre-wrap", "pre-line", "nowrap", "break-spaces"],
  "box-sizing": ["content-box", "border-box"],
  "border-collapse": ["collapse", "separate"],
  "table-layout": ["auto", "fixed"],
  "caption-side": ["top", "bottom"],
  "list-style-type": ["disc", "circle", "square", "decimal", "lower-alpha", "upper-alpha", "lower-roman", "upper-roman", "none"],
  "list-style-position": ["inside", "outside"],
  cursor: ["auto", "default", "pointer", "text", "move", "not-allowed", "wait", "help"],
  "object-fit": ["fill", "contain", "cover", "none", "scale-down"],
  "flex-direction": ["row", "row-reverse", "column", "column-reverse"],
  "flex-wrap": ["nowrap", "wrap", "wrap-reverse"],
  "justify-content": ["flex-start", "flex-end", "center", "space-between", "space-around", "space-evenly", "start", "end", "stretch", "normal"],
  "align-items": ["flex-start", "flex-end", "center", "baseline", "stretch", "start", "end", "normal"],
  "align-content": ["flex-start", "flex-end", "center", "space-between", "space-around", "space-evenly", "stretch", "start", "end", "normal"],
  "align-self": ["auto", "flex-start", "flex-end", "center", "baseline", "stretch", "start", "end"],
  "text-transform": ["none", "uppercase", "lowercase", "capitalize"],
  direction: ["ltr", "rtl"],
  "word-break": ["normal", "break-all", "keep-all", "break-word"],
  "overflow-wrap": ["normal", "break-word", "anywhere"],
  "background-repeat": ["repeat", "no-repeat", "repeat-x", "repeat-y", "space", "round"],
};
const COLOR_PROPS = new Set(["color", "background-color", "border-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "outline-color", "text-decoration-color"]);
const LENGTH_PROPS = new Set([
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "top", "right", "bottom", "left", "font-size", "letter-spacing", "word-spacing",
  "text-indent", "flex-basis", "row-gap", "column-gap",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "outline-width", "outline-offset",
  "margin-inline-start", "margin-inline-end", "margin-block-start", "margin-block-end",
  "padding-inline-start", "padding-inline-end", "padding-block-start", "padding-block-end",
]);
const MULTI_LENGTH_PROPS = new Set(["margin", "padding", "border-radius", "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius", "gap", "border-spacing", "inset", "margin-inline", "margin-block", "padding-inline", "padding-block"]);
const BORDER_PROPS = new Set(["border", "border-top", "border-right", "border-bottom", "border-left", "outline"]);
const BORDER_STYLE_PROPS = new Set(["border-style", "border-top-style", "border-right-style", "border-bottom-style", "border-left-style", "outline-style"]);
const BORDER_STYLES = ["none", "hidden", "solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset"];
const LENGTH_KEYWORDS = ["auto", "normal", "none", "fit-content", "max-content", "min-content", "0"];
const FONT_SIZE_KEYWORDS = ["xx-small", "x-small", "small", "medium", "large", "x-large", "xx-large", "smaller", "larger"];

const camel = (prop: string) => prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

type CssState = {
  hooks: LocalHooks;
  rules: Rule[];
  order: number;
  customProps: Map<string, string>;
  assets: Map<string, string>;
  missingRefs: string[];
  externalStylesSkipped: number;
  cssChars: number;
  imported: Set<string>;
};

function noteMissing(state: CssState, ref: string) {
  if (state.missingRefs.length < 20 && !state.missingRefs.includes(ref)) state.missingRefs.push(ref);
}

function noteAsset(state: CssState, ref: { id: string; name: string }) {
  if (state.assets.size < MAX_ASSETS) state.assets.set(ref.id, ref.name);
}

/** url(...) の中身を、画面で使える形にする。使えなければ null */
function resolveCssUrl(raw: string, dir: string, state: CssState): string | null {
  const ref = raw.trim().replace(/^["']|["']$/g, "");
  if (!ref || /["'()\\<>]/.test(ref)) return null;
  if (/^data:image\//i.test(ref)) return ref.length <= 300_000 ? `url("${ref}")` : null;
  const resolved = state.hooks.resolveRef(ref, dir);
  if (resolved.kind === "file") {
    noteAsset(state, resolved);
    return `url("item:${resolved.id}")`;
  }
  if (resolved.kind === "web" && /^https?:\/\//i.test(resolved.url)) return `url("${resolved.url}")`;
  if (resolved.kind === "missing") noteMissing(state, ref);
  return null;
}

function validValue(prop: string, value: string): boolean {
  if (!value || value.length > 300) return false;
  if (/[<>{}\\]|expression|javascript:|url\(|var\(|@import/i.test(value)) return false;
  const tokens = value.split(/\s+/);
  if (COLOR_PROPS.has(prop)) return tokens.length <= 4 && tokens.every((t) => COLOR.test(t));
  if (prop === "border-width") {
    return tokens.length <= 4 && tokens.every((t) => LENGTH.test(t) || ["thin", "medium", "thick"].includes(t));
  }
  if (KEYWORD_PROPS[prop]) return tokens.every((t) => KEYWORD_PROPS[prop]!.includes(t));
  if (BORDER_STYLE_PROPS.has(prop)) return tokens.every((t) => BORDER_STYLES.includes(t));
  if (LENGTH_PROPS.has(prop)) {
    if (prop === "font-size" && FONT_SIZE_KEYWORDS.includes(value)) return true;
    if (/^(clamp|min|max|calc)\([\d\s.,%a-z+\-*/()]+\)$/i.test(value)) return true;
    return LENGTH.test(value) || LENGTH_KEYWORDS.includes(value);
  }
  if (MULTI_LENGTH_PROPS.has(prop)) {
    return tokens.length <= 8 && tokens.every((t) => LENGTH.test(t) || LENGTH_KEYWORDS.includes(t) || t === "/");
  }
  if (BORDER_PROPS.has(prop)) {
    return tokens.every((t) => LENGTH.test(t) || BORDER_STYLES.includes(t) || COLOR.test(t) || ["thin", "medium", "thick"].includes(t));
  }
  switch (prop) {
    case "font-weight":
      return ["normal", "bold", "bolder", "lighter"].includes(value) || /^[1-9]00$/.test(value);
    case "font-family":
      return /^[\p{L}\p{N}\s,'"_-]+$/u.test(value);
    case "line-height":
      return value === "normal" || LENGTH.test(value);
    case "opacity":
      return /^\d*\.?\d+$/.test(value);
    case "vertical-align":
      return ["baseline", "top", "middle", "bottom", "text-top", "text-bottom", "sub", "super"].includes(value) || LENGTH.test(value);
    case "text-decoration":
    case "text-decoration-line":
      return tokens.every((t) => ["none", "underline", "overline", "line-through", "solid", "double", "dotted", "dashed", "wavy"].includes(t) || COLOR.test(t) || LENGTH.test(t));
    case "background-position":
    case "background-size":
      return tokens.every((t) => LENGTH.test(t) || ["left", "right", "center", "top", "bottom", "cover", "contain", "auto"].includes(t));
    case "flex":
      return tokens.every((t) => /^\d*\.?\d+$/.test(t) || LENGTH.test(t) || ["auto", "none", "content"].includes(t));
    case "flex-grow":
    case "flex-shrink":
    case "order":
      return /^-?\d*\.?\d+$/.test(value);
    case "grid-template-columns":
    case "grid-template-rows":
    case "grid-column":
    case "grid-row":
      return /^[\w\s.,%()/+-]+$/.test(value);
    case "aspect-ratio":
      return value === "auto" || /^\d*\.?\d+\s*\/\s*\d*\.?\d+$/.test(value);
    case "text-shadow":
    case "box-shadow":
      return /^[\w\s.,#%()-]+$/.test(value);
    default:
      return false;
  }
}

/** 宣言の並びを、安全なものだけに絞って展開する（background / font の略記も開く） */
function sanitizeDecls(css: string, dir: string, state: CssState): Decl[] {
  const out: Decl[] = [];
  for (const part of css.split(/;(?![^()]*\))/)) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    let value = part.slice(colon + 1).trim();
    const important = /!important\s*$/i.test(value);
    if (important) value = value.replace(/!important\s*$/i, "").trim();
    if (prop.startsWith("--")) {
      if (/^--[\w-]+$/.test(prop) && value.length <= 300 && !/[<>{}\\]/.test(value)) {
        state.customProps.set(prop, value);
      }
      continue;
    }
    // var(--x, 代わり) を開く
    for (let i = 0; i < 3 && /var\(/i.test(value); i++) {
      value = value.replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/gi, (_, name: string, fallback?: string) =>
        state.customProps.get(name) ?? (fallback ?? "").trim(),
      );
    }
    value = value.replace(/\s+/g, " ");
    if (prop === "background" || prop === "background-image") {
      const urlMatch = value.match(/url\(([^)]*)\)/i);
      const rest = value.replace(/url\([^)]*\)/i, " ").trim();
      if (urlMatch) {
        const resolved = resolveCssUrl(urlMatch[1] ?? "", dir, state);
        if (resolved) out.push({ prop: "backgroundImage", value: resolved, important });
        else if (prop === "background-image") continue;
      } else if (prop === "background-image" && value !== "none") {
        continue;
      }
      if (prop === "background-image") {
        if (value === "none") out.push({ prop: "backgroundImage", value: "none", important });
        continue;
      }
      for (const token of rest.split(/\s+/).filter(Boolean)) {
        if (COLOR.test(token) && !["repeat", "no-repeat", "center", "cover", "contain"].includes(token)) {
          out.push({ prop: "backgroundColor", value: token, important });
        } else if (KEYWORD_PROPS["background-repeat"]!.includes(token)) {
          out.push({ prop: "backgroundRepeat", value: token, important });
        } else if (["cover", "contain"].includes(token)) {
          out.push({ prop: "backgroundSize", value: token, important });
        } else if (["left", "right", "center", "top", "bottom"].includes(token) || LENGTH.test(token)) {
          out.push({ prop: "backgroundPosition", value: token, important });
        }
      }
      continue;
    }
    if (prop === "font") {
      const m = value.match(
        /^(?:(italic|oblique|normal)\s+)?(?:(bold|bolder|lighter|[1-9]00|normal)\s+)?([\d.]+(?:px|em|rem|%|pt)|xx-small|x-small|small|medium|large|x-large|xx-large)(?:\/([\d.]+(?:px|em|rem|%)?|normal))?\s+(.+)$/,
      );
      if (!m) continue;
      if (m[1]) out.push({ prop: "fontStyle", value: m[1], important });
      if (m[2]) out.push({ prop: "fontWeight", value: m[2], important });
      out.push({ prop: "fontSize", value: m[3]!, important });
      if (m[4]) out.push({ prop: "lineHeight", value: m[4], important });
      if (validValue("font-family", m[5]!)) out.push({ prop: "fontFamily", value: m[5]!, important });
      continue;
    }
    if (prop === "list-style") {
      for (const token of value.split(/\s+/)) {
        if (KEYWORD_PROPS["list-style-type"]!.includes(token)) {
          out.push({ prop: "listStyleType", value: token, important });
        }
      }
      continue;
    }
    if (validValue(prop, value)) {
      out.push({ prop: camel(prop), value: prop === "opacity" ? String(Math.min(1, Math.max(0, Number(value)))) : value, important });
    }
  }
  return out;
}

function parseCompound(text: string): Compound | null {
  const compound: Compound = { tag: null, id: null, classes: [], attrs: [], pseudos: [], not: null };
  let rest = text;
  const tagMatch = rest.match(/^(\*|[a-zA-Z][a-zA-Z0-9-]*)/);
  if (tagMatch) {
    compound.tag = tagMatch[1] === "*" ? null : tagMatch[1]!.toLowerCase();
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest) {
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^\.([\w-]+)/))) compound.classes.push(m[1]!);
    else if ((m = rest.match(/^#([\w-]+)/))) compound.id = m[1]!;
    else if ((m = rest.match(/^\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([\w-]+)))?\s*\]/))) {
      compound.attrs.push({ name: m[1]!.toLowerCase(), op: m[2] ?? "", value: m[3] ?? m[4] ?? m[5] ?? "" });
    } else if ((m = rest.match(/^:not\(([^()]*)\)/))) {
      const inner = parseCompound(m[1]!.trim());
      if (!inner) return null;
      compound.not = inner;
    } else if ((m = rest.match(/^:([\w-]+)(?:\(([^()]*)\))?/))) {
      compound.pseudos.push({ name: m[1]!.toLowerCase(), arg: (m[2] ?? "").trim().toLowerCase() });
    } else return null;
    rest = rest.slice(m[0].length);
  }
  return compound;
}

function parseSelector(text: string): { parts: SelectorPart[]; specificity: [number, number, number] } | null {
  const pieces = text.replace(/\s*([>+~])\s*/g, " $1 ").trim().split(/\s+/).filter(Boolean);
  const parts: SelectorPart[] = [];
  let combinator: SelectorPart["combinator"] = "desc";
  const specificity: [number, number, number] = [0, 0, 0];
  for (const piece of pieces) {
    if (piece === ">" || piece === "+" || piece === "~") {
      combinator = piece === ">" ? "child" : piece === "+" ? "adjacent" : "sibling";
      continue;
    }
    const compound = parseCompound(piece);
    if (!compound) return null;
    if (compound.id) specificity[0]++;
    specificity[1] += compound.classes.length + compound.attrs.length + compound.pseudos.length;
    if (compound.tag) specificity[2]++;
    if (compound.not) {
      if (compound.not.id) specificity[0]++;
      specificity[1] += compound.not.classes.length + compound.not.attrs.length;
      if (compound.not.tag) specificity[2]++;
    }
    parts.push({ compound, combinator });
    combinator = "desc";
  }
  return parts.length ? { parts, specificity } : null;
}

async function parseCss(css: string, dir: string, state: CssState, depth: number): Promise<void> {
  state.cssChars += css.length;
  if (state.cssChars > MAX_CSS_CHARS) return;
  let text = css.replace(/\/\*[\s\S]*?\*\//g, " ");
  // @import を先に読み込む（相対参照はワークスペース内から）
  const imports = [...text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?[^;]*;/gi)];
  text = text.replace(/@import\s+(?:url\(\s*)?["']?[^"')\s;]+["']?\s*\)?[^;]*;/gi, " ");
  for (const imp of imports) {
    const ref = imp[1] ?? "";
    const resolved = state.hooks.resolveRef(ref, dir);
    if (resolved.kind === "web") {
      state.externalStylesSkipped++;
    } else if (resolved.kind === "file" && depth < 3 && !state.imported.has(resolved.id)) {
      state.imported.add(resolved.id);
      const inner = await state.hooks.readCss(resolved.id);
      if (inner !== null) {
        await parseCss(inner, resolved.path.replace(/[^/]*$/, ""), state, depth + 1);
      } else noteMissing(state, ref);
    } else if (resolved.kind === "missing") noteMissing(state, ref);
  }
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    if (open < 0) break;
    const prelude = text.slice(i, open).trim();
    let depthBraces = 1;
    let j = open + 1;
    while (j < text.length && depthBraces > 0) {
      if (text[j] === "{") depthBraces++;
      else if (text[j] === "}") depthBraces--;
      j++;
    }
    const body = text.slice(open + 1, j - 1);
    i = j;
    if (!prelude) continue;
    if (prelude.startsWith("@")) {
      const at = prelude.slice(1).split(/[\s(]/)[0]!.toLowerCase();
      if (at === "media" || at === "supports" || at === "layer") {
        // print 向けは出さない。画面の幅の条件は窓の大きさ次第なので適用する
        if (at === "media" && /\bprint\b/.test(prelude) && !/\bscreen\b/.test(prelude)) continue;
        await parseCss(body, dir, state, depth);
      }
      continue;
    }
    const selectors = prelude
      .split(/,(?![^()[\]]*[\])])/)
      .map((s) => parseSelector(s.trim()))
      .filter((s): s is NonNullable<typeof s> => s !== null);
    if (!selectors.length) continue;
    const decls = sanitizeDecls(body, dir, state);
    if (decls.length) state.rules.push({ selectors, decls, order: state.order++ });
  }
}

function elementSiblings(el: El): El[] {
  if (!el.parent) return [el];
  return el.parent.children.filter((c): c is El => typeof c !== "string");
}

function matchCompound(el: El, compound: Compound): boolean {
  if (compound.tag && el.tag !== compound.tag) return false;
  if (compound.id && el.attrs.get("id") !== compound.id) return false;
  const classes = (el.attrs.get("class") ?? "").split(/\s+/);
  if (!compound.classes.every((c) => classes.includes(c))) return false;
  for (const attr of compound.attrs) {
    const value = el.attrs.get(attr.name);
    if (value === undefined) return false;
    if (attr.op === "=" && value !== attr.value) return false;
    if (attr.op === "*=" && !value.includes(attr.value)) return false;
    if (attr.op === "^=" && !value.startsWith(attr.value)) return false;
    if (attr.op === "$=" && !value.endsWith(attr.value)) return false;
    if (attr.op === "~=" && !value.split(/\s+/).includes(attr.value)) return false;
    if (attr.op === "|=" && value !== attr.value && !value.startsWith(`${attr.value}-`)) return false;
  }
  for (const pseudo of compound.pseudos) {
    if (pseudo.name === "root") {
      if (el.tag !== "html") return false;
    } else if (pseudo.name === "link" || pseudo.name === "visited") {
      if (el.tag !== "a" || !el.attrs.has("href")) return false;
    } else if (pseudo.name === "first-child" || pseudo.name === "last-child" || pseudo.name === "nth-child") {
      const siblings = elementSiblings(el);
      const index = siblings.indexOf(el) + 1;
      if (pseudo.name === "first-child" && index !== 1) return false;
      if (pseudo.name === "last-child" && index !== siblings.length) return false;
      if (pseudo.name === "nth-child") {
        const arg = pseudo.arg.replace(/\s+/g, "");
        if (arg === "odd" && index % 2 !== 1) return false;
        else if (arg === "even" && index % 2 !== 0) return false;
        else if (/^\d+$/.test(arg) && index !== Number(arg)) return false;
        else {
          const m = arg.match(/^(-?\d*)n([+-]\d+)?$/);
          if (!m) return false;
          const a = m[1] === "" || m[1] === "+" ? 1 : m[1] === "-" ? -1 : Number(m[1]);
          const b = Number(m[2] ?? 0);
          if (a === 0 ? index !== b : (index - b) % a !== 0 || (index - b) / a < 0) return false;
        }
      }
    } else {
      // :hover など、状態で変わるものは当てない
      return false;
    }
  }
  if (compound.not && matchCompound(el, compound.not)) return false;
  return true;
}

function matchSelector(el: El, parts: SelectorPart[]): boolean {
  const matchFrom = (node: El, at: number): boolean => {
    const part = parts[at]!;
    if (!matchCompound(node, part.compound)) return false;
    if (at === 0) return true;
    const combinator = part.combinator;
    if (combinator === "child") return node.parent !== null && node.parent.tag !== "#root" && matchFrom(node.parent, at - 1);
    if (combinator === "adjacent" || combinator === "sibling") {
      const siblings = elementSiblings(node);
      const index = siblings.indexOf(node);
      if (combinator === "adjacent") return index > 0 && matchFrom(siblings[index - 1]!, at - 1);
      for (let i = index - 1; i >= 0; i--) if (matchFrom(siblings[i]!, at - 1)) return true;
      return false;
    }
    let ancestor = node.parent;
    while (ancestor && ancestor.tag !== "#root") {
      if (matchFrom(ancestor, at - 1)) return true;
      ancestor = ancestor.parent;
    }
    return false;
  };
  return matchFrom(el, parts.length - 1);
}

const INHERITED = new Set([
  "color", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight",
  "letterSpacing", "wordSpacing", "textAlign", "textTransform", "textIndent",
  "whiteSpace", "wordBreak", "overflowWrap", "listStyleType", "listStylePosition",
  "visibility", "cursor", "direction", "borderCollapse", "borderSpacing",
]);

/** ブラウザの既定に近い見た目。作者の指定があればそちらが勝つ */
const UA_CSS = `
body { margin: 8px; }
h1 { font-size: 2em; font-weight: bold; margin: 0.67em 0; }
h2 { font-size: 1.5em; font-weight: bold; margin: 0.83em 0; }
h3 { font-size: 1.17em; font-weight: bold; margin: 1em 0; }
h4 { font-size: 1em; font-weight: bold; margin: 1.33em 0; }
h5 { font-size: 0.83em; font-weight: bold; margin: 1.67em 0; }
h6 { font-size: 0.67em; font-weight: bold; margin: 2.33em 0; }
p { margin: 1em 0; }
ul, ol { margin: 1em 0; padding-left: 2em; }
ul { list-style-type: disc; }
ol { list-style-type: decimal; }
dl { margin: 1em 0; }
dt { font-weight: bold; }
dd { margin-left: 2em; }
blockquote { margin: 1em 2em; }
figure { margin: 1em 2em; }
figcaption { font-size: 0.9em; }
pre { font-family: monospace; margin: 1em 0; }
code, kbd, samp { font-family: monospace; }
b, strong { font-weight: bold; }
i, em, cite, var, dfn { font-style: italic; }
small { font-size: 0.83em; }
big { font-size: 1.17em; }
sub { vertical-align: sub; font-size: 0.75em; }
sup { vertical-align: super; font-size: 0.75em; }
mark { background-color: #ffff00; color: #000000; }
u, ins { text-decoration: underline; }
s, strike, del { text-decoration: line-through; }
a { color: #0645ad; text-decoration: underline; }
hr { border: none; border-top: 1px solid #999999; margin: 0.8em 0; }
table { border-collapse: separate; border-spacing: 2px; }
th { font-weight: bold; text-align: center; }
td, th { padding: 1px; }
fieldset { border: 1px solid #999999; margin: 0 2px; padding: 0.35em 0.75em 0.625em; }
legend { padding: 0 2px; }
summary { font-weight: bold; }
center { text-align: center; }
address { font-style: italic; }
`;

// ---- 見た目の計算（カスケード） ----

type PageState = CssState & {
  pagePath: string;
  baseDir: string;
  ownCache: Map<El, StyleMap>;
  effectiveCache: Map<El, StyleMap>;
  scriptsRemoved: number;
  blockCount: number;
  segmentCount: number;
  charCount: number;
  truncated: boolean;
};

const FONT_SIZE_PX = [10, 13, 16, 18, 24, 32, 48];

/** bgcolor や align のような古い属性を、弱い見た目の指定に直す */
function presentationalDecls(el: El, state: PageState): Decl[] {
  const out: Decl[] = [];
  const push = (prop: string, value: string) => out.push({ prop, value, important: false });
  const a = el.attrs;
  if (a.has("bgcolor") && COLOR.test(a.get("bgcolor")!)) push("backgroundColor", a.get("bgcolor")!);
  if (a.has("background")) {
    const resolved = resolveCssUrl(a.get("background")!, state.baseDir, state);
    if (resolved) push("backgroundImage", resolved);
  }
  const align = (a.get("align") ?? "").toLowerCase();
  if (align) {
    if (el.tag === "table") {
      if (align === "center") { push("marginLeft", "auto"); push("marginRight", "auto"); }
      else if (align === "left" || align === "right") push("float", align);
    } else if (el.tag === "img") {
      if (align === "left" || align === "right") push("float", align);
      else if (["top", "middle", "bottom"].includes(align)) push("verticalAlign", align);
    } else if (["left", "right", "center", "justify"].includes(align)) {
      push("textAlign", align);
    }
  }
  const valign = (a.get("valign") ?? "").toLowerCase();
  if (["top", "middle", "bottom", "baseline"].includes(valign)) push("verticalAlign", valign);
  for (const dim of ["width", "height"] as const) {
    const raw = a.get(dim);
    if (raw && ["img", "table", "td", "th", "col", "hr", "input"].includes(el.tag)) {
      const value = /^\d+$/.test(raw.trim()) ? `${raw.trim()}px` : raw.trim();
      if (LENGTH.test(value)) push(dim, value);
    }
  }
  if (el.tag === "font") {
    if (a.has("color") && COLOR.test(a.get("color")!)) push("color", a.get("color")!);
    if (a.has("face") && validValue("font-family", a.get("face")!)) push("fontFamily", a.get("face")!);
    const size = a.get("size")?.trim() ?? "";
    const rel = size.match(/^([+-])(\d+)$/);
    const abs = size.match(/^(\d+)$/);
    const level = rel ? 3 + (rel[1] === "+" ? 1 : -1) * Number(rel[2]) : abs ? Number(abs[1]) : 0;
    if (level >= 1 && level <= 7) push("fontSize", `${FONT_SIZE_PX[level - 1]}px`);
  }
  if (el.tag === "body" && a.has("text") && COLOR.test(a.get("text")!)) push("color", a.get("text")!);
  if (a.has("nowrap")) push("whiteSpace", "nowrap");
  if (a.has("dir") && ["ltr", "rtl"].includes(a.get("dir")!.toLowerCase())) {
    push("direction", a.get("dir")!.toLowerCase());
  }
  if (el.tag === "br") {
    const clear = (a.get("clear") ?? "").toLowerCase();
    if (["left", "right", "all", "both"].includes(clear)) push("clear", clear === "all" ? "both" : clear);
  }
  if (el.tag === "img") {
    const border = a.get("border")?.trim() ?? "";
    if (/^\d+$/.test(border) && Number(border) > 0) {
      push("borderWidth", `${border}px`);
      push("borderStyle", "solid");
    }
    for (const [attr, props] of [["hspace", ["marginLeft", "marginRight"]], ["vspace", ["marginTop", "marginBottom"]]] as const) {
      const raw = a.get(attr)?.trim() ?? "";
      if (/^\d+$/.test(raw)) for (const prop of props) push(prop, `${raw}px`);
    }
  }
  return out;
}

/** 要素そのものへの指定（継承は含まない） */
function ownStyle(el: El, state: PageState): StyleMap {
  const cached = state.ownCache.get(el);
  if (cached) return cached;
  type Weighted = Decl & { inline: boolean; specificity: [number, number, number]; order: number };
  const weighted: Weighted[] = presentationalDecls(el, state).map((d) => ({
    ...d, inline: false, specificity: [0, 0, 0], order: -1000,
  }));
  for (const rule of state.rules) {
    let best: [number, number, number] | null = null;
    for (const selector of rule.selectors) {
      if (matchSelector(el, selector.parts)) {
        if (
          !best ||
          selector.specificity[0] > best[0] ||
          (selector.specificity[0] === best[0] &&
            (selector.specificity[1] > best[1] ||
              (selector.specificity[1] === best[1] && selector.specificity[2] > best[2])))
        ) {
          best = selector.specificity;
        }
      }
    }
    if (best) {
      for (const decl of rule.decls) {
        weighted.push({ ...decl, inline: false, specificity: best, order: rule.order });
      }
    }
  }
  const inline = el.attrs.get("style");
  if (inline) {
    for (const decl of sanitizeDecls(inline, state.baseDir, state)) {
      weighted.push({ ...decl, inline: true, specificity: [0, 0, 0], order: 0 });
    }
  }
  weighted.sort((x, y) => {
    if (x.important !== y.important) return x.important ? 1 : -1;
    if (x.inline !== y.inline) return x.inline ? 1 : -1;
    for (let i = 0; i < 3; i++) {
      if (x.specificity[i] !== y.specificity[i]) return x.specificity[i]! - y.specificity[i]!;
    }
    return x.order - y.order;
  });
  const style: StyleMap = {};
  for (const decl of weighted) style[decl.prop] = decl.value;
  state.ownCache.set(el, style);
  return style;
}

/** 継承を含めた見た目 */
function effectiveStyle(el: El, state: PageState): StyleMap {
  const cached = state.effectiveCache.get(el);
  if (cached) return cached;
  const style: StyleMap = {};
  if (el.parent && el.parent.tag !== "#root") {
    const parent = effectiveStyle(el.parent, state);
    for (const prop of INHERITED) if (parent[prop] !== undefined) style[prop] = parent[prop]!;
  }
  Object.assign(style, ownStyle(el, state));
  state.effectiveCache.set(el, style);
  return style;
}

/**
 * 出力する見た目。継承する指定は、すでに外側の箱で効いているものと同じなら
 * 省く（em や % の二重がけを防ぐ）。継承しない指定は常に出す。
 */
function outputStyle(el: El, state: PageState, emitted: StyleMap): StyleMap | undefined {
  const effective = effectiveStyle(el, state);
  const own = ownStyle(el, state);
  const out: StyleMap = {};
  for (const [prop, value] of Object.entries(effective)) {
    if (INHERITED.has(prop) && emitted[prop] === value && own[prop] === undefined) continue;
    if (INHERITED.has(prop) && emitted[prop] === value && !/em|%/.test(value)) continue;
    out[prop] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function isHidden(el: El, state: PageState): boolean {
  if (el.attrs.has("hidden")) return true;
  const style = effectiveStyle(el, state);
  return style.display === "none" || style.visibility === "hidden";
}

// ---- ブロックへの分解 ----

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "center", "details", "dialog", "div",
  "dl", "dt", "dd", "fieldset", "figcaption", "figure", "footer", "form", "header",
  "hgroup", "legend", "main", "menu", "nav", "section", "summary",
]);
const SEMANTIC_BOX = new Set([
  "article", "aside", "blockquote", "details", "fieldset", "figure", "footer",
  "form", "header", "main", "nav", "section",
]);
const SKIP_TAGS = new Set([
  "script", "style", "link", "meta", "base", "title", "head", "template",
  "object", "embed", "canvas", "map", "area", "param", "source", "track",
]);

type InlineCtx = {
  href: string | null;
  /** 外側のインライン要素の、継承しない指定の重なり */
  ownStack: StyleMap;
};

function countSegment(state: PageState, text: string): boolean {
  state.segmentCount++;
  state.charCount += text.length;
  if (state.segmentCount > MAX_SEGMENTS || state.charCount > MAX_CHARS) {
    state.truncated = true;
    return false;
  }
  return true;
}

function mergeSegments(segments: ReaderSegment[]): ReaderSegment[] {
  const out: ReaderSegment[] = [];
  for (const segment of segments) {
    const last = out[out.length - 1];
    if (
      last && !segment.img && !segment.field && !last.img && !last.field &&
      last.href === segment.href &&
      JSON.stringify(last.style ?? null) === JSON.stringify(segment.style ?? null)
    ) {
      last.text += segment.text;
    } else out.push({ ...segment });
  }
  // 前後の空白だけの断片を落とし、端の空白を整える
  const cleaned = out.filter((s) => s.img || s.field || s.text.trim() || s.text.includes("\n"));
  const first = cleaned.find((s) => !s.img && !s.field);
  if (first) first.text = first.text.replace(/^[ \t]+/, "");
  const lastText = [...cleaned].reverse().find((s) => !s.img && !s.field);
  if (lastText) lastText.text = lastText.text.replace(/[ \t]+$/, "");
  return cleaned.filter((s) => s.img || s.field || s.text.length > 0);
}

function resolveHref(raw: string, state: PageState): string | null {
  const ref = raw.trim();
  if (!ref || /^(javascript|vbscript|data|file|host):/i.test(ref)) return null;
  if (ref.startsWith("#")) return `${state.pagePath}${ref}`;
  const [pathPart, fragment] = ref.split("#", 2) as [string, string?];
  const resolved = state.hooks.resolveRef(pathPart, state.baseDir);
  const suffix = fragment ? `#${fragment}` : "";
  if (resolved.kind === "file" || resolved.kind === "folder") return `${resolved.path}${suffix}`;
  if (resolved.kind === "web") return resolved.url;
  if (resolved.kind === "missing" && resolved.path) return `${resolved.path}${suffix}`;
  if (resolved.kind === "missing") noteMissing(state, pathPart);
  return null;
}

function imageSegment(el: El, state: PageState, emitted: StyleMap): ReaderSegment | null {
  const alt = collapse(el.attrs.get("alt") ?? "").trim().slice(0, 200);
  let ref = el.attrs.get("src")?.trim() ?? "";
  if (!ref) {
    const srcset = el.attrs.get("srcset") ?? "";
    ref = srcset.split(",")[0]?.trim().split(/\s+/)[0] ?? "";
  }
  const style = outputStyle(el, state, emitted);
  if (!ref) return alt ? { text: alt, href: null, style } : null;
  if (/^data:image\//i.test(ref)) {
    return ref.length <= 300_000
      ? { text: "", href: null, img: { src: ref, alt, style } }
      : alt ? { text: alt, href: null, style } : null;
  }
  const resolved = state.hooks.resolveRef(ref, state.baseDir);
  if (resolved.kind === "file") {
    noteAsset(state, resolved);
    return { text: "", href: null, img: { src: `item:${resolved.id}`, alt, style } };
  }
  if (resolved.kind === "web" && /^https?:\/\//i.test(resolved.url)) {
    return { text: "", href: null, img: { src: resolved.url, alt, style } };
  }
  if (resolved.kind === "missing") noteMissing(state, ref);
  return alt ? { text: `［画像: ${alt}］`, href: null, style } : null;
}

function fieldSegment(el: El, state: PageState, emitted: StyleMap): ReaderSegment {
  const style = outputStyle(el, state, emitted);
  if (el.tag === "button") {
    const label = collapse(textOf(el)).trim() || el.attrs.get("value") || "ボタン";
    return { text: label.slice(0, 100), href: null, style, field: "button" };
  }
  if (el.tag === "select") {
    const options = [...walk(el)].filter((n) => n.tag === "option");
    const chosen = options.find((o) => o.attrs.has("selected")) ?? options[0];
    const label = chosen ? collapse(textOf(chosen)).trim() : "";
    return { text: label.slice(0, 100), href: null, style, field: "select" };
  }
  if (el.tag === "textarea") {
    return { text: decodeEntities(textOf(el)).slice(0, 2000), href: null, style, field: "textarea" };
  }
  const type = (el.attrs.get("type") ?? "text").toLowerCase();
  if (type === "checkbox" || type === "radio") {
    return { text: "", href: null, style, field: type, fieldChecked: el.attrs.has("checked") };
  }
  if (type === "submit" || type === "reset" || type === "button") {
    const label = el.attrs.get("value") || (type === "submit" ? "送信" : type === "reset" ? "リセット" : "ボタン");
    return { text: label.slice(0, 100), href: null, style, field: "button" };
  }
  if (type === "hidden") return { text: "", href: null };
  const value = el.attrs.get("value") ?? el.attrs.get("placeholder") ?? "";
  return { text: value.slice(0, 200), href: null, style, field: "input" };
}

/** インライン要素の中身を断片の並びにする */
function inlineSegments(
  el: El,
  state: PageState,
  emitted: StyleMap,
  ctx: InlineCtx,
): ReaderSegment[] {
  const out: ReaderSegment[] = [];
  for (const child of el.children) {
    if (typeof child === "string") {
      const text = collapse(child);
      if (!text) continue;
      if (!countSegment(state, text)) break;
      const style: StyleMap = { ...ctx.ownStack };
      // 継承する指定は、外側のブロックで効いているものと違うときだけ出す
      const effective = effectiveStyle(el, state);
      for (const prop of INHERITED) {
        const value = effective[prop];
        if (value !== undefined && emitted[prop] !== value) style[prop] = value;
      }
      out.push({
        text,
        href: ctx.href,
        style: Object.keys(style).length ? style : undefined,
      });
      continue;
    }
    out.push(...inlineElement(child, state, emitted, ctx));
  }
  return out;
}

function inlineElement(
  el: El,
  state: PageState,
  emitted: StyleMap,
  ctx: InlineCtx,
): ReaderSegment[] {
  if (SKIP_TAGS.has(el.tag) || isHidden(el, state)) return [];
  if (el.tag === "br") return [{ text: "\n", href: null }];
  if (el.tag === "wbr") return [];
  if (el.tag === "img" || (el.tag === "input" && (el.attrs.get("type") ?? "").toLowerCase() === "image")) {
    const segment = imageSegment(el, state, emitted);
    return segment ? [{ ...segment, href: ctx.href }] : [];
  }
  if (el.tag === "picture") {
    const source = el.children.find(
      (c): c is El => typeof c !== "string" && c.tag === "source" && Boolean(c.attrs.get("srcset")),
    );
    const img = el.children.find((c): c is El => typeof c !== "string" && c.tag === "img");
    if (source && img) {
      const merged: El = { ...img, attrs: new Map(img.attrs) };
      merged.attrs.set("srcset", source.attrs.get("srcset")!);
      merged.attrs.delete("src");
      const segment = imageSegment(merged, state, emitted);
      return segment ? [{ ...segment, href: ctx.href }] : [];
    }
    return img ? inlineElement(img, state, emitted, ctx) : [];
  }
  if (el.tag === "svg") {
    const raw = el.raw ?? "";
    if (raw && raw.length <= 200_000 && !/<script/i.test(raw)) {
      const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`;
      return [{
        text: "",
        href: ctx.href,
        img: { src, alt: collapse(el.attrs.get("aria-label") ?? "").trim(), style: outputStyle(el, state, emitted) },
      }];
    }
    return [];
  }
  if (el.tag === "video" || el.tag === "audio") {
    const poster = el.attrs.get("poster");
    if (poster) {
      const fake: El = { tag: "img", attrs: new Map([["src", poster], ["alt", "動画の表紙"]]), children: [], parent: el };
      const segment = imageSegment(fake, state, emitted);
      if (segment) return [segment];
    }
    return [{ text: el.tag === "video" ? "［動画］" : "［音声］", href: null }];
  }
  if (el.tag === "iframe") {
    const src = el.attrs.get("src")?.trim() ?? "";
    const href = src ? resolveHref(src, state) : null;
    return [{ text: `［埋め込みページ${src ? `: ${src}` : ""}］`, href }];
  }
  if (["input", "button", "select", "textarea"].includes(el.tag)) {
    const segment = fieldSegment(el, state, emitted);
    return segment.text || segment.field ? [segment] : [];
  }
  // それ以外は入れ物として中身を出す。継承しない指定（背景や余白など）は重ねる
  const own = ownStyle(el, state);
  const ownStack: StyleMap = { ...ctx.ownStack };
  for (const [prop, value] of Object.entries(own)) {
    if (!INHERITED.has(prop) && prop !== "display") ownStack[prop] = value;
  }
  const href = el.tag === "a" && el.attrs.has("href")
    ? resolveHref(el.attrs.get("href")!, state)
    : ctx.href;
  return inlineSegments(el, state, emitted, { href, ownStack });
}

function isBlockElement(el: El, state: PageState): boolean {
  if (["h1", "h2", "h3", "h4", "h5", "h6", "p", "ul", "ol", "dl", "li", "table", "pre", "hr"].includes(el.tag)) {
    return true;
  }
  const display = ownStyle(el, state).display;
  if (display) return ["block", "flex", "grid", "table", "list-item", "flow-root"].includes(display);
  return BLOCK_TAGS.has(el.tag);
}

type ListCtx = { ordered: boolean; counter: number; styleType: string };

function markerFor(list: ListCtx): string {
  const n = list.counter;
  switch (list.styleType) {
    case "none": return "";
    case "circle": return "◦";
    case "square": return "▪";
    case "decimal": return `${n}.`;
    case "lower-alpha": case "upper-alpha": {
      let value = n;
      let label = "";
      while (value > 0) {
        value--;
        label = String.fromCharCode(97 + (value % 26)) + label;
        value = Math.floor(value / 26);
      }
      return `${list.styleType === "upper-alpha" ? label.toUpperCase() : label}.`;
    }
    case "lower-roman": case "upper-roman": {
      const table: [number, string][] = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
      let value = n;
      let label = "";
      for (const [amount, glyph] of table) {
        while (value >= amount) { label += glyph; value -= amount; }
      }
      return `${list.styleType === "upper-roman" ? label.toUpperCase() : label}.`;
    }
    default: return "•";
  }
}

function tableBlock(el: El, state: PageState, emitted: StyleMap): ReaderBlock[] {
  const rows: { cells: ReaderCell[]; style?: StyleMap }[] = [];
  const colWidths: (string | undefined)[] = [];
  for (const node of walk(el)) {
    if (node.tag === "col") {
      const width = ownStyle(node, state).width;
      const span = Math.min(20, Math.max(1, Number(node.attrs.get("span")) || 1));
      for (let i = 0; i < span; i++) colWidths.push(width);
    }
  }
  const borderAttr = Number(el.attrs.get("border")) || 0;
  const cellPadding = el.attrs.get("cellpadding")?.trim() ?? "";
  const cellEmitted = { ...emitted, ...effectiveStyle(el, state) };
  const collectRows = (node: El) => {
    for (const child of node.children) {
      if (typeof child === "string") continue;
      if (child.tag === "tr") {
        const cells: ReaderCell[] = [];
        let column = 0;
        for (const cell of child.children) {
          if (typeof cell === "string" || (cell.tag !== "td" && cell.tag !== "th")) continue;
          if (isHidden(cell, state)) continue;
          const style = outputStyle(cell, state, cellEmitted) ?? {};
          if (borderAttr > 0 && !style.border && !style.borderWidth) {
            style.border = `${borderAttr}px solid #888888`;
          }
          if (/^\d+$/.test(cellPadding) && !style.padding) style.padding = `${cellPadding}px`;
          if (!style.width && colWidths[column]) style.width = colWidths[column]!;
          const segments = mergeSegments(cellSegments(cell, state, { ...cellEmitted, ...effectiveStyle(cell, state) }));
          cells.push({
            header: cell.tag === "th",
            segments,
            style: Object.keys(style).length ? style : undefined,
            colspan: Math.min(50, Math.max(1, Number(cell.attrs.get("colspan")) || 1)) > 1
              ? Math.min(50, Number(cell.attrs.get("colspan")))
              : undefined,
            rowspan: Math.min(50, Math.max(1, Number(cell.attrs.get("rowspan")) || 1)) > 1
              ? Math.min(50, Number(cell.attrs.get("rowspan")))
              : undefined,
          });
          column += Math.min(50, Math.max(1, Number(cell.attrs.get("colspan")) || 1));
        }
        if (cells.length) rows.push({ cells, style: outputStyle(child, state, cellEmitted) });
      } else if (["thead", "tbody", "tfoot"].includes(child.tag)) {
        collectRows(child);
      }
    }
  };
  collectRows(el);
  const style = outputStyle(el, state, emitted) ?? {};
  const spacing = el.attrs.get("cellspacing")?.trim() ?? "";
  if (/^\d+$/.test(spacing) && !style.borderSpacing) style.borderSpacing = `${spacing}px`;
  if (borderAttr > 0 && !style.border && !style.borderWidth) {
    style.border = `${borderAttr}px solid #888888`;
  }
  const table: ReaderBlock = {
    type: "table",
    rows,
    style: Object.keys(style).length ? style : undefined,
  };
  const caption = el.children.find((c): c is El => typeof c !== "string" && c.tag === "caption");
  if (!caption) return [table];
  const captionSegments = mergeSegments(
    inlineSegments(caption, state, emitted, { href: null, ownStack: {} }),
  );
  return [{
    type: "box",
    blocks: [
      { type: "text", bullet: false, segments: captionSegments, style: outputStyle(caption, state, emitted) },
      table,
    ],
  }];
}

/** セルの中身。ブロックが入っていれば改行でつなぐ */
function cellSegments(el: El, state: PageState, emitted: StyleMap): ReaderSegment[] {
  const out: ReaderSegment[] = [];
  for (const child of el.children) {
    if (typeof child === "string") {
      const text = collapse(child);
      if (text.trim()) out.push({ text, href: null });
      continue;
    }
    if (SKIP_TAGS.has(child.tag) || isHidden(child, state)) continue;
    if (isBlockElement(child, state) && child.tag !== "table") {
      const inner = cellSegments(child, state, emitted);
      if (inner.length) {
        if (out.length) out.push({ text: "\n", href: null });
        out.push(...inner);
      }
    } else if (child.tag === "table") {
      const inner = tableBlock(child, state, emitted);
      const text = inner
        .flatMap((b) => (b.type === "table" ? b.rows.map((r) => r.cells.map((c) => c.segments.map((s) => s.text).join("")).join(" ")) : []))
        .join("\n");
      if (text) out.push({ text, href: null });
    } else {
      out.push(...inlineElement(child, state, emitted, { href: null, ownStack: {} }));
    }
  }
  return out;
}

function blocksOf(el: El, state: PageState, emitted: StyleMap, list: ListCtx | null): ReaderBlock[] {
  const out: ReaderBlock[] = [];
  let run: ReaderSegment[] = [];
  const flushRun = () => {
    const segments = mergeSegments(run);
    run = [];
    if (!segments.length) return;
    // 入れ物の文字寄せなど、継承する指定は段落に付ける
    const effective = effectiveStyle(el, state);
    const style: StyleMap = {};
    for (const prop of INHERITED) {
      if (effective[prop] !== undefined && emitted[prop] !== effective[prop]) style[prop] = effective[prop]!;
    }
    out.push({
      type: "text",
      bullet: false,
      segments,
      style: Object.keys(style).length ? style : undefined,
    });
  };
  const pushBlock = (block: ReaderBlock) => {
    if (state.blockCount >= MAX_BLOCKS) {
      state.truncated = true;
      return;
    }
    state.blockCount++;
    out.push(block);
  };

  for (const child of el.children) {
    if (typeof child === "string") {
      const text = collapse(child);
      // 直接の文字は、段落側に付ける継承の指定で足りる
      if (text && countSegment(state, text)) run.push({ text, href: null });
      continue;
    }
    if (SKIP_TAGS.has(child.tag) || isHidden(child, state)) continue;
    if (!isBlockElement(child, state)) {
      const runEmitted = { ...emitted, ...effectiveStyle(el, state) };
      run.push(...inlineElement(child, state, runEmitted, { href: null, ownStack: {} }));
      continue;
    }
    flushRun();
    const childEmitted = { ...emitted, ...effectiveStyle(child, state) };
    if (/^h[1-6]$/.test(child.tag)) {
      pushBlock({
        type: "heading",
        level: Number(child.tag[1]),
        segments: mergeSegments(inlineSegments(child, state, childEmitted, { href: null, ownStack: {} })),
        style: outputStyle(child, state, emitted),
      });
    } else if (child.tag === "p" || child.tag === "dt" || child.tag === "dd" || child.tag === "summary" || child.tag === "legend" || child.tag === "figcaption") {
      // 中にブロックが混ざる場合は箱として開く
      const hasBlock = child.children.some(
        (c) => typeof c !== "string" && !SKIP_TAGS.has(c.tag) && isBlockElement(c, state),
      );
      if (hasBlock) {
        pushBlock({ type: "box", blocks: blocksOf(child, state, childEmitted, list), style: outputStyle(child, state, emitted) });
      } else {
        const segments = mergeSegments(inlineSegments(child, state, childEmitted, { href: null, ownStack: {} }));
        if (segments.length) {
          pushBlock({ type: "text", bullet: false, segments, style: outputStyle(child, state, emitted) });
        }
      }
    } else if (child.tag === "hr") {
      pushBlock({ type: "rule", style: outputStyle(child, state, emitted) });
    } else if (child.tag === "pre") {
      const text = decodeEntities(textOf(child)).replace(/^\n/, "").replace(/\s+$/, "");
      if (text) {
        state.charCount += text.length;
        pushBlock({ type: "pre", text: text.slice(0, 100_000), style: outputStyle(child, state, emitted) });
      }
    } else if (child.tag === "table") {
      for (const block of tableBlock(child, state, emitted)) pushBlock(block);
    } else if (child.tag === "ul" || child.tag === "ol" || child.tag === "menu") {
      const typeAttr = (child.attrs.get("type") ?? "").toLowerCase();
      const typeMap: Record<string, string> = {
        "1": "decimal", a: "lower-alpha", A: "upper-alpha", i: "lower-roman", I: "upper-roman",
        disc: "disc", circle: "circle", square: "square",
      };
      const styleType = effectiveStyle(child, state).listStyleType ??
        typeMap[child.attrs.get("type") ?? ""] ?? typeMap[typeAttr] ??
        (child.tag === "ol" ? "decimal" : "disc");
      const inner: ListCtx = {
        ordered: child.tag === "ol",
        counter: Math.max(0, Number(child.attrs.get("start")) || 1) - 1,
        styleType,
      };
      pushBlock({
        type: "box",
        blocks: blocksOf(child, state, childEmitted, inner),
        style: outputStyle(child, state, emitted),
      });
    } else if (child.tag === "li") {
      const value = Number(child.attrs.get("value"));
      if (list) list.counter = Number.isFinite(value) && child.attrs.has("value") ? value : list.counter + 1;
      const liType = effectiveStyle(child, state).listStyleType;
      const marker = list ? markerFor({ ...list, styleType: liType ?? list.styleType }) : "•";
      const inner = blocksOf(child, state, childEmitted, list);
      const first = inner[0];
      if (first && first.type === "text") {
        pushBlock({
          ...first,
          bullet: true,
          marker,
          style: { ...first.style, ...outputStyle(child, state, emitted) },
        });
        for (const block of inner.slice(1)) pushBlock(block);
      } else {
        pushBlock({ type: "text", bullet: true, marker, segments: [], style: outputStyle(child, state, emitted) });
        for (const block of inner) pushBlock(block);
      }
    } else {
      // 入れ物。見た目の指定か意味のあるタグなら箱にし、そうでなければ開く
      const style = outputStyle(child, state, emitted);
      const inner = blocksOf(child, state, style ? childEmitted : emitted, list);
      if (!inner.length) continue;
      if (style || SEMANTIC_BOX.has(child.tag) || child.attrs.has("class") || child.attrs.has("id")) {
        pushBlock({ type: "box", blocks: inner, style });
      } else {
        for (const block of inner) out.push(block);
      }
    }
  }
  flushRun();
  return out;
}

/**
 * ローカル HTML を分解する。pagePath は正規化済みの "v:/..." パス。
 * スクリプトは実行せず取り除き、数を返す。
 */
export async function parseLocalPage(
  html: string,
  pagePath: string,
  hooks: LocalHooks,
): Promise<LocalPage> {
  const root = parseHtml(html);
  const pageDir = pagePath.replace(/[^/]*$/, "");
  const state: PageState = {
    hooks,
    rules: [],
    order: -100,
    customProps: new Map(),
    assets: new Map(),
    missingRefs: [],
    externalStylesSkipped: 0,
    cssChars: 0,
    imported: new Set(),
    pagePath,
    baseDir: pageDir,
    ownCache: new Map(),
    effectiveCache: new Map(),
    scriptsRemoved: 0,
    blockCount: 0,
    segmentCount: 0,
    charCount: 0,
    truncated: false,
  };

  const htmlEl = [...walk(root)].find((el) => el.tag === "html") ?? root;
  const bodyEl = [...walk(root)].find((el) => el.tag === "body") ?? htmlEl;
  const titleEl = [...walk(root)].find((el) => el.tag === "title");
  let title = titleEl ? collapse(textOf(titleEl)).trim().slice(0, 300) : "";

  // <base href> があれば相対参照の起点にする（ワークスペース内だけ）
  const baseEl = [...walk(root)].find((el) => el.tag === "base" && el.attrs.get("href"));
  if (baseEl) {
    const resolved = hooks.resolveRef(baseEl.attrs.get("href")!, pageDir);
    if (resolved.kind === "folder") state.baseDir = resolved.path;
    else if (resolved.kind === "file") state.baseDir = resolved.path.replace(/[^/]*$/, "");
  }

  state.scriptsRemoved = [...walk(root)].filter((el) => el.tag === "script").length;

  // 既定の見た目 → 作者の CSS（文書の順に、style 要素と相対参照のファイル）
  await parseCss(UA_CSS, pageDir, state, 0);
  state.order = 0;
  const linkColor = bodyEl.attrs.get("link");
  if (linkColor && COLOR.test(linkColor)) {
    await parseCss(`a { color: ${linkColor}; }`, pageDir, state, 0);
  }
  for (const el of walk(root)) {
    if (el.tag === "style") {
      const media = (el.attrs.get("media") ?? "").toLowerCase();
      if (media && /\bprint\b/.test(media) && !/\bscreen\b/.test(media)) continue;
      await parseCss(textOf(el), state.baseDir, state, 0);
    } else if (el.tag === "link") {
      const rel = (el.attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
      const href = el.attrs.get("href")?.trim() ?? "";
      if (!rel.includes("stylesheet") || !href) continue;
      const media = (el.attrs.get("media") ?? "").toLowerCase();
      if (media && /\bprint\b/.test(media) && !/\bscreen\b/.test(media)) continue;
      const resolved = hooks.resolveRef(href, state.baseDir);
      if (resolved.kind === "web") {
        state.externalStylesSkipped++;
      } else if (resolved.kind === "file" && !state.imported.has(resolved.id)) {
        state.imported.add(resolved.id);
        const css = await hooks.readCss(resolved.id);
        if (css !== null) await parseCss(css, resolved.path.replace(/[^/]*$/, ""), state, 0);
        else noteMissing(state, href);
      } else if (resolved.kind === "missing") {
        noteMissing(state, href);
      }
    }
  }

  const bodyStyle = outputStyle(bodyEl, state, {}) ?? {};
  // html 側の背景だけがある場合はそれを使う
  if (!bodyStyle.backgroundColor && !bodyStyle.backgroundImage && htmlEl !== bodyEl) {
    const htmlStyle = ownStyle(htmlEl, state);
    if (htmlStyle.backgroundColor) bodyStyle.backgroundColor = htmlStyle.backgroundColor;
    if (htmlStyle.backgroundImage) bodyStyle.backgroundImage = htmlStyle.backgroundImage;
  }
  // body の margin は、背景が余白まで届くよう padding に移す
  if (bodyStyle.margin && !bodyStyle.padding) {
    bodyStyle.padding = bodyStyle.margin;
    delete bodyStyle.margin;
  }

  const emitted = { ...effectiveStyle(bodyEl, state) };
  const blocks = blocksOf(bodyEl, state, emitted, null);
  if (!title) {
    const heading = blocks.find((b) => b.type === "heading");
    if (heading && heading.type === "heading") {
      title = heading.segments.map((s) => s.text).join("").trim().slice(0, 300);
    }
  }
  return {
    title,
    blocks,
    bodyStyle,
    scriptsRemoved: state.scriptsRemoved,
    externalStylesSkipped: state.externalStylesSkipped,
    missingRefs: state.missingRefs,
    assets: [...state.assets.entries()].map(([id, name]) => ({ id, name })),
    truncated: state.truncated,
  };
}
