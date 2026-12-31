// 窓の枠。題名の帯で動かし、縁と角で大きさを変える。狭い画面では全面の紙になる。
import { type PointerEvent, useEffect, useRef } from "react";
import { appById } from "../apps/catalog";
import { useMobile } from "../state/media";
import { useStore } from "../state/store";
import {
  areaStore,
  clampRect,
  closeWindow,
  focusedWindow,
  focusWindow,
  minimizeWindow,
  type Rect,
  setArea,
  setRect,
  toggleMaximize,
  type Win,
  windowStore,
} from "../state/windows";
import { IconButton } from "../ui/controls";
import { holdSelection } from "../ui/holdSelection";
import { BackIcon, CloseIcon, MaximizeIcon, MinimizeIcon, RestoreIcon } from "../ui/icons";

const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;

export function WindowLayer() {
  const windows = useStore(windowStore);
  const mobile = useMobile();
  const ref = useRef<HTMLDivElement>(null);
  const front = focusedWindow(windows);

  useEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(() => setArea(el.clientWidth, el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={ref} className="window-layer">
      {windows.map((win) => (
        <WindowFrame key={win.id} win={win} focused={front?.id === win.id} mobile={mobile} />
      ))}
    </div>
  );
}

function WindowFrame({ win, focused, mobile }: { win: Win; focused: boolean; mobile: boolean }) {
  const app = appById(win.appId)!;
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number; rect: Rect; edge: string } | null>(null);
  const maximized = win.state === "maximized" || mobile;
  // いまの置き場所に収めた表示の位置と大きさ。窓の持つ値は、動かしたときだけ変える
  const shown = clampRect(win, app.minSize, useStore(areaStore));

  // 前に出た窓へフォーカスを移す（中にあればそのまま）
  useEffect(() => {
    if (focused && ref.current && !ref.current.contains(document.activeElement)) {
      ref.current.focus({ preventScroll: true });
    }
  }, [focused]);

  function start(event: PointerEvent<HTMLElement>, edge: string) {
    if (event.button !== 0 || mobile) return;
    if ((event.target as HTMLElement).closest("button") && edge === "move") return;
    holdSelection();
    if (win.state === "maximized") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, rect: shown, edge };
  }

  function move(event: PointerEvent<HTMLElement>) {
    const from = drag.current;
    if (!from) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    const { edge, rect } = from;
    let { x, y, width, height } = rect;
    if (edge === "move") {
      x += dx;
      y += dy;
    } else {
      const min = app.minSize;
      if (edge.includes("e")) width += dx;
      if (edge.includes("s")) height += dy;
      // 左と上の縁は、反対側を止めたまま動かす
      if (edge.includes("w")) {
        width = Math.max(min.width, Math.min(rect.width - dx, rect.x + rect.width));
        x = rect.x + rect.width - width;
      }
      if (edge.includes("n")) {
        height = Math.max(min.height, Math.min(rect.height - dy, rect.y + rect.height));
        y = rect.y + rect.height - height;
      }
    }
    setRect(win.id, { x, y, width, height });
  }

  const end = () => {
    drag.current = null;
  };
  const handlers = (edge: string) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => start(e, edge),
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: end,
  });

  function onTitleKey(event: React.KeyboardEvent) {
    if (event.target !== event.currentTarget || mobile) return;
    const delta = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key] as
      | [number, number]
      | undefined;
    if (event.key === "Enter") toggleMaximize(win.id);
    else if (delta && win.state === "normal") {
      const [dx, dy] = [delta[0] * 20, delta[1] * 20];
      // Shift と矢印は大きさ、矢印だけは位置
      setRect(
        win.id,
        event.shiftKey
          ? { ...shown, width: shown.width + dx, height: shown.height + dy }
          : { ...shown, x: shown.x + dx, y: shown.y + dy },
      );
    } else return;
    event.preventDefault();
  }

  const App = app.component;
  const hidden = win.state === "minimized";
  return (
    <section
      ref={ref}
      className={`window ${focused ? "focused" : ""} ${maximized ? "maximized" : ""}`}
      aria-label={win.title}
      data-app={win.appId}
      tabIndex={-1}
      hidden={hidden}
      style={
        maximized
          ? { zIndex: win.z }
          : { zIndex: win.z, left: shown.x, top: shown.y, width: shown.width, height: shown.height }
      }
      onPointerDownCapture={() => focusWindow(win.id)}
      onFocusCapture={() => focusWindow(win.id)}
    >
      <header
        className="title-bar"
        tabIndex={mobile ? undefined : 0}
        aria-label={mobile ? undefined : `${win.title}。矢印で移動、Shift と矢印で大きさ、Enter で最大化`}
        onKeyDown={onTitleKey}
        onDoubleClick={(e) => !mobile && !(e.target as HTMLElement).closest("button") && toggleMaximize(win.id)}
        {...handlers("move")}
      >
        {mobile ? (
          <IconButton label="戻る（最小化）" onClick={() => minimizeWindow(win.id)}>
            <BackIcon />
          </IconButton>
        ) : (
          <app.icon size={18} />
        )}
        <h1 className="ellipsis">{win.title}</h1>
        <div className="window-buttons">
          {mobile ? null : (
            <>
              <IconButton label="最小化" onClick={() => minimizeWindow(win.id)}>
                <MinimizeIcon size={16} />
              </IconButton>
              <IconButton label={win.state === "maximized" ? "元の大きさに戻す" : "最大化"} onClick={() => toggleMaximize(win.id)}>
                {win.state === "maximized" ? <RestoreIcon size={15} /> : <MaximizeIcon size={15} />}
              </IconButton>
            </>
          )}
          <IconButton label="閉じる" className="close" onClick={() => void closeWindow(win.id)}>
            <CloseIcon size={16} />
          </IconButton>
        </div>
      </header>
      <div className="window-body">
        <App win={win} />
      </div>
      {maximized
        ? null
        : EDGES.map((edge) => <div key={edge} className={`resize resize-${edge}`} aria-hidden="true" {...handlers(edge)} />)}
    </section>
  );
}
