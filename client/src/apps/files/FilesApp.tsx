import { useQuery } from "@tanstack/react-query";
import { type DragEvent, type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, call, errorMessage, type ItemInfo } from "../../api";
import { categoryFor } from "../../lib/files";
import { formatBytes, formatDateTime, KIND_LABEL } from "../../lib/format";
import { isMobile, useMobile } from "../../state/media";
import { saveDesktop, savePreferences, useBoot } from "../../state/session";
import { useStore } from "../../state/store";
import { transferStore } from "../../state/transfer";
import { download, exportZip } from "../../state/jobs";
import { addFiles } from "../../state/uploads";
import { setParams, setTitle, type Win } from "../../state/windows";
import { Button, IconButton, Meter, SearchField, Segmented, Spinner } from "../../ui/controls";
import {
  BackIcon,
  DownloadIcon,
  FILE_GLYPHS,
  ForwardIcon,
  GridIcon,
  ListIcon,
  MoreIcon,
  PlusIcon,
  SearchIcon,
  SortIcon,
  TrashIcon,
  UploadIcon,
  UpIcon,
} from "../../ui/icons";
import { useLongPress } from "../../ui/longPress";
import { type MenuItem, openMenu, openMenuBelow } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { appsFor, openItem } from "../open";
import { showDetails } from "./Details";
import { DRAG_TYPE, LOCATIONS, locationOf, Locations } from "./Locations";
import { createNew, moveToTrash, paste, rename, transfer } from "./operations";
import { Thumbnail } from "./Thumbnail";
import { TrashView } from "../trash/TrashView";

type SortKey = "name" | "type" | "size" | "updatedAt";
type Params = {
  folderId?: string;
  back?: string[];
  forward?: string[];
  view?: "list" | "grid";
  sortKey?: SortKey;
  sortDesc?: boolean;
  foldersFirst?: boolean;
};

const SORT_LABEL: Record<SortKey, string> = { name: "名前", type: "種類", size: "大きさ", updatedAt: "更新日時" };
const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });

function sortItems(items: ItemInfo[], key: SortKey, desc: boolean, foldersFirst: boolean): ItemInfo[] {
  return [...items].sort((a, b) => {
    if (foldersFirst && a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    const by =
      key === "size"
        ? a.size - b.size
        : key === "updatedAt"
          ? a.updatedAt - b.updatedAt
          : key === "type"
            ? collator.compare(KIND_LABEL[categoryFor(a)]!, KIND_LABEL[categoryFor(b)]!)
            : 0;
    return (by || collator.compare(a.name, b.name)) * (desc ? -1 : 1);
  });
}

export function FilesApp({ win }: { win: Win }) {
  const params = win.params as Params;
  const mobile = useMobile();
  const inTrash = params.folderId === "trash";
  useEffect(() => {
    if (inTrash) setTitle(win.id, "ゴミ箱");
  }, [win.id, inTrash]);

  if (!inTrash) return <Browser win={win} />;
  const go = (id: string) =>
    setParams(win.id, { folderId: id, back: [...(params.back ?? []), "trash"].slice(-50), forward: [] });
  return (
    <div className="files">
      <Locations current="trash" onGo={go} />
      <div className="files-main">
        {mobile ? (
          <div className="toolbar">
            <Button variant="ghost" onClick={() => go("root")}>
              <BackIcon size={16} />
              ワークスペースへ
            </Button>
          </div>
        ) : null}
        <TrashView />
      </div>
    </div>
  );
}

function Browser({ win }: { win: Win }) {
  const params = win.params as Params;
  const { data: boot } = useBoot();
  const mobile = useMobile();
  const folderId = params.folderId ?? boot?.rootId ?? "root";
  const view = params.view ?? "list";
  // 「最近」は見るだけの場所。作成・アップロード・貼り付けは出さない
  const recent = folderId === "recent";
  const sortKey = params.sortKey ?? (recent ? "updatedAt" : "name");
  const sortDesc = params.sortDesc ?? recent;
  const foldersFirst = params.foldersFirst ?? true;

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [recursive, setRecursive] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [cursor, setCursor] = useState<string | null>(null);
  const anchor = useRef<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; name: string; external: boolean } | null>(null);
  // 指の画面の「選択」。この間は、押すたびに足し引きする
  const [picking, setPicking] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const held = useStore(transferStore);

  const listing = useQuery({ queryKey: ["files", folderId], queryFn: () => call(api.listFiles({ folderId })) });
  const searching = searchOpen && query.trim() !== "";
  const search = useQuery({
    queryKey: ["search", folderId, query.trim(), recursive],
    queryFn: () => call(api.searchFiles({ folderId, query: query.trim(), recursive })),
    enabled: searching,
  });
  const active = searching ? search : listing;
  const items = useMemo(
    () => sortItems((searching ? search.data?.items : listing.data?.items) ?? [], sortKey, sortDesc, foldersFirst),
    [searching, search.data, listing.data, sortKey, sortDesc, foldersFirst],
  );
  const picked = items.filter((i) => selected.has(i.id));
  // 選んだ項目の帯を出すか。帯は見出しの場所に重ねるので、出入りしても一覧の行は動かない
  const acting = picked.length > 0 || (mobile && picking);
  const usage = listing.data?.usage ?? boot?.usage;

  const title = recent ? "最近" : listing.data ? (listing.data.folder.parentId ? listing.data.folder.name : "ワークスペース") : "ファイル";
  useEffect(() => setTitle(win.id, title), [win.id, title]);

  const clearSelection = () => {
    setSelected(new Set());
    setCursor(null);
    anchor.current = null;
  };

  function go(id: string) {
    if (id === folderId) return;
    setParams(win.id, { folderId: id, back: [...(params.back ?? []), folderId].slice(-50), forward: [] });
    resetView();
  }
  function step(from: "back" | "forward") {
    const stack = params[from] ?? [];
    const next = stack[stack.length - 1];
    if (!next) return;
    const other = from === "back" ? "forward" : "back";
    setParams(win.id, { folderId: next, [from]: stack.slice(0, -1), [other]: [...(params[other] ?? []), folderId] });
    resetView();
  }
  function resetView() {
    clearSelection();
    setQuery("");
    setSearchOpen(false);
    setRenaming(null);
    setPicking(false);
  }

  const open = (item: ItemInfo, appId?: string) => (item.kind === "folder" ? go(item.id) : openItem(item, appId));

  async function makeNew(kind: "file" | "folder") {
    setSearchOpen(false);
    setQuery("");
    const id = await createNew(folderId, kind);
    if (!id) return;
    setSelected(new Set([id]));
    setCursor(id);
    setRenaming(id);
  }

  const hold = (mode: "copy" | "move", targets: ItemInfo[]) => {
    transferStore.set({ mode, ids: targets.map((t) => t.id) });
    toast(mode === "copy" ? `${targets.length} 件をコピーしました。` : `${targets.length} 件を切り取りました。`);
  };

  const trash = (targets: ItemInfo[]) => {
    clearSelection();
    setPicking(false);
    void moveToTrash(targets.map((t) => t.id));
  };
  const exportHere = () => void exportZip(folderId === (boot?.rootId ?? "root") ? [] : [folderId]);

  function itemMenu(targets: ItemInfo[]): MenuItem[] {
    const one = targets.length === 1 ? targets[0]! : null;
    const menu: MenuItem[] = [];
    if (one) {
      menu.push({ label: "開く", onSelect: () => open(one) });
      // 開けるアプリが 2 つ以上あるときだけ、選んで開ける
      if (one.kind === "file" && appsFor(one).length > 1) {
        for (const app of appsFor(one)) menu.push({ label: `${app.name}で開く`, onSelect: () => openItem(one, app.id) });
      }
      menu.push({ label: "名前を変更", onSelect: () => setRenaming(one.id) }, { separator: true });
    }
    menu.push(
      { label: "コピー", onSelect: () => hold("copy", targets) },
      { label: "切り取り", onSelect: () => hold("move", targets) },
    );
    if (one?.kind === "file") menu.push({ label: "ダウンロード", onSelect: () => void download(one) });
    menu.push({ label: "ZIP で書き出す", onSelect: () => void exportZip(targets.map((t) => t.id)) });
    if (one?.kind === "folder" && held) menu.push({ label: "このフォルダへ貼り付け", onSelect: () => void paste(one.id) });
    if (one) {
      menu.push(
        { separator: true },
        { label: "詳細とパス", onSelect: () => void showDetails(one) },
        {
          label: "デスクトップに追加",
          disabled: boot?.desktop.shortcuts.includes(one.id),
          onSelect: () => void saveDesktop((d) => ({ ...d, shortcuts: [...d.shortcuts, one.id] })),
        },
      );
      if (categoryFor(one) === "image") {
        menu.push({ label: "壁紙にする", onSelect: () => void savePreferences({ wallpaper: `file:${one.id}` }) });
      }
    }
    menu.push({ separator: true }, { label: "ゴミ箱へ移す", onSelect: () => trash(targets) });
    return menu;
  }

  const backgroundMenu = (): MenuItem[] => [
    ...(recent
      ? []
      : [
          { label: "新しいフォルダ", onSelect: () => void makeNew("folder") },
          { label: "新しいテキストファイル", onSelect: () => void makeNew("file") },
          { label: "アップロード", onSelect: () => fileInput.current?.click() },
          { separator: true as const },
          { label: "貼り付け", disabled: !held, onSelect: () => void paste(folderId) },
        ]),
    { label: "すべて選択", disabled: !items.length, onSelect: () => setSelected(new Set(items.map((i) => i.id))) },
    ...(recent
      ? []
      : [
          {
            label: folderId === (boot?.rootId ?? "root") ? "ワークスペース全体を ZIP で書き出す" : "このフォルダを ZIP で書き出す",
            onSelect: exportHere,
          },
        ]),
  ];

  const sortMenu = (): MenuItem[] => [
    ...(Object.keys(SORT_LABEL) as SortKey[]).map((key) => ({
      label: SORT_LABEL[key],
      checked: sortKey === key,
      onSelect: () => setParams(win.id, { sortKey: key }),
    })),
    { separator: true },
    { label: "昇順", checked: !sortDesc, onSelect: () => setParams(win.id, { sortDesc: false }) },
    { label: "降順", checked: sortDesc, onSelect: () => setParams(win.id, { sortDesc: true }) },
    { separator: true },
    { label: "フォルダを先に表示", checked: foldersFirst, onSelect: () => setParams(win.id, { foldersFirst: !foldersFirst }) },
  ];

  // ---- 選択 ----

  function selectRange(toId: string) {
    const from = items.findIndex((i) => i.id === (anchor.current ?? toId));
    const to = items.findIndex((i) => i.id === toId);
    const [a, b] = from < to ? [from, to] : [to, from];
    setSelected(new Set(items.slice(Math.max(0, a), b + 1).map((i) => i.id)));
    setCursor(toId);
  }
  function selectOnly(id: string) {
    setSelected(new Set([id]));
    setCursor(id);
    anchor.current = id;
  }
  function toggle(id: string) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
    setCursor(id);
    anchor.current = id;
  }

  function onItemClick(event: MouseEvent, item: ItemInfo) {
    event.stopPropagation();
    listRef.current?.focus({ preventScroll: true });
    if (renaming === item.id) return;
    if (event.shiftKey) selectRange(item.id);
    else if (event.metaKey || event.ctrlKey || (mobile && picking)) toggle(item.id);
    // 指では、1 回目で選び、2 回目で開く
    else if (isMobile() && selected.size === 1 && selected.has(item.id)) open(item);
    else selectOnly(item.id);
  }

  function contextFor(x: number, y: number, id: string | null) {
    if (!id) {
      clearSelection();
      openMenu({ x, y }, backgroundMenu());
      return;
    }
    const targets = selected.has(id) ? picked : items.filter((i) => i.id === id);
    if (!selected.has(id)) selectOnly(id);
    openMenu({ x, y }, itemMenu(targets));
  }

  const idFrom = (element: EventTarget) =>
    (element as HTMLElement).closest<HTMLElement>("[data-item-id]")?.dataset.itemId ?? null;

  const longPress = useLongPress((x, y, target) => contextFor(x, y, idFrom(target)));

  function onKeyDown(event: KeyboardEvent) {
    if (renaming) return;
    const mod = event.metaKey || event.ctrlKey;
    const index = items.findIndex((i) => i.id === cursor);
    const current = items[index];
    const moveTo = (next: number) => {
      const item = items[Math.min(items.length - 1, Math.max(0, next))];
      if (!item) return;
      if (event.shiftKey) selectRange(item.id);
      else selectOnly(item.id);
      document.getElementById(`${win.id}-${item.id}`)?.scrollIntoView({ block: "nearest" });
    };
    // 格子では、1 行の個数だけ上下に動く
    const columns = () => {
      if (view !== "grid") return 1;
      const cells = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-item-id]") ?? [])];
      return Math.max(1, cells.filter((c) => c.offsetTop === cells[0]?.offsetTop).length);
    };
    const key = event.key.toLowerCase();
    if (event.key === "ArrowDown") moveTo(index < 0 ? 0 : index + columns());
    else if (event.key === "ArrowUp") {
      if (event.altKey && listing.data?.folder.parentId) go(listing.data.folder.parentId);
      else moveTo(index - columns());
    } else if (event.key === "ArrowRight" && view === "grid") moveTo(index + 1);
    else if (event.key === "ArrowLeft" && view === "grid") moveTo(index - 1);
    else if (event.key === "Home") moveTo(0);
    else if (event.key === "End") moveTo(items.length - 1);
    else if (event.key === "Enter" && current) open(current);
    else if (event.key === " " && current) toggle(current.id);
    else if (event.key === "F2" && current) setRenaming(current.id);
    else if (event.key === "Escape") clearSelection();
    else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      const rect = (document.getElementById(`${win.id}-${cursor}`) ?? listRef.current!).getBoundingClientRect();
      contextFor(rect.left + 24, rect.top + 24, current?.id ?? null);
    } else if (mod && key === "a") setSelected(new Set(items.map((i) => i.id)));
    else if (mod && key === "c" && picked.length) hold("copy", picked);
    else if (mod && key === "x" && picked.length) hold("move", picked);
    else if (mod && key === "v" && !recent) void paste(folderId);
    else if ((event.key === "Delete" || (mod && event.key === "Backspace")) && picked.length) trash(picked);
    else return;
    event.preventDefault();
  }

  // ---- ドラッグ ----

  function dragProps(target: { id: string; name: string }) {
    if (target.id === "recent") return {};
    return {
      onDragOver(event: DragEvent) {
        const types = event.dataTransfer.types;
        // 画面の中の項目を動かしている間は、アップロードの案内を出さない
        const external = types.includes("Files") && !types.includes(DRAG_TYPE);
        if (!types.includes("Files") && !types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = external || event.altKey ? "copy" : "move";
        if (dropTarget?.id !== target.id || dropTarget.external !== external) setDropTarget({ ...target, external });
      },
      onDragLeave(event: DragEvent) {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
      },
      onDrop(event: DragEvent) {
        event.preventDefault();
        event.stopPropagation();
        setDropTarget(null);
        const moved = event.dataTransfer.getData(DRAG_TYPE);
        if (moved) {
          const ids = (JSON.parse(moved) as string[]).filter((id) => id !== target.id);
          if (ids.length) void transfer(ids, target.id, event.altKey ? "copy" : "move");
          return;
        }
        const folders = [...event.dataTransfer.items].some((i) => i.webkitGetAsEntry?.()?.isDirectory);
        if (folders) {
          toast("フォルダはアップロードできません。フォルダの中のファイルを選んで追加してください。", "error");
          return;
        }
        void addFiles([...event.dataTransfer.files], target.id);
      },
    };
  }

  const itemProps = (item: ItemInfo) => ({
    id: `${win.id}-${item.id}`,
    "data-item-id": item.id,
    role: "option",
    "aria-selected": selected.has(item.id),
    draggable: renaming !== item.id && !mobile,
    onClick: (e: MouseEvent) => onItemClick(e, item),
    onDoubleClick: () => !isMobile() && renaming !== item.id && open(item),
    onDragStart(event: DragEvent) {
      const ids = selected.has(item.id) ? picked.map((p) => p.id) : [item.id];
      if (!selected.has(item.id)) selectOnly(item.id);
      event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
      event.dataTransfer.effectAllowed = "copyMove";
    },
    ...(item.kind === "folder" ? dragProps(item) : {}),
  });

  const nameCell = (item: ItemInfo) =>
    renaming === item.id ? (
      <RenameInput
        item={item}
        onDone={(name) => {
          setRenaming(null);
          listRef.current?.focus({ preventScroll: true });
          if (name !== null) void rename(item, name);
        }}
      />
    ) : (
      <span className="item-name">
        {item.name}
        {searching ? <small>{item.path}</small> : null}
      </span>
    );

  const crumbs = listing.data?.breadcrumbs ?? [];
  const tail = mobile ? 1 : 2;
  const hidden = crumbs.length > tail + 1 ? crumbs.slice(1, -tail) : [];
  const shownCrumbs = hidden.length ? [crumbs[0]!, null, ...crumbs.slice(-tail)] : crumbs;

  const header = (key: SortKey, className: string) => (
    <button
      type="button"
      className={className}
      aria-label={`${SORT_LABEL[key]}で並べ替え`}
      onClick={() => setParams(win.id, sortKey === key ? { sortDesc: !sortDesc } : { sortKey: key, sortDesc: false })}
    >
      {SORT_LABEL[key]}
      {sortKey === key ? <span aria-hidden="true">{sortDesc ? " ▼" : " ▲"}</span> : null}
    </button>
  );

  return (
    <div className="files">
      <Locations current={locationOf(folderId)} onGo={go} onExport={recent ? undefined : exportHere} />
      <div className="files-main">
      <div className="toolbar">
        <IconButton label="戻る" disabled={!params.back?.length} onClick={() => step("back")}>
          <BackIcon />
        </IconButton>
        {mobile ? null : (
          <IconButton label="進む" disabled={!params.forward?.length} onClick={() => step("forward")}>
            <ForwardIcon />
          </IconButton>
        )}
        <IconButton
          label="上の階層へ"
          disabled={recent || !listing.data?.folder.parentId}
          onClick={() => listing.data?.folder.parentId && go(listing.data.folder.parentId)}
        >
          <UpIcon />
        </IconButton>
        <nav className="breadcrumbs" aria-label="場所">
          {shownCrumbs.map((crumb, i) =>
            crumb ? (
              <button
                key={crumb.id}
                type="button"
                className={dropTarget?.id === crumb.id ? "drop" : undefined}
                aria-current={i === shownCrumbs.length - 1 ? "page" : undefined}
                onClick={() => go(crumb.id)}
                {...dragProps({ id: crumb.id, name: i === 0 && !recent ? "ワークスペース" : crumb.name })}
              >
                {i === 0 && !recent ? "ワークスペース" : crumb.name}
              </button>
            ) : (
              <button
                key="hidden"
                type="button"
                aria-label="途中の階層"
                onClick={(e) => openMenuBelow(e.currentTarget, hidden.map((h) => ({ label: h.name, onSelect: () => go(h.id) })))}
              >
                …
              </button>
            ),
          )}
        </nav>
        <IconButton
          label="検索"
          aria-pressed={searchOpen}
          onClick={() => {
            setSearchOpen(!searchOpen);
            setQuery("");
          }}
        >
          <SearchIcon />
        </IconButton>
        {mobile ? null : (
          <Segmented
            label="表示の形"
            value={view}
            onChange={(v) => setParams(win.id, { view: v })}
            options={[
              { value: "list", label: "一覧", icon: <ListIcon size={16} /> },
              { value: "grid", label: "アイコン", icon: <GridIcon size={16} /> },
            ]}
          />
        )}
        <IconButton
          label={mobile ? "表示と並べ替え" : "並べ替え"}
          onClick={(e) =>
            openMenuBelow(e.currentTarget, [
              ...(mobile
                ? [
                    { label: "進む", disabled: !params.forward?.length, onSelect: () => step("forward") },
                    {
                      label: picking ? "完了" : "選択",
                      disabled: !picking && !items.length,
                      onSelect: () => {
                        clearSelection();
                        setPicking(!picking);
                      },
                    },
                    { separator: true as const },
                    { label: "一覧で表示", checked: view === "list", onSelect: () => setParams(win.id, { view: "list" }) },
                    { label: "アイコンで表示", checked: view === "grid", onSelect: () => setParams(win.id, { view: "grid" }) },
                    { separator: true as const },
                  ]
                : []),
              ...sortMenu(),
              ...(mobile
                ? [
                    { separator: true as const },
                    ...LOCATIONS.map((l) => ({
                      label: `場所：${l.label}`,
                      checked: locationOf(folderId) === l.id,
                      onSelect: () => go(l.id),
                    })),
                    ...(recent ? [] : [{ label: "ZIP で書き出す", onSelect: exportHere }]),
                  ]
                : []),
            ])
          }
        >
          {mobile ? <MoreIcon /> : <SortIcon />}
        </IconButton>
        {recent ? null : (
          <>
        <IconButton
          label="新規"
          onClick={(e) =>
            openMenuBelow(e.currentTarget, [
              { label: "新しいフォルダ", onSelect: () => void makeNew("folder") },
              { label: "新しいテキストファイル", onSelect: () => void makeNew("file") },
            ])
          }
        >
          <PlusIcon />
        </IconButton>
        <Button variant="primary" className="upload-button" aria-label="アップロード" onClick={() => fileInput.current?.click()}>
          <UploadIcon size={16} />
          {mobile ? null : "アップロード"}
        </Button>
          </>
        )}
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])], folderId);
            e.target.value = "";
          }}
        />
      </div>

      {searchOpen ? (
        <div className="search-row">
          <SearchField
            maxLength={255}
            autoFocus
            label="名前で探す"
            value={query}
            onChange={(v) => {
              setQuery(v);
              clearSelection();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setSearchOpen(false);
                setQuery("");
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                listRef.current?.focus();
                if (items[0]) selectOnly(items[0].id);
              }
            }}
          />
          <Segmented
            label="探す範囲"
            value={recursive ? "all" : "here"}
            onChange={(v) => setRecursive(v === "all")}
            options={[
              { value: "here", label: "このフォルダ" },
              { value: "all", label: "下の階層も" },
            ]}
          />
        </div>
      ) : null}

      <div
        className={`file-area ${dropTarget?.id === folderId ? "drop" : ""}`}
        {...dragProps({ id: folderId, name: title })}
        {...longPress}
        onClick={clearSelection}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          // 指の長押しは longPress が扱う
          if ((e.nativeEvent as PointerEvent).pointerType !== "touch") contextFor(e.clientX, e.clientY, idFrom(e.target));
        }}
      >
        <div
          className="list-top"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {view === "list" && items.length ? (
            <div className="list-header">
              {header("name", "col-name")}
              {header("type", "col-type")}
              {header("size", "col-size")}
              {header("updatedAt", "col-date")}
            </div>
          ) : null}
          {acting ? (
            <div className="selection-bar" role="toolbar" aria-label="選んだ項目の操作">
              {mobile && picking ? (
                <Button
                  onClick={() => {
                    clearSelection();
                    setPicking(false);
                  }}
                >
                  完了
                </Button>
              ) : null}
              {picked.length === 1 ? <Button variant="ghost" onClick={() => open(picked[0]!)}>開く</Button> : null}
              {picked.length ? <Button variant="ghost" onClick={() => hold("copy", picked)}>コピー</Button> : null}
              {held && !recent ? <Button variant="ghost" onClick={() => void paste(folderId)}>貼り付け（{held.ids.length}）</Button> : null}
              {picked.length === 1 && picked[0]!.kind === "file" ? (
                <IconButton label="ダウンロード" onClick={() => void download(picked[0]!)}>
                  <DownloadIcon />
                </IconButton>
              ) : null}
              {picked.length ? (
                <IconButton label="その他の操作" onClick={(e) => openMenuBelow(e.currentTarget, itemMenu(picked))}>
                  <MoreIcon />
                </IconButton>
              ) : null}
              {picked.length ? (
                <IconButton label="ゴミ箱へ移す" className="push-right" onClick={() => trash(picked)}>
                  <TrashIcon />
                </IconButton>
              ) : null}
            </div>
          ) : null}
        </div>
        <div
          ref={listRef}
          className={view === "list" ? "file-list" : "file-grid"}
          role="listbox"
          aria-label="ファイルの一覧"
          aria-multiselectable="true"
          aria-activedescendant={cursor ? `${win.id}-${cursor}` : undefined}
          tabIndex={0}
          onKeyDown={onKeyDown}
        >
          {items.map((item) => {
            const category = categoryFor(item);
            const Glyph = FILE_GLYPHS[category];
            const drop = dropTarget?.id === item.id ? "drop" : "";
            return view === "list" ? (
              <div key={item.id} className={`file-row ${drop}`} {...itemProps(item)}>
                <span className="col-name">
                  <Glyph size={26} />
                  {nameCell(item)}
                </span>
                <span className="col-type">{KIND_LABEL[category]}</span>
                <span className="col-size num">{item.kind === "file" ? formatBytes(item.size) : ""}</span>
                <span className="col-date num">{formatDateTime(item.updatedAt)}</span>
              </div>
            ) : (
              <div key={item.id} className={`file-cell ${drop}`} {...itemProps(item)}>
                {category === "image" ? <Thumbnail item={item} /> : <span className="thumb"><Glyph size={52} /></span>}
                {nameCell(item)}
                <span className="cell-size num">{item.kind === "file" ? formatBytes(item.size) : ""}</span>
              </div>
            );
          })}
        </div>
        {active.isPending && (searching || !listing.data) ? (
          <Spinner label={searching ? "探しています" : undefined} />
        ) : active.isError ? (
          <div className="empty">
            <p>{errorMessage(active.error)}</p>
            <Button onClick={() => void active.refetch()}>もう一度読み込む</Button>
            {folderId !== boot?.rootId ? <Button onClick={() => go(boot?.rootId ?? "root")}>ワークスペースへ戻る</Button> : null}
          </div>
        ) : items.length === 0 ? (
          <p className="empty">
            {searching
              ? "一致する名前はありません。"
              : recent
              ? "最近のファイルはありません。"
              : "このフォルダは空です。ファイルをここへドラッグするか、「アップロード」から追加できます。"}
          </p>
        ) : null}
        {searching && search.data?.truncated ? (
          <p className="empty">先頭の {items.length} 件だけを表示しています。言葉を足して絞り込んでください。</p>
        ) : null}
        {dropTarget?.external && usage ? (
          <div className="drop-overlay">
            <strong className="break-name">「{dropTarget.name}」に追加</strong>
            <span className="num">残り {formatBytes(Math.max(0, usage.quotaBytes - usage.usedBytes))}</span>
            <span>フォルダはそのまま追加できません。中のファイルを選んでください。</span>
          </div>
        ) : null}
      </div>

      <div className="status-bar">
        <div className="status-text">
        <span className="num">
          {searching ? "検索結果 " : ""}
          {items.length} 件
          {picked.length ? ` ・ ${picked.length} 件を選択` : ""}
          {picked.some((i) => i.kind === "file") ? `（${formatBytes(picked.reduce((s, i) => s + i.size, 0))}）` : ""}
        </span>
        {usage ? (
          <span className="quota">
            <Meter value={usage.usedBytes / usage.quotaBytes} label="保存容量の使用率" />
            <span className="num">
              {formatBytes(usage.quotaBytes)} 中 {formatBytes(usage.usedBytes)}
              {usage.usedBytes >= usage.quotaBytes * 0.9 ? "（残りわずか）" : ""}
              {usage.basis === "provisional" ? "（上限は仮の値）" : ""}
            </span>
          </span>
        ) : null}
        </div>
        {held && !recent && !acting ? (
          <Button variant="ghost" onClick={() => void paste(folderId)}>貼り付け（{held.ids.length}）</Button>
        ) : null}
      </div>
      </div>
    </div>
  );
}

function RenameInput({ item, onDone }: { item: ItemInfo; onDone: (name: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };

  useEffect(() => {
    const input = ref.current!;
    const dot = item.kind === "file" ? item.name.lastIndexOf(".") : -1;
    input.focus();
    input.setSelectionRange(0, dot > 0 ? dot : item.name.length);
  }, [item]);

  return (
    <input
      maxLength={1000}
      ref={ref}
      className="field rename"
      aria-label="新しい名前"
      defaultValue={item.name}
      autoComplete="off"
      spellCheck={false}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.target.value.trim() || null)}
      onKeyDown={(e) => {
        e.stopPropagation();
        // 日本語の変換を確定する Enter では終わらせない
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") finish(e.currentTarget.value.trim() || null);
        else if (e.key === "Escape") finish(null);
      }}
    />
  );
}
