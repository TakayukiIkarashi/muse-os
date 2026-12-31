// 保存容量の内訳と大きいファイル。「システム」と「設定」で同じものを出す。
import type { ItemInfo, Usage } from "../../api";
import { CATEGORY_LABEL, formatBytes, formatShare } from "../../lib/format";
import { openItem } from "../open";

type Row = { category: string; bytes: number; count: number };

export function StorageBreakdown({ usage, breakdown }: { usage: Usage; breakdown: Row[] }) {
  const rows = breakdown.filter((r) => r.count > 0).sort((a, b) => b.bytes - a.bytes);
  if (!rows.length) return <p className="muted">ファイルはまだありません。</p>;
  return (
    <>
    <div className="segments" role="img" aria-label="種類ごとの割合">
      {rows.map((r) =>
        r.bytes ? (
          <span key={r.category} className={`kind-${r.category}`} style={{ flexGrow: r.bytes }} />
        ) : null,
      )}
    </div>
    <table className="breakdown">
      <thead>
        <tr>
          <th>種類</th>
          <th>大きさ</th>
          <th>件数</th>
          <th>割合</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.category}>
            <td>
              <span className={`swatch-kind kind-${r.category}`} aria-hidden="true" />
              {CATEGORY_LABEL[r.category] ?? r.category}
            </td>
            <td className="num">{formatBytes(r.bytes)}</td>
            <td className="num">{r.count}</td>
            <td className="num">{formatShare(r.bytes, usage.usedBytes)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </>
  );
}

export function LargestFiles({ items }: { items: ItemInfo[] }) {
  if (!items.length) return <p className="muted">ファイルはまだありません。</p>;
  return (
    <ul className="largest">
      {items.map((item) => (
        <li key={item.id}>
          <button type="button" title={item.path} onClick={() => openItem(item)}>
            <span className="ellipsis">{item.name}</span>
            <span className="num">{formatBytes(item.size)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
