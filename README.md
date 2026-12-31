# Muse OS

**使うには、Muse の Space（TypeScript）が必要です。** くわしくは「[動く環境](#動く環境)」を見てください。

## これは何か

Muse の中で動く、デスクトップ風の画面です。窓、ファイル、エディター、ターミナル、ブラウザ、チャット、3D の部屋の壁紙があります。画面は持ち主だけが使えます。

画面の言葉は日本語だけです。検索も日本語向けです（language_code は ja）。

## 単独でも、2つ一緒でも使えます

- **単独で使う**：Muse OS だけで使えます。部屋の壁紙も入っているので、[Muse Room](../../../muse-room) は無くてもかまいません。
- **一緒に使う**：2つが直接つながるわけではありません。Muse が両方に「作業の始め・終わり」を知らせると、両方の部屋の住人が一緒に動きます。Muse には、次の文をそのまま使って頼めます。

  > 作業を始めるときに Muse OS と Muse Room の両方の task_start を、終わったら両方の task_end を、同じ id で呼んでください。45 分をこえる作業では、同じ id で両方の task_start を送り直してください。

- Muse OS の部屋が動くのは、壁紙が「Museの部屋」（はじめの設定）のときだけです。Muse OS のチャットで返答している間に自動で動くのは、Muse OS の部屋だけです。

## 動く環境

- Muse の Space（TypeScript）を作れるアカウントと、WebGL 2 が使えるブラウザが要ります（3D の部屋の表示に使います）。プログラムは Muse の中で動くので、PC の種類や、PC の中のファイル・設定には頼りません。
- Muse が無い PC だけでは動きません。依存の `@hatch/space-sdk` は Muse の中にだけあり、このリポジトリには同梱していないため、手元の PC だけでは組み立てもできません。
- 本物の Muse での組み立てと動作は、この公開版ではまだ確かめていません（代わりの部品で画面を確認しただけです）。

## 入れ方

Muse で新しい非公開の TypeScript Space を作り、このリポジトリの中身を置いてビルドします。手順は [INSTALL.md](INSTALL.md)、確かめる項目は [TEST.md](TEST.md) にあります。

## 外への通信

- ブラウザ：ページの取得（サーバー側）と検索。読み取り表示の画像と「そのまま表示」は、見ている人のブラウザが相手のサイトから直接読み込みます。
- チャット：Muse の AI（推論）の呼び出し。
- ブラウザは内部アドレスを、書き方で分かる代表的なものだけ断ります。内部を指すドメイン名、IPv4 を埋め込んだ IPv6（::ffff:…）、100.64.0.0/10 などは防げません。

## 非公式

Muse の名前と、部屋の住人 Jolly のキャラクターの権利は Meta にあり、このリポジトリの MIT の対象外です。このリポジトリは非公式で、Meta とは関係がなく、承認も受けていません。元にしたものと部品の許諾は [NOTICE.md](NOTICE.md)、このリポジトリの許諾は [LICENSE](LICENSE) にあります。

## English

An unofficial desktop-style space for Muse (windows, files, editor, terminal, browser, chat, 3D room wallpaper). It requires a Muse TypeScript Space: `@hatch/space-sdk` exists only inside Muse and is not included. See INSTALL.md (Japanese). The UI is in Japanese only. The browser fetches external pages and searches, and chat calls Muse's model. Only obvious internal addresses are blocked; domain names that resolve to internal addresses, IPv4-mapped IPv6 addresses and 100.64.0.0/10 are not. The name Muse and the Jolly character belong to Meta and are not covered by this repository's MIT License. This repository is unofficial and not affiliated with or endorsed by Meta. MIT License.

Muse OS works on its own: it already includes a room wallpaper, so [Muse Room](../../../muse-room) is not required. To use both, ask Muse to call task_start on both Muse OS and Muse Room when it starts a task and task_end on both when it finishes, with the same id, and to re-send task_start to both with the same id on tasks longer than 45 minutes. The two do not connect to each other directly. Only the Muse OS room reacts automatically while the Muse OS chat is replying. The Muse OS room is shown only while its wallpaper is set to the room (the default).

You need an account that can create Muse TypeScript Spaces, and a browser with WebGL 2 (for the 3D room). The code runs inside Muse, so it does not depend on your kind of PC or on files or settings on it. It does not run on a PC without Muse. Building and running this public version on real Muse has not been verified yet (only the screens were checked, with stand-in parts).
