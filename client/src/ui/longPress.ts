import { useRef } from "react";

/** 指で長押ししたら呼ぶ。動かしたら取りやめる。直後のクリックは捨てる */
export function useLongPress(onLongPress: (x: number, y: number, target: HTMLElement) => void) {
  const state = useRef({ timer: 0, x: 0, y: 0, fired: false });
  const cancel = () => clearTimeout(state.current.timer);
  return {
    onPointerDown(event: React.PointerEvent) {
      cancel();
      state.current.fired = false;
      if (event.pointerType !== "touch") return;
      const { clientX: x, clientY: y } = event;
      const target = event.target as HTMLElement;
      state.current = {
        x,
        y,
        fired: false,
        timer: window.setTimeout(() => {
          state.current.fired = true;
          onLongPress(x, y, target);
        }, 500),
      };
    },
    onPointerMove(event: React.PointerEvent) {
      if (Math.hypot(event.clientX - state.current.x, event.clientY - state.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onClickCapture(event: React.MouseEvent) {
      if (!state.current.fired) return;
      state.current.fired = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
