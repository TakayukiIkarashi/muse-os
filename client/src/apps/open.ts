// ファイルの種類で、開くアプリを決める。開くことで何かを実行することは無い。
import { CONFIG } from "../../../server/src/config";
import type { ItemInfo } from "../api";
import { categoryFor } from "../lib/files";
import { openApp } from "../state/windows";
import { allApps, appById, type AppManifest } from "./catalog";

/** エディターで編集できるのは、2 MiB までの UTF-8 の文字だけ */
export const editable = (item: ItemInfo) => item.isText && item.size <= CONFIG.maxTextEditBytes;

/** 開けるアプリ。先頭が、そのまま開くときの行き先 */
export function appsFor(item: ItemInfo): AppManifest[] {
  const category = categoryFor(item);
  const list = [
    ...allApps().filter((app) => app.opensFileTypes.includes(category)),
    ...allApps().filter((app) => app.alsoOpens?.includes(category)),
  ];
  return list.filter((app) => app.id !== "editor" || editable(item));
}

export function openItem(item: ItemInfo, appId?: string) {
  if (item.kind === "folder") {
    openApp("files", { folderId: item.id });
    return;
  }
  // 開けるアプリが無い種類は、プレビューが詳しい情報を出す
  const target = appId ?? appsFor(item)[0]?.id ?? "preview";
  if (target === "editor") openInEditor(item.id);
  // ブラウザはパスで開く。openNonce は、同じファイルを続けて開いても届くための印
  else if (target === "browser") openApp("browser", { openUrl: item.path, openNonce: `${Date.now()}-${Math.random()}` });
  else openApp(appById(target) ? target : "preview", { itemId: item.id });
}

/** エディターは窓 1 つにタブで開く。openId は、開いてほしいファイル */
export function openInEditor(itemId: string) {
  openApp("editor", { openId: itemId });
}
