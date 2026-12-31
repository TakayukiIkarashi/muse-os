import { useEffect, useRef, useState } from "react";
import { api, call } from "../api";

/**
 * Museの部屋を生きたデスクトップ背景にする：3Dの部屋・住人・茶色の
 * トイプードルが窓・ドックの後ろで暮らし（操作は受け付けない）、
 * get_state が作業中（チャットからの task_start 合図）を返したら
 * 住人が慌てて机のPCへ向かってタイピングし、終わるとひと息ついて離れる。
 * 夜でも動く。合図は get_state の定期取得だけで追随し、画面全体の
 * 再取得・リロードは起こさない。描画はフレーム数を抑え、タブが隠れている
 * 間は止まる（room/room.js）。部屋はこの壁紙を選んだときだけ起動する。
 */
export function RoomBackground({ animations }: { animations: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | null = null;
    setError("");
    void (async () => {
      try {
        await import("../room/three-bundle.js");
        const { startRoom } = await import("../room/room.js");
        if (cancelled || !canvasRef.current) return;
        const handle = startRoom(() => call(api.get_state({})), {
          canvas: canvasRef.current,
          background: true,
          animations,
          onError: (message: string) => {
            if (!cancelled) setError(message);
          },
        });
        stop = handle.stop;
        if (cancelled) stop();
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "部屋を読み込めませんでした。");
      }
    })();
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [animations]);

  return (
    <div className="wallpaper wallpaper-room" aria-hidden="true">
      <canvas ref={canvasRef} className="room-canvas" />
      {/* 読みやすさのための薄い覆い：上は帯、下はドックの辺り */}
      <div className="room-scrim room-scrim-top" />
      <div className="room-scrim room-scrim-bottom" />
      {error ? (
        <p className="room-error" role="status">
          部屋の背景を表示できませんでした（{error}）。設定で壁紙を変更できます。
        </p>
      ) : null}
    </div>
  );
}
