import { useState } from "react";
import { savePreferences, useBoot } from "../../state/session";
import { Button, IconButton, Slider, TextField } from "../../ui/controls";
import { CloseIcon } from "../../ui/icons";

export function TerminalSettings() {
  const { data } = useBoot();
  const [chip, setChip] = useState("");
  if (!data) return null;
  const prefs = data.preferences;
  const chips = prefs.terminalChips;
  const full = chips.length >= 20;

  function add() {
    const next = chip.trim();
    if (!next || full) return;
    if (!chips.includes(next)) void savePreferences({ terminalChips: [...chips, next] });
    setChip("");
  }

  return (
    <div className="settings-list">
      <div className="setting">
        <span>文字の大きさ</span>
        <Slider
          label="ターミナルの文字の大きさ"
          value={prefs.terminalFontSize}
          min={10}
          max={24}
          step={1}
          format={(v) => `${v}px`}
          onChange={(terminalFontSize) => void savePreferences({ terminalFontSize })}
        />
      </div>
      <div className="setting setting-wide">
        <span>よく使う命令</span>
        <ul className="chip-list">
          {chips.map((c) => (
            <li key={c}>
              <code>{c}</code>
              <IconButton label={`${c} を外す`} onClick={() => void savePreferences({ terminalChips: chips.filter((x) => x !== c) })}>
                <CloseIcon size={12} />
              </IconButton>
            </li>
          ))}
        </ul>
        <div className="chip-add">
          <TextField
            aria-label="追加する命令"
            value={chip}
            maxLength={80}
            onChange={(e) => setChip(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && add()}
          />
          <Button disabled={!chip.trim() || full} onClick={add}>
            追加
          </Button>
        </div>
      </div>
      <p className="muted">
        ターミナルの表示は英語です。使えるのは用意した命令だけで、プログラムの実行はできません。一覧は help で出ます。
      </p>
    </div>
  );
}
