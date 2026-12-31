// ターミナル。命令の実行はサーバーの許可した一覧だけで、ここは入力と表示を受け持つ。
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CONFIG } from "../../../../server/src/config";
import { api, ApiError, call } from "../../api";
import { isFrontWindow, useFrontFocus } from "../../state/focus";
import { useMobile } from "../../state/media";
import { refreshFiles, useBoot } from "../../state/session";
import { setParams, setTitle, type Win } from "../../state/windows";
import { IconButton } from "../../ui/controls";
import { CloseIcon, PlusIcon } from "../../ui/icons";
import { openInEditor, openItem } from "../open";

const MAX_ENTRIES = 500;
const MAX_SESSIONS = 6;
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

type Chunk = { t: string; k?: "dir" | "err" };
type Entry = { key: number; prompt?: string; chunks: Chunk[] };
type Session = { id: number; cwd: string; entries: Entry[]; history: string[]; running: number };

let serial = 0;
const prompt = (cwd: string) => `${CONFIG.terminalUsername}@${CONFIG.assistantName}:${cwd}$`;
const newSession = (cwd: string, history: string[] = []): Session => ({
  id: ++serial,
  cwd,
  history,
  running: 0,
  entries: [{ key: ++serial, chunks: [{ t: "Muse OS terminal. Type 'help' for the list of commands.\n" }] }],
});

/** 複数の候補に共通する先頭 */
function commonPrefix(words: string[]): string {
  let prefix = words[0] ?? "";
  for (const word of words) {
    while (!word.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  return prefix;
}

/** 通信や実行の枠の失敗は、画面の言葉と同じく英語で出す */
const FAILURES: Record<string, string> = {
  NETWORK: "network error: could not reach the server; try again",
  RATE_LIMIT: "too many operations; wait a minute and try again",
  INTERNAL: "internal error; try again later",
  FORBIDDEN: "permission denied",
};
const failureText = (error: unknown) =>
  `${CONFIG.assistantName}: ${(error instanceof ApiError && FAILURES[error.code]) || "operation failed"}\n`;

/** 表やフォルダを変える命令。済んだら一覧を読み直す */
const CHANGING = new Set(["mkdir", "touch", "cp", "mv", "rm", "rmdir"]);

export function TerminalApp({ win }: { win: Win }) {
  const { data: boot } = useBoot();
  const mobile = useMobile();
  const saved = Array.isArray(win.params.sessions) ? (win.params.sessions as string[]) : ["v:/"];
  const [sessions, setSessions] = useState<Session[]>(() => saved.slice(0, MAX_SESSIONS).map((cwd) => newSession(cwd)));
  const [active, setActive] = useState(() => sessions[0]!.id);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [announcement, setAnnouncement] = useState("");
  const [lineError, setLineError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const shared = useRef<string[]>([]);
  const recall = useRef(-1);
  // 同じ画面の命令は順に送る（cd の結果を次の命令が使う）
  const queues = useRef(new Map<number, Promise<void>>());
  const current = useRef(new Map<number, string>(sessions.map((s) => [s.id, s.cwd])));
  // Ctrl+C のたびに増やす。前の番号で積んだ命令は流さず、結果も出さない
  const epochs = useRef(new Map<number, number>());
  const root = useRef<HTMLDivElement>(null);
  const caret = useRef<number | null>(null);

  const session = sessions.find((s) => s.id === active) ?? sessions[0]!;
  const draft = drafts[session.id] ?? "";
  const setDraft = (value: string) => setDrafts((d) => ({ ...d, [session.id]: value }));
  const update = (id: number, change: (s: Session) => Session) =>
    setSessions((list) => list.map((s) => (s.id === id ? change(s) : s)));
  const push = (id: number, entry: Omit<Entry, "key">) => {
    const key = ++serial;
    update(id, (s) => ({ ...s, entries: [...s.entries, { key, ...entry }].slice(-MAX_ENTRIES) }));
  };

  useEffect(() => {
    let alive = true;
    void call(api.runCommand({ line: "", cwd: "v:/", timeZone, load: true }))
      .then((r) => {
        if (!alive) return;
        shared.current = r.history ?? [];
        setSessions((list) => list.map((s) => ({ ...s, history: [...shared.current, ...s.history] })));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const cwds = sessions.map((s) => s.cwd).join("\n");
  useEffect(() => {
    setParams(win.id, { sessions: cwds.split("\n") });
    setTitle(win.id, "ターミナル");
  }, [win.id, cwds]);

  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [session.entries, session.id]);

  // 開いたときと画面を切り替えたときは入力欄へ。指の画面では、勝手にキーボードを出さない
  const focusInput = () => input.current?.focus({ preventScroll: true });
  useEffect(() => {
    if (!mobile && isFrontWindow(win.id)) focusInput();
  }, [mobile, session.id]);
  useFrontFocus(win.id, root, focusInput, !mobile);

  // 行の途中を補完したあとは、入れた言葉の後ろにカーソルを置く
  useLayoutEffect(() => {
    if (caret.current === null) return;
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [draft]);

  function run(line: string) {
    const id = session.id;
    const history = line.trim() ? [...session.history, line.trim()].slice(-CONFIG.maxTerminalHistory) : session.history;
    recall.current = -1;
    update(id, (s) => ({ ...s, history, running: s.running + 1 }));
    setDraft("");
    const epoch = epochs.current.get(id) ?? 0;
    const interrupted = () => (epochs.current.get(id) ?? 0) !== epoch;
    const task = async () => {
      if (interrupted()) return;
      const cwd = current.current.get(id) ?? "v:/";
      push(id, { prompt: prompt(cwd), chunks: [{ t: line }] });
      if (line.trim()) {
        setLineError("");
        try {
          const reply = await call(api.runCommand({ line, cwd, history, timeZone }));
          current.current.set(id, reply.cwd);
          update(id, (s) => ({ ...s, cwd: reply.cwd }));
          if (CHANGING.has(line.trim().split(/\s+/)[0]!)) void refreshFiles();
          if (interrupted()) return;
          if (reply.clear) update(id, (s) => ({ ...s, entries: [] }));
          if (reply.output.length) {
            push(id, { chunks: reply.output });
            setAnnouncement(reply.output.map((c) => c.t).join("").slice(0, 300));
          }
          if (reply.open) {
            if (reply.open.editor) openInEditor(reply.open.item.id);
            else openItem(reply.open.item);
          }
        } catch (error) {
          push(id, { chunks: [{ t: failureText(error), k: "err" }] });
        }
      } else {
        setLineError("Empty command: nothing to run.");
      }
    };
    const next = (queues.current.get(id) ?? Promise.resolve()).then(task).finally(() => {
      update(id, (s) => ({ ...s, running: s.running - 1 }));
    });
    queues.current.set(id, next);
  }

  async function completeWord() {
    const id = session.id;
    const at = input.current?.selectionStart ?? draft.length;
    const head = draft.slice(0, at);
    try {
      const reply = await call(api.runCommand({ line: head, cwd: session.cwd, timeZone, complete: true }));
      const found = reply.completion;
      if (!found?.words.length) return;
      const word = found.words.length === 1 ? found.words[0]! : commonPrefix(found.words);
      if (word.length > head.length - found.start) {
        let rest = draft.slice(at);
        // 閉じの引用符が先にあれば、重ねない
        const quote = /(["']) $/.exec(word)?.[1];
        if (quote && rest.startsWith(quote)) rest = rest.slice(1);
        caret.current = found.start + word.length;
        setDraft(head.slice(0, found.start) + word + rest);
      }
      else if (found.words.length > 1) {
        push(id, { prompt: prompt(session.cwd), chunks: [{ t: draft }] });
        push(id, { chunks: [{ t: `${found.words.map((w) => w.trimEnd()).join("  ")}\n` }] });
      }
    } catch (error) {
      push(id, { chunks: [{ t: failureText(error), k: "err" }] });
    }
  }

  function walkHistory(step: 1 | -1) {
    const { history } = session;
    const at = Math.min(history.length - 1, Math.max(-1, recall.current + step));
    recall.current = at;
    setDraft(at < 0 ? "" : history[history.length - 1 - at]!);
  }

  function interrupt() {
    push(session.id, { prompt: prompt(session.cwd), chunks: [{ t: `${draft}^C` }] });
    if (session.running) {
      epochs.current.set(session.id, (epochs.current.get(session.id) ?? 0) + 1);
      push(session.id, { chunks: [{ t: "(a command already sent may still finish)\n" }] });
    }
    recall.current = -1;
    setDraft("");
  }

  function clearScreen() {
    update(session.id, (s) => ({ ...s, entries: [] }));
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    const field = event.currentTarget;
    if (event.key === "Enter") run(draft);
    else if (event.key === "ArrowUp") walkHistory(1);
    else if (event.key === "ArrowDown") walkHistory(-1);
    else if (event.key === "Tab" && !event.shiftKey && draft.trim()) void completeWord();
    else if (event.ctrlKey && key === "l") clearScreen();
    else if (event.ctrlKey && key === "c" && field.selectionStart === field.selectionEnd) interrupt();
    else return;
    event.preventDefault();
  }

  function addSession() {
    if (sessions.length >= MAX_SESSIONS) return;
    const next = newSession(session.cwd, shared.current);
    current.current.set(next.id, next.cwd);
    setSessions((list) => [...list, next]);
    setActive(next.id);
  }

  function closeSession(id: number) {
    const rest = sessions.filter((s) => s.id !== id);
    if (!rest.length) return;
    setSessions(rest);
    if (id === active) setActive(rest[rest.length - 1]!.id);
  }

  const chips = boot?.preferences.terminalChips ?? [];
  return (
    <div ref={root} className="terminal" style={{ fontSize: `${boot?.preferences.terminalFontSize ?? 14}px` }}>
      <div className="terminal-tabs" role="tablist" aria-label="ターミナルの画面">
        {sessions.map((s, index) => (
          <span key={s.id} className="terminal-tab">
            <button type="button" role="tab" aria-selected={s.id === session.id} onClick={() => setActive(s.id)}>
              {index + 1}: {s.cwd}
            </button>
            {sessions.length > 1 ? (
              <button type="button" aria-label={`画面 ${index + 1} を閉じる`} onClick={() => closeSession(s.id)}>
                <CloseIcon size={12} />
              </button>
            ) : null}
          </span>
        ))}
        <IconButton label="画面を追加" disabled={sessions.length >= MAX_SESSIONS} onClick={addSession}>
          <PlusIcon size={15} />
        </IconButton>
      </div>

      <div
        ref={output}
        className="terminal-output"
        onClick={() => {
          // 文字を選んでいるときは、入力欄へ移らない
          if (!mobile && !getSelection()?.toString()) input.current?.focus({ preventScroll: true });
        }}
      >
        {session.entries.map((entry) => (
          <pre key={entry.key}>
            {entry.prompt ? <span className="terminal-prompt">{entry.prompt} </span> : null}
            {entry.chunks.map((c, i) => (
              <span key={i} className={c.k ? `terminal-${c.k}` : undefined}>
                {c.t}
              </span>
            ))}
          </pre>
        ))}
        <label className="terminal-line">
          <span className="terminal-prompt">{prompt(session.cwd)}</span>
          <input
            maxLength={4000}
            ref={input}
            type="text"
            value={draft}
            aria-label="命令を入力"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="send"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
          />
          {session.running ? <span className="spinner" role="status" aria-label="実行中" /> : null}
        </label>
        {lineError ? (
          <pre className="terminal-err" role="status">
            {lineError}
          </pre>
        ) : null}
      </div>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>

      {chips.length ? (
        <div className="terminal-chips" aria-label="よく使う命令">
          {chips.map((chip) => (
            <button
              key={chip}
              type="button"
              // 開いているキーボードは閉じない
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                run(chip);
                if (!mobile) focusInput();
              }}
            >
              {chip}
            </button>
          ))}
        </div>
      ) : null}
      {mobile ? (
        // 指のキーボードに無いキー。押してもキーボードは閉じない
        <div className="terminal-keys" onPointerDown={(e) => e.preventDefault()}>
          <button type="button" onClick={() => void completeWord()}>
            Tab
          </button>
          <button type="button" aria-label="前の命令" onClick={() => walkHistory(1)}>
            ↑
          </button>
          <button type="button" aria-label="次の命令" onClick={() => walkHistory(-1)}>
            ↓
          </button>
          <button type="button" onClick={interrupt}>
            Ctrl+C
          </button>
          <button type="button" onClick={() => setDraft(`${draft}/`)}>
            /
          </button>
          <button type="button" onClick={clearScreen}>
            clear
          </button>
        </div>
      ) : null}
    </div>
  );
}
