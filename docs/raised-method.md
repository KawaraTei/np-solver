# 1サイズのEV検証と再計算手順

[検証結果](raised-srp.md) ｜ [事前に決めた判定基準](https://github.com/KawaraTei/np-solver/issues/140) ｜ [プリフロップに反映するEVの定義](feedback-method.md#プリフロップへの反映)

## ゲームの範囲

NL50・6人卓・100bb。BTNが2.5bbにオープンし、SBがフォールド、BBがコールした直後からのヘッズアップ。ポット5.5bb、残り97.5bb、レーキ5%で上限4bb。1サイズと3サイズで変えるのはフロップのBTNのCBだけ。どちらもフロップ以降を初期状態から解いた。

| ストリート | 最初のベット | レイズ |
|---|---|---|
| フロップ | BBチェック後、BTNはチェックまたは33%。比較側は75%と125%も選択可能 | BBは50%か100% |
| ターン | BB・BTNともチェックまたは75% | 両席とも50% |
| リバー | BB・BTNともチェックまたは75% | 両席とも50% |

レイズはコール後のポットに対する上乗せ率。各ストリートで1回まで。相手はフォールドかコールを選べる。0.01bb単位で丸め、残りスタックに達したらオールイン。例えばフロップがチェックで回ると、ターンのポットは5.5bb。75%ベットは4.13bb、コール後のポットは13.76bbなので50%レイズは合計11.01bbになる。

- **通常レンジ**は[元のプリフロップ表から抽出した2人の重み](../benchmarks/raised-base-nl50-100.json)。
- **更新後**は[以前のSRP全量反映で到達した2人の重み](../benchmarks/raised-new-nl50-100.json)。今回の解を使って更新したレンジではない。BBのコールとBTNのオープンが両方変わる。
- 2人のコンボとボードが重なる配札は除外する。BBとBTNはそれぞれ最大頻度に対する0.05%未満の重みを除き、失う配札は最大0.1%に制限した。フォールドしたSBの手札分布をポストフロップの配札に組み込んでいない。

## 誤差の測り方

[16類型の抽出手順](feedback-method.md#出現率と抽出)で得た[既存の32フロップ](../benchmarks/feedback-interaction-nl50-100.json)を固定し、各類型1例ずつの2組に分けた。2組の間に同じランク3枚のボードはない。過去の計算から引き継いだのは局面とレンジ。レイズを選べなかった旧ツリーのEVや戦略は使わない。

1. フロップごとにBB、BTNの各1,176コンボを採点。レンジ内は両者の平均戦略でのEV、レンジ外は相手の平均戦略に対する最適応答のEVを使う。レンジ外の手は相手がまだその手に対応していないため、高めに評価されることがある。
2. 各コンボでフロップ開始時EVから、両者が最後までチェックした場合のEVを引く。この差を**調整額**と呼ぶ。両方のEVともプリフロップの支払額はすでにポットにある。BBがコール前に追加で払う1.5bbを引いたEVとは異なる。
3. 相手の合法な手の重みとフロップの同型数を掛け、169ハンドごとに集計。抽出時は各類型で「同型をまとめたフロップ数 ÷ 抽出数」をさらに掛ける。分母は各ハンドの全合法配札の重み。手札2組の決定後にあり得るフロップは17,296通り。母数を固定することで、例えば特定のペアがトリップスのボードに出せないときも分母が消えない。
4. **サイズ誤差**は、同じレンジの同じ手で1サイズと3サイズの調整額を比較。**変化の誤差**は、更新後から通常を引いた調整額の差を比較。ハンドごとにボードを集計してから絶対値を取り、各ハンドのコンボ数で加重平均する。0.05bb以上動いた手の方向一致はハンド数で数える。各ボードで先に絶対値を取る集計も別に残す。
5. 最適応答の改善幅は各席が相手の平均戦略に対して一方的に増やせるEVの合計を5.5bbで割る。レーキが変動するので、片方の利得を符号反転して相手の損失と見なさない。レイズ率の分母は、相手がベットし、自分がレイズできるところまで到達した配札の重み。最初のベットで相手がオールインした場合を除く。
6. 全件への判定はBBのEV推定を対象とする。各レンジの平均絶対誤差0.05bb以下、変化の平均絶対誤差0.025bb以下、前半と後半の両方で「変化ゼロ」とするより誤差が小さいこと、方向一致80%以上。4条件それぞれで改善幅の平均はポットの1%以下、240回から480回のBBのハンド別変動は平均絶対値0.01bb以下。

## 計算の仕組み

[CPU版](../src/NpSolver/RaisedInput.cs)が[ベットの木](../src/NpSolver.Core/BoardGame.cs)からチップ額、残りスタック、次に進む経路を作り、全手札の強さを判定する。ターンとリバーを逆順にしてもショーダウンでの役は同じなので、役判定は1,176通りだけ記録する。[GPU計算](../tools/raised_srp.cu)では順序を戻して49×48通りに別々の戦略を持たせる。両者の手札が決まった後は45×44通りが有効。まだ見えていないリバーを使ってターンの行動を選ぶことはできない。

[反復処理](../tools/raised_srp.py)は両席を交互に更新するDCFR。正の累積後悔は指数1.5、負は指数0、戦略の平均は自分の到達率と反復番号の2乗で加重する。フロップはCPUの倍精度、ターンとリバーはGPUの単精度。リバーでは相手の手を強さ順に並べ、累積和から勝ち・引き分け・負けの重みを求めて自分の手札と重複する相手の手を引く。ターンのレイズがオールインになれば全合法リバーの結果を使う。

計算途中はフロップ、レンジ、サイズ、反復数単位でEV、最適応答、CB頻度、レイズ到達率などを保存する。全経路の戦略をディスクに残す形式ではない。中断した場合は同じコマンドで保存済みの結果を照合してスキップし、未完了の条件を最初から解く。

## 実行手順

Windows、.NET 10、Python 3.13、NumPy 2.5.5、GeForce RTX 5090で実行。以下はリポジトリ直下でのPowerShellの例。集計では既存の[フロップ一覧](../benchmarks/feedback-census-nl50-100.csv)の先頭3列と検証用のボードIDを使う。

```powershell
dotnet build src/NpSolver -c Release -o .local/raised/bin
dotnet run -c Release --project tests/Checks -- --boards
$exe = ".local/raised/bin/NpSolver.exe"
$out = ".local/raised/results"
python -m pip install --target .local/raised/env --only-binary=:all: --no-deps numpy==2.5.5 cupy-cuda12x==14.3.0 fastrlock==0.8.4 cuda-bindings==12.9.11 cuda-pathfinder==1.10.2 nvidia-cuda-runtime-cu12==12.9.79 nvidia-cuda-nvrtc-cu12==12.9.86
$pack = (Resolve-Path .local/raised/env).Path
$env:PYTHONPATH = $pack
$env:CUDA_PATH = Join-Path $pack 'nvidia/cuda_nvrtc'
$env:PATH = "$env:CUDA_PATH\bin;$pack\nvidia\cuda_runtime\bin;$env:PATH"
$env:CUPY_CACHE_DIR = Join-Path $pack 'cache'
$env:OPENBLAS_NUM_THREADS = '1'
python -X utf8 tools/raised_batch.py $exe benchmarks $out
python -X utf8 tools/raised_report.py benchmarks $out
```

[計算の実行](../tools/raised_batch.py)と[集計](../tools/raised_report.py)を分けた。計算済みのファイルからの集計にGPUは不要。判定の詳細は `pilot.json`、ボード別とハンド別は `pilot-boards.csv`、`pilot-hands.csv` に保存する。

### CPUとの照合

3サイズの初回は全アクションが正の頻度で選ばれる。1サイズの480回は実際に採点する反復数。後者はCPUで長い時間がかかるので、再現時に必要な方を選ぶ。[照合スクリプト](../tools/raised_check.py)は同じ手札について、合法な相手の重み、チェックダウンのEV、平均戦略と最適応答のEVを比べる。

```powershell
$raw = "benchmarks/raised-base-nl50-100.json"
& $exe raised-input "$out/book.json" $raw f-js9h8s .local/raised/early three 1
python -X utf8 tools/raised_check.py .local/raised/early
& $exe raised-input "$out/book.json" $raw f-js9h8s .local/raised/deep one 480
python -X utf8 tools/raised_check.py .local/raised/deep "$out/base/f-js9h8s/one-480.npz"
```

J♠9♥8♠の通常レンジでの照合結果。単位はbb。レンジ内の値は各コンボの絶対差を等しく重み付けした。

| CB候補・反復数 | 席 | レンジEVの絶対差 | レンジ内の平均絶対差 | レンジ内の最大絶対差 | 全1,176コンボの最適応答EVの最大絶対差 |
|---|---|---:|---:|---:|---:|
| 3サイズ・1回 | BB | 0.0000047 | 0.0000046 | 0.0000092 | 0.0000302 |
| 3サイズ・1回 | BTN | 0.0000015 | 0.0000016 | 0.0000032 | 0.0000133 |
| 1サイズ・480回 | BB | 0.0000868 | 0.0004916 | 0.0032177 | 0.0032182 |
| 1サイズ・480回 | BTN | 0.0000638 | 0.0003435 | 0.0017926 | 0.0016600 |

元の2つのライブラリがある場合は、次のコマンドで入力レンジを抽出できる。元データの作成は[以前の再計算手順](feedback-method.md)を参照。

```powershell
& $exe raised-ranges viewer/boards-btn-bb.json library .local/raised/base.json
& $exe raised-ranges viewer/boards-btn-bb.json .local/feed129/rerun-integrated .local/raised/new.json
```

### 新旧両レンジの全件計算

```powershell
python -X utf8 tools/raised_batch.py $exe benchmarks $out --census
python -X utf8 tools/raised_report.py benchmarks $out --census
```

32例の判定に通過した同じフォルダで実行する。1サイズの通常レンジと更新レンジを同じフロップで順に解く。検証用32例の1サイズ解を再利用し、残り1,723フロップ×2レンジを追加する。

- 1サイズの全件集計では全1,755フロップの同型数をそのまま掛ける。ハンド別の配札量を全合法配札量と照合し、チェックダウンしたときのEVを[独立の勝率表](../src/NpSolver.Core/Data/hu.win)と照合する。
- BBの新規コール群と継続コール群は、どちらのレンジも更新後の各ハンドのコール頻度×コンボ数で重み付けする。コールしなくなった手は通常レンジの頻度で重み付けする。グループの構成を固定したハンド別の比較と、実際のレンジ全体を比べる集計は区別する。
- 各類型が新規コール群の調整額の変化に与える寄与は、ハンドごとにその類型の「更新後の寄与 − 通常の寄与」を取り、同じ重みでまとめる。16類型の合計が全件の差と一致することを確認する。
- 3サイズの参考推定値は、各レンジの1サイズ全件の調整額に32例での「3サイズ − 1サイズ」を加える。各16例だけで推定し直したときの差を、32例だけで直接3サイズを推定する場合とも比べる。3サイズの実測は32例に限る。
