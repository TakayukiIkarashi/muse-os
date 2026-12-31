// アプリの登録表の型と置き場。中身は registry.ts で登録する。
// ランチャー・ドック・窓・ファイルの開き方は、すべてここを読む。
import type { ComponentType } from "react";
import type { Category } from "../../../server/src/policy";
import type { Win } from "../state/windows";

export type AppManifest = {
  id: string;
  name: string;
  icon: ComponentType<{ size?: number }>;
  /** true なら窓は 1 つだけで、開き直すと前に出る */
  singleton: boolean;
  defaultSize: { width: number; height: number };
  minSize: { width: number; height: number };
  /** 開けるファイルの種類。先に登録したアプリが優先 */
  opensFileTypes: Category[];
  /** 「このアプリで開く」だけに出す種類（最初の開き先にはしない） */
  alsoOpens?: Category[];
  /** はじめからドックに固定するか */
  pinned: boolean;
  component: ComponentType<{ win: Win }>;
};

const apps: AppManifest[] = [];

export function registerApps(list: AppManifest[]): void {
  apps.splice(0, apps.length, ...list);
}

export function allApps(): readonly AppManifest[] {
  return apps;
}

export function appById(id: string): AppManifest | undefined {
  return apps.find((app) => app.id === id);
}
