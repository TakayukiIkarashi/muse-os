// 窓の配置の保存と復元。保存するのは場所と開いていたものだけで、未保存の本文は含めない。
import { useEffect, useRef } from "react";
import { api, call, type Layout } from "../api";
import { restoreWindows, type Win, windowStore } from "./windows";

function serialize(windows: Win[]): Layout {
  return {
    windows: [...windows]
      .sort((a, b) => a.z - b.z)
      .slice(-30)
      .map(({ appId, x, y, width, height, state, params }) => {
        const text = JSON.stringify({ ...params, openId: undefined });
        return { appId, x, y, width, height, state, params: text.length <= 8000 ? text : "{}" };
      }),
  };
}

function parse(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function useLayoutRestore(enabled: boolean, saved: Layout) {
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    if (enabled) restoreWindows(saved.windows.map((w) => ({ ...w, params: parse(w.params) })));
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let last = JSON.stringify(serialize(windowStore.get()));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = windowStore.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const layout = serialize(windowStore.get());
        const text = JSON.stringify(layout);
        if (text === last) return;
        last = text;
        // 配置を保存できなくても、作業は続けられる
        call(api.saveSettings({ layout })).catch(() => {
          last = "";
        });
      }, 800);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [enabled]);
}
