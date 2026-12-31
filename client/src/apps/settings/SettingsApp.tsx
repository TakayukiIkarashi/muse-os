// 区分は SECTIONS に足す。2 つ以上になると区分の一覧が出る。
import type { ComponentType } from "react";
import { setParams, type Win } from "../../state/windows";
import { AboutSettings } from "./AboutSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { EditorSettings } from "./EditorSettings";
import { StorageSettings } from "./StorageSettings";
import { TerminalSettings } from "./TerminalSettings";

const SECTIONS: { id: string; name: string; component: ComponentType }[] = [
  { id: "appearance", name: "外観", component: AppearanceSettings },
  { id: "editor", name: "エディター", component: EditorSettings },
  { id: "terminal", name: "ターミナル", component: TerminalSettings },
  { id: "storage", name: "保存", component: StorageSettings },
  { id: "about", name: "情報", component: AboutSettings },
];

export function SettingsApp({ win }: { win: Win }) {
  const current = SECTIONS.find((s) => s.id === win.params.section) ?? SECTIONS[0]!;
  const Section = current.component;
  return (
    <div className="settings">
      {SECTIONS.length > 1 ? (
        <nav className="settings-nav" aria-label="設定の区分">
          {SECTIONS.map((s) => (
            <button key={s.id} type="button" aria-current={s.id === current.id ? "page" : undefined} onClick={() => setParams(win.id, { section: s.id })}>
              {s.name}
            </button>
          ))}
        </nav>
      ) : null}
      <section className="settings-body" aria-label={current.name}>
        <h2>{current.name}</h2>
        <Section />
      </section>
    </div>
  );
}
