// この実体の設定と上限。値はここ 1 か所だけに置く。
// クライアントもここを読むので、依存を持たせない。

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export const CONFIG = {
  osName: "Muse OS",
  specVersion: "1.0",
  version: "0.1.0",
  assistantName: "muse",
  terminalUsername: "owner",
  locale: "ja-JP",
  terminalLocale: "en",
  workspaceQuotaBasis: "half-of-runtime-filesystem",
  /** 実行環境のディスクを測れないときの仮の上限 */
  provisionalQuotaBytes: 10 * GIB,
  maxUploadFileBytes: 256 * MIB,
  maxTextEditBytes: 2 * MIB,
  zipExportMaxBytes: 256 * MIB,
  zipExportMaxEntries: 2000,
  uploadChunkBytes: 4 * MIB,
  uploadTtlMs: 60 * 60 * 1000,
  blobUrlTtlSeconds: 60,
  accentColor: "#006BFF",
  wallpaper: "room",
  deleteMode: "trash",
  hostReadOnlyMount: "auto",
  /** 1 回の操作で扱える項目の数 */
  maxItemsPerOperation: 500,
  maxSearchResults: 200,
  maxTerminalHistory: 500,
  /** 変更するアクションの回数の上限（windowMs の間に max 回） */
  rateLimit: { windowMs: 60_000, max: 1200 },
  /** 同じ持ち主の操作で、入力全体の文字数の上限（断片の送信は別） */
  maxRequestChars: 200_000,
  warnUsageRatio: 0.9,
  /** 「最近」に出すファイルの数 */
  maxRecent: 100,
  terminalOutputBytes: 64 * 1024,
  terminalCatLines: 500,
  terminalEntries: 500,
  terminalTreeDepth: 10,
} as const;

export const WALLPAPERS = [
  { id: "room", label: "Museの部屋" },
  { id: "muse-cream", label: "Muse クリーム" },
  { id: "dusk", label: "夕暮れ" },
  { id: "forest", label: "森" },
  { id: "sunrise", label: "朝焼け" },
  { id: "mono", label: "モノトーン" },
] as const;

export type WallpaperId = (typeof WALLPAPERS)[number]["id"];
