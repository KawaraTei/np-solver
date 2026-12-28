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
};
export const runoutNote=example=>examples[example.runoutFile];
