// The key is the content address of the turn index. It references all 49
// details, so a note cannot silently follow a change of ranges or betting tree.
const examples={
  "b-ab4759fd3bc0f8975a64c5d6.bin": { // K♥9♥4♠
    turn:"6s",river:"Jc",title:"チェックで残したQTがJ♣で完成",
    text:"BTNの勝率はリバー直前に①27.7%、②47.2%。J♣でQTがストレートになり、①44.6%、②46.5%まで近づきます。勝率80%以上のストレートはBTN全体の①13.0%、②1.1%です。"
  },
};
export const runoutNote=example=>examples[example.runoutFile];
