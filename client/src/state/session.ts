// 起動のときに読む情報と、その保存。
import { spaceQueryClient } from "@hatch/space-sdk/client";
import { useQuery } from "@tanstack/react-query";
import { api, call, errorMessage, type Desktop, type Preferences } from "../api";
import { toast } from "../ui/toast";

export const BOOT_KEY = ["bootstrap"] as const;

export type Boot = Awaited<ReturnType<typeof loadBoot>>;

function loadBoot() {
  return call(api.bootstrap({}));
}

export function useBoot() {
  // 画面の上の容量は 30 秒ごとに読み直す（隠れている間は止まる）
  return useQuery({ queryKey: BOOT_KEY, queryFn: loadBoot, refetchInterval: 30_000 });
}

export function bootData(): Boot | undefined {
  return spaceQueryClient.getQueryData<Boot>(BOOT_KEY);
}

function patchBoot(patch: (boot: Boot) => Boot) {
  spaceQueryClient.setQueryData<Boot>(BOOT_KEY, (boot) => (boot ? patch(boot) : boot));
}

/** 画面にすぐ反映し、断られたら前の値に戻す */
export async function savePreferences(change: Partial<Preferences>): Promise<void> {
  const before = bootData()?.preferences;
  patchBoot((boot) => ({ ...boot, preferences: { ...boot.preferences, ...change } }));
  try {
    await call(api.saveSettings({ preferences: change }));
  } catch (error) {
    if (before) patchBoot((boot) => ({ ...boot, preferences: before }));
    toast(errorMessage(error), "error");
  }
}

export async function saveDesktop(change: (desktop: Desktop) => Desktop): Promise<void> {
  const before = bootData()?.desktop;
  if (!before) return;
  const changed = change(before);
  // 消したショートカットの位置は残さない（残ると、数の上限で保存が断られる）
  const positions = Object.fromEntries(
    Object.entries(changed.positions).filter(([key]) => !key.startsWith("item:") || changed.shortcuts.includes(key.slice(5))),
  );
  const desktop = { ...changed, positions };
  patchBoot((boot) => ({ ...boot, desktop }));
  try {
    await call(api.saveSettings({ desktop }));
  } catch (error) {
    patchBoot((boot) => ({ ...boot, desktop: before }));
    toast(errorMessage(error), "error");
  }
}

/** ファイルを変えたあと、一覧と容量を読み直す */
export function refreshFiles(): Promise<void> {
  return spaceQueryClient.invalidateQueries();
}
