# 組み立てと配置

このリポジトリには、プラットフォームの SDK と、npm から入れる依存の部品は入っていません（monaco-vim の写しと three.js の束だけは入っています）。元にした Space の結び付きの情報もありません。

## 手順

このリポジトリの URL か ZIP を Muse に渡し、下の手順を頼みます。置き場所は Muse の中の `~/workspace/ts-spaces/<slug>/` です。ビルドと配置は Muse の Space 用の手順で行います。`bun run build` だけでは Space に反映されません。

1. Muse で、**新しい非公開の TypeScript Space** を作る（名前は Muse OS、slug は muse-os）。既にある Space は使わない。公開しない。
2. このリポジトリの中身を、新しい Space の源の場所へ置く（`client/`・`server/`・`drizzle/`・`bunfig.toml`・`tsconfig.base.json`・`icon.svg`）。雛形の仮のファイルは、同じ名前のものだけ置き換える。
3. `space.json` は、雛形の結び付きの欄を残し、`name`・`slug`・`runtime`（typescript）・`entry`（client/dist/index.html）・`platformVersion`（33 か、今のプラットフォームが対応する版）だけを合わせる。
4. `package.json` は、**雛形の依存（`@hatch/space-sdk`・`tailwindcss` など）を全部残し**、このリポジトリの `package.json` の依存のうち足りないものだけを足す（版は固定のまま）。雛形の行を消さない。公開の npm にある同じ名前のものを代わりに入れない。`@hatch/space-sdk` の場所は Muse の版で違います（`/opt/hatch/…` や `/opt/muse/…`）。雛形の行をそのまま使い、このリポジトリの `package.json` の行で置き換えないでください。monaco-editor は、依存を持たない 0.52.2 にしてある。0.54.0 から後は marked を固定で求めるので、上げると依存の版がぶつかることがある。
5. 依存を入れる（プラットフォームの手順で）。
6. 空のデータベースに `drizzle/` の移行を当てる（プラットフォームのビルドの手順で）。ほかのデータベースのファイルを持ち込まない。
7. ビルドする。クライアントは `client/build.mjs`（SDK の `buildClient` を呼ぶだけ）で束ねる。monaco-vim の写し（先頭に許諾を付けたもの）は `client/src/vendor/` に入っているので、ビルドの前の準備は要らない（`client/vendor.mjs` は、部品の版を変えたときに写しを作り直すためのもの）。
8. `TEST.md` の項目を確かめる。

## SDK に頼っている所

次の動きは SDK とプラットフォームに頼っています。ビルドや動作でつまずいたら、ここから確かめてください。

- `ctx.db().batch` が使えること。
- アクションの request に `z.preprocess` を使っていることを、SDK が受け付けること。受け付けない場合は、`server/src/actions.ts` の `bounded` の中身を `return schema_;` にすると外せる（この 1 か所だけ。外すと、照合の前に入力全体の大きさで断る守りが無くなる。守りが弱くなることを分かったうえで外す）。外すと、platformVersion 29 以上では、入力欄に手書きした `maxLength` などがビルドの検査で断られることがあります。そのときは SDK の `actionFields` に置き換えてください。
- `ctx.db()` で `PRAGMA foreign_keys` が使えること（外部キーが有効でなければ、操作の記録に `foreignKeys` の error が残る）。
- `@hatch/space-sdk/pdf` の `PdfViewer` の引数（`src`・`ariaLabel`・`className`・`labels`）。
- `buildClient` が、CSS の中の `url()` で読む字形（Geist の woff2 と、monaco-editor の codicon の TTF）を扱えること。
- クライアントが `server/src/config.ts`・`policy.ts` を実行時に読み込めること。
- `buildClient` が、エディターの部品（`import()` で読み込む monaco-editor）を束ねられること。1 つの `main.js`（約 4.7 MB）にまとまり、後からの読み込みにはならない。
- `ctx.inference.complete`（チャット）
- `ctx.tool.web_search`（ブラウザの検索）
- サーバーからの外部への `fetch`（ブラウザのページ取得）

## 知っておくこと

- **公開の脆弱性の知らせがある版を使っています。** zod 4.4.3 と、monaco-editor 0.52.2 の中の DOMPurify 3.1.7 です。zod については、照合の前に入力の大きさを制限しています。新しい版に上げるかは、使う人が決めてください。
  - DOMPurify 3.1.7 に当たる知らせは、GitHub の公開の一覧（2026-12-30 に確認。取り下げられたものを除く）で 25 件です（high 1、medium 17、low 7）：GHSA-hrxw-jjj6-2g2j（high）、GHSA-qm7q-q8h9-jg8q、GHSA-mrv2-3pqr-j5jr、GHSA-c6gr-qvv4-5v3f、GHSA-6688-9rhm-gjv2、GHSA-55q2-fjhq-7xh7、GHSA-c2j3-45gr-mqc4、GHSA-cmwh-pvxp-8882、GHSA-vxr8-fq34-vvx9、GHSA-gvmj-g25r-r7wr、GHSA-rp9w-3fw7-7cwq、GHSA-x4vx-rjvf-j5p4、GHSA-76mc-f452-cxcm、GHSA-hpcv-96wg-7vj8、GHSA-r47g-fvhr-h676、GHSA-h7mw-gpvr-xq4m、GHSA-crv5-9vww-q3g8、GHSA-v9jr-rg53-9pgp、GHSA-39q2-94rc-95cp、GHSA-cjmm-f4jc-qw8r、GHSA-cj63-jhhr-wcxv、GHSA-h8r8-wccr-v5f2、GHSA-v2wj-7wpq-c8vv、GHSA-v8jm-5vwx-cfxm、GHSA-vhxf-7vqr-mrjg。
  - 束ねた中で DOMPurify を呼ぶのは、monaco-editor の `base/browser/markdownRenderer.js`（吹き出しなどの Markdown を表示するとき）と `base/browser/ui/button/button.js`（ボタンの名前が Markdown のとき）です。この Space が読み込むエディターの部品が、ファイルの中身や名前をそこへ渡す道は、コードを読んだ範囲では見当たりません（実行して確かめたものではありません）。
- Copy path（パスを写す操作）は入れていません。パスは「詳細」に出るので、選んで写せます。
- 回数の制限と、変更を 1 つずつ流す順番待ちは、サーバーの 1 つのプロセスの中だけで働きます。プロセスが複数になると、回数の制限はプロセスごとになり、同時の書き込みで容量の上限を超えることがあります（同じ名前が 2 つできないことは、データベースが守ります）。
- 束ねた `main.js` には、`importScripts` という文字が 4 か所残ります（Monaco が実行環境を見分ける判定と、ワーカーを作る道の中の文です。何もしない代わりを渡しているので、ワーカーは起こしません）。
- エディターは色分けと編集だけです。別スレッド（worker）の機能は入れていません。
- `host:/`（実行環境のファイル）は使えません。特権の読み取りは CPU・メモリ・稼働時間・ディスクの値だけです。
- 外への通信があります。ブラウザのページ取得（サーバー側）と検索、チャットの AI（Muse の推論）です。ブラウザの読み取り表示の画像と「そのまま表示」は、見ている人のブラウザが相手のサイトから直接読み込みます。CDN は使いません。
- Muse に『作業の始めに Muse OS の task_start を、終わりに同じ id で task_end を呼ぶ。45 分をこえる作業では同じ id で task_start を送り直す』と頼んでおきます。頼まないと、部屋は作業に反応しません。チャットの返答中は自動で反応します。部屋が動くのは、壁紙が「Museの部屋」（はじめの設定）のときだけです。
  [Muse Room](../../../muse-room) と両方入れている場合の頼み方は、[README](README.md) の「単独でも、2つ一緒でも使えます」を見てください。
- HTML 表示の見本は、Muse に `seedLocalHtmlSample` を呼ぶよう頼むと `v:/ローカルHTMLテスト` に 1 回だけ作られます。
