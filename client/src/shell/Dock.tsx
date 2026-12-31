import { allApps, appById } from "../apps/catalog";
import type { Desktop as DesktopSettings } from "../api";
import { saveDesktop, useBoot } from "../state/session";
import { useStore } from "../state/store";
import { closeWindow, focusedWindow, focusWindow, minimizeWindow, openApp, windowStore } from "../state/windows";
import { AppsIcon } from "../ui/icons";
import { useLongPress } from "../ui/longPress";
import { type MenuItem, openMenu } from "../ui/menu";

export function Dock({ desktop, onLauncher }: { desktop: DesktopSettings; onLauncher: () => void }) {
  const windows = useStore(windowStore);
  const trashCount = useBoot().data?.trashCount ?? 0;
  const front = focusedWindow(windows);
  const pinned = desktop.pinned ?? allApps().filter((a) => a.pinned).map((a) => a.id);
  const shown = [...new Set([...pinned, ...windows.map((w) => w.appId)])].flatMap((id) => appById(id) ?? []);

  function activate(appId: string) {
    const own = windows.filter((w) => w.appId === appId).sort((a, b) => b.z - a.z);
    if (!own.length) return void openApp(appId);
    if (front?.appId !== appId) return focusWindow(own[0]!.id);
    // 前に出ているアプリをもう一度押すと、前の窓を最小化する
    minimizeWindow(front.id);
  }

  /** メニューの「開く」は前に出すだけで、最小化はしない */
  function reveal(appId: string) {
    const own = windows.filter((w) => w.appId === appId).sort((a, b) => b.z - a.z);
    if (!own.length) void openApp(appId);
    else if (front?.appId !== appId) focusWindow(own[0]!.id);
  }

  function menuFor(appId: string): MenuItem[] {
    const own = windows.filter((w) => w.appId === appId);
    const isPinned = pinned.includes(appId);
    const items: MenuItem[] = [{ label: "開く", onSelect: () => reveal(appId) }];
    if (own.length && !appById(appId)!.singleton) items.push({ label: "新しい窓を開く", onSelect: () => void openApp(appId) });
    items.push({
      label: isPinned ? "ドックの固定を外す" : "ドックに固定する",
      onSelect: () =>
        void saveDesktop((d) => ({ ...d, pinned: isPinned ? pinned.filter((id) => id !== appId) : [...pinned, appId] })),
    });
    if (own.length) {
      items.push({
        label: own.length > 1 ? "すべて閉じる" : "閉じる",
        onSelect: () => {
          void (async () => {
            for (const w of own) await closeWindow(w.id);
          })();
        },
      });
    }
    return items;
  }

  const longPress = useLongPress((x, y, target) => {
    const id = target.closest<HTMLElement>("[data-app]")?.dataset.app;
    if (id) openMenu({ x, y }, menuFor(id));
  });

  return (
    <nav
      className="dock"
      aria-label="ドック"
      {...longPress}
      onContextMenu={(e) => {
        e.preventDefault();
        if ((e.nativeEvent as unknown as { pointerType?: string }).pointerType === "touch") return;
        const button = (e.target as HTMLElement).closest<HTMLElement>("[data-app]");
        if (!button) return;
        const rect = button.getBoundingClientRect();
        openMenu({ x: e.clientX || rect.left, y: e.clientY || rect.top }, menuFor(button.dataset.app!));
      }}
    >
      <button type="button" className="dock-item" aria-label="ランチャー" data-tip="ランチャー" onClick={onLauncher}>
        <AppsIcon size={24} />
      </button>
      {shown.map((app) => {
        const running = windows.some((w) => w.appId === app.id);
        const focused = front?.appId === app.id;
        return (
          <button
            key={app.id}
            type="button"
            data-app={app.id}
            data-tip={app.name}
            className={`dock-item ${running ? "running" : ""} ${focused ? "focused" : ""}`}
            aria-label={`${app.name}${app.id === "trash" && trashCount ? ` ${trashCount} 件` : ""}${focused ? "（前面）" : running ? "（起動中）" : ""}`}
            onClick={() => activate(app.id)}
          >
            <app.icon size={36} />
            {app.id === "trash" && trashCount ? <span className="badge num">{trashCount}</span> : null}
            <span className="dock-dot" aria-hidden="true" />
          </button>
        );
      })}
    </nav>
  );
}
