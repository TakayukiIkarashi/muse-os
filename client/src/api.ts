import { createActionClient } from "@hatch/space-sdk/client";
import type { Actions } from "../../server/src/actions";

export const api = createActionClient<typeof Actions>();

export type {
  BrowserData,
  BrowserPageData,
  ItemInfo,
  Preferences,
  Desktop,
  Layout,
  Usage,
  ReaderBlock,
  ReaderSegment,
  StyleMap,
} from "../../server/src/actions";

export type Conflict = { id: string; name: string; replaceable: boolean; folder: boolean };

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly conflicts: Conflict[] = [],
  ) {
    super(message);
  }
}

type Reply<T> = { ok: true; data: T } | { ok: false; code: string; error: string; conflicts?: Conflict[] };

/** アクションの返答を開く。断られたら ApiError、通信の失敗は画面向けの文にして投げる */
export async function call<T>(reply: Promise<Reply<T>>): Promise<T> {
  let value: Reply<T>;
  try {
    value = await reply;
  } catch {
    throw new ApiError("NETWORK", "通信に失敗しました。接続を確かめて、もう一度お試しください。");
  }
  if (value.ok) return value.data;
  throw new ApiError(value.code, value.error, value.conflicts);
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : "処理に失敗しました。もう一度お試しください。";
}
