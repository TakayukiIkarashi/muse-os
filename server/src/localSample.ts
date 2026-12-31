// ローカル HTML 表示のテスト用ファイル。一度だけ作り、持ち主が消したら
// 作り直さない（seedLocalHtmlSample）。style 要素・相対参照の CSS・
// style 属性・表・画像・別 HTML へのリンク・スクリプトの取り除きを
// 目で確かめられる内容にしてある。

export const LOCAL_SAMPLE_FOLDER = "ローカルHTMLテスト";

export const LOCAL_SAMPLE_FILES: { folders: string[]; name: string; content: string }[] = [
  {
    folders: [],
    name: "style.css",
    content: `/* 相対参照の CSS ファイルから読み込まれる見た目 */
body {
  font-family: "Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif;
  background-color: #fdf6ec;
  color: #33302a;
  margin: 24px;
  line-height: 1.7;
}
.card {
  background-color: #ffffff;
  border: 2px solid #e8975e;
  border-radius: 12px;
  padding: 16px 20px;
  margin: 16px 0;
}
table {
  border-collapse: collapse;
  margin: 12px 0;
}
th, td {
  border: 1px solid #c9b8a3;
  padding: 6px 14px;
}
th {
  background-color: #f3e2cd;
}
a {
  color: #b3541e;
}
.big {
  font-size: 20px;
  font-weight: bold;
}
`,
  },
  {
    folders: [],
    name: "pic.svg",
    content: `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#7ec8f7"/>
      <stop offset="1" stop-color="#e8f6ff"/>
    </linearGradient>
  </defs>
  <rect width="480" height="270" fill="url(#sky)"/>
  <circle cx="400" cy="55" r="32" fill="#ffd94d"/>
  <ellipse cx="110" cy="60" rx="55" ry="20" fill="#ffffff"/>
  <ellipse cx="150" cy="48" rx="40" ry="17" fill="#ffffff"/>
  <path d="M0 270 L140 130 L260 270 Z" fill="#5da85f"/>
  <path d="M170 270 L320 105 L480 270 Z" fill="#3f7d46"/>
  <path d="M320 105 L355 145 L338 152 L320 138 L302 152 L286 144 Z" fill="#ffffff"/>
  <text x="24" y="248" font-size="26" font-weight="bold" fill="#ffffff">ローカル画像 pic.svg</text>
</svg>
`,
  },
  {
    folders: [],
    name: "index.html",
    content: `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>ローカルHTMLテスト</title>
<link rel="stylesheet" href="style.css">
<style>
  .hero {
    background-color: #2f4a3c;
    color: #fdf6ec;
    text-align: center;
    padding: 28px 16px;
    border-radius: 16px;
  }
  .hero h1 { margin: 0; font-size: 34px; }
  .note { color: #8a6d3b; font-size: 13px; }
</style>
<script>
  alert("このスクリプトは実行されません");
  document.write("<p>スクリプトで書いた文字</p>");
</script>
</head>
<body>
<div class="hero">
  <h1>ローカルHTMLテスト</h1>
  <p>ワークスペース内の HTML をブラウザで開いています</p>
</div>

<p style="color: #c0392b; font-size: 22px; font-weight: bold;">style 属性で赤く大きくした段落です</p>
<p>この段落は <a href="style.css">style.css</a> の見た目（背景色・文字色・行間）で出ています。
<span class="big">class の指定</span>も効きます。</p>

<div class="card">
  <h2>表のテスト</h2>
  <table>
    <tr><th>項目</th><th>内容</th><th>状態</th></tr>
    <tr><td>見出し</td><td>h1〜h6</td><td style="background-color: #d9f2d9;">OK</td></tr>
    <tr><td>表</td><td>table / th / td</td><td style="background-color: #d9f2d9;">OK</td></tr>
    <tr><td>スクリプト</td><td>alert と document.write</td><td style="background-color: #f8d7da;">実行しない</td></tr>
  </table>
</div>

<h2>画像のテスト</h2>
<p><img src="pic.svg" alt="山と太陽の絵" width="360"></p>

<h2>リンクのテスト</h2>
<ul>
  <li><a href="page2.html">page2.html へ（同じフォルダ）</a></li>
  <li><a href="sub/page3.html">sub/page3.html へ（下のフォルダ）</a></li>
  <li><a href="https://example.com/">外部サイトの例</a></li>
  <li><a href="missing.html">missing.html（無いファイル）</a></li>
</ul>

<h2>箇条書きと番号付き</h2>
<ol>
  <li>アドレス欄に v:/ローカルHTMLテスト/index.html と入れる</li>
  <li>ファイルアプリで index.html を開く</li>
  <li>リンクを押して移動し、戻るボタンで戻る</li>
</ol>

<blockquote>引用文です。blockquote の余白が出ています。</blockquote>

<pre>整形済みテキスト
  インデントもそのまま
    pre 要素です</pre>

<hr>

<h2>フォームのテスト</h2>
<form action="page2.html">
  <p><label>名前 <input type="text" value="山田 太郎"></label></p>
  <p><label><input type="checkbox" checked> チェック済み</label>
     <label><input type="checkbox"> 未チェック</label></p>
  <p><button type="submit">送信ボタン（押せません）</button></p>
</form>

<p class="note">スクリプトは取り除かれて実行されません。上の注意書きに数が表示されます。</p>
</body>
</html>
`,
  },
  {
    folders: [],
    name: "page2.html",
    content: `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>2ページ目</title>
<style>
  body { background-color: #eef4ff; color: #22304a; margin: 24px; font-family: sans-serif; }
  h1 { color: #2456a6; border-bottom: 3px solid #2456a6; padding-bottom: 6px; }
  .box { background-color: #ffffff; padding: 14px 18px; border-radius: 10px; }
</style>
</head>
<body>
<h1>2ページ目です</h1>
<div class="box">
  <p>style 要素だけで見た目を付けたページです。背景が薄い青になっています。</p>
  <p><img src="pic.svg" alt="山と太陽の絵" width="240"></p>
  <p><a href="index.html">index.html へ戻る</a> ／ <a href="sub/page3.html">sub/page3.html へ</a></p>
</div>
</body>
</html>
`,
  },
  {
    folders: ["sub"],
    name: "page3.html",
    content: `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>3ページ目（sub）</title>
</head>
<body style="background-color: #f3eefc; margin: 24px; font-family: sans-serif; color: #35224a;">
<h1 style="color: #6b3fa0; text-align: center;">3ページ目（sub フォルダ）</h1>
<p style="text-align: center;">../ で上のフォルダへ戻るリンクと画像のテストです。</p>
<p style="text-align: center;"><img src="../pic.svg" alt="山と太陽の絵" width="280"></p>
<p style="text-align: center;">
  <a href="../index.html">../index.html へ</a> ／ <a href="../page2.html">../page2.html へ</a>
</p>
</body>
</html>
`,
  },
];
