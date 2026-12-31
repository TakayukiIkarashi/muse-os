import { CONFIG } from "../../../../server/src/config";
import { KIND_LABEL } from "../../lib/format";
import { allApps } from "../catalog";

export function AboutSettings() {
  return (
    <div className="settings-list">
      <div className="setting setting-wide">
        <span>
          {CONFIG.osName} <span className="num">{CONFIG.version}</span>
        </span>
        <small>仕様の版 {CONFIG.specVersion}</small>
        <p>
          これは Muse の Space の中で動く、デスクトップ風の作業場所です。本物の OS ではありません。扱えるのはこの Space
          に保存したファイルだけで、あなたの端末や実行環境のファイルには触れません（host:/ は使えません）。
        </p>
      </div>
      <div className="setting setting-wide">
        <span>登録されているアプリ</span>
        <table className="breakdown">
          <thead>
            <tr>
              <th>名前</th>
              <th>開く種類</th>
            </tr>
          </thead>
          <tbody>
            {allApps().map((app) => (
              <tr key={app.id}>
                <td>{app.name}</td>
                <td>
                  {[...app.opensFileTypes, ...(app.alsoOpens ?? [])].map((t) => KIND_LABEL[t] ?? t).join("、") || "なし"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="setting setting-wide">
        <span>できないこと</span>
        <ul className="limits">
          <li>エディターは色分けと編集だけです。補完や文法の検査（別スレッドの機能）は入れていません。</li>
          <li>PDF の表示は、Muse の部品が受け持ちます。</li>
          <li>フォルダのドラッグでのアップロードと、ZIP の展開はできません。</li>
          <li>動画と音声を再生できるかは、お使いのブラウザが対応する形式かで決まります。</li>
        </ul>
      </div>
    </div>
  );
}
