// アップロードの列。窓を閉じても続くように、画面全体で 1 つ持つ。
import { CONFIG } from "../../../server/src/config";
import { blockedByName, nameKey, normalizeName } from "../../../server/src/policy";
import { api, ApiError, call, errorMessage } from "../api";
import { formatBytes } from "../lib/format";
import { askConflict, type ConflictAnswer } from "../ui/dialog";
import { bootData, refreshFiles } from "./session";
import { createStore } from "./store";

type Choice = ConflictAnswer["choice"];

export type Upload = {
  key: number;
  name: string;
  size: number;
  sent: number;
  state: "queued" | "sending" | "done" | "rejected" | "canceled" | "skipped";
  reason?: string;
};

type Task = { key: number; file: File; parentId: string; choice?: Choice; canceled: boolean };

export const uploadStore = createStore<Upload[]>([]);
const queue: Task[] = [];
let serial = 0;
let running = false;

function patch(key: number, change: Partial<Upload>) {
  uploadStore.set((list) => list.map((u) => (u.key === key ? { ...u, ...change } : u)));
}

export function cancelUpload(key: number) {
  const task = queue.find((t) => t.key === key);
  if (task) task.canceled = true;
  if (uploadStore.get().find((u) => u.key === key)?.state === "queued") patch(key, { state: "canceled" });
}

export function clearFinished() {
  uploadStore.set((list) => list.filter((u) => u.state === "queued" || u.state === "sending"));
}

export function uploading(): boolean {
  return uploadStore.get().some((u) => u.state === "queued" || u.state === "sending");
}

/** 送る前に名前・大きさ・残りの容量を確かめ、同じ名前があれば先にまとめて聞く */
export async function addFiles(files: File[], parentId: string): Promise<void> {
  if (!files.length) return;
  /** 置き先の名前と、それがフォルダか */
  let taken: Map<string, boolean>;
  let remaining: number;
  try {
    const listing = await call(api.listFiles({ folderId: parentId }));
    taken = new Map(listing.items.map((i) => [nameKey(i.name), i.kind === "folder"]));
    const pending = uploadStore
      .get()
      .filter((u) => u.state === "queued" || u.state === "sending")
      .reduce((sum, u) => sum + u.size, 0);
    remaining = listing.usage.quotaBytes - listing.usage.usedBytes - pending;
  } catch (error) {
    uploadStore.set((list) => [
      ...list,
      ...files.map((f) => ({ key: ++serial, name: f.name, size: f.size, sent: 0, state: "rejected" as const, reason: errorMessage(error) })),
    ]);
    return;
  }

  const accepted: { file: File; name: string }[] = [];
  const rows: Upload[] = [];
  for (const [index, file] of files.entries()) {
    if (index >= CONFIG.maxItemsPerOperation) {
      const reason = `一度に追加できるのは ${CONFIG.maxItemsPerOperation} 件までです（選んだのは ${files.length} 件）。`;
      rows.push({ key: ++serial, name: file.name, size: file.size, sent: 0, state: "rejected", reason });
      continue;
    }
    const checked = normalizeName(file.name);
    const reason =
      blockedByName(file.name) ??
      (checked.ok ? blockedByName(checked.name) : checked.error) ??
      (file.size > CONFIG.maxUploadFileBytes
        ? `1 ファイルの上限は ${formatBytes(CONFIG.maxUploadFileBytes)} です（このファイルは ${formatBytes(file.size)}）。`
        : file.size > remaining
          ? `容量が足りません。残り ${formatBytes(Math.max(0, remaining))}、このファイルは ${formatBytes(file.size)} です。`
          : null);
    if (reason || !checked.ok) {
      rows.push({ key: ++serial, name: file.name, size: file.size, sent: 0, state: "rejected", reason: reason ?? "" });
      continue;
    }
    remaining -= file.size;
    accepted.push({ file, name: checked.name });
  }
  if (rows.length) uploadStore.set((list) => [...list, ...rows]);

  const clashes = accepted.filter((a) => taken.has(nameKey(a.name)));
  const choices = new Map<File, Choice>();
  let all: { choice: Choice; folder: boolean } | null = null;
  for (const [index, clash] of clashes.entries()) {
    const folder = taken.get(nameKey(clash.name)) === true;
    // ファイルの置き換えの「すべてに適用」は、フォルダの置き換えには使わない
    let choice: Choice | null = all && (all.choice !== "replace" || all.folder || !folder) ? all.choice : null;
    if (!choice) {
      const answer = await askConflict(clash.name, true, folder, clashes.length - index > 1);
      if (!answer) return; // 窓を閉じたら、この回の送信は全部やめる
      choice = answer.choice;
      if (answer.applyAll) all = { choice, folder };
    }
    choices.set(clash.file, choice);
  }

  for (const { file, name } of accepted) {
    const choice = choices.get(file);
    const key = ++serial;
    const skipped = choice === "cancel";
    uploadStore.set((list) => [...list, { key, name, size: file.size, sent: 0, state: skipped ? "skipped" : "queued" }]);
    if (!skipped) queue.push({ key, file, parentId, choice, canceled: false });
  }
  void drain();
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(new ApiError("READ", "ファイルを読み取れませんでした。"));
    reader.readAsDataURL(blob);
  });
}

/** 回数の制限は待ってやり直す。通信の失敗は 1 回だけやり直す */
async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  let failures = 0;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === "RATE_LIMIT") await new Promise((r) => setTimeout(r, 5000));
      else if (error.code !== "NETWORK" || failures++ > 0) throw error;
    }
  }
}

async function send(task: Task): Promise<void> {
  const { key, file, parentId } = task;
  patch(key, { state: "sending" });
  let uploadId: string | null = null;
  const abort = async () => {
    if (uploadId) await call(api.uploadAbort({ uploadId })).catch(() => undefined);
  };
  let completing = false;
  try {
    const begun = await retrying(() => call(api.uploadBegin({ parentId, name: file.name, size: file.size })));
    uploadId = begun.uploadId;
    for (let idx = 0; idx < begun.chunkCount; idx++) {
      if (task.canceled) break;
      const dataBase64 = await toBase64(file.slice(idx * begun.chunkBytes, (idx + 1) * begun.chunkBytes));
      const reply = await retrying(() => call(api.uploadChunk({ uploadId: begun.uploadId, idx, dataBase64 })));
      patch(key, { sent: reply.receivedBytes });
    }
    if (task.canceled) {
      await abort();
      patch(key, { state: "canceled" });
      return;
    }
    let choice = task.choice;
    for (;;) {
      try {
        completing = true;
        const done = await retrying(() => call(api.uploadComplete({ uploadId: begun.uploadId, onConflict: choice })));
        patch(key, { state: done.id ? "done" : "skipped", sent: file.size });
        return;
      } catch (error) {
        const clash = error instanceof ApiError && error.code === "CONFLICT" ? error.conflicts[0] : undefined;
        if (!clash) throw error;
        completing = false;
        // 送っている間に同じ名前ができた
        const answer = await askConflict(clash.name, clash.replaceable, clash.folder, false);
        if (!answer || answer.choice === "cancel") {
          await abort();
          patch(key, { state: "skipped" });
          return;
        }
        choice = answer.choice;
      }
    }
  } catch (error) {
    await abort();
    // 確定の応答だけが届かないことがあるので、失敗と言い切らない
    const unsure = completing && error instanceof ApiError && (error.code === "NETWORK" || error.code === "UPLOAD_NOT_FOUND");
    const reason = unsure ? "通信が切れました。保存できたかは、一覧で確かめてください。" : errorMessage(error);
    patch(key, { state: "rejected", reason });
  }
}

async function drain() {
  if (running) return;
  running = true;
  try {
    for (let task = queue[0]; task; task = queue[0]) {
      if (!task.canceled) await send(task);
      queue.shift();
      if (bootData()) void refreshFiles();
    }
  } finally {
    running = false;
  }
}

addEventListener("beforeunload", (event) => {
  if (uploading()) event.preventDefault();
});
