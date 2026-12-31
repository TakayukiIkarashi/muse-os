import { CONFIG } from "../../../server/src/config";

const dateTime = new Intl.DateTimeFormat(CONFIG.locale, {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDateTime(ms: number): string {
  return dateTime.format(ms);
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

export const CATEGORY_LABEL: Record<string, string> = {
  images: "画像",
  video: "動画",
  audio: "音声",
  documents: "文書",
  code: "テキストとコード",
  archives: "圧縮ファイル",
  trash: "ゴミ箱",
  other: "その他",
};

/** 割合。小さすぎる値は 0% にしない */
export function formatShare(part: number, total: number): string {
  if (!total || !part) return "0%";
  const percent = (part / total) * 100;
  return percent < 0.1 ? "<0.1%" : `${percent.toFixed(1)}%`;
}

export function formatDuration(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${days ? `${days} 日 ` : ""}${hours} 時間 ${minutes} 分`;
}

export const KIND_LABEL: Record<string, string> = {
  folder: "フォルダ",
  image: "画像",
  pdf: "PDF",
  markdown: "Markdown",
  text: "テキスト",
  html: "HTML",
  video: "動画",
  audio: "音声",
  zip: "ZIP",
  other: "ファイル",
};
