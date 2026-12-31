// drizzle/ の移行（0001〜0003）と同じ表の定義。表を変えるときは両方をそろえる。
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

/** ファイルの中身。コピーは同じ行を指し、どこからも指されなくなったら消す。大きさはここだけに持つ */
export const contents = sqliteTable("contents", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["text", "blob"] }).notNull(),
  size: integer("size").notNull(),
  /** kind = text のときだけ入る */
  text: text("text"),
  createdAt: integer("created_at").notNull(),
});

/** kind = blob の中身の断片 */
export const contentParts = sqliteTable(
  "content_parts",
  {
    contentId: text("content_id")
      .notNull()
      .references(() => contents.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    blobKey: text("blob_key").notNull(),
    size: integer("size").notNull(),
  },
  (t) => [primaryKey({ columns: [t.contentId, t.idx] }), uniqueIndex("content_parts_blob_key").on(t.blobKey)],
);

/** ファイルとフォルダ。id が root と trash の 2 行だけ parent_id が空 */
export const items = sqliteTable(
  "items",
  {
    id: text("id").primaryKey(),
    parentId: text("parent_id").references((): AnySQLiteColumn => items.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    kind: text("kind", { enum: ["file", "folder"] }).notNull(),
    mime: text("mime"),
    contentId: text("content_id").references(() => contents.id, { onDelete: "restrict" }),
    version: integer("version").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    trashedAt: integer("trashed_at"),
    originalParentId: text("original_parent_id").references((): AnySQLiteColumn => items.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    // ゴミ箱の直下だけは同じ名前が並んでよい
    uniqueIndex("items_parent_name").on(t.parentId, t.nameKey).where(sql`parent_id <> 'trash'`),
    index("items_parent").on(t.parentId),
    index("items_content").on(t.contentId),
  ],
);

/** 送信の途中のファイル。受け取った量は upload_parts から数える */
export const uploads = sqliteTable("uploads", {
  id: text("id").primaryKey(),
  parentId: text("parent_id").references(() => items.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const uploadParts = sqliteTable(
  "upload_parts",
  {
    uploadId: text("upload_id")
      .notNull()
      .references(() => uploads.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    /** blob に置いた断片の鍵。文字で持つときは空 */
    blobKey: text("blob_key"),
    /** 2 MiB 以下の UTF-8 の文字。blob に置くときは空 */
    text: text("text"),
    size: integer("size").notNull(),
  },
  (t) => [primaryKey({ columns: [t.uploadId, t.idx] }), uniqueIndex("upload_parts_blob_key").on(t.blobKey)],
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).$type<unknown>().notNull(),
});

export const terminalHistory = sqliteTable("terminal_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  line: text("line").notNull(),
  createdAt: integer("created_at").notNull(),
});

/** 部屋の背景への作業合図。task_start ごとに 1 行、60 分で失効する */
export const taskSignals = sqliteTable("task_signals", {
  id: text("id").primaryKey(),
  startedAt: integer("started_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const signalMeta = sqliteTable("signal_meta", {
  key: text("key").primaryKey(),
  value: integer("value").notNull(),
});

/** Museチャットの会話履歴。operations は実行したファイル操作の要約（JSON の文字） */
export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    content: text("content").notNull(),
    operations: text("operations"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("chat_messages_created").on(t.createdAt)],
);

/** 操作の記録。ファイルの中身は入れない */
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  at: integer("at").notNull(),
  action: text("action").notNull(),
  target: text("target").notNull(),
  result: text("result", { enum: ["ok", "refused", "error"] }).notNull(),
});
