import type { ItemInfo } from "../../api";
import { categoryFor } from "../../lib/files";
import { formatBytes, formatDateTime, KIND_LABEL } from "../../lib/format";
import { Button } from "../../ui/controls";
import { Dialog, showDialog } from "../../ui/dialog";

export function ItemDetails({ item }: { item: ItemInfo }) {
  return (
    <dl className="details">
      <dt>名前</dt>
      <dd>{item.name}</dd>
      <dt>種類</dt>
      <dd>{KIND_LABEL[categoryFor(item)]}</dd>
      {item.kind === "file" ? (
        <>
          <dt>大きさ</dt>
          <dd className="num">
            {formatBytes(item.size)}（{item.size.toLocaleString()} バイト）
          </dd>
        </>
      ) : null}
      <dt>作成日時</dt>
      <dd className="num">{formatDateTime(item.createdAt)}</dd>
      <dt>更新日時</dt>
      <dd className="num">{formatDateTime(item.updatedAt)}</dd>
      <dt>場所</dt>
      <dd className="selectable">{item.path}</dd>
      <dt>版</dt>
      <dd className="num">{item.version}</dd>
    </dl>
  );
}

export function showDetails(item: ItemInfo) {
  return showDialog<void>((close) => (
    <Dialog
      title="詳細"
      onCancel={() => close()}
      actions={
        <Button variant="primary" data-autofocus onClick={() => close()}>
          閉じる
        </Button>
      }
    >
      <ItemDetails item={item} />
    </Dialog>
  ));
}
