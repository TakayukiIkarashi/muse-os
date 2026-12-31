// 読み取り専用の文字の表示。中身は文字としてだけ置く（HTML として解釈しない）。
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { BackIcon, ForwardIcon } from "../../ui/icons";
import { IconButton, SearchField, Switch } from "../../ui/controls";

const MAX_MATCHES = 1000;

export function TextView({ text }: { text: string }) {
  const [wrap, setWrap] = useState(true);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(0);
  const body = useRef<HTMLPreElement>(null);

  const matches = useMemo(() => {
    const found: number[] = [];
    if (!query) return found;
    const hay = text.toLowerCase();
    const needle = query.toLowerCase();
    // 小文字にすると長さが変わる文字があると位置がずれるので、そのときは区別して探す
    const [h, n] = hay.length === text.length ? [hay, needle] : [text, query];
    for (let i = h.indexOf(n); i >= 0 && found.length < MAX_MATCHES; i = h.indexOf(n, i + n.length)) found.push(i);
    return found;
  }, [text, query]);

  const index = matches.length ? ((current % matches.length) + matches.length) % matches.length : 0;

  useEffect(() => {
    body.current?.querySelector("mark.current")?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [index, matches]);

  const content: ReactNode[] = [];
  let at = 0;
  matches.forEach((start, i) => {
    content.push(text.slice(at, start));
    content.push(
      <mark key={start} className={i === index ? "current" : undefined}>
        {text.slice(start, start + query.length)}
      </mark>,
    );
    at = start + query.length;
  });
  content.push(text.slice(at));

  return (
    <div className="text-view">
      <div className="text-tools">
        <SearchField
          label="本文を検索"
          value={query}
          onChange={(v) => {
            setQuery(v);
            setCurrent(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) setCurrent(index + (e.shiftKey ? -1 : 1));
          }}
        />
        {query ? (
          <>
            <span className="num" role="status">
              {matches.length ? `${index + 1} / ${matches.length}${matches.length === MAX_MATCHES ? " 以上" : ""}` : "なし"}
            </span>
            <IconButton label="前を検索" disabled={!matches.length} onClick={() => setCurrent(index - 1)}>
              <BackIcon />
            </IconButton>
            <IconButton label="次を検索" disabled={!matches.length} onClick={() => setCurrent(index + 1)}>
              <ForwardIcon />
            </IconButton>
          </>
        ) : null}
        <label className="inline-switch">
          折り返し
          <Switch label="折り返し" checked={wrap} onChange={setWrap} />
        </label>
      </div>
      <pre ref={body} className={wrap ? "wrap" : undefined} tabIndex={0} aria-label="本文">
        {content}
      </pre>
    </div>
  );
}
