// ブラウザ。タブ・アドレス欄・ブックマーク・履歴を持つ。
// ページはサーバー側で取得し、スクリプト等を除いた読み取り表示
// （タイトル・本文・画像・リンク）で窓の中に出すのが既定。
// 理由: 埋め込みが空白になる環境があるため。
// 埋め込みを許可しているサイトでは「そのまま表示」へ切り替えられる。
// 禁止しているサイトは読み取り表示のみ、取得できないサイトは
// 理由と「新しいタブで開く」「そのまま表示を試す」を出す。
// アドレス欄に言葉を入れると、サーバー側で検索して結果を一覧で出す。
// ワークスペース内の HTML は v:/… のパスで開く（ファイルアプリからも開ける）。
// スクリプトは実行せず取り除き、style 要素・相対参照の CSS・style 属性の
// 見た目を反映した読み取り表示で出す。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  api,
  call,
  errorMessage,
  type BrowserData,
  type BrowserPageData,
  type ReaderBlock,
  type ReaderSegment,
  type StyleMap,
} from "../../api";
import { loadFileBlob } from "../../lib/files";
import { mimeForName } from "../../../../server/src/policy";
import { setParams, setTitle, type Win } from "../../state/windows";
import { Button, IconButton, Spinner } from "../../ui/controls";
import { confirmDialog } from "../../ui/dialog";
import {
  BackIcon,
  BookmarkIcon,
  BrowserAppIcon,
  CloseIcon,
  ExternalIcon,
  FilesAppIcon,
  ForwardIcon,
  HomeIcon,
  LockIcon,
  PlusIcon,
  RecentIcon,
  RefreshIcon,
  SearchIcon,
  StarFilledIcon,
  StarIcon,
  TrashIcon,
} from "../../ui/icons";
import { toast } from "../../ui/toast";

type Entry = { kind: "home" } | { kind: "page"; url: string } | { kind: "search"; query: string };
type Tab = { id: number; entries: Entry[]; index: number; reloadNonce: number };
type Bookmark = BrowserData["bookmarks"][number];
type HistoryItem = BrowserData["history"][number];

const DATA_KEY = ["browser-data"] as const;
const MAX_TABS = 12;
const MAX_HISTORY = 300;
const LETTER_COLORS = ["#4C93FF", "#2F9E7E", "#E8975E", "#8A63D2", "#D2483C", "#C98A2B"];

let tabSerial = 0;
function newTab(entry: Entry = { kind: "home" }): Tab {
  return { id: ++tabSerial, entries: [entry], index: 0, reloadNonce: 0 };
}
const currentOf = (tab: Tab): Entry => tab.entries[tab.index] ?? { kind: "home" };

/** ワークスペース内のパスか */
export const isLocalUrl = (url: string) => url.startsWith("v:/");

function basenameOf(path: string): string {
  const clean = path.split("#")[0]!.replace(/\/+$/, "");
  return clean.split("/").filter(Boolean).pop() ?? clean;
}

function hostnameOf(url: string): string {
  if (isLocalUrl(url)) return basenameOf(url);
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function entryTitle(entry: Entry): string {
  if (entry.kind === "page") return hostnameOf(entry.url);
  if (entry.kind === "search") return `「${entry.query}」の検索`;
  return "新しいタブ";
}

function entryAddress(entry: Entry): string {
  if (entry.kind === "page") return entry.url;
  if (entry.kind === "search") return entry.query;
  return "";
}

/** ローカルパスの . や .. を畳んで v:/… の形にする */
function normalizeLocalPath(raw: string, currentDir: string): string {
  const [pathPart, fragment] = raw.split("#", 2) as [string, string?];
  let segments: string[];
  let rest: string;
  if (/^v:/i.test(pathPart)) {
    segments = [];
    rest = pathPart.slice(2);
  } else if (pathPart.startsWith("/")) {
    segments = [];
    rest = pathPart;
  } else {
    segments = currentDir.replace(/^v:\//, "").split("/").filter(Boolean);
    rest = pathPart;
  }
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") segments.pop();
    else segments.push(part);
  }
  const trailing = rest.endsWith("/") && segments.length ? "/" : "";
  return `v:/${segments.join("/")}${trailing}${fragment ? `#${fragment}` : ""}`;
}

/**
 * アドレス欄の入力を、開くページか検索の言葉に分ける。
 * v:/…、/…、./…、../…、…/page.html、page.html、フォルダ/ は
 * ワークスペース内の HTML として開く。
 */
export function parseInput(raw: string, currentLocalDir = "v:/"): Entry | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^v:/i.test(text) || text.startsWith("/") || text.startsWith("./") || text.startsWith("../")) {
    return { kind: "page", url: normalizeLocalPath(text, currentLocalDir) };
  }
  const pathOnly = text.split("#")[0]!;
  if (!/\s/.test(text) && /\.html?$/i.test(pathOnly)) {
    const first = pathOnly.split("/")[0]!;
    // example.com/page.html のような形はウェブとして開く
    if (!pathOnly.includes("/") || !first.includes(".")) {
      return { kind: "page", url: normalizeLocalPath(text, currentLocalDir) };
    }
  }
  if (!/\s/.test(text) && text.endsWith("/") && !text.split("/")[0]!.includes(".")) {
    return { kind: "page", url: normalizeLocalPath(text, currentLocalDir) };
  }
  if (/^https?:\/\//i.test(text)) {
    try {
      return { kind: "page", url: new URL(text).href };
    } catch {
      return { kind: "search", query: text };
    }
  }
  const hostLike =
    !/\s/.test(text) &&
    (/^localhost(:\d+)?([/?#]\S*)?$/i.test(text) ||
      /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]\S*)?$/.test(text) ||
      /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+(:\d+)?([/?#]\S*)?$/u.test(text));
  if (hostLike) {
    const scheme = /^localhost([:/?#]|$)/i.test(text) ? "http" : "https";
    try {
      return { kind: "page", url: new URL(`${scheme}://${text}`).href };
    } catch {
      return { kind: "search", query: text };
    }
  }
  return { kind: "search", query: text };
}

/** 配置の復元用に、タブの今のページだけを保存する形にする */
function serializeTabs(tabs: Tab[], activeId: number) {
  return {
    tabs: tabs.map((tab) => {
      const entry = currentOf(tab);
      if (entry.kind === "page") return { url: entry.url };
      if (entry.kind === "search") return { query: entry.query };
      return {};
    }),
    active: Math.max(
      0,
      tabs.findIndex((t) => t.id === activeId),
    ),
  };
}

function restoreTabs(params: Record<string, unknown>): { tabs: Tab[]; activeId: number } {
  const saved = Array.isArray(params.tabs) ? params.tabs.slice(0, MAX_TABS) : [];
  const tabs = saved.flatMap((item): Tab[] => {
    if (!item || typeof item !== "object") return [];
    const { url, query } = item as { url?: unknown; query?: unknown };
    if (typeof url === "string" && (/^https?:\/\//i.test(url) || isLocalUrl(url))) {
      return [newTab({ kind: "page", url })];
    }
    if (typeof query === "string" && query) return [newTab({ kind: "search", query })];
    return [newTab()];
  });
  if (!tabs.length) tabs.push(newTab());
  const activeIndex =
    typeof params.active === "number" ? Math.min(Math.max(0, params.active), tabs.length - 1) : 0;
  return { tabs, activeId: tabs[activeIndex]!.id };
}

function LetterAvatar({ url, size = 28 }: { url: string; size?: number }) {
  const host = hostnameOf(url).replace(/^www\./, "").replace(/\.html?$/i, "");
  let hash = 0;
  for (const ch of host) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span
      className="browser-letter"
      style={{ width: size, height: size, background: LETTER_COLORS[hash % LETTER_COLORS.length] }}
      aria-hidden="true"
    >
      {(host[0] ?? "?").toUpperCase()}
    </span>
  );
}

function timeLabel(at: number): string {
  const date = new Date(at);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat("ja-JP", {
    ...(sameDay ? {} : { month: "numeric", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function BrowserApp({ win }: { win: Win }) {
  const queryClient = useQueryClient();
  const data = useQuery({ queryKey: DATA_KEY, queryFn: () => call(api.getBrowserData({})) });
  const bookmarks = data.data?.bookmarks ?? [];
  const history = data.data?.history ?? [];

  const [state, setState] = useState(() => restoreTabs(win.params));
  const tabs = state.tabs;
  const activeId = state.activeId;
  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0]!;
  const entry = currentOf(activeTab);

  const [address, setAddress] = useState(() => entryAddress(entry));
  const addressFocused = useRef(false);
  const addressRef = useRef<HTMLInputElement>(null);
  const [loadingTabs, setLoadingTabs] = useState<ReadonlySet<number>>(new Set());
  const [panel, setPanel] = useState<"bookmarks" | "history" | null>(null);
  const [pageTitles, setPageTitles] = useState<Record<string, string>>({});
  const titleOf = (e: Entry): string =>
    e.kind === "page" && pageTitles[e.url] ? pageTitles[e.url]! : entryTitle(e);
  const [bookmarkDraft, setBookmarkDraft] = useState<string | null>(null);

  // ---- ブックマークと履歴の保存（少し待ってまとめる） ----
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingSave = useRef<BrowserData | null>(null);

  function flushSave() {
    if (!pendingSave.current) return;
    const next = pendingSave.current;
    pendingSave.current = null;
    call(api.saveBrowserData(next)).catch((error) => toast(errorMessage(error), "error"));
  }

  function updateData(next: BrowserData) {
    queryClient.setQueryData<BrowserData>(DATA_KEY, next);
    pendingSave.current = next;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushSave, 600);
  }

  useEffect(
    () => () => {
      clearTimeout(saveTimer.current);
      flushSave();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  function recordHistory(url: string) {
    const base = queryClient.getQueryData<BrowserData>(DATA_KEY);
    if (!base) return;
    const bookmark = base.bookmarks.find((b) => b.url === url);
    const item: HistoryItem = { title: bookmark?.title ?? hostnameOf(url), url, at: Date.now() };
    updateData({
      bookmarks: base.bookmarks,
      history: [item, ...base.history.filter((h) => h.url !== url)].slice(0, MAX_HISTORY),
    });
  }

  // ---- タブと移動 ----

  function navigate(next: Entry, tabId: number = activeId) {
    setState((s) => ({
      ...s,
      tabs: s.tabs.map((tab) =>
        tab.id === tabId
          ? { ...tab, entries: [...tab.entries.slice(0, tab.index + 1), next], index: tab.index + 1 }
          : tab,
      ),
    }));
    if (next.kind === "page") recordHistory(next.url);
  }

  function openInNewTab(next: Entry) {
    if (tabs.length >= MAX_TABS) {
      navigate(next);
      return;
    }
    const tab = newTab(next);
    setState((s) => ({ tabs: [...s.tabs, tab], activeId: tab.id }));
    if (next.kind === "page") recordHistory(next.url);
  }

  function go(delta: number) {
    setState((s) => ({
      ...s,
      tabs: s.tabs.map((tab) =>
        tab.id === activeId
          ? { ...tab, index: Math.min(Math.max(0, tab.index + delta), tab.entries.length - 1) }
          : tab,
      ),
    }));
  }

  function reload() {
    if (entry.kind === "page") {
      setState((s) => ({
        ...s,
        tabs: s.tabs.map((tab) => (tab.id === activeId ? { ...tab, reloadNonce: tab.reloadNonce + 1 } : tab)),
      }));
    } else if (entry.kind === "search") {
      void queryClient.invalidateQueries({ queryKey: ["browser-search", entry.query] });
    }
  }

  function closeTab(tabId: number) {
    setState((s) => {
      const index = s.tabs.findIndex((t) => t.id === tabId);
      const rest = s.tabs.filter((t) => t.id !== tabId);
      if (!rest.length) {
        const tab = newTab();
        return { tabs: [tab], activeId: tab.id };
      }
      const nextActive =
        s.activeId === tabId ? rest[Math.min(index, rest.length - 1)]!.id : s.activeId;
      return { tabs: rest, activeId: nextActive };
    });
  }

  // ほかのアプリから openApp("browser", { openUrl, openNonce }) で開かれたとき
  const seenNonce = useRef<unknown>(win.params.openNonce);
  useEffect(() => {
    const nonce = win.params.openNonce;
    if (nonce === undefined || nonce === seenNonce.current) return;
    seenNonce.current = nonce;
    const url = win.params.openUrl;
    if (typeof url === "string" && (/^https?:\/\//i.test(url) || isLocalUrl(url))) {
      openInNewTab({ kind: "page", url });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win.params.openNonce]);

  // 開いているタブを配置の復元用に残す
  useEffect(() => {
    setParams(win.id, serializeTabs(tabs, activeId));
  }, [win.id, tabs, activeId]);

  useEffect(() => {
    setTitle(win.id, entry.kind === "home" ? "ブラウザ" : `ブラウザ — ${titleOf(entry)}`);
  }, [win.id, entry, pageTitles]); // eslint-disable-line react-hooks/exhaustive-deps

  // アドレス欄は、入力中でなければ今のページに合わせる
  useEffect(() => {
    if (!addressFocused.current) setAddress(entryAddress(entry));
  }, [entry]);

  function submitAddress() {
    const currentDir =
      entry.kind === "page" && isLocalUrl(entry.url)
        ? entry.url.split("#")[0]!.replace(/[^/]*$/, "")
        : "v:/";
    const next = parseInput(address, currentDir);
    if (!next) return;
    addressRef.current?.blur();
    navigate(next);
  }

  const bookmarked =
    entry.kind === "page" ? bookmarks.find((b) => b.url === entry.url) : undefined;

  function toggleBookmark() {
    if (entry.kind !== "page") return;
    if (bookmarked) {
      const removed = bookmarked;
      updateData({ bookmarks: bookmarks.filter((b) => b.url !== removed.url), history });
      toast("ブックマークを削除しました", "info", {
        label: "元に戻す",
        run: () => {
          const base = queryClient.getQueryData<BrowserData>(DATA_KEY);
          if (base) updateData({ bookmarks: [...base.bookmarks, removed], history: base.history });
        },
      });
    } else {
      setPanel(null);
      setBookmarkDraft(pageTitles[entry.url] ?? hostnameOf(entry.url));
    }
  }

  function saveBookmark() {
    if (entry.kind !== "page" || bookmarkDraft === null) return;
    const title = bookmarkDraft.trim() || hostnameOf(entry.url);
    const bookmark: Bookmark = { title, url: entry.url, addedAt: Date.now() };
    updateData({ bookmarks: [...bookmarks.filter((b) => b.url !== entry.url), bookmark], history });
    setBookmarkDraft(null);
    toast("ブックマークに追加しました");
  }

  async function clearHistory() {
    const ok = await confirmDialog({
      title: "履歴を消しますか",
      message: "これまでの閲覧履歴をすべて消します。ブックマークは消えません。",
      confirmLabel: "履歴を消す",
      danger: true,
    });
    if (ok) updateData({ bookmarks, history: [] });
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
      event.preventDefault();
      addressRef.current?.focus();
      addressRef.current?.select();
    } else if (event.altKey && event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if (event.altKey && event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    }
  }

  const loading = loadingTabs.has(activeTab.id) && entry.kind === "page";

  return (
    <div className="browser" onKeyDown={onKeyDown}>
      <div className="browser-tabs" role="tablist" aria-label="タブ">
        {tabs.map((tab) => {
          const tabEntry = currentOf(tab);
          const selected = tab.id === activeId;
          return (
            <span key={tab.id} className={`browser-tab ${selected ? "selected" : ""}`}>
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                className="browser-tab-main"
                onClick={() => setState((s) => ({ ...s, activeId: tab.id }))}
              >
                {tabEntry.kind === "page" ? (
                  <LetterAvatar url={tabEntry.url} size={16} />
                ) : tabEntry.kind === "search" ? (
                  <SearchIcon size={14} />
                ) : (
                  <BrowserAppIcon size={16} />
                )}
                <span className="ellipsis">{titleOf(tabEntry)}</span>
              </button>
              <button
                type="button"
                className="browser-tab-close"
                aria-label={`タブ「${titleOf(tabEntry)}」を閉じる`}
                onClick={() => closeTab(tab.id)}
              >
                <CloseIcon size={12} />
              </button>
            </span>
          );
        })}
        <IconButton
          label="新しいタブ"
          disabled={tabs.length >= MAX_TABS}
          onClick={() => openInNewTab({ kind: "home" })}
        >
          <PlusIcon size={16} />
        </IconButton>
      </div>

      <div className="toolbar browser-toolbar">
        <IconButton label="戻る" disabled={activeTab.index === 0} onClick={() => go(-1)}>
          <BackIcon size={17} />
        </IconButton>
        <IconButton
          label="進む"
          disabled={activeTab.index >= activeTab.entries.length - 1}
          onClick={() => go(1)}
        >
          <ForwardIcon size={17} />
        </IconButton>
        <IconButton label="再読み込み" disabled={entry.kind === "home"} onClick={reload}>
          {loading ? <span className="spinner" aria-hidden="true" /> : <RefreshIcon size={16} />}
        </IconButton>
        <IconButton label="ホーム" onClick={() => navigate({ kind: "home" })}>
          <HomeIcon size={16} />
        </IconButton>
        <form
          className="browser-address"
          onSubmit={(e) => {
            e.preventDefault();
            submitAddress();
          }}
        >
          {entry.kind === "page" && entry.url.startsWith("https://") ? (
            <LockIcon size={13} />
          ) : entry.kind === "page" && isLocalUrl(entry.url) ? (
            <FilesAppIcon size={13} />
          ) : entry.kind === "search" ? (
            <SearchIcon size={13} />
          ) : null}
          <input
            ref={addressRef}
            value={address}
            aria-label="アドレスまたは検索の言葉"
            placeholder="URL、検索の言葉、または v:/… のパスを入力"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => {
              addressFocused.current = true;
              e.currentTarget.select();
            }}
            onBlur={() => {
              addressFocused.current = false;
              setAddress(entryAddress(entry));
            }}
          />
          {entry.kind === "page" ? (
            <button
              type="button"
              className="browser-star"
              aria-label={bookmarked ? "ブックマークを削除" : "ブックマークに追加"}
              aria-pressed={Boolean(bookmarked)}
              onClick={toggleBookmark}
            >
              {bookmarked ? <StarFilledIcon size={17} /> : <StarIcon size={17} />}
            </button>
          ) : null}
        </form>
        <IconButton
          label="ブックマーク"
          aria-pressed={panel === "bookmarks"}
          onClick={() => setPanel(panel === "bookmarks" ? null : "bookmarks")}
        >
          <BookmarkIcon size={16} />
        </IconButton>
        <IconButton
          label="履歴"
          aria-pressed={panel === "history"}
          onClick={() => setPanel(panel === "history" ? null : "history")}
        >
          <RecentIcon size={16} />
        </IconButton>
      </div>

      {bookmarks.length ? (
        <div className="browser-bookmarks-bar" aria-label="ブックマークバー">
          {bookmarks.map((bookmark) => (
            <button
              key={bookmark.url}
              type="button"
              className="browser-bookmark-chip"
              title={bookmark.url}
              onClick={() => navigate({ kind: "page", url: bookmark.url })}
            >
              <LetterAvatar url={bookmark.url} size={16} />
              <span className="ellipsis">{bookmark.title}</span>
            </button>
          ))}
        </div>
      ) : null}

      {bookmarkDraft !== null && entry.kind === "page" ? (
        <form
          className="browser-bookmark-editor"
          onSubmit={(e) => {
            e.preventDefault();
            saveBookmark();
          }}
        >
          <span>ブックマークに追加</span>
          <input
            value={bookmarkDraft}
            aria-label="ブックマークの名前"
            maxLength={200}
            autoFocus
            onChange={(e) => setBookmarkDraft(e.target.value)}
          />
          <span className="browser-bookmark-url ellipsis">{entry.url}</span>
          <Button variant="primary" type="submit">
            保存
          </Button>
          <Button onClick={() => setBookmarkDraft(null)}>やめる</Button>
        </form>
      ) : null}

      <div className="browser-body">
        {tabs.map((tab) => {
          const tabEntry = currentOf(tab);
          if (tabEntry.kind !== "page") return null;
          return (
            <PageView
              key={`${tab.id}:${tabEntry.url}`}
              url={tabEntry.url}
              reloadNonce={tab.reloadNonce}
              active={tab.id === activeId}
              onLoading={(isLoading) =>
                setLoadingTabs((prev) => {
                  const next = new Set(prev);
                  if (isLoading) next.add(tab.id);
                  else next.delete(tab.id);
                  return next;
                })
              }
              onTitle={(title) => {
                setPageTitles((prev) => (prev[tabEntry.url] === title ? prev : { ...prev, [tabEntry.url]: title }));
                const base = queryClient.getQueryData<BrowserData>(DATA_KEY);
                if (base && base.history.some((h) => h.url === tabEntry.url && h.title !== title)) {
                  updateData({
                    bookmarks: base.bookmarks,
                    history: base.history.map((h) => (h.url === tabEntry.url ? { ...h, title } : h)),
                  });
                }
              }}
              onCanonical={(url) => {
                // フォルダのパスが index.html に解決されたときなど、今の行き先をそろえる
                setState((s) => ({
                  ...s,
                  tabs: s.tabs.map((t) =>
                    t.id === tab.id
                      ? {
                          ...t,
                          entries: t.entries.map((e, i) =>
                            i === t.index ? { kind: "page" as const, url } : e,
                          ),
                        }
                      : t,
                  ),
                }));
              }}
              onOpenLink={(url, newTab) => {
                // 同じページ内の # のリンクは移動しない
                if (!newTab && tabEntry.url.split("#")[0] === url.split("#")[0]) return;
                if (newTab) openInNewTab({ kind: "page", url });
                else navigate({ kind: "page", url }, tab.id);
              }}
            />
          );
        })}
        {entry.kind === "home" ? (
          <HomeView
            bookmarks={bookmarks}
            history={history}
            dataPending={data.isPending}
            dataError={data.isError ? errorMessage(data.error) : null}
            onRetry={() => void data.refetch()}
            onNavigate={navigate}
          />
        ) : entry.kind === "search" ? (
          <SearchView
            query={entry.query}
            onNavigate={navigate}
            onOpenNewTab={openInNewTab}
          />
        ) : null}

        {panel ? (
          <div className="browser-panel" role="dialog" aria-label={panel === "bookmarks" ? "ブックマーク" : "履歴"}>
            <div className="browser-panel-head">
              <strong>{panel === "bookmarks" ? "ブックマーク" : "履歴"}</strong>
              {panel === "history" && history.length ? (
                <Button onClick={() => void clearHistory()}>履歴をすべて消す</Button>
              ) : null}
              <IconButton label="閉じる" onClick={() => setPanel(null)}>
                <CloseIcon size={15} />
              </IconButton>
            </div>
            <div className="browser-panel-list">
              {panel === "bookmarks" ? (
                bookmarks.length ? (
                  bookmarks.map((bookmark) => (
                    <div key={bookmark.url} className="browser-panel-row">
                      <button
                        type="button"
                        className="browser-panel-main"
                        onClick={() => {
                          setPanel(null);
                          navigate({ kind: "page", url: bookmark.url });
                        }}
                      >
                        <LetterAvatar url={bookmark.url} size={24} />
                        <span className="browser-panel-text">
                          <span className="ellipsis">{bookmark.title}</span>
                          <small className="ellipsis">{bookmark.url}</small>
                        </span>
                      </button>
                      <IconButton
                        label={`ブックマーク「${bookmark.title}」を削除`}
                        onClick={() =>
                          updateData({ bookmarks: bookmarks.filter((b) => b.url !== bookmark.url), history })
                        }
                      >
                        <TrashIcon size={15} />
                      </IconButton>
                    </div>
                  ))
                ) : (
                  <p className="browser-panel-empty">
                    ブックマークはまだありません。ページを開いて、アドレス欄の星を押すと追加できます。
                  </p>
                )
              ) : history.length ? (
                history.map((item) => (
                  <div key={`${item.url}:${item.at}`} className="browser-panel-row">
                    <button
                      type="button"
                      className="browser-panel-main"
                      onClick={() => {
                        setPanel(null);
                        navigate({ kind: "page", url: item.url });
                      }}
                    >
                      <LetterAvatar url={item.url} size={24} />
                      <span className="browser-panel-text">
                        <span className="ellipsis">{item.title}</span>
                        <small className="ellipsis">{item.url}</small>
                      </span>
                      <span className="browser-panel-time num">{timeLabel(item.at)}</span>
                    </button>
                    <IconButton
                      label={`履歴「${item.title}」を削除`}
                      onClick={() =>
                        updateData({ bookmarks, history: history.filter((h) => h.url !== item.url) })
                      }
                    >
                      <TrashIcon size={15} />
                    </IconButton>
                  </div>
                ))
              ) : (
                <p className="browser-panel-empty">履歴はまだありません。ページを開くとここに残ります。</p>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {entry.kind === "page" ? (
        <div className="browser-status">
          <span className="ellipsis">{entry.url}</span>
          {isLocalUrl(entry.url) ? (
            <span className="browser-status-note">ワークスペース内の HTML（スクリプトは実行しません）</span>
          ) : (
            <a className="btn btn-plain browser-external" href={entry.url} target="_blank" rel="noreferrer">
              <ExternalIcon size={14} />
              新しいタブで開く
            </a>
          )}
        </div>
      ) : null}
    </div>
  );
}

function PageView(props: {
  url: string;
  reloadNonce: number;
  active: boolean;
  onLoading: (loading: boolean) => void;
  onTitle: (title: string) => void;
  onCanonical: (url: string) => void;
  onOpenLink: (url: string, newTab: boolean) => void;
}) {
  return isLocalUrl(props.url) ? <LocalPageView {...props} /> : <WebPageView {...props} />;
}

function WebPageView({
  url,
  reloadNonce,
  active,
  onLoading,
  onTitle,
  onOpenLink,
}: {
  url: string;
  reloadNonce: number;
  active: boolean;
  onLoading: (loading: boolean) => void;
  onTitle: (title: string) => void;
  onCanonical: (url: string) => void;
  onOpenLink: (url: string, newTab: boolean) => void;
}) {
  const page = useQuery({
    queryKey: ["browser-page", url, reloadNonce] as const,
    queryFn: () => call(api.browserFetchPage({ url })),
    staleTime: 60_000,
    retry: false,
  });

  const loading = page.isPending;
  useEffect(() => {
    onLoading(loading);
    if (!loading) return;
    const timer = setTimeout(() => onLoading(false), 30_000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, url, reloadNonce]);

  const [view, setView] = useState<"reader" | "embed">("reader");
  useEffect(() => {
    setView("reader");
  }, [url]);

  const title = page.data?.title;
  useEffect(() => {
    if (title) onTitle(title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title]);

  if (!active) return null;
  if (view === "embed") {
    return (
      <div className="browser-embed">
        <div className="browser-embed-bar">
          <span className="ellipsis">そのまま表示しています。空白になる場合は読み取り表示へ戻ってください。</span>
          <Button onClick={() => setView("reader")}>読み取り表示に戻る</Button>
          <a className="btn btn-plain" href={url} target="_blank" rel="noreferrer">
            <ExternalIcon size={14} />
            新しいタブで開く
          </a>
        </div>
        <iframe
          key={`${url}:${reloadNonce}`}
          className="browser-frame"
          src={page.data?.url ?? url}
          title={hostnameOf(url)}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    );
  }
  if (page.isPending) {
    return (
      <div className="browser-page-state">
        <Spinner label={`${hostnameOf(url)} を開いています`} />
      </div>
    );
  }
  if (page.isError) {
    return (
      <div className="browser-page-state" role="alert">
        <p className="browser-page-error-title">「{hostnameOf(url)}」を開けませんでした</p>
        <p>{errorMessage(page.error)}</p>
        <p className="browser-page-error-url ellipsis">{url}</p>
        <div className="browser-page-actions">
          <Button variant="primary" onClick={() => void page.refetch()}>
            もう一度開く
          </Button>
          <Button onClick={() => setView("embed")}>そのまま表示を試す</Button>
          <a className="btn btn-plain" href={url} target="_blank" rel="noreferrer">
            <ExternalIcon size={14} />
            新しいタブで開く
          </a>
        </div>
      </div>
    );
  }
  return (
    <ReaderView
      page={page.data}
      onOpenLink={onOpenLink}
      onEmbed={page.data.embedAllowed ? () => setView("embed") : null}
    />
  );
}

/** ワークスペース内の HTML。スクリプトは実行せず、見た目を反映して出す */
function LocalPageView({
  url,
  reloadNonce,
  active,
  onLoading,
  onTitle,
  onCanonical,
  onOpenLink,
}: {
  url: string;
  reloadNonce: number;
  active: boolean;
  onLoading: (loading: boolean) => void;
  onTitle: (title: string) => void;
  onCanonical: (url: string) => void;
  onOpenLink: (url: string, newTab: boolean) => void;
}) {
  const page = useQuery({
    queryKey: ["browser-local-page", url, reloadNonce] as const,
    queryFn: () => call(api.browserOpenLocal({ path: url })),
    // ファイルを直したら、戻る・再読み込みで新しい中身が出るようにする
    staleTime: 0,
    retry: false,
  });

  const loading = page.isPending;
  useEffect(() => {
    onLoading(loading);
    if (!loading) return;
    const timer = setTimeout(() => onLoading(false), 30_000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, url, reloadNonce]);

  const title = page.data?.title;
  const canonical = page.data?.url;
  useEffect(() => {
    if (title) onTitle(title);
    if (canonical && canonical !== url) onCanonical(canonical);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, canonical]);

  // 画像など、ワークスペース内の項目の中身を読んで表示できる形にする
  const assets = page.data?.assets ?? [];
  const assetKey = assets.map((a) => a.id).join(",");
  const [assetUrls, setAssetUrls] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!assets.length) return;
    let alive = true;
    const made: string[] = [];
    void (async () => {
      const urls = new Map<string, string>();
      await Promise.all(
        assets.map(async (asset) => {
          try {
            const { blob } = await loadFileBlob(asset.id);
            const mime = mimeForName(asset.name);
            const typed = mime.startsWith("image/") ? new Blob([blob], { type: mime }) : blob;
            const objectUrl = URL.createObjectURL(typed);
            made.push(objectUrl);
            urls.set(asset.id, objectUrl);
          } catch {
            // 読めない画像は代替文字のままにする
          }
        }),
      );
      if (alive) setAssetUrls(urls);
    })();
    return () => {
      alive = false;
      for (const objectUrl of made) URL.revokeObjectURL(objectUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetKey, reloadNonce]);

  if (!active) return null;
  if (page.isPending) {
    return (
      <div className="browser-page-state">
        <Spinner label={`${basenameOf(url)} を開いています`} />
      </div>
    );
  }
  if (page.isError) {
    return (
      <div className="browser-page-state" role="alert">
        <p className="browser-page-error-title">「{basenameOf(url)}」を開けませんでした</p>
        <p>{errorMessage(page.error)}</p>
        <p className="browser-page-error-url ellipsis">{url}</p>
        <div className="browser-page-actions">
          <Button variant="primary" onClick={() => void page.refetch()}>
            もう一度開く
          </Button>
        </div>
      </div>
    );
  }
  return <ReaderView page={page.data} onOpenLink={onOpenLink} onEmbed={null} assetUrls={assetUrls} />;
}

/** 見た目の指定の中の item: 参照を、読んだ画像の URL に置き換える */
function resolveStyle(
  style: StyleMap | undefined,
  assetUrls: ReadonlyMap<string, string>,
): React.CSSProperties | undefined {
  if (!style) return undefined;
  const out: Record<string, string> = { ...style };
  const background = out.backgroundImage;
  if (background) {
    const match = background.match(/^url\("item:([^"]+)"\)$/);
    if (match) {
      const objectUrl = assetUrls.get(match[1]!);
      if (objectUrl) out.backgroundImage = `url("${objectUrl}")`;
      else delete out.backgroundImage;
    }
  }
  return out as React.CSSProperties;
}

function ReaderSegments({
  segments,
  onOpenLink,
  assetUrls,
}: {
  segments: ReaderSegment[];
  onOpenLink: (url: string, newTab: boolean) => void;
  assetUrls: ReadonlyMap<string, string>;
}) {
  return (
    <>
      {segments.map((segment, i) => {
        const style = resolveStyle(segment.style, assetUrls);
        if (segment.img) {
          const src = segment.img.src.startsWith("item:")
            ? assetUrls.get(segment.img.src.slice(5))
            : segment.img.src;
          const imgStyle: React.CSSProperties = {
            maxWidth: "100%",
            height: "auto",
            ...resolveStyle(segment.img.style, assetUrls),
          };
          const image = src ? (
            <img
              className="browser-inline-image"
              src={src}
              alt={segment.img.alt}
              style={imgStyle}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
            />
          ) : segment.img.alt ? (
            <span style={style}>［画像: {segment.img.alt}］</span>
          ) : null;
          return segment.href ? (
            <a
              key={i}
              href={segment.href}
              onClick={(e) => {
                e.preventDefault();
                onOpenLink(segment.href!, e.metaKey || e.ctrlKey);
              }}
            >
              {image}
            </a>
          ) : (
            <span key={i}>{image}</span>
          );
        }
        if (segment.field) {
          // スクリプトが動かないので、入力欄やボタンは操作できない形で出す
          if (segment.field === "button") {
            return (
              <button key={i} type="button" className="browser-field browser-field-button" style={style} disabled>
                {segment.text}
              </button>
            );
          }
          if (segment.field === "checkbox" || segment.field === "radio") {
            return (
              <input
                key={i}
                type={segment.field}
                className="browser-field-check"
                style={style}
                checked={Boolean(segment.fieldChecked)}
                disabled
                readOnly
                aria-label={segment.field === "checkbox" ? "チェックボックス" : "ラジオボタン"}
              />
            );
          }
          if (segment.field === "textarea") {
            return (
              <textarea
                key={i}
                className="browser-field browser-field-textarea"
                style={style}
                value={segment.text}
                rows={3}
                disabled
                readOnly
                aria-label="テキスト入力欄"
              />
            );
          }
          if (segment.field === "select") {
            return (
              <select key={i} className="browser-field" style={style} disabled aria-label="選択欄">
                <option>{segment.text}</option>
              </select>
            );
          }
          return (
            <input
              key={i}
              type="text"
              className="browser-field"
              style={style}
              value={segment.text}
              disabled
              readOnly
              aria-label="入力欄"
            />
          );
        }
        const textStyle: React.CSSProperties = { whiteSpace: "pre-line", ...style };
        if (segment.href && /^(mailto|tel):/i.test(segment.href)) {
          return (
            <a key={i} href={segment.href} style={textStyle}>
              {segment.text}
            </a>
          );
        }
        return segment.href ? (
          <a
            key={i}
            href={segment.href}
            style={textStyle}
            onClick={(e) => {
              e.preventDefault();
              onOpenLink(segment.href!, e.metaKey || e.ctrlKey);
            }}
          >
            {segment.text}
          </a>
        ) : (
          <span key={i} style={textStyle}>
            {segment.text}
          </span>
        );
      })}
    </>
  );
}

function BlockView({
  block,
  local,
  onOpenLink,
  assetUrls,
}: {
  block: ReaderBlock;
  local: boolean;
  onOpenLink: (url: string, newTab: boolean) => void;
  assetUrls: ReadonlyMap<string, string>;
}) {
  const style = resolveStyle(block.style, assetUrls);
  if (block.type === "image") {
    const src = block.src.startsWith("item:") ? assetUrls.get(block.src.slice(5)) : block.src;
    if (!src) return block.alt ? <p>［画像: {block.alt}］</p> : null;
    return (
      <img
        className="browser-reader-image"
        src={src}
        alt={block.alt}
        style={style}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={(e) => {
          e.currentTarget.style.display = "none";
        }}
      />
    );
  }
  if (block.type === "heading") {
    // ウェブの読み取り表示は題名が h1 なので一段下げる。ローカルはそのまま
    const level = local ? block.level : Math.min(6, Math.max(2, block.level + 1));
    const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
    return (
      <Tag className={local ? undefined : "browser-reader-heading"} style={style}>
        <ReaderSegments segments={block.segments} onOpenLink={onOpenLink} assetUrls={assetUrls} />
      </Tag>
    );
  }
  if (block.type === "table") {
    return (
      <div className="browser-table-wrap">
        <table className="browser-reader-table" style={style}>
          <tbody>
            {block.rows.map((row, i) => (
              <tr key={i} style={resolveStyle(row.style, assetUrls)}>
                {row.cells.map((cell, j) => {
                  const Cell = cell.header ? "th" : "td";
                  return (
                    <Cell
                      key={j}
                      colSpan={cell.colspan}
                      rowSpan={cell.rowspan}
                      style={resolveStyle(cell.style, assetUrls)}
                    >
                      <ReaderSegments
                        segments={cell.segments}
                        onOpenLink={onOpenLink}
                        assetUrls={assetUrls}
                      />
                    </Cell>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (block.type === "box") {
    return (
      <div style={style}>
        {block.blocks.map((child, i) => (
          <BlockView key={i} block={child} local={local} onOpenLink={onOpenLink} assetUrls={assetUrls} />
        ))}
      </div>
    );
  }
  if (block.type === "pre") {
    return (
      <pre className="browser-reader-pre" style={style}>
        {block.text}
      </pre>
    );
  }
  if (block.type === "rule") {
    return <div className="browser-reader-rule" style={style} aria-hidden="true" />;
  }
  return (
    <p
      className={
        block.marker !== undefined
          ? "browser-li"
          : block.bullet
            ? "browser-reader-bullet"
            : undefined
      }
      style={style}
    >
      {block.marker ? <span className="browser-marker">{block.marker}</span> : null}
      <ReaderSegments segments={block.segments} onOpenLink={onOpenLink} assetUrls={assetUrls} />
    </p>
  );
}

/** 読み取り表示。リンクはこのブラウザの中で遷移する */
function ReaderView({
  page,
  onOpenLink,
  onEmbed,
  assetUrls = new Map(),
}: {
  page: BrowserPageData;
  onOpenLink: (url: string, newTab: boolean) => void;
  onEmbed: (() => void) | null;
  assetUrls?: ReadonlyMap<string, string>;
}) {
  const local = page.mode === "local";
  const blocks = page.blocks.map((block, i) => (
    <BlockView key={i} block={block} local={local} onOpenLink={onOpenLink} assetUrls={assetUrls} />
  ));
  if (local) {
    const notes: string[] = [];
    if (page.scriptsRemoved) notes.push(`スクリプト ${page.scriptsRemoved} 件を取り除きました`);
    if (page.externalStylesSkipped) {
      notes.push(`外部のスタイルシート ${page.externalStylesSkipped} 件は読み込んでいません`);
    }
    if (page.missingRefs?.length) {
      notes.push(`見つからなかった参照: ${page.missingRefs.join("、")}`);
    }
    if (page.truncated) notes.push("大きすぎるため途中まで表示しています");
    return (
      <article className="browser-reader browser-local selectable" aria-label={page.title}>
        <header className="browser-local-head">
          <p className="browser-local-title">{page.title}</p>
          <p className="browser-reader-url ellipsis">{page.url}</p>
          <p className="browser-reader-note">
            ワークスペース内の HTML を表示しています。スクリプトは実行しません。
            {notes.length ? `（${notes.join("／")}）` : ""}
          </p>
        </header>
        <div className="browser-local-page" style={resolveStyle(page.bodyStyle, assetUrls)}>
          {blocks}
        </div>
      </article>
    );
  }
  return (
    <article className="browser-reader selectable" aria-label={page.title}>
      <header className="browser-reader-head">
        <h1>{page.title}</h1>
        <p className="browser-reader-url ellipsis">{page.url}</p>
        <p className="browser-reader-note">
          読み取り表示で開いています。
          {onEmbed ? (
            <>
              このサイトは埋め込みを許可しているので、{" "}
              <button type="button" className="browser-reader-switch" onClick={onEmbed}>
                そのまま表示
              </button>
              に切り替えることもできます（開く側の枠で塞がれていると空白になります）。
            </>
          ) : (
            <>このサイトは埋め込みを禁止しているため、そのまま表示はできません。</>
          )}{" "}
          元のページは{" "}
          <a href={page.url} target="_blank" rel="noreferrer">
            新しいタブで開く
          </a>
          ことができます。
        </p>
      </header>
      {blocks}
    </article>
  );
}

function HomeView({
  bookmarks,
  history,
  dataPending,
  dataError,
  onRetry,
  onNavigate,
}: {
  bookmarks: Bookmark[];
  history: HistoryItem[];
  dataPending: boolean;
  dataError: string | null;
  onRetry: () => void;
  onNavigate: (entry: Entry) => void;
}) {
  const [words, setWords] = useState("");
  const recent = history.slice(0, 8);
  return (
    <div className="browser-home">
      <BrowserAppIcon size={64} />
      <form
        className="browser-home-search"
        onSubmit={(e) => {
          e.preventDefault();
          const next = parseInput(words);
          if (next) onNavigate(next);
        }}
      >
        <SearchIcon size={17} />
        <input
          value={words}
          aria-label="検索の言葉または URL"
          placeholder="検索の言葉、URL、または v:/… のパスを入力"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => setWords(e.target.value)}
        />
        <Button variant="primary" type="submit" disabled={!words.trim()}>
          開く
        </Button>
      </form>

      {dataPending ? (
        <Spinner label="ブックマークを読み込んでいます" />
      ) : dataError ? (
        <div className="browser-home-empty">
          <p>{dataError}</p>
          <Button variant="primary" onClick={onRetry}>
            もう一度読み込む
          </Button>
        </div>
      ) : (
        <>
          {bookmarks.length ? (
            <section className="browser-home-section" aria-label="ブックマーク">
              <h2>ブックマーク</h2>
              <div className="browser-tiles">
                {bookmarks.map((bookmark) => (
                  <button
                    key={bookmark.url}
                    type="button"
                    className="browser-tile"
                    title={bookmark.url}
                    onClick={() => onNavigate({ kind: "page", url: bookmark.url })}
                  >
                    <LetterAvatar url={bookmark.url} size={40} />
                    <span className="ellipsis">{bookmark.title}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          {recent.length ? (
            <section className="browser-home-section" aria-label="最近見たページ">
              <h2>最近見たページ</h2>
              <div className="browser-recent">
                {recent.map((item) => (
                  <button
                    key={`${item.url}:${item.at}`}
                    type="button"
                    className="browser-recent-row"
                    onClick={() => onNavigate({ kind: "page", url: item.url })}
                  >
                    <LetterAvatar url={item.url} size={24} />
                    <span className="browser-panel-text">
                      <span className="ellipsis">{item.title}</span>
                      <small className="ellipsis">{item.url}</small>
                    </span>
                    <span className="browser-panel-time num">{timeLabel(item.at)}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          {!bookmarks.length && !recent.length ? (
            <p className="browser-home-empty">
              上の欄に言葉を入れると検索し、URL を入れるとそのページを開きます。
              ワークスペース内の HTML は v:/フォルダ/index.html のようなパスで開けます
              （スクリプトは実行しません）。
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function SearchView({
  query,
  onNavigate,
  onOpenNewTab,
}: {
  query: string;
  onNavigate: (entry: Entry) => void;
  onOpenNewTab: (entry: Entry) => void;
}) {
  const search = useQuery({
    queryKey: ["browser-search", query] as const,
    queryFn: () => call(api.browserSearch({ query })),
    staleTime: 5 * 60_000,
    retry: false,
  });

  if (search.isPending) return <Spinner label={`「${query}」を検索しています`} />;
  if (search.isError) {
    return (
      <div className="browser-search browser-search-empty">
        <p>{errorMessage(search.error)}</p>
        <Button variant="primary" onClick={() => void search.refetch()}>
          もう一度検索する
        </Button>
      </div>
    );
  }

  const { summary, results } = search.data;
  return (
    <div className="browser-search">
      <p className="browser-search-query">
        「{query}」の検索結果{results.length ? `（${results.length} 件）` : ""}
      </p>
      {summary ? <p className="browser-search-summary selectable">{summary}</p> : null}
      {results.length ? (
        <ul className="browser-results">
          {results.map((result) => (
            <li key={result.url} className="browser-result">
              <div className="browser-result-head">
                <LetterAvatar url={result.url} size={22} />
                <span className="browser-panel-text">
                  <span className="ellipsis">{result.source ?? hostnameOf(result.url)}</span>
                  <small className="ellipsis">{result.url}</small>
                </span>
                <a
                  className="btn btn-ghost btn-icon"
                  href={result.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`「${result.title}」を新しいタブで開く`}
                  data-tip="新しいタブで開く"
                >
                  <ExternalIcon size={15} />
                </a>
              </div>
              <button
                type="button"
                className="browser-result-title"
                onClick={(e) =>
                  e.metaKey || e.ctrlKey
                    ? onOpenNewTab({ kind: "page", url: result.url })
                    : onNavigate({ kind: "page", url: result.url })
                }
              >
                {result.title}
              </button>
              {result.snippet ? <p className="browser-result-snippet selectable">{result.snippet}</p> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="browser-search-empty">結果が見つかりませんでした。言葉を変えて検索してみてください。</p>
      )}
    </div>
  );
}
