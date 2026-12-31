// 確認の窓。閉じると前の位置へフォーカスを戻す。狭い画面では下から出る。
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { createStore, useStore } from "../state/store";
import { Button, Checkbox } from "./controls";

type Entry = { key: number; render: () => ReactNode };
const dialogs = createStore<Entry[]>([]);
let serial = 0;

/** 窓を出す。close を呼ぶと閉じ、その値が返る */
export function showDialog<T>(render: (close: (value: T) => void) => ReactNode): Promise<T> {
  return new Promise((resolve) => {
    const key = ++serial;
    const returnTo = document.activeElement as HTMLElement | null;
    const close = (value: T) => {
      dialogs.set((list) => list.filter((d) => d.key !== key));
      resolve(value);
      requestAnimationFrame(() => returnTo?.isConnected && returnTo.focus({ preventScroll: true }));
    };
    dialogs.set((list) => [...list, { key, render: () => render(close) }]);
  });
}

export function DialogHost() {
  const list = useStore(dialogs);
  return list.map((d) => <div key={d.key}>{d.render()}</div>);
}

export function Dialog(props: { title: string; onCancel: () => void; children: ReactNode; actions: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current!;
    (el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>("button, input") ?? el).focus();
  }, []);

  function onKeyDown(event: React.KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      props.onCancel();
    }
    if (event.key !== "Tab") return;
    const focusable = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input, [tabindex="0"]')];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return (
    <div className="dialog-layer" onPointerDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div ref={ref} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id={titleId}>{props.title}</h2>
        <div className="dialog-body">{props.children}</div>
        <div className="dialog-actions">{props.actions}</div>
      </div>
    </div>
  );
}

export function confirmDialog(options: { title: string; message: string; confirmLabel: string; danger?: boolean }) {
  return showDialog<boolean>((close) => (
    <Dialog
      title={options.title}
      onCancel={() => close(false)}
      actions={
        <>
          <Button data-autofocus onClick={() => close(false)}>
            やめる
          </Button>
          <Button variant={options.danger ? "danger" : "primary"} onClick={() => close(true)}>
            {options.confirmLabel}
          </Button>
        </>
      }
    >
      <p>{options.message}</p>
    </Dialog>
  ));
}

export type ConflictAnswer = { choice: "keepBoth" | "replace" | "cancel"; applyAll: boolean };

function ConflictDialog(props: {
  name: string;
  replaceable: boolean;
  folder: boolean;
  more: boolean;
  close: (a: ConflictAnswer | null) => void;
}) {
  const [applyAll, setApplyAll] = useState(false);
  const answer = (choice: ConflictAnswer["choice"]) => props.close({ choice, applyAll });
  return (
    <Dialog
      title="同じ名前の項目があります"
      onCancel={() => props.close(null)}
      actions={
        <>
          <Button onClick={() => answer("cancel")}>やめる</Button>
          {props.replaceable ? <Button onClick={() => answer("replace")}>置き換え</Button> : null}
          <Button variant="primary" data-autofocus onClick={() => answer("keepBoth")}>
            両方残す
          </Button>
        </>
      }
    >
      <p className="break-name">「{props.name}」はこの場所にすでにあります。</p>
      {props.replaceable && props.folder ? <p>「置き換え」を選ぶと、今ある方はゴミ箱へ移します。</p> : null}
      {props.more ? (
        <Checkbox checked={applyAll} onChange={setApplyAll}>
          すべてに適用
        </Checkbox>
      ) : null}
    </Dialog>
  );
}

/** 窓を閉じただけ（null）は、操作全体の取りやめ */
export function askConflict(name: string, replaceable: boolean, folder: boolean, more: boolean) {
  return showDialog<ConflictAnswer | null>((close) => (
    <ConflictDialog name={name} replaceable={replaceable} folder={folder} more={more} close={close} />
  ));
}
