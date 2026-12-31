// Markdown の表示。読み取った部品を React の要素にする（HTML の文字としては扱わない）。
import { Fragment, type ReactNode, useMemo } from "react";
import { type MdNode, parseMarkdown } from "../../lib/markdown";

const render = (nodes: MdNode[]): ReactNode => nodes.map((node, i) => <Node key={i} node={node} />);

function Node({ node }: { node: MdNode }): ReactNode {
  if (typeof node === "string") return <Fragment>{node}</Fragment>;
  switch (node.tag) {
    case "br":
      return <br />;
    case "hr":
      return <hr />;
    case "pre":
      return (
        <pre>
          <code>{node.text}</code>
        </pre>
      );
    case "link":
      // 外へは出ないので、行き先は文字で示すだけ
      return (
        <span className="md-link" title={node.href}>
          {render(node.children)}
        </span>
      );
    case "image":
      return <span className="md-image">［画像：{node.alt}］</span>;
    case "checkbox":
      return <span aria-hidden="true">{node.checked ? "☑ " : "☐ "}</span>;
    case "ol":
      return <ol start={node.start}>{render(node.children)}</ol>;
    case "li":
      return <li className={node.task ? "task" : undefined}>{render(node.children)}</li>;
    case "th":
    case "td":
      return <node.tag style={{ textAlign: node.align ?? undefined }}>{render(node.children)}</node.tag>;
    default:
      return <node.tag>{render(node.children)}</node.tag>;
  }
}

export function MarkdownView({ source }: { source: string }) {
  const nodes = useMemo(() => {
    try {
      return parseMarkdown(source);
    } catch {
      return null;
    }
  }, [source]);
  return (
    <div className="markdown selectable" tabIndex={0}>
      {nodes ? render(nodes) : <pre>{source}</pre>}
    </div>
  );
}
