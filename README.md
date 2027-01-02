# NP Solver

## テキサスホールデム

NLテキサスホールデムの局面をPCで計算し、[ブラウザで閲覧](https://np-preflop.hiyoko-typing.chatgpt.site/)できます。公開版にはプリフロップの戦略・EVと、[BTN対BBの13ボード](https://np-preflop.hiyoko-typing.chatgpt.site/boards.html)を収録しています。フロップからリバーまで進み、双方のレンジを手直しして[リバーを解析](docs/river.md)できます。

[192フロップで見る先読みの効果](https://np-preflop.hiyoko-typing.chatgpt.site/feedback)では、出現率順に16種類のフロップを選び、リバーでベットできるとBTNのCBやBBの対応がどう変わるかを比較できます。[BBのコールと3ベット](https://np-preflop.hiyoko-typing.chatgpt.site/feedback#pre/BB/25/1/87o)では、コール後のEV差を反映する割合を切り替えられます。[リバー再解析](https://np-preflop.hiyoko-typing.chatgpt.site/feedback#pre/BB/river/1)では、新しいレンジで32例を解き直した前後の頻度とEVを比較できます。

[検証レポート](docs/feedback.md) ｜ [プリフロップの一致率が下がる理由](docs/feedback-preflop.md) ｜ [リバー再解析後のBB](docs/feedback-river.md) ｜ [再計算手順](docs/feedback-method.md)

[全1,755フロップで見るBBのコールEV](docs/raised-srp.md)では、ターンとリバーで両席にレイズを許し、通常と更新後のレンジで[新規コール22ハンドの採算](benchmarks/raised-paired-added-nl50-100.csv)を比較しています。32フロップではCBを33%だけにした場合と3サイズから選ぶ場合の差も測りました。

[プリフロップへの反映結果](docs/raised-preflop.md) ｜ [BB全169ハンドのCSV](benchmarks/raised-preflop-nl50-100.csv) ｜ [13×13の比較表を開く](docs/raised-preflop.md#アクション表を開く)

[プリフロップと全1,755フロップを交互に解いた結果](docs/raised-cycle.md)では、65o・53oがフォールドに変わった後もBBのレンジが動く理由を調べました。[6回分のアクション表](docs/raised-cycle.md#アクション表を開く) ｜ [ハンドごとの頻度とEV](benchmarks/raised-cycle-hands-nl50-100.csv)

[BTN対BBの3ベットポット](docs/raised-three.md)では、通常表と第6回の両レンジで全1,755フロップを解き、T9oとQ3sのEVが逆転した理由と、KQoを全コール・全3ベットにしたときの影響を調べました。[全169ハンドの比較](benchmarks/raised-three-comparison-nl50-100.csv) ｜ [BTNの22とLJの55・66のオープン頻度](docs/raised-openings.md)

[ターン・リバー比較](https://np-preflop.hiyoko-typing.chatgpt.site/runouts#k-nine/As/2c/0)では、13フロップでターン49枚と続くリバー48枚を選べます。13×13のアクション表からベットやレイズをたどり、手札・スート別の頻度とEVを確認できます。同じリバーでターンの両者チェックとベット・コールを比べるには、上部で経路を切り替えます。[実例と再計算手順](docs/runouts.md)

[ハンド履歴](https://np-preflop.hiyoko-typing.chatgpt.site/boards#import)にPokerStarsの英語テキストを貼り付けるか、ファイルを選ぶと近いフロップが開けます。ボードの3〜5枚だけでも検索できます。[履歴と収録表の違い](docs/postflop.md#ハンド履歴から表を開く)を確認し、見返したいアクションを押してください。

フロップで使う手を調べるには、[13ボードの先読み解説](https://np-preflop.hiyoko-typing.chatgpt.site/boards#a-high/cb/0/guide/list)からボードと座席を選びます。リバーでベットできるとBTNのCBやBBのチェックレイズがどう変わるかを、[役・ドロー別](https://np-preflop.hiyoko-typing.chatgpt.site/boards#a-high/cb/0/boards//sizes)やスート付きの2枚で確認できます。[通常のアクション表](docs/postflop.md)と[比較用の計算](docs/horizon.md)では、使えるベットと先読みの範囲が異なります。

- [Q♦J♥T♠のBTN](https://np-preflop.hiyoko-typing.chatgpt.site/boards#broadway/cb/0/guide)でJ♠8♦とJ♠8♣を選び、「全アクションのEV（bb）」を開くと、125%のCB率に大差があってもチェックとのEV差が小さい例を確認できます。
- [K♥8♥3♣のBB](https://np-preflop.hiyoko-typing.chatgpt.site/boards#k-high/cb/0/guide/raise)ではA♥5♥とA♥5♣の「CB額別」を開くと、受ける額が変わった分と同じ額への応答が変わった分を見比べられます。[9♥4♠4♣のBB](https://np-preflop.hiyoko-typing.chatgpt.site/boards#low-pair/cb/0/guide/raise)では75%に対してJ♥T♥とA♦5♦で判断が逆に動きます。

[BB応答](https://np-preflop.hiyoko-typing.chatgpt.site/boards#k-nine/cb/0/boards//replies)では、全CBへのレイズ率と33%・75%・125%それぞれへのレイズ率を比べられます。フロップの行を押すと、受けた額の構成と同じ手での選択がそれぞれ何ポイント変化に寄与したかが分かります。

[プリフロップの画面](https://np-preflop.hiyoko-typing.chatgpt.site/#100/BTN-BB/A7o)上部の「サイズ表」から[100bbの15組](docs/sizing.md#100bbの15組で1額ずつ選ぶ)を選べます。相手別の3ベット・4ベットや自分の席で額を統一した場合のEV差を調べられます。BTN対BBでは、標準の13bb → 27bbと計算候補の12bb → 21.5bbで[A5sや65sの使い方](docs/accuracy.md#btn対bbの額を変えるとどの手が動くか)が変わります。

標準の6人卓NL50は、17スタック × 9種類と100bbの詳細4種類で157条件です。初回の共通キャッシュは約3.72GiBです。100bbの詳細は1条件でも数時間かかる場合があります。短時間で試すなら[計算対象を絞れます](#コマンドと再計算)。

## 2-7 トリプルドロー（27TD）

[2-7 トリプルドロー専用サイト](https://np-27td.hiyoko-typing.chatgpt.site/)では固定リミットのヘッズアップをブラウザ内で計算します。配札から最終ベットまで進み、交換枚数や残すカードごとのEVを比較できます。[計算方法と近似の範囲](docs/27td.md)

## 使い始める

### 2-7 トリプルドロー

Node.jsで `node tools/viewer.mjs serve library 7361` を実行し、[27TDを開きます](http://127.0.0.1:7361/27td.html)。[単体HTML](docs/27td.md)も作れます。ホールデムの事前計算は不要です。

### ホールデム

Windowsでは [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0) と [Node.js](https://nodejs.org/) が必要です。開発時は .NET SDK 10.0.300 と Node.js 24 を使いました。

1. プリフロップ集は [Solve-NL50.cmd](Solve-NL50.cmd)、ボード別の表は [Solve-Boards.cmd](Solve-Boards.cmd) で計算します。ボードだけ試す場合は PowerShell で `.\Solve-Boards.cmd a-high` と指定できます。初回は共通の前処理に時間がかかります。中断した場合は同じコマンドで再開します。プリフロップは[保存された反復](docs/model.md#長い計算の保存と再開)、ボード別は計算済みのストリートを再利用します。
2. [Open-Viewer.cmd](Open-Viewer.cmd) を起動します。Chromeが見つかれば自動で開きます。手動の場合は [ローカルビュアー](http://127.0.0.1:7361/) を開きます。閲覧中はウィンドウを開いておき、終了時は Ctrl+C を押します。
3. スタックとオープン位置を選び、13×13の表でハンドを選択します。アクション名で頻度を絞り、EVボタンで期待値に切り替えられます。「数値を比較」では同じ判断をスタック別に見られます。
4. 「リバー解析」でプリフロップの経路を選び、ボード5枚と両者のレンジ、ポット、残りスタックを設定して「計算する」を押します。入力条件をブラウザに保存したり、JSONでPCとスマホの間を移したりできます。
5. [サイズ比較](docs/sizing.md)を収録した場合は、上部の「サイズ表」から100bbの3ベットと4ベットの候補を確認できます。行を押すとほかの額とのEV差が開きます。「この候補のレンジ」または表の4B額を押すと、その設定専用のハンド表が開きます。通常のレンジ表は標準額で計算しています。

| 計算の種類 | 見られる判断 |
| --- | --- |
| ボード別 | 100bb・BTN 2.5bbにBBがコールしたポット。ボードを選び、チェック・ベット・レイズからリバーまで進む。役・ドロー・ブロッカーごとの使用率と構成比、スート別の勝率やEVを確認 |
| [先読み解説](https://np-preflop.hiyoko-typing.chatgpt.site/boards#a-high/cb/0/guide/list) | スマホではフロップの表の上から開く。リバーでのベットを許したときのCB率やBBのレイズ率の差で並べ、代表的な手札を選んで頻度とEVを確認 |
| [リバーの先読み比較](docs/horizon.md) | ボード一覧から、ベット候補を絞って解いた2条件を開く。リバーでベットできるとフロップのCB・応答がどう変わるかを、役、ドロー、同じ2枚で比較 |
| [先読みの効果](docs/feedback.md) | ボード一覧の「192フロップの比較」から開く。種類、ボード、アクション、手札の順に絞る。プリフロップでは反映前・25%・50%・100%で同じ手を比較 |
| 100bb詳細 | 初手から後続席の応答をまとめて計算。オープン5席と、BTN・SB・BBが最初に応じる12局面で、公開図とのアクション別の差と該当ハンドを確認。BBは全員が降りればブラインドを獲得するため、オープンの判断はありません |
| 基本・SBリンプ | LJ・HJ・CO・BTN・SBからのオープン、後続席の3ベット、BBのコール、4ベット、オールイン。SBのリンプ、BBのチェックとアイソレイズ、リンプ・リレイズ |
| コールドコール・スクイーズ | BTNオープンにSBが応じる場合と、CO・HJ・LJオープンにBTNが応じる場合。コール後のBB、スクイーズへの応答、その後の再レイズ・オールイン。SBやBTNの3ベット後にBBが参加する分岐も収録 |
| リバー解析 | 2人のチェック、複数サイズのベットとレイズ、コール、オールイン。スート別の戦略、エクイティ、各アクションのEVと最適応答による改善幅 |

3人の表では「vs SQ」でBBのスクイーズに直面した席を表示します。「次の局面」は、その後にもプリフロップの判断がある選択肢への移動ボタンです。現在の席の全選択肢はハンドの頻度表にあります。リンクアイコンで局面を共有できます。星はこのブラウザのお気に入りに保存します。

## 計算条件

標準の設定元は [config/nl50.json](config/nl50.json) です。20〜80bbの5bb刻みと90・100・150・200bbを収録対象にしています。ブラインドは0.5/1bb、アンティなし。フロップに進んだポットには5%、上限4bbのレーキを適用します。オープン額はLJ/HJ/CO/BTN/SBの順に2/2/2.3/2.5/3bbです。NL50の比較基準には[GTO Wizardの公開設定](https://blog.gtowizard.com/status-and-info-about-our-solutions/)を使いました。実際のレーキや上限は[ルームや参加人数](https://www.pokerstars.com/poker/room/rake/)で変わります。

- レイズの金額には投入済みのチップを含みます。コールとリンプは追加額を表示します。BBのアイソレイズは合計4bb。100bbでは席の組により3ベット額を指定し、BTN 2.5bbにBBは13bb、BTNの4ベットは27bbです。100bb詳細のスクイーズは直接の3ベット額にオープン1回分を加えます。オープンを固定した3人の表では従来の5倍です。
- 「到達時」はその局面に到達したレンジの平均です。個別の残存率は、その手札で本人が前の選択を取る確率です。0.5%未満をレンジ外と表示します。
- EVはその場でフォールドする場合を0bbとした差です。BBがリンプにチェックできるときは、投入済みのブラインドを除いた今後の収支です。選択後の自分の平均戦略も含めた値です。[後続の選択だけを最適化した場合との比較](docs/model.md#まれなアクションのev)もできます。
- 基本表はオープナーに1人が応じると後続の席を閉じます。100bb詳細は最大3人まで参加でき、先にオープンする判断も更新します。SBの初手は基本表と共通です。オープンを固定した3人の表は基本表のレンジを使います。
- 100bbで2人がフロップに進むと、公開されたフロップを4群に分け、ターンのベットまで含めて3ストリートを計算します。他のスタックや3人のまま進む場合はフロップとリバーでベットします。

結果は簡略化したゲームでの推定値です。6人全員の完全な均衡を保証する指標はありません。小さなEV差、到達率の低い局面、短いスタックでのサイズ制限には特に注意してください。計算方法と誤差の読み方は [計算モデルと検証](docs/model.md) を参照してください。

## コマンドと再計算

リポジトリのルートで実行します。標準設定の初回計算にはCPUを使います。追加のパッケージや外部の戦略データの取得は不要です。

```powershell
dotnet run -c Release --project src/NpSolver -p:UseSharedCompilation=false -- solve config/nl50.json library .local/cache
node tools/viewer.mjs check library
node tools/viewer.mjs serve library 7361
```

計算対象を絞るには最後にスタックまたは「スタック-木の名前」を指定します。下の例は100bbのBTN基本表と20bbのBTN・SB・BBを計算します。固定オープンに必要な20bbのBTN基本表も自動で計算します。深さだけなら `100` のように指定します。同じ設定で既に検証できた別の木は一覧に残ります。

```powershell
dotnet run -c Release --project src/NpSolver -- solve config/nl50.json library .local/cache 100-BTN 20-BTN.SB.BB
```

ボード別の通常表を `.\Solve-Boards.cmd` で作成後、`.\Solve-Horizon.cmd --plan --all` で3サイズの先読み比較が未収録のボードを確認できます。`.\Solve-Horizon.cmd --all` で該当分だけを順番に計算します。開発PCではリバーのベットを含む1例に約5.5GiBのメモリを使います。

設定値そのものを変える際は設定ファイルを別名でコピーし、出力先も分けてください。3人の分岐を使うときは `threeWay.lines` のオープナーを `seats` に含めます。同じキャッシュで複数のプロセスを動かすときは[配札表のメモリ共有](docs/model.md#複数の計算で同じ配札表を読む場合)を利用できます。

```powershell
dotnet run -c Release --project src/NpSolver -- solve config/experiment.json .local/experiment .local/cache
node tools/viewer.mjs serve .local/experiment 7362
```

- `workers` は同時実行数の上限です。PCをほかの作業にも使う場合は小さくしてください。
- `dotnet run -c Release --project src/NpSolver -- cache config/nl50.json .local/cache 100` で、100bb用の前処理だけを先に実行できます。`solve` から始めても不足分は自動で作ります。前処理を中断した場合は未完成のファイルを最初から作り直します。
- `library/data/index.json` が閲覧対象を決めます。設定や計算方式が変わった結果は別のファイルになります。以前のファイルは自動削除しません。
- `.local/cache` は再生成可能な計算用データです。ビュアーの閲覧には不要です。
- ローカルでは `node tools/viewer.mjs export library .local/site` で両ゲームをまとめて書き出せます。プリフロップ画面と27TDの左上のゲーム名から切り替えます。ローカルサーバーは同じPC内からのアクセスに限定しています。
- 公開時はホールデムを `node tools/viewer.mjs export library .local/holdem --holdem-only`、27TDを `node tools/viewer.mjs export-27td .local/draw` で別々の空フォルダーに出力します。[Sitesの更新手順](site/README.md)

### 保存容量の確認

`node tools/storage.mjs library .local/cache .local/site` で合計バイト数とMiBを表示します。配布先、キャッシュの順に末尾の引数を省けます。`data` と `boards` の直下では、索引と参照先を `current`、それ以外の通常ファイルを `unlisted` とします。`threeSizesIncluded` は3サイズ先読み比較、`runoutsIncluded` はターン・リバー比較の内数です。ほかの索引や以前の配布版で使う可能性があるため、未参照のファイルもそのまま残します。

157条件・通常13フロップ・比較192フロップのローカルライブラリはプリフロップ47.89MiB、ボード266.67MiBです。ボードには3サイズ比較8.76MiB、ターン・リバー比較97.26MiB、192フロップの比較7.29MiBが含まれます。スマホでは開いた局面に必要なデータを順に読み込みます。静的配布版はプリフロップの集計とハンド表をgzipで圧縮し、ボードのアクション表も列ごとにまとめて圧縮します。比較用のデータの精度は[再計算手順](docs/feedback-method.md)に記載しています。

このPCでの計測では、両索引にないファイルは計179.60MiB、配札キャッシュは8.96GiBです。キャッシュと配布先は指定したフォルダー以下の通常ファイルを合計します。途中保存や試算の出力先がほかにあれば、別途その容量が必要です。[ターン・リバー比較の再計算](docs/runouts.md#再計算)には計算結果の保存に約816MiBを使いました。

ホールデムだけの静的な配布ファイルは計245.05MiBです。更新前に `check` と `export` の条件数と判断数が一致することを確認します。公開後は別のブラウザセッションでスタック比較、プリフロップからの引き継ぎ、ボード指定とリバーの計算を確認します。

[LJ・HJ・COへの応答と公開図との一致度](docs/response-accuracy.md)では、BBコールとBTNの3ベットを中心に、全15通りの直接応答で不足する手がどのアクションに回ったかを比較できます。

[LJ 2bbに対するBBコールの採算](docs/raised-lj.md)では、同じ32フロップをリバーまで解き、BBのコールを増やした後もプラスが残る手を調べました。

詳しい手順は [既知の解との照合](docs/comparison.md)、[後続席を含めた計算モデル](docs/model.md#ゲーム木)、[3ベット・4ベットのサイズ比較](docs/sizing.md) にあります。

開発の優先度と検証状況は [GitHub Issues](https://github.com/KawaraTei/np-solver/issues) で管理しています。
