// 英語だけのターミナル。入力は字句に分けて許可表と照らし、用意した操作だけを行う。
// シェル・eval・子プロセスは使わず、入力の文字列をどこにも渡さない。
import type { Ctx } from "@hatch/space-sdk";
import { eq } from "drizzle-orm";
import { CONFIG } from "./config";
import { nameKey, normalizePath, restoreBom } from "./policy";
import * as schema from "./schema";
import {
  assertQuota,
  audit,
  chainOf,
  childrenOf,
  copyStatements,
  createEntry,
  getCapacity,
  getDb,
  loadTree,
  moveStatement,
  type Node,
  pathOf,
  Refusal,
  reservedBytes,
  ROOT_ID,
  runBatch,
  subtree,
  trashStatement,
  type Tree,
  usedBytes,
  validName,
} from "./store";

export type Chunk = { t: string; k?: "dir" | "err" };

export type SystemSnapshot = {
  source: string;
  capturedAt: number;
  cpu: { totalPercent: number; perCorePercent: number[] } | null;
  load: [number, number, number] | null;
  memory: {
    totalBytes: number;
    freeBytes: number;
    availableBytes: number;
    buffersBytes: number;
    cachedBytes: number;
    swapTotalBytes: number;
    swapFreeBytes: number;
  } | null;
  uptimeSeconds: number | null;
  disk: { totalBytes: number; freeBytes: number; availableBytes: number } | null;
};

export type TerminalResult = {
  output: Chunk[];
  cwd: string;
  clear: boolean;
  open: { id: string; editor: boolean } | null;
  wrote: boolean;
};

export type TerminalInput = {
  line: string;
  cwd: string;
  history: string[];
  timeZone: string;
  snapshot: () => Promise<SystemSnapshot | null>;
};

// ---- 字句 ----

export type Lexed = { ok: true; words: string[] } | { ok: false; error: string };

/** 1 つの命令を言葉に分ける。引用符の外の記号でシェルの機能にあたるものは断る */
export function tokenize(line: string): Lexed {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  const fail = (error: string): Lexed => ({ ok: false, error });
  const end = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    const next = line[i + 1];
    if (c === " " || c === "\t") end();
    else if (c === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) return fail("unterminated quoted string");
      word += line.slice(i + 1, close);
      inWord = true;
      i = close;
    } else if (c === '"') {
      inWord = true;
      let closed = false;
      for (i++; i < line.length; i++) {
        const d = line[i]!;
        if (d === '"') {
          closed = true;
          break;
        }
        if (d === "\\" && line[i + 1] !== undefined && '"\\$`'.includes(line[i + 1]!)) word += line[++i];
        else if (d === "`" || (d === "$" && line[i + 1] === "(")) return fail("command substitution is not supported");
        else if (d === "$" && /[A-Za-z_{0-9?]/.test(line[i + 1] ?? "")) return fail("variable expansion is not supported");
        else word += d;
      }
      if (!closed) return fail("unterminated quoted string");
    } else if (c === "\\") {
      if (next === undefined) return fail("line continuation is not supported");
      word += next;
      inWord = true;
      i++;
    } else if (c === ";") return fail("';' is not supported: run one command at a time");
    else if (c === "&") {
      return fail(next === "&" ? "'&&' is not supported: run one command at a time" : "background jobs ('&') are not supported");
    } else if (c === "|") {
      return fail(next === "|" ? "'||' is not supported: run one command at a time" : "pipes ('|') are not supported");
    } else if (c === ">" || c === "<") return fail("redirection ('>', '<') is not supported");
    else if (c === "`" || (c === "$" && next === "(")) return fail("command substitution is not supported");
    else if (c === "$") return fail("variable expansion ('$') is not supported");
    else if (c === "(" || c === ")") return fail("subshells are not supported (quote parentheses in names)");
    else if (c === "*" || c === "?" || c === "[") {
      return fail(`wildcards are not supported: quote the pattern (for example find -name '*.txt')`);
    } else if (c === "{" || c === "}") return fail("brace expansion is not supported");
    else if (c === "~" && !inWord) return fail("'~' expansion is not supported: use v:/");
    else if (c === "\n" || c === "\r") return fail("run one command at a time");
    else {
      word += c;
      inWord = true;
    }
  }
  end();
  return { ok: true, words };
}

// ---- 型合わせ（正規表現を使わないので、入力で止まらない） ----

type Atom = { test: (c: string) => boolean; star: boolean };
type Pattern = { atoms: Atom[]; atStart: boolean; atEnd: boolean };

const literal = (ch: string, fold: boolean) =>
  fold ? (c: string) => c.toLowerCase() === ch.toLowerCase() : (c: string) => c === ch;

/** [...] を読む。閉じていなければ null */
function charClass(src: string, at: number, fold: boolean): { test: Atom["test"]; end: number } | null {
  let i = at + 1;
  const negate = src[i] === "^" || src[i] === "!";
  if (negate) i++;
  const close = src.indexOf("]", i + 1);
  if (close < 0) return null;
  const body = src.slice(i, close);
  const has = (c: string) => {
    for (let k = 0; k < body.length; k++) {
      if (body[k + 1] === "-" && k + 2 < body.length) {
        if (c >= body[k]! && c <= body[k + 2]!) return true;
        k += 2;
      } else if (body[k] === c) return true;
    }
    return false;
  };
  const test = (c: string) => {
    const hit = has(c) || (fold && (has(c.toLowerCase()) || has(c.toUpperCase())));
    return negate ? !hit : hit;
  };
  return { test, end: close };
}

/** grep の式（^ $ . * [..] と \ だけ） */
function grepPattern(src: string, fold: boolean): Pattern {
  const atStart = src.startsWith("^");
  let atEnd = false;
  const atoms: Atom[] = [];
  for (let i = atStart ? 1 : 0; i < src.length; i++) {
    const c = src[i]!;
    const last = atoms[atoms.length - 1];
    const cls = c === "[" ? charClass(src, i, fold) : null;
    if (c === "*" && last) last.star = true;
    else if (c === "$" && i === src.length - 1) atEnd = true;
    else if (c === "\\" && i + 1 < src.length) atoms.push({ test: literal(src[++i]!, fold), star: false });
    else if (c === ".") atoms.push({ test: () => true, star: false });
    else if (cls) {
      atoms.push({ test: cls.test, star: false });
      i = cls.end;
    } else atoms.push({ test: literal(c, fold), star: false });
  }
  return { atoms, atStart, atEnd };
}

/** find -name の型（* ? [..]） */
function globPattern(src: string, fold: boolean): Pattern {
  const atoms: Atom[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    const cls = c === "[" ? charClass(src, i, fold) : null;
    if (c === "*") atoms.push({ test: () => true, star: true });
    else if (c === "?") atoms.push({ test: () => true, star: false });
    else if (c === "\\" && i + 1 < src.length) atoms.push({ test: literal(src[++i]!, fold), star: false });
    else if (cls) {
      atoms.push({ test: cls.test, star: false });
      i = cls.end;
    } else atoms.push({ test: literal(c, fold), star: false });
  }
  return { atoms, atStart: true, atEnd: true };
}

/** 状態の集まりを 1 文字ずつ進める（文字数 × 型の長さで終わる） */
function matches(pattern: Pattern, text: string): boolean {
  const { atoms, atStart, atEnd } = pattern;
  const n = atoms.length;
  let states = new Uint8Array(n + 1);
  let next = new Uint8Array(n + 1);
  const add = (set: Uint8Array, i: number) => {
    for (; i <= n; i++) {
      set[i] = 1;
      if (i === n || !atoms[i]!.star) break;
    }
  };
  add(states, 0);
  for (let p = 0; ; p++) {
    if (states[n] && (!atEnd || p === text.length)) return true;
    if (p >= text.length) return false;
    const c = text[p]!;
    next.fill(0);
    for (let i = 0; i < n; i++) {
      if (states[i] && atoms[i]!.test(c)) add(next, atoms[i]!.star ? i : i + 1);
    }
    if (!atStart) add(next, 0);
    else if (!next.includes(1)) return false;
    [states, next] = [next, states];
  }
}

// ---- 出力の形 ----

/** df -h と同じく切り上げ。10 未満は小数 1 桁 */
export function human(bytes: number, iec = false): string {
  if (bytes < 1024) return iec ? `${bytes}B` : String(bytes);
  const units = ["K", "M", "G", "T", "P"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const shown = value < 10 ? (Math.ceil(value * 10) / 10).toFixed(1) : String(Math.ceil(value));
  return `${shown}${units[unit]}${iec ? "i" : ""}`;
}

function zoneParts(ms: number, timeZone: string): Record<string, string> {
  let format: Intl.DateTimeFormat;
  const options: Intl.DateTimeFormatOptions = {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  };
  try {
    format = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
  } catch {
    format = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(ms)) parts[part.type] = part.value;
  return parts;
}

function gnuDate(ms: number, timeZone: string): string {
  const p = zoneParts(ms, timeZone);
  let zone = p.timeZoneName ?? "UTC";
  if (timeZone === "Asia/Tokyo") zone = "JST";
  else if (/^GMT[+-]/.test(zone)) zone = zone.slice(3);
  return `${p.weekday} ${p.month} ${p.day!.padStart(2)} ${p.hour}:${p.minute}:${p.second} ${zone} ${p.year}`;
}

function lsDate(ms: number, timeZone: string): string {
  const p = zoneParts(ms, timeZone);
  const recent = Math.abs(Date.now() - ms) < 182 * 86_400_000;
  return `${p.month} ${p.day!.padStart(2)} ${recent ? `${p.hour}:${p.minute}` : ` ${p.year}`}`;
}

function duration(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = hours ? `${String(hours).padStart(2)}:${String(minutes).padStart(2, "0")}` : `${minutes} min`;
  return days ? `${days} day${days === 1 ? "" : "s"}, ${rest}` : rest;
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: false });
const byName = (a: Node, b: Node) => collator.compare(a.name, b.name);

class Output {
  chunks: Chunk[] = [];
  private bytes = 0;
  truncated = false;
  push(t: string, k?: Chunk["k"]) {
    if (this.truncated || !t) return;
    const size = new TextEncoder().encode(t).length;
    const room = CONFIG.terminalOutputBytes - this.bytes;
    if (size > room) {
      this.truncated = true;
      // 文字の途中で切らないように、文字の数で詰める
      let part = t.slice(0, room);
      while (new TextEncoder().encode(part).length > room) part = part.slice(0, Math.floor(part.length * 0.9));
      this.chunks.push({ t: part, k }, { t: "\n[output truncated at 64 KB]\n", k: "err" });
      return;
    }
    this.bytes += size;
    this.chunks.push(k ? { t, k } : { t });
  }
  line(t = "", k?: Chunk["k"]) {
    this.push(t, k);
    this.push("\n");
  }
}

// ---- 命令の表 ----

type Help = { synopsis: string; summary: string; detail?: string };

export const COMMANDS: Record<string, Help> = {
  help: { synopsis: "help [command]", summary: "list commands or describe one" },
  man: { synopsis: "man <command>", summary: "show the manual page of a command" },
  whoami: { synopsis: "whoami", summary: "print the user name" },
  hostname: { synopsis: "hostname", summary: "print the host name" },
  date: { synopsis: "date", summary: "print the date and time in your time zone" },
  uptime: { synopsis: "uptime", summary: "how long the runtime has been up, and load" },
  status: { synopsis: "status", summary: "system report" },
  df: { synopsis: "df [-h]", summary: "workspace and runtime filesystem usage" },
  free: { synopsis: "free [-h]", summary: "memory usage" },
  quota: { synopsis: "quota", summary: "workspace quota and its basis" },
  clear: { synopsis: "clear", summary: "clear the screen (also Ctrl+L)" },
  history: { synopsis: "history", summary: "commands entered in this session" },
  echo: { synopsis: "echo [-n] [text...]", summary: "print text (display only)" },
  pwd: { synopsis: "pwd", summary: "print the current directory" },
  ls: { synopsis: "ls [-alF1] [path...]", summary: "list directory contents", detail: "Folders are shown in colour; -F appends '/'." },
  cd: { synopsis: "cd [directory]", summary: "change the current directory" },
  cat: { synopsis: "cat <file>...", summary: "print a text file (up to 500 lines)" },
  head: { synopsis: "head [-n lines] <file>...", summary: "print the first lines" },
  tail: { synopsis: "tail [-n lines] <file>...", summary: "print the last lines" },
  grep: {
    synopsis: "grep [-n] [-i] [-r] <pattern> <path>...",
    summary: "print lines that match a pattern",
    detail: "The pattern supports ^ $ . * [..] and backslash escapes. -n shows line numbers.",
  },
  wc: { synopsis: "wc [-lwc] <file>...", summary: "count lines, words and bytes" },
  tree: { synopsis: "tree [-L depth] [directory]", summary: "list a directory as a tree" },
  find: { synopsis: "find [path] [-name pattern] [-iname pattern] [-type f|d]", summary: "search for files" },
  mkdir: { synopsis: "mkdir [-p] <directory>...", summary: "create directories" },
  touch: { synopsis: "touch <file>...", summary: "create empty files or update their time" },
  cp: { synopsis: "cp [-r] <source>... <destination>", summary: "copy files; directories need -r", detail: "Existing files are never overwritten." },
  mv: { synopsis: "mv <source>... <destination>", summary: "move or rename", detail: "Existing files are never overwritten." },
  rm: {
    synopsis: "rm [-r] <path>...",
    summary: "move files to Trash; directories need -r",
    detail: "There is no permanent delete here: use the Trash window.",
  },
  rmdir: { synopsis: "rmdir <directory>...", summary: "move empty directories to Trash" },
  open: { synopsis: "open <path>", summary: "open in an app" },
  edit: { synopsis: "edit <file>", summary: "open a text file in the editor" },
  vim: { synopsis: "vim <file>", summary: "same as edit" },
};

const INTERPRETERS = new Set(
  "sh bash zsh fish python python3 node bun deno ruby perl php java sudo su apt apt-get yum dnf brew pip pip3 npm npx yarn pnpm cargo curl wget ssh scp chmod chown kill ps docker git make".split(" "),
);

// ---- 引数 ----

class UsageError extends Error {}

function options(cmd: string, args: string[], flags: string, valued = "") {
  const found = new Set<string>();
  const values = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (arg.length < 2 || !arg.startsWith("-")) {
      rest.push(arg);
      continue;
    }
    for (let j = 1; j < arg.length; j++) {
      const f = arg[j]!;
      if (valued.includes(f)) {
        const value = arg.slice(j + 1) || args[++i];
        if (value === undefined) throw new UsageError(`${cmd}: option requires an argument -- '${f}'`);
        values.set(f, value);
        break;
      }
      if (!flags.includes(f)) {
        const why = cmd === "rm" && f === "f" ? " (rm moves items to Trash; there is no force option)" : "";
        throw new UsageError(`${cmd}: invalid option -- '${f}'${why}\nUsage: ${COMMANDS[cmd]!.synopsis}`);
      }
      found.add(f);
    }
  }
  return { flags: found, values, rest };
}

const missing = (cmd: string, what = "operand") =>
  new UsageError(`${cmd}: missing ${what}\nUsage: ${COMMANDS[cmd]!.synopsis}`);

// ---- 実行 ----

type Target = { node: Node | null; segments: string[] };

class Session {
  out = new Output();
  clear = false;
  open: TerminalResult["open"] = null;
  wrote = false;
  private snapshotValue: Promise<SystemSnapshot | null> | null = null;

  constructor(
    readonly ctx: Ctx,
    readonly input: TerminalInput,
    public tree: Tree,
    public cwd: string[],
  ) {}

  get db() {
    return getDb(this.ctx);
  }

  system() {
    return (this.snapshotValue ??= this.input.snapshot());
  }

  async reload() {
    this.tree = await loadTree(this.db);
    this.wrote = true;
  }

  find(segments: readonly string[]): Node | null {
    let node = this.tree.byId.get(ROOT_ID) ?? null;
    for (const segment of segments) {
      node = node ? (childrenOf(this.tree, node.id).find((c) => c.nameKey === nameKey(segment)) ?? null) : null;
    }
    return node;
  }

  /** 引数のパスを v:/ の中の場所にする。外へ出る指定は断る */
  resolve(cmd: string, arg: string): Target {
    const parsed = normalizePath(arg, this.cwd);
    if (!parsed.ok) throw new Refusal("PATH", `${cmd}: ${arg}: ${parsed.error}`, arg);
    const node = this.find(parsed.segments);
    // 末尾の / はフォルダだけ
    if (node?.kind === "file" && arg.endsWith("/")) return { node: null, segments: [...parsed.segments, ""] };
    return { node, segments: parsed.segments };
  }

  path(node: Node): string {
    return pathOf(this.tree, node.id);
  }

  fail(message: string) {
    this.out.line(message, "err");
  }

  /** ファイルの本文。読めないときは理由を出して null */
  async text(cmd: string, arg: string, node: Node): Promise<string | null> {
    if (node.kind === "folder") {
      this.fail(`${cmd}: ${arg}: Is a directory`);
      return null;
    }
    const [content] = await this.db.select().from(schema.contents).where(eq(schema.contents.id, node.contentId!));
    if (!content || content.kind !== "text") {
      this.fail(`${cmd}: ${arg}: binary or larger than 2 MiB; try 'open'`);
      return null;
    }
    return restoreBom(content.text ?? "", content.size);
  }

  /** 読むファイルを順に。見つからないものは GNU の文で知らせる */
  async *files(cmd: string, args: string[]) {
    for (const arg of args) {
      const { node } = this.resolve(cmd, arg);
      if (!node) {
        this.fail(`${cmd}: ${arg}: No such file or directory`);
        continue;
      }
      const text = await this.text(cmd, arg, node);
      if (text !== null) yield { arg, node, text };
    }
  }

  async log(cmd: string, target: string, result: "ok" | "refused" = "ok") {
    await audit(this.db, `terminal:${cmd}`, target, result);
  }
}

const lines = (text: string) => {
  const out = text.split("\n");
  if (out[out.length - 1] === "") out.pop();
  return out;
};

type Handler = (s: Session, args: string[]) => Promise<void> | void;

function helpPage(s: Session, cmd: string, name: string, manual: boolean) {
  const help = Object.hasOwn(COMMANDS, name) ? COMMANDS[name]! : null;
  if (!help) return s.fail(manual ? `No manual entry for ${name}` : `${cmd}: no help topics match '${name}'`);
  if (manual) {
    s.out.line(`NAME\n       ${name} - ${help.summary}\n\nSYNOPSIS\n       ${help.synopsis}`);
    if (help.detail) s.out.line(`\nDESCRIPTION\n       ${help.detail}`);
  } else {
    s.out.line(`${name}: ${help.synopsis}\n    ${help.summary}`);
    if (help.detail) s.out.line(`    ${help.detail}`);
  }
}

async function report(s: Session) {
  const system = await s.system();
  const capacity = await getCapacity(s.db);
  return { system, capacity, used: usedBytes(s.tree) };
}

const NA = "not available in this runtime";
const basisText = (basis: string) =>
  basis === "measured" ? "half of the runtime filesystem" : "provisional value (runtime filesystem not measurable)";

function listLong(s: Session, entries: { name: string; node: Node }[], classify: boolean) {
  const size = (n: Node) => (n.kind === "folder" ? 4096 : n.size);
  const links = (n: Node) => (n.kind === "folder" ? 2 + childrenOf(s.tree, n.id).filter((c) => c.kind === "folder").length : 1);
  const sizeWidth = Math.max(1, ...entries.map((e) => String(size(e.node)).length));
  const linkWidth = Math.max(1, ...entries.map((e) => String(links(e.node)).length));
  const user = CONFIG.terminalUsername;
  for (const { name, node } of entries) {
    const folder = node.kind === "folder";
    s.out.push(
      `${folder ? "drwxr-xr-x" : "-rw-r--r--"} ${String(links(node)).padStart(linkWidth)} ${user} ${user} ${String(size(node)).padStart(sizeWidth)} ${lsDate(node.updatedAt, s.input.timeZone)} `,
    );
    s.out.push(name, folder ? "dir" : undefined);
    s.out.line(folder && classify ? "/" : "");
  }
}

function listShort(s: Session, entries: { name: string; node: Node }[], classify: boolean, single: boolean) {
  entries.forEach(({ name, node }, i) => {
    const folder = node.kind === "folder";
    s.out.push(/[\s'"\\]/.test(name) ? `'${name.replaceAll("'", "'\\''")}'` : name, folder ? "dir" : undefined);
    if (folder && classify) s.out.push("/");
    s.out.push(single || i === entries.length - 1 ? "\n" : "  ");
  });
}

const headTail =
  (cmd: "head" | "tail"): Handler =>
  async (s, args) => {
    const fixed = args.map((a) => (/^-\d+$/.test(a) ? `-n${a.slice(1)}` : a));
    const { values, rest } = options(cmd, fixed, "", "n");
    const raw = values.get("n") ?? "10";
    if (!/^\d+$/.test(raw)) throw new UsageError(`${cmd}: invalid number of lines: '${raw}'`);
    const count = Math.min(Number(raw), 100_000);
    if (!rest.length) throw missing(cmd, "file operand");
    let first = true;
    for await (const file of s.files(cmd, rest)) {
      if (rest.length > 1) s.out.line(`${first ? "" : "\n"}==> ${file.arg} <==`);
      first = false;
      const all = lines(file.text);
      const part = cmd === "head" ? all.slice(0, count) : count ? all.slice(-count) : [];
      for (const line of part) s.out.line(line);
    }
  };

async function copyOrMove(s: Session, cmd: "cp" | "mv", args: string[]) {
  const { flags, rest } = options(cmd, args, cmd === "cp" ? "rR" : "");
  if (!rest.length) throw missing(cmd, "file operand");
  if (rest.length < 2) throw new UsageError(`${cmd}: missing destination file operand after '${rest[0]}'`);
  const destArg = rest[rest.length - 1]!;
  const sources = rest.slice(0, -1);
  const destStart = s.resolve(cmd, destArg);
  const intoDir = destStart.node?.kind === "folder";
  if (sources.length > 1 && !intoDir) throw new UsageError(`${cmd}: target '${destArg}' is not a directory`);

  for (const arg of sources) {
    const source = s.resolve(cmd, arg).node;
    if (!source) {
      s.fail(`${cmd}: cannot stat '${arg}': No such file or directory`);
      continue;
    }
    if (source.id === ROOT_ID) {
      s.fail(`${cmd}: cannot ${cmd === "cp" ? "copy" : "move"} 'v:/'`);
      continue;
    }
    if (cmd === "cp" && source.kind === "folder" && !flags.has("r") && !flags.has("R")) {
      s.fail(`cp: -r not specified; omitting directory '${arg}'`);
      continue;
    }
    const dest = s.resolve(cmd, destArg);
    let parent: Node | null;
    let name: string;
    let shown = destArg;
    if (dest.node?.kind === "folder") {
      parent = dest.node;
      name = source.name;
      shown = `${destArg.replace(/\/$/, "")}/${name}`;
    } else {
      parent = dest.segments.length ? s.find(dest.segments.slice(0, -1)) : null;
      name = dest.segments[dest.segments.length - 1] ?? "";
    }
    const verb = cmd === "cp" ? "create" : "move to";
    if (!parent || parent.kind !== "folder" || !name) {
      s.fail(`${cmd}: cannot ${verb} '${shown}': No such file or directory`);
      continue;
    }
    name = validName(name);
    const existing = childrenOf(s.tree, parent.id).find((c) => c.nameKey === nameKey(name));
    if (existing && existing.id === source.id && (cmd === "cp" || existing.name === name)) {
      s.fail(`${cmd}: '${arg}' and '${shown}' are the same file`);
      continue;
    }
    if (chainOf(s.tree, parent.id).some((n) => n.id === source.id)) {
      s.fail(
        cmd === "cp"
          ? `cp: cannot copy a directory, '${arg}', into itself, '${shown}'`
          : `mv: cannot move '${arg}' to a subdirectory of itself, '${shown}'`,
      );
      continue;
    }
    if (existing && existing.id !== source.id) {
      s.fail(`${cmd}: cannot ${verb} '${shown}': File exists (nothing is overwritten; use the Files window to replace)`);
      await s.log(cmd, s.path(existing), "refused");
      continue;
    }
    const target = `${pathOf(s.tree, parent.id).replace(/\/?$/, "/")}${name}`;
    const from = s.path(source);
    if (cmd === "cp") {
      const copy = copyStatements(s.db, s.tree, source, parent.id, name);
      await assertQuota(s.db, usedBytes(s.tree) + (await reservedBytes(s.db)), copy.bytes, target);
      await runBatch(s.db, copy.statements);
    } else await runBatch(s.db, [moveStatement(s.db, source, parent.id, name)]);
    await s.log(cmd, `${from} -> ${target}`);
    await s.reload();
  }
}

async function remove(s: Session, cmd: "rm" | "rmdir", args: string[]) {
  const { flags, rest } = options(cmd, args, cmd === "rm" ? "rR" : "");
  if (!rest.length) throw missing(cmd);
  for (const arg of rest) {
    const what = cmd === "rm" ? "cannot remove" : "failed to remove";
    const say = (reason: string) => s.fail(`${cmd}: ${what} '${arg}': ${reason}`);
    if (/(^|\/)\.\.?\/?$/.test(arg)) {
      s.fail(`${cmd}: refusing to remove '.' or '..' directory: skipping '${arg}'`);
      await s.log(cmd, attemptTarget(s, [arg]), "refused");
      continue;
    }
    const node = s.resolve(cmd, arg).node;
    if (!node) say("No such file or directory");
    else if (node.id === ROOT_ID) {
      s.fail(`${cmd}: it is dangerous to operate on 'v:/'`);
      await s.log(cmd, "v:/", "refused");
    } else if (cmd === "rmdir" && node.kind !== "folder") say("Not a directory");
    else if (cmd === "rmdir" && childrenOf(s.tree, node.id).length) say("Directory not empty");
    else if (cmd === "rm" && node.kind === "folder" && !flags.has("r") && !flags.has("R")) say("Is a directory");
    else {
      const path = s.path(node);
      await runBatch(s.db, [trashStatement(s.db, node)]);
      await s.log(cmd, path);
      await s.reload();
    }
  }
}

const HANDLERS: Record<string, Handler> = {
  help(s, args) {
    if (args[0]) return helpPage(s, "help", args[0], false);
    s.out.line("Allowlisted commands (one per line; no pipes, redirection or wildcards):\n");
    const width = Math.max(...Object.values(COMMANDS).map((c) => c.synopsis.length).filter((n) => n <= 34));
    for (const help of Object.values(COMMANDS)) s.out.line(`  ${help.synopsis.padEnd(width)}  ${help.summary}`);
  },
  man(s, args) {
    if (!args[0]) return s.fail("What manual page do you want?\nFor example, try 'man ls'.");
    helpPage(s, "man", args[0], true);
  },
  whoami: (s) => s.out.line(CONFIG.terminalUsername),
  hostname: (s) => s.out.line(CONFIG.assistantName.toLowerCase().replace(/\s+/g, "-")),
  date: (s) => s.out.line(gnuDate(Date.now(), s.input.timeZone)),
  async uptime(s) {
    const system = await s.system();
    if (system?.uptimeSeconds == null) return s.fail(`uptime: ${NA}`);
    const p = zoneParts(Date.now(), s.input.timeZone);
    const load = system.load ? system.load.map((n) => n.toFixed(2)).join(", ") : NA;
    s.out.line(` ${p.hour}:${p.minute}:${p.second} up ${duration(system.uptimeSeconds)},  load average: ${load}`);
  },
  async status(s) {
    const { system, capacity, used } = await report(s);
    const m = system?.memory;
    const d = system?.disk;
    const rows: [string, string][] = [
      ["OS", `${CONFIG.osName} ${CONFIG.version}`],
      ["User", `${CONFIG.terminalUsername}@${CONFIG.assistantName}`],
      ["Uptime", system?.uptimeSeconds == null ? NA : duration(system.uptimeSeconds)],
      ["CPU", system?.cpu ? `${system.cpu.totalPercent.toFixed(1)}% (${system.cpu.perCorePercent.length} cores)` : NA],
      ["Load", system?.load ? system.load.map((n) => n.toFixed(2)).join(" ") : NA],
      ["Memory", m ? `${human(m.totalBytes - m.availableBytes, true)} used of ${human(m.totalBytes, true)}` : NA],
      ["Workspace", `${human(used, true)} used of ${human(capacity.quotaBytes, true)} (${basisText(capacity.basis)})`],
      ["Runtime FS", d ? `${human(d.totalBytes - d.freeBytes, true)} used of ${human(d.totalBytes, true)}` : NA],
      ["Host access", "none (host:/ is not available)"],
      ["Source", system ? system.source : NA],
      ["Captured", system ? gnuDate(system.capturedAt, s.input.timeZone) : NA],
    ];
    for (const [key, value] of rows) s.out.line(`${key.padEnd(12)}${value}`);
  },
  async df(s, args) {
    const { flags } = options("df", args, "h");
    const { system, capacity, used } = await report(s);
    const h = flags.has("h");
    const show = (n: number) => (h ? human(n) : String(Math.ceil(n / 1024)));
    const rows = [["Filesystem", h ? "Size" : "1K-blocks", "Used", h ? "Avail" : "Available", "Use%", "Mounted on"]];
    const row = (name: string, size: number, usedSize: number, avail: number, mount: string) =>
      rows.push([name, show(size), show(usedSize), show(avail), `${usedSize + avail ? Math.ceil((usedSize / (usedSize + avail)) * 100) : 0}%`, mount]);
    row("workspace", capacity.quotaBytes, used, Math.max(0, capacity.quotaBytes - used), "v:/");
    const d = system?.disk;
    if (d) row("runtime", d.totalBytes, d.totalBytes - d.freeBytes, d.availableBytes, "(runtime filesystem)");
    const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
    for (const r of rows) s.out.line(r.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : i === 5 ? c : c.padStart(widths[i]!))).join(" "));
    if (!d) s.out.line(`df: runtime filesystem: ${NA}`);
  },
  async free(s, args) {
    const { flags } = options("free", args, "h");
    const m = (await s.system())?.memory;
    if (!m) return s.fail(`free: ${NA}`);
    const show = (n: number) => (flags.has("h") ? human(n, true) : String(Math.round(n / 1024)));
    const cells = (name: string, values: string[]) => s.out.line(name.padEnd(8) + values.map((v) => v.padStart(12)).join(""));
    cells("", ["total", "used", "free", "shared", "buff/cache", "available"]);
    cells("Mem:", [
      show(m.totalBytes),
      show(m.totalBytes - m.availableBytes),
      show(m.freeBytes),
      "n/a",
      show(m.buffersBytes + m.cachedBytes),
      show(m.availableBytes),
    ]);
    cells("Swap:", [show(m.swapTotalBytes), show(m.swapTotalBytes - m.swapFreeBytes), show(m.swapFreeBytes)]);
  },
  async quota(s) {
    const capacity = await getCapacity(s.db);
    const used = usedBytes(s.tree);
    const exact = (n: number) => `${human(n, true)} (${n.toLocaleString("en-US")} bytes)`;
    s.out.line(`Used       ${exact(used)}`);
    s.out.line(`Limit      ${exact(capacity.quotaBytes)}`);
    s.out.line(`Available  ${exact(Math.max(0, capacity.quotaBytes - used))}`);
    s.out.line(`Basis      ${basisText(capacity.basis)}`);
  },
  clear: (s) => {
    s.clear = true;
  },
  history(s) {
    const width = 5;
    s.input.history.forEach((line, i) => s.out.line(`${String(i + 1).padStart(width)}  ${line}`));
  },
  echo(s, args) {
    const newline = args[0] !== "-n";
    s.out.push((newline ? args : args.slice(1)).join(" "));
    s.out.push("\n");
  },
  pwd: (s) => s.out.line(`v:/${s.cwd.join("/")}`),
  ls(s, args) {
    const { flags, rest } = options("ls", args, "alF1");
    const targets = rest.length ? rest : ["."];
    const found: { arg: string; node: Node }[] = [];
    for (const arg of targets) {
      const node = s.resolve("ls", arg).node;
      if (node) found.push({ arg, node });
      else s.fail(`ls: cannot access '${arg}': No such file or directory`);
    }
    const show = (entries: { name: string; node: Node }[]) =>
      flags.has("l") ? listLong(s, entries, flags.has("F")) : listShort(s, entries, flags.has("F"), flags.has("1"));
    const files = found.filter((f) => f.node.kind === "file");
    if (files.length) show(files.map((f) => ({ name: f.arg, node: f.node })));
    const folders = found.filter((f) => f.node.kind === "folder");
    folders.forEach(({ arg, node }, i) => {
      if (targets.length > 1) s.out.line(`${i || files.length ? "\n" : ""}${arg}:`);
      const children = [...childrenOf(s.tree, node.id)].sort(byName);
      const entries = children.map((n) => ({ name: n.name, node: n }));
      if (flags.has("a")) {
        const parent = node.id === ROOT_ID ? node : s.tree.byId.get(node.parentId!)!;
        entries.unshift({ name: ".", node }, { name: "..", node: parent });
      }
      if (flags.has("l")) {
        const blocks = entries.reduce((sum, e) => sum + (e.node.kind === "folder" ? 4 : Math.ceil(e.node.size / 4096) * 4), 0);
        s.out.line(`total ${blocks}`);
      }
      if (entries.length) show(entries);
    });
  },
  cd(s, args) {
    if (args.length > 1) return s.fail("cd: too many arguments");
    if (!args.length) {
      s.cwd = [];
      return;
    }
    const arg = args[0]!;
    const { node } = s.resolve("cd", arg);
    if (!node) return s.fail(`cd: ${arg}: No such file or directory`);
    if (node.kind !== "folder") return s.fail(`cd: ${arg}: Not a directory`);
    s.cwd = chainOf(s.tree, node.id).slice(1).map((n) => n.name);
  },
  async cat(s, args) {
    const { rest } = options("cat", args, "");
    if (!rest.length) throw missing("cat", "file operand");
    let room: number = CONFIG.terminalCatLines;
    for await (const file of s.files("cat", rest)) {
      const all = file.text.split("\n");
      const count = lines(file.text).length;
      if (count <= room) {
        s.out.push(file.text);
        if (all[all.length - 1] !== "") s.out.push("\n");
        room -= count;
      } else {
        for (const line of all.slice(0, room)) s.out.line(line);
        s.out.line(`[cat: ${file.arg}: output truncated after ${CONFIG.terminalCatLines} lines; use head or tail]`, "err");
        break;
      }
    }
  },
  head: headTail("head"),
  tail: headTail("tail"),
  async grep(s, args) {
    const { flags, rest } = options("grep", args, "nir");
    const [source, ...paths] = rest;
    if (source === undefined || !paths.length) throw new UsageError(`Usage: ${COMMANDS.grep!.synopsis}`);
    if (source.length > 200) throw new UsageError("grep: pattern too long");
    const pattern = grepPattern(source, flags.has("i"));
    const targets: { label: string; node: Node }[] = [];
    let many = paths.length > 1;
    for (const arg of paths) {
      const { node } = s.resolve("grep", arg);
      if (!node) s.fail(`grep: ${arg}: No such file or directory`);
      else if (node.kind === "file") targets.push({ label: arg, node });
      else if (!flags.has("r")) s.fail(`grep: ${arg}: Is a directory`);
      else {
        many = true;
        const base = s.path(node);
        for (const child of subtree(s.tree, node.id)) {
          if (child.kind === "file" && child.contentKind === "text") {
            targets.push({ label: `${arg.replace(/\/$/, "")}/${s.path(child).slice(base.length).replace(/^\//, "")}`, node: child });
          }
        }
      }
    }
    let scanned = 0;
    for (const { label, node } of targets) {
      // 1 回の操作が長くなりすぎないよう、読む量に上限を置く
      scanned += node.size;
      if (scanned > 32 * 1024 * 1024) return s.fail("grep: too much text to search; narrow the path");
      const text = await s.text("grep", label, node);
      if (text === null) continue;
      lines(text).forEach((line, i) => {
        if (s.out.truncated || !matches(pattern, line)) return;
        s.out.line(`${many ? `${label}:` : ""}${flags.has("n") ? `${i + 1}:` : ""}${line}`);
      });
      if (s.out.truncated) break;
    }
  },
  async wc(s, args) {
    const { flags, rest } = options("wc", args, "lwc");
    if (!rest.length) throw missing("wc", "file operand");
    const chosen = flags.size ? ["l", "w", "c"].filter((f) => flags.has(f)) : ["l", "w", "c"];
    const rows: { counts: Record<string, number>; name: string }[] = [];
    for (const arg of rest) {
      const { node } = s.resolve("wc", arg);
      if (!node) s.fail(`wc: ${arg}: No such file or directory`);
      else if (node.kind === "folder") s.fail(`wc: ${arg}: Is a directory`);
      else if (chosen.length === 1 && chosen[0] === "c") rows.push({ counts: { c: node.size }, name: arg });
      else {
        const text = await s.text("wc", arg, node);
        if (text !== null) {
          rows.push({
            name: arg,
            counts: { l: text.split("\n").length - 1, w: text.split(/\s+/).filter(Boolean).length, c: node.size },
          });
        }
      }
    }
    const total: Record<string, number> = { l: 0, w: 0, c: 0 };
    for (const row of rows) for (const f of chosen) total[f]! += row.counts[f]!;
    if (rest.length > 1) rows.push({ counts: total, name: "total" });
    const width = chosen.length === 1 && rows.length === 1 ? 1 : String(Math.max(0, ...rows.map((r) => r.counts.c ?? 0))).length;
    for (const row of rows) s.out.line(`${chosen.map((f) => String(row.counts[f]).padStart(width)).join(" ")} ${row.name}`);
  },
  tree(s, args) {
    const { values, rest } = options("tree", args, "", "L");
    const asked = values.get("L");
    if (asked !== undefined && !/^[1-9]\d*$/.test(asked)) throw new UsageError("tree: Invalid level, must be greater than 0.");
    const depth = Math.min(Number(asked ?? CONFIG.terminalTreeDepth), CONFIG.terminalTreeDepth);
    const arg = rest[0] ?? ".";
    const { node } = s.resolve("tree", arg);
    if (!node || node.kind !== "folder") return s.fail(`${arg}  [error opening dir]`);
    let dirs = 0;
    let files = 0;
    let cut = false;
    s.out.line(arg, "dir");
    const walk = (folder: Node, prefix: string, level: number) => {
      const children = [...childrenOf(s.tree, folder.id)].sort(byName);
      for (const [i, child] of children.entries()) {
        if (dirs + files >= CONFIG.terminalEntries) {
          cut = true;
          return;
        }
        const last = i === children.length - 1;
        s.out.push(`${prefix}${last ? "└── " : "├── "}`);
        s.out.line(child.name, child.kind === "folder" ? "dir" : undefined);
        if (child.kind === "folder") {
          dirs++;
          if (level < depth) walk(child, `${prefix}${last ? "    " : "│   "}`, level + 1);
          else if (asked === undefined && childrenOf(s.tree, child.id).length) cut = true;
        } else files++;
      }
    };
    walk(node, "", 1);
    if (cut) s.out.line(`[tree: output limited to ${CONFIG.terminalEntries} entries and depth ${CONFIG.terminalTreeDepth}]`, "err");
    s.out.line(`\n${dirs} director${dirs === 1 ? "y" : "ies"}, ${files} file${files === 1 ? "" : "s"}`);
  },
  find(s, args) {
    const roots: string[] = [];
    let i = 0;
    while (i < args.length && !args[i]!.startsWith("-")) roots.push(args[i++]!);
    const filters: ((n: Node) => boolean)[] = [];
    for (; i < args.length; i += 2) {
      const key = args[i]!;
      const value = args[i + 1];
      if (!["-name", "-iname", "-type"].includes(key)) {
        throw new Refusal("FIND", `find: ${key.startsWith("-") ? `unsupported predicate '${key}'` : `paths must precede expression: '${key}'`}`);
      }
      if (value === undefined) throw new UsageError(`find: missing argument to '${key}'`);
      if (key === "-type") {
        if (value !== "f" && value !== "d") throw new UsageError(`find: Unknown argument to -type: ${value}`);
        filters.push((n) => n.kind === (value === "f" ? "file" : "folder"));
      } else {
        if (value.length > 200) throw new UsageError("find: pattern too long");
        const pattern = globPattern(value, key === "-iname");
        filters.push((n) => matches(pattern, n.name));
      }
    }
    let count = 0;
    for (const root of roots.length ? roots : ["."]) {
      const { node } = s.resolve("find", root);
      if (!node) {
        s.fail(`find: '${root}': No such file or directory`);
        continue;
      }
      const base = s.path(node);
      for (const child of subtree(s.tree, node.id)) {
        if (!filters.every((f) => f(child))) continue;
        if (++count > CONFIG.terminalEntries) return s.fail(`[find: output limited to ${CONFIG.terminalEntries} entries]`);
        const tail = s.path(child).slice(base.length).replace(/^\//, "");
        s.out.line(tail ? `${root.replace(/\/$/, "")}/${tail}` : root);
      }
    }
  },
  async mkdir(s, args) {
    const { flags, rest } = options("mkdir", args, "p");
    if (!rest.length) throw missing("mkdir");
    for (const arg of rest) {
      const { node: exact, segments } = s.resolve("mkdir", arg);
      const say = (reason: string) => s.fail(`mkdir: cannot create directory '${arg}': ${reason}`);
      // 作るときと同じく整えた名前で探す（先頭の点などは落ちる）
      const names = segments.filter(Boolean).map(validName);
      const node = exact ?? s.find(names);
      if (node) {
        if (!flags.has("p") || node.kind !== "folder") say("File exists");
        continue;
      }
      for (let depth = flags.has("p") ? 1 : names.length; depth <= names.length; depth++) {
        if (s.find(names.slice(0, depth))?.kind === "folder") continue;
        const parent = s.find(names.slice(0, depth - 1));
        if (!parent || parent.kind !== "folder") {
          say(parent ? "Not a directory" : "No such file or directory");
          break;
        }
        if (s.find(names.slice(0, depth))) {
          say("File exists");
          break;
        }
        const made = await createEntry(s.ctx, { parentId: parent.id, kind: "folder", name: names[depth - 1]! });
        await s.log("mkdir", made.path);
        await s.reload();
      }
    }
  },
  async touch(s, args) {
    const { rest } = options("touch", args, "");
    if (!rest.length) throw missing("touch", "file operand");
    for (const arg of rest) {
      const { node: exact, segments } = s.resolve("touch", arg);
      // 作るときと同じく整えた名前で探す。末尾の / で断る指定（空の名前）はそのまま
      const names = segments[segments.length - 1] === "" ? segments : segments.map(validName);
      const node = exact ?? (names === segments ? null : s.find(names));
      if (node) {
        if (node.id === ROOT_ID) continue;
        await runBatch(s.db, [s.db.update(schema.items).set({ updatedAt: Date.now() }).where(eq(schema.items.id, node.id))]);
        await s.log("touch", s.path(node));
      } else {
        const parent = s.find(names.slice(0, -1));
        const name = names[names.length - 1];
        if (!parent || parent.kind !== "folder" || !name) {
          s.fail(`touch: cannot touch '${arg}': No such file or directory`);
          continue;
        }
        const made = await createEntry(s.ctx, { parentId: parent.id, kind: "file", name });
        await s.log("touch", made.path);
      }
      await s.reload();
    }
  },
  cp: (s, args) => copyOrMove(s, "cp", args),
  mv: (s, args) => copyOrMove(s, "mv", args),
  rm: (s, args) => remove(s, "rm", args),
  rmdir: (s, args) => remove(s, "rmdir", args),
  open(s, args) {
    openPath(s, "open", args, false);
  },
  edit(s, args) {
    openPath(s, "edit", args, true);
  },
  vim(s, args) {
    openPath(s, "vim", args, true);
  },
};

function openPath(s: Session, cmd: string, args: string[], editor: boolean) {
  if (args.length !== 1) throw missing(cmd, "file operand");
  const arg = args[0]!;
  const { node } = s.resolve(cmd, arg);
  if (!node) return s.fail(`${cmd}: ${arg}: No such file or directory${editor ? " (create it with touch first)" : ""}`);
  if (editor && node.kind === "folder") return s.fail(`${cmd}: ${arg}: Is a directory`);
  if (editor && (node.contentKind !== "text" || node.size > CONFIG.maxTextEditBytes)) {
    return s.fail(`${cmd}: ${arg}: not an editable UTF-8 text file up to 2 MiB; try 'open'`);
  }
  s.open = { id: node.id, editor };
}

/** 断った試みの記録に残す対象。引数のうち実在する項目のパス、無ければ今の場所（中身は入れない） */
function attemptTarget(s: Session, words: readonly string[]): string {
  const found = new Set<string>();
  for (const word of words) {
    if (word.startsWith("-")) continue;
    const parsed = normalizePath(word, s.cwd);
    if (!parsed.ok || !parsed.segments.length) continue;
    const node = s.find(parsed.segments);
    if (node) found.add(s.path(node));
  }
  return [...found].join(", ") || `v:/${s.cwd.join("/")}`;
}

/** 1 行を実行する。失敗は画面に出す文にし、書き込みと断った試みは記録する */
export async function runLine(ctx: Ctx, input: TerminalInput): Promise<TerminalResult> {
  const db = getDb(ctx);
  const tree = await loadTree(db);
  const parsedCwd = normalizePath(input.cwd.startsWith("v:") ? input.cwd : "v:/");
  const session = new Session(ctx, input, tree, parsedCwd.ok ? parsedCwd.segments : []);
  const done = (): TerminalResult => ({
    output: session.out.chunks,
    cwd: `v:/${session.cwd.join("/")}`,
    clear: session.clear,
    open: session.open,
    wrote: session.wrote,
  });
  // 今の場所が移動や削除で無くなっていたら、先頭に戻す
  if (session.find(session.cwd)?.kind !== "folder") {
    session.fail(`cd: ${input.cwd}: No such file or directory (moved to v:/)`);
    session.cwd = [];
  }

  const lexed = tokenize(input.line);
  const first = input.line.trim().split(/\s+/)[0] ?? "";
  // 記録に入れるのは命令の名前だけ（中身は入れない）
  const label = /^[A-Za-z0-9._-]{1,40}$/.test(first) ? first : "?";
  if (!lexed.ok) {
    session.fail(`${CONFIG.assistantName}: ${lexed.error}`);
    const words = input.line.split(/[\s;&|<>]+/).map((w) => w.replace(/^["']|["']$/g, ""));
    await session.log(label, attemptTarget(session, words.slice(1)), "refused");
    return done();
  }
  const [cmd, ...args] = lexed.words;
  if (cmd === undefined) return done();
  const handler = Object.hasOwn(HANDLERS, cmd) ? HANDLERS[cmd] : undefined;
  if (!handler) {
    session.fail(
      INTERPRETERS.has(cmd)
        ? `${cmd}: not allowed: this terminal cannot run programs, shells or package managers (type 'help')`
        : `${cmd}: command not found (type 'help' for the allowlisted commands)`,
    );
    await session.log(label, attemptTarget(session, args), "refused");
    return done();
  }
  try {
    await handler(session, args);
  } catch (error) {
    if (error instanceof UsageError) {
      session.fail(error.message);
      await session.log(cmd, attemptTarget(session, args), "refused");
    } else if (error instanceof Refusal) {
      const message =
        error.code === "QUOTA"
          ? `${cmd}: Disk quota exceeded (limit ${human((await getCapacity(db)).quotaBytes, true)}, used ${human(usedBytes(session.tree), true)})`
          : error.code === "BAD_NAME"
            ? `${cmd}: invalid file name`
            : error.code === "TOO_MANY"
              ? `${cmd}: too many items at once`
              : error.code === "PATH" || error.code === "FIND"
                ? error.message
                : `${cmd}: operation refused`;
      session.fail(message);
      await session.log(cmd, error.target || attemptTarget(session, args), "refused");
    } else throw error;
  }
  return done();
}

/** 打っている途中の最後の言葉の始まりと、引用符を外した中身 */
function lastWord(line: string): { start: number; quote: string; word: string } {
  let start = 0;
  let quote = "";
  let opened = "";
  let word = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (quote === '"' && c === "\\" && '"\\$`'.includes(line[i + 1] ?? " ")) word += line[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      if (i === start) opened = c;
    } else if (c === "\\") word += line[++i] ?? "";
    else if (c === " " || c === "\t") {
      start = i + 1;
      opened = "";
      word = "";
    } else word += c;
  }
  return { start, quote: opened, word };
}

/** Tab の補完。置き換える位置と、候補の言葉を返す */
export async function complete(ctx: Ctx, line: string, cwdPath: string): Promise<{ start: number; words: string[] }> {
  const { start, quote, word } = lastWord(line);
  const escape = (value: string) => value.replace(/[\s'"\\;&|<>`$()*?[\]{}~]/g, "\\$&");
  // 引用符で打ち始めた言葉は、同じ引用符で返す。フォルダは続きを打てるよう閉じない
  const shape = (value: string, folder: boolean) => {
    const open = quote === "'" && value.includes("'") ? "" : quote;
    const body = !open ? escape(value) : open === '"' ? value.replace(/["\\$`]/g, "\\$&") : value;
    return folder ? `${open}${body}/` : `${open}${body}${open} `;
  };
  if (!line.slice(0, start).trim()) {
    return { start, words: Object.keys(COMMANDS).filter((c) => c.startsWith(word)).map((c) => `${c} `) };
  }
  const slash = word.lastIndexOf("/");
  const dir = slash < 0 ? "" : word.slice(0, slash + 1);
  const prefix = nameKey(word.slice(slash + 1));
  const cwd = normalizePath(cwdPath.startsWith("v:") ? cwdPath : "v:/");
  const parsed = normalizePath(dir || ".", cwd.ok ? cwd.segments : []);
  if (!parsed.ok) return { start, words: [] };
  const tree = await loadTree(getDb(ctx));
  let node = tree.byId.get(ROOT_ID) ?? null;
  for (const segment of parsed.segments) {
    node = node ? (childrenOf(tree, node.id).find((c) => c.nameKey === nameKey(segment)) ?? null) : null;
  }
  if (!node) return { start, words: [] };
  const words = childrenOf(tree, node.id)
    .filter((c) => c.nameKey.startsWith(prefix))
    .sort(byName)
    .slice(0, 100)
    .map((c) => shape(dir + c.name, c.kind === "folder"));
  return { start, words };
}
