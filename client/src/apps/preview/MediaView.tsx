// 動画と音声。操作の部品は OS の見た目にそろえる。
import { useRef, useState } from "react";
import { IconButton, Slider } from "../../ui/controls";
import { FullscreenIcon, MuteIcon, PauseIcon, PlayIcon, VolumeIcon } from "../../ui/icons";

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

export function MediaView({ url, name, video }: { url: string; name: string; video: boolean }) {
  const media = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [failed, setFailed] = useState(false);

  function toggle() {
    const el = media.current!;
    // 再生の直後に止めると AbortError になる。これは失敗ではない
    if (el.paused) void el.play().catch((error: Error) => error.name !== "AbortError" && setFailed(true));
    else el.pause();
  }

  if (failed) {
    return (
      <p className="empty">
        このブラウザは、このファイルの形式を再生できません。上の「ダウンロード」で保存して、ほかのアプリで開いてください。
      </p>
    );
  }
  const events = {
    ref: media,
    src: url,
    "aria-label": name,
    playsInline: true,
    preload: "metadata" as const,
    muted,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onTimeUpdate: () => setTime(media.current!.currentTime),
    onDurationChange: () => setDuration(Number.isFinite(media.current!.duration) ? media.current!.duration : 0),
    onError: () => setFailed(true),
  };

  return (
    <div className="media-view">
      {/* biome-ignore lint: 利用者のファイルには字幕が無い */}
      {video ? <video {...events} onClick={toggle} /> : <audio {...events} />}
      <div className="media-controls">
        <IconButton label={playing ? "一時停止" : "再生"} tip="above" onClick={toggle}>
          {playing ? <PauseIcon /> : <PlayIcon />}
        </IconButton>
        <span className="num">
          {clock(time)} / {clock(duration)}
        </span>
        <Slider
          label="再生の位置"
          value={Math.min(time, duration)}
          min={0}
          max={Math.max(1, duration)}
          step={1}
          format={clock}
          onChange={(value) => {
            media.current!.currentTime = value;
            setTime(value);
          }}
        />
        <IconButton label={muted ? "音を出す" : "音を消す"} tip="above" onClick={() => setMuted(!muted)}>
          {muted ? <MuteIcon /> : <VolumeIcon />}
        </IconButton>
        {video && document.fullscreenEnabled ? (
          <IconButton label="全画面" tip="above" onClick={() => void media.current!.requestFullscreen()}>
            <FullscreenIcon />
          </IconButton>
        ) : null}
      </div>
    </div>
  );
}
