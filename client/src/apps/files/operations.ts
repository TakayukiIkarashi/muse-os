// ファイル画面の変更の操作。同じ名前があるときは、持ち主に聞いてからやり直す。
import { api, ApiError, call, type Conflict, errorMessage, type ItemInfo } from "../../api";
import { refreshFiles } from "../../state/session";
import { transferStore } from "../../state/transfer";
import { askConflict, type ConflictAnswer, confirmDialog } from "../../ui/dialog";
import { toast } from "../../ui/toast";

type Choice = ConflictAnswer["choice"];
type Decision = { id: string; choice: Choice };

/** 同じ名前の確認を返す操作を、答えをそろえてやり直す。やめたら null */
async function withDecisions<T>(run: (decisions: Decision[]) => Promise<T>): Promise<T | null> {
  const decisions = new Map<string, Choice>();
  let all: { choice: Choice; folder: boolean } | null = null;
  for (;;) {
    try {
      const result = await run([...decisions].map(([id, choice]) => ({ id, choice })));
      await refreshFiles();
      return result;
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== "CONFLICT") {
        toast(errorMessage(error), "error");
        return null;
      }
      for (const [index, clash] of error.conflicts.entries()) {
        let choice = reuse(all, clash);
        if (!choice) {
          const answer = await askConflict(clash.name, clash.replaceable, clash.folder, error.conflicts.length - index > 1);
          if (!answer) return null;
          choice = answer.choice;
          if (answer.applyAll) all = { choice, folder: clash.folder };
        }
        decisions.set(clash.id, choice);
      }
    }
  }
}

/** 「すべてに適用」の答え。ファイルの置き換えの答えは、フォルダの置き換えには使わない */
function reuse(all: { choice: Choice; folder: boolean } | null, clash: Conflict): Choice | null {
  if (!all) return null;
  if (all.choice === "replace" && (!clash.replaceable || (clash.folder && !all.folder))) return null;
  return all.choice;
}

/** 移動またはコピー。やめたら false */
export async function transfer(ids: string[], targetId: string, mode: "move" | "copy"): Promise<boolean> {
  return (await withDecisions((decisions) => call(api.transferItems({ ids, targetId, mode, decisions })))) !== null;
}

export async function paste(targetId: string): Promise<void> {
  const held = transferStore.get();
  if (!held) return;
  const done = await transfer(held.ids, targetId, held.mode);
  // 切り取ったものは 1 回だけ貼れる
  if (done && held.mode === "move") transferStore.set(null);
}

export async function restore(ids: string[]): Promise<void> {
  const done = await withDecisions((decisions) => call(api.restoreItems({ ids, decisions })));
  if (!done || !done.done.length) return;
  toast(
    done.toRoot
      ? `${done.done.length} 件を戻しました。元の場所が無い ${done.toRoot} 件は、ワークスペースの直下に戻しました。`
      : `${done.done.length} 件を元の場所に戻しました。`,
  );
}

/** ゴミ箱へ移し、すぐ戻せる知らせを出す */
export async function moveToTrash(ids: string[]): Promise<void> {
  try {
    const done = await call(api.trashItems({ ids }));
    await refreshFiles();
    toast(`${done.done.length} 件をゴミ箱へ移しました。`, "info", { label: "元に戻す", run: () => void restore(done.done) });
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

/** ids が null ならゴミ箱を空にする。どちらも確認してから */
export async function deleteForever(ids: string[] | null, count: number): Promise<void> {
  const ok = await confirmDialog({
    title: ids ? "完全に削除" : "ゴミ箱を空にする",
    message: `${count} 件を完全に削除します。元に戻すことはできません。`,
    confirmLabel: "完全に削除",
    danger: true,
  });
  if (!ok) return;
  try {
    if (ids) await call(api.deleteItems({ ids, confirm: true }));
    else await call(api.emptyTrash({ confirm: true }));
    await refreshFiles();
    toast("完全に削除しました。");
  } catch (error) {
    toast(errorMessage(error), "error");
  }
}

export async function rename(item: ItemInfo, name: string): Promise<void> {
  if (name === item.name) return;
  let onConflict: Choice | undefined;
  for (;;) {
    try {
      await call(api.renameItem({ id: item.id, name, onConflict }));
      await refreshFiles();
      return;
    } catch (error) {
      const clash = error instanceof ApiError && error.code === "CONFLICT" ? error.conflicts[0] : undefined;
      if (!clash) {
        toast(errorMessage(error), "error");
        return;
      }
      const answer = await askConflict(clash.name, clash.replaceable, clash.folder, false);
      if (!answer || answer.choice === "cancel") return;
      onConflict = answer.choice;
    }
  }
}

/** 仮の名前で作り、番号を返す（すぐに名前を変えられるようにする） */
export async function createNew(parentId: string, kind: "file" | "folder"): Promise<string | null> {
  const name = kind === "folder" ? "名称未設定フォルダ" : "名称未設定.txt";
  try {
    const made = await call(api.createItem({ parentId, kind, name, onConflict: "keepBoth" }));
    await refreshFiles();
    return made.id;
  } catch (error) {
    toast(errorMessage(error), "error");
    return null;
  }
}
