import { CONFIG, WALLPAPERS } from "../../../../server/src/config";
import type { Preferences } from "../../api";
import { useMobile } from "../../state/media";
import { savePreferences, useBoot } from "../../state/session";
import { Segmented, Slider, Switch, TextField } from "../../ui/controls";

const ACCENTS = [
  { value: CONFIG.accentColor, label: "Muse ブルー" },
  { value: "#E07A3F", label: "ピーチ" },
  { value: "#2F8F6B", label: "グリーン" },
  { value: "#7A5AC9", label: "パープル" },
  { value: "#C2497A", label: "ローズ" },
];

export function AppearanceSettings() {
  const { data } = useBoot();
  const mobile = useMobile();
  if (!data) return null;
  const prefs = data.preferences;
  const set = (change: Partial<Preferences>) => void savePreferences(change);

  return (
    <div className="settings-list">
      <div className="setting">
        <span>テーマ</span>
        <Segmented
          label="テーマ"
          value={prefs.theme}
          onChange={(theme) => set({ theme })}
          options={[
            { value: "auto", label: "自動" },
            { value: "light", label: "ライト" },
            { value: "dark", label: "ダーク" },
          ]}
        />
      </div>
      <div className="setting">
        <span>アクセント色</span>
        <div className="swatches" role="radiogroup" aria-label="アクセント色">
          {ACCENTS.map((accent) => (
            // biome-ignore lint: 色の見本を radio にする
            <button
              key={accent.value}
              type="button"
              role="radio"
              aria-checked={prefs.accentColor.toLowerCase() === accent.value.toLowerCase()}
              aria-label={accent.label}
              className="swatch"
              style={{ background: accent.value }}
              onClick={() => set({ accentColor: accent.value })}
            />
          ))}
          <HexInput key={prefs.accentColor} value={prefs.accentColor} onCommit={(accentColor) => set({ accentColor })} />
        </div>
      </div>
      <div className="setting setting-wide">
        <span>壁紙</span>
        <div className="wallpapers" role="radiogroup" aria-label="壁紙">
          {WALLPAPERS.map((w) => (
            // biome-ignore lint: 壁紙の見本を radio にする
            <button
              key={w.id}
              type="button"
              role="radio"
              aria-checked={prefs.wallpaper === w.id}
              onClick={() => set({ wallpaper: w.id })}
            >
              <span className={`wallpaper-sample wallpaper-${w.id}`} />
              {w.label}
            </button>
          ))}
        </div>
        <small>自分の画像は、「ファイル」で画像を選んで「壁紙にする」を押すと使えます。</small>
      </div>
      <div className="setting">
        <span>文字の大きさ</span>
        <Slider
          label="文字の大きさ"
          value={prefs.fontScale}
          min={0.85}
          max={1.3}
          step={0.05}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(fontScale) => set({ fontScale })}
        />
      </div>
      <div className="setting">
        <span>配置の復元</span>
        <Switch label="配置の復元" checked={prefs.layoutRestore} onChange={(layoutRestore) => set({ layoutRestore })} />
        <small>次に開いたとき、前の窓の位置と開いていた場所を戻します。</small>
      </div>
      <div className="setting">
        <span>窓の動き</span>
        <Switch label="窓の動き" checked={prefs.windowAnimations} onChange={(windowAnimations) => set({ windowAnimations })} />
      </div>
      {mobile ? null : (
        <div className="setting">
          <span>ドックの位置</span>
          <Segmented
            label="ドックの位置"
            value={prefs.dockPosition}
            onChange={(dockPosition) => set({ dockPosition })}
            options={[
              { value: "left", label: "左" },
              { value: "bottom", label: "下" },
              { value: "right", label: "右" },
            ]}
          />
        </div>
      )}
    </div>
  );
}

function HexInput({ value, onCommit }: { value: string; onCommit: (value: string) => void }) {
  const commit = (input: HTMLInputElement) => {
    if (input.value === value) return;
    if (/^#[0-9a-fA-F]{6}$/.test(input.value)) onCommit(input.value);
    else input.value = value;
  };
  return (
    <TextField
      className="hex"
      aria-label="色の番号（#RRGGBB）"
      defaultValue={value}
      maxLength={7}
      onBlur={(e) => commit(e.currentTarget)}
      onKeyDown={(e) => e.key === "Enter" && commit(e.currentTarget)}
    />
  );
}
