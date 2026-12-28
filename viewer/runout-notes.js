// The key is the content address of the turn index. It references all 49
// details, so a note cannot silently follow a change of ranges or betting tree.
const examples={
  "b-0f8e9b170a492b4b040fbde6.bin": { // K♣9♥4♠
    turn:"Ad",river:"7h",title:"7♥で見る平均勝率と強い手の割合",
    text:"ブリックの7♥が出ると、BTNの平均勝率は両者チェックで49.1%、75%にコールで43.3%。一方、勝率80%以上の手は12.7%から24.4%に増えます。後者では強いツーペアだけでBTN全体の19.2%を占めます。"
  },
  "b-ab4759fd3bc0f8975a64c5d6.bin": { // K♥9♥4♠
    turn:"6s",river:"Jc",title:"チェックで残したQTがJ♣で完成",
    text:"BTNの勝率はリバー直前に①27.7%、②47.2%。J♣でQTがストレートになり、①44.6%、②46.5%まで近づきます。勝率80%以上のストレートはBTN全体の①13.0%、②1.1%です。"
  },
};
export const runoutNote=example=>examples[example.runoutFile];
