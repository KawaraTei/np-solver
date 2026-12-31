# NP Solver の公開手順

## 2-7 トリプルドロー

[専用サイト](https://np-27td.hiyoko-typing.chatgpt.site/)の静的配布先は `dist`。リポジトリ直下から `node tools/viewer.mjs export-27td <27TD用チェックアウト>/dist` を実行する。専用の `index.html` と計算用のモジュール、スタイル、アイコンだけを書き出す。ブラウザのWeb Workerが計算するので、ホールデム用の `site/build.mjs` やチャットの設定は不要。公開後はトップページから第1ドローで1枚交換し、BBの選択に進めることを確認する。

## ホールデムと公開用チャット

ローカルのオフライン版と公開版は同じ計算データを使う。公開版は Sites の Worker で `/api/chat` を処理し、ブラウザには API キーを渡さない。画面に追加するファイルは `viewer/chat.js`、`chat.html`、`chat.css`、`chat-context.js`。

### 配信用データの更新

Node.js 24 でリポジトリ直下から `npm ci --prefix site --ignore-scripts` を実行する。初回は Cloudflare で R2 を有効化し、Wrangler でログインする。配信用 Worker と専用バケット名は [cloud/wrangler.json](cloud/wrangler.json) で指定する。バケットは非公開の Standard とし、Worker が読み出す公開用データだけを保存する。再開用ファイルや計算キャッシュは含めない。

1. `node tools/viewer.mjs export library <空の出力先> --holdem-only` で書き出す。初回移行時は公開内容を維持するため、現行の Sites チェックアウトの `dist/client` を出力先として読み取る。再エクスポートは不要。
2. `node tests/chat-lookup.mjs <出力先>` と `node tests/chat-worker.mjs <出力先>` で検索を確認する。
3. `node site/cloud/pack.mjs <出力先>/data .local/cloud-store` で配布ファイルをまとめる。表示された `release` が新版の ID。ファイル名で分けた各パックには内容のハッシュを使い、索引に位置と長さを記録する。
4. `node site/cloud/upload.mjs .local/cloud-store <新版ID> [旧版ID]` を実行する。旧版 ID は稼働中の配信 URL の `/v1/current` で確認し、初回は省略する。旧版と共通のパックは再利用する。変更分を R2 から読み戻して照合し、最後に索引を保存する。この時点では現行版を切り替えない。
5. `node site/node_modules/wrangler/bin/wrangler.js deploy --config site/cloud/wrangler.json --var RELEASE:<新版ID>` で切り替える。出力された HTTPS の workers.dev URL で `node tests/cloud-data.mjs <配信URL> <出力先>/data <新版ID>` を実行する。問題時は旧版 ID で再デプロイする。開いている画面とチャットが同じ版を引き続き使えるように旧版を残す。

同じ形式で計算結果だけを更新する場合は Sites を再公開する必要はない。新しい形式に変更する場合はビュアーとチャットの対応を先に確認する。

### Sites の更新

1. [ホールデム](https://np-preflop.hiyoko-typing.chatgpt.site/)の既存プロジェクトを開く。初回は配信確認後に `dist/client/data` をチェックアウト外へ退避し、ルートの `data-origin.txt` に確定した配信 URL を末尾のスラッシュなしで保存する。以後、画面の変更を `dist/client` に反映する際も `data` は含めない。
2. `node site/build.mjs <Sitesチェックアウト>` でビュアーとチャットの参照先を同期し、Worker と D1 のマイグレーションを用意する。正規の設定はチェックアウトの `.openai/hosting.json`。D1 バインド名は `DB`。適用済み SQL は編集せず、追加は `site/drizzle` に新規ファイルで置く。
3. `node tests/chat-worker.mjs <Sitesチェックアウト>/dist --hosted` でビルド済み Worker から配信データを参照できることを確認する。テストは SQLite をメモリ上で使用し、OpenAI API は模擬する。
4. Sites の設定で `OPENAI_API_KEY` と `CHAT_OWNER_EMAIL` をシークレットとして登録する。後者は Sites の所有者として認証されたメールアドレスを使う。所有者変更時やメールアドレス変更時には更新が必要。保存・公開は通常の Sites の手順に従う。

### 認証とデータ

チャットを開くときと質問を送るときに、Sites が渡す認証情報をサーバーで照合する。上限、日付の区切り、利用モデルは `worker.js` に集約している。所有者は使用回数を記録しない。一般の利用者はサイト内ユーザーIDごとに、最後に利用した日本時間の日付と回数だけを D1 に保持する。質問を処理する前に1回を確保し、外部 API のエラーなどを捕捉した場合はその日の回数を戻す。

初回同意はブラウザに保存する。会話はページ内のメモリで管理し、直近3往復と送信時点の画面の選択情報を質問と一緒に送る。入力済みのハンド履歴本文やアカウントのメールアドレスを自動添付しない。学習目的の利用に限る。

`lookup.js` は公開済みのプリフロップ、通常のボード別、ターンとリバーの比較データを参照する。未収録の局面は別の局面で代用しない。独自に編集したリバーやブラウザで再計算したハンド別結果は画面の選択情報から参照する。任意の新規計算をサーバーで走らせる機能はない。
