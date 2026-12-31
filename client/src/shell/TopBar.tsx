// 時計と状態の要約。ひと目で見るための帯。
import { useEffect, useState } from "react";
import { CONFIG } from "../../../server/src/config";
import type { Usage } from "../api";
import { formatBytes, formatDateTime } from "../lib/format";
import { useStatus } from "../apps/system/status";
import { useBoot } from "../state/session";
import { openApp } from "../state/windows";
import { Button, Meter } from "../ui/controls";
import { Dialog, showDialog } from "../ui/dialog";
import { TrashIcon } from "../ui/icons";

function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // 次の分の始まりに合わせて更新する
    const timer = setTimeout(() => setNow(new Date()), 60_000 - (now.getTime() % 60_000) + 50);
    return () => clearTimeout(timer);
  }, [now]);
  return now;
}

const date = new Intl.DateTimeFormat(CONFIG.locale, { month: "numeric", day: "numeric", weekday: "short" });
const time = new Intl.DateTimeFormat(CONFIG.locale, { hour: "2-digit", minute: "2-digit" });

function showStorage(usage: Usage) {
  return showDialog<void>((close) => (
    <Dialog
      title="保存容量"
      onCancel={() => close()}
      actions={
        <>
          <Button onClick={() => close()}>閉じる</Button>
          <Button
            onClick={() => {
              close();
              openApp("system");
            }}
          >
            システムを開く
          </Button>
          <Button
            variant="primary"
            data-autofocus
            onClick={() => {
              close();
              openApp("files");
            }}
          >
            ファイルを開く
          </Button>
        </>
      }
    >
      <Meter value={usage.usedBytes / usage.quotaBytes} label="保存容量の使用率" />
      <dl className="details">
        <dt>使用中</dt>
        <dd className="num">{formatBytes(usage.usedBytes)}</dd>
        <dt>上限</dt>
        <dd className="num">
          {formatBytes(usage.quotaBytes)}
          {usage.basis === "provisional" ? "（仮の値）" : ""}
        </dd>
        <dt>基準</dt>
        <dd>
          {usage.basis === "measured"
            ? `実行環境のディスク ${formatBytes(usage.totalBytes ?? 0)} の半分。物理的な機械の全体の容量ではありません。`
            : "実行環境のディスクを測れないため、仮に決めた値です。"}
        </dd>
        <dt>出どころ</dt>
        <dd>
          {usage.source}（<span className="num">{formatDateTime(usage.measuredAt)}</span>）
        </dd>
      </dl>
    </Dialog>
  ));
}

export function TopBar({ usage }: { usage: Usage }) {
  const now = useClock();
  const trashCount = useBoot().data?.trashCount ?? 0;
  const system = useStatus(30_000).data?.system;
  const meters = [
    system?.cpu ? { label: "CPU", value: system.cpu.totalPercent / 100 } : null,
    system?.memory ? { label: "メモリ", value: 1 - system.memory.availableBytes / system.memory.totalBytes } : null,
  ].flatMap((m) => m ?? []);
  return (
    <header className="top-bar">
      <span className="os-name">{CONFIG.osName}</span>
      {meters.length ? (
        <button type="button" className="system-summary" aria-label="システムを開く" onClick={() => openApp("system")}>
          {meters.map((m) => (
            <span key={m.label}>
              {m.label}
              <Meter value={m.value} label={`${m.label} の使用率`} />
              <span className="num">{Math.round(m.value * 100)}%</span>
            </span>
          ))}
        </button>
      ) : null}
      {trashCount ? (
        <button type="button" className="trash-summary" aria-label={`ゴミ箱に ${trashCount} 件`} onClick={() => openApp("trash")}>
          <TrashIcon size={14} />
          <span className="num">{trashCount}</span>
        </button>
      ) : null}
      <button type="button" className="storage-summary" aria-label="保存容量の詳細" onClick={() => void showStorage(usage)}>
        <Meter value={usage.usedBytes / usage.quotaBytes} label="保存容量の使用率" />
        <span className="num">
          {formatBytes(usage.quotaBytes)} 中 {formatBytes(usage.usedBytes)}
          {usage.basis === "provisional" ? "（仮）" : ""}
        </span>
      </button>
      <time className="clock num" dateTime={now.toISOString()}>
        <span className="clock-date">{date.format(now)}</span> {time.format(now)}
      </time>
    </header>
  );
}
