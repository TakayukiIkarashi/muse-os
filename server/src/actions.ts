// クライアントが呼べる操作はここに宣言したものだけ。
// どの操作も最初に持ち主かを確かめ（run）、変更する操作は回数の制限・直列化・監査の記録を通す。
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { privileged } from "@space/privileged";
import { asc, desc, eq, lt, sql } from "drizzle-orm";
import { CONFIG, WALLPAPERS } from "./config";
import {
  blockedByContent,
  blockedByName,
  decodeBase64,
  decodeText,
  extensionOf,
  keepBothName,
  nameKey,
  restoreBom,
  STORAGE_CATEGORIES,
  storageCategory,
} from "./policy";
import * as schema from "./schema";
import {
  audit,
  assertQuota,
  chainOf,
  childrenOf,
  collectContents,
  conflictRefusal,
  createEntry,
  deleteEntries,
  dropExpiredUploads,
  dropOrphanContents,
  dropUpload,
  formatBytes,
  getCapacity,
  getDb,
  getSetting,
  itemRow,
  loadTree,
  newId,
  pathOf,
  place,
  putSetting,
  Refusal,
  renameEntry,
  replaceContent,
  requireFolder,
  requireItem,
  resolvePath,
  reservedBytes,
  restoreEntries,
  ROOT_ID,
  runBatch,
  saveTextEntry,
  subtree,
  takenNames,
  transferEntries,
  trashEntries,
  trashStatement,
  TRASH_ID,
  uploadBlobKey,
  usedBytes,
  validName,
  type Capacity,
  type Conflict,
  type Node,
  type Statement,
  type Tree,
} from "./store";
import { fetchBrowserPage, type ReaderBlock } from "./browserPage";
import { parseLocalPage, type LocalHooks, type LocalRef } from "./localPage";
import { LOCAL_SAMPLE_FILES, LOCAL_SAMPLE_FOLDER } from "./localSample";

export type { ReaderBlock, ReaderSegment, StyleMap } from "./browserPage";
import { clearChatHistory, listChatHistory, sendChatMessage } from "./chat";
import { complete, runLine } from "./terminal";

// ---- 返答の形 ----

const failureSchema = z.object({
  ok: z.literal(false),
  code: z.string(),
  error: z.string(),
  conflicts: z
    .array(z.object({ id: z.string(), name: z.string(), replaceable: z.boolean(), folder: z.boolean() }))
    .optional(),
});
type Failure = z.infer<typeof failureSchema>;

function result<T extends z.ZodType>(data: T) {
  return z.union([z.object({ ok: z.literal(true), data }), failureSchema]);
}

const FORBIDDEN: Failure = { ok: false, code: "FORBIDDEN", error: "この画面は持ち主だけが使えます。" };

// ---- 入力の大きさ ----

/** zod で照合する前に、入力全体の大きさ（文字数と要素の数）で断る */
function tooLarge(value: unknown, limit: number): boolean {
  let budget = limit;
  const stack: unknown[] = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === "string") budget -= v.length + 1;
    else if (Array.isArray(v)) {
      budget -= v.length + 1;
      if (budget < 0) return true;
      for (const x of v) stack.push(x);
    } else if (v && typeof v === "object") {
      for (const key in v) {
        budget -= key.length + 1;
        if (budget < 0) return true;
        stack.push((v as Record<string, unknown>)[key]);
      }
    } else budget -= 1;
    if (budget < 0) return true;
  }
  return false;
}

function bounded<T extends z.ZodType>(schema_: T, limit: number = CONFIG.maxRequestChars) {
  return z.preprocess((value) => (tooLarge(value, limit) ? null : value), schema_);
}

const id = z.string().min(1).max(64);
/** 名前は、決まりで断る理由を返せるように、上限を少し広く受ける */
const rawName = z.string().max(1000);
const choice = z.enum(["keepBoth", "replace", "cancel"]);
const ids = z.array(id).min(1).max(CONFIG.maxItemsPerOperation);

// ---- 実行の枠 ----

let chain: Promise<unknown> = Promise.resolve();
/** 変更する操作を 1 つずつ流し、容量と名前の確かめのすき間をなくす */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

const recent: number[] = [];
function rateLimited(): boolean {
  const now = Date.now();
  while (recent.length && recent[0]! <= now - CONFIG.rateLimit.windowMs) recent.shift();
  if (recent.length >= CONFIG.rateLimit.max) return true;
  recent.push(now);
  return false;
}

/** 期限切れの送信と、残った中身を片付ける */
async function sweep(ctx: Ctx): Promise<void> {
  await dropExpiredUploads(ctx);
  await dropOrphanContents(ctx);
}

async function uploadPath(db: ReturnType<typeof getDb>, upload: typeof schema.uploads.$inferSelect): Promise<string> {
  const tree = await loadTree(db);
  if (!upload.parentId || !tree.byId.has(upload.parentId)) return upload.name;
  return `${pathOf(tree, upload.parentId).replace(/\/?$/, "/")}${upload.name}`;
}

/** 記録に残す対象の論理パス。入力の番号から引く（中身は読まない） */
async function targetOf(ctx: Ctx, name: string, input: unknown): Promise<string> {
  if (name === "emptyTrash") return "trash:/";
  if (name === "saveSettings") return "settings";
  if (name === "saveBrowserData" || name === "getBrowserData" || name === "browserSearch" || name === "browserFetchPage" || name === "browserOpenLocal") return "browser";
  if (name === "seedLocalHtmlSample") return "v:/ローカルHTMLテスト";
  const a = (input ?? {}) as Record<string, unknown>;
  if (typeof a.cwd === "string") return a.cwd.startsWith("v:") ? a.cwd : "v:/";
  const db = getDb(ctx);
  if (typeof a.uploadId === "string") {
    const [upload] = await db.select().from(schema.uploads).where(eq(schema.uploads.id, a.uploadId));
    return upload ? uploadPath(db, upload) : "v:/";
  }
  const tree = await loadTree(db);
  const paths = [a.id, ...(Array.isArray(a.ids) ? a.ids : []), a.parentId, a.targetId]
    .filter((x): x is string => typeof x === "string" && tree.byId.has(x))
    .map((x) => pathOf(tree, x));
  if (typeof a.parentId === "string" && typeof a.name === "string" && paths.length) {
    paths[0] = `${paths[0]!.replace(/\/?$/, "/")}${a.name.slice(0, 255)}`;
  }
  return paths.join(", ") || "v:/";
}

/** 監査の記録を残す。DB が失敗していても、呼び出し側の返答は変えない */
async function record(
  ctx: Ctx,
  name: string,
  input: unknown,
  result: "refused" | "error",
  target?: string,
): Promise<void> {
  try {
    const at = target || (await targetOf(ctx, name, input).catch(() => "v:/"));
    await audit(getDb(ctx), name, at, result);
  } catch {
    console.error(`audit ${name} failed`);
  }
}

async function run<T>(
  ctx: Ctx,
  name: string,
  mutating: boolean,
  fn: () => Promise<T>,
  input?: unknown,
  /** 公開直後の自動実行（閲覧者のいない呼び出し）も許すか */
  allowSystem = false,
): Promise<{ ok: true; data: T } | Failure> {
  if (ctx.viewer?.isOwner !== true && !(allowSystem && !ctx.viewer)) return FORBIDDEN;
  if (mutating && rateLimited()) {
    await record(ctx, name, input, "refused");
    return { ok: false, code: "RATE_LIMIT", error: "操作が多すぎます。1 分ほど待ってからやり直してください。" };
  }
  const attempt = async (): Promise<{ ok: true; data: T } | Failure> => {
    try {
      return { ok: true, data: await fn() };
    } catch (error) {
      if (error instanceof Refusal) {
        // 同じ名前の確認は、持ち主への問いなので記録しない
        if (mutating && error.code !== "CONFLICT") await record(ctx, name, input, "refused", error.target);
        return { ok: false, code: error.code, error: error.message, conflicts: error.conflicts };
      }
      // 例外の中身には鍵などが混じることがあるので、返さず記録にも残さない
      console.error(`action ${name} failed`);
      if (mutating) await record(ctx, name, input, "error");
      return { ok: false, code: "INTERNAL", error: "処理に失敗しました。時間をおいて、もう一度お試しください。" };
    }
  };
  return mutating ? exclusive(attempt) : attempt();
}

// ---- 保存する設定 ----

const wallpaperValue = z.union([
  z.enum(WALLPAPERS.map((w) => w.id) as [string, ...string[]]),
  z.string().regex(/^file:[0-9a-f-]{36}$/),
]);

const preferencesSchema = z.object({
  theme: z.enum(["auto", "light", "dark"]),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  wallpaper: wallpaperValue,
  fontScale: z.number().min(0.85).max(1.3),
  windowAnimations: z.boolean(),
  dockPosition: z.enum(["bottom", "left", "right"]),
  layoutRestore: z.boolean(),
  editorVimMode: z.boolean(),
  editorWordWrap: z.boolean(),
  editorMinimap: z.boolean(),
  editorTabSize: z.number().int().min(1).max(8),
  terminalFontSize: z.number().int().min(10).max(24),
  terminalChips: z.array(z.string().min(1).max(80)).max(20),
});
export type Preferences = z.infer<typeof preferencesSchema>;

const DEFAULT_PREFERENCES: Preferences = {
  theme: "auto",
  accentColor: CONFIG.accentColor,
  wallpaper: CONFIG.wallpaper,
  fontScale: 1,
  windowAnimations: true,
  dockPosition: "bottom",
  layoutRestore: true,
  editorVimMode: true,
  editorWordWrap: false,
  editorMinimap: true,
  editorTabSize: 2,
  terminalFontSize: 14,
  terminalChips: ["help", "ls -l", "pwd", "status", "df -h"],
};

const desktopSchema = z.object({
  /** アイコンの位置（升目の列と行）。鍵は app:<id> か item:<id> */
  positions: z
    .record(z.string().max(80), z.object({ col: z.number().int().min(0).max(200), row: z.number().int().min(0).max(200) }))
    .refine((r) => Object.keys(r).length <= 300),
  /** デスクトップに置いたファイルとフォルダ */
  shortcuts: z.array(id).max(200),
  /** ドックに固定するアプリ。null は登録表の既定 */
  pinned: z.array(z.string().max(40)).max(40).nullable(),
});
export type Desktop = z.infer<typeof desktopSchema>;
const DEFAULT_DESKTOP: Desktop = { positions: {}, shortcuts: [], pinned: null };

const layoutSchema = z.object({
  windows: z
    .array(
      z.object({
        appId: z.string().max(40),
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
        state: z.enum(["normal", "minimized", "maximized"]),
        /** アプリごとの状態を JSON の文字にしたもの */
        params: z.string().max(8000),
      }),
    )
    .max(30),
});
export type Layout = z.infer<typeof layoutSchema>;
const DEFAULT_LAYOUT: Layout = { windows: [] };

/** 保存してある値を読む。形が合わなくなった分は既定に戻す */
async function readPreferences(db: ReturnType<typeof getDb>): Promise<Preferences> {
  const saved = (await getSetting(db, "preferences")) as Record<string, unknown> | undefined;
  const merged: Record<string, unknown> = { ...DEFAULT_PREFERENCES };
  for (const [key, field] of Object.entries(preferencesSchema.shape)) {
    const parsed = (field as z.ZodType).safeParse(saved?.[key]);
    if (parsed.success) merged[key] = parsed.data;
  }
  return merged as Preferences;
}

async function readStored<T extends z.ZodType>(
  db: ReturnType<typeof getDb>,
  key: string,
  shape: T,
  fallback: z.infer<T>,
): Promise<z.infer<T>> {
  const parsed = shape.safeParse(await getSetting(db, key));
  return parsed.success ? parsed.data : fallback;
}

// ---- 項目の返し方 ----

const itemSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  name: z.string(),
  kind: z.enum(["file", "folder"]),
  mime: z.string().nullable(),
  size: z.number(),
  isText: z.boolean(),
  version: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
  path: z.string(),
  /** ゴミ箱の直下の項目だけ。移した日時と、元の場所 */
  trashedAt: z.number().nullable(),
  originalPath: z.string().nullable(),
});
export type ItemInfo = z.infer<typeof itemSchema>;

function info(tree: Tree, node: Node): ItemInfo {
  return {
    id: node.id,
    parentId: node.parentId,
    name: node.name,
    kind: node.kind,
    mime: node.mime,
    size: node.size,
    isText: node.contentKind === "text",
    version: node.version,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    path: pathOf(tree, node.id),
    trashedAt: node.trashedAt,
    originalPath:
      node.trashedAt === null
        ? null
        : node.originalParentId && tree.byId.has(node.originalParentId)
          ? pathOf(tree, node.originalParentId).replace(/\/?$/, "/") + node.name
          : null,
  };
}

// ---- 一覧の場所（ゴミ箱と最近はフォルダではない） ----

const RECENT_ID = "recent";

function recentFiles(tree: Tree): Node[] {
  return subtree(tree, ROOT_ID)
    .filter((n) => n.kind === "file")
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, CONFIG.maxRecent);
}

function location(tree: Tree, folderId: string) {
  if (folderId === RECENT_ID) {
    const folder: ItemInfo = { ...info(tree, tree.byId.get(ROOT_ID)!), id: RECENT_ID, name: "Recent", parentId: null };
    return { folder, breadcrumbs: [{ id: RECENT_ID, name: "最近" }], nodes: recentFiles(tree) };
  }
  const folder = folderId === TRASH_ID ? tree.byId.get(TRASH_ID)! : requireFolder(tree, folderId);
  return {
    folder: info(tree, folder),
    breadcrumbs: chainOf(tree, folder.id).map((n) => ({ id: n.id, name: n.name })),
    nodes: childrenOf(tree, folder.id),
  };
}

// ---- 状態 ----

// privileged.ts の readSystem の返答と同じ形（ビルドが契約を分けても動くよう、ここにも書く）
const systemSchema = z.object({
  source: z.string(),
  capturedAt: z.number(),
  cpu: z.object({ totalPercent: z.number(), perCorePercent: z.array(z.number()) }).nullable(),
  load: z.tuple([z.number(), z.number(), z.number()]).nullable(),
  memory: z
    .object({
      totalBytes: z.number(),
      freeBytes: z.number(),
      availableBytes: z.number(),
      buffersBytes: z.number(),
      cachedBytes: z.number(),
      swapTotalBytes: z.number(),
      swapFreeBytes: z.number(),
    })
    .nullable(),
  uptimeSeconds: z.number().nullable(),
  disk: z.object({ totalBytes: z.number(), freeBytes: z.number(), availableBytes: z.number() }).nullable(),
});

function readSystemSafe(ctx: Ctx) {
  return ctx.executePrivileged(privileged.readSystem, {}).catch(() => null);
}

/** 使っている容量の内訳。合計は使用量と一致する */
function breakdown(tree: Tree) {
  const totals = new Map(STORAGE_CATEGORIES.map((c) => [c, { category: c, bytes: 0, count: 0 }]));
  const files: Node[] = [];
  for (const top of [ROOT_ID, TRASH_ID]) {
    for (const node of subtree(tree, top)) {
      if (node.kind !== "file") continue;
      const entry = totals.get(top === TRASH_ID ? "trash" : storageCategory(node.name))!;
      entry.bytes += node.size;
      entry.count++;
      if (top === ROOT_ID) files.push(node);
    }
  }
  const largest = files
    .sort((a, b) => b.size - a.size)
    .slice(0, 10)
    .map((n) => info(tree, n));
  return { breakdown: [...totals.values()], largest };
}

const usageSchema = z.object({
  usedBytes: z.number(),
  quotaBytes: z.number(),
  totalBytes: z.number().nullable(),
  basis: z.enum(["measured", "provisional"]),
  measuredAt: z.number(),
  source: z.string(),
});
export type Usage = z.infer<typeof usageSchema>;

async function usage(db: ReturnType<typeof getDb>, tree: Tree): Promise<Usage> {
  return { usedBytes: usedBytes(tree), ...(await getCapacity(db)) };
}

/** 初回に実行環境のディスクを測り、上限を残す。測れなければ仮の値にし、次の起動でもう一度測る */
async function measureCapacity(ctx: Ctx): Promise<void> {
  const db = getDb(ctx);
  const saved = (await getSetting(db, "capacity")) as Capacity | undefined;
  if (saved?.basis === "measured") return;
  const system = await ctx.executePrivileged(privileged.readSystem, {}).catch(() => null);
  const total = system?.disk?.totalBytes ?? null;
  const capacity: Capacity = {
    quotaBytes: total === null ? CONFIG.provisionalQuotaBytes : Math.floor(total / 2),
    totalBytes: total,
    basis: total === null ? "provisional" : "measured",
    measuredAt: system?.capturedAt ?? Date.now(),
    source: system?.source ?? "取得できませんでした",
  };
  await putSetting(db, "capacity", capacity);
}

// ---- 外部キー ----

let foreignKeysReported = false;

/** 外部キーを有効にして、状態を確かめる。有効でなければ記録に残す */
async function ensureForeignKeys(ctx: Ctx): Promise<void> {
  const db = getDb(ctx);
  let enabled = false;
  try {
    await db.run(sql`PRAGMA foreign_keys = ON`);
  } catch {
    // 切り替えを受け付けない実行環境もあるので、状態を読んで確かめる
  }
  try {
    const [row] = await db.all<unknown>(sql`PRAGMA foreign_keys`);
    enabled = Number(Object.values(row as object)[0]) === 1;
  } catch {
    enabled = false;
  }
  if (enabled || foreignKeysReported) return;
  foreignKeysReported = true;
  console.error("foreign keys are not enabled");
  await audit(db, "foreignKeys", "database", "error");
}

// ---- 送信 ----

/** 確定が済んだ送信。応答が届かずにやり直されても、同じ結果を返す（このプロセスの中だけ） */
const completed = new Map<string, string | null>();
function remember(uploadId: string, itemId: string | null) {
  completed.set(uploadId, itemId);
  if (completed.size > 500) completed.delete(completed.keys().next().value!);
}

function chunkCount(size: number): number {
  return Math.ceil(size / CONFIG.uploadChunkBytes);
}

async function findUpload(ctx: Ctx, uploadId: string) {
  const [row] = await getDb(ctx).select().from(schema.uploads).where(eq(schema.uploads.id, uploadId));
  // 期限切れの行は、消せなかったデータの片付け待ちで残ることがある
  if (!row || row.expiresAt < Date.now()) throw new Refusal("UPLOAD_NOT_FOUND", "この送信は期限切れか、取り消されています。もう一度追加してください。");
  return row;
}

// ---- 部屋の背景への作業合図 ----
// task_start / task_end は英数字 id ごと、60 分で失効し、長い作業では
// 45 分ごとに同じ id で送り直す。合図が 1 つでも生きていれば住人は机で働く。

const SIGNAL_EXPIRY_MS = 60 * 60 * 1000;
const LAST_START_KEY = "last_start_at";

const roomStateSchema = z.object({
  working: z.boolean(),
  activeCount: z.number().int(),
  /** 直近の task_start の時刻（epoch 秒）。作業が無ければ 0 */
  onAt: z.number(),
  /** 直近に新しい作業が始まった時刻（epoch 秒）。一度も無ければ 0 */
  lastStartAt: z.number(),
  /** サーバーの時計（epoch 秒）。画面側の時計合わせ用 */
  serverNow: z.number(),
  pendingInstructions: z.number().int(),
  workingInstructions: z.number().int(),
});
type RoomState = z.infer<typeof roomStateSchema>;

async function readRoomState(ctx: Ctx): Promise<RoomState> {
  const db = getDb(ctx);
  const now = Date.now();
  await db.delete(schema.taskSignals).where(lt(schema.taskSignals.updatedAt, now - SIGNAL_EXPIRY_MS));
  const active = await db.select().from(schema.taskSignals);
  const [meta] = await db.select().from(schema.signalMeta).where(eq(schema.signalMeta.key, LAST_START_KEY));
  return {
    working: active.length > 0,
    activeCount: active.length,
    onAt: active.length ? Math.max(...active.map((r) => r.updatedAt)) / 1000 : 0,
    lastStartAt: meta ? meta.value / 1000 : 0,
    serverNow: now / 1000,
    pendingInstructions: 0,
    workingInstructions: 0,
  };
}

/** 合図は持ち主（画面、またはチャット／定期実行からの Muse）と、閲覧者のいない
 *  起動タスクから受け付ける。持ち主でない閲覧者は住人を動かせない。
 *  合図は住人を動かすだけで、データは運ばない。 */
function signalAllowed(ctx: Ctx): boolean {
  return !ctx.viewer || ctx.viewer.isOwner;
}

const signalId = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "id must be alphanumeric (letters, digits, - or _)");

// ---- ブラウザのブックマークと履歴（settings の "browser" に JSON で持つ） ----

const browserDataSchema = z.object({
  bookmarks: z
    .array(z.object({ title: z.string().min(1).max(200), url: z.string().max(2048), addedAt: z.number() }))
    .max(200),
  history: z
    .array(z.object({ title: z.string().max(200), url: z.string().max(2048), at: z.number() }))
    .max(300),
});
export type BrowserData = z.infer<typeof browserDataSchema>;

/** http / https の URL だけを開く（javascript: などは開かない） */
function validWebUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** ブックマーク・履歴に残せる行き先。ウェブの URL か、ワークスペース内のパス */
function validBrowserUrl(url: string): boolean {
  if (validWebUrl(url)) return true;
  return /^v:\/[^\u0000-\u001f]*$/.test(url) && !url.split("/").includes("..");
}

/** 初めてブラウザを開いたときだけ入れるブックマーク。以後は持ち主のものとして自由に消せる */
const DEFAULT_BOOKMARKS = [
  { title: "Wikipedia（日本語版）", url: "https://ja.wikipedia.org/" },
];

/** ctx.tool.web_search の content のうち、ブラウザで使う部分 */
const webSearchContentSchema = z.object({
  summary: z.string(),
  results: z.array(
    z.object({
      title: z.string(),
      url: z.string().nullable(),
      source: z.string().nullable(),
      snippet: z.string().nullable(),
    }),
  ),
});

const styleMapSchema = z.record(z.string(), z.string());
const readerSegmentSchema = z.object({
  text: z.string(),
  href: z.string().nullable(),
  style: styleMapSchema.optional(),
  img: z
    .object({ src: z.string(), alt: z.string(), style: styleMapSchema.optional() })
    .optional(),
  field: z.enum(["input", "button", "checkbox", "radio", "textarea", "select"]).optional(),
  fieldChecked: z.boolean().optional(),
});
const readerBlockSchema: z.ZodType<ReaderBlock> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("heading"),
      level: z.number(),
      segments: z.array(readerSegmentSchema),
      style: styleMapSchema.optional(),
    }),
    z.object({
      type: z.literal("text"),
      bullet: z.boolean(),
      marker: z.string().optional(),
      segments: z.array(readerSegmentSchema),
      style: styleMapSchema.optional(),
    }),
    z.object({
      type: z.literal("image"),
      src: z.string(),
      alt: z.string(),
      style: styleMapSchema.optional(),
    }),
    z.object({
      type: z.literal("table"),
      rows: z.array(
        z.object({
          cells: z.array(
            z.object({
              header: z.boolean(),
              segments: z.array(readerSegmentSchema),
              style: styleMapSchema.optional(),
              colspan: z.number().optional(),
              rowspan: z.number().optional(),
            }),
          ),
          style: styleMapSchema.optional(),
        }),
      ),
      style: styleMapSchema.optional(),
    }),
    z.object({
      type: z.literal("box"),
      blocks: z.array(readerBlockSchema),
      style: styleMapSchema.optional(),
    }),
    z.object({ type: z.literal("pre"), text: z.string(), style: styleMapSchema.optional() }),
    z.object({ type: z.literal("rule"), style: styleMapSchema.optional() }),
  ]),
);
const browserPageSchema = z.object({
  mode: z.enum(["reader", "local"]),
  url: z.string(),
  title: z.string(),
  embedAllowed: z.boolean(),
  blocks: z.array(readerBlockSchema),
  bodyStyle: styleMapSchema.optional(),
  scriptsRemoved: z.number().optional(),
  externalStylesSkipped: z.number().optional(),
  missingRefs: z.array(z.string()).optional(),
  assets: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  truncated: z.boolean().optional(),
});
export type BrowserPageData = z.infer<typeof browserPageSchema>;

async function readBrowserData(db: ReturnType<typeof getDb>): Promise<BrowserData> {
  const saved = await getSetting(db, "browser");
  if (saved === undefined) {
    const seeded: BrowserData = {
      bookmarks: DEFAULT_BOOKMARKS.map((b) => ({ ...b, addedAt: Date.now() })),
      history: [],
    };
    await putSetting(db, "browser", seeded);
    return seeded;
  }
  const parsed = browserDataSchema.safeParse(saved);
  if (!parsed.success) return { bookmarks: [], history: [] };
  return {
    bookmarks: parsed.data.bookmarks.filter((b) => validBrowserUrl(b.url)),
    history: parsed.data.history.filter((h) => validBrowserUrl(h.url)),
  };
}


/** 相対参照をワークスペース内から解決する（ゴミ箱の中は届かない） */
function localHooks(ctx: Ctx, tree: Tree): LocalHooks {
  const decode = (segment: string) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  };
  return {
    resolveRef(ref: string, fromDir: string): LocalRef {
      const trimmed = ref.trim();
      if (!trimmed || trimmed.startsWith("#")) return { kind: "none" };
      if (/^https?:\/\//i.test(trimmed)) {
        return validWebUrl(trimmed) ? { kind: "web", url: trimmed } : { kind: "none" };
      }
      if (/^(mailto|tel):/i.test(trimmed)) return { kind: "web", url: trimmed };
      if (trimmed.startsWith("//")) return { kind: "web", url: `https:${trimmed}` };
      const withoutQuery = trimmed.split("?")[0]!;
      let segments: string[];
      let rest: string;
      if (/^v:/i.test(withoutQuery)) {
        segments = [];
        rest = withoutQuery.slice(2);
      } else if (withoutQuery.startsWith("/")) {
        segments = [];
        rest = withoutQuery;
      } else if (/^[a-z][a-z0-9+.-]*:/i.test(withoutQuery)) {
        return { kind: "none" };
      } else {
        segments = fromDir.replace(/^v:\//, "").split("/").filter(Boolean);
        rest = withoutQuery;
      }
      for (const part of rest.split("/")) {
        if (!part || part === ".") continue;
        if (part === "..") {
          if (!segments.length) return { kind: "missing", ref: trimmed, path: null };
          segments.pop();
        } else segments.push(decode(part).normalize("NFC"));
      }
      let node: Node | null = tree.byId.get(ROOT_ID) ?? null;
      for (const segment of segments) {
        node = node
          ? (childrenOf(tree, node.id).find((c) => c.nameKey === nameKey(segment)) ?? null)
          : null;
        if (!node) break;
      }
      if (!node) return { kind: "missing", ref: trimmed, path: `v:/${segments.join("/")}` };
      if (node.kind === "folder") return { kind: "folder", path: `${pathOf(tree, node.id).replace(/\/?$/, "/")}` };
      return { kind: "file", path: pathOf(tree, node.id), id: node.id, name: node.name };
    },
    async readCss(id: string): Promise<string | null> {
      const node = tree.byId.get(id);
      if (!node || node.kind !== "file" || !node.contentId || node.size > 512 * 1024) return null;
      const [content] = await getDb(ctx)
        .select()
        .from(schema.contents)
        .where(eq(schema.contents.id, node.contentId));
      if (!content || content.kind !== "text") return null;
      return restoreBom(content.text ?? "", content.size);
    },
  };
}

export const Actions = {
  bootstrap: defineAction({
    description: "起動に必要な設定・デスクトップ・容量を返す。持ち主のみ。",
    request: bounded(z.object({})),
    response: result(
      z.object({
        preferences: preferencesSchema,
        desktop: desktopSchema,
        layout: layoutSchema,
        usage: usageSchema,
        trashCount: z.number(),
        rootId: z.string(),
        shortcutItems: z.array(itemSchema),
      }),
    ),
    privileged: [privileged.readSystem],
    async handler(ctx) {
      return run(ctx, "bootstrap", false, async () => {
        const db = getDb(ctx);
        await exclusive(async () => {
          await ensureForeignKeys(ctx);
          await measureCapacity(ctx);
          await sweep(ctx);
        });
        const tree = await loadTree(db);
        const saved = await readStored(db, "desktop", desktopSchema, DEFAULT_DESKTOP);
        // 完全に削除した項目のショートカットと位置は返さない（ゴミ箱の中のものは、戻せるので残す）
        const shortcuts = saved.shortcuts.filter((itemId) => tree.byId.has(itemId));
        const positions = Object.fromEntries(
          Object.entries(saved.positions).filter(([key]) => !key.startsWith("item:") || shortcuts.includes(key.slice(5))),
        );
        const desktop = { ...saved, shortcuts, positions };
        return {
          preferences: await readPreferences(db),
          desktop,
          layout: await readStored(db, "layout", layoutSchema, DEFAULT_LAYOUT),
          usage: await usage(db, tree),
          trashCount: childrenOf(tree, TRASH_ID).length,
          rootId: ROOT_ID,
          shortcutItems: desktop.shortcuts.flatMap((itemId) => {
            const node = tree.byId.get(itemId);
            return node && chainOf(tree, itemId)[0]?.id === ROOT_ID ? [info(tree, node)] : [];
          }),
        };
      });
    },
  }),

  saveSettings: defineAction({
    description: "外観などの設定・デスクトップの配置・窓の配置を保存する。持ち主のみ。",
    request: bounded(
      z.object({
        preferences: preferencesSchema.partial().optional(),
        desktop: desktopSchema.optional(),
        layout: layoutSchema.optional(),
      }),
    ),
    response: result(z.object({ preferences: preferencesSchema })),
    async handler(ctx, args) {
      return run(ctx, "saveSettings", true, async () => {
        const db = getDb(ctx);
        const preferences = { ...(await readPreferences(db)), ...args.preferences };
        if (args.preferences) {
          await putSetting(db, "preferences", preferences);
          await audit(db, "saveSettings", "preferences", "ok");
        }
        // 配置の保存は頻繁なので、記録は設定の変更だけにする
        if (args.desktop) await putSetting(db, "desktop", args.desktop);
        if (args.layout) await putSetting(db, "layout", args.layout);
        // 窓の配置だけの保存では、画面の読み直しを起こさない
        if (args.preferences || args.desktop) ctx.invalidateQueries();
        return { preferences };
      }, args);
    },
  }),

  listFiles: defineAction({
    description: "フォルダの中の一覧と、そこまでの道順、使用量を返す。持ち主のみ。",
    request: bounded(z.object({ folderId: id })),
    response: result(
      z.object({
        folder: itemSchema,
        breadcrumbs: z.array(z.object({ id: z.string(), name: z.string() })),
        items: z.array(itemSchema),
        usage: usageSchema,
      }),
    ),
    async handler(ctx, args) {
      return run(ctx, "listFiles", false, async () => {
        const db = getDb(ctx);
        const tree = await loadTree(db);
        const { folder, breadcrumbs, nodes } = location(tree, args.folderId);
        return { folder, breadcrumbs, items: nodes.map((n) => info(tree, n)), usage: await usage(db, tree) };
      });
    },
  }),

  searchFiles: defineAction({
    description: "名前で探す。今のフォルダだけか、下の階層も含めるかを選べる。持ち主のみ。",
    request: bounded(z.object({ folderId: id, query: z.string().min(1).max(255), recursive: z.boolean() })),
    response: result(z.object({ items: z.array(itemSchema), truncated: z.boolean() })),
    async handler(ctx, args) {
      return run(ctx, "searchFiles", false, async () => {
        const tree = await loadTree(getDb(ctx));
        const { nodes } = location(tree, args.folderId);
        // 「最近」は下の階層を持たない
        const pool =
          args.recursive && args.folderId !== RECENT_ID ? subtree(tree, args.folderId).slice(1) : nodes;
        const query = nameKey(args.query);
        const found = pool.filter((n) => n.nameKey.includes(query));
        return {
          items: found.slice(0, CONFIG.maxSearchResults).map((n) => info(tree, n)),
          truncated: found.length > CONFIG.maxSearchResults,
        };
      });
    },
  }),

  readFile: defineAction({
    description: "1 件の項目の詳しい情報を返す。持ち主のみ。",
    request: bounded(z.object({ id })),
    response: result(z.object({ item: itemSchema })),
    async handler(ctx, args) {
      return run(ctx, "readFile", false, async () => {
        const tree = await loadTree(getDb(ctx));
        const node = tree.byId.get(args.id);
        if (!node) throw new Refusal("NOT_FOUND", "項目が見つかりません。移動または削除された可能性があります。");
        return { item: info(tree, node) };
      });
    },
  }),

  getFileBytes: defineAction({
    description:
      "プレビュー用にファイルの中身を返す。文字は本文を、ほかは短い期限の断片の URL を返す。持ち主のみ。",
    request: bounded(z.object({ id })),
    response: result(
      z.object({
        item: itemSchema,
        text: z.string().nullable(),
        parts: z.array(z.object({ url: z.string(), size: z.number() })),
      }),
    ),
    async handler(ctx, args) {
      return run(ctx, "getFileBytes", false, async () => {
        const db = getDb(ctx);
        const tree = await loadTree(db);
        const node = tree.byId.get(args.id);
        if (!node || node.kind !== "file") throw new Refusal("NOT_FOUND", "ファイルが見つかりません。");
        const [content] = await db.select().from(schema.contents).where(eq(schema.contents.id, node.contentId!));
        if (!content) throw new Refusal("NOT_FOUND", "ファイルの中身が見つかりません。");
        if (content.kind === "text") {
          return { item: info(tree, node), text: restoreBom(content.text ?? "", content.size), parts: [] };
        }
        const rows = await db
          .select()
          .from(schema.contentParts)
          .where(eq(schema.contentParts.contentId, content.id))
          .orderBy(asc(schema.contentParts.idx));
        const parts = [];
        for (const row of rows) {
          parts.push({
            url: await ctx.blobs.getUrl(row.blobKey, { expiresInSeconds: CONFIG.blobUrlTtlSeconds }),
            size: row.size,
          });
        }
        return { item: info(tree, node), text: null, parts };
      });
    },
  }),

  createItem: defineAction({
    description: "フォルダか空のファイルを作る。持ち主のみ。",
    request: bounded(
      z.object({ parentId: id, kind: z.enum(["file", "folder"]), name: rawName, onConflict: choice.optional() }),
    ),
    response: result(z.object({ id: z.string().nullable() })),
    async handler(ctx, args) {
      return run(ctx, "createItem", true, async () => {
        const made = await createEntry(ctx, args);
        if (made.id) await audit(getDb(ctx), "createItem", made.path, "ok");
        ctx.invalidateQueries();
        return { id: made.id };
      }, args);
    },
  }),

  renameItem: defineAction({
    description: "名前を変える。持ち主のみ。",
    request: bounded(z.object({ id, name: rawName, onConflict: choice.optional() })),
    response: result(z.object({ id: z.string().nullable() })),
    async handler(ctx, args) {
      return run(ctx, "renameItem", true, async () => {
        const renamed = await renameEntry(ctx, args);
        await audit(getDb(ctx), "renameItem", `${renamed.from} -> ${renamed.to}`, "ok");
        ctx.invalidateQueries();
        return { id: renamed.id };
      }, args);
    },
  }),

  transferItems: defineAction({
    description: "項目を移動またはコピーする。同じ名前があるときは、選び方が無ければ何もせず確認を返す。持ち主のみ。",
    request: bounded(
      z.object({
        ids,
        targetId: id,
        mode: z.enum(["move", "copy"]),
        onConflict: choice.optional(),
        decisions: z.array(z.object({ id, choice })).max(CONFIG.maxItemsPerOperation).optional(),
      }),
    ),
    response: result(z.object({ done: z.array(z.string()), skipped: z.number() })),
    async handler(ctx, args) {
      return run(ctx, "transferItems", true, async () => {
        const moved = await transferEntries(ctx, args);
        await audit(getDb(ctx), args.mode === "move" ? "moveItems" : "copyItems", `${moved.done.length} -> ${moved.target}`, "ok");
        ctx.invalidateQueries();
        return { done: moved.done, skipped: moved.skipped };
      }, args);
    },
  }),

  uploadBegin: defineAction({
    description: "送信を始める。名前・大きさ・容量を確かめて、送信の番号を返す。持ち主のみ。",
    request: bounded(z.object({ parentId: id, name: rawName, size: z.number().int().min(0) })),
    response: result(z.object({ uploadId: z.string(), chunkBytes: z.number(), chunkCount: z.number() })),
    async handler(ctx, args) {
      return run(ctx, "uploadBegin", true, async () => {
        const db = getDb(ctx);
        await sweep(ctx);
        const tree = await loadTree(db);
        const parent = requireFolder(tree, args.parentId);
        const target = `${pathOf(tree, parent.id).replace(/\/?$/, "/")}${args.name.slice(0, 255)}`;
        const blocked = blockedByName(args.name);
        if (blocked) throw new Refusal("BLOCKED", blocked, target);
        const name = validName(args.name);
        const blockedAfterTrim = blockedByName(name);
        if (blockedAfterTrim) throw new Refusal("BLOCKED", blockedAfterTrim, target);
        if (args.size > CONFIG.maxUploadFileBytes) {
          throw new Refusal(
            "TOO_LARGE",
            `1 ファイルの上限は ${formatBytes(CONFIG.maxUploadFileBytes)} です（このファイルは ${formatBytes(args.size)}）。`,
            target,
          );
        }
        await assertQuota(db, usedBytes(tree) + (await reservedBytes(db)), args.size, target);
        const uploadId = newId();
        const now = Date.now();
        await db.insert(schema.uploads).values({
          id: uploadId,
          parentId: parent.id,
          name,
          size: args.size,
          createdAt: now,
          expiresAt: now + CONFIG.uploadTtlMs,
        });
        await audit(db, "uploadBegin", target, "ok");
        return { uploadId, chunkBytes: CONFIG.uploadChunkBytes, chunkCount: chunkCount(args.size) };
      }, args);
    },
  }),

  uploadChunk: defineAction({
    description: "ファイルの断片（4 MiB）を受け取る。最初の断片で中身の種類を調べる。持ち主のみ。",
    request: bounded(
      z.object({
        uploadId: id,
        idx: z.number().int().min(0).max(1000),
        dataBase64: z.string().max(Math.ceil(CONFIG.uploadChunkBytes / 3) * 4),
      }),
      Math.ceil(CONFIG.uploadChunkBytes / 3) * 4 + 1000,
    ),
    response: result(z.object({ receivedBytes: z.number() })),
    async handler(ctx, args) {
      return run(ctx, "uploadChunk", true, async () => {
        const db = getDb(ctx);
        await sweep(ctx);
        const upload = await findUpload(ctx, args.uploadId);
        const count = chunkCount(upload.size);
        const expected =
          args.idx === count - 1 ? upload.size - args.idx * CONFIG.uploadChunkBytes : CONFIG.uploadChunkBytes;
        const bytes = args.idx < count ? decodeBase64(args.dataBase64) : null;
        if (!bytes || bytes.length !== expected) {
          const target = await uploadPath(db, upload);
          throw new Refusal("BAD_CHUNK", "送られたデータの大きさが合いません。もう一度お試しください。", target);
        }
        if (args.idx === 0) {
          const blocked = blockedByContent(bytes);
          if (blocked) {
            const target = await uploadPath(db, upload);
            await dropUpload(ctx, upload.id);
            throw new Refusal("BLOCKED", blocked, target);
          }
        }
        const parts = await db.select().from(schema.uploadParts).where(eq(schema.uploadParts.uploadId, upload.id));
        let received = parts.reduce((sum, p) => sum + p.size, 0);
        if (!parts.some((p) => p.idx === args.idx)) {
          // 小さい UTF-8 のファイルは 1 断片なので、ここで文字として持つ
          const text = upload.size <= CONFIG.maxTextEditBytes ? decodeText(bytes) : null;
          const blobKey = text === null ? uploadBlobKey(upload.id, args.idx) : null;
          if (blobKey) {
            await ctx.blobs.put(blobKey, bytes, { contentType: "application/octet-stream", public: false });
          }
          await runBatch(db, [
            db.insert(schema.uploadParts).values({ uploadId: upload.id, idx: args.idx, blobKey, text, size: bytes.length }),
            db
              .update(schema.uploads)
              .set({ expiresAt: Date.now() + CONFIG.uploadTtlMs })
              .where(eq(schema.uploads.id, upload.id)),
          ]);
          received += bytes.length;
        }
        return { receivedBytes: received };
      }, args);
    },
  }),

  uploadComplete: defineAction({
    description: "断片がそろった送信をファイルとして確定する。大きさと容量を確かめ直す。持ち主のみ。",
    request: bounded(z.object({ uploadId: id, onConflict: choice.optional() })),
    response: result(z.object({ id: z.string().nullable() })),
    async handler(ctx, args) {
      return run(ctx, "uploadComplete", true, async () => {
        const db = getDb(ctx);
        await sweep(ctx);
        const before = completed.get(args.uploadId);
        if (before !== undefined) return { id: before };
        const upload = await findUpload(ctx, args.uploadId);
        const tree = await loadTree(db);
        if (!upload.parentId) throw new Refusal("NOT_FOUND", "保存先のフォルダがありません。", upload.name);
        const parent = requireFolder(tree, upload.parentId);
        const target = `${pathOf(tree, parent.id).replace(/\/?$/, "/")}${upload.name}`;
        const parts = await db
          .select()
          .from(schema.uploadParts)
          .where(eq(schema.uploadParts.uploadId, upload.id))
          .orderBy(asc(schema.uploadParts.idx));
        const received = parts.reduce((sum, p) => sum + p.size, 0);
        if (received !== upload.size || parts.length !== chunkCount(upload.size)) {
          throw new Refusal("INCOMPLETE", "ファイルの一部が届いていません。もう一度お試しください。", target);
        }
        const conflicts: Conflict[] = [];
        const placed = place(takenNames(tree, parent.id), upload.id, upload.name, true, args.onConflict, conflicts);
        if (conflicts.length) throw conflictRefusal(conflicts, target);
        if (placed.kind === "skip") {
          await dropUpload(ctx, upload.id);
          remember(upload.id, null);
          return { id: null };
        }
        // ゴミ箱へ移る相手は、容量に数えたままになる
        const replaced = placed.kind === "replace" && !placed.toTrash ? placed.target.size : 0;
        await assertQuota(db, usedBytes(tree) + (await reservedBytes(db, upload.id)), upload.size - replaced, target);

        const contentId = newId();
        const asText = upload.size === 0 || parts[0]?.text != null;
        const statements: Statement[] = [
          db.insert(schema.contents).values({
            id: contentId,
            kind: asText ? "text" : "blob",
            size: upload.size,
            text: asText ? (parts[0]?.text ?? "") : null,
            createdAt: Date.now(),
          }),
        ];
        if (!asText) {
          for (const part of parts) {
            statements.push(
              db.insert(schema.contentParts).values({ contentId, idx: part.idx, blobKey: part.blobKey!, size: part.size }),
            );
          }
        }
        let itemId: string;
        if (placed.kind === "replace" && !placed.toTrash) {
          itemId = placed.target.id;
          statements.push(replaceContent(db, placed.target, contentId));
        } else {
          if (placed.kind === "replace") statements.push(trashStatement(db, placed.target));
          const row = itemRow(parent.id, placed.name, "file", contentId);
          itemId = row.id;
          statements.push(db.insert(schema.items).values(row));
        }
        statements.push(
          db.delete(schema.uploadParts).where(eq(schema.uploadParts.uploadId, upload.id)),
          db.delete(schema.uploads).where(eq(schema.uploads.id, upload.id)),
        );
        await runBatch(db, statements);
        remember(upload.id, itemId);
        if (placed.kind === "replace" && !placed.toTrash) await collectContents(ctx, [placed.target.contentId!]);
        await audit(db, "uploadComplete", target, "ok");
        ctx.invalidateQueries();
        return { id: itemId };
      }, args);
    },
  }),

  uploadAbort: defineAction({
    description: "送信を取り消し、途中のデータを消す。持ち主のみ。",
    request: bounded(z.object({ uploadId: id })),
    response: result(z.object({})),
    async handler(ctx, args) {
      return run(ctx, "uploadAbort", true, async () => {
        const db = getDb(ctx);
        const [upload] = await db.select().from(schema.uploads).where(eq(schema.uploads.id, args.uploadId));
        // もう無い送信は、何も消していないので記録しない
        if (!upload) return {};
        const target = await uploadPath(db, upload);
        await dropUpload(ctx, upload.id);
        await audit(db, "uploadAbort", target, "ok");
        return {};
      }, args);
    },
  }),
  trashItems: defineAction({
    description: "項目をゴミ箱へ移す。持ち主のみ。",
    request: bounded(z.object({ ids })),
    response: result(z.object({ done: z.array(z.string()) })),
    async handler(ctx, args) {
      return run(ctx, "trashItems", true, async () => {
        const { done, paths } = await trashEntries(ctx, args.ids);
        for (const path of paths) await audit(getDb(ctx), "trashItems", path, "ok");
        ctx.invalidateQueries();
        return { done };
      }, args);
    },
  }),

  restoreItems: defineAction({
    description: "ゴミ箱の項目を元の場所へ戻す。同じ名前があるときは、選び方が無ければ確認を返す。持ち主のみ。",
    request: bounded(
      z.object({
        ids,
        onConflict: choice.optional(),
        decisions: z.array(z.object({ id, choice })).max(CONFIG.maxItemsPerOperation).optional(),
      }),
    ),
    response: result(z.object({ done: z.array(z.string()), skipped: z.number(), toRoot: z.number() })),
    async handler(ctx, args) {
      return run(ctx, "restoreItems", true, async () => {
        const { done, skipped, toRoot, paths } = await restoreEntries(ctx, args);
        for (const path of paths) await audit(getDb(ctx), "restoreItems", path, "ok");
        ctx.invalidateQueries();
        return { done, skipped, toRoot };
      }, args);
    },
  }),

  deleteItems: defineAction({
    description: "ゴミ箱の項目を完全に削除する。画面で確認したあとだけ呼ぶ。持ち主のみ。",
    request: bounded(z.object({ ids, confirm: z.literal(true) })),
    response: result(z.object({ count: z.number() })),
    async handler(ctx, args) {
      return run(ctx, "deleteItems", true, async () => {
        const { count, paths } = await deleteEntries(ctx, args.ids);
        for (const path of paths) await audit(getDb(ctx), "deleteItems", path, "ok");
        ctx.invalidateQueries();
        return { count };
      }, args);
    },
  }),

  emptyTrash: defineAction({
    description: "ゴミ箱を空にする。画面で確認したあとだけ呼ぶ。持ち主のみ。",
    request: bounded(z.object({ confirm: z.literal(true) })),
    response: result(z.object({ count: z.number() })),
    async handler(ctx) {
      return run(ctx, "emptyTrash", true, async () => {
        const { count } = await deleteEntries(ctx, null);
        await audit(getDb(ctx), "emptyTrash", `${count}`, "ok");
        ctx.invalidateQueries();
        return { count };
      });
    },
  }),

  saveText: defineAction({
    description: "エディターの文字を版を確かめて保存する。asCopy なら別名の新しいファイルにする。持ち主のみ。",
    request: bounded(
      z.object({
        id,
        // 少し超えた分は受けて、数を示して断れるようにする
        text: z.string().max(CONFIG.maxTextEditBytes * 2),
        baseVersion: z.number().int().min(1),
        asCopy: z.boolean().optional(),
        name: rawName.optional(),
      }),
      CONFIG.maxTextEditBytes * 2 + 2000,
    ),
    response: result(z.object({ id: z.string(), version: z.number(), path: z.string() })),
    async handler(ctx, args) {
      return run(ctx, "saveText", true, async () => {
        const saved = await saveTextEntry(ctx, args);
        await audit(getDb(ctx), "saveText", saved.path, "ok");
        ctx.invalidateQueries();
        return saved;
      }, args);
    },
  }),

  runCommand: defineAction({
    description:
      "ターミナルの許可した命令を 1 つ実行する。complete は Tab の補完、load は履歴の読み込み。持ち主のみ。",
    request: bounded(
      z.object({
        line: z.string().max(4000),
        cwd: z.string().max(4000),
        history: z.array(z.string().max(4000)).max(CONFIG.maxTerminalHistory).optional(),
        timeZone: z.string().max(64),
        complete: z.boolean().optional(),
        load: z.boolean().optional(),
      }),
      600_000,
    ),
    response: result(
      z.object({
        output: z.array(z.object({ t: z.string(), k: z.enum(["dir", "err"]).optional() })),
        cwd: z.string(),
        clear: z.boolean(),
        open: z.object({ item: itemSchema, editor: z.boolean() }).nullable(),
        completion: z.object({ start: z.number(), words: z.array(z.string()) }).nullable(),
        history: z.array(z.string()).nullable(),
      }),
    ),
    privileged: [privileged.readSystem],
    async handler(ctx, args) {
      const empty = { output: [], cwd: args.cwd, clear: false, open: null, completion: null, history: null };
      // 補完と履歴の読み込みは、何も変えないので回数に数えない
      if (args.complete || args.load) {
        return run(ctx, "runCommand", false, async () => {
          if (args.complete) return { ...empty, completion: await complete(ctx, args.line, args.cwd) };
          const rows = await getDb(ctx).select().from(schema.terminalHistory).orderBy(asc(schema.terminalHistory.id));
          return { ...empty, history: rows.map((r) => r.line) };
        });
      }
      return run(ctx, "runCommand", true, async () => {
        const db = getDb(ctx);
        const line = args.line.trim();
        if (line) {
          const [added] = await db
            .insert(schema.terminalHistory)
            .values({ line, createdAt: Date.now() })
            .returning({ id: schema.terminalHistory.id });
          await db.delete(schema.terminalHistory).where(lt(schema.terminalHistory.id, added!.id - CONFIG.maxTerminalHistory + 1));
        }
        const done = await runLine(ctx, {
          line,
          cwd: args.cwd,
          history: args.history ?? [],
          timeZone: args.timeZone,
          snapshot: () => readSystemSafe(ctx),
        });
        if (done.wrote) ctx.invalidateQueries();
        let open: { item: ItemInfo; editor: boolean } | null = null;
        if (done.open) {
          const tree = await loadTree(db);
          open = { item: info(tree, requireItem(tree, done.open.id)), editor: done.open.editor };
        }
        return { ...empty, output: done.output, cwd: done.cwd, clear: done.clear, open };
      }, args);
    },
  }),

  getSystemStatus: defineAction({
    description: "CPU・メモリ・稼働時間・ディスクの実測と、保存容量の内訳を返す。持ち主のみ。",
    request: bounded(z.object({})),
    response: result(
      z.object({
        system: systemSchema.nullable(),
        usage: usageSchema,
        breakdown: z.array(z.object({ category: z.enum(STORAGE_CATEGORIES), bytes: z.number(), count: z.number() })),
        largest: z.array(itemSchema),
        trashCount: z.number(),
      }),
    ),
    privileged: [privileged.readSystem],
    async handler(ctx) {
      return run(ctx, "getSystemStatus", false, async () => {
        const db = getDb(ctx);
        const system = await readSystemSafe(ctx);
        const tree = await loadTree(db);
        return {
          system,
          usage: await usage(db, tree),
          ...breakdown(tree),
          trashCount: childrenOf(tree, TRASH_ID).length,
        };
      });
    },
  }),

  exportZip: defineAction({
    description: "ZIP に入れる項目の一覧を返す。大きさと件数の上限を超えると断る。持ち主のみ。",
    request: bounded(z.object({ ids: z.array(id).max(CONFIG.maxItemsPerOperation) })),
    response: result(
      z.object({
        name: z.string(),
        totalBytes: z.number(),
        entries: z.array(
          z.object({ path: z.string(), id: z.string().nullable(), size: z.number(), updatedAt: z.number() }),
        ),
      }),
    ),
    async handler(ctx, args) {
      return run(ctx, "exportZip", true, async () => {
        const db = getDb(ctx);
        const tree = await loadTree(db);
        // 何も選ばなければワークスペース全体（ゴミ箱は入れない）
        const tops = args.ids.length ? [...new Set(args.ids)].map((i) => requireItem(tree, i)) : childrenOf(tree, ROOT_ID);
        const single = args.ids.length === 1 ? tops[0]! : null;
        const zipName = `${single ? (single.id === ROOT_ID ? "workspace" : single.name) : args.ids.length ? "files" : "workspace"}.zip`;
        const entries: { path: string; id: string | null; size: number; updatedAt: number }[] = [];
        const taken = new Set<string>();
        let totalBytes = 0;
        for (const top of tops) {
          const base = top.id === ROOT_ID ? "" : taken.has(nameKey(top.name)) ? keepBothName(top.name, taken) : top.name;
          taken.add(nameKey(base));
          const paths = new Map<string, string>([[top.id, base]]);
          for (const node of subtree(tree, top.id)) {
            if (node.id !== top.id) {
              const parent = paths.get(node.parentId!)!;
              paths.set(node.id, parent ? `${parent}/${node.name}` : node.name);
            }
            const path = paths.get(node.id)!;
            if (!path) continue;
            const file = node.kind === "file";
            entries.push({ path: file ? path : `${path}/`, id: file ? node.id : null, size: node.size, updatedAt: node.updatedAt });
            totalBytes += node.size;
          }
        }
        if (entries.length > CONFIG.zipExportMaxEntries) {
          throw new Refusal(
            "ZIP_TOO_MANY",
            `ZIP に入れられるのは ${CONFIG.zipExportMaxEntries.toLocaleString("ja-JP")} 件までです（選んだのは ${entries.length.toLocaleString("ja-JP")} 件）。`,
            zipName,
          );
        }
        if (totalBytes > CONFIG.zipExportMaxBytes) {
          throw new Refusal(
            "ZIP_TOO_LARGE",
            `ZIP にできるのは合計 ${formatBytes(CONFIG.zipExportMaxBytes)} までです（選んだのは ${formatBytes(totalBytes)}）。`,
            zipName,
          );
        }
        if (!entries.length) throw new Refusal("ZIP_EMPTY", "書き出す項目がありません。", zipName);
        await audit(db, "exportZip", `${entries.length} -> ${zipName}`, "ok");
        return { name: zipName, totalBytes, entries };
      }, args);
    },
  }),

  getAuditLog: defineAction({
    description: "操作の記録を新しい順に返す。ファイルの中身は入っていない。持ち主のみ。",
    request: bounded(z.object({ beforeId: z.number().int().min(1).optional() })),
    response: result(
      z.object({
        entries: z.array(
          z.object({ id: z.number(), at: z.number(), action: z.string(), target: z.string(), result: z.string() }),
        ),
        more: z.boolean(),
      }),
    ),
    async handler(ctx, args) {
      return run(ctx, "getAuditLog", false, async () => {
        const table = schema.auditLog;
        const rows = await getDb(ctx)
          .select()
          .from(table)
          .where(args.beforeId ? lt(table.id, args.beforeId) : undefined)
          .orderBy(desc(table.id))
          .limit(101);
        return { entries: rows.slice(0, 100), more: rows.length > 100 };
      });
    },
  }),

  // ---- Museチャット ----

  getChatHistory: defineAction({
    description: "Museチャットの会話履歴を古い順に返す。beforeId を渡すと、それより前を返す。持ち主のみ。",
    request: bounded(z.object({ beforeId: id.optional() })),
    response: result(
      z.object({
        messages: z.array(
          z.object({
            id: z.string(),
            role: z.enum(["user", "assistant"]),
            content: z.string(),
            operations: z.array(z.string()),
            createdAt: z.number(),
          }),
        ),
        more: z.boolean(),
      }),
    ),
    async handler(ctx, args) {
      return run(ctx, "getChatHistory", false, () => listChatHistory(ctx, args.beforeId));
    },
  }),

  sendChatMessage: defineAction({
    description:
      "Museチャットに発言を送り、過去の履歴を踏まえた返答を受け取る。頼まれれば Muse OS 内のワークスペースのファイルも操作する（完全削除はせずゴミ箱行きまで）。持ち主のみ。",
    // signalId は画面側が送信時に出した作業合図の id。同じ id で持つことで、
    // 返答の終了（失敗も含む）で必ず仕事モードが終わる
    request: bounded(
      z.object({
        text: z.string().trim().min(1).max(8000),
        timeZone: z.string().max(64).optional(),
        signalId: signalId.optional(),
      }),
    ),
    response: result(
      z.object({
        user: z.object({
          id: z.string(),
          role: z.literal("user"),
          content: z.string(),
          operations: z.array(z.string()),
          createdAt: z.number(),
        }),
        assistant: z.object({
          id: z.string(),
          role: z.literal("assistant"),
          content: z.string(),
          operations: z.array(z.string()),
          createdAt: z.number(),
        }),
      }),
    ),
    async handler(ctx, args) {
      // 返答の生成は時間がかかるので、ほかのファイル操作を止める直列化（run の mutating）には入れない。
      // チャット同士の直列化と監査の記録は chat.ts 側で行う。
      if (ctx.viewer?.isOwner !== true) return FORBIDDEN;
      try {
        const sent = await sendChatMessage(ctx, args.text, args.timeZone ?? "UTC", args.signalId);
        if (sent.changed) ctx.invalidateQueries();
        return {
          ok: true as const,
          data: {
            user: { ...sent.user, role: "user" as const },
            assistant: { ...sent.assistant, role: "assistant" as const },
          },
        };
      } catch {
        console.error("action sendChatMessage failed");
        return { ok: false as const, code: "INTERNAL", error: "処理に失敗しました。時間をおいて、もう一度お試しください。" };
      }
    },
  }),

  clearChatHistory: defineAction({
    description: "Museチャットの会話履歴をすべて消す。画面で確認したあとだけ呼ぶ。持ち主のみ。",
    request: bounded(z.object({ confirm: z.literal(true) })),
    response: result(z.object({ count: z.number() })),
    async handler(ctx) {
      return run(ctx, "clearChatHistory", true, () => clearChatHistory(ctx));
    },
  }),

  // ---- ブラウザ ----

  getBrowserData: defineAction({
    description: "ブラウザのブックマークと履歴を返す。初めてのときは既定のブックマークを入れる。持ち主のみ。",
    request: bounded(z.object({})),
    response: result(browserDataSchema),
    async handler(ctx) {
      return run(ctx, "getBrowserData", false, () => readBrowserData(getDb(ctx)));
    },
  }),

  saveBrowserData: defineAction({
    description: "ブラウザのブックマークと履歴を保存する。持ち主のみ。",
    request: bounded(browserDataSchema),
    response: result(z.object({})),
    async handler(ctx, args) {
      return run(ctx, "saveBrowserData", true, async () => {
        const clean = (url: string) => validBrowserUrl(url);
        await putSetting(getDb(ctx), "browser", {
          bookmarks: args.bookmarks.filter((b) => clean(b.url)),
          history: args.history.filter((h) => clean(h.url)),
        });
        // 画面の読み直しは起こさない（履歴は開くたびに保存される）
        return {};
      }, args);
    },
  }),

  browserSearch: defineAction({
    description: "ブラウザのアドレス欄に入れた言葉をウェブ検索し、結果の一覧を返す。持ち主のみ。",
    request: bounded(z.object({ query: z.string().trim().min(1).max(500) })),
    response: result(
      z.object({
        summary: z.string(),
        results: z.array(
          z.object({
            title: z.string(),
            url: z.string(),
            source: z.string().nullable(),
            snippet: z.string().nullable(),
          }),
        ),
      }),
    ),
    async handler(ctx, args) {
      // 検索は時間がかかるので、ファイル操作を止める直列化には入れない。回数だけ数える
      return run(ctx, "browserSearch", false, async () => {
        if (rateLimited()) {
          throw new Refusal("RATE_LIMIT", "操作が多すぎます。1 分ほど待ってからやり直してください。");
        }
        let found;
        try {
          found = await ctx.tool.web_search(args.query, { language_code: "ja", timeout_secs: 30 });
        } catch {
          throw new Refusal("SEARCH_FAILED", "検索に失敗しました。接続を確かめて、もう一度お試しください。");
        }
        // 返答の形は実行環境で型が揺れることがあるので、ここで確かめてから使う
        const parsed = webSearchContentSchema.safeParse(found.content);
        if (!parsed.success) {
          throw new Refusal("SEARCH_FAILED", "検索に失敗しました。接続を確かめて、もう一度お試しください。");
        }
        const results = parsed.data.results
          .filter((r): r is typeof r & { url: string } => typeof r.url === "string" && validWebUrl(r.url))
          .slice(0, 20)
          .map((r) => ({
            title: r.title.slice(0, 300),
            url: r.url,
            source: r.source?.slice(0, 200) ?? null,
            snippet: r.snippet?.slice(0, 600) ?? null,
          }));
        return { summary: parsed.data.summary.slice(0, 2000), results };
      });
    },
  }),

  browserFetchPage: defineAction({
    description:
      "ブラウザで開くページを取得する。サイトによらずスクリプト等を除いた読み取り表示（タイトル・本文・画像・リンク）の材料を返す。持ち主のみ。",
    request: bounded(z.object({ url: z.string().trim().min(1).max(2048) })),
    response: result(browserPageSchema),
    async handler(ctx, args) {
      return run(ctx, "browserFetchPage", false, async () => {
        if (rateLimited()) {
          throw new Refusal("RATE_LIMIT", "操作が多すぎます。1 分ほど待ってからやり直してください。");
        }
        try {
          return await fetchBrowserPage(args.url);
        } catch (error) {
          throw new Refusal(
            "FETCH_FAILED",
            error instanceof Error ? error.message : "ページを取得できませんでした。",
          );
        }
      });
    },
  }),


  browserOpenLocal: defineAction({
    description:
      "ワークスペース内の HTML ファイルをブラウザで開く。スクリプトは実行せず取り除き、style 要素・相対参照の CSS・style 属性の見た目を反映した読み取り表示の材料を返す。フォルダのパスは index.html を開く。持ち主のみ。",
    request: bounded(z.object({ path: z.string().trim().min(1).max(2048) })),
    response: result(browserPageSchema),
    async handler(ctx, args) {
      return run(ctx, "browserOpenLocal", false, async () => {
        if (rateLimited()) {
          throw new Refusal("RATE_LIMIT", "操作が多すぎます。1 分ほど待ってからやり直してください。");
        }
        const db = getDb(ctx);
        const tree = await loadTree(db);
        const hooks = localHooks(ctx, tree);
        const resolved = hooks.resolveRef(args.path.split("#")[0]!, "v:/");
        let node: Node | null = null;
        if (resolved.kind === "file") node = tree.byId.get(resolved.id) ?? null;
        else if (resolved.kind === "folder") {
          const folder = resolvePath(tree, resolved.path);
          const index = folder
            ? childrenOf(tree, folder.id).find(
                (c) => c.kind === "file" && ["index.html", "index.htm"].includes(c.nameKey),
              )
            : undefined;
          if (!index) {
            throw new Refusal(
              "NOT_FOUND",
              `「${resolved.path}」には index.html がありません。ファイル名まで入れてください。`,
            );
          }
          node = index;
        } else if (resolved.kind === "missing") {
          throw new Refusal("NOT_FOUND", `「${resolved.path ?? args.path}」が見つかりません。パスを確かめてください。`);
        } else {
          throw new Refusal("BAD_PATH", "ワークスペース内のパス（v:/…）を入れてください。");
        }
        if (!node || node.kind !== "file") {
          throw new Refusal("NOT_FOUND", "ファイルが見つかりません。");
        }
        const path = pathOf(tree, node.id);
        if (!["html", "htm"].includes(extensionOf(node.name))) {
          throw new Refusal(
            "NOT_HTML",
            `「${node.name}」は HTML ファイルではありません。ブラウザで開けるのは .html / .htm です。`,
          );
        }
        const [content] = node.contentId
          ? await db.select().from(schema.contents).where(eq(schema.contents.id, node.contentId))
          : [];
        if (!content || content.kind !== "text") {
          throw new Refusal(
            "NOT_TEXT",
            "この HTML は文字として保存されていないため開けません（2 MiB を超えるか、UTF-8 でない文字コードの可能性があります）。UTF-8 で保存し直すと開けます。",
          );
        }
        const html = restoreBom(content.text ?? "", content.size);
        const page = await parseLocalPage(html, path, hooks);
        return {
          mode: "local" as const,
          url: path,
          title: page.title || node.name,
          embedAllowed: false,
          blocks: page.blocks,
          bodyStyle: page.bodyStyle,
          scriptsRemoved: page.scriptsRemoved,
          externalStylesSkipped: page.externalStylesSkipped,
          missingRefs: page.missingRefs,
          assets: page.assets,
          truncated: page.truncated,
        };
      });
    },
  }),

  seedLocalHtmlSample: defineAction({
    description:
      "ローカル HTML 表示のテスト用フォルダ（v:/ローカルHTMLテスト）を一度だけ作る。消したあとは作り直さない。持ち主のみ。",
    request: bounded(z.object({})),
    response: result(z.object({ created: z.boolean(), path: z.string() })),
    async handler(ctx) {
      return run(ctx, "seedLocalHtmlSample", true, async () => {
        const db = getDb(ctx);
        const path = `v:/${LOCAL_SAMPLE_FOLDER}/index.html`;
        if (await getSetting(db, "localHtmlSampleSeeded")) return { created: false, path };
        const ensureFolder = async (parentId: string, name: string): Promise<string> => {
          const tree = await loadTree(db);
          const existing = childrenOf(tree, parentId).find(
            (c) => c.kind === "folder" && c.nameKey === nameKey(name),
          );
          if (existing) return existing.id;
          const made = await createEntry(ctx, { parentId, kind: "folder", name, onConflict: "keepBoth" });
          if (!made.id) throw new Refusal("CONFLICT", `フォルダ「${name}」を作れませんでした。`);
          return made.id;
        };
        const rootFolder = await ensureFolder(ROOT_ID, LOCAL_SAMPLE_FOLDER);
        for (const file of LOCAL_SAMPLE_FILES) {
          let parentId = rootFolder;
          for (const folder of file.folders) parentId = await ensureFolder(parentId, folder);
          const tree = await loadTree(db);
          const existing = childrenOf(tree, parentId).find((c) => c.nameKey === nameKey(file.name));
          if (existing) continue;
          const made = await createEntry(ctx, {
            parentId,
            kind: "file",
            name: file.name,
            onConflict: "cancel",
          });
          if (made.id) {
            await saveTextEntry(ctx, { id: made.id, text: file.content, baseVersion: 1 });
          }
        }
        await putSetting(db, "localHtmlSampleSeeded", true);
        await audit(db, "seedLocalHtmlSample", `v:/${LOCAL_SAMPLE_FOLDER}`, "ok");
        ctx.invalidateQueries();
        return { created: true, path };
      }, undefined, true);
    },
  }),

  // ---- 部屋の背景：作業合図 ----

  task_start: defineAction({
    description:
      "Signal that Muse has started a task: the Muse OS room-background resident hurries to the desk PC and types. Call once before starting work, with a fresh alphanumeric id per task (e.g. task-a1, no content in the id); call again with the same id every 45 minutes on long tasks to keep it alive (signals expire after 60 minutes), and pair it with task_end using the same id. If the user also has a separate Muse Room space (slug: muse-room), signal it the same way with the same id so both rooms move together; skip it if it is not installed.",
    request: bounded(z.object({ id: signalId })),
    response: result(roomStateSchema.extend({ id: z.string(), continued: z.boolean() })),
    async handler(ctx, args) {
      if (!signalAllowed(ctx)) return FORBIDDEN;
      const db = getDb(ctx);
      const now = Date.now();
      await db.delete(schema.taskSignals).where(lt(schema.taskSignals.updatedAt, now - SIGNAL_EXPIRY_MS));
      const [existing] = await db.select().from(schema.taskSignals).where(eq(schema.taskSignals.id, args.id));
      if (existing) {
        await db.update(schema.taskSignals).set({ updatedAt: now }).where(eq(schema.taskSignals.id, args.id));
      } else {
        await db.insert(schema.taskSignals).values({ id: args.id, startedAt: now, updatedAt: now });
        await db
          .insert(schema.signalMeta)
          .values({ key: LAST_START_KEY, value: now })
          .onConflictDoUpdate({ target: schema.signalMeta.key, set: { value: now } });
      }
      // invalidateQueries はしない：合図で画面全体を再取得・リロードさせない。
      // 部屋は get_state を定期取得して追随する。
      return { ok: true as const, data: { ...(await readRoomState(ctx)), id: args.id, continued: Boolean(existing) } };
    },
  }),

  task_end: defineAction({
    description:
      "Signal that the task with this id is over (finished, failed, or paused waiting for the user): when no active tasks remain, the Muse OS room-background resident takes a breather and leaves the desk. Use the same id as the matching task_start. If you also signaled a separate Muse Room space, call its task_end with the same id too.",
    request: bounded(z.object({ id: signalId })),
    response: result(roomStateSchema.extend({ id: z.string(), ended: z.boolean() })),
    async handler(ctx, args) {
      if (!signalAllowed(ctx)) return FORBIDDEN;
      const db = getDb(ctx);
      const removed = await db
        .delete(schema.taskSignals)
        .where(eq(schema.taskSignals.id, args.id))
        .returning({ id: schema.taskSignals.id });
      // invalidateQueries はしない：task_start と同じ理由。
      return { ok: true as const, data: { ...(await readRoomState(ctx)), id: args.id, ended: removed.length > 0 } };
    },
  }),

  get_state: defineAction({
    description:
      "Read whether Muse is currently on a task (any unexpired task_start without its task_end), for the Muse OS room background's polling.",
    request: bounded(z.object({})),
    response: result(roomStateSchema),
    async handler(ctx) {
      if (ctx.viewer && !ctx.viewer.isOwner) {
        return {
          ok: true as const,
          data: {
            working: false,
            activeCount: 0,
            onAt: 0,
            lastStartAt: 0,
            serverNow: Date.now() / 1000,
            pendingInstructions: 0,
            workingInstructions: 0,
          },
        };
      }
      return { ok: true as const, data: await readRoomState(ctx) };
    },
  }),
} satisfies ActionsModule;
