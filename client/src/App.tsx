import { useEffect, useState } from "react";
import "./apps/registry";
import { ApiError, errorMessage } from "./api";
import { inkFor, readableOn } from "./lib/color";
import { Desktop } from "./shell/Desktop";
import { Dock } from "./shell/Dock";
import { Launcher } from "./shell/Launcher";
import { LockScreen } from "./shell/LockScreen";
import { TopBar } from "./shell/TopBar";
import { UploadPanel } from "./shell/UploadPanel";
import { Wallpaper } from "./shell/Wallpaper";
import { WindowLayer } from "./shell/WindowLayer";
import { useMedia } from "./state/media";
import { useLayoutRestore } from "./state/layout";
import { type Boot, useBoot } from "./state/session";
import { Button, Spinner } from "./ui/controls";
import { DialogHost } from "./ui/dialog";
import { MenuHost } from "./ui/menu";
import { ToastHost } from "./ui/toast";
import { watchTooltips } from "./ui/tooltip";

export function App() {
  const boot = useBoot();
  if (boot.error instanceof ApiError && boot.error.code === "FORBIDDEN") return <LockScreen />;
  if (boot.data) return <Shell boot={boot.data} />;
  return (
    <main className="lock-screen">
      {boot.isError ? (
        <>
          <p>{errorMessage(boot.error)}</p>
          <Button variant="primary" onClick={() => void boot.refetch()}>
            もう一度読み込む
          </Button>
        </>
      ) : (
        <Spinner />
      )}
    </main>
  );
}

/** テーマ・色・文字の大きさ・動きを、画面の一番外に反映する */
function useAppearance(preferences: Boot["preferences"]) {
  const systemDark = useMedia("(prefers-color-scheme: dark)");
  const dark = preferences.theme === "dark" || (preferences.theme === "auto" && systemDark);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.motion = preferences.windowAnimations ? "on" : "off";
    root.style.setProperty("--accent", preferences.accentColor);
    root.style.setProperty("--on-accent", readableOn(preferences.accentColor));
    root.style.setProperty("--accent-ink", inkFor(preferences.accentColor, dark ? "dark" : "light"));
    // ターミナルは明るい表示でも下地が濃い
    root.style.setProperty("--accent-ink-dark", inkFor(preferences.accentColor, "dark"));
    root.style.fontSize = `${14 * preferences.fontScale}px`;
  }, [dark, preferences]);
}

function Shell({ boot }: { boot: Boot }) {
  const [launcher, setLauncher] = useState(false);
  useAppearance(boot.preferences);
  useLayoutRestore(boot.preferences.layoutRestore, boot.layout);
  useEffect(watchTooltips, []);

  // ドラッグしたファイルを外に落としても、ブラウザがそのファイルを開かないようにする
  useEffect(() => {
    const block = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    addEventListener("dragover", block);
    addEventListener("drop", block);
    return () => {
      removeEventListener("dragover", block);
      removeEventListener("drop", block);
    };
  }, []);

  return (
    <div className={`shell dock-${boot.preferences.dockPosition}`}>
      <Wallpaper value={boot.preferences.wallpaper} animations={boot.preferences.windowAnimations} />
      <TopBar usage={boot.usage} />
      <main className="workspace">
        <Desktop desktop={boot.desktop} shortcuts={boot.shortcutItems} />
        <WindowLayer />
      </main>
      <Dock desktop={boot.desktop} onLauncher={() => setLauncher((v) => !v)} />
      {launcher ? <Launcher onClose={() => setLauncher(false)} /> : null}
      <UploadPanel />
      <DialogHost />
      <MenuHost />
      <ToastHost />
    </div>
  );
}
