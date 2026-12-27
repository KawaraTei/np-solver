// The keys identify the exact published experiments, including their ranges
// and betting menus. Never show an old interpretation on a different solve.
// Examples specify a combo, the CB as a percentage of the pot, and an optional
// BB response. All numbers in the tables come from the matching strategy.
const notes={
  "b-9a9b65b1b4324232e57dd14a.bin": { // As 7d 2c
    title:"トップペアを控え、セカンドペアで小さく打つ",
    reply:"レイズ計はほぼ同じで、R50%が中心に",
    text:"BTNのCB率の変化は小さくても、打つ手は入れ替わります。A♣K♦はチェックに回り、7のペアやセットで33%が増えます。",
    groups:["トップペア","セカンドペア"],
    hands:[["AcKd",75],["9s7s",33],["Td9d",33]],
    detail:"T♦9♦は75%から33%に移ります。どちらの条件でも、この2つの額のEV差は0.01bb未満です。"
  },
  "b-dca1656b61d0779603419c85.bin": { // 7s 6s 5d
    title:"ガットショットでCBが増え、FDで減る",
    reply:"R50%が倍増し、R100%はほぼ使わない",
    text:"BTNは4を引けばストレートになるK♣3♣で、チェックから33%と75%の打ち分けに移ります。スペードのドローは逆にチェックが増えます。",
    groups:["ガットショット","FD"],
    hands:[["Kc3c",33],["Kc3c",75],["JsTs",75]],
    detail:"リバーでベットできるとき、J♠T♠は75%よりチェックのEVが約0.47bb高くなります。"
  },
  "b-67c5fb563febed9c440c45e2.bin": { // Qh Qs 4d
    title:"33%が主流になり、BBの小さいレイズも増える",
    reply:"CBの約4回に1回をR50%で返す",
    text:"BTNはどちらの条件でもトリップスでほぼ必ずCBを打ちます。CBが増えるのは、ボードのペアだけの手やポケットペアです。",
    groups:["ボードのペアのみ","トリップス"],
    hands:[["6s6c",33],["3s3d",33],["Js8s",75]],
    detail:"6♠6♣はチェックから33%へ。3♠3♦はどちらもほぼ全てCBで、額が75%から33%に変わります。J♠8♠は逆にチェックが増えます。"
  },
  "b-8493ea7f0cc7b7f39d0c5df2.bin": { // Js 8s 3s
    title:"完成フラッシュでも低い手はチェックへ",
    reply:"レイズ計はほぼ横ばいで、R100%からR50%へ",
    text:"BTN全体では33%が増えます。K♠4♠は75%から33%に移り、9♠6♠はチェックに回ります。",
    groups:["フラッシュ","トップペア"],
    hands:[["Ks4s",33],["9s6s",75],["As4s",33,50],["Ks9s",33,50]],
    detail:"BBのレイズ計はほぼ同じでも、主な額はR100%からR50%に替わります。33%に対してA♠4♠はR50%を使い、K♠9♠はほぼ全てコールします。"
  },
  "b-edb6fe552349b9e317c69a88.bin": { // Kc 9h 4s
    title:"75%が減り、33%と125%に分かれる",
    reply:"R100%が増え、R50%はほぼ横ばい",
    text:"KがクラブのK94では、BTNが33%を使うようになりCB計も上がります。KがハートのK94では、33%とCB計がともに下がります。",
    groups:["トップペア","下位のペア"],
    hands:[["Ah4h",33],["Ah4h",125],["8h6h",125]],
    detail:"A♥4♥はペアとバックドアFDです。33%を多く使いますが、リバーでベットできる条件でも125%とのEV差は0.001bb未満です。",
    related:"k-nine"
  },
  "b-7a60b7f4ba7f171bd7250743.bin": { // Ks Qd 6d
    title:"同じポケット3でもダイヤの有無で分かれる",
    reply:"R50%がほぼ消え、R100%は増える",
    text:"BTNのCB計はほとんど変わりません。3♦を含むポケット3は125%に移りますが、3♥3♣はほぼ全てチェックのままです。",
    groups:["アンダーペア","FD"],
    hands:[["3s3d",125],["3s3h",125],["3h3c",125],["9d5d",125]],
    detail:"ダイヤを2枚持つ9♦5♦は逆にチェックへ。リバーでベットできる条件では、125%のEVがチェックより約0.39bb低くなります。"
  },
  "b-394ff1a35ffb8dfb9187b064.bin": { // Kh 9h 4s
    title:"CBは減る一方、125%は増える",
    reply:"両方のレイズが減り、残るのは主にR100%",
    text:"KがハートのK94では、BTNの75%が減り、125%がCBの大半を占めます。A♥4♥はボトムペアとナッツFDで大きく打ち、8♥6♥は同じハート2枚でもチェックへ回ります。",
    groups:["ナッツFD","FD"],
    hands:[["Ah4h",125],["8h6h",75],["4d4c",125,100],["AsJs",125]],
    detail:"BBのセットは125%に対してR100%が増えます。A♠J♠はほぼチェックです。手札を開くと、チェック時とコールされたときの勝率を比べられます。",
    related:"k-rainbow"
  },
  "b-395aee320bf3d8c05ffc70b9.bin": { // Th 9c 8h
    title:"75%のCBは全体で増え、ストレートでは減る",
    reply:"R100%が減り、R50%の方が多くなる",
    text:"BTNは75%をより多く使います。5♠5♥はチェックから75%へ移り、完成したストレートの7♣6♣は逆にチェックへ回ります。",
    groups:["アンダーペア","ストレート"],
    hands:[["5s5h",75],["7c6c",75],["Js7s",75],["Jh7h",75],["QcJc",75]],
    detail:"同じJ7でも、J♠7♠はほぼチェック。フラッシュも引けるJ♥7♥は打ち続けます。ナッツのQ♣J♣はほぼ毎回75%を打ちます。"
  },
};

export const reading=b=>notes[b?.cbFile];
