// 自作の SVG。操作の絵は線、アプリの絵は台座の無い切り抜き。
import type { ReactNode } from "react";

function line(children: ReactNode) {
  return function Icon({ size = 18 }: { size?: number }) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {children}
      </svg>
    );
  };
}

export const BackIcon = line(<path d="M15 5l-7 7 7 7" />);
export const ForwardIcon = line(<path d="M9 5l7 7-7 7" />);
export const UpIcon = line(<path d="M12 19V5M5 12l7-7 7 7" />);
export const SearchIcon = line(
  <>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5" />
  </>,
);
export const PlusIcon = line(<path d="M12 5v14M5 12h14" />);
export const UploadIcon = line(<path d="M12 16V4M7 9l5-5 5 5M5 20h14" />);
export const GridIcon = line(<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />);
export const ListIcon = line(<path d="M8 6h12M8 12h12M8 18h12M3.5 6h.01M3.5 12h.01M3.5 18h.01" />);
export const SortIcon = line(<path d="M8 4v16M4 16l4 4 4-4M16 20V4M12 8l4-4 4 4" />);
export const MoreIcon = line(<path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />);
export const CloseIcon = line(<path d="M6 6l12 12M18 6L6 18" />);
export const MinimizeIcon = line(<path d="M5 17h14" />);
export const MaximizeIcon = line(<rect x="5" y="5" width="14" height="14" rx="2" />);
export const RestoreIcon = line(<path d="M8 8V5h11v11h-3M5 8h11v11H5z" />);
export const CheckIcon = line(<path d="M5 12.5l4.5 4.5L19 7" />);
export const LockIcon = line(
  <>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 018 0v3" />
  </>,
);
export const AppsIcon = line(
  <path d="M5 5h.01M12 5h.01M19 5h.01M5 12h.01M12 12h.01M19 12h.01M5 19h.01M12 19h.01M19 19h.01" strokeWidth="3.2" />,
);
export const ZoomInIcon = line(
  <>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5M11 8v6M8 11h6" />
  </>,
);
export const ZoomOutIcon = line(
  <>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5M8 11h6" />
  </>,
);

// ---- アプリとファイルの絵 ----

function cutout(children: ReactNode) {
  return function AppIcon({ size = 48 }: { size?: number }) {
    return (
      <svg className="cutout" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
        {children}
      </svg>
    );
  };
}

export const FilesAppIcon = cutout(
  <>
    <path d="M7 17c0-3 2-5 5-5h13l6 6h21c3 0 5 2 5 5v4H7z" fill="#E8975E" />
    <path d="M5 26c0-3 2-5 5-5h44c3 0 5 2 5 5l-3 22c-.4 3-2.600 5-5.600 5H13.600c-3 0-5.200-2-5.600-5z" fill="#FFC08F" />
    <path d="M12 27h40" stroke="#FFE0C6" strokeWidth="3" strokeLinecap="round" />
  </>,
);

export const PreviewAppIcon = cutout(
  <>
    <rect x="7" y="11" width="50" height="42" rx="9" fill="#4C93FF" />
    <path d="M11 47l13-16 9 10 7-7 13 13c-1 2-3 3-5 3H16c-2 0-4-1-5-3z" fill="#BFD9FF" />
    <circle cx="43" cy="23" r="5.500" fill="#FFE08A" />
  </>,
);

export const SettingsAppIcon = cutout(
  <>
    <path
      d="M28 7h8l2 7 5 2 6-4 6 6-4 6 2 5 6 2v8l-6 2-2 5 4 6-6 6-6-4-5 2-2 6h-8l-2-6-5-2-6 4-6-6 4-6-2-5-6-2v-8l6-2 2-5-4-6 6-6 6 4 5-2z"
      fill="#9B8B7E"
      stroke="#9B8B7E"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    <circle cx="32" cy="33" r="10" fill="#F4E9DC" />
  </>,
);

export const FolderGlyph = FilesAppIcon;

const sheet = (accent: string, mark: ReactNode) =>
  cutout(
    <>
      <path d="M14 8c0-2.500 2-4 4-4h20l14 14v38c0 2.500-2 4-4 4H18c-2 0-4-1.500-4-4z" fill="#FFFDF9" stroke="#CDBBA8" strokeWidth="1.500" />
      <path d="M38 4l14 14H42c-2.500 0-4-1.500-4-4z" fill="#EADBCB" />
      <g stroke={accent} strokeWidth="3.500" strokeLinecap="round" strokeLinejoin="round" fill="none">
        {mark}
      </g>
    </>,
  );

export const FILE_GLYPHS = {
  folder: FolderGlyph,
  text: sheet("#9B8B7E", <path d="M22 30h20M22 38h20M22 46h13" />),
  html: sheet("#E8975E", <path d="M27 28l-7 8 7 8M37 28l7 8-7 8" />),
  markdown: sheet("#9B8B7E", <path d="M22 46V32l7 8 7-8v14M43 32v12" />),
  image: sheet("#4C93FF", <path d="M22 48l8-11 6 7 4-4 4 8zM40 28h.010" />),
  pdf: sheet("#D2483C", <path d="M23 46c8-6 12-22 9-22s0 16 12 18c-6-2-15 0-21 4z" />),
  video: sheet("#8A63D2", <path d="M25 28l16 10-16 10z" />),
  audio: sheet("#2F9E7E", <path d="M28 46V30l14-3v16M28 46a3 3 0 11-.010 0M42 43a3 3 0 11-.010 0" />),
  zip: sheet("#C98A2B", <path d="M32 24v3M32 32v3M32 40v3M28 47h8" />),
  other: sheet("#9B8B7E", <path d="M27 31c0-7 11-7 11 0 0 5-6 4-6 10M32 48h.010" />),
};

export const DownloadIcon = line(<path d="M12 4v12M7 11l5 5 5-5M5 20h14" />);
export const PlayIcon = line(<path d="M8 5l11 7-11 7z" />);
export const PauseIcon = line(<path d="M9 5v14M15 5v14" strokeWidth="2.600" />);
export const VolumeIcon = line(<path d="M4 9v6h4l5 4V5L8 9zM17 9a4 4 0 010 6" />);
export const MuteIcon = line(<path d="M4 9v6h4l5 4V5L8 9zM16 9.500l5 5M21 9.500l-5 5" />);
export const FullscreenIcon = line(<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />);
export const RefreshIcon = line(<path d="M20 12a8 8 0 11-2.300-5.600M20 4v5h-5" />);
export const RecentIcon = line(
  <>
    <circle cx="12" cy="12" r="8" />
    <path d="M12 8v4l3 2" />
  </>,
);
export const TrashIcon = line(<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />);
export const HomeIcon = line(<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />);

export const TerminalAppIcon = cutout(
  <>
    <rect x="6" y="10" width="52" height="44" rx="10" fill="#4A372C" />
    <path d="M17 24l10 8-10 8" fill="none" stroke="#FFB98C" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M33 42h14" stroke="#9CC4FF" strokeWidth="5" strokeLinecap="round" />
  </>,
);

export const EditorAppIcon = cutout(
  <>
    <path d="M10 10c0-3 2-5 5-5h25l12 12v37c0 3-2 5-5 5H15c-3 0-5-2-5-5z" fill="#FFFDF9" stroke="#CDBBA8" strokeWidth="1.500" />
    <path d="M18 22h18M18 30h12" stroke="#9B8B7E" strokeWidth="3.500" strokeLinecap="round" />
    <path d="M28 49l2-9 20-20c2-2 4-2 6 0l1 1c2 2 2 4 0 6L37 47z" fill="#4C93FF" />
    <path d="M28 49l2-9 7 7z" fill="#FFE08A" />
  </>,
);

export const SystemAppIcon = cutout(
  <>
    <rect x="6" y="9" width="52" height="38" rx="9" fill="#2F9E7E" />
    <path d="M13 31h9l5-11 8 19 5-11h11" fill="none" stroke="#FFFDF9" strokeWidth="4.500" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M24 55h16M32 47v8" stroke="#1F6E58" strokeWidth="5" strokeLinecap="round" />
  </>,
);

export const ChatAppIcon = cutout(
  <>
    <path
      d="M10 8h44c4 0 6 2.6 6 6v24c0 3.4-2 6-6 6H28l-13 11v-11h-5c-4 0-6-2.6-6-6V14c0-3.4 2-6 6-6z"
      fill="#4C93FF"
    />
    <circle cx="20" cy="26" r="4" fill="#FFFDF9" />
    <circle cx="32" cy="26" r="4" fill="#FFFDF9" />
    <circle cx="44" cy="26" r="4" fill="#FFFDF9" />
  </>,
);

export const SendIcon = line(<path d="M21 3L10 14M21 3l-7 18-4-7-7-4z" />);

export const BrowserAppIcon = cutout(
  <>
    <circle cx="32" cy="32" r="26" fill="#4C93FF" />
    <g fill="none" stroke="#BFD9FF" strokeWidth="3.5" strokeLinecap="round">
      <ellipse cx="32" cy="32" rx="12" ry="25" />
      <path d="M9.5 20h45M6.5 32h51M9.5 44h45" />
    </g>
    <circle cx="47" cy="15" r="5" fill="#FFE08A" />
  </>,
);

export const StarIcon = line(
  <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" />,
);

export function StarFilledIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"
        fill="#E8A13C"
        stroke="#C98A2B"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export const ExternalIcon = line(<path d="M14 4h6v6M20 4L11 13M9 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-3" />);
export const BookmarkIcon = line(<path d="M7 4h10v16l-5-3.5L7 20z" />);

export const TrashAppIcon = cutout(
  <>
    <path d="M14 19h36l-3 36c-.3 3-2.600 5-5.600 5H22.600c-3 0-5.300-2-5.600-5z" fill="#BFB0A2" />
    <rect x="9" y="12" width="46" height="9" rx="4" fill="#9B8B7E" />
    <rect x="24" y="5" width="16" height="9" rx="4" fill="#9B8B7E" />
    <path d="M26 29v21M38 29v21" stroke="#F4E9DC" strokeWidth="4" strokeLinecap="round" />
  </>,
);
