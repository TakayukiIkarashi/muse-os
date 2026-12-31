import { useEffect, useRef, useState } from "react";
import { formatBytes } from "../../lib/format";
import { Button, IconButton } from "../../ui/controls";
import { ZoomInIcon, ZoomOutIcon } from "../../ui/icons";

export function ImageView({ url, name, size }: { url: string; name: string; size: number }) {
  // null は窓に合わせる
  const [zoom, setZoom] = useState<number | null>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(1);

  const image = useRef<HTMLImageElement>(null);
  const scale = zoom ?? shown;
  const change = (factor: number) => setZoom(Math.min(8, Math.max(0.05, scale * factor)));

  // 「窓に合わせる」の間は、窓の大きさが変わるたびに ％ を合わせる
  useEffect(() => {
    const img = image.current;
    if (!img || zoom !== null || !natural?.width) return;
    const observer = new ResizeObserver(() => img.clientWidth && setShown(img.clientWidth / natural.width));
    observer.observe(img);
    return () => observer.disconnect();
  }, [zoom, natural]);

  if (failed) return <p className="empty">この画像はこのブラウザでは表示できません。</p>;

  return (
    <div className="image-view">
      <div className="text-tools">
        <IconButton label="縮小" onClick={() => change(1 / 1.25)}>
          <ZoomOutIcon />
        </IconButton>
        <span className="num">{Math.round(scale * 100)}%</span>
        <IconButton label="拡大" onClick={() => change(1.25)}>
          <ZoomInIcon />
        </IconButton>
        <Button variant="ghost" aria-pressed={zoom === null} onClick={() => setZoom(null)}>
          窓に合わせる
        </Button>
        <Button variant="ghost" aria-pressed={zoom === 1} onClick={() => setZoom(1)}>
          実寸
        </Button>
        <span className="num image-info">
          {natural ? `${natural.width} × ${natural.height} ・ ` : ""}
          {formatBytes(size)}
        </span>
      </div>
      <div className={`image-stage ${zoom === null ? "fit" : ""}`}>
        <img
          ref={image}
          src={url}
          alt={name}
          draggable={false}
          style={zoom === null || !natural ? undefined : { width: natural.width * zoom }}
          onError={() => setFailed(true)}
          onLoad={(e) => {
            const img = e.currentTarget;
            setNatural({ width: img.naturalWidth, height: img.naturalHeight });
            setShown(img.naturalWidth ? img.clientWidth / img.naturalWidth : 1);
          }}
        />
      </div>
    </div>
  );
}
