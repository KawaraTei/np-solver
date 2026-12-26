# NP Solver

NLテキサスホールデムのプリフロップをPCでまとめて計算し、ブラウザで戦略、ハンド別EV、実効スタックごとの差を見るためのソフトです。6人卓キャッシュのNL50を基準にしています。

## 使い始める

Windowsでは [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0) と [Node.js](https://nodejs.org/) が必要です。開発時は .NET SDK 10.0.300 と Node.js 24 を使いました。

1. [Solve-NL50.cmd](Solve-NL50.cmd) で計算します。初回は勝率の集計とフロップ以降の計算に時間がかかります。途中で止めた場合は同じコマンドで完了済みの条件から再開できます。
2. [Open-Viewer.cmd](Open-Viewer.cmd) を起動します。Chromeが見つかれば自動で開きます。手動の場合は [ローカルビュアー](http://127.0.0.1:7361/) を開きます。閲覧中はウィンドウを開いておき、終了時は Ctrl+C を押します。
3. スタックとオープン位置を選び、13×13の表でハンドを選択します。アクション名で頻度を絞り、EVボタンで期待値に切り替えられます。「数値を比較」では同じ判断をスタック別に見られます。

| 計算の種類 | 見られる判断 |
| --- | --- |
| 基本・SBリンプ | UTG・HJ・CO・BTN・SBからのオープン、後続席の3ベット、BBのコール、4ベット、オールイン。SBのリンプ、BBのチェックとアイソレイズ、リンプ・リレイズ |
| コールドコール・スクイーズ | CO・HJ・UTGからのオープンに対するBTNの初手、BTNコール後のBB、スクイーズに対するオープナーとBTN、その後の再レイズ・オールイン。BTNの3ベット後にBBが参加する分岐も収録 |

3人の表では「vs SQ」でBBのスクイーズに直面した席を表示します。「次の局面」は、その後にもプリフロップの判断がある選択肢への移動ボタンです。現在の席の全選択肢はハンドの頻度表にあります。リンクアイコンで局面を共有できます。星はこのブラウザのお気に入りに保存します。

## 計算条件

標準の設定元は [config/nl50.json](config/nl50.json) です。100bb、90bb、20〜80bbの5bb刻みを収録対象にしています。ブラインドは0.5/1bb、アンティなし。フロップに進んだポットには5%、上限4bbのレーキを適用します。オープン額はUTG/HJ/CO/BTN/SBの順に2/2/2.3/2.5/3bbです。NL50の比較基準には[GTO Wizardの公開設定](https://blog.gtowizard.com/status-and-info-about-our-solutions/)を使いました。実際のレーキや上限は[ルームや参加人数](https://www.pokerstars.com/poker/room/rake/)で変わります。

- レイズの金額には投入済みのチップを含みます。コールとリンプは追加額を表示します。BBのアイソレイズは合計4bb、スクイーズはオープン額の5倍としました。
- 「全体」はその局面に到達したレンジの平均です。個別の残存率は、その手札で本人が前の選択を取る確率です。0.5%未満をレンジ外と表示します。
- EVはその場でフォールドする場合を0bbとした差です。BBがリンプにチェックできるときは、投入済みのブラインドを除いた今後の収支です。
- 同じハンドでもモデルによって選べる行動が異なります。基本モデルは1人が参加すると後続の席を閉じ、3人のモデルは基本モデルのオープンレンジを固定して別に解きます。フロップとリバーでは強さを分類してベットを計算し、ターン単独の判断は省略します。

結果は簡略化したゲームでの推定値です。6人全員の完全な均衡を保証する指標はありません。小さなEV差、到達率の低い局面、短いスタックでのサイズ制限には特に注意してください。計算方法と誤差の読み方は [計算モデルと検証](docs/model.md) を参照してください。

## コマンドと再計算

リポジトリのルートで実行します。標準設定の初回計算にはCPUを使います。追加のパッケージや外部の戦略データの取得は不要です。

```powershell
dotnet run -c Release --project src/NpSolver -p:UseSharedCompilation=false -- solve config/nl50.json library .local/cache
node tools/viewer.mjs check library
node tools/viewer.mjs serve library 7361
```

特定の条件を試す際は設定ファイルを別名でコピーし、出力先も分けてください。例えば `stacks` を `[100]`、`seats` を `["BTN"]` とし、`threeWay` を削除するとBTNの100bbだけを計算します。3人の分岐を使うときは `threeWay.lines` のオープナーを `seats` に含めます。同じ計算用キャッシュを共有できます。

```powershell
dotnet run -c Release --project src/NpSolver -- solve config/experiment.json .local/experiment .local/cache
node tools/viewer.mjs serve .local/experiment 7362
```

- `workers` は同時実行数の上限です。PCをほかの作業にも使う場合は小さくしてください。
- `library/data/index.json` が閲覧対象を決めます。設定や計算方式が変わった結果は別のファイルになります。以前のファイルは自動削除しません。
- `.local/cache` は再生成可能な計算用データです。ビュアーの閲覧には不要です。
- `node tools/viewer.mjs export library .local/site` で静的配布用ファイルを生成します。空の専用ディレクトリを使い、生成したディレクトリの中身だけを静的ホストへ配置してください。スマホには公開ページのURLを共有します。ローカルサーバーは同じPC内からのアクセスに限定しています。

開発の優先度と検証状況は [GitHub Issues](https://github.com/KawaraTei/np-solver/issues) で管理しています。
