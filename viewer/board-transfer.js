// The small JSON groups and the column-packed action tables both arrive
// uncompressed here, whether gzip ran in fetch or in DecompressionStream.
const text=new TextDecoder();
function base64(data) {
  let value="";
  for (let i=0;i<data.length;i+=8192) value+=String.fromCharCode(...data.subarray(i,i+8192));
  return btoa(value);
}

export function unpackBoard(bytes) {
  if (text.decode(bytes.subarray(0,4))!=="NPT1") return JSON.parse(text.decode(bytes));
  const end=bytes.indexOf(10,4);
  if (end<0) throw Error("アクション表のヘッダーを読み込めません。");
  const [street,lengths]=JSON.parse(text.decode(bytes.subarray(4,end)));
  let offset=end+1;
  const pos=lengths.map(len=>{const start=offset;offset+=len;return start;});
  const stop=[...pos.slice(1),offset];
  if (offset!==bytes.length || pos.length!==8) throw Error("アクション表の長さが一致しません。");
  for (const node of street.nodes) {
    const fold=node.actions[0].move==="Fold";
    const data=new Uint8Array(node.table);
    let i=0;
    while (i<data.length) {
      const lo=bytes[pos[0]++],hi=bytes[pos[1]++];
      data[i++]=lo;data[i++]=hi;
      if (!lo&&!hi) {
        if (fold) {data[i++]=bytes[pos[2]++];data[i++]=bytes[pos[2]++];}
        continue;
      }
      const mask=data[i++]=bytes[pos[3]++];
      for (let m=mask;m&(m-1);m&=m-1) {
        data[i++]=bytes[pos[4]++];
        data[i++]=bytes[pos[5]++];
      }
      for (let a=Number(fold);a<node.actions.length;a++) {
        data[i++]=bytes[pos[6]++];
        data[i++]=bytes[pos[7]++];
      }
    }
    if (i!==data.length) throw Error("手札のデータが途中で切れています。");
    node.table=base64(data);
  }
  if (pos.some((p,i)=>p!==stop[i])) throw Error("手札のデータが一致しません。");
  return street;
}
