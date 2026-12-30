# BTN対BBの3ベットポットを検証する手順

[32フロップの検証](feedback-three.md)からの続き。NL50、100bb。BTNが2.5bbにオープンし、SBがフォールド、BBが13bbに3ベット、BTNがコール。フロップのポットは26.5bb、残り87bb。レーキは5%、上限4bb。

## 何を比較するか

- BB、BTNともにフロップではポットの33・75・125%をベットできる。レイズはコール後のポットの50・100%分を上乗せする。スタックで頭打ちになる場合もある。ターンでは75%だけ、リバーではベットなし、または75%だけ。ターン以降のレイズは省く。
- フロップのスートを入れ替えただけで同一になるボードをまとめ、22,100通りを1,755種類に分ける。組み合わせ数と両席の手札を除いた配り方で重み付けする。BBの最初のアクションと、その各分岐のBTNの応答から求めたEVを、ソルバーの両席のEVと照合する。
- ポストフロップの手別評価は、全ストリートをチェックした場合と比べてベットで増減するEV。レンジ内の手は反復中の平均戦略で評価する。使っていない手は、相手の平均戦略に対する最適応答で評価する。後者には、相手がレンジの変化に対応する効果が入らない。
- プリフロップではBTN・SB・BBの3席を初手から解き直す。通常表を再現できることを全79判断で確認し、指定したコール後の評価だけを差し替える。手ごとの平均EVを相手の169ハンド別のEVに戻すときは、元の組み合わせ別の値を使い、両席の平均とレーキの制約を満たすよう調整する。各組み合わせを独立に解いた値とは区別する。
- 判断の頻度は各ハンドをコンボ数で重み付けした1,326コンボ比。レイズにはプリフロップで直接オールインする頻度も含む。13bbのEV差は、13bbのEVからフォールド、コール、オールインのうち最も高いEVを引いた値。フォールドのEVは0。
- 3ベットやコールの一致度は、両方がそのアクションに使う共通コンボ数を両方のコンボ数の平均で割る。全体の一致率は各アクションの共通コンボ数を合計し1,326で割る。公開図との比較は[読み取り手順](comparison.md)に従い、採点にだけ使う。
- `first` は、ほかの判断をすべて通常表に固定し、BTNオープン、SBフォールド後のBBの最初の判断だけを差し替えたときの利得の差。単位は全員がフォールドしてBTNに回った100回あたりのbb。BTNがオープンしなかった場合も分母に入る。`bb` はBBのその後の判断も変更する。`sameGain` は3席とも候補の戦略を使ったとき、各席が単独で最適応答して増やせる利得の合計。いずれも評価用のプリフロップのゲーム木で測る。

## フロップとリバーの標本

A・B・Vの3組に分ける。たとえばT♠8♠8♥とT♠8♥8♦は同じ組に置く。スートだけ変えたボードが別の組に入って結果が似るのを避けるため。AとBはそれぞれ過去の16例から始め、16類型の配分を揃えて256例まで増やす。Vは新たに確保した別のランク構成の組。3組とも同じプリフロップの配札とレンジを使う。

ハンドごとに、ボード上で対戦できる相手のコンボの重みとスートの組み合わせ数を掛ける。類型ごとに標本中の各ボードを「類型の全種類数 ÷ 採った種類数」倍し、母集団で対戦できる全配札の重みで割る。相手と自分の4枚を除いた48枚から3枚のボードを選ぶ方法は17,296通り。標本内でしか対戦できない手の偏りを抑えるため、通常表の評価との差にこの手順を使い、最後に通常表の値を足す。全件では全ハンドで分母が一致し、通常表の項が消えることを確認する。

リバーの効果を求めるときは、同じフロップ・同じ両レンジ・同じ160反復の2本を比較する。リバーでベットできる場合からベットできない場合を引き、この差だけを多数のフロップで求めたターン240反復の評価に加える。全1,755例のターンを共用する比較は、リバー標本だけを変えた感度を測る。Vで別ボードへの対応力を評価するときは、Vのターンの計算も学習から外す。

同じA・Bの中でも、各類型内で別のフロップを引いたらどうなるか、乱数の種を4通り変えて調べる。組の分割と類型ごとの採用数は固定。各回で母集団が共通なので、結果の最小・最大は信頼区間として扱わない。別途、全1,755種類の値から、各類型内で無作為に重複なく抽出すると仮定した標準誤差も計算する。

## 再計算

リポジトリ直下のPowerShellで実行する。[前回の手順](feedback-three.md#再計算手順)で作成した `.local/feed129` と `.local/three131` を使う。新しく作るフォルダーに中間データを分ける。プリフロップの通常表は書き換えない。各コマンドが正常終了してから次に進む。

```powershell
dotnet build src/NpSolver -c Release
$exe = "src/NpSolver/bin/Release/net10.0/NpSolver.exe"
$book = "viewer/boards-btn-bb.json"
$old = ".local/three131"
$run = ".local/three133"
$chart = ".local/known45.json"

function Invoke-ThreeBetComparison([string]$batch) {
    & $exe feedback config/nl50.json $book library .local/cache "$run/pf" "$run/$batch.json"
    if ($LASTEXITCODE) { throw "Preflop $batch" }
    node tools/feedback-overlap.mjs $run $chart $batch
    if ($LASTEXITCODE) { throw "External score $batch" }
}

python -X utf8 tools/three_panels.py .local/feed129 $old $run
python -X utf8 tools/three_stability.py $old $run influence
node tools/feedback-run.mjs $exe library "$run/plan.json" "$run/main" turn 240 33 1755 5
node tools/feedback-run.mjs $exe library "$run/deep.json" "$run/deep" turn 160 1 32 4
node tools/feedback-run.mjs $exe library "$run/deep.json" "$run/deep" river 80,160 1 32 2

python -X utf8 tools/three_stability.py $old $run price 512
python -X utf8 tools/three_paired.py $old $run price
& $exe feedback config/nl50.json $book library .local/cache "$run/pf" "$run/pilot-river.json"
python -X utf8 tools/three_paired.py $old $run compare

python -X utf8 tools/three_stability.py $old $run price 1755
Invoke-ThreeBetComparison stability
python -X utf8 tools/three_evidence.py $old $run benchmarks sampling
python -X utf8 tools/three_redraw.py $run price
& $exe feedback config/nl50.json $book library .local/cache "$run/pf" "$run/redraw.json"
python -X utf8 tools/three_redraw.py $run report
python -X utf8 tools/three_evidence.py $old $run benchmarks river
Invoke-ThreeBetComparison bridge
python -X utf8 tools/three_evidence.py $old $run benchmarks bridge
```

前回の32例を再利用し、ターンは33番目から開始する。実行先のフォルダーに `turn.stop`、`river.stop` を置くと、その実行中のボードを終えて新しい計算を止める。再開時は停止用のファイルを取り除いて同じコマンドを使う。設定やレンジを変えた場合は実行先を分ける。
