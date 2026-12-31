// ファイルの「コピー」「切り取り」で選んだ項目。このアプリの中だけで持つ。
import { createStore } from "./store";

export const transferStore = createStore<{ mode: "copy" | "move"; ids: string[] } | null>(null);
