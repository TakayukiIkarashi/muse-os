# NOTICE

## 元にしたもの

この Space は、次の公開のプロジェクトの仕様をもとに作りました。

- muse-os: https://github.com/fuzionix/muse-os
- 版: commit 75a2db232f9c111eaa60b4991f9b620d56e622d2（仕様の版 1.0）

Muse の名前と、部屋の住人 Jolly のキャラクターの権利は Meta にあり、このリポジトリの MIT の対象外です。このリポジトリは非公式で、Meta とは関係がなく、承認も受けていません。画面の絵（アイコンと壁紙。部屋の住人 Jolly を除く）は、この Space のために作ったものです。

`client/build.mjs`・`client/index.html`・`client/src/main.tsx`・`client/src/api.ts`・`tsconfig*.json`・`bunfig.toml` などは、Muse の Space の雛形をもとにしています。雛形に由来する部分の権利はその持ち主にあり、このリポジトリの MIT の対象外です。

### muse-os の許諾（MIT License、全文）

```
MIT License

Copyright (c) 2026 Fuzionix | Taylon Chan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 使っている部品

このリポジトリに部品そのものが入っているのは、monaco-vim の写し（`client/src/vendor/monaco-vim.js`）と three.js の束（`client/src/room/three-bundle.js`）です。ほかの部品は入っていません。組み立てのときに入れ、画面の束ねた中に含まれます。それらの許諾の全文は、入れた部品のフォルダ（node_modules）にあります。Drizzle ORM だけは部品のフォルダに全文が無いため、https://github.com/drizzle-team/drizzle-orm の LICENSE を見てください。codicon の字形の許諾（CC BY 4.0）の全文は、https://creativecommons.org/licenses/by/4.0/legalcode を見てください。three.js の許諾の全文は下にあります。

| 部品 | 版 | 許諾 | 著作権の表示 |
| --- | --- | --- | --- |
| three.js（addons を含む） | r186 | MIT | Copyright 2010-2026 Three.js Authors |
| Geist（@fontsource-variable/geist） | 6.0.1 | SIL OFL 1.1 | Copyright 2024 The Geist Project Authors |
| Geist Mono（@fontsource-variable/geist-mono） | 6.0.1 | SIL OFL 1.1 | Copyright 2024 The Geist Project Authors |
| monaco-editor | 0.52.2 | MIT | Copyright (c) 2016 - present Microsoft Corporation |
| codicon の字形（monaco-editor の中） | monaco-editor 0.52.2 に同梱 | CC BY 4.0 | Copyright (c) Microsoft Corporation（https://github.com/microsoft/vscode-codicons） |
| DOMPurify（monaco-editor の中） | 3.1.7 | MPL-2.0 または Apache-2.0 | Cure53 and other contributors |
| marked（monaco-editor の中） | 14.0.0 | MIT | Copyright (c) 2011-2024, Christopher Jeffrey |
| monaco-vim | 0.4.4 | MIT | Copyright 2018 Brijesh Bittu |
| React / React DOM | 19.2.5 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates |
| scheduler | 0.27.0 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates |
| TanStack Query | 5.100.10 | MIT | Copyright (c) 2021-present Tanner Linsley |
| Drizzle ORM | 0.45.2 | Apache-2.0 | Drizzle Team |
| Zod | 4.4.3 | MIT | Copyright (c) 2025 Colin McDonnell |
| fflate | 0.8.4 | MIT | Copyright (c) 2026 Arjun Barrett |

monaco-vim は、部品の dist の写しを `client/src/vendor/monaco-vim.js` として入れています（先頭に許諾を付け、ソースマップの行を外しただけで、処理は変えていません。作り直しは client/vendor.mjs）。MIT の著作権の表示と許諾の全文は、そのファイルの先頭にあります（中の Vim の操作は CodeMirror 由来で、Copyright (C) 2017 by Marijn Haverbeke and others）。

## three.js の許諾（MIT License、全文）

```
MIT License

Copyright (c) 2010-2026 Three.js Authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
