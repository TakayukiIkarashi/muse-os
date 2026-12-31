// ゴミ箱の中身。「ファイル」の場所と「ゴミ箱」アプリで同じものを出す。
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type MouseEvent, useState } from "react";
import { api, call, errorMessage, type ItemInfo } from "../../api";
import { categoryFor } from "../../lib/files";
import { formatBytes, formatDateTime } from "../../lib/format";
import { download } from "../../state/jobs";
import { useMobile } from "../../state/media";
import { Button, IconButton, SearchField, Spinner } from "../../ui/controls";
import { FILE_GLYPHS, MoreIcon } from "../../ui/icons";
import { useLongPress } from "../../ui/longPress";
import { type MenuItem, openMenu, openMenuBelow } from "../../ui/menu";
import { showDetails } from "../files/Details";
import { deleteForever, restore } from "../files/operations";

export function TrashView() {
  const listing = useQuery({ queryKey: ["files", "trash"], queryFn: () => call(api.listFiles({ folderId: "trash" })) });
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const all = [...(listing.data?.items ?? [])].sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0));
  const needle = query.trim().toLowerCase();
  const items = needle ? all.filter((i) => i.name.toLowerCase().includes(needle)) : all;
  const picked = items.filter((i) => selected.has(i.id));

  // 指の画面では、「選択」の間は押すたびに足し引きする
  const mobile = useMobile();
  const [picking, setPicking] = useState(false);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };

  function menuFor(targets: ItemInfo[]): MenuItem[] {
    const ids = targets.map((t) => t.id);
    const one = targets.length === 1 ? targets[0]! : null;
    return [
      { label: "元に戻す", onSelect: () => void restore(ids) },
      ...(one?.kind === "file" ? [{ label: "ダウンロード", onSelect: () => void download(one) }] : []),
      ...(one ? [{ label: "詳細", onSelect: () => void showDetails(one) }] : []),
      { separator: true },
      { label: "完全に削除", danger: true, onSelect: () => void deleteForever(ids, ids.length) },
    ];
  }

  function contextFor(x: number, y: number, id: string | undefined) {
    if (!id) return;
    const targets = selected.has(id) ? picked : items.filter((i) => i.id === id);
    if (!selected.has(id)) setSelected(new Set([id]));
    openMenu({ x, y }, menuFor(targets));
  }
  const idFrom = (target: EventTarget) => (target as HTMLElement).closest<HTMLElement>("[data-item-id]")?.dataset.itemId;
  const longPress = useLongPress((x, y, target) => contextFor(x, y, idFrom(target)));

  function onRowClick(event: MouseEvent, id: string) {
    if (event.metaKey || event.ctrlKey || (mobile && picking)) toggle(id);
    else if (event.shiftKey && picked.length) {
      const a = items.findIndex((i) => i.id === picked[0]!.id);
      const b = items.findIndex((i) => i.id === id);
      setSelected(new Set(items.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.id)));
    } else setSelected(new Set([id]));
  }

  function onRowKey(event: KeyboardEvent<HTMLElement>, id: string) {
    const row = event.currentTarget;
    if (event.key === "ArrowDown") (row.nextElementSibling as HTMLElement | null)?.focus();
    else if (event.key === "ArrowUp") (row.previousElementSibling as HTMLElement | null)?.focus();
    else if (event.key === " " || event.key === "Enter") toggle(id);
    else if (event.key === "Delete") {
      const ids = selected.has(id) ? picked.map((p) => p.id) : [id];
      void deleteForever(ids, ids.length);
    }
    else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      const rect = row.getBoundingClientRect();
      contextFor(rect.left + 24, rect.top + 24, id);
    } else return;
    event.preventDefault();
  }

  return (
    <div className="trash">
      <div className="toolbar">
        <SearchField label="ゴミ箱の中を名前で探す" value={query} onChange={setQuery} />
        {mobile ? (
          <Button
            aria-pressed={picking}
            disabled={!all.length && !picking}
            onClick={() => {
              setPicking(!picking);
              setSelected(new Set());
            }}
          >
            {picking ? "完了" : "選択"}
          </Button>
        ) : null}
        <Button disabled={!all.length} className="danger-text" onClick={() => void deleteForever(null, all.length)}>
          空にする
        </Button>
      </div>
      <div
        className="file-area"
        {...longPress}
        onContextMenu={(e) => {
          e.preventDefault();
          if ((e.nativeEvent as unknown as { pointerType?: string }).pointerType !== "touch") {
            contextFor(e.clientX, e.clientY, idFrom(e.target));
          }
        }}
      >
        {/* 帯の場所はいつも空けておく。選んでも一覧の行は動かない */}
        <div
          className="list-top"
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
        {picked.length ? (
          <div className="selection-bar" role="toolbar" aria-label="選んだ項目の操作">
            <Button variant="primary" onClick={() => void restore(picked.map((p) => p.id))}>
              元に戻す
            </Button>
            <IconButton label="その他の操作" onClick={(e) => openMenuBelow(e.currentTarget, menuFor(picked))}>
              <MoreIcon />
            </IconButton>
            <Button
              variant="ghost"
              className="danger-text push-right"
              onClick={() => void deleteForever(picked.map((p) => p.id), picked.length)}
            >
              完全に削除
            </Button>
          </div>
        ) : null}
        </div>
        {listing.isPending ? (
          <Spinner />
        ) : listing.isError ? (
          <div className="empty">
            <p>{errorMessage(listing.error)}</p>
            <Button onClick={() => void listing.refetch()}>もう一度読み込む</Button>
          </div>
        ) : !items.length ? (
          <p className="empty">{needle ? "一致する名前はありません。" : "ゴミ箱は空です。"}</p>
        ) : (
          <div role="listbox" aria-label="ゴミ箱の項目" aria-multiselectable="true">
            {items.map((item, index) => {
              const Glyph = FILE_GLYPHS[categoryFor(item)];
              return (
                <div
                  key={item.id}
                  className="trash-row"
                  role="option"
                  aria-selected={selected.has(item.id)}
                  tabIndex={index === 0 ? 0 : -1}
                  data-item-id={item.id}
                  onClick={(e) => onRowClick(e, item.id)}
                  onKeyDown={(e) => onRowKey(e, item.id)}
                >
                  <Glyph size={26} />
                  <span className="item-name">
                    {item.name}
                    <small title={item.originalPath ?? undefined}>{item.originalPath ?? "元の場所はありません"}</small>
                  </span>
                  <span className="trash-meta num">
                    <span>{item.trashedAt ? formatDateTime(item.trashedAt) : ""}</span>
                    <span>{item.kind === "file" ? formatBytes(item.size) : "フォルダ"}</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
