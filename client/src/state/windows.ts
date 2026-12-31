// 窓の管理。位置と大きさは、窓を置く場所（上の帯とドックを除いた部分）の中の座標。
// 持ち主が決めた位置と大きさはそのまま残し、置き場所に収める計算は表示のときだけにする。
import { appById } from "../apps/catalog";
import { isMobile } from "./media";
import { createStore } from "./store";

export type WinState = "normal" | "minimized" | "maximized";

export type Win = {
  id: string;
  appId: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  state: WinState;
  /** 最小化する前が最大化だったか */
  restoreMaximized: boolean;
  /** アプリごとの状態。JSON にできる値だけを入れる（配置の復元で保存する） */
  params: Record<string, unknown>;
};

export type Rect = { x: number; y: number; width: number; height: number };

export const windowStore = createStore<Win[]>([]);
export const areaStore = createStore({ width: 1024, height: 700 });
let topZ = 1;
let serial = 0;

/** 画面の中に収める。大きさは最小と置き場所の間 */
export function clampRect(rect: Rect, min: { width: number; height: number }, area = areaStore.get()): Rect {
  const width = Math.round(Math.min(Math.max(rect.width, min.width), area.width));
  const height = Math.round(Math.min(Math.max(rect.height, min.height), area.height));
  return {
    width,
    height,
    x: Math.round(Math.min(Math.max(rect.x, 0), area.width - width)),
    y: Math.round(Math.min(Math.max(rect.y, 0), area.height - height)),
  };
}

function minSizeOf(appId: string) {
  return appById(appId)?.minSize ?? { width: 320, height: 220 };
}

function update(id: string, change: (win: Win) => Win) {
  windowStore.set((list) => list.map((w) => (w.id === id ? change(w) : w)));
}

export function setArea(width: number, height: number) {
  if (width <= 0 || height <= 0) return;
  const before = areaStore.get();
  if (before.width !== width || before.height !== height) areaStore.set({ width, height });
}

export function focusWindow(id: string) {
  const win = windowStore.get().find((w) => w.id === id);
  if (!win) return;
  if (win.z === topZ && win.state !== "minimized") return;
  update(id, (w) => ({
    ...w,
    z: ++topZ,
    state: w.state === "minimized" ? (w.restoreMaximized ? "maximized" : "normal") : w.state,
  }));
}

export function focusedWindow(list: Win[]): Win | undefined {
  return list.filter((w) => w.state !== "minimized").sort((a, b) => b.z - a.z)[0];
}

export function openApp(appId: string, params: Record<string, unknown> = {}): string | null {
  const app = appById(appId);
  if (!app) return null;
  const list = windowStore.get();
  if (app.singleton) {
    const existing = list.find((w) => w.appId === appId);
    if (existing) {
      update(existing.id, (w) => ({ ...w, params: { ...w.params, ...params } }));
      focusWindow(existing.id);
      return existing.id;
    }
  }
  const area = areaStore.get();
  const size = {
    width: Math.min(app.defaultSize.width, area.width - 24),
    height: Math.min(app.defaultSize.height, area.height - 24),
  };
  // 題名の帯が隠れないよう、少しずつずらして開く
  const step = (serial % 8) * 30;
  // 全面で出る狭い画面では縮めず、広い画面で使う大きさを持たせる
  const rect = isMobile()
    ? { x: 40 + step, y: 16 + step, ...app.defaultSize }
    : clampRect({ x: (area.width - size.width) / 3 + step, y: 16 + step, ...size }, app.minSize);
  const win: Win = {
    id: `w${++serial}`,
    appId,
    title: app.name,
    ...rect,
    z: ++topZ,
    state: "normal",
    restoreMaximized: false,
    params,
  };
  windowStore.set([...list, win]);
  return win.id;
}

export function setRect(id: string, rect: Rect) {
  update(id, (w) => ({ ...w, ...clampRect(rect, minSizeOf(w.appId)) }));
}

export function minimizeWindow(id: string) {
  update(id, (w) => ({ ...w, state: "minimized", restoreMaximized: w.state === "maximized" }));
}

export function toggleMaximize(id: string) {
  update(id, (w) => ({ ...w, state: w.state === "maximized" ? "normal" : "maximized" }));
  focusWindow(id);
}

export function setTitle(id: string, title: string) {
  const win = windowStore.get().find((w) => w.id === id);
  if (win && win.title !== title) update(id, (w) => ({ ...w, title }));
}

export function setParams(id: string, params: Record<string, unknown>) {
  update(id, (w) => ({ ...w, params: { ...w.params, ...params } }));
}

/** 保存してあった窓の配置を戻す。画面の大きさには、表示のときに合わせる */
export function restoreWindows(list: Omit<Win, "id" | "title" | "restoreMaximized" | "z">[]) {
  if (windowStore.get().length) return;
  // 並びは後ろから前の順
  const restored = list.flatMap((w) => {
    const app = appById(w.appId);
    if (!app) return [];
    return [{ ...w, id: `w${++serial}`, title: app.name, z: ++topZ, restoreMaximized: false }];
  });
  windowStore.set(restored);
}

/** 閉じる前の確認。false を返すと閉じない（未保存の内容があるアプリが使う） */
type CloseGuard = () => Promise<boolean>;
const guards = new Map<string, CloseGuard>();

export function registerCloseGuard(id: string, guard: CloseGuard): () => void {
  guards.set(id, guard);
  return () => {
    if (guards.get(id) === guard) guards.delete(id);
  };
}

export async function closeWindow(id: string): Promise<void> {
  const guard = guards.get(id);
  if (guard && !(await guard())) return;
  guards.delete(id);
  windowStore.set((list) => list.filter((w) => w.id !== id));
}
