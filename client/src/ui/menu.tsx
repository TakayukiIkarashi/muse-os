// 右クリック・長押し・ボタンから開くメニュー。画面に 1 つだけ。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createStore, useStore } from "../state/store";
import { CheckIcon } from "./icons";

export type MenuItem =
  | { separator: true }
  | {
      separator?: false;
      label: string;
      onSelect: () => void;
      disabled?: boolean;
      danger?: boolean;
      checked?: boolean;
    };

type MenuState = { x: number; y: number; items: MenuItem[]; returnTo: HTMLElement | null; label: string } | null;

const menuStore = createStore<MenuState>(null);

export function openMenu(at: { x: number; y: number }, items: MenuItem[], label = "メニュー") {
  menuStore.set({ ...at, items, label, returnTo: document.activeElement as HTMLElement | null });
}

/** ボタンの下に開く */
export function openMenuBelow(element: HTMLElement, items: MenuItem[], label?: string) {
  const rect = element.getBoundingClientRect();
  openMenu({ x: rect.left, y: rect.bottom + 4 }, items, label);
}

export function MenuHost() {
  const menu = useStore(menuStore);
  return menu ? <Menu menu={menu} /> : null;
}

function Menu({ menu }: { menu: NonNullable<MenuState> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });

  const close = () => {
    menuStore.set(null);
    menu.returnTo?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPosition({
      left: Math.max(8, Math.min(menu.x, innerWidth - el.offsetWidth - 8)),
      top: Math.max(8, Math.min(menu.y, innerHeight - el.offsetHeight - 8)),
    });
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [menu]);

  useEffect(() => {
    const dismiss = () => menuStore.set(null);
    addEventListener("resize", dismiss);
    return () => removeEventListener("resize", dismiss);
  }, []);

  function onKeyDown(event: React.KeyboardEvent) {
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => {
      event.preventDefault();
      buttons[(to + buttons.length) % buttons.length]?.focus();
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(buttons.length - 1);
    else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      close();
    }
    event.stopPropagation();
  }

  return (
    <div
      className="menu-layer"
      onPointerDown={(e) => e.target === e.currentTarget && close()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.target === e.currentTarget) close();
      }}
    >
      <div ref={ref} className="menu" role="menu" aria-label={menu.label} style={position} onKeyDown={onKeyDown}>
        {menu.items.map((item, i) =>
          item.separator ? (
            // biome-ignore lint: 区切り線は並びが変わらない
            <hr key={`s${i}`} />
          ) : (
            <button
              key={item.label}
              type="button"
              role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={item.checked}
              className={item.danger ? "danger" : undefined}
              disabled={item.disabled}
              onClick={() => {
                close();
                item.onSelect();
              }}
            >
              <span className="menu-check">{item.checked ? <CheckIcon size={14} /> : null}</span>
              {item.label}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
