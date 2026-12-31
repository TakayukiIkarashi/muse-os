// OS の見た目の共通部品。ブラウザ標準の選択欄・スライダー・スイッチ・チェックは使わない。
import {
  type ButtonHTMLAttributes,
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useRef,
} from "react";
import { holdSelection } from "./holdSelection";
import { CheckIcon, CloseIcon, SearchIcon } from "./icons";
import { openMenuBelow } from "./menu";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "plain" | "ghost" | "danger";
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "plain", className = "", ...rest },
  ref,
) {
  return <button ref={ref} type="button" className={`btn btn-${variant} ${className}`} {...rest} />;
});

/** 絵だけのボタン。label は読み上げと吹き出しの両方に使う */
export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tip?: "below" | "above" }
>(function IconButton({ label, tip = "below", className = "", ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={`btn btn-ghost btn-icon tip-${tip} ${className}`}
      aria-label={label}
      data-tip={label}
      {...rest}
    />
  );
});

export const TextField = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function TextField(
  { className = "", ...rest },
  ref,
) {
  return <input ref={ref} type="text" className={`field ${className}`} autoComplete="off" spellCheck={false} {...rest} />;
});

export function SearchField(props: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  autoFocus?: boolean;
  maxLength?: number;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="search-field">
      <SearchIcon size={15} />
      <input
        maxLength={props.maxLength}
        type="text"
        role="searchbox"
        value={props.value}
        aria-label={props.label}
        placeholder={props.label}
        autoComplete="off"
        spellCheck={false}
        // biome-ignore lint: 検索を開いたときは入力欄へ移る
        autoFocus={props.autoFocus}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={props.onKeyDown}
      />
      {props.value ? (
        <button type="button" aria-label="検索の文字を消す" onClick={() => props.onChange("")}>
          <CloseIcon size={13} />
        </button>
      ) : null}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className="checkbox" onClick={() => onChange(!checked)}>
      <span className="checkbox-box">{checked ? <CheckIcon size={13} /> : null}</span>
      {children}
    </button>
  );
}

export function Segmented<T extends string>(props: {
  value: T;
  options: { value: T; label: string; icon?: ReactNode }[];
  onChange: (value: T) => void;
  label: string;
}) {
  const { value, options, onChange, label } = props;
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option, index) => (
        // biome-ignore lint: 見た目をそろえるためボタンを radio にする
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          aria-label={option.icon ? option.label : undefined}
          tabIndex={option.value === value ? 0 : -1}
          onClick={() => onChange(option.value)}
          onKeyDown={(e) => {
            const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
            if (!step) return;
            e.preventDefault();
            e.stopPropagation();
            const next = (index + step + options.length) % options.length;
            onChange(options[next]!.value);
            (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
          }}
        >
          {option.icon ?? option.label}
        </button>
      ))}
    </div>
  );
}

export function Slider(props: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  format?: (value: number) => string;
  onChange: (value: number) => void;
}) {
  const { value, min, max, step, label, onChange } = props;
  const track = useRef<HTMLDivElement>(null);
  const snap = (v: number) => Number((Math.round((Math.min(max, Math.max(min, v)) - min) / step) * step + min).toFixed(4));
  const ratio = `${((value - min) / (max - min)) * 100}%`;

  function fromPointer(event: ReactPointerEvent) {
    const rect = track.current!.getBoundingClientRect();
    const next = snap(min + ((event.clientX - rect.left) / rect.width) * (max - min));
    if (next !== value) onChange(next);
  }

  return (
    <div className="slider">
      <div
        ref={track}
        className="slider-track"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={props.format?.(value)}
        onPointerDown={(e) => {
          holdSelection();
          e.currentTarget.setPointerCapture(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && fromPointer(e)}
        onKeyDown={(e) => {
          const delta = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, Home: min - max, End: max - min }[e.key];
          if (delta === undefined) return;
          e.preventDefault();
          onChange(snap(value + delta));
        }}
      >
        <span className="slider-fill" style={{ width: ratio }} />
        <span className="slider-thumb" style={{ left: ratio }} />
      </div>
      <output>{props.format?.(value) ?? value}</output>
    </div>
  );
}

export function Select<T extends string>(props: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      className="btn btn-plain select"
      aria-haspopup="menu"
      aria-label={props.label}
      onClick={(e) =>
        openMenuBelow(
          e.currentTarget,
          props.options.map((o) => ({ label: o.label, checked: o.value === props.value, onSelect: () => props.onChange(o.value) })),
          props.label,
        )
      }
    >
      {props.options.find((o) => o.value === props.value)?.label}
      <span aria-hidden="true">▾</span>
    </button>
  );
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className="progress" role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${percent}%` }} />
    </div>
  );
}

/** 使用量の棒。70% 超は橙、90% 超は赤。数字と一緒に置くこと */
export function Meter({ value, label }: { value: number; label: string }) {
  const level = value > 0.9 ? "high" : value > 0.7 ? "mid" : "low";
  return (
    <div className={`meter meter-${level}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={1} aria-valuenow={Math.min(1, value)}>
      <span style={{ width: `${Math.min(100, value * 100)}%` }} />
    </div>
  );
}

export function Spinner({ label = "読み込んでいます" }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}
    </div>
  );
}
