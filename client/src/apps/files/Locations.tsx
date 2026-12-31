// 場所の切り替え（ワークスペース・最近・ゴミ箱）。広い窓では横に並べる。
import type { DragEvent } from "react";
import { useBoot } from "../../state/session";
import { HomeIcon, RecentIcon, TrashIcon } from "../../ui/icons";
import { moveToTrash, transfer } from "./operations";

export const DRAG_TYPE = "application/x-muse-items";

export const LOCATIONS = [
  { id: "root", label: "ワークスペース", icon: HomeIcon },
  { id: "recent", label: "最近", icon: RecentIcon },
  { id: "trash", label: "ゴミ箱", icon: TrashIcon },
] as const;

export const locationOf = (folderId: string) => (folderId === "recent" || folderId === "trash" ? folderId : "root");

export function Locations({ current, onGo, onExport }: { current: string; onGo: (id: string) => void; onExport?: () => void }) {
  const { data: boot } = useBoot();

  // 項目をここへ落とすと、ワークスペースの直下かゴミ箱へ移る
  const drop = (id: string) =>
    id === "recent"
      ? {}
      : {
          onDragOver(event: DragEvent) {
            if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
            event.preventDefault();
            event.currentTarget.classList.add("drop");
          },
          onDragLeave: (event: DragEvent) => event.currentTarget.classList.remove("drop"),
          onDrop(event: DragEvent) {
            event.currentTarget.classList.remove("drop");
            const moved = event.dataTransfer.getData(DRAG_TYPE);
            if (!moved) return;
            event.preventDefault();
            const ids = JSON.parse(moved) as string[];
            if (id === "trash") void moveToTrash(ids);
            else void transfer(ids, id, "move");
          },
        };

  return (
    <nav className="locations" aria-label="場所の一覧">
      {LOCATIONS.map((l) => (
        <button key={l.id} type="button" aria-current={current === l.id ? "page" : undefined} onClick={() => onGo(l.id)} {...drop(l.id)}>
          <l.icon size={16} />
          <span>{l.label}</span>
          {l.id === "trash" && boot?.trashCount ? <span className="badge num">{boot.trashCount}</span> : null}
        </button>
      ))}
      {onExport ? (
        <button type="button" className="locations-export" onClick={onExport}>
          ZIP で書き出す
        </button>
      ) : null}
    </nav>
  );
}
