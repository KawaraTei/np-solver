# BTN対BBの継続価値を検証する手順

[計算結果とハンド例](feedback.md) ｜ [分析用のページ](https://np-preflop.hiyoko-typing.chatgpt.site/feedback)

## 比較対象

[NL50の100bb設定](../config/nl50.json)を使う。UTG・HJ・COが降りてBTNが2.5bbにオープンし、SBがフォールド、BBがコールした局面。フロップ開始時のポットは5.5bb、残りは97.5bb。レーキは5%、上限4bb。元の3席の木にはSBのコール、スクイーズ、BBの13bbへの3ベットとBTNの27bbへの4ベットなどもある。

| ストリート | ターンまでの計算 | リバーまでの計算 |
|---|---|---|
| フロップ | BBチェック。BTNはチェック、33%、75%、125%。BBはフォールド、コール、レイズ50%・100%。レイズに対してフォールドかコール | 同左 |
| ターン | 両者ともチェックか75%。ベットにはフォールドかコール | 同左 |
| リバー | カードを配ってショーダウン | 両者ともチェックか75%。ベットにはフォールドかコール |

レイズ額はコールした後のポットに対する追加額で、チップは0.01bb刻み。各プレイヤーの手札が決まればターン45枚、リバー44枚を列挙する。どちらの条件でも、フロップで先のカードを確定させない。フロップのリードやオールインも選べる[通常表](postflop.md)とは候補が異なる。

## 出現率と抽出

1. [計画生成](../tools/feedback-plan.mjs)で全22,100通りを列挙。ランクとスートの関係が等しい1,755通りにまとめる。各ボードでBTNオープンとBBコールの両方の重みを掛け、手札同士とボードの重複を除く。1組の合法な手札にフロップが17,296通りあることを使って正規化する。
2. トリップス、上または下のペア、モノトーン、ホールカード2枚でストレートが完成しうるボードを先に分類する。それ以外は最高ランクでA、K、Q、J・T、9以下に分ける。スート数を加えて16種類。Aをローとして使えるケースも含む。
3. 類型内はボードIDに固定の接頭辞を加えたSHA-256順。次の候補は「類型の出現率 ÷ その類型での次の抽出番号」が大きい順。先頭188例に、まれなトリップス4例を加える。選定にCB率やEVの結果は使わない。
4. ターンまでの240反復を全1,755例で計算。リバーを含める192例は両条件で480反復まで進め、先頭24例は両条件で960反復まで進める。フロップの平均は類型ごとの出現率を固定し、その中で抽出ボードの配札確率に比例させる。各類型の全同型数と抽出数を使い、復元なし抽出として平均の標準誤差を近似する。これは抽出に伴うばらつきだけを表す。
5. 2人のボード計算で用いるレンジは、既存の[ボード別設定](../viewer/boards-btn-bb.json)に従う。各席の最大ウェイトの0.05%未満を除く。除外量と、SBが降りたという情報をボード配札に取り込まない近似がある。プリフロップの再計算ではSBを含む3席の配札を使う。

## フロップの採点

リバーまで解いた両者の平均戦略を基準にする。自分のフロップの最初の判断だけをターンまでの戦略に戻したとき、失うEVを測る。相手の戦略と自分のその後の行動は固定する。

- BTNの各コンボでは、リバーまで読んだ条件での各アクションのEVに、両条件の選択頻度の差を掛けて合計する。BBでは各CB額に対して同じことを行い、リバーまで読んだBTNがその額を使う確率と手札の重なりを含めて集計する。両席の差は別の実験なので足し合わせない。
- 集計の単位は同条件のシングルレイズポット100回あたりのbb。手札の詳細は、その判断に到達した1回あたりのbb。頻度の表はそれぞれの条件のレンジ分布を使い、EV差の計算は両方ともリバーまでの条件の到達率にそろえる。
- [フロップの集計](../tools/feedback_flop.py)では、同じランク3枚のスート違いを同じ組にまとめて4分割する。転用の試験では、ターンまでに得たアクション頻度、EV差、エクイティ、役・ドロー、ボードと手札を説明変数にする。チェックまたはフォールドに対する各アクションの相対EVがどれだけ変わるかを、リッジ回帰で予測する。
- 評価する1組を外し、残り3組の中だけで補正強度を選ぶ。候補は元の混合戦略、補正なしで最高EVを選択、予測差の25・50・75・100%を加えて最高EVを選択。元の混合戦略に対して予測上の改善が0.05bb未満なら手を替えない条件も比べる。学習の重みは浅い解の到達率、採点は深い解の到達率。転用の点数は評価用ボードでの実測値で、深い解に直接入れ替えた効果とは分ける。頻度の重なりは、各コンボでアクション別に小さい側の頻度を足し、到達率で平均する。
- 解き残しは、平均戦略に対する各席の最適応答で得られるEV増分の合計を測る。先頭24例では、240、480、960反復の最初のアクションを、共通の960反復の相手と後続の打ち方で再採点する。

リバーまでの解であまり使わない額では、その後の戦略が十分に学習されていないことがある。そこで[手番を固定した検証](../src/NpSolver.Core/BoardPrices.cs)も行う。上記の手札別集計とは独立に、計算中のゲームにターンまでの初手を戻して木を再評価し、EV差が一致することを確認する。さらに以下を分けて測る。

| 検証 | どこを替えるか | 測定値 |
|---|---|---|
| 後続を最適化 | 比較する席の初手だけをそれぞれの戦略に固定し、その後は相手の平均戦略に最適応答 | その席のEV差。相手が同じなら、後の判断を詰めても残る差 |
| 相手が対応 | 比較する席だけ初手を替え、相手が全判断で最適応答 | ターンまでの初手に対して相手が余分に取れるEV |
| 両席の初手を変更 | BTNのCBとBBの応答をいずれもターンまでの戦略に戻す。その後は両者ともリバーまでの平均戦略 | 各席が一方的に戦略を変更して得られる最大利得の合計。小さいほど、そのゲームで変更の余地が少ない |

レーキが変わるため、相手のEV差は自分のEV差を符号反転したものとは限らない。

チェックレイズへのコール率（`flop.json` の `facingRaise`）は、リバーまでの解でBTNがポットの33%をベットしたときのレンジを使う。例に挙げたBBの2枚と重なるコンボを除き、BTNのオープン頻度とCB頻度で重み付けして、50%と100%のチェックレイズへのコール率をそれぞれ求める。BTNがBBの2枚を知って戦略を変える想定は置かない。

また、初手だけ入れ替えて後を固定すると、以前はほとんど到達しなかった分岐に多くの手が流れ込み、相手に突かれやすくなる。そこで8例は[初手を固定して解き直す](../tools/feedback_lock.py)。頻度順の先頭4例と、途中の検証で差が大きかったA♠A♥2♦、A♠9♥2♦、J♠J♥2♦、Q♠8♠4♠を使う。後の4例は結果を見て選んだため、8例から全体の平均は推定しない。

- ターンまで学習したBTNの初手か、BBの各CBに対する応答のどちらかだけを、コンボ別に固定する。それ以外の両者の判断はリバーまで新たに学習する。J♠J♥2♦とQ♠8♠4♠は両条件とも480反復、残りは960反復。途中と最終の選択頻度が固定した値と一致するか検査する。
- 固定を課さずに解いたリバーありのEVから、固定して解いた場合の同じ席のEVを引く。相手の打ち方とレーキも変わる。制約内の両者の改善余地と、最後に固定を解除した場合の最適応答の利得は別に測る。

## プリフロップへの反映

[元の3席](../src/NpSolver/Feedback.cs)を外側12回まで計算し、最後に各コール分岐で使った継続価値を凍結する。検証前に全79判断の戦略とEVが元の保存データと一致することを確認する。BBがコールしたときのBTN対BBだけを差し替え、他のコール分岐をそのままにして3席を1,500反復で解き直す。SBの戦略やBBの3ベット率も再計算の結果として変化しうる。

[フロップ開始時の価格](../src/NpSolver.Core/BoardPrices.cs)は、各席についてボードと重ならない1,176コンボを対象にする。元のレンジ内は平均戦略、元のレンジ外から新たに入る手は相手の平均戦略に対する最適応答で評価する。後者は相手がレンジ変更にまだ対応しない楽観的な見積もりになりうる。

1. そのコンボのEVから、両者が最後までチェックした場合のEVを引く。相手の手札の重みとボードの同型数を掛け、169ハンドに集約する。全ボードでチェックダウンを積分すると、独立のプリフロップ勝率表 `hu.win` にレーキ後のポットを掛けた値になることを検算する。
2. 全1,755例のターンまでの値を基準とし、192例では「リバーまでの値 − 同じボードのターンまで240反復の値」だけを追加する。抽出分の和には類型ごとの同型数÷抽出数を掛け、分母には各ハンドの全合法配札量を使う。反復数だけ増やしたターンの値でも同じ計算を行う。
3. [対戦カード別の価格](../src/NpSolver.Core/SrpStudy.cs)を更新する。両席それぞれ169個の条件付き平均からは、169×169の対戦別の値は一意に決まらない。元の対戦関係を残し、レーキの増分を上限内にそろえた上で、両席の平均が一致するまで一方から他方へ差を移す。調整で対戦ごとの合計を変えない。
4. 検証では全1,755例のターンの情報を共通とし、リバーを含む結果のうち144例で補正し、残り48例から作った価格で採点する。4組を順番に使う。両者を変えたときの誤差と、1人だけが戦略を変更したときの利得を区別する。RMSEは169ハンドに対してコンボ数を重みにする。EV増分の分母はBTNまでフォールドで回った100回。SRPが成立しなかったハンドも含む。
5. [レンジ変更の感度](../tools/feedback_reprice.py)を調べる。更新後のBTNオープンとBBコールで同じ192例をターンまで再計算し、更新前との差を上と同様に推定する。新旧レンジに対してそれぞれ正しい合法配札量を使う。変更後の価格で両戦略を再採点し、さらに1回解き直す。リバーの補正を含む試算では、リバーによる差だけは最初のレンジのものを保つ。
6. 元のコールレンジに含まれない手を最適応答で評価した影響を分ける。両席の元のレンジ内だけで継続価値を差し替える条件（`inside`）と、レンジ外だけで差し替える条件（`outside`）も計算する。対象外の手は元の価格を維持する。戦略を固定する制約は置かず、どの条件でも全ハンドで各アクションを選べる。`inside` は4分割でも評価する。
7. ターンまでの試算で、両レンジを変えるとBBの改善が大幅に縮んだ。このため、リバー込みの差額の25%・50%だけを元の継続価値に加えて解く条件（`quarter`、`half`）も試す。混ぜる対象はEVで、戦略は改めて計算する。4分割の比較と、100%反映後のレンジで作った共通の価格で採点する。後者は、部分反映した戦略自身が到達するレンジとは異なる。
8. [リバーの影響も新レンジで測る](../tools/feedback_interaction.py)。リバーを480反復で終えたボードの中から、各類型で最初の2例ずつ、計32例を新レンジでも同じ反復数で解く。新旧それぞれのレンジで「リバーまで480反復 − ターンまで240反復」を計算し、新旧の差だけを5で求めた価格に加える。分母はそれぞれの全合法配札量。各ハンドの積算では、類型ごとの同型数をその類型の抽出数で割って重み付けする。
9. 各類型の1例目だけを使う組と2例目だけを使う組でも3席を解く。片方の16例で更新した戦略をもう片方の16例で採点し、更新前の戦略との差を見る。入れ替えるのは8の差分だけ。1,755例の基礎値、元のリバー192例、新レンジのターン192例は共通なので、評価用のボードを完全に分けた検証とは異なる。

公開レンジは学習や補正強度の選択には使わない。図からの推定と公式の集計値は[既存の照合方法](comparison.md)に従う。1,326コンボを均等に配った場合のアクション割合と、実際に前のアクションを経てその席に回ったときの割合は分母が違う。

BBのアクションの移動は、ハンドごとに反映前後で共通の割合を残し、減ったアクションから増えたアクションへ残りを振り分ける。オールインを3ベットに含めると3択なので、この振り分け方は一意に決まる。`preflop.bbTransitions` の各反映率の表は、行が反映前、列が反映後。いずれもフォールド、コール、3ベットの順。ペア、スーテッド、オフスート別でも分母は全1,326コンボで統一した。

### BBのコールが増えた原因を分ける

継続価値の更新対象を、両席の元のレンジ内、元のBBコールレンジ外、元のBTNオープンレンジ外の3つに分ける。レンジ内を両席まとめて扱うのは、両席のEVの和をレーキと整合させるため。レンジ外の手は元の配札での重みが0なので、片方ずつ変更できる。どの条件でも、プリフロップは全ハンドを使って3席を解き直す。

[要因別の検証](../tools/feedback_sources.py)は、反映前から100%と、25%から100%の2通り。3つのグループを選ぶ8通りの組み合わせをすべて計算する。その上で、1グループずつ100%に上げる順番を6通り試し、各グループを変更した時点の差を平均する。3つの平均の和は、全体の差に一致する。公開図との一致率やアクション頻度に対する寄与を調べる実験で、すべて192例の結果を使う。

レンジを変えて解き直した後は、BBが元のレンジから引き続きコールする手と、新たにコールする手を分ける。`entrants` の `change` は、変更後の同じBTNレンジを相手に、新旧の対戦別の継続価値を平均した差。チェックダウンの価値は両方で共通。`bestGain` は、変更後のゲームで平均戦略から最適応答に替えることで増えるEVを推定した値。`fixedCall` は元の3席の戦略を固定し、BBのコールを再評価した値。グループごとの集計は100%反映でのコール頻度とコンボ数で重みを付け、`fixedCall` には旧評価との差を記録する。

## 再計算

WindowsのPowerShell、.NET 10、Node.js 24、Python 3.13とNumPyで実行した。まず新しい実験用ディレクトリを使う。既に同じ設定の `library` があれば `solve` は省略できる。ベースのレンジとソルバーの版をそろえる。

```powershell
$exp = '.local/feedback'
$exe = "$exp/bin/NpSolver.exe"
$book = 'viewer/boards-btn-bb.json'
dotnet build src/NpSolver -c Release -p:UseSharedCompilation=false -o "$exp/bin"
& $exe solve config/nl50.json library .local/cache 100-BTN.SB.BB.joint
node tools/feedback-plan.mjs library $exp
node tools/feedback-features.mjs $exp
python -X utf8 tools/feedback_data.py $exp folds
& $exe feedback config/nl50.json $book library .local/cache "$exp/pf"
```

次の実行は長時間かかる。末尾3つの引数は開始番号、終了番号、並列数。数例だけ試す場合は、最初の行の終了番号を小さくする。全体の集計には所定の範囲のすべての結果が必要になる。

```powershell
node tools/feedback-run.mjs $exe library "$exp/plan.json" "$exp/main" turn 120,240 1 1755 3
node tools/feedback-run.mjs $exe library "$exp/deep.json" "$exp/paired" turn matched 1 192 2
node tools/feedback-run.mjs $exe library "$exp/deep.json" "$exp/audit" river matched 1 192 3 "$exp/paired"
```

- 進捗は出力先の `turn.log` と `river.log`。各計算を終えたところで止めるには同じディレクトリに `turn.stop` または `river.stop` を置く。再開時は自分で作った停止ファイルを外して同じコマンドを実行する。検証できた完了済みのボードはそのまま使う。
- 各プロセスの途中保存は[先読み計算と同じ](horizon.md)。ボードごとの `sizes` に置く `turn.pause`・`river.pause` と、上記の一括停止は別の機能。途中再開に必要な `.training` は残す。反復数の列を変えた比較は別の出力先で実行する。
- メモリが少ないときは並列数を下げる。新しいリバー計算は空き14GiB、ターン計算は6GiBを下回る間、開始を待つ。複数のコマンドを同時に実行する場合は空き容量を確認する。複数のプロセスで同じ局面を同時に書き込まない。

全フロップを集約し、深い解を反映する。

```powershell
python -X utf8 tools/feedback_data.py $exp census
python -X utf8 tools/feedback_data.py $exp matched
python -X utf8 tools/feedback_data.py $exp river
python -X utf8 tools/feedback_flop.py $exp
python -X utf8 tools/feedback_data.py $exp models
& $exe feedback config/nl50.json $book library .local/cache "$exp/pf" "$exp/models.json"
```

要因別の検証は、上記で計算済みの6条件を再利用し、残り10条件のプリフロップを解く。公開図と照合する場合は、後述の `feedback-overlap.mjs` を `models` と `sources` について実行して、最後の行に `--measured` を加える。

```powershell
python -X utf8 tools/feedback_sources.py $exp plan
& $exe feedback config/nl50.json $book library .local/cache "$exp/pf" "$exp/sources.json"
python -X utf8 tools/feedback_sources.py $exp report
```

`source-effects.json` の `rows` は0〜7の番号で各条件を示す。元のレンジ内に1、BBのレンジ外に2、BTNのレンジ外に4を割り当て、100%に変更したグループの番号を足す。たとえば `quarter.rows[3]` は、元のレンジ内とBBのレンジ外だけを100%にして、BTNのレンジ外は25%に据え置いた結果。`effects` は変更順ごとの寄与の平均、最小、最大。

初手を固定する8例の追加検証は次の手順で実行する。

```powershell
python -X utf8 tools/feedback_lock.py $exp plan
foreach ($seat in @('BTN','BB')) {
    node tools/feedback-run.mjs $exe library "$exp/lock.json" "$exp/lock-$seat" river matched 1 8 2 "$exp/paired" $seat
}
python -X utf8 tools/feedback_lock.py $exp report
```

`locks.json` の `delta` は、初手の固定を外して両者で解き直した場合のEV差。`unadjustedOpponent` は後続をつなぎ替えたままの相手の最適応答の差、`opponent` は初手だけ固定して互いに対応したときに相手が得るEVの差。`released` は初手を固定して解いた後、相手をそのままにして固定を外した場合の最適応答の利得。

`ordinary` は両者が自由、`locked` は片方の初手を固定した結果。BTNが125%を0.5%以上使う条件では、`overbet` にその額を打つ手の役・ドロー別の構成比と、BBが応答する手の例も記録する。BTNの構成比はフロップのコンボ別の重みに125%を打つ頻度を掛けて正規化。BBのフォールド率やコールEVは、その額を受けたときのコンボ別の重みを使う。

レンジを変えて再評価する場合は次の手順も実行する。ターンまでの `census` は全フロップの集約直後から実行できる。`integrated` にはリバーの計算も必要。

```powershell
python -X utf8 tools/feedback_reprice.py $exp initial
& $exe feedback config/nl50.json $book library .local/cache "$exp/pf" "$exp/initial.json"
foreach ($strategy in @('census','integrated')) {
    $rerun = "$exp/rerun-$strategy"
    python -X utf8 tools/feedback_reprice.py $exp prepare --strategy $strategy
    node tools/feedback-run.mjs $exe $rerun "$rerun/plan.json" "$rerun/main" turn 240 1 192 2
    python -X utf8 tools/feedback_reprice.py $exp reprice --strategy $strategy
    & $exe feedback config/nl50.json $book library .local/cache "$exp/pf" "$exp/$strategy-repeat.json"
    python -X utf8 tools/feedback_reprice.py $exp report --strategy $strategy
}
```

最後に数値と閲覧データを作る。既存の[公開図の測定](comparison.md)を行った場合だけ `node tools/feedback-overlap.mjs $exp 測定結果のファイル` を実行し、集計に `--measured` を付ける。レンジの再評価も行った場合は、同じコマンドに末尾の引数 `census-repeat`、`integrated-repeat` を加え、それぞれについても実行する。図の個別の色やハンド別の読み取り結果は配布しない。

```powershell
python -X utf8 tools/feedback_report.py $exp
```

新しいレンジに対してリバーまで解き直す追加検証には、上記の `integrated` の再評価を使う。公開図と照合する場合は、最後の行の前に `node tools/feedback-overlap.mjs $exp 測定結果のファイル river-repeat` を実行し、最後の行に `--measured` を加える。

```powershell
$rerun = "$exp/rerun-integrated"
python -X utf8 tools/feedback_interaction.py $exp plan
node tools/feedback-run.mjs $exe $rerun "$rerun/river.json" "$rerun/deep" river matched 1 32 3
python -X utf8 tools/feedback_interaction.py $exp reprice
& $exe feedback config/nl50.json $book library .local/cache "$exp/pf" "$exp/river-repeat.json"
python -X utf8 tools/feedback_interaction.py $exp report
```

`interaction.json` の `integrated-repeat` がリバー再解析前、`river-repeat` が再解析後。`river-a` と `river-b` は16例ずつで更新した戦略。`cross` の各行はその戦略を `against` の組で評価した結果で、`before` と `after` は反映前の戦略に対する各席のEV差、`firstChange` はその席の初手だけを替えた場合の再解析前後の差。配列の順はBB、BTN。全件をまとめた評価では `results` の `gain` が席全体、`first` が初手だけのEV差。

同時に `bb-river.csv` を出力する。各行はBBの1ハンド。`base`、`quarter`、`half`、`full` は初回の反映率0・25・50・100%。`before` と `after` がリバー再解析の前後、`panel_a` と `panel_b` が各16例。`pct` は確率を百分率で、`call_change_pt` は後から前を引いたポイント差で示す。`raise_pct` はオールイン込み。`call_ev_bb` と `threebet_ev_bb` は解き直した戦略に対するコールと13bbへの3ベットのEV。`fixed_call_ev_bb` はプリフロップ戦略を3席とも初回の反映前に固定したコールEV。いずれもフォールドを0bbとする。

`census.csv` は1,755行。ターンのベットまで240反復、出現確率とアクション頻度は0〜1。BBの4択は、対応する額のCBを受けたときの頻度。各席のEVはフロップ開始からの獲得額で、プリフロップですでに支払った2.5bbは引いていない。

`summary.json` に全体、各類型、各ボード、プリフロップを収録する。`flop.json` には役・ドロー別、CB額別、反復数別の値を収録する。`choices` は各評価組で使った補正倍率と最低改善幅、`null` は元の混合戦略のまま。`examples` には転用の効果に大きく寄与した手を載せる。`tp`、`predicted`、`rp` はターンまで、転用、リバーまでの選択頻度、`rv` は採点に使ったアクションEV。集計ファイルの配列はフロップがBTN・BB、プリフロップの価格と改善幅がBB・BTN、3席の残存利得はBTN・SB・BBの順。値は原則1回あたりのbb、頻度は0〜1。

ブラウザで開くには[ボード集の作成](postflop.md)を済ませ、同じ `library` に次のデータを追加する。リバー再解析を行わずに初回の結果だけを収録する場合は `--river` を外す。入力に使ったプリフロップ表のダイジェストとボード設定が異なる場合は混在させない。

```powershell
node tools/feedback-pack.mjs $exp library --river
node tools/viewer.mjs check library
node tools/viewer.mjs serve library 7361
```

[ローカルの先読み比較](http://127.0.0.1:7361/feedback.html)で集計の行を選ぶ。ページを開くと集計を読み込み、フロップを選ぶたびに該当する1局面のアクション表を取得する。ハンドの混合比は16ビット、EVは32ビット浮動小数点で保存する。圧縮後のデータを再度読み、元のEV・頻度・差と照合してから索引を差し替える。
