// アップロード・ダウンロード・ZIP の書き出しの状況。
import { formatBytes } from "../lib/format";
import { cancelJob, clearJobs, jobStore } from "../state/jobs";
import { useStore } from "../state/store";
import { cancelUpload, clearFinished, uploadStore } from "../state/uploads";
import { Button, IconButton, ProgressBar } from "../ui/controls";
import { CloseIcon } from "../ui/icons";

const UPLOAD_LABEL = {
  queued: "待機中",
  sending: "送信中",
  done: "完了",
  rejected: "追加できません",
  canceled: "中止しました",
  skipped: "やめました",
};
const JOB_LABEL = { running: "準備中", done: "完了", canceled: "中止しました", failed: "失敗しました" };

type Row = {
  key: string;
  name: string;
  status: string;
  size: number;
  progress: number | null;
  cancel: (() => void) | null;
  reason?: string;
};

export function UploadPanel() {
  const uploads = useStore(uploadStore);
  const jobs = useStore(jobStore);
  if (!uploads.length && !jobs.length) return null;

  const rows: Row[] = [
    ...uploads.map((u) => ({
      key: `u${u.key}`,
      name: u.name,
      status: UPLOAD_LABEL[u.state],
      size: u.size,
      progress: u.state === "sending" ? (u.size ? u.sent / u.size : 0) : null,
      cancel: u.state === "queued" || u.state === "sending" ? () => cancelUpload(u.key) : null,
      reason: u.reason,
    })),
    ...jobs.map((j) => ({
      key: `j${j.key}`,
      name: j.name,
      status: `${j.kind === "zip" ? "ZIP " : "ダウンロード "}${JOB_LABEL[j.state]}`,
      size: j.total,
      progress: j.state === "running" ? (j.total ? j.done / j.total : 0) : null,
      cancel: j.state === "running" ? () => cancelJob(j.key) : null,
      reason: j.reason,
    })),
  ];
  const active = rows.filter((r) => r.cancel).length;
  const rejected = uploads.filter((u) => u.state === "rejected").length;
  const title = uploads.length && !jobs.length ? "アップロード" : jobs.length && !uploads.length ? "書き出し" : "転送";

  return (
    <aside className="upload-panel" aria-label={`${title}の状況`}>
      <header>
        <strong role="status">
          {active ? `${title}中（残り ${active} 件）` : title}
          {rejected ? ` ・ ${rejected} 件は追加できません` : ""}
        </strong>
        {rows.length > active ? (
          <Button
            variant="ghost"
            onClick={() => {
              clearFinished();
              clearJobs();
            }}
          >
            消す
          </Button>
        ) : null}
      </header>
      <ul>
        {rows.map((r) => (
          <li key={r.key} className={r.reason ? "rejected" : undefined}>
            <span className="ellipsis" title={r.name}>
              {r.name}
            </span>
            <span className="num">
              {r.status} ・ {formatBytes(r.size)}
            </span>
            {r.cancel ? (
              <IconButton label={`${r.name} を中止`} tip="above" onClick={r.cancel}>
                <CloseIcon size={14} />
              </IconButton>
            ) : (
              <span />
            )}
            {r.progress !== null ? <ProgressBar value={r.progress} label={`${r.name} の進み`} /> : null}
            {r.reason ? <p>{r.reason}</p> : null}
          </li>
        ))}
      </ul>
    </aside>
  );
}
