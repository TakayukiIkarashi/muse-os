import { useInfiniteQuery } from "@tanstack/react-query";
import { api, call, errorMessage } from "../../api";
import { formatBytes, formatDateTime } from "../../lib/format";
import { Button, Meter, Spinner } from "../../ui/controls";
import { LargestFiles, StorageBreakdown } from "../system/StorageBreakdown";
import { useStatus } from "../system/status";

export function StorageSettings() {
  const status = useStatus(false);
  const log = useInfiniteQuery({
    queryKey: ["audit"],
    queryFn: ({ pageParam }) => call(api.getAuditLog({ beforeId: pageParam })),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => (page.more ? page.entries.at(-1)?.id : undefined),
  });
  if (status.isPending) return <Spinner />;
  if (!status.data) return <p>{errorMessage(status.error)}</p>;
  const { usage, breakdown, largest } = status.data;
  const entries = log.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <div className="settings-list">
      <div className="setting setting-wide">
        <span>保存容量</span>
        <Meter value={usage.usedBytes / usage.quotaBytes} label="保存容量の使用率" />
        <p className="num">
          {formatBytes(usage.quotaBytes)} 中 {formatBytes(usage.usedBytes)}
        </p>
        <small>
          {usage.basis === "measured"
            ? `上限は、実行環境のディスク ${formatBytes(usage.totalBytes ?? 0)} の半分です（${usage.source}、${formatDateTime(usage.measuredAt)}）。`
            : "実行環境のディスクを測れないため、上限は仮に決めた値です。"}
        </small>
      </div>
      <div className="setting setting-wide">
        <span>種類ごとの内訳</span>
        <StorageBreakdown usage={usage} breakdown={breakdown} />
      </div>
      <div className="setting setting-wide">
        <span>大きいファイル</span>
        <LargestFiles items={largest} />
      </div>
      <div className="setting setting-wide">
        <span>操作の記録</span>
        {log.isPending ? <Spinner /> : null}
        <ul className="audit">
          {entries.map((e) => (
            <li key={e.id}>
              <span className="num">{formatDateTime(e.at)}</span>
              <span>{e.action}</span>
              <span className="ellipsis" title={e.target}>
                {e.target}
              </span>
              <span className={e.result === "ok" ? "muted" : "caution"}>{e.result}</span>
            </li>
          ))}
        </ul>
        {log.hasNextPage ? (
          <Button disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
            さらに読み込む
          </Button>
        ) : null}
      </div>
    </div>
  );
}
