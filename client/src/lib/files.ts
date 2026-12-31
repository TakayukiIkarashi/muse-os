// ファイルの中身の読み込み。結果の Blob は、スクリプトが動かない種類にする。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CONFIG } from "../../../server/src/config";
import { categoryOf, safeBlobType } from "../../../server/src/policy";
import { api, ApiError, call, type ItemInfo } from "../api";

export const categoryFor = (item: Pick<ItemInfo, "name" | "kind" | "isText">) =>
  categoryOf(item.name, item.kind, item.isText);

/**
 * ファイルの中身を断片の順に読めるようにする。断片の URL は期限が短いので、
 * 期限の前と失敗したときに取り直して、続きから読む。
 */
export async function openFile(id: string, signal?: AbortSignal) {
  const load = () => call(api.getFileBytes({ id }));
  let data = await load();
  let loadedAt = Date.now();
  const first = data;
  const changed = () => new ApiError("FETCH", "読み込みの途中でファイルが変わりました。もう一度お試しください。");

  async function renew() {
    const next = await load();
    if (next.item.version !== first.item.version) throw changed();
    data = next;
    loadedAt = Date.now();
  }

  async function part(index: number): Promise<ArrayBuffer> {
    if (Date.now() - loadedAt > CONFIG.blobUrlTtlSeconds * 750) await renew();
    for (let tries = 0; ; tries++) {
      signal?.throwIfAborted();
      try {
        const response = await fetch(data.parts[index]!.url, { signal });
        if (response.ok) return await response.arrayBuffer();
      } catch (error) {
        if (signal?.aborted) throw error;
      }
      if (tries > 0) throw new ApiError("FETCH", "ファイルを読み込めませんでした。もう一度お試しください。");
      await renew();
    }
  }

  return { item: first.item, text: first.text, parts: first.parts.map((p) => ({ size: p.size })), part };
}

/** maxBytes を超える分の断片は読まない（大きい文字の先頭だけを見るときに使う） */
export async function loadFileBlob(id: string, maxBytes = Number.POSITIVE_INFINITY) {
  const data = await openFile(id);
  const chunks: BlobPart[] = [];
  if (data.text !== null) chunks.push(data.text);
  else {
    let read = 0;
    for (const [index, part] of data.parts.entries()) {
      if (read >= maxBytes) break;
      chunks.push(await data.part(index));
      read += part.size;
    }
  }
  return { item: data.item, blob: new Blob(chunks, { type: safeBlobType(data.item.name) }) };
}

/** mime は、名前の変更で種類が変わったときに読み直すための鍵 */
export function useFileBlob(id: string, version: number, maxBytes?: number, enabled = true, mime: string | null = null) {
  const client = useQueryClient();
  const queryKey = ["blob", id, version, maxBytes ?? null, mime];
  return useQuery({
    queryKey,
    // 版が同じなら中身も同じ。読み直しで画像や動画が最初に戻らないようにする
    queryFn: async () => client.getQueryData<Awaited<ReturnType<typeof loadFileBlob>>>(queryKey) ?? loadFileBlob(id, maxBytes),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 60_000,
  });
}

export function useObjectUrl(blob: Blob | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return;
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
      setUrl(null);
    };
  }, [blob]);
  return url;
}
