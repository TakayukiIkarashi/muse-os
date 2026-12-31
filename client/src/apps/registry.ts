// アプリの登録表。アプリを足すときは、部品を作ってここに 1 件足すだけでよい。
import {
  BrowserAppIcon,
  ChatAppIcon,
  EditorAppIcon,
  FilesAppIcon,
  PreviewAppIcon,
  SettingsAppIcon,
  SystemAppIcon,
  TerminalAppIcon,
  TrashAppIcon,
} from "../ui/icons";
import { registerApps } from "./catalog";
import { BrowserApp } from "./browser/BrowserApp";
import { ChatApp } from "./chat/ChatApp";
import { EditorApp } from "./editor/EditorApp";
import { FilesApp } from "./files/FilesApp";
import { PreviewApp } from "./preview/PreviewApp";
import { SettingsApp } from "./settings/SettingsApp";
import { SystemApp } from "./system/SystemApp";
import { TerminalApp } from "./terminal/TerminalApp";
import { TrashApp } from "./trash/TrashApp";

// 並びはドックとランチャーの順。同じ種類を開けるアプリは、先に書いた方が開き先になる
registerApps([
  {
    id: "chat",
    name: "Museチャット",
    icon: ChatAppIcon,
    singleton: true,
    defaultSize: { width: 640, height: 600 },
    minSize: { width: 340, height: 360 },
    opensFileTypes: [],
    pinned: true,
    component: ChatApp,
  },
  {
    id: "browser",
    name: "ブラウザ",
    icon: BrowserAppIcon,
    singleton: true,
    defaultSize: { width: 920, height: 620 },
    minSize: { width: 360, height: 320 },
    // ワークスペース内の HTML はブラウザで開く（スクリプトは実行しない）
    opensFileTypes: ["html"],
    pinned: true,
    component: BrowserApp,
  },
  {
    id: "files",
    name: "ファイル",
    icon: FilesAppIcon,
    singleton: false,
    defaultSize: { width: 860, height: 520 },
    minSize: { width: 420, height: 320 },
    opensFileTypes: ["folder"],
    pinned: true,
    component: FilesApp,
  },
  {
    id: "terminal",
    name: "ターミナル",
    icon: TerminalAppIcon,
    singleton: true,
    defaultSize: { width: 720, height: 460 },
    minSize: { width: 360, height: 260 },
    opensFileTypes: [],
    pinned: true,
    component: TerminalApp,
  },
  {
    id: "editor",
    name: "エディター",
    icon: EditorAppIcon,
    singleton: true,
    defaultSize: { width: 820, height: 560 },
    minSize: { width: 420, height: 300 },
    opensFileTypes: ["text"],
    alsoOpens: ["markdown", "html"],
    pinned: true,
    component: EditorApp,
  },
  {
    id: "preview",
    name: "プレビュー",
    icon: PreviewAppIcon,
    singleton: false,
    defaultSize: { width: 700, height: 540 },
    minSize: { width: 360, height: 280 },
    opensFileTypes: ["image", "pdf", "markdown", "video", "audio", "zip"],
    alsoOpens: ["text", "html"],
    pinned: true,
    component: PreviewApp,
  },
  {
    id: "system",
    name: "システム",
    icon: SystemAppIcon,
    singleton: true,
    defaultSize: { width: 720, height: 560 },
    minSize: { width: 360, height: 320 },
    opensFileTypes: [],
    pinned: true,
    component: SystemApp,
  },
  {
    id: "trash",
    name: "ゴミ箱",
    icon: TrashAppIcon,
    singleton: true,
    defaultSize: { width: 620, height: 440 },
    minSize: { width: 360, height: 280 },
    opensFileTypes: [],
    pinned: true,
    component: TrashApp,
  },
  {
    id: "settings",
    name: "設定",
    icon: SettingsAppIcon,
    singleton: true,
    defaultSize: { width: 700, height: 540 },
    minSize: { width: 380, height: 320 },
    opensFileTypes: [],
    pinned: true,
    component: SettingsApp,
  },
]);
