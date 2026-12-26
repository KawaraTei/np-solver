# 3ベットと4ベットを1サイズに絞る比較

NL50・100bbで、同じCOの2.3bbオープンに対するBTN・SB・BBを比較する。金額は投入済みを含めたbb。公開図の頻度は使わず、[標準設定](../config/nl50.json)で自前で解いたCOのオープンレンジを固定する。

## スマホで金額を見返す

画面上部の「サイズ表」は、どのスタックから開いても100bbの比較を表示する。現在の判断者がオープンした席なら「オープン側」、応答する席なら「3ベット側」が開く。自分の席を変えるか「全局面」を選ぶと、他の位置の数字も確認できる。途中にコールやレイズがある局面は対象外。

中央は比較した中での候補、右列は手札のレンジ表を計算した標準額。各自が投入した総額をbbで表す。候補は後続席がある計算を優先し、2人の計算しかない場合は「2人のみ」と表示する。

- **オープン側の「標準3Bへの4B」** では、左列にある相手の3ベット額を固定して、自分が返す4ベットを1額に絞る。行を押すと計算済みの他の3ベット額も選べる。2標本の候補は首位からの最大EV差を最小にした額で、標本ごとの首位とは限らない。表の「候補」がその行、色付きの行は今の標本の首位。「候補 − 標準」は相手の3ベット額が標準と同じときだけ表示する。
- **「両方の額を選ぶ」「3ベット側」「全局面」** では、左列にオープンした席と額、3ベットする席が出る。金額は3ベット → オープナーが返す4ベットの順。行を押すと各サイズでのEV差や他の計算条件を調べられる。

どちらの表示も、オープン直後から両者の戦略を解き直した比較である。表示される4ベットのEV差は、3ベットを受けてからの手札別の損益とは異なる。「早見表」で元の行に戻り、閉じると選んでいたハンドに戻る。

同じ比較を端末でも確認できる。標準の3ベットへの4ベットを表示し、`--all` で全3ベット額、`--models` で他の計算条件も加える。出力の `mbb` は0.001bbを表す。

```powershell
node tools/fours.mjs library --models --all
```

GTO Wizardの[100bbのプリフロップ額の例](https://blog.gtowizard.com/ip-4-betting-in-deep-stacked-cash-games/)と照合するには `node tools/fours.mjs library --published --models` を使う。記事のLJを6人卓の先頭のUTGに対応させ、SBまたはBBから記事と同じ額で3ベットされたとき、記事の4ベットと自前の候補を比較する。例えばHJオープンに対するBBの額は、通常の表では12.3bb、この記事では12bbである。隣のフロップ図にはNL500の記載があり、サイズ表のレーキがNL50と一致するかは確認できない。ここでは金額だけを対照にしており、公開された戦略のEVを表すものではない。

## 選び方

まず各席について、通常の3ベット額と4ベット額を1つずつに制限してプリフロップとコール後の戦略を解き直す。どちらもフォールド、コール、オールインを選べる。4ベットに対する再レイズはオールインのみ。候補を比べる起点はCOがオープンを出した直後。両者が実際に3ベットや4ベットを選ぶ前の同じ分布で比較する。

1. 3ベット額を固定し、**COの平均EVが最大**になる4ベット額を選ぶ。3ベットされた後だけの条件付きEVを使うと、3ベットされる率や手札の変化を無視することになる。
2. この組み合わせの中で、**応答する席の平均EVが最大**になる3ベット額を選ぶ。3ベットしなかった手も含める。ブラインドはすでに投入済みとしてフォールドのEVを0とする。席ごとに初期負担が違うので席をまたいだ利益の単純な大小は比較しない。
3. 感度を見るため、各3ベット額で応答席にとって最も低いEVとなる4ベット額を返された場合も比べる。その下限が最大の3ベット額を `lower envelope` とする。レーキが参加するため2人の利得の和は一定にならない。

例として、COが2.3bbを出した直後のポットは3.8bb。2人で続く計算では、この時点からのCOのEVと応答席のEV、発生するレーキの期待額の合計が3.8bbになる。COがすでに投入した2.3bbは、最初にオープンするかどうかの判断と比べるときには差し引く。

通常の3・4ベットを1つずつに決めてから両者が戦略を選び直す比較である。複数額を取れるゲームの最頻サイズとは異なる場合がある。計算した候補間の順位であり、連続的な最適サイズの保証はない。利得が近い場合は差の大きさ、最終反復付近の変動、配札・行動の近似を確認する。

## 手順

```powershell
dotnet build src/NpSolver -c Release
$solver = "src/NpSolver/bin/Release/net10.0/NpSolver.dll"
dotnet $solver solve config/nl50.json library .local/cache 100-CO.field
dotnet $solver sizes config/nl50.json library .local/cache config/size-co.json .local/size-co
node tools/sizes.mjs .local/size-co --all --out=.local/size-co.json
```

- [候補設定](../config/size-co.json)の `opening` は入力ライブラリの木を指定する。`threeBets` は合計額、`fourFactors` はその3ベットに対する倍率。4ベットの合計額を0.1bb刻みで四捨五入する。`addReference` は標準の3ベット・4ベットの組も加える。`addMinimum` は最低4ベットも加える。同額はまとめ、規定より小さい額やスタック以上の通常レイズはエラーにする。
- `searches` の各条件に `mode` を指定できる。`Fixed`（既定）は1額同士の全組み合わせ。`ChooseFour` は各3ベット額に対してCOが複数の4ベット額を選べる計算。`Menu` は両者とも複数の候補を持つ計算。それぞれのサイズを区別して再応答を解き直す。
- 最初の対照はCOと指定席だけが残る。フォールド済みの席や後ろの席のカードと行動は条件に含めない。BTN・SBでもコールでプリフロップが終わる。`flat: false` とするとオープンをコールできない。`swapPosition: true` はブラインド負担やプリフロップの行動を保ち、2人がフロップ以降に行動する順だけを交換する仮想条件。
- `scan.json` は出力先にある完了済み条件の索引。条件ごとの結果ファイルには、配札表と反復の設定、入力したオープン表のダイジェスト、解き直した手札別の戦略・EVと集計値を含める。同じコマンドで再開できる。異なる候補表は別の出力先で計算する。共通のモデル・レンジの別候補は出力先を複数並べて集計できる。
- `defEV` と `openEV` は応答側とオープナーのEV（bb）。`3b%` は判断に到達した手に対する通常3ベット頻度。続く4列はその3ベットへの応答。`gain` は最終の継続価値を固定した状態でのプリフロップ最適応答による両者の改善幅の合計を、オープン到達で条件づけた値。`last3 spread` は両者それぞれの直近3回の外側反復の最大EVと最小EVの差。再開直後など3点がなければ省略する。どちらも誤差上限ではない。

## 後続席を含めたサイズ比較

```powershell
dotnet $solver sizes config/nl50.json library .local/cache config/size-field-co.json .local/size-field
node tools/sizes.mjs .local/size-field --out=.local/size-field.json
```

[後続席ありの設定](../config/size-field-co.json)で `field` を有効にすると、COオープンの頻度だけを固定して、BTN、SB、BBの全員が応答を選び直す。例えばBTNが3ベットした場合にSBやBBがコール・コールド4ベットできる。参加は最初の3人までで、[100bb詳細と同じ近似](model.md#ゲーム木)を使う。特定の席の直接の3ベット額を変えても、その席のスクイーズ額には影響させない。

- `fourBets` で倍率に加えて、または倍率を使わずに、4ベットの合計額を列挙できる。COに対してSB 11.5bb → 23.5bb、BB 13.5bb → 28bbの組は[GTO Wizardの100bbの例](https://blog.gtowizard.com/ip-4-betting-in-deep-stacked-cash-games/)と金額を合わせた対照。前提のレーキ・レンジまで一致する保証はない。
- 応答側のEVは、オープナーからその席まで全員がフォールドした条件で、その席の行動前に測る。オープナーはオープンした全ケース。先に別の席が参加した影響も含み、2人のEVだけからレーキは逆算できない。
- `passed` は直接3ベットした後、後ろの全員が降りてオープナーまで戻る条件付き確率。続く4ベットなどの比率の分母は、そのように戻った場合だけ。BBが直接3ベットした場合は常に1。
- `gain` はオープンレンジを固定したまま、応答者とオープナーのその後の選択を対象に計算する。多人数なので、ある席だけのEV差と全員の改善幅を混同しないこと。

### ブラインドが参加する効果を分ける

CO 2.3bbへのBTNの通常3ベットを7.5・9.5・11.5bb、COの通常4ベットをその2倍とする。後ろのSBとBBがどう応答できるかだけを変える。計算に使う配札表、初手レンジ、反復回数、残った3人ポットに使う乱数の番号は同じ。フォールド後もブラインドの負担と配札の重複を計算する。

|計画の `forceFolds`|BTNコール後|BTN通常3ベット後|
|---|---|---|
|None|自由|自由|
|AfterCall|必ず降りる|自由|
|AfterThreeBet|自由|必ず降りる|
|Both|必ず降りる|必ず降りる|

BTNのフォールド後とオールイン後、COに戻ってからの判断は制限しない。SBとBBを同時に含むが、SBがコールかレイズで参加した場合は既に3人なので、そこでBBの参加を省く。後ろの少なくとも1席が参加する種類ごとの確率は、SBの行動確率に「SBが降りる確率 × その後のBBの行動確率」を加えたもの。分母はBTNがその行動をした全ケース。

```powershell
$dir = ".local/blinds"
node tools/blinds.mjs prepare $dir 2
$scans = @()
foreach ($seed in 1931,2701) {
    foreach ($mode in "Both","AfterCall","AfterThreeBet","None") {
        $scan = "$dir/$seed-$mode"
        dotnet $solver sizes "$dir/$seed.json" library .local/cache "$dir/$mode.json" $scan
        if ($LASTEXITCODE -ne 0) { throw $scan }
        $scans += $scan
    }
}
node tools/blinds.mjs report "$dir/results.json" @scans
```

各条件でBTNの平均EVの差（11.5bbのEV−7.5bbのEV）を計算する。その差が、両方を必ず降ろした場合からコール後だけ・3ベット後だけを自由にしたときにそれぞれいくら動いたかを出す。両方自由にしたときの変化からそれらの和を引いた分が相互作用。毎回全員が戦略を選び直すため、元の配分のまま特定の行動で失った金額とは意味が異なる。

通常はブラインドのコールド4ベットがBTNの3ベットの2.5倍（18.8・23.8・28.8bb）まで動く。この点を分けて確かめるには、上の `$mode` の列挙に `"Cold"` を加える。`coldFour` でSB・BBの通常コールド4ベットだけを23.8bbに固定し、BTN 9.5bbは元の `None` から同額の結果を再利用する。オールインは引き続き可能で、COの4ベット、BTNのコール後のスクイーズ、BTNのフォールド後のブラインド間の額も変えない。対象の3ベットに対して最低レイズ額に届かない設定はエラーになる。

## 7額が同時に使える場合

CO 2.3bbのオープンに対して、通常の3ベットで5.5、7.5、9.5、11.5、13.5、16、20bbの7額を選べるようにした。COは各額に対し2、2.25、2.5、2.8倍の4ベットができる。両者にコールとオールインがある。この比較では他の席は参加しない。フロップ8群、ターン各3群、リバー各8段階、ポストフロップ180反復、外側7回の試算。

|応答席|通常3ベット率|うち7.5bb以下|平均額|最頻額|最頻額に対するCOの最頻4ベット|
|---|---:|---:|---:|---:|---:|
|BTN|11.38%|23.02%|9.99bb|9.5bb|19bb|
|SB|11.02%|1.04%|10.67bb|11.5bb|23bb|
|BB|10.52%|0.77%|10.88bb|11.5bb|23bb|

「うち7.5bb以下」と平均額の分母は、その席が通常の3ベットを選んだケース。オールインを除く。SBでは9.5bbの頻度が全ハンドの5.10%、11.5bbが5.23%と非常に近い。ブラインドが小さい額を避ける傾向があり、平均額の差はSBとBTNで0.68bb、BBとBTNで0.90bb。標準表で設定した4bb・6bbの差よりずっと小さい。最後の継続価値を固定した場合の最適応答による合計改善幅は0.0051〜0.0068bb。各額の頻度自体も収束に依存する。

同じ配札で、1額ずつに限定して解き直すと、BTNは11.5 → 23、SBは9.5 → 16.7、BBは11.5 → 23が候補内の首位。ここでは最低4ベットを加え、7.5〜13.5bbに対して3.25倍も試した。次点との差は順に0.0017、0.0015、0.0110bb。BTNとSBは直近3回の上位2額の変動より小さく、BBでも別の配札・相手・後続席を仮定すると結果は変わりうる。

[204条件の集計](../benchmarks/size-menu-co-nl50-100.json)は、通常の順番の固定117組、順番のみ逆にした固定84組と通常の複数額3組を含む。

```powershell
node tools/size-plans.mjs .local/plans 3
dotnet $solver sizes .local/plans/screen.json library .local/cache .local/plans/CO-wide.json .local/wide
node tools/sizes.mjs .local/wide --out=.local/wide.json
```

## 座席別の1額比較を作る

100bb詳細の初手を計算後、UTG・HJ・COは全席の木、BTNはSBとBBを含む木、SBはリンプ可能な木から通常オープンだけを取り出す。各組のEVは同じ初手の戦略で比較する。2人の直接対決と他席を含む比較には同じ候補を与える。SBからのオープンでは残るのはBBだけなので直接対決だけでよい。

```powershell
$dir = ".local/plans"
node tools/size-plans.mjs $dir 3
$reports = @()
foreach ($op in "CO","BTN","SB","HJ","UTG") {
    foreach ($model in "direct","field") {
        if ($op -eq "SB" -and $model -eq "field") { continue }
        foreach ($sample in "screen","alternate") {
            $name = "$dir/$op-$model-$sample"
            dotnet $solver sizes "$dir/$sample.json" library .local/cache "$dir/$op-$model.json" $name
            if ($LASTEXITCODE -ne 0) { throw $name }
            node tools/sizes.mjs $name "--out=$name-results.json"
            if ($LASTEXITCODE -ne 0) { throw $name }
            $reports += "$name-results.json"
        }
    }
}
node tools/raises.mjs library library/raises.json @reports
node tools/viewer.mjs check library
```

オープナー単位で掲載できる。出力前に、元の解のダイジェスト、その席までのフォールドを追った標準額、各席の候補の有無、2条件の配札と候補額の一致を点検する。上段の3ベット額を押すと、その額を使った場合の4ベットの応答とEV差が下段に出る。標準額に両者を固定した場合のEVは、オープナーが選び直した4ベット額を返された場合を上回ることもある。

他の席が先にコールや3ベットをした後は、対象の直接の額は使われない。初手を固定すると、先に参加した席の判断と対象席までのフォールドを、同じ実行内のほかの候補に使い回せる。外側・内側の各反復でフォールドの確率を記録し、SB・BBについては必ず同じ木で計算する。初手を解き直す通常計算には適用しない。1ワーカーでCOオープンに対するBB 7.5bbの短縮試験では、最初の条件150秒、4ベット額を替えた次の2条件は53秒・57秒。他の計算も同時実行中の測定。共有しない計算と一致し、途中保存は単独実行でも再開できる。

### 2つの配札標本で1額ずつを選ぶ

同じオープン表と同じ候補を使い、`screen` と `alternate` でポストフロップの配札および3人の勝率推定の乱数を変える。各候補で戦略を最初から計算する。ホールカードの重複と2人でのオールイン勝率は標本によらない。初手も解き直した場合の不確かさや、抽象化の誤差は含まない。

1. 各標本で、オープナーのEVを最大にする4ベット額を返した場合と、3ベット側のEVを最小にする4ベット額を返した場合を別々に集計する。後者は厳しい応答を仮定した感度分析である。
2. それぞれの条件で3ベット側の首位からのEV差を求める。2標本 × 2通りのうち最大の差がいちばん小さい3ベット額を採る。
3. その3ベット額に対してオープナーのEVを比べる。2標本でそれぞれの首位からの最大差がいちばん小さい4ベット額を採る。どちらの選択も同点なら差の合計、さらに同点なら金額の小さい方を優先する。

この2つの差は席も条件も違うため足せない。単独の標本で両者が順に金額を選ぶ場合は、ビュアーの「標本別の結果」で比較できる。金額の候補が少ないと特定の3ベット額だけ有利になり得る。表は設定間での感度を知るためのもので、2標本から統計的な信頼区間は計算していない。

COのうち、共通の50組をより細かい分類で照合するには次を使う。2人だけの条件で、配札は最初の標本と同じ乱数から生成する。フロップの手札分類を8から16へ、公開分類を1から4へ増やし、反復も増やす。複数の設定が同時に違うため、結果の違いを一つの要因には帰せない。

```powershell
dotnet $solver sizes "$dir/fine.json" library .local/cache "$dir/CO-fine.json" "$dir/CO-fine"
node tools/sizes.mjs "$dir/CO-fine" "--out=$dir/CO-fine-results.json"
```

### 同じCOの50組で分類を細かくした結果

CO 2.3bbに対する2人だけの計算。簡易計算からも同じ50組だけを抽出した。平均EVが最大になる額をオープナーが返すと仮定した、乱数1931での最初の比較。合計額は3ベット → 4ベットの順、差の単位はbb。

|席|簡易|精細|精細で次点の3ベット額|次点とのEV差|上位2額の直近の変動|
|---|---:|---:|---:|---:|---:|
|BTN|11.5 → 23|9.5 → 19|7.5|0.00490|0.00317|
|SB|9.5 → 16.7|13.5 → 27|11.5|0.00613|0.00195|
|BB|11.5 → 23|13.5 → 27|11.5|0.00276|0.00308|

COの4ベットを2倍に固定し、3ベットを7.5から11.5bbに上げた場合のEV差も、簡易→精細でBTNが+0.00945→−0.00382、SBが+0.02369→+0.03001、BBが+0.03194→+0.01894bbと動いた。BTNは他席を省いたままでも符号が替わるので、後ろのブラインドの存在だけで金額が決まるとは言えない。BBの13.5bbへの応答では、COが27bbを使う場合と28bbを使う場合のCOのEV差は0.00033bbにすぎない。

精細計算は3ワーカーで約117分、ピーク3,647MiB（他の計算と並行）。13.5bbはこの時点の最大3ベット額。さらに大きい額も含めて同じ候補を3席に与え、別の配札も加える場合は以下の通り。上の50組を計算済みなら同じ出力先で再利用する。`$reports` には上の「座席別の1額比較」で使った簡易計算の2標本を残しておく。

```powershell
foreach ($sample in "fine","fine-alt") {
    $name = "$dir/CO-$sample"
    dotnet $solver sizes "$dir/$sample.json" library .local/cache "$dir/CO-extended.json" $name
    if ($LASTEXITCODE -ne 0) { throw $name }
    node tools/sizes.mjs $name "--out=$name-results.json"
    if ($LASTEXITCODE -ne 0) { throw $name }
    $reports += "--fine=$name-results.json"
}
node tools/raises.mjs library library/raises.json @reports
```

BTN 2.5bbに対するSB・BBも同じ精度で計算できる。上記と同じ `$reports` に2標本を加える。こちらは簡易・精細とも同じ49組を解く。

```powershell
foreach ($sample in "fine","fine-alt") {
    $name = "$dir/BTN-$sample"
    dotnet $solver sizes "$dir/$sample.json" library .local/cache "$dir/BTN-direct.json" $name
    if ($LASTEXITCODE -ne 0) { throw $name }
    node tools/sizes.mjs $name "--out=$name-results.json"
    if ($LASTEXITCODE -ne 0) { throw $name }
    $reports += "--fine=$name-results.json"
}
node tools/raises.mjs library library/raises.json @reports
```

### 3席に同じ候補を与えた場合

CO・HJ・UTGに対するBTN・SB・BBについて、全席に共通する3ベットの7.5、9.5、11.5、13.5bbと、4ベットの最低額、2倍、2.25倍、2.5倍に限り、選び直す。SB・BBだけに大きい候補があることによる影響を除ける。上の2標本の集計を作成した後に実行する。

```powershell
node tools/size-effects.mjs library/raises.json "$dir/size-effects.json"
```

同じ席で、7.5から11.5へ上げたときの行動前EVの変化を測る。`twice` はオープナーが2倍を返す場合、`preferred` は各3ベットに対して自身のEVが最大になる額を返す場合。端末では標本1と標本2の差をそれぞれ0.001bb単位、ファイルではbbで記録する。各席で1額ずつ選ぶ場合のほか、3席とも同じ3ベット額を使う制約での最大損失が最も小さい額も求める。4ベットは席ごとに選べる。席ごとの損失は、同じ配札・応答条件の中でその席が首位となる額とのEV差。共通額を採ったときの損失の大きさから、座席別に額を変える価値を確認できる。

### どの手と行動で差が出るか

同じCOオープンに対する7.5 → 15と11.5 → 23（3ベット → 4ベット）を比較する。上記で保存した計算結果から求める。2人だけ、他席あり、2人だけで精細にした場合の3通りで、各2標本を用いる。

```powershell
$runs = "CO-direct-screen","CO-direct-alternate","CO-field-screen","CO-field-alternate","CO-fine","CO-fine-alt"
$dirs = $runs | ForEach-Object { Join-Path $dir $_ }
node tools/size-parts.mjs library "$dir/size-parts.json" @dirs
```

自分の手番が来るまでの各席のフォールドとオープン、手札の重複、コンボ数を考慮する。全ハンドの利得を到達確率で重み付けした合計が保存した判断前のEVと一致するかを調べる。行動ごとの寄与は、コールの収支、通常の3ベットで全員が降りた収入、通常の3ベットに対して誰かが参加したときの収支、直接オールインの収支に分ける。フォールドは0bb。例えば全員が降りたときの寄与は、3ベットする確率 × 後続全員が降りる確率 × オープナーが降りる確率 × 3ベット前のポットである。後ろのフォールド率とオープナーのフォールド率はそれぞれの枝に到達した場合の値を使う。

手札ごとの寄与は同じ合計を別の軸で分けたもので、行動別の寄与とは足せない。たとえば、QQ以上とAKの寄与は、その手でコールやオールインも選べる状態での収支に、その手が配られた割合を掛けたもの。金額を変えたときの戦略の変化を含む。ある手や行動だけを変えた効果とは区別する。

### 反復、手札分類、公開ボード分類を順に変える

COへの7.5 → 15と11.5 → 23を3席で比較する。簡易と精細の2人の計算を再利用し、同じ配札の設定で中間の2段階を補う。まず7回の更新を8回に、プリフロップ750反復を1,500に、ポストフロップ180反復を300にする。次にフロップの手札分類を8から16群に、最後に公開ボードの分類を1から4群に変える。変更の順番に依存する差で、各要因が独立に効くとは限らない。

```powershell
$levels = @()
foreach ($sample in "iterations","iterations-alt","private","private-alt") {
    $name = "$dir/CO-$sample"
    dotnet $solver sizes "$dir/$sample.json" library .local/cache "$dir/CO-control.json" $name
    if ($LASTEXITCODE -ne 0) { throw $name }
    node tools/sizes.mjs $name "--out=$name-results.json"
    if ($LASTEXITCODE -ne 0) { throw $name }
    $levels += "$name-results.json"
}
$levels += "$dir/CO-direct-screen-results.json","$dir/CO-direct-alternate-results.json"
$levels += "$dir/CO-fine-results.json","$dir/CO-fine-alt-results.json"
node tools/size-resolution.mjs "$dir/size-resolution.json" @levels
```

オープン表、配札、反復の設定と各額の収支を照合し、2標本とも4段階が揃ったときだけファイルを出力する。途中経過は出力先に `-` を指定して確認する。

## ポジション、コール、レーキの影響

COが2.3bbでオープンした後の、応答者の判断1回あたりのEV差（bb）。3ベットを7.5bbから11.5bbへ変え、COの4ベットはどちらも2倍とした。正なら11.5bbの方がよい。フォールド、コール、オールインも含む。各セルは双方が戦略を選び直した2条件の差。

|応答者|フロップ以降|NL50|レーキなし|NL50で初回コール不可|レーキなしで初回コール不可|
|---|---|---:|---:|---:|---:|
|BTN|後手|+0.00945|−0.00029|−0.03482|−0.05944|
|SB|先手|+0.02369|+0.01937|+0.01981|+0.00191|
|BB|先手|+0.03194|+0.02096|+0.01373|−0.00488|
|BTN|先手に変更|+0.02637|+0.01584|+0.02379|+0.00545|
|SB|後手に変更|+0.00914|−0.01733|−0.04672|−0.07068|
|BB|後手に変更|+0.01460|+0.00167|−0.05962|−0.08543|

- フロップ以降の先手と後手を交換すると、NL50・コール可では、先手の方が大きくする利点が約0.015〜0.017bb増えた。先に判断する側でポットを膨らませる傾向と合う。
- BTNでコールできる場合、3ベット額が7.5→11.5bbで、コールは15.2→16.9%、通常の3ベットは12.3→11.3%。これをコール不可に制限すると3ベットは17.3→13.2%で、小さくして参加する価値が高くなる。後ろからスクイーズされる実戦とは違い、ここではコールが必ず成功する条件と、最初からコールできない条件を対照にした。
- BBの+0.03194bbでは、COのEVが−0.00172bb、期待レーキが−0.03022bb。この収支だけからレーキの効果は求められない。レーキなしでも解き直すと+0.02096bbが残り、レーキの有無で変わったのは約0.011bb。COがオープンする確率はNL50のまま固定した。
- 2人限定の比較。フロップの私的な分類を8群、共有する群は1つ、ターン3群、リバー8区間、外側7回、プリフロップ750回、ポストフロップ180回。レーキなしのBTNでコール可のとき、外側の直近3回のEVの幅は最大0.0086bb。微小な差に優劣を付ける精度はない。

### 再計算

```powershell
node tools/size-controls.mjs prepare .local/controls
foreach ($name in "nl50","free") {
    $base = ".local/controls/$name"
    dotnet $solver sizes .local/controls/solver.json library .local/cache "$base.json" $base
    if ($LASTEXITCODE -ne 0) { throw $name }
    node tools/sizes.mjs $base "--out=$base-results.json"
    if ($LASTEXITCODE -ne 0) { throw $name }
}
node tools/size-controls.mjs report .local/controls .local/controls/results.json
```

比較条件の `noRake` が真ならオープン後のレーキのみをゼロにする。レーキなしで両者の利得の合計が初期ポットと等しいこと、入力のオープン戦略や配札条件の一致も点検する。上の3ベット額の広い候補や後続席ありの実験を同じ縮小条件で再計算するには、`sizes` の第1引数に生成された `.local/controls/solver.json` を指定する。

## 100bbのオープン額を比べる

ビュアーの100bbの初手、またはオープンに直接応答する席でハンドを選び、ハンド欄の比較ボタンを開く。「到達時」はその局面まで来る確率で重みづけした平均。ハンド名を選ぶと、上段はその手をオープナーが持つとき、下段はその手を応答者が持つときの数値に替わる。レイズ率にはオールインを含む。

この比較は**基本表の木**を使用する。通常のオープンをコールできるのはBBだけで、3ベット後の新たな参加もない。オープナーは毎回解き直す。100bb詳細から開いた場合もこの条件で比較する。SBでは初手でフォールド、リンプ、オープンの3択がある。EVはそれぞれの席の判断直前からの値で、オープンを選んだ手だけの平均ではない。小さな差を読むときは、レンジの変化や反復の残差にも注意する。

```powershell
node tools/opens.mjs prepare config/nl50.json .local/opens 3
foreach ($profile in Get-ChildItem .local/opens -File -Filter "open-*.json") {
    dotnet $solver solve $profile.FullName (Join-Path $profile.DirectoryName $profile.BaseName) .local/cache 100
    if ($LASTEXITCODE -ne 0) { throw $profile.Name }
}
node tools/opens.mjs report config/nl50.json .local/opens library library/opens.json
node tools/viewer.mjs check library
```

オープン額の候補は標準の各席の額をまとめた2、2.3、2.5、3bb。5つの初手ごとに、標準の額は元の基本表から読み、残り3額を別々に解く。3ベットは元のオープンからの倍率を保ち、続いて4ベットも元の3ベットに対する倍率で計算する。各段階で0.1bbに四捨五入する。例えばBTN 2.5 → BB 13 → BTN 27 は、BTN 2なら10.4 → 21.6。リンプ後のアイソレイズは固定。3ベットや4ベットを個別に最適化した比較とは目的が異なる。

集計時に有効な配札・反復条件、レーキとレイズ設定、各ファイルのダイジェストを点検する。応答席の平均はオープナーと重ならないハンドを数え、間の席のフォールドを基本表と同じ条件で掛けて、保存されたレイズ頻度と照合する。比較表はオープン位置ごとに分割し、元の標準額の解と一致するものを閲覧時に読み込む。
