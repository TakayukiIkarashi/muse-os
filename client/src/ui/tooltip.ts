// 吹き出し（[data-tip]）が窓や画面の端で切れないように、内側へ寄せる量を決める。
const MARGIN = 4;

function place(event: Event) {
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tip]") : null;
  if (!target) return;
  target.style.removeProperty("--tip-shift");
  const tip = getComputedStyle(target, "::after");
  // box-sizing は border-box なので、幅には内側の余白が含まれる
  const width = Number.parseFloat(tip.width);
  if (!(width > 0)) return;
  // 切り取る祖先（窓や横に送る帯）と画面の、いちばん狭い範囲に収める
  let left = 0;
  let right = document.documentElement.clientWidth;
  for (let el = target.parentElement; el && el !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).overflowX === "visible") continue;
    const rect = el.getBoundingClientRect();
    left = Math.max(left, rect.left);
    right = Math.min(right, rect.right);
  }
  const box = target.getBoundingClientRect();
  const start = box.left + box.width / 2 - width / 2;
  const shift = Math.max(left + MARGIN - start, Math.min(0, right - MARGIN - (start + width)));
  if (shift) target.style.setProperty("--tip-shift", `${shift}px`);
}

export function watchTooltips(): () => void {
  document.addEventListener("pointerover", place);
  document.addEventListener("focusin", place);
  return () => {
    document.removeEventListener("pointerover", place);
    document.removeEventListener("focusin", place);
  };
}
