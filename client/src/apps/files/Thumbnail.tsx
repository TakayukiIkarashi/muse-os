// 格子表示の画像の縮小。見える所に来てから読み込む。
import { useEffect, useRef, useState } from "react";
import type { ItemInfo } from "../../api";
import { useFileBlob, useObjectUrl } from "../../lib/files";
import { FILE_GLYPHS } from "../../ui/icons";

const MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024;

export function Thumbnail({ item }: { item: ItemInfo }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const small = item.size <= MAX_THUMBNAIL_BYTES;

  useEffect(() => {
    const el = ref.current;
    if (!el || !small) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [small]);

  const { data } = useFileBlob(item.id, item.version, undefined, visible);
  const url = useObjectUrl(data?.blob);
  const Glyph = FILE_GLYPHS.image;
  return (
    <span ref={ref} className="thumb">
      {url ? <img src={url} alt="" draggable={false} /> : <Glyph size={52} />}
    </span>
  );
}
