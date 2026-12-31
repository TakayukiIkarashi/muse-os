// エディターの本体。使う機能だけを読み込む。
// 別スレッド（worker）の機能と、OS の貼り付けの仕組みに触る部品は入れない。
// エディターの中の絵（codicon）の字形の定義。個別の部品を読むだけでは入らないので、ここで読み込む。
import "monaco-editor/esm/vs/base/browser/ui/codicons/codiconStyles";
import "monaco-editor/esm/vs/editor/browser/coreCommands";
import "monaco-editor/esm/vs/editor/browser/widget/codeEditor/codeEditorWidget";
import "monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching";
import "monaco-editor/esm/vs/editor/contrib/comment/browser/comment";
import "monaco-editor/esm/vs/editor/contrib/find/browser/findController";
import "monaco-editor/esm/vs/editor/contrib/folding/browser/folding";
import "monaco-editor/esm/vs/editor/contrib/indentation/browser/indentation";
import "monaco-editor/esm/vs/editor/contrib/linesOperations/browser/linesOperations";
import "monaco-editor/esm/vs/editor/contrib/multicursor/browser/multicursor";
import "monaco-editor/esm/vs/editor/contrib/wordOperations/browser/wordOperations";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import { initVimMode, VimMode } from "../../vendor/monaco-vim.js";
// 色分けの定義だけ（補完や診断の機能は別スレッドが要るので入れない）
import "./languages";

// 別スレッドは使わない。呼ばれても何もしない代わりを渡す
(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker: () => ({ postMessage() {}, terminate() {}, addEventListener() {}, removeEventListener() {} }),
};

// JSON は色分けの定義が無いので、ここで足す
monaco.languages.register({ id: "json", extensions: [".json", ".jsonc", ".map"] });
monaco.languages.setMonarchTokensProvider("json", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "type"],
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/\/\/.*$/, "comment"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "keyword"],
    ],
  },
});

monaco.editor.defineTheme("muse-light", {
  base: "vs",
  inherit: true,
  rules: [],
  colors: { "editor.background": "#fff8ef", "editor.lineHighlightBackground": "#f8ecdd" },
});
monaco.editor.defineTheme("muse-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: { "editor.background": "#2a201b", "editor.lineHighlightBackground": "#342822" },
});

/** 名前から言語を選ぶ */
export function languageFor(name: string): string {
  const lower = name.toLowerCase();
  const found = monaco.languages
    .getLanguages()
    .find(
      (l: { filenames?: string[]; extensions?: string[] }) =>
        l.filenames?.some((f) => f.toLowerCase() === lower) || l.extensions?.some((e) => lower.endsWith(e.toLowerCase())),
    );
  return found?.id ?? "plaintext";
}

export { initVimMode, monaco, VimMode };
