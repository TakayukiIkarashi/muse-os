import { useEffect, useRef, useState } from "react";
import { allApps } from "../apps/catalog";
import { openApp } from "../state/windows";
import { SearchField } from "../ui/controls";

export function Launcher({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const found = allApps().filter((app) => app.name.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    return () => {
      if (ref.current === null && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    };
  }, []);

  const launch = (id: string) => {
    onClose();
    openApp(id);
  };

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>(".launcher-app")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step && (index >= 0 || event.key === "ArrowDown")) {
      event.preventDefault();
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "Tab") {
      const focusable = [...ref.current!.querySelectorAll<HTMLElement>("input, button")];
      const edge = event.shiftKey ? focusable[0] : focusable[focusable.length - 1];
      if (document.activeElement === edge) {
        event.preventDefault();
        (event.shiftKey ? focusable[focusable.length - 1] : focusable[0])?.focus();
      }
    }
  }

  return (
    <div className="launcher-layer" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="launcher" role="dialog" aria-modal="true" aria-label="ランチャー" onKeyDown={onKeyDown}>
        <SearchField
          autoFocus
          label="アプリを探す"
          value={query}
          onChange={setQuery}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && found[0]) launch(found[0].id);
          }}
        />
        <div className="launcher-grid">
          {found.map((app) => (
            <button key={app.id} type="button" className="launcher-app" onClick={() => launch(app.id)}>
              <app.icon size={52} />
              <span>{app.name}</span>
            </button>
          ))}
          {found.length === 0 ? <p className="empty">一致するアプリはありません。</p> : null}
        </div>
      </div>
    </div>
  );
}
