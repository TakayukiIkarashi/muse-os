/** ポインターを離すまで、画面の文字が選ばれないようにする。引く操作の始めに呼ぶ */
export function holdSelection() {
  const stop = (event: Event) => event.preventDefault();
  const end = () => {
    document.removeEventListener("selectstart", stop);
    removeEventListener("pointerup", end, true);
    removeEventListener("pointercancel", end, true);
  };
  document.addEventListener("selectstart", stop);
  addEventListener("pointerup", end, true);
  addEventListener("pointercancel", end, true);
}
