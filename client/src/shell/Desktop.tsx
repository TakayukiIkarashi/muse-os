// デスクトップのアイコン。アプリはドックとランチャーに出すので、ここはファイルのショートカットだけ。
// 升目に吸い付き、位置はサーバーに残す。
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { openItem } from "../apps/open";
import type { Desktop as DesktopSettings, ItemInfo } from "../api";
import { categoryFor } from "../lib/files";
import { isMobile, useMobile } from "../state/media";
import { saveDesktop } from "../state/session";
import { openApp } from "../state/windows";
import { FILE_GLYPHS } from "../ui/icons";
import { useLongPress } from "../ui/longPress";
import { type MenuItem, openMenu } from "../ui/menu";

const CELL = { width: 96, height: 104 };
type Spot = { col: number; row: number };
type Entry = { key: string; name: string; icon: React.ReactNode; open: () => void; shortcutId?: string };

/** 保存した位置を使い、無いものと画面の外のものは空いた升目へ順に置く */
function arrange(keys: string[], saved: DesktopSettings["positions"], cols: number, rows: number) {
  const taken = new Set<string>();
  const spots = new Map<string, Spot>();
  const claim = (key: string, spot: Spot) => {
    spots.set(key, spot);
    taken.add(`${spot.col},${spot.row}`);
  };
  for (const key of keys) {
    const s = saved[key];
    if (s && s.col < cols && s.row < rows && !taken.has(`${s.col},${s.row}`)) claim(key, s);
  }
  let n = 0;
  for (const key of keys) {
    if (spots.has(key)) continue;
    while (taken.has(`${Math.floor(n / rows)},${n % rows}`)) n++;
    claim(key, { col: Math.floor(n / rows), row: n % rows });
  }
  return spots;
}

export function Desktop({ desktop, shortcuts }: { desktop: DesktopSettings; shortcuts: ItemInfo[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ key: string; x: number; y: number } | null>(null);
  // 指で最後に押したアイコン。もう 1 回押すと開く
  const tapped = useRef<string | null>(null);
  const press = useRef<{ key: string; pointerId: number; x: number; y: number; moved: boolean } | null>(null);
  // 引いて動かした直後のクリックとダブルクリックでは開かない
  const dragged = useRef(false);

  useEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const entries: Entry[] = shortcuts
    .filter((item) => desktop.shortcuts.includes(item.id))
    .map((item) => {
      const Glyph = FILE_GLYPHS[categoryFor(item)];
      return { key: `item:${item.id}`, name: item.name, icon: <Glyph size={52} />, open: () => openItem(item), shortcutId: item.id };
    });

  const cols = Math.max(1, Math.floor(size.width / CELL.width));
  const rows = Math.max(1, Math.floor(size.height / CELL.height), Math.ceil(entries.length / cols));
  // 狭い画面で動かした位置は、この画面の間だけ持つ（広い画面の位置は書き換えない）
  const [narrow, setNarrow] = useState<DesktopSettings["positions"]>({});
  const mobile = useMobile();
  const spots = arrange(entries.map((e) => e.key), mobile ? { ...desktop.positions, ...narrow } : desktop.positions, cols, rows);

  function menuFor(entry: Entry | null): MenuItem[] {
    const settings: MenuItem[] = [
      { label: "壁紙を変更", onSelect: () => void openApp("settings", { section: "appearance" }) },
      { label: "設定", onSelect: () => void openApp("settings") },
    ];
    if (!entry) return settings;
    return [
      { label: "開く", onSelect: entry.open },
      ...(entry.shortcutId
        ? [
            {
              label: "ショートカットを削除",
              onSelect: () =>
                void saveDesktop((d) => ({ ...d, shortcuts: d.shortcuts.filter((id) => id !== entry.shortcutId) })),
            },
          ]
        : []),
      { separator: true },
      ...settings,
    ];
  }

  const longPress = useLongPress((x, y, target) => {
    const key = target.closest<HTMLElement>("[data-key]")?.dataset.key;
    press.current = null;
    setDrag(null);
    openMenu({ x, y }, menuFor(entries.find((e) => e.key === key) ?? null));
  });

  function move(key: string, to: Spot) {
    const target = { col: Math.min(cols - 1, Math.max(0, to.col)), row: Math.min(rows - 1, Math.max(0, to.row)) };
    const occupant = [...spots].find(([k, s]) => k !== key && s.col === target.col && s.row === target.row)?.[0];
    const from = spots.get(key)!;
    // 先に置いてある方とは場所を入れ替える
    const changed = { [key]: target, ...(occupant ? { [occupant]: from } : {}) };
    if (mobile) return setNarrow({ ...Object.fromEntries(spots), ...changed });
    const positions = { ...desktop.positions };
    for (const [k, s] of spots) {
      // いまの画面に入らず別の升目に出しているものは、保存してある位置を残す
      const saved = positions[k];
      if (!saved || (saved.col < cols && saved.row < rows)) positions[k] = s;
    }
    void saveDesktop((d) => ({ ...d, positions: { ...positions, ...changed } }));
  }

  // 押した時点で掴む。速く引いてポインターがアイコンの外へ出ても、動きと離したことを受け取る
  function onPointerDown(event: PointerEvent<HTMLButtonElement>, key: string) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { key, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    dragged.current = false;
    setSelected(key);
  }
  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const start = press.current;
    if (!start || start.pointerId !== event.pointerId) return;
    // 離したことが届かないまま動いてきたら、そこで終わる
    if (event.buttons === 0) return endDrag();
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.moved && Math.hypot(dx, dy) < 8) return;
    start.moved = true;
    dragged.current = true;
    setDrag({ key: start.key, x: dx, y: dy });
  }
  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    const start = press.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    endDrag();
    if (!start.moved && Math.hypot(dx, dy) < 8) return;
    dragged.current = true;
    const spot = spots.get(start.key)!;
    move(start.key, { col: spot.col + Math.round(dx / CELL.width), row: spot.row + Math.round(dy / CELL.height) });
  }
  /** 掴みを終える。中止や掴みが外れたときは、動かさずに戻す */
  function endDrag() {
    press.current = null;
    setDrag(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, entry: Entry) {
    const delta = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key] as
      | [number, number]
      | undefined;
    if (delta) {
      event.preventDefault();
      const spot = spots.get(entry.key)!;
      // Alt と矢印でアイコンを動かす
      if (event.altKey) return move(entry.key, { col: spot.col + delta[0], row: spot.row + delta[1] });
      for (let i = 1; i <= Math.max(cols, rows); i++) {
        const next = [...spots].find(([, s]) => s.col === spot.col + delta[0] * i && s.row === spot.row + delta[1] * i);
        if (next) {
          ref.current?.querySelector<HTMLElement>(`[data-key="${next[0]}"]`)?.focus();
          return;
        }
      }
    } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      openMenu({ x: rect.left + 20, y: rect.top + 20 }, menuFor(entry));
    }
  }

  return (
    <div
      ref={ref}
      className="desktop"
      {...longPress}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        tapped.current = null;
        setSelected(null);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if ((e.nativeEvent as unknown as { pointerType?: string }).pointerType === "touch") return;
        const key = (e.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key;
        openMenu({ x: e.clientX, y: e.clientY }, menuFor(entries.find((x) => x.key === key) ?? null));
      }}
    >
      {entries.map((entry) => {
        const spot = spots.get(entry.key)!;
        const moving = drag?.key === entry.key;
        return (
          <button
            key={entry.key}
            type="button"
            data-key={entry.key}
            className={`desktop-icon ${selected === entry.key ? "selected" : ""} ${moving ? "dragging" : ""}`}
            style={{
              left: spot.col * CELL.width,
              top: spot.row * CELL.height,
              transform: moving ? `translate(${drag.x}px, ${drag.y}px)` : undefined,
            }}
            onPointerDown={(e) => onPointerDown(e, entry.key)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag}
            onFocus={() => setSelected(entry.key)}
            onKeyDown={(e) => onKeyDown(e, entry)}
            onDoubleClick={() => !isMobile() && !dragged.current && entry.open()}
            onClick={(e) => {
              if (e.detail !== 0 && dragged.current) return;
              // キーボード（Enter・Space）は 1 回で開き、指は 2 回目で開く
              if (e.detail === 0 || (isMobile() && tapped.current === entry.key)) entry.open();
              tapped.current = entry.key;
            }}
          >
            {entry.icon}
            <span>{entry.name}</span>
          </button>
        );
      })}
    </div>
  );
}
