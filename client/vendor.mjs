// monaco-vim の dist を、先頭に許諾を付けて写したもの（src/vendor/monaco-vim.js）を置いている。
// monaco-vim が読む場所は monaco-editor 0.52.2 の場所と合うので、読み込み先も処理も変えていない。
// ビルドはその写しをそのまま使う。部品の版を変えたときだけ、`bun client/vendor.mjs` で作り直す。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function vendor() {
  const root = dirname(Bun.resolveSync("monaco-vim/package.json", import.meta.dir));
  let code = readFileSync(join(root, "dist/index.mjs"), "utf8");
  const imports = [
    "monaco-editor/esm/vs/editor/editor.api",
    "monaco-editor/esm/vs/editor/common/commands/shiftCommand",
  ];
  for (const path of imports) {
    if (!code.includes(path)) throw new Error(`monaco-vim: import not found: ${path}`);
  }
  code = code.replace(/\/\/# sourceMappingURL=.*$/m, "");
  const license = ["LICENSE", "LICENSE.codemirror.txt"]
    .map((name) => readFileSync(join(root, name), "utf8").trimEnd())
    .join("\n\n");
  const header = `monaco-vim (MIT License). dist/index.mjs of 0.4.4; only this notice was added and the source map comment removed.\n\n${license}`;
  const comment = header
    .split("\n")
    .map((line) => `// ${line}`.trimEnd())
    .join("\n");
  const out = join(import.meta.dir, "src/vendor");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "monaco-vim.js"), `${comment}\n\n${code}`);
  writeFileSync(
    join(out, "monaco-vim.d.ts"),
    "export declare const initVimMode: (editor: unknown, status: HTMLElement) => { dispose(): void };\nexport declare const VimMode: any;\n",
  );
}

if (import.meta.main) vendor();
