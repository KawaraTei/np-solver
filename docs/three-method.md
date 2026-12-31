# BTN対BBの3ベットポットを検証する手順

[32フロップの検証](feedback-three.md)からの続き。NL50、100bb。BTNが2.5bbにオープンし、SBがフォールド、BBが13bbに3ベット、BTNがコール。フロップのポットは26.5bb、残り87bb。レーキは5%、上限4bb。

## 何を比較するか

- BB、BTNともにフロップではポットの33・75・125%をベットできる。レイズはコール後のポットの50・100%分を上乗せする。スタックで頭打ちになる場合もある。ターンでは75%だけ、リバーではベットなし、または75%だけ。ターン以降のレイズは省く。
- フロップのスートを入れ替えただけで同一になるボードをまとめ、22,100通りを1,755種類に分ける。組み合わせ数と両席の手札を除いた配り方で重み付けする。BBの最初のアクションと、その各分岐のBTNの応答から求めたEVを、ソルバーの両席のEVと照合する。
- ポストフロップの手別評価は、全ストリートをチェックした場合と比べてベットで増減するEV。レンジ内の手は反復中の平均戦略で評価する。使っていない手は、相手の平均戦略に対する最適応答で評価する。後者には、相手がレンジの変化に対応する効果が入らない。
- プリフロップではBTN・SB・BBの3席を初手から解き直す。通常表を再現できることを全79判断で確認し、指定したコール後の評価だけを差し替える。手ごとの平均EVを相手の169ハンド別のEVに戻すときは、元の組み合わせ別の値を使い、両席の平均とレーキの制約を満たすよう調整する。各組み合わせを独立に解いた値とは区別する。
- 判断の頻度は各ハンドをコンボ数で重み付けした1,326コンボ比。レイズにはプリフロップで直接オールインする頻度も含む。13bbのEV差は、13bbのEVからフォールド、コール、オールインのうち最も高いEVを引いた値。フォールドのEVは0。
- 3ベットやコールの一致度は、両方がそのアクションに使う共通コンボ数を両方のコンボ数の平均で割る。全体の一致率は各アクションの共通コンボ数を合計し1,326で割る。公開図との比較は[読み取り手順](comparison.md)に従い、採点にだけ使う。
- `raiseMismatchCombos` はハンドごとのレイズ頻度の差の絶対値をコンボ数に換算した合計。BBがレイズする場合は13bbと直接オールインの高いほうを採用する。13bbの後はBTNの戦略を固定し、BBは4ベットへの応答を選び直せる。コールとフォールドの高いほうと比べ、EV差が0.05bb以内、レイズがそれより有利、コールかフォールドがそれより有利の3組に分ける。ここで使うEVは各案のソルバーが計算したもの。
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
node tools/feedback-run.mjs $exe library "$run/plan.json" "$run/main" turn 240 33 1755 4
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

## BBとBTNを片方ずつ変える

[32フロップで全量反映したとき](feedback-three.md)のBBの13bbへの3ベット頻度、BTNのオープン頻度と13bbへのコール頻度の積を取り出す。各席で最大の重みを1とし、0.0005未満を除く。初期レンジを使う条件と、BBだけ・BTNだけ・両方を取り替える3条件で同じフロップを解く。BTNのコールに対してBBが得る受取額には、プリフロップで払った13bbを含むポットを使う。

1. 各条件で、対戦できる相手の手とボード5枚の全組み合わせからチェックダウン時の受取額を求める。両者チェックならポット26.5bbからレーキを引いた25.175bbを分け合う。
2. フロップ以降のベットで増減するEVを加える。初期レンジに入っていない手では、同じ相手戦略に対する最適応答で比較した値も集計する。自分のレンジだけの変更では、対戦可能な相手の重みとチェックダウン時の受取額が変わらないことを確認する。
3. それぞれの単独変更の差を足し、両者を同時に変えたときの差から引いた残りが相互作用。たとえばBBだけの変更で−1bb、BTNだけで+3bb、同時に変更して+1.5bbなら相互作用は−0.5bb。
4. ターンまでとリバーまでの2通りでプリフロップを解き直す。ここでは前回の32フロップと照合するため、リバーの評価を直接使う。両方の条件でSRPの更新は前回と同じ。初期レンジのリバーで前回のプリフロップ戦略を再現できることを確認する。

`fit` にはA・Bからターン256例、リバー32例、`hold` にはVからそれぞれ同数を使う。旧レンジで計算した分は再利用する。リバーの反復数を倍にする4例は7♠7♥2♠、T♠8♠8♥、5♠4♠2♥、8♠6♥4♦。元の32例で影響の大きかったボードを含め、変更後の結果を見る前に決めた。

```powershell
python -X utf8 tools/three_adaptation.py $old $run prepare
python -X utf8 tools/three_response.py $old $run benchmarks prepare
foreach ($seat in "bb","btn","joint") {
    $folder = "$run/cross/$seat"
    node tools/feedback-run.mjs $exe library "$folder/plan.json" "$folder/main" turn 240 1 512 3
    node tools/feedback-run.mjs $exe library "$folder/plan.json" "$folder/main" river 80,160 1 64 4
}
foreach ($seat in "original","bb","btn","joint") {
    $folder = "$run/cross/$seat"
    node tools/feedback-run.mjs $exe library "$folder/refine.json" "$folder/refine" river 320 1 4 2
}
foreach ($stage in "turn","river") {
    python -X utf8 tools/three_adaptation.py $old $run $stage
    Invoke-ThreeBetComparison "cross-$stage"
    python -X utf8 tools/three_response.py $old $run benchmarks $stage
}
```

### 途中経過の確認と中断後の再開

たとえばBTNだけを変えた条件のリバーは、次のコマンドで確認できる。保存数は160反復まで終わったボードの目安。計算中はログ末尾の `step` と、同じプロセスIDのCPU秒数が増える。ボードが替わるとプロセスIDも替わる。

```powershell
$folder = "$run/cross/btn/main"
$finished = Get-ChildItem -LiteralPath $folder -Recurse -Filter 'river-160.json.gz' -File
"リバー160反復の保存数 $(@($finished).Count) / 64"
Get-Content -LiteralPath "$folder/river.log" -Encoding utf8 -Tail 3
Get-Process -Name NpSolver -ErrorAction SilentlyContinue | Select-Object Id, CPU, StartTime
```

PCの再起動などで止まった場合は、同じ処理が残っていないことを確かめ、同じ入力、出力先、反復数で再実行する。全測定点のファイルが揃い、ソルバーが設定と反復数を検証できたボードは飛ばす。`.training` があれば整合性を検査して保存した反復から再開する。結果だけが80反復まで残っている場合は、そのボードを最初から計算する。

## プリフロップへの反映量と再更新

算出用はA・Bの計1,167フロップ、検証用はVの588フロップ。それぞれに32例のリバーの増減を加える。違うランク構成での評価を保つため、ターンも分けたままにする。今回分けるのは3ベットポットの標本で、SRPの評価は前回と共通。

- `base` は通常表、`anchor` はSRPだけ更新した表、`raw` は前回の32フロップだけで3ベットポットも全量更新した表。
- `quarter`、`half`、`full` は3ベットポットの通常表との差を、それぞれ25・50・100%反映する。末尾に `Only` が付く場合はSRPを通常表のままにする。`inside` と `limited` は元のレンジ内で全量、レンジ外でそれぞれ0%と25%反映する。
- `weighted` はハンド別の変化を d、AとBで計算した値の差の半分を s とし、反映率を d² ÷ (d² + s²) とする。両方ゼロなら反映しない。`robust` は、相手が元のレンジの場合と新しいレンジの場合で、自分のレンジだけを変えた差の二乗を平均して分母に加える。いずれも算出用の値だけで重みを決める。
- `updated` は前回の `raw` が生んだ両レンジで解き直す。`explore` は初期レンジに1,326コンボ一様分布を2%ずつ混ぜ、元のレンジ外の手も平均戦略を使って評価する。こちらはターンまでの変化を測り、リバーの増減は初期レンジのまま。
- レンジ変更時は、同じボードで初期レンジと比較したターンの増減だけを広い標本のターン評価に足し、更新後レンジでのリバーの増減を加える。各組で前節の3条件には256フロップ、その他の変更には128フロップを使う。リバーと対応するターンは各32例、160反復。相手レンジの変化によるエクイティ差は、プリフロップの相手ハンド別の受取額に含まれている。
- `originalTest` と末尾が `Test` の条件はすべてVで採点する。AとBで作った戦略の比較では、`weighted` と `robust` が差の大きさ s を共用し、`robust` では算出用で測ったレンジ変更の影響も共用する。2組で共通の不確かさを与えたときの感度を測る。

```powershell
foreach ($seat in "bb","btn","joint") {
    $folder = "$run/cross/$seat"
    node tools/feedback-run.mjs $exe library "$folder/plan.json" "$folder/matched" turn 160 1 64 2
}
python -X utf8 tools/three_policy.py $old $run explore
node tools/feedback-run.mjs $exe library "$run/explore/plan.json" "$run/explore/main" turn 240 1 256 2
python -X utf8 tools/three_policy.py $old $run policy
Invoke-ThreeBetComparison policy
python -X utf8 tools/three_policy_report.py $old $run benchmarks
```

再解析する5条件の選択に公開図は使わない。最初のプリフロップ戦略で到達する両レンジを取り出し、同じ手順で3ベットポットを解く。基準の `anchor` 以外の4案を再更新する。旧戦略と新戦略それぞれでハンドごとのEVを求める際には、評価する相手の手の分布を揃える。

`Next` は通常表を新しい相手レンジで再評価した値から、新しい算出用の値に向かって初回と同じ割合だけ更新する。`Damped` はその値と、初回更新の評価を同じ相手レンジで計算し直した値の中間を使う。いずれも初回更新後のレンジで採点する。2回目の更新で到達するレンジは構成の変化を測るために使い、そこでポストフロップをもう一度解く工程は含めない。

```powershell
python -X utf8 tools/three_reprice.py $old $run plan
foreach ($model in "anchor","quarter","full","weighted","robust") {
    $folder = "$run/reprice/$model"
    node tools/feedback-run.mjs $exe library "$folder/plan.json" "$folder/main" turn 240 1 256 3
    node tools/feedback-run.mjs $exe library "$folder/plan.json" "$folder/matched" turn 160 1 64 2
    node tools/feedback-run.mjs $exe library "$folder/plan.json" "$folder/main" river 80,160 1 64 4
}
python -X utf8 tools/three_reprice.py $old $run centers
& $exe feedback config/nl50.json $book library .local/cache "$run/pf" "$run/centers.json"
python -X utf8 tools/three_reprice.py $old $run second
Invoke-ThreeBetComparison second
python -X utf8 tools/three_policy_report.py $old $run benchmarks second
python -X utf8 tools/three_reprice.py $old $run assess
python -X utf8 tools/three_projection.py $run .local/cache benchmarks/three-projection-policy-nl50-100.json policy centers second
```

### 検証用のEVの読み方

- [5条件の比較](three-policy.md)で使う `vsAnchor` は、同じ評価の下で測った各案の `first` からSRPだけを更新した基準の `first` を引いたもの。`three-projection-policy-nl50-100.json` の `centers` 内の `firstChange` では、この差が採点用のレンジを替えるとどの手で動いたかを分解した。通常表でBTNオープン・SBフォールド・BBの各ハンドが同時に起きる確率に、各案と基準の13bbの頻度差、その手の13bbのEVの変化、100を掛けた。手別の合計が3席の計算と0.00005bb以内で一致することを確認する。
- `decision13` は、各案の相手の戦略を固定して検証用のEVに替えたとき、13bbが他の選択肢より0.05bbを超えて有利なのに使わなかった量と、逆に0.05bbを超えて不利でも使った量。各ハンドの3ベット率から1,326コンボあたりの数に換算する。13bbをコールされた分だけ評価が替わるので、4ベット後のBBの判断を選び直したときの改善幅はそのまま加えられる。算出時のEVに戻すとソルバーの最適応答の値が再現することを照合する。
- `iterations` 内の `components` は同じ両レンジに対する算出用と検証用の平均絶対差。配札可能な組み合わせと両席の到達頻度で加重し、BB・BTNの順で記す。`turn` はリバーのベットなし、`riverIncrement` はベットありとなしの増減分、`total` は両者の符号を保って足してから絶対値を取ったもの。個別の手の `bb` は「従来の評価を新しい相手に当てた値、解き直した算出用、検証用、ターンまでの算出用と検証用の差、リバーの増減分の差」の順。いずれもチェックダウンからの増減をbbで示す。
- `entrants` は以前の3ベットポットに入らず、現在の戦略で新しく入る手。`change` は前の評価を今回の相手に当てた値から、解き直してどれだけ変わったかを示す。`rangeEffect` は初期と現在の両レンジそれぞれで、チェックダウンに対してベットで増減する額を比べた差。どちらも現在の到達頻度で加重する。`ownTest` の各項目は[受取額の推定方法](three-projection.md)を参照。
