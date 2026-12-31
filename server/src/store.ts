// 表の読み書きと、アクション（とターミナル）が使う操作。
// 断るときは Refusal を投げる。呼び出し側が画面向けの返答と監査の記録にする。
import type { Ctx } from "@hatch/space-sdk";
import { and, asc, eq, lt, notExists, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { CONFIG } from "./config";
import { keepBothName, mimeForName, nameKey, normalizeName, normalizePath } from "./policy";
import * as schema from "./schema";

export const ROOT_ID = "root";
export const TRASH_ID = "trash";

export function getDb(ctx: Ctx) {
  return ctx.db<typeof schema>();
}
export type Db = ReturnType<typeof getDb>;
export type Statement = BatchItem<"sqlite">;

/** folder = 置き換えるとフォルダが関わる（置き換えられる側はゴミ箱へ移る） */
export type Conflict = { id: string; name: string; replaceable: boolean; folder: boolean };
export type ConflictChoice = "keepBoth" | "replace" | "cancel";

export class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly target = "",
    readonly conflicts?: Conflict[],
  ) {
    super(message);
  }
}

/** まとめて書く。途中で失敗したら全部取り消される */
export async function runBatch(db: Db, statements: Statement[]): Promise<void> {
  const [first, ...rest] = statements;
  if (!first) return;
  await db.batch([first, ...rest]);
}

export function newId(): string {
  return crypto.randomUUID();
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(2)} ${units[unit]}`;
}

// ---- 項目の木 ----

export type Node = typeof schema.items.$inferSelect & {
  size: number;
  contentKind: "text" | "blob" | null;
};
export type Tree = { byId: Map<string, Node>; children: Map<string, Node[]> };

/** 全部の項目を 1 回で読む（中身の文字は読まない） */
export async function loadTree(db: Db): Promise<Tree> {
  const rows = await db
    .select({ item: schema.items, size: schema.contents.size, contentKind: schema.contents.kind })
    .from(schema.items)
    .leftJoin(schema.contents, eq(schema.items.contentId, schema.contents.id));
  const byId = new Map<string, Node>();
  const children = new Map<string, Node[]>();
  for (const row of rows) {
    const node: Node = { ...row.item, size: row.size ?? 0, contentKind: row.contentKind };
    byId.set(node.id, node);
    if (node.parentId) {
      const list = children.get(node.parentId);
      if (list) list.push(node);
      else children.set(node.parentId, [node]);
    }
  }
  return { byId, children };
}

export function childrenOf(tree: Tree, id: string): Node[] {
  return tree.children.get(id) ?? [];
}

/** root から id までの並び（両端を含む） */
export function chainOf(tree: Tree, id: string): Node[] {
  const chain: Node[] = [];
  let node = tree.byId.get(id);
  while (node && chain.length < 1000) {
    chain.unshift(node);
    node = node.parentId ? tree.byId.get(node.parentId) : undefined;
  }
  return chain;
}

export function pathOf(tree: Tree, id: string): string {
  const chain = chainOf(tree, id);
  const scheme = chain[0]?.id === TRASH_ID ? "trash:/" : "v:/";
  return scheme + chain.slice(1).map((n) => n.name).join("/");
}

/** ゴミ箱の中でなく、存在する項目 */
export function isLive(tree: Tree, id: string): boolean {
  return chainOf(tree, id)[0]?.id === ROOT_ID;
}

/** id 自身と下の全部。親が先に並ぶ */
export function subtree(tree: Tree, id: string): Node[] {
  const start = tree.byId.get(id);
  if (!start) return [];
  const out = [start];
  for (let i = 0; i < out.length; i++) out.push(...childrenOf(tree, out[i]!.id));
  return out;
}

export function usedBytes(tree: Tree): number {
  let total = 0;
  for (const node of tree.byId.values()) total += node.size;
  return total;
}

export function requireItem(tree: Tree, id: string): Node {
  const node = tree.byId.get(id);
  if (!node || !isLive(tree, id)) {
    throw new Refusal("NOT_FOUND", "項目が見つかりません。移動または削除された可能性があります。");
  }
  return node;
}

export function requireFolder(tree: Tree, id: string): Node {
  const node = requireItem(tree, id);
  if (node.kind !== "folder") throw new Refusal("NOT_A_FOLDER", "フォルダではありません。", pathOf(tree, id));
  return node;
}

/** v:/ の論理パスから項目を引く。無ければ null */
export function resolvePath(tree: Tree, path: string, cwd: readonly string[] = []): Node | null {
  const parsed = normalizePath(path, cwd);
  if (!parsed.ok) return null;
  let node = tree.byId.get(ROOT_ID) ?? null;
  for (const segment of parsed.segments) {
    node = node ? (childrenOf(tree, node.id).find((c) => c.nameKey === nameKey(segment)) ?? null) : null;
  }
  return node;
}

export function validName(raw: string): string {
  const checked = normalizeName(raw);
  if (!checked.ok) throw new Refusal("BAD_NAME", checked.error);
  return checked.name;
}

// ---- 容量 ----

export type Capacity = {
  quotaBytes: number;
  totalBytes: number | null;
  /** measured = 実測の半分 / provisional = 測れないときの仮の値 */
  basis: "measured" | "provisional";
  measuredAt: number;
  source: string;
};

export async function getSetting(db: Db, key: string): Promise<unknown> {
  const [row] = await db.select().from(schema.settings).where(eq(schema.settings.key, key));
  return row?.value;
}

export function putSetting(db: Db, key: string, value: unknown) {
  return db
    .insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}

export async function getCapacity(db: Db): Promise<Capacity> {
  const saved = (await getSetting(db, "capacity")) as Capacity | undefined;
  return (
    saved ?? {
      quotaBytes: CONFIG.provisionalQuotaBytes,
      totalBytes: null,
      basis: "provisional",
      measuredAt: Date.now(),
      source: "測定していません",
    }
  );
}

/** 送信の途中のファイルが予約している量 */
export async function reservedBytes(db: Db, exceptUploadId?: string): Promise<number> {
  const rows = await db.select().from(schema.uploads);
  return rows.filter((r) => r.id !== exceptUploadId).reduce((sum, r) => sum + r.size, 0);
}

export async function assertQuota(db: Db, used: number, adding: number, target: string): Promise<void> {
  const { quotaBytes } = await getCapacity(db);
  if (adding > 0 && used + adding > quotaBytes) {
    throw new Refusal(
      "QUOTA",
      `容量が足りません。上限 ${formatBytes(quotaBytes)}、使用中 ${formatBytes(used)}、追加 ${formatBytes(adding)} です。`,
      target,
    );
  }
}

// ---- 中身の片付け ----

/** どこからも指されなくなった content を、blob ごと消す。blob を消せなければ行を残し、後の片付けでやり直す */
export async function collectContents(ctx: Ctx, contentIds: Iterable<string>): Promise<void> {
  const db = getDb(ctx);
  for (const id of new Set(contentIds)) {
    const [used] = await db
      .select({ n: sql<number>`count(*)` })
      .from(schema.items)
      .where(eq(schema.items.contentId, id));
    if (used && used.n > 0) continue;
    const parts = await db.select().from(schema.contentParts).where(eq(schema.contentParts.contentId, id));
    if (!(await deleteBlobs(ctx, parts.map((p) => p.blobKey)))) continue;
    await runBatch(db, [
      db.delete(schema.contentParts).where(eq(schema.contentParts.contentId, id)),
      db.delete(schema.contents).where(eq(schema.contents.id, id)),
    ]);
  }
}

/** 全部消せたら true。失敗しても続ける（鍵は記録に出さない） */
export async function deleteBlobs(ctx: Ctx, keys: (string | null)[]): Promise<boolean> {
  let all = true;
  for (const key of keys) {
    if (key) await ctx.blobs.delete(key).catch(() => (all = false));
  }
  return all;
}

/** 途中で止まって残った中身（どの項目も指さない content）を、少しずつ片付ける */
export async function dropOrphanContents(ctx: Ctx): Promise<void> {
  const db = getDb(ctx);
  const orphans = await db
    .select({ id: schema.contents.id })
    .from(schema.contents)
    .where(notExists(db.select({ one: sql`1` }).from(schema.items).where(eq(schema.items.contentId, schema.contents.id))))
    .limit(20);
  await collectContents(ctx, orphans.map((row) => row.id));
}

export function uploadBlobKey(uploadId: string, idx: number): string {
  return `u/${uploadId}/${idx}`;
}

/** blob が残っていなければ true */
async function removeBlob(ctx: Ctx, key: string): Promise<boolean> {
  // 確かめられないときは、あるものとして消してみる
  const found = await ctx.blobs.head(key).catch(() => undefined);
  return found === null || deleteBlobs(ctx, [key]);
}

/** 送信の途中のデータを消す。blob を消せてから行を消し、消せなかった分は期限切れにして、次の片付けでやり直す */
export async function dropUpload(ctx: Ctx, uploadId: string): Promise<void> {
  const db = getDb(ctx);
  const [upload] = await db.select().from(schema.uploads).where(eq(schema.uploads.id, uploadId));
  if (!upload) return;
  const parts = await db.select().from(schema.uploadParts).where(eq(schema.uploadParts.uploadId, uploadId));
  const rows = new Map(parts.map((p) => [p.idx, p]));
  const removed: Statement[] = [];
  let all = true;
  // blob を置いたあと表へ書けなかった断片は行が無いので、番号から鍵を作って探す
  for (let idx = 0; idx < Math.ceil(upload.size / CONFIG.uploadChunkBytes); idx++) {
    const row = rows.get(idx);
    if (row && row.blobKey === null) continue;
    if (!(await removeBlob(ctx, row?.blobKey ?? uploadBlobKey(uploadId, idx)))) all = false;
    else if (row) {
      removed.push(
        db
          .delete(schema.uploadParts)
          .where(and(eq(schema.uploadParts.uploadId, uploadId), eq(schema.uploadParts.idx, idx))),
      );
    }
  }
  if (all) {
    await runBatch(db, [
      db.delete(schema.uploadParts).where(eq(schema.uploadParts.uploadId, uploadId)),
      db.delete(schema.uploads).where(eq(schema.uploads.id, uploadId)),
    ]);
  } else {
    await runBatch(db, [
      ...removed,
      db.update(schema.uploads).set({ expiresAt: Date.now() - 1 }).where(eq(schema.uploads.id, uploadId)),
    ]);
  }
}

export async function dropExpiredUploads(ctx: Ctx): Promise<void> {
  const expired = await getDb(ctx)
    .select({ id: schema.uploads.id })
    .from(schema.uploads)
    .where(lt(schema.uploads.expiresAt, Date.now()))
    .orderBy(asc(schema.uploads.expiresAt))
    .limit(20);
  for (const row of expired) await dropUpload(ctx, row.id);
}

// ---- 監査の記録 ----

export async function audit(db: Db, action: string, target: string, result: "ok" | "refused" | "error") {
  await db.insert(schema.auditLog).values({ at: Date.now(), action, target: target.slice(0, 2000), result });
}

// ---- 同じ名前の扱いと、作成・名前の変更・移動・コピー ----

export type Placement =
  | { kind: "new"; name: string }
  /** toTrash = フォルダが関わるので、相手はゴミ箱へ移して、新しい方をその名前で置く */
  | { kind: "replace"; name: string; target: Node; toTrash: boolean }
  | { kind: "skip" };

/**
 * folder に name で置くときの扱いを決める。taken は置き先の nameKey と、その持ち主。
 * choice が無くて同じ名前があれば CONFLICT で断る（黙って上書きしない）。
 */
export function place(
  taken: Map<string, Node | null>,
  id: string,
  name: string,
  isFile: boolean,
  choice: ConflictChoice | undefined,
  conflicts: Conflict[],
): Placement {
  const key = nameKey(name);
  if (!taken.has(key)) return { kind: "new", name };
  const other = taken.get(key) ?? null;
  const replaceable = other !== null && other.id !== id;
  const folder = replaceable && (!isFile || other.kind === "folder");
  // other が null なのは、この回で先に置いた項目。置き換えると消えるので、両方残す
  if (choice === "keepBoth" || (choice === "replace" && other === null)) return { kind: "new", name: keepBothName(name, new Set(taken.keys())) };
  if (choice === "cancel") return { kind: "skip" };
  if (choice === "replace") {
    if (!replaceable) throw new Refusal("CANNOT_REPLACE", `「${name}」は置き換えできません。両方残すか、やめてください。`);
    return { kind: "replace", name: folder ? name : other.name, target: other, toTrash: folder };
  }
  conflicts.push({ id, name, replaceable, folder });
  return { kind: "skip" };
}

/** ゴミ箱へ移す。中身は残り、元の場所を覚える */
export function trashStatement(db: Db, node: Node): Statement {
  return db
    .update(schema.items)
    .set({ parentId: TRASH_ID, trashedAt: Date.now(), originalParentId: node.parentId })
    .where(eq(schema.items.id, node.id));
}

/** 下の項目も写す。中身は同じ content を指す */
export function copyStatements(db: Db, tree: Tree, source: Node, parentId: string, name: string) {
  const newIds = new Map<string, string>();
  const statements: Statement[] = [];
  let bytes = 0;
  const nodes = subtree(tree, source.id);
  if (nodes.length > CONFIG.maxItemsPerOperation * 4) {
    throw new Refusal("TOO_MANY", "一度にコピーする項目が多すぎます。分けてコピーしてください。");
  }
  for (const node of nodes) {
    const isTop = node.id === source.id;
    const row = itemRow(
      isTop ? parentId : newIds.get(node.parentId!)!,
      isTop ? name : node.name,
      node.kind,
      node.contentId,
    );
    newIds.set(node.id, row.id);
    statements.push(db.insert(schema.items).values(row));
    bytes += node.size;
  }
  return { id: newIds.get(source.id)!, statements, bytes, count: nodes.length };
}

/** 名前を変えて別の場所へ移す。版は中身が変わったときだけ上げる */
export function moveStatement(db: Db, source: Node, parentId: string, name: string): Statement {
  return db
    .update(schema.items)
    .set({
      parentId,
      name,
      nameKey: nameKey(name),
      mime: source.kind === "file" ? mimeForName(name) : null,
      updatedAt: Date.now(),
      trashedAt: null,
      originalParentId: null,
    })
    .where(eq(schema.items.id, source.id));
}

export function takenNames(tree: Tree, folderId: string, exceptId?: string): Map<string, Node | null> {
  return new Map(
    childrenOf(tree, folderId)
      .filter((n) => n.id !== exceptId)
      .map((n) => [n.nameKey, n]),
  );
}

export function conflictRefusal(conflicts: Conflict[], target: string): Refusal {
  return new Refusal("CONFLICT", "同じ名前の項目があります。", target, conflicts);
}

/** 新しい項目の行 */
export function itemRow(
  parentId: string,
  name: string,
  kind: "file" | "folder",
  contentId: string | null,
): typeof schema.items.$inferInsert {
  const now = Date.now();
  return {
    id: newId(),
    parentId,
    name,
    nameKey: nameKey(name),
    kind,
    mime: kind === "file" ? mimeForName(name) : null,
    contentId,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

/** 置き換え。相手の項目に中身を移し、版を上げる */
export function replaceContent(db: Db, target: Node, contentId: string): Statement {
  return db
    .update(schema.items)
    .set({ contentId, version: target.version + 1, updatedAt: Date.now() })
    .where(eq(schema.items.id, target.id));
}

export async function createEntry(
  ctx: Ctx,
  input: { parentId: string; kind: "file" | "folder"; name: string; onConflict?: ConflictChoice },
): Promise<{ id: string | null; path: string }> {
  const db = getDb(ctx);
  const tree = await loadTree(db);
  const parent = requireFolder(tree, input.parentId);
  const name = validName(input.name);
  const conflicts: Conflict[] = [];
  const placed = place(takenNames(tree, parent.id), "", name, input.kind === "file", input.onConflict, conflicts);
  const base = pathOf(tree, parent.id).replace(/\/?$/, "/");
  if (conflicts.length) throw conflictRefusal(conflicts, base + name);
  if (placed.kind === "skip") return { id: null, path: base + name };
  const statements: Statement[] = [];
  let contentId: string | null = null;
  if (input.kind === "file") {
    contentId = newId();
    statements.push(
      db.insert(schema.contents).values({ id: contentId, kind: "text", size: 0, text: "", createdAt: Date.now() }),
    );
  }
  if (placed.kind === "replace") {
    if (!placed.toTrash) {
      statements.push(replaceContent(db, placed.target, contentId!));
      await runBatch(db, statements);
      await collectContents(ctx, [placed.target.contentId!]);
      return { id: placed.target.id, path: base + placed.name };
    }
    statements.push(trashStatement(db, placed.target));
  }
  const row = itemRow(parent.id, placed.name, input.kind, contentId);
  statements.push(db.insert(schema.items).values(row));
  await runBatch(db, statements);
  return { id: row.id, path: base + placed.name };
}

export async function renameEntry(
  ctx: Ctx,
  input: { id: string; name: string; onConflict?: ConflictChoice },
): Promise<{ id: string | null; from: string; to: string }> {
  const db = getDb(ctx);
  const tree = await loadTree(db);
  const node = requireItem(tree, input.id);
  if (!node.parentId) throw new Refusal("FORBIDDEN_TARGET", "この場所の名前は変えられません。");
  const name = validName(input.name);
  const from = pathOf(tree, node.id);
  const conflicts: Conflict[] = [];
  const taken = takenNames(tree, node.parentId, node.id);
  const placed = place(taken, node.id, name, node.kind === "file", input.onConflict, conflicts);
  if (conflicts.length) throw conflictRefusal(conflicts, from);
  if (placed.kind === "skip") return { id: node.id, from, to: from };
  const to = pathOf(tree, node.parentId).replace(/\/?$/, "/") + placed.name;
  if (placed.kind === "replace" && !placed.toTrash) {
    await runBatch(db, [
      db.delete(schema.items).where(eq(schema.items.id, node.id)),
      replaceContent(db, placed.target, node.contentId!),
    ]);
    await collectContents(ctx, [placed.target.contentId!]);
    return { id: placed.target.id, from, to };
  }
  if (placed.name !== node.name) {
    const statements: Statement[] = placed.kind === "replace" ? [trashStatement(db, placed.target)] : [];
    statements.push(moveStatement(db, node, node.parentId, placed.name));
    await runBatch(db, statements);
  }
  return { id: node.id, from, to };
}

export async function transferEntries(
  ctx: Ctx,
  input: {
    ids: string[];
    targetId: string;
    mode: "move" | "copy";
    onConflict?: ConflictChoice;
    decisions?: { id: string; choice: ConflictChoice }[];
  },
): Promise<{ done: string[]; skipped: number; target: string }> {
  const db = getDb(ctx);
  const tree = await loadTree(db);
  const target = requireFolder(tree, input.targetId);
  const targetPath = pathOf(tree, target.id);
  const decisions = new Map((input.decisions ?? []).map((d) => [d.id, d.choice]));
  const sources = [...new Set(input.ids)].map((id) => requireItem(tree, id));
  const chain = new Set(chainOf(tree, target.id).map((n) => n.id));
  for (const source of sources) {
    if (!source.parentId) throw new Refusal("FORBIDDEN_TARGET", "この場所は移動やコピーができません。");
    if (chain.has(source.id)) {
      throw new Refusal("INTO_ITSELF", "フォルダを、そのフォルダ自身や中のフォルダへは入れられません。", targetPath);
    }
  }

  const taken = takenNames(tree, target.id);
  const conflicts: Conflict[] = [];
  const statements: Statement[] = [];
  const released: string[] = [];
  const done: string[] = [];
  let skipped = 0;
  let adding = 0;
  let copied = 0;
  for (const source of sources) {
    // 同じ場所への移動は何もしない
    if (input.mode === "move" && source.parentId === target.id) continue;
    const choice = decisions.get(source.id) ?? input.onConflict;
    const placed = place(taken, source.id, source.name, source.kind === "file", choice, conflicts);
    if (placed.kind === "skip") {
      skipped++;
      continue;
    }
    taken.set(nameKey(placed.name), null);
    if (placed.kind === "replace") {
      if (!placed.toTrash) {
        statements.push(replaceContent(db, placed.target, source.contentId!));
        released.push(placed.target.contentId!);
        if (input.mode === "move") statements.push(db.delete(schema.items).where(eq(schema.items.id, source.id)));
        else adding += source.size - placed.target.size;
        done.push(placed.target.id);
        continue;
      }
      statements.push(trashStatement(db, placed.target));
    }
    if (input.mode === "move") {
      statements.push(moveStatement(db, source, target.id, placed.name));
      done.push(source.id);
      continue;
    }
    const copy = copyStatements(db, tree, source, target.id, placed.name);
    statements.push(...copy.statements);
    adding += copy.bytes;
    copied += copy.count;
    if (copied > CONFIG.maxItemsPerOperation * 4) {
      throw new Refusal("TOO_MANY", "一度にコピーする項目が多すぎます。分けてコピーしてください。", targetPath);
    }
    done.push(copy.id);
  }
  if (conflicts.length) throw conflictRefusal(conflicts, targetPath);
  await assertQuota(db, usedBytes(tree) + (await reservedBytes(db)), adding, targetPath);
  await runBatch(db, statements);
  await collectContents(ctx, released);
  return { done, skipped, target: targetPath };
}

// ---- ゴミ箱 ----

export async function trashEntries(ctx: Ctx, ids: string[]): Promise<{ done: string[]; paths: string[] }> {
  const db = getDb(ctx);
  const tree = await loadTree(db);
  const wanted = new Set(ids);
  const nodes = [...wanted].map((id) => requireItem(tree, id));
  if (nodes.some((n) => !n.parentId)) throw new Refusal("FORBIDDEN_TARGET", "この場所はゴミ箱へ移せません。");
  // 親も選ばれている項目は、親と一緒に移る
  const tops = nodes.filter((n) => chainOf(tree, n.id).every((c) => c.id === n.id || !wanted.has(c.id)));
  await runBatch(db, tops.map((n) => trashStatement(db, n)));
  return { done: tops.map((n) => n.id), paths: tops.map((n) => pathOf(tree, n.id)) };
}

function requireTrashed(tree: Tree, id: string): Node {
  const node = tree.byId.get(id);
  if (!node || node.parentId !== TRASH_ID) {
    throw new Refusal("NOT_FOUND", "ゴミ箱にその項目はありません。元に戻したか、削除した可能性があります。");
  }
  return node;
}

/** 元の場所へ戻す。元の場所が無くなっていればワークスペースの直下へ */
export async function restoreEntries(
  ctx: Ctx,
  input: { ids: string[]; onConflict?: ConflictChoice; decisions?: { id: string; choice: ConflictChoice }[] },
): Promise<{ done: string[]; skipped: number; toRoot: number; paths: string[] }> {
  const db = getDb(ctx);
  const tree = await loadTree(db);
  const decisions = new Map((input.decisions ?? []).map((d) => [d.id, d.choice]));
  const nodes = [...new Set(input.ids)].map((id) => requireTrashed(tree, id));
  const takenByFolder = new Map<string, Map<string, Node | null>>();
  const conflicts: Conflict[] = [];
  const statements: Statement[] = [];
  const released: string[] = [];
  const done: string[] = [];
  const paths: string[] = [];
  let skipped = 0;
  let toRoot = 0;

  // 元の場所が、同じ回で戻すフォルダ（の中）なら、そのフォルダを先に戻す
  const wanted = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>();
  const ordered: Node[] = [];
  const visit = (node: Node) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const [root, top] = node.originalParentId ? chainOf(tree, node.originalParentId) : [];
    const first = root?.id === TRASH_ID && top ? wanted.get(top.id) : undefined;
    if (first) visit(first);
    ordered.push(node);
  };
  nodes.forEach(visit);

  // 後の項目の行き先と道順に使うので、読んだ木の上でも動かす
  const relocate = (node: Node, parentId: string, name: string) => {
    tree.children.set(node.parentId!, childrenOf(tree, node.parentId!).filter((c) => c.id !== node.id));
    node.parentId = parentId;
    node.name = name;
    node.nameKey = nameKey(name);
    tree.children.set(parentId, [...childrenOf(tree, parentId), node]);
  };

  for (const node of ordered) {
    const original = node.originalParentId ? tree.byId.get(node.originalParentId) : undefined;
    const usable = original !== undefined && original.kind === "folder" && isLive(tree, original.id);
    const parentId = usable ? original.id : ROOT_ID;
    let taken = takenByFolder.get(parentId);
    if (!taken) takenByFolder.set(parentId, (taken = takenNames(tree, parentId)));
    const choice = decisions.get(node.id) ?? input.onConflict;
    const placed = place(taken, node.id, node.name, node.kind === "file", choice, conflicts);
    if (placed.kind === "skip") {
      // 問いを返すフォルダの中身は、そのフォルダへ戻るものとして先を確かめる（直下の同名とは比べない）
      if (choice === undefined) relocate(node, parentId, node.name);
      skipped++;
      continue;
    }
    taken.set(nameKey(placed.name), null);
    if (!usable) toRoot++;
    paths.push(pathOf(tree, parentId).replace(/\/?$/, "/") + placed.name);
    if (placed.kind === "replace") {
      if (!placed.toTrash) {
        statements.push(
          replaceContent(db, placed.target, node.contentId!),
          db.delete(schema.items).where(eq(schema.items.id, node.id)),
        );
        released.push(placed.target.contentId!);
        done.push(placed.target.id);
        continue;
      }
      statements.push(trashStatement(db, placed.target));
      relocate(placed.target, TRASH_ID, placed.target.name);
    }
    relocate(node, parentId, placed.name);
    statements.push(
      db
        .update(schema.items)
        .set({ parentId, name: placed.name, nameKey: nameKey(placed.name), trashedAt: null, originalParentId: null })
        .where(eq(schema.items.id, node.id)),
    );
    done.push(node.id);
  }
  if (conflicts.length) throw conflictRefusal(conflicts, "trash:/");
  await runBatch(db, statements);
  await collectContents(ctx, released);
  return { done, skipped, toRoot, paths };
}

/** ゴミ箱の項目を完全に消す。ids が null ならゴミ箱を空にする */
export async function deleteEntries(ctx: Ctx, ids: string[] | null): Promise<{ count: number; paths: string[] }> {
  const db = getDb(ctx);
  const tree = await loadTree(db);
  const tops = ids ? [...new Set(ids)].map((id) => requireTrashed(tree, id)) : childrenOf(tree, TRASH_ID);
  // 親を指す外部キーがあるので、下の項目から消す
  const nodes = tops.flatMap((top) => subtree(tree, top.id).reverse());
  await runBatch(db, nodes.map((n) => db.delete(schema.items).where(eq(schema.items.id, n.id))));
  await collectContents(ctx, nodes.flatMap((n) => (n.contentId ? [n.contentId] : [])));
  return { count: tops.length, paths: tops.map((n) => pathOf(tree, n.id)) };
}

// ---- 文字の保存 ----

export async function saveTextEntry(
  ctx: Ctx,
  input: { id: string; text: string; baseVersion: number; asCopy?: boolean; name?: string },
): Promise<{ id: string; version: number; path: string }> {
  const db = getDb(ctx);
  const tree = await loadTree(db);
  const existing = tree.byId.get(input.id);
  const size = new TextEncoder().encode(input.text).length;
  if (size > CONFIG.maxTextEditBytes) {
    const exact = (n: number) => `${formatBytes(n)}（${n.toLocaleString("ja-JP")} バイト）`;
    throw new Refusal(
      "TOO_LARGE",
      `保存できる文字は ${exact(CONFIG.maxTextEditBytes)} までです。今は ${exact(size)} です。`,
    );
  }
  if (input.text.includes("\u0000")) throw new Refusal("BINARY", "NUL の文字を含むため、文字として保存できません。");
  const contentId = newId();
  const content = db.insert(schema.contents).values({ id: contentId, kind: "text", size, text: input.text, createdAt: Date.now() });
  const reserved = await reservedBytes(db);

  if (input.asCopy) {
    const parentId = existing?.parentId && isLive(tree, existing.id) ? existing.parentId : ROOT_ID;
    const wanted = validName(existing?.name ?? input.name ?? "名称未設定.txt");
    const taken = takenNames(tree, parentId);
    const name = taken.has(nameKey(wanted)) ? keepBothName(wanted, new Set(taken.keys())) : wanted;
    const path = pathOf(tree, parentId).replace(/\/?$/, "/") + name;
    await assertQuota(db, usedBytes(tree) + reserved, size, path);
    const row = itemRow(parentId, name, "file", contentId);
    await runBatch(db, [content, db.insert(schema.items).values(row)]);
    return { id: row.id, version: 1, path };
  }

  const node = requireItem(tree, input.id);
  const path = pathOf(tree, node.id);
  if (node.kind !== "file" || node.contentKind !== "text") {
    throw new Refusal("NOT_TEXT", "このファイルは文字として編集できません。", path);
  }
  if (node.version !== input.baseVersion) {
    throw new Refusal("VERSION_CONFLICT", "開いたあとで、このファイルは別の操作で変わりました。", path);
  }
  await assertQuota(db, usedBytes(tree) + reserved, size - node.size, path);
  await runBatch(db, [content, replaceContent(db, node, contentId)]);
  await collectContents(ctx, [node.contentId!]);
  return { id: node.id, version: node.version + 1, path };
}
