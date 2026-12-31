import type { Preferences } from "../../api";
import { savePreferences, useBoot } from "../../state/session";
import { Segmented, Switch } from "../../ui/controls";

export function EditorSettings() {
  const { data } = useBoot();
  if (!data) return null;
  const prefs = data.preferences;
  const set = (change: Partial<Preferences>) => void savePreferences(change);
  const toggle = (label: string, key: "editorVimMode" | "editorWordWrap" | "editorMinimap") => (
    <div className="setting">
      <span>{label}</span>
      <Switch label={label} checked={prefs[key]} onChange={(value) => set({ [key]: value })} />
    </div>
  );
  return (
    <div className="settings-list">
      {toggle("Vim の操作", "editorVimMode")}
      {toggle("行の折り返し", "editorWordWrap")}
      {toggle("全体の縮小表示", "editorMinimap")}
      <div className="setting">
        <span>タブの幅</span>
        <Segmented
          label="タブの幅"
          value={String(prefs.editorTabSize)}
          onChange={(v) => set({ editorTabSize: Number(v) })}
          options={["2", "4", "8"].map((v) => ({ value: v, label: v }))}
        />
      </div>
    </div>
  );
}
