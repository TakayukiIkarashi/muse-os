// Museチャット。履歴はサーバーに保存され、開き直しても続きから話せる。
// ファイル操作を頼むと Muse がワークスペースを操作し、結果を吹き出しの下に示す。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, call, errorMessage } from "../../api";
import { Button, IconButton, Spinner } from "../../ui/controls";
import { confirmDialog } from "../../ui/dialog";
import { CheckIcon, SendIcon, TrashIcon } from "../../ui/icons";
import { MarkdownView } from "../preview/MarkdownView";

type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  operations: string[];
  createdAt: number;
};
type History = { messages: Message[]; more: boolean };

const KEY = ["chat-history"] as const;
const DRAFT_KEY = "muse-os-chat-draft";
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const EXAMPLES = [
  "こんにちは。ワークスペースに何があるか見せて",
  "メモ.txt を作って、今日やることを書いて",
  "さっき作ったファイルを読んで、内容を要約して",
];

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

export function ChatApp() {
  const queryClient = useQueryClient();
  const history = useQuery({ queryKey: KEY, queryFn: () => call(api.getChatHistory({})) });
  const [draft, setDraft] = useState(() => {
    try {
      return localStorage.getItem(DRAFT_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const messages = history.data?.messages ?? [];

  useEffect(() => {
    try {
      if (draft) localStorage.setItem(DRAFT_KEY, draft);
      else localStorage.removeItem(DRAFT_KEY);
    } catch {
      // 下書きが保存できなくても入力は続けられる
    }
  }, [draft]);

  // 新しい発言と返答待ちの表示に合わせて一番下へ
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, pending, history.isSuccess]);

  // 送信したら背景の部屋の住人を仕事モードにし、返答が終わったら戻す。
  // 合図は画面全体の再取得を起こさない（task_start / task_end は
  // invalidateQueries しない）。サーバー側も同じ id で合図を持つので、
  // 画面を閉じても返答の終了で必ず消える。
  const signalRef = useRef<string | null>(null);
  const send = useMutation({
    mutationFn: (text: string) =>
      call(api.sendChatMessage({ text, timeZone, signalId: signalRef.current ?? undefined })),
    onMutate: (text) => {
      setPending(text);
      setFailure(null);
      const id = `chat${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      signalRef.current = id;
      void call(api.task_start({ id })).catch(() => undefined);
    },
    onSuccess: (sent) => {
      queryClient.setQueryData<History>(KEY, (old) => {
        const list = old?.messages ?? [];
        const known = new Set(list.map((m) => m.id));
        const added = [sent.user, sent.assistant].filter((m) => !known.has(m.id));
        return { messages: [...list, ...added], more: old?.more ?? false };
      });
    },
    onError: (error) => setFailure(errorMessage(error)),
    onSettled: () => {
      // 完了・失敗・中止のいずれでも仕事モードを終える
      const id = signalRef.current;
      signalRef.current = null;
      if (id) void call(api.task_end({ id })).catch(() => undefined);
      setPending(null);
      inputRef.current?.focus();
    },
  });

  const clear = useMutation({
    mutationFn: () => call(api.clearChatHistory({ confirm: true })),
    onSuccess: () => queryClient.setQueryData<History>(KEY, { messages: [], more: false }),
    onError: (error) => setFailure(errorMessage(error)),
  });

  function submit(text: string) {
    const trimmed = text.trim();
    if (!trimmed || send.isPending) return;
    setDraft("");
    send.mutate(trimmed);
  }

  async function loadOlder() {
    const first = messages[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    const el = scrollRef.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const older = await call(api.getChatHistory({ beforeId: first.id }));
      queryClient.setQueryData<History>(KEY, (old) => {
        const list = old?.messages ?? [];
        const known = new Set(list.map((m) => m.id));
        return { messages: [...older.messages.filter((m) => !known.has(m.id)), ...list], more: older.more };
      });
      // 読み込んだ分だけ位置をずらして、見ていた場所を保つ
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - before;
      });
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function askClear() {
    const ok = await confirmDialog({
      title: "会話履歴を消しますか",
      message: "これまでの会話をすべて消します。Muse は前の話を覚えていなくなります。ファイルは消えません。",
      confirmLabel: "履歴を消す",
      danger: true,
    });
    if (ok) clear.mutate();
  }

  return (
    <div className="chat">
      <div className="toolbar">
        <span className="chat-title">Muse</span>
        <span className="chat-subtitle">履歴を覚えています。ファイルの操作も頼めます。</span>
        <IconButton label="会話履歴を消す" onClick={() => void askClear()} disabled={!messages.length || clear.isPending}>
          <TrashIcon size={17} />
        </IconButton>
      </div>

      <div className="chat-scroll" ref={scrollRef}>
        {history.isPending ? (
          <Spinner label="履歴を読み込んでいます" />
        ) : history.isError ? (
          <div className="chat-empty">
            <p>{errorMessage(history.error)}</p>
            <Button variant="primary" onClick={() => void history.refetch()}>
              もう一度読み込む
            </Button>
          </div>
        ) : (
          <>
            {history.data?.more ? (
              <div className="chat-older">
                <Button onClick={() => void loadOlder()} disabled={loadingOlder}>
                  {loadingOlder ? "読み込んでいます…" : "以前の会話を読み込む"}
                </Button>
              </div>
            ) : null}
            {!messages.length && !pending ? (
              <div className="chat-empty">
                <p>こんにちは。何をお手伝いしましょうか。</p>
                <p className="chat-empty-note">
                  会話は保存され、次に開いたときも続きから話せます。Muse OS
                  内のファイルの作成・読み取り・整理も頼めます。
                </p>
                <div className="chat-examples">
                  {EXAMPLES.map((example) => (
                    <button key={example} type="button" onClick={() => submit(example)}>
                      {example}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {messages.map((message) => (
              <div key={message.id} className={`chat-row chat-${message.role}`}>
                <div className="chat-bubble">
                  {message.role === "assistant" ? (
                    <MarkdownView source={message.content} />
                  ) : (
                    <p className="chat-text selectable">{message.content}</p>
                  )}
                  {message.operations.length ? (
                    <ul className="chat-operations">
                      {message.operations.map((operation, i) => (
                        <li key={i}>
                          <CheckIcon size={13} />
                          <span>{operation}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                <span className="chat-time">{timeLabel(message.createdAt)}</span>
              </div>
            ))}
            {pending ? (
              <>
                <div className="chat-row chat-user">
                  <div className="chat-bubble">
                    <p className="chat-text selectable">{pending}</p>
                  </div>
                </div>
                <div className="chat-row chat-assistant">
                  <div className="chat-bubble chat-thinking" role="status">
                    <span className="spinner" aria-hidden="true" />
                    考えています…
                  </div>
                </div>
              </>
            ) : null}
          </>
        )}
      </div>

      {failure ? (
        <p className="chat-failure" role="alert">
          {failure}
        </p>
      ) : null}

      <form
        className="chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit(draft);
        }}
      >
        <textarea
          ref={inputRef}
          value={draft}
          rows={2}
          maxLength={8000}
          aria-label="Museへのメッセージ"
          placeholder="メッセージを入力（Ctrl+Enterで送信）"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              submit(draft);
            }
          }}
        />
        <Button variant="primary" type="submit" disabled={!draft.trim() || send.isPending} aria-label="送信">
          <SendIcon size={16} />
          送信
        </Button>
      </form>
    </div>
  );
}
