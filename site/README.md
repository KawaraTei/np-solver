# NP Solver の公開手順

## 2-7 トリプルドロー

[専用サイト](https://np-27td.hiyoko-typing.chatgpt.site/)の静的配布先は `dist`。リポジトリ直下から `node tools/viewer.mjs export-27td <27TD用チェックアウト>/dist` を実行する。専用の `index.html` と計算用のモジュール、スタイル、アイコンだけを書き出す。ブラウザのWeb Workerが計算するので、ホールデム用の `site/build.mjs` やチャットの設定は不要。公開後はトップページから第1ドローで1枚交換し、BBの選択に進めることを確認する。

## ホールデムと公開用チャット

ローカルのオフライン版と公開版は同じ計算データを使う。公開版は Sites の Worker で `/api/chat` を処理し、ブラウザには API キーを渡さない。画面に追加するファイルは `viewer/chat.js`、`chat.html`、`chat.css`、`chat-context.js`。

### 更新方法

1. Node.js 24 でリポジトリ直下から `npm ci --prefix site --ignore-scripts` を実行する。
2. [ホールデム](https://np-preflop.hiyoko-typing.chatgpt.site/)の既存プロジェクトを開く。`node tools/viewer.mjs export library <空の作業ディレクトリ> --holdem-only` で書き出し、確認したビュアーと対応する `data` の差分を公開用チェックアウトの `dist/client` に反映する。計算が変わらない更新では既存の配布データを維持する。古い静的配布用スクリプトで `dist` 全体を置き換えない。
3. `node site/build.mjs <Sitesチェックアウト>` で画面に共通のスクリプトを追加し、Worker と D1 のマイグレーションを用意する。正規の設定はチェックアウトの `.openai/hosting.json`。D1 バインド名は `DB`。適用済み SQL は編集せず、追加は `site/drizzle` に新規ファイルで置く。
4. `node tests/chat-lookup.mjs <Sitesチェックアウト>/dist/client` と `node tests/chat-worker.mjs <Sitesチェックアウト>/dist/client` で実際の計算データを検証する。Worker のテストは SQLite をメモリ上で使用し、外部 API は模擬する。
5. Sites の設定で `OPENAI_API_KEY` と `CHAT_OWNER_EMAIL` をシークレットとして登録する。後者は Sites の所有者として認証されたメールアドレスを使う。所有者変更時やメールアドレス変更時には更新が必要。保存・公開は通常の Sites の手順に従う。

### 認証とデータ

チャットを開くときと質問を送るときに、Sites が渡す認証情報をサーバーで照合する。上限、日付の区切り、利用モデルは `worker.js` に集約している。所有者は使用回数を記録しない。一般の利用者はサイト内ユーザーIDごとに、最後に利用した日本時間の日付と回数だけを D1 に保持する。質問を処理する前に1回を確保し、外部 API のエラーなどを捕捉した場合はその日の回数を戻す。

初回同意はブラウザに保存する。会話はページ内のメモリで管理し、直近3往復と送信時点の画面の選択情報を質問と一緒に送る。入力済みのハンド履歴本文やアカウントのメールアドレスを自動添付しない。学習目的の利用に限る。

`lookup.js` は公開済みのプリフロップ、通常のボード別、ターンとリバーの比較データを参照する。未収録の局面は別の局面で代用しない。独自に編集したリバーやブラウザで再計算したハンド別結果は画面の選択情報から参照する。任意の新規計算をサーバーで走らせる機能はない。
