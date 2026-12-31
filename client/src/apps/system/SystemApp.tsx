// システム。実行環境で測れた値だけを出し、測れない値はそう書く。
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { errorMessage } from "../../api";
import { formatBytes, formatDateTime, formatDuration } from "../../lib/format";
import { useStore } from "../../state/store";
import { focusedWindow, type Win, windowStore } from "../../state/windows";
import { Button, IconButton, Meter, Spinner } from "../../ui/controls";
import { RefreshIcon } from "../../ui/icons";
import { LargestFiles, StorageBreakdown } from "./StorageBreakdown";
import { useStatus } from "./status";

const HISTORY = 60;

/** 3 つの値。桁が増えたら値の間で折り返し、値の途中では切らない */
function Triple({ values }: { values: number[] }) {
  return values.map((v, i) => (
    <Fragment key={i}>
      {i ? " / " : ""}
      <span className="num">{v.toFixed(2)}</span>
    </Fragment>
  ));
}
const UNAVAILABLE = "この環境では取得できません";

function useVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  return visible;
}

function Sparkline({ values, label }: { values: number[]; label: string }) {
  // 値が 2 つそろうまでも場所は取る（あとから出て下の項目がずれないように）
  const points = values.map((v, i) => `${(i / (HISTORY - 1)) * 100},${30 - Math.min(1, Math.max(0, v)) * 28 - 1}`).join(" ");
  return (
    <svg className="sparkline" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label={label}>
      {values.length < 2 ? null : (
        <polyline points={points} fill="none" stroke="var(--accent-ink)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function SystemApp({ win }: { win: Win }) {
  const windows = useStore(windowStore);
  const visible = useVisible();
  const live = visible && win.state !== "minimized" && focusedWindow(windows)?.id === win.id;
  const status = useStatus(live ? 2000 : false);
  type Sample = { at: number; cpu: number | null; memory: number | null; storage: number };
  const [history, setHistory] = useState<Sample[]>([]);
  const data = status.data;
  const system = data?.system ?? null;
  const memory = system?.memory ?? null;
  const memoryShare = memory ? 1 - memory.availableBytes / memory.totalBytes : null;
  const cpu = system?.cpu ?? null;

  // 読み直すたびに 1 件。保存容量は、実行環境の値が取れなくても残す
  useEffect(() => {
    if (!data) return;
    const sample = {
      at: status.dataUpdatedAt,
      cpu: cpu ? cpu.totalPercent / 100 : null,
      memory: memoryShare,
      storage: data.usage.usedBytes / data.usage.quotaBytes,
    };
    setHistory((list) => (list.at(-1)?.at === sample.at ? list : [...list, sample].slice(-HISTORY)));
  }, [status.dataUpdatedAt]);

  if (status.isPending) return <Spinner />;
  if (!data) {
    return (
      <div className="empty">
        <p>{errorMessage(status.error)}</p>
        <Button onClick={() => void status.refetch()}>もう一度読み込む</Button>
      </div>
    );
  }
  const usage = data.usage;
  const series = (key: "cpu" | "memory" | "storage") => history.flatMap((h) => h[key] ?? []);
  const cores = cpu?.perCorePercent.length ?? 0;
  const diskUsed = system?.disk ? system.disk.totalBytes - system.disk.freeBytes : 0;

  return (
    <div className="system">
      <div className="system-source">
        <span>
          {system ? (
            <>
              {system.source}・<span className="num">{formatDateTime(system.capturedAt)}</span> の値
            </>
          ) : (
            `実行環境の値は、${UNAVAILABLE}。`
          )}
        </span>
        <IconButton label="今すぐ更新" onClick={() => void status.refetch()}>
          <RefreshIcon size={15} />
        </IconButton>
      </div>
      <div className="cards">
        <Card title="CPU">
          {cpu ? (
            <>
              <p className="big num">{cpu.totalPercent.toFixed(1)}%</p>
              <Sparkline values={series("cpu")} label="CPU の使用率の移り変わり" />
              <div className="cores" aria-label="コアごとの使用率">
                {cpu.perCorePercent.map((p, i) => (
                  <div key={i} className="core">
                    <span className="num">
                      {i + 1}：{p.toFixed(0)}%
                    </span>
                    <Meter value={p / 100} label={`コア ${i + 1}`} />
                  </div>
                ))}
              </div>
              {system?.load ? (
                <>
                  <p className="muted">
                    負荷の平均 <Triple values={system.load} />
                  </p>
                  {cores ? (
                    <p className="muted">
                      {cores} コアで割った値 <Triple values={system.load.map((l) => l / cores)} />
                    </p>
                  ) : null}
                </>
              ) : null}
            </>
          ) : (
            <p className="muted">{UNAVAILABLE}</p>
          )}
        </Card>
        <Card title="メモリ">
          {memory && memoryShare !== null ? (
            <>
              <p className="big num">{formatBytes(memory.totalBytes - memory.availableBytes)}</p>
              <p className="muted num">全体 {formatBytes(memory.totalBytes)}</p>
              <Meter value={memoryShare} label="メモリの使用率" />
              <Sparkline values={series("memory")} label="メモリの使用率の移り変わり" />
              <p className="muted num">バッファとキャッシュ {formatBytes(memory.buffersBytes + memory.cachedBytes)}</p>
              <p className="muted">
                空き {formatBytes(memory.availableBytes)}・スワップ{" "}
                {formatBytes(memory.swapTotalBytes - memory.swapFreeBytes)} / {formatBytes(memory.swapTotalBytes)}
              </p>
            </>
          ) : (
            <p className="muted">{UNAVAILABLE}</p>
          )}
        </Card>
        <Card title="ディスク（実行環境）">
          {system?.disk ? (
            <>
              <p className="big num">{formatBytes(diskUsed)}</p>
              <p className="muted num">全体 {formatBytes(system.disk.totalBytes)}</p>
              <Meter value={diskUsed / system.disk.totalBytes} label="ディスクの使用率" />
              <p className="muted">この Space が動いている環境の値で、あなたの端末の値ではありません。</p>
            </>
          ) : (
            <p className="muted">{UNAVAILABLE}</p>
          )}
        </Card>
        <Card title="稼働時間">
          {system && system.uptimeSeconds !== null ? (
            <p className="big num">{formatDuration(system.uptimeSeconds)}</p>
          ) : (
            <p className="muted">{UNAVAILABLE}</p>
          )}
        </Card>
      </div>
      <Card title="ワークスペースの保存容量">
        <Meter value={usage.usedBytes / usage.quotaBytes} label="保存容量の使用率" />
        <p className="muted num">
          {formatBytes(usage.quotaBytes)} 中 {formatBytes(usage.usedBytes)}
          {usage.basis === "provisional" ? "（上限は仮の値）" : ""}
        </p>
        <Sparkline values={series("storage")} label="保存容量の使用率の移り変わり" />
        <p className="muted">
          使用量：このワークスペースのファイルの合計・<span className="num">{formatDateTime(status.dataUpdatedAt)}</span>{" "}
          の値。上限：
          {usage.basis === "measured" ? `${usage.source}の半分` : "仮の値"}・
          <span className="num">{formatDateTime(usage.measuredAt)}</span>
        </p>
        <StorageBreakdown usage={usage} breakdown={data.breakdown} />
      </Card>
      <Card title="大きいファイル">
        <LargestFiles items={data.largest} />
      </Card>
    </div>
  );
}
