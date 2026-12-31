// 窓が前に出たとき、打つ場所へ移る。後ろの窓は、前の窓から奪わない。
import { useEffect, useRef } from "react";
import { useStore } from "./store";
import { focusedWindow, windowStore } from "./windows";

export const isFrontWindow = (id: string) => focusedWindow(windowStore.get())?.id === id;

/**
 * enabled の間、窓 winId が前に出たら focus を呼ぶ。anchor は窓の中の要素。
 * 押して前に出した場合は、指やマウスを離したあとにもう一度移る（押下の既定の動きに取られるため）。
 */
export function useFrontFocus(winId: string, anchor: { current: Element | null }, focus: () => void, enabled: boolean) {
  const front = focusedWindow(useStore(windowStore))?.id === winId;
  const latest = useRef(focus);
  latest.current = focus;
  useEffect(() => {
    if (!front || !enabled) return;
    const frame = () => anchor.current?.closest(".window") ?? null;
    const take = () => {
      const box = frame();
      if (!box) return;
      const selection = getSelection();
      // 文字を選んでいる間と、キーボードで窓の中のボタンへ移っているときは、そのままにする
      if (selection?.toString() && box.contains(selection.anchorNode)) return;
      const held = document.activeElement;
      if (held && held !== box && box.contains(held) && held.matches(":focus-visible")) return;
      latest.current();
    };
    take();
    const released = (event: PointerEvent) => {
      removeEventListener("pointerup", released);
      if (frame()?.contains(event.target as Node)) take();
    };
    addEventListener("pointerup", released);
    return () => removeEventListener("pointerup", released);
  }, [front, enabled, anchor]);
}
