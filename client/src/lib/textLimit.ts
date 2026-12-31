// 保存できる文字の大きさ。超える分はサーバーが入力ごと断るので、送る前に確かめる。
import { CONFIG } from "../../../server/src/config";
import { formatBytes } from "./format";

/** 超えていれば、断る理由。超えていなければ null */
export function textLimitMessage(text: string): string | null {
  const size = new TextEncoder().encode(text).length;
  if (size <= CONFIG.maxTextEditBytes) return null;
  const exact = (n: number) => `${formatBytes(n)}（${n.toLocaleString("ja-JP")} バイト）`;
  return `保存できる文字は ${exact(CONFIG.maxTextEditBytes)} までです。今は ${exact(size)} です。`;
}
