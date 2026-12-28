// The key is the content address of the turn index. It references all 49
// details, so a note cannot silently follow a change of ranges or betting tree.
const examples={
  "b-fef3f09c3381606d91630b13.bin": { // A♠7♦2♣
    turn:"9h",river:"Ah",title:"A♥で強いトリップスの多い側が逆転",
    text:"EQが80%以上のトリップスは、X-XならBTNに22.3%、BBに11.1%。X-B33-Cを通ると、BTNは10.2%に減り、BBは25.9%に増えます。"
  },
  "b-f6c91c7fea207c4be9498388.bin": { // J♠8♠3♠
    turn:"As",river:"6s",title:"5枚目の♠でBBの先打ちが増える",
    text:"X-B33-CでBBが先に打つ頻度は、6♦なら0.1%、6♠なら60.1%。6♠でボードのフラッシュを上回る♠を持つのはBBの46.7%、BTNの30.3%です。"
  },
  "b-0f8e9b170a492b4b040fbde6.bin": { // K♣9♥4♠
    turn:"Ad",river:"7h",title:"BTNは強い手が増えても平均EQが下がる",
    text:"7♥では、X-XよりX-B75-CのほうがBTNの平均EQは5.8pt低く、EQが80%以上の手は12.7%から24.4%に増えます。X-B75-Cでは強いツーペアだけでBTN全体の19.2%を占めます。"
  },
  "b-df06b3768d9fefac29c48dc2.bin": { // T♥9♣8♥
    turn:"Ah",river:"3h",title:"4枚目の♥で効いてくるBTNのK♥",
    text:"BTNのK♥持ちはX-Xで4.3%、X-B33-Cで15.0%。3♥でEQが80%以上になるフラッシュも24.1%から41.0%に増え、BBチェック後のベット率は42.1%から64.4%に上がります。"
  },
  "b-6f8bb06ab5fbd2f154c455a2.bin": { // 9♥4♠4♣
    turn:"Kd",river:"Jc",title:"K♦で大きく打ったQTにJ♣が落ちる",
    text:"BTNはQTで66.1%の頻度で125%ポットを打ちます。J♣でストレートになるQTはX-XでBTNの0.3%、X-B125-Cで12.5%。リバー直前に39.5%だったX-B125-CのBTNのEQは57.7%に上がります。"
  },
  "b-ab4759fd3bc0f8975a64c5d6.bin": { // K♥9♥4♠
    turn:"6s",river:"Jc",title:"チェックで残したQTがJ♣で完成",
    text:"BTNは6♠でQTを83.1%チェックします。J♣でストレートになるQTはX-XでBTNの13.0%、X-B75-Cで1.1%。2ラインのBTNのEQ差が19.5ptから1.8ptに縮まります。"
  },
  "b-5da1b02747d6befd670efe44.bin": { // A♦J♦5♠
    turn:"6s",river:"8d",title:"8♦と8♠でBBの先打ちが変わる",
    text:"X-Xの後、BTNのフラッシュは8♦で8.5%、8♠で2.6%。BBの先打ちはそれぞれ30.0%と61.9%です。X-B75-Cの後はBBの先打ちが8♦で8.5%、8♠で14.9%に下がります。"
  },
  "b-65893e893f55228572ea3926.bin": { // K♠Q♦6♦
    turn:"7c",river:"As",title:"A♠でBTNのEQが両ラインとも50%を超える",
    text:"X-B125-CでのBTNのEQは、2♣なら39.7%、A♠なら64.0%。A♠でAを持つのはBTNの35.6%、BBの6.9%です。ストレートになるJTもBTNに7.5%、BBに1.5%残ります。"
  },
  "b-dfbafdb3a78a504c57d14fe4.bin": { // Q♥Q♠4♦
    turn:"8c",river:"Ad",title:"同じオーバーカードでもA♦とK♦で差がつく",
    text:"X-B33-CでのBTNのEQは、K♦なら49.5%、A♦なら34.3%。A♦でAを持つのはBBの48.2%、BTNの11.2%です。X-XではBBの35.8%、BTNの52.6%と逆転します。"
  },
  "b-5ceb9caaf30b93ade5d6a989.bin": { // 8♦5♣2♠
    turn:"8h",river:"6d",title:"6♦でストレートになる97はどちらに残るか",
    text:"BTNが8♥で97をチェックするのは14.0%。リバーで97が占める割合はX-XでBTNの2.0%、X-B75-CでBTNの7.5%です。後者ではBBの97は0.1%未満です。"
  },
  "b-255cb86cefb8d347df0d3af5.bin": { // K♥8♥3♣
    turn:"8s",river:"6c",title:"ブリックの6♣でBBの先打ちに50ptの差",
    text:"X-XではEQが80%以上のトリップスがBBに10.9%、BTNに1.9%残ります。X-B75-Cでは17.9%と17.7%で並び、BBの先打ちは52.5%から2.3%に下がります。"
  },
  "b-65ac04dda530293c665b9ae9.bin": { // 7♠6♠5♦
    turn:"4h",river:"3d",title:"ボードのストレートを上回る8",
    text:"3♦で全員がストレート。8を持つ割合はX-XではBBの24.8%、BTNの13.5%です。X-B33-CではBBの30.5%、BTNの29.9%とほぼ並び、BTNのEQは50.0%になります。"
  },
  "b-5fad9adda629264529941555.bin": { // Q♦J♥T♠
    turn:"Kd",river:"9h",title:"9♥でボードを上回るAを持つ割合",
    text:"Aを持つ割合はX-XでBBの29.6%、BTNの28.7%。X-B33-CではBBの40.6%、BTNの49.6%です。リバーがA♠なら全員が同じストレートで引き分けます。"
  },
};
export const runoutNote=example=>examples[example.runoutFile];
