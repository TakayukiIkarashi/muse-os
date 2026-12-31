import { useEffect, useRef } from "react";
import { isMobile, useMobile } from "../state/media";
import { createStore, useStore } from "../state/store";
import { CloseIcon } from "./icons";

type Toast = { id: number; message: string; kind: "info" | "error"; action?: { label: string; run: () => void } };
const toasts = createStore<Toast[]>([]);
let serial = 0;

const dismiss = (id: number) => toasts.set((list) => list.filter((t) => t.id !== id));

// 押した知らせは消えて、次の知らせが同じ場所に出る。続けて押した 2 回目は受けない
const PRESS_GAP_MS = 500;
let pressedAt = -Infinity;
function press(id: number, run?: () => void) {
  const now = performance.now();
  if (now - pressedAt < PRESS_GAP_MS) return;
  pressedAt = now;
  dismiss(id);
  run?.();
}

export function toast(message: string, kind: Toast["kind"] = "info", action?: Toast["action"]) {
  const id = ++serial;
  // 狭い画面は 1 つずつ出すので、エラーと操作の付いた知らせは、読む前に捨てずに順番を待たせる
  toasts.set((list) => {
    // 同じ文のエラーは 1 つにまとめる（続けて起きても、順番待ちを増やさない）
    if (isMobile() && kind === "error" && list.some((t) => t.kind === "error" && t.message === message)) return list;
    const kept = isMobile() ? list.filter((t) => t.kind === "error" || t.action) : list.slice(-3);
    return [...kept, { id, message, kind, action }];
  });
}

/** 時間は、画面に出ている間だけ数える。隠れたものは、出直したときに数え直す */
function ToastItem({ toast: t }: { toast: Toast }) {
  useEffect(() => {
    const timer = setTimeout(() => dismiss(t.id), t.kind === "error" ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [t.id, t.kind]);
  return (
    <div className={`toast toast-${t.kind}`}>
      <span>{t.message}</span>
      {t.action ? (
        <button type="button" className="toast-action" onClick={() => press(t.id, t.action!.run)}>
          {t.action.label}
        </button>
      ) : null}
      <button type="button" aria-label="知らせを閉じる" onClick={() => press(t.id)}>
        <CloseIcon size={14} />
      </button>
    </div>
  );
}

export function ToastHost() {
  const list = useStore(toasts);
  const mobile = useMobile();
  // 狭い画面は、一覧の場所を残すために 1 つだけ出す。エラーが先、次に新しいもの
  const top = list.filter((t) => t.kind === "error").at(-1) ?? list.at(-1);
  const shown = mobile ? (top ? [top] : []) : list;
  const ref = useRef<HTMLDivElement>(null);
  // 狭い画面では、知らせの高さだけ窓を縮める（操作の部品を覆わない）。その高さを伝える
  useEffect(() => {
    const el = ref.current!;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty("--toast-h", `${el.offsetHeight}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--toast-h");
    };
  }, []);
  return (
    <div ref={ref} className="toasts" aria-live="polite">
      {shown.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  );
}
