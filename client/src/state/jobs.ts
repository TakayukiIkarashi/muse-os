// ダウンロードと ZIP の書き出し。進みを出し、途中で中止できる。
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { CONFIG } from "../../../server/src/config";
import { categoryOf } from "../../../server/src/policy";
import { api, ApiError, call, errorMessage, type ItemInfo } from "../api";
import { openFile } from "../lib/files";
import { formatBytes } from "../lib/format";
import { toast } from "../ui/toast";
import { createStore } from "./store";

export type Job = {
  key: number;
  name: string;
  kind: "download" | "zip";
  done: number;
  total: number;
  state: "running" | "done" | "canceled" | "failed";
  reason?: string;
};

export const jobStore = createStore<Job[]>([]);
const controllers = new Map<number, AbortController>();
let serial = 0;

function patch(key: number, change: Partial<Job>) {
  jobStore.set((list) => list.map((j) => (j.key === key ? { ...j, ...change } : j)));
}

export function cancelJob(key: number) {
  controllers.get(key)?.abort();
}

export function clearJobs() {
  jobStore.set((list) => list.filter((j) => j.state === "running"));
}

/** ブラウザに保存させる。中身は実行されない種類で渡す */
function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** ファイルの中身を断片の順に読む */
async function readFile(id: string, signal: AbortSignal, onPart: (bytes: Uint8Array) => void) {
  const data = await openFile(id, signal);
  signal.throwIfAborted();
  if (data.text !== null) {
    onPart(new TextEncoder().encode(data.text));
    return;
  }
  for (let index = 0; index < data.parts.length; index++) onPart(new Uint8Array(await data.part(index)));
}

async function start(name: string, kind: Job["kind"], total: number, work: (key: number, signal: AbortSignal) => Promise<void>) {
  const key = ++serial;
  const controller = new AbortController();
  controllers.set(key, controller);
  jobStore.set((list) => [...list, { key, name, kind, done: 0, total, state: "running" }]);
  try {
    await work(key, controller.signal);
    patch(key, { state: "done", done: total });
  } catch (error) {
    if (controller.signal.aborted) patch(key, { state: "canceled" });
    else patch(key, { state: "failed", reason: errorMessage(error) });
  } finally {
    controllers.delete(key);
  }
}

export function download(item: ItemInfo): Promise<void> {
  return start(item.name, "download", item.size, async (key, signal) => {
    const chunks: BlobPart[] = [];
    let done = 0;
    await readFile(item.id, signal, (bytes) => {
      chunks.push(bytes as BlobPart);
      done += bytes.length;
      patch(key, { done });
    });
    save(new Blob(chunks, { type: "application/octet-stream" }), item.name);
  });
}

// すでに圧縮されている形式は、そのまま入れる
const STORED = new Set(["image", "video", "audio", "zip", "pdf"]);

/** ids が空ならワークスペース全体（ゴミ箱は入らない） */
export async function exportZip(ids: string[]): Promise<void> {
  const load = () => call(api.exportZip({ ids }));
  let manifest: Awaited<ReturnType<typeof load>>;
  try {
    manifest = await load();
  } catch (error) {
    toast(errorMessage(error), "error");
    return;
  }
  await start(manifest.name, "zip", manifest.totalBytes, async (key, signal) => {
    const output: BlobPart[] = [];
    let failure: Error | null = null;
    const zip = new Zip((error, chunk) => {
      if (error) failure = error;
      else output.push(chunk as BlobPart);
    });
    let done = 0;
    for (const entry of manifest.entries) {
      signal.throwIfAborted();
      const name = entry.path.split("/").pop() ?? "";
      const stored = entry.id === null || STORED.has(categoryOf(name, "file", false));
      const file = stored ? new ZipPassThrough(entry.path) : new ZipDeflate(entry.path, { level: 6 });
      // ZIP の日付は 1980 年から 2099 年まで
      file.mtime = Math.min(Math.max(entry.updatedAt, Date.UTC(1981, 0, 1)), Date.UTC(2098, 0, 1));
      zip.add(file);
      if (entry.id !== null) {
        await readFile(entry.id, signal, (bytes) => {
          done += bytes.length;
          if (done > CONFIG.zipExportMaxBytes) {
            throw new ApiError("ZIP_TOO_LARGE", `ZIP にできるのは合計 ${formatBytes(CONFIG.zipExportMaxBytes)} までです。`);
          }
          file.push(bytes);
          patch(key, { done });
        });
      }
      file.push(new Uint8Array(0), true);
      if (failure) throw failure;
      // 画面の操作と中止を受け付ける
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    zip.end();
    if (failure) throw failure;
    signal.throwIfAborted();
    save(new Blob(output, { type: "application/zip" }), manifest.name);
  });
}
