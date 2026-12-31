// エディター。窓 1 つに複数のファイルをタブで開く。保存は版を確かめてから。
import { useQueries } from "@tanstack/react-query";
import { type MutableRefObject, useEffect, useRef, useState } from "react";
import { CONFIG } from "../../../../server/src/config";
import { api, ApiError, call, errorMessage } from "../../api";
import { textLimitMessage } from "../../lib/textLimit";
import { isFrontWindow, useFrontFocus } from "../../state/focus";
import { useMedia } from "../../state/media";
import { refreshFiles, useBoot } from "../../state/session";
import { closeWindow, registerCloseGuard, setParams, setTitle, type Win } from "../../state/windows";
import { Button, IconButton, Spinner } from "../../ui/controls";
import { confirmDialog, Dialog, showDialog } from "../../ui/dialog";
import { CloseIcon } from "../../ui/icons";
import { toast } from "../../ui/toast";

type Api = typeof import("./monaco");

/** 開いているファイル。本文の正は monaco のモデルが持つ */
type Doc = {
  id: string;
  name: string;
  path: string;
  version: number;
  /** 先頭の BOM。表示には出さず、保存のときに戻す */
  bom: string;
  text: string | null;
  error: string | null;
  /** 改行の種類が混ざっている（エディターは片方にそろえて保存する） */
  mixedEol?: boolean;
};

type Model = ReturnType<Api["monaco"]["editor"]["createModel"]>;
type Held = { model: Model; saved: number; view: unknown };

let loading: Promise<Api> | null = null;
function loadMonaco(): Promise<Api> {
  loading ??= import("./monaco").catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

function fromSource(source: string) {
  const bom = /^\uFEFF*/.exec(source)![0];
  return { bom, text: source.slice(bom.length) };
}

async function readDoc(id: string): Promise<Doc> {
  const data = await call(api.getFileBytes({ id }));
  if (data.item.size > CONFIG.maxTextEditBytes) {
    throw new ApiError("TOO_LARGE", "2 MiB を超えるため、編集できません。プレビューで先頭を確認できます。");
  }
  if (data.text === null) throw new ApiError("NOT_TEXT", "UTF-8 の文字として読めないため、編集できません。");
  const { name, path, version } = data.item;
  const mixedEol = [/\r\n/, /(^|[^\r])\n/, /\r(?!\n)/].filter((kind) => kind.test(data.text!)).length > 1;
  return { id: data.item.id, name, path, version, error: null, mixedEol, ...fromSource(data.text) };
}

type CloseChoice = "save" | "discard" | null;

function askClose(names: string[]) {
  return showDialog<CloseChoice>((close) => (
    <Dialog
      title="保存していない変更があります"
      onCancel={() => close(null)}
      actions={
        <>
          <Button variant="danger" onClick={() => close("discard")}>
            破棄
          </Button>
          <Button onClick={() => close(null)}>キャンセル</Button>
          <Button variant="primary" data-autofocus onClick={() => close("save")}>
            保存
          </Button>
        </>
      }
    >
      <p className="break-name">{names.join("、")}</p>
    </Dialog>
  ));
}

function askGone(name: string) {
  return showDialog<boolean>((close) => (
    <Dialog
      title="ファイルが見つかりません"
      onCancel={() => close(false)}
      actions={
        <>
          <Button onClick={() => close(false)}>キャンセル</Button>
          <Button variant="primary" data-autofocus onClick={() => close(true)}>
            別名で保存
          </Button>
        </>
      }
    >
      <p className="break-name">「{name}」は、削除されたかゴミ箱へ移されています。「別名で保存」で、この画面の内容を残せます。</p>
    </Dialog>
  ));
}

type ConflictChoice = "reload" | "copy" | "overwrite" | null;

function askVersion(name: string) {
  return showDialog<ConflictChoice>((close) => (
    <Dialog
      title="ほかの場所で変更されています"
      onCancel={() => close(null)}
      actions={
        <>
          <Button variant="danger" onClick={() => close("overwrite")}>
            上書き
          </Button>
          <Button onClick={() => close("reload")}>読み直す</Button>
          <Button variant="primary" data-autofocus onClick={() => close("copy")}>
            別名で保存
          </Button>
        </>
      }
    >
      <p className="break-name">「{name}」は、開いたあとに別の版が保存されました。</p>
      <p>「読み直す」を選ぶと、この画面の変更は失われます。</p>
    </Dialog>
  ));
}

type EditorActions = {
  save: () => Promise<boolean>;
  close: (force: boolean) => Promise<void>;
  saveAndClose: () => Promise<void>;
};

export function EditorApp({ win }: { win: Win }) {
  const { data: boot } = useBoot();
  const prefs = boot?.preferences;
  const systemDark = useMedia("(prefers-color-scheme: dark)");
  const dark = prefs?.theme === "dark" || (prefs?.theme === "auto" && systemDark);

  const [monacoApi, setApi] = useState<Api | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [dirty, setDirty] = useState<ReadonlySet<string>>(new Set());
  const [cursor, setCursor] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const vimStatus = useRef<HTMLSpanElement>(null);
  const editor = useRef<ReturnType<Api["monaco"]["editor"]["create"]> | null>(null);
  const held = useRef(new Map<string, Held>());
  const shown = useRef<string | null>(null);
  // 命令（保存・閉じる）から、いちばん新しい状態を読む
  const latest = useRef({ docs, active, dirty });
  latest.current = { docs, active, dirty };
  const actions = useRef<EditorActions | null>(null);
  const opening = useRef(new Set<string>());
  // 保存は文書ごとに 1 本。流している間の保存の要求は、済んだあとの 1 回にまとめる
  const running = useRef(new Map<string, Promise<boolean>>());
  const waiting = useRef(new Map<string, Promise<boolean>>());
  const [attempt, setAttempt] = useState(0);
  const root = useRef<HTMLDivElement>(null);

  const doc = docs.find((d) => d.id === active) ?? null;

  function load() {
    setFailure(null);
    // 読み込み済みでも、エディターを作り直せるようにする
    setAttempt((n) => n + 1);
    loadMonaco().then(setApi, (error) => setFailure(`エディターを読み込めませんでした。${errorMessage(error)}`));
  }
  useEffect(load, []);

  function open(id: string, front = true) {
    if (front) setActive(id);
    if (latest.current.docs.some((d) => d.id === id) || opening.current.has(id)) return;
    opening.current.add(id);
    const blank: Doc = { id, name: "読み込み中", path: "", version: 0, bom: "", text: null, error: null };
    setDocs((list) => [...list.filter((d) => d.id !== id), blank]);
    readDoc(id).then(
      (read) => {
        opening.current.delete(id);
        setDocs((list) => list.map((d) => (d.id === id ? read : d)));
      },
      (error) => {
        opening.current.delete(id);
        setDocs((list) => list.map((d) => (d.id === id ? { ...d, name: "開けません", error: errorMessage(error) } : d)));
      },
    );
  }

  // 配置の復元で、前に開いていたタブを読み直す
  useEffect(() => {
    const tabs = Array.isArray(win.params.tabs) ? (win.params.tabs as string[]) : [];
    for (const id of tabs) open(id, false);
    const want = typeof win.params.activeTab === "string" ? win.params.activeTab : tabs[0];
    if (want && typeof win.params.openId !== "string") setActive(want);
  }, []);

  // 名前の変更や移動のあとは、タブの名前とパスを読み直す（版は、ここでは変えない）
  const infos = useQueries({
    queries: docs
      .filter((d) => d.text !== null)
      .map((d) => ({ queryKey: ["item", d.id], queryFn: () => call(api.readFile({ id: d.id })) })),
  });
  const moved = infos.flatMap((q) => (q.data ? [`${q.data.item.id}\n${q.data.item.name}\n${q.data.item.path}`] : [])).join("\0");
  useEffect(() => {
    const found = new Map(infos.flatMap((q) => (q.data ? [[q.data.item.id, q.data.item] as const] : [])));
    setDocs((list) => {
      let changed = false;
      const next = list.map((d) => {
        const item = found.get(d.id);
        if (!item || d.text === null || (item.name === d.name && item.path === d.path)) return d;
        changed = true;
        return { ...d, name: item.name, path: item.path };
      });
      return changed ? next : list;
    });
  }, [moved]);

  const openId = typeof win.params.openId === "string" ? win.params.openId : null;
  useEffect(() => {
    if (!openId) return;
    open(openId);
    setParams(win.id, { openId: null });
  }, [win.id, openId]);

  const tabs = docs.map((d) => d.id).join(" ");
  useEffect(() => {
    if (tabs) setParams(win.id, { tabs: tabs.split(" "), activeTab: active });
  }, [win.id, tabs, active]);

  useEffect(() => {
    setTitle(win.id, doc ? `${doc.name}${dirty.has(doc.id) ? " ●" : ""}` : "エディター");
  }, [win.id, doc, dirty]);

  // エディターは 1 度だけ作り、タブはモデルの差し替えで切り替える
  useEffect(() => {
    if (!monacoApi || !host.current) return;
    const { monaco } = monacoApi;
    let instance: NonNullable<typeof editor.current>;
    try {
      instance = monaco.editor.create(host.current, {
        model: null,
        automaticLayout: true,
        fontFamily: "'Geist Mono Variable', ui-monospace, Menlo, monospace",
        links: false,
        occurrencesHighlight: "off",
        unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
        contextmenu: false,
        quickSuggestions: false,
        wordBasedSuggestions: "off",
        scrollBeyondLastLine: false,
      });
    } catch (error) {
      setFailure(`エディターを始められませんでした。${errorMessage(error)}`);
      return;
    }
    editor.current = instance;
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void actions.current?.save());
    const moved = instance.onDidChangeCursorPosition((e: { position: { lineNumber: number; column: number } }) =>
      setCursor(`${e.position.lineNumber} 行 ${e.position.column} 列`),
    );
    void document.fonts.ready.then(() => monaco.editor.remeasureFonts());
    return () => {
      moved.dispose();
      instance.dispose();
      editor.current = null;
      shown.current = null;
      for (const entry of held.current.values()) entry.model.dispose();
      held.current.clear();
    };
  }, [monacoApi, attempt]);

  useFrontFocus(win.id, root, () => editor.current?.focus(), !matchMedia("(pointer: coarse)").matches);

  // 中身とエディターは、どちらが先に届いてもよい
  useEffect(() => {
    const instance = editor.current;
    if (!monacoApi || !instance) return;
    if (shown.current && shown.current !== active) {
      const before = held.current.get(shown.current);
      if (before) before.view = instance.saveViewState();
    }
    if (!doc || doc.text === null || doc.error) {
      instance.setModel(null);
      shown.current = null;
      return;
    }
    let entry = held.current.get(doc.id);
    if (!entry) {
      const model = monacoApi.monaco.editor.createModel(doc.text, monacoApi.languageFor(doc.name));
      entry = { model, saved: model.getAlternativeVersionId(), view: null };
      held.current.set(doc.id, entry);
      const id = doc.id;
      model.onDidChangeContent(() => mark(id, model.getAlternativeVersionId() !== held.current.get(id)?.saved));
    }
    if (shown.current !== doc.id) {
      instance.setModel(entry.model);
      if (entry.view) instance.restoreViewState(entry.view as never);
      shown.current = doc.id;
      // 後ろの窓は、読み込みが終わっても前に出ない
      if (!matchMedia("(pointer: coarse)").matches && isFrontWindow(win.id)) instance.focus();
    }
  }, [monacoApi, doc, active, attempt]);

  useEffect(() => {
    if (!monacoApi || !editor.current) return;
    monacoApi.monaco.editor.setTheme(dark ? "muse-dark" : "muse-light");
    editor.current.updateOptions({
      wordWrap: prefs?.editorWordWrap ? "on" : "off",
      minimap: { enabled: prefs?.editorMinimap ?? true },
      fontSize: Math.round(13 * (prefs?.fontScale ?? 1)),
    });
  }, [monacoApi, dark, prefs?.editorWordWrap, prefs?.editorMinimap, prefs?.fontScale, attempt]);

  useEffect(() => {
    for (const entry of held.current.values()) {
      entry.model.updateOptions({ tabSize: prefs?.editorTabSize ?? 2, insertSpaces: true });
    }
  }, [monacoApi, doc, active, attempt, prefs?.editorTabSize]);

  // 名前の変更で拡張子が変わったら、色分けも変える
  useEffect(() => {
    if (!monacoApi) return;
    for (const d of docs) {
      const entry = held.current.get(d.id);
      if (entry) monacoApi.monaco.editor.setModelLanguage(entry.model, monacoApi.languageFor(d.name));
    }
  }, [monacoApi, docs]);

  const vim = prefs?.editorVimMode ?? true;
  useEffect(() => {
    if (!monacoApi || !editor.current || !vim) return;
    const { VimMode } = monacoApi;
    const mode = monacoApi.initVimMode(editor.current, vimStatus.current!);
    VimMode.commands.save = () => void actions.current?.save();
    VimMode.Vim.defineEx("quit", "q", (_: unknown, p: { argString?: string }) =>
      void actions.current?.close(p.argString?.trim() === "!"),
    );
    VimMode.Vim.defineEx("wq", "wq", () => void actions.current?.saveAndClose());
    VimMode.Vim.defineEx("!", "!", () => toast("エディターからは、命令を実行できません。", "error"));
    return () => {
      // 片付けの中で monaco-vim がエディターへ焦点を移すと、操作中の窓（設定）が後ろに回るので、移させない
      const { statusBar } = mode as { statusBar?: { editor: unknown } };
      if (statusBar) statusBar.editor = null;
      mode.dispose();
    };
  }, [monacoApi, vim, attempt]);

  function mark(id: string, value: boolean) {
    setDirty((set) => {
      if (set.has(id) === value) return set;
      const next = new Set(set);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function drop(id: string) {
    const entry = held.current.get(id);
    if (shown.current === id) {
      editor.current?.setModel(null);
      shown.current = null;
    }
    entry?.model.dispose();
    held.current.delete(id);
    mark(id, false);
    const rest = latest.current.docs.filter((d) => d.id !== id);
    latest.current = { ...latest.current, docs: rest };
    setDocs(rest);
    if (latest.current.active === id) setActive(rest[rest.length - 1]?.id ?? null);
    if (!rest.length) setParams(win.id, { tabs: [], activeTab: null });
  }

  /** ほかの版を読み直して、本文を入れ替える */
  async function reload(id: string) {
    const read = await readDoc(id);
    const entry = held.current.get(id);
    if (entry) {
      entry.model.setValue(read.text!);
      entry.saved = entry.model.getAlternativeVersionId();
    }
    mark(id, false);
    setDocs((list) => list.map((d) => (d.id === id ? read : d)));
  }

  /** 保存できたら true。同じ文書の保存が流れていれば、済んだあとに最新の版で 1 回だけ流す */
  function save(id = latest.current.active): Promise<boolean> {
    if (!id) return Promise.resolve(false);
    const queued = waiting.current.get(id);
    if (queued) return queued;
    const before = running.current.get(id);
    if (before) {
      const next = before.then((ok) => {
        waiting.current.delete(id);
        if (!ok) return false;
        const entry = held.current.get(id);
        // 先の保存に全部入っていれば、流し直さない
        return entry && entry.model.getAlternativeVersionId() !== entry.saved ? save(id) : true;
      });
      waiting.current.set(id, next);
      return next;
    }
    const job = write(id).finally(() => running.current.delete(id));
    running.current.set(id, job);
    return job;
  }

  async function write(id: string): Promise<boolean> {
    const target = latest.current.docs.find((d) => d.id === id);
    const entry = held.current.get(id);
    if (!target || !entry) return false;
    let baseVersion = target.version;
    let asCopy = false;
    for (;;) {
      const version = entry.model.getAlternativeVersionId();
      const text = target.bom + entry.model.getValue();
      const tooLarge = textLimitMessage(text);
      if (tooLarge) {
        toast(tooLarge, "error");
        return false;
      }
      try {
        const saved = await call(api.saveText({ id: target.id, text, baseVersion, asCopy, name: target.name }));
        void refreshFiles();
        if (asCopy) {
          toast(`${saved.path} に保存しました。`);
          drop(target.id);
          open(saved.id);
          return true;
        }
        entry.saved = version;
        mark(target.id, entry.model.getAlternativeVersionId() !== version);
        const bumped = (list: Doc[]) =>
          list.map((d) => (d.id === target.id ? { ...d, version: saved.version, mixedEol: false } : d));
        latest.current = { ...latest.current, docs: bumped(latest.current.docs) };
        setDocs(bumped);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === "NOT_FOUND" && !asCopy) {
          if (!(await askGone(target.name))) return false;
          asCopy = true;
          continue;
        }
        if (!(error instanceof ApiError) || error.code !== "VERSION_CONFLICT") {
          toast(errorMessage(error), "error");
          return false;
        }
        const choice = await askVersion(target.name);
        if (!choice) return false;
        try {
          if (choice === "reload") {
            await reload(target.id);
            return false;
          }
          if (choice === "copy") asCopy = true;
          else {
            const ok = await confirmDialog({
              title: "上書き",
              message: `ほかの場所で保存された内容を消して、「${target.name}」をこの画面の内容にします。`,
              confirmLabel: "上書き",
              danger: true,
            });
            if (!ok) return false;
            baseVersion = (await call(api.readFile({ id: target.id }))).item.version;
          }
        } catch (again) {
          toast(errorMessage(again), "error");
          return false;
        }
      }
    }
  }

  async function closeTab(id: string, force = false) {
    const target = latest.current.docs.find((d) => d.id === id);
    if (!target) return;
    if (!force && latest.current.dirty.has(id)) {
      const choice = await askClose([target.name]);
      if (!choice) return;
      if (choice === "save" && !(await save(id))) return;
    }
    drop(id);
  }

  actions.current = {
    save: () => save(),
    close: async (force) => {
      const id = latest.current.active;
      if (!id) return;
      await closeTab(id, force);
      // 最後のタブを閉じたら、窓も閉じる
      if (!latest.current.docs.length) void closeWindow(win.id);
    },
    saveAndClose: async () => {
      const id = latest.current.active;
      if (!id || !(await save(id))) return;
      // 保存の間にタブを移っても、保存したタブを閉じる。別名で保存したときは、置き換わった前のタブを閉じる
      if (!latest.current.docs.some((d) => d.id === id)) return actions.current!.close(true);
      await closeTab(id, true);
      if (!latest.current.docs.length) void closeWindow(win.id);
    },
  };

  useGuards(win.id, latest, save);

  return (
    <div ref={root} className="editor">
      <div className="editor-tabs" role="tablist" aria-label="開いているファイル">
        {docs.map((d) => (
          <span key={d.id} className="editor-tab">
            <button type="button" role="tab" aria-selected={d.id === active} title={d.path} onClick={() => setActive(d.id)}>
              <span className="ellipsis">{d.name}</span>
              {dirty.has(d.id) ? <span aria-label="未保存">●</span> : null}
            </button>
            <IconButton label={`${d.name} を閉じる`} onClick={() => void closeTab(d.id)}>
              <CloseIcon size={12} />
            </IconButton>
          </span>
        ))}
      </div>

      {doc?.mixedEol ? (
        <p className="notice">このファイルは改行の種類が混ざっています。保存すると、どちらか一方にそろいます。</p>
      ) : null}

      <div className="editor-body">
        <div ref={host} className="editor-host" hidden={!doc || doc.text === null || !!doc.error || !!failure} />
        {failure ? (
          <div className="empty">
            <p>{failure}</p>
            <Button onClick={load}>もう一度読み込む</Button>
          </div>
        ) : !doc ? (
          <p className="empty">「ファイル」でテキストを開くと、ここで編集できます。</p>
        ) : doc.error ? (
          <p className="empty">{doc.error}</p>
        ) : !monacoApi || doc.text === null ? (
          <Spinner />
        ) : null}
      </div>

      <footer className="editor-status">
        <span ref={vimStatus} className="editor-vim" hidden={!vim} />
        <span className="ellipsis">{doc?.path}</span>
        <span className="num">{doc && doc.text !== null ? cursor : ""}</span>
        <Button variant="primary" disabled={!doc || !dirty.has(doc.id)} onClick={() => void save()}>
          保存
        </Button>
      </footer>
    </div>
  );
}

/** 窓を閉じるときと、ページを離れるときの確認 */
function useGuards(
  winId: string,
  latest: MutableRefObject<{ docs: Doc[]; dirty: ReadonlySet<string> }>,
  save: (id: string) => Promise<boolean>,
) {
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const remove = registerCloseGuard(winId, async () => {
      const unsaved = latest.current.docs.filter((d) => latest.current.dirty.has(d.id));
      if (!unsaved.length) return true;
      const choice = await askClose(unsaved.map((d) => d.name));
      if (choice === "discard") return true;
      if (choice !== "save") return false;
      for (const d of unsaved) if (!(await saveRef.current(d.id))) return false;
      return true;
    });
    const leave = (event: BeforeUnloadEvent) => {
      if (latest.current.dirty.size) event.preventDefault();
    };
    addEventListener("beforeunload", leave);
    return () => {
      remove();
      removeEventListener("beforeunload", leave);
    };
  }, [winId, latest]);
}
