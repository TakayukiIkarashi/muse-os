// 壁紙。絵はこの Space のために描いた SVG。
import { useQuery } from "@tanstack/react-query";
import { api, call } from "../api";
import { useFileBlob, useObjectUrl } from "../lib/files";
import { RoomBackground } from "./RoomBackground";

export function Wallpaper({ value, animations = true }: { value: string; animations?: boolean }) {
  if (value === "room") return <RoomBackground animations={animations} />;
  if (value.startsWith("file:")) return <FileWallpaper id={value.slice(5)} />;
  return (
    <div className={`wallpaper wallpaper-${value}`} aria-hidden="true">
      {value === "muse-cream" ? <CreamArt /> : null}
    </div>
  );
}

/** 選んだ画像。消されていたら既定の壁紙にする */
function FileWallpaper({ id }: { id: string }) {
  const item = useQuery({ queryKey: ["item", id], queryFn: () => call(api.readFile({ id })) });
  if (item.isError) return <Wallpaper value="muse-cream" />;
  return item.data ? <ImageWallpaper id={id} version={item.data.item.version} /> : <div className="wallpaper" />;
}

function ImageWallpaper({ id, version }: { id: string; version: number }) {
  const { data } = useFileBlob(id, version);
  const url = useObjectUrl(data?.blob);
  return <div className="wallpaper">{url ? <img src={url} alt="" /> : null}</div>;
}

function CreamArt() {
  return (
    <svg className="cream-art" viewBox="0 0 420 300" preserveAspectRatio="xMidYMid meet" focusable="false" aria-hidden="true">
      {/* 手書きの Muse OS */}
      <g fill="none" stroke="#006BFF" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round">
        <path d="M30 92C36 62 40 38 46 36s10 26 20 42c8-14 18-44 27-42s8 34 12 56" />
        <path d="M128 66c-4 16-4 28 7 28 10 0 17-12 20-28-2 16-2 28 8 28" />
        <path d="M212 70c-12-9-26-5-24 3s24 5 23 14-19 12-30 4" />
        <path d="M232 80c14 0 27-6 25-13s-22-7-25 9c-2 15 13 23 31 12" />
        <path d="M318 40c-20-2-30 16-29 32s14 24 27 19 19-21 16-35-12-19-22-13" />
        <path d="M392 46c-12-12-34-8-33 5s32 12 32 27-25 22-42 9" />
      </g>
      {/* ふわふわの相棒 */}
      <g transform="translate(120 130)">
        <ellipse cx="92" cy="150" rx="86" ry="12" fill="#E9D3BC" />
        <path
          d="M34 138C8 134 0 104 20 90c-10-28 16-52 40-42C68 18 118 14 130 46c28-8 52 18 40 44 22 14 14 46-14 48-26 12-96 12-122 0z"
          fill="#FFFDF9"
          stroke="#E3C9AF"
          strokeWidth="4"
        />
        <ellipse cx="68" cy="92" rx="7" ry="10" fill="#4A372C" />
        <ellipse cx="118" cy="92" rx="7" ry="10" fill="#4A372C" />
        <path d="M82 112q11 10 22 0" fill="none" stroke="#4A372C" strokeWidth="4.500" strokeLinecap="round" />
        <ellipse cx="48" cy="110" rx="11" ry="6" fill="#FFB98C" opacity="0.7" />
        <ellipse cx="138" cy="110" rx="11" ry="6" fill="#FFB98C" opacity="0.7" />
      </g>
    </svg>
  );
}
