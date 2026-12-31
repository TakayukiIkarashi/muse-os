import { PdfViewer } from "@hatch/space-sdk/pdf";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CONFIG } from "../../../../server/src/config";
import { api, call, errorMessage, type ItemInfo } from "../../api";
import { categoryFor, useFileBlob, useObjectUrl } from "../../lib/files";
import { formatBytes, formatDateTime, KIND_LABEL } from "../../lib/format";
import { download } from "../../state/jobs";
import { openApp, setTitle, type Win } from "../../state/windows";
import { Button, IconButton, Segmented, Spinner } from "../../ui/controls";
import { DownloadIcon } from "../../ui/icons";
import { editable, openInEditor } from "../open";
import { ImageView } from "./ImageView";
import { MarkdownView } from "./MarkdownView";
import { MediaView } from "./MediaView";
import { TextView } from "./TextView";
import { ZipView } from "./ZipView";

export function PreviewApp({ win }: { win: Win }) {
  const itemId = typeof win.params.itemId === "string" ? win.params.itemId : null;
  if (!itemId) {
    return (
      <div className="empty">
        <p>「ファイル」で画像・PDF・テキストを開くと、ここに表示します。</p>
        <Button variant="primary" onClick={() => openApp("files")}>
          ファイルを開く
        </Button>
      </div>
    );
  }
  return <Loaded winId={win.id} itemId={itemId} />;
}

function Loaded({ winId, itemId }: { winId: string; itemId: string }) {
  const query = useQuery({ queryKey: ["item", itemId], queryFn: () => call(api.readFile({ id: itemId })) });
  const item = query.data?.item;
  useEffect(() => {
    if (item) setTitle(winId, item.name);
  }, [winId, item]);

  if (query.isPending) return <Spinner />;
  if (query.isError) {
    return (
      <div className="empty">
        <p>{errorMessage(query.error)}</p>
        <Button onClick={() => void query.refetch()}>もう一度読み込む</Button>
      </div>
    );
  }
  return (
    <div className="preview">
      <header className="preview-header">
        <strong className="ellipsis" title={item!.name}>
          {item!.name}
        </strong>
        <div className="preview-actions">
          {editable(item!) ? <Button onClick={() => openInEditor(item!.id)}>エディターで開く</Button> : null}
          <IconButton label="ダウンロード" onClick={() => void download(item!)}>
            <DownloadIcon />
          </IconButton>
        </div>
        <span className="num">
          {KIND_LABEL[categoryFor(item!)]} ・ {formatBytes(item!.size)} ・ {formatDateTime(item!.updatedAt)}
        </span>
        <span className="ellipsis selectable">{item!.path}</span>
      </header>
      <Body key={`${item!.id}-${item!.version}-${item!.mime}`} item={item!} />
    </div>
  );
}

function Body({ item }: { item: ItemInfo }) {
  const category = categoryFor(item);
  if (category === "zip") return <ZipView item={item} />;
  if (category === "other" || category === "folder") {
    return <p className="empty">この種類のファイルはプレビューできません。上の情報で確認してください。</p>;
  }
  return <Content item={item} category={category} />;
}

function Content({ item, category }: { item: ItemInfo; category: string }) {
  const isText = category === "text" || category === "markdown" || category === "html";
  const tooLarge = isText && item.size > CONFIG.maxTextEditBytes;
  const { data, error, refetch, isError } = useFileBlob(
    item.id,
    item.version,
    tooLarge ? CONFIG.maxTextEditBytes : undefined,
    true,
    item.mime,
  );
  const url = useObjectUrl(isText ? undefined : data?.blob);
  const [text, setText] = useState<string | null>(null);
  const [mode, setMode] = useState<"rendered" | "source">("rendered");

  useEffect(() => {
    if (!isText || !data) return;
    let alive = true;
    void data.blob.slice(0, CONFIG.maxTextEditBytes).text().then((t) => alive && setText(t));
    return () => {
      alive = false;
    };
  }, [isText, data]);

  if (isError) {
    return (
      <div className="empty">
        <p>{errorMessage(error)}</p>
        <Button onClick={() => void refetch()}>もう一度読み込む</Button>
      </div>
    );
  }
  if (isText) {
    if (text === null) return <Spinner />;
    return (
      <>
        {tooLarge ? (
          <p className="notice">
            {formatBytes(CONFIG.maxTextEditBytes)} を超えるため、読み取り専用で先頭の {formatBytes(CONFIG.maxTextEditBytes)} だけを表示しています。
          </p>
        ) : null}
        {category === "markdown" ? (
          <div className="preview-mode">
            <Segmented
              label="Markdown の表示"
              value={mode}
              onChange={setMode}
              options={[
                { value: "rendered", label: "表示" },
                { value: "source", label: "元の文字" },
              ]}
            />
          </div>
        ) : null}
        {category === "markdown" && mode === "rendered" ? <MarkdownView source={text} /> : <TextView text={text} />}
      </>
    );
  }
  if (!url) return <Spinner />;
  if (category === "image") return <ImageView url={url} name={item.name} size={item.size} />;
  if (category === "video" || category === "audio") {
    return <MediaView url={url} name={item.name} video={category === "video"} />;
  }
  return (
    <PdfViewer
      src={url}
      ariaLabel={`${item.name} のプレビュー`}
      className="pdf-view"
      labels={{
        loading: "PDF を読み込んでいます",
        loadError: "PDF を読み込めませんでした。",
        pageError: "このページを表示できませんでした。",
        previousPage: "前のページ",
        nextPage: "次のページ",
        pageIndicator: (page, total) => `${page} / ${total} ページ`,
        navigationAriaLabel: "PDF のページ移動",
        pageAriaLabel: (page, total) => `${total} ページ中の ${page} ページ`,
      }}
    />
  );
}
