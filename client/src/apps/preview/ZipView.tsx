import { useQuery } from "@tanstack/react-query";
import { errorMessage, type ItemInfo } from "../../api";
import { formatBytes } from "../../lib/format";
import { listZip } from "../../lib/zip";
import { Button, Spinner } from "../../ui/controls";

export function ZipView({ item }: { item: ItemInfo }) {
  const list = useQuery({
    queryKey: ["zip", item.id, item.version],
    queryFn: () => listZip(item.id),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  if (list.isPending) return <Spinner />;
  if (list.isError) {
    return (
      <div className="empty">
        <p>{errorMessage(list.error)}</p>
        <Button onClick={() => void list.refetch()}>もう一度読み込む</Button>
      </div>
    );
  }
  const { entries, total } = list.data;
  return (
    <div className="zip-view">
      <p className="notice">
        {total.toLocaleString("ja-JP")} 件の目次です。展開はしません。
        {entries.length < total ? `先頭の ${entries.length.toLocaleString("ja-JP")} 件を表示しています。` : ""}
      </p>
      <table className="breakdown">
        <thead>
          <tr>
            <th>名前</th>
            <th>大きさ</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => (
            <tr key={`${i}-${e.name}`}>
              <td className="break-name">{e.name}</td>
              <td className="num">{e.folder ? "フォルダ" : formatBytes(e.size)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
