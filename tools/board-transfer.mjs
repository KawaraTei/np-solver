import {gzipSync,gunzipSync} from "node:zlib";
import {strict as assert} from "node:assert";
import {unpackBoard} from "../viewer/board-transfer.js";

// File IDs name the canonical library blobs. Only the representation on the
// wire changes. Group like bytes together before gzip so sparse flags, high
// bytes and recurring values can match even across different row lengths.
export function boardTransfer(bytes) {
  if (bytes.length < 96*1024) return bytes;
  const original=gunzipSync(bytes).toString("utf8");
  const street=JSON.parse(original);
  if (!street.nodes?.[0]?.table || street.floatEv) return bytes;
  const columns=Array.from({length:8},()=>[]);
  for (const node of street.nodes) {
    const data=Buffer.from(node.table,"base64");
    node.table=data.length;
    const fold=node.actions[0].move==="Fold";
    let pos=0;
    while (pos<data.length) {
      const mass=data.readUInt16LE(pos);
      columns[0].push(data[pos++]);
      columns[1].push(data[pos++]);
      if (!mass) {
        if (fold) columns[2].push(data[pos++],data[pos++]);
        continue;
      }
      const mask=data[pos++];
      columns[3].push(mask);
      // Only the first k-1 of k nonzero frequencies are stored.
      for (let m=mask;m&(m-1);m&=m-1) {
        columns[4].push(data[pos++]);
        columns[5].push(data[pos++]);
      }
      for (let i=Number(fold);i<node.actions.length;i++) {
        columns[6].push(data[pos++]);
        columns[7].push(data[pos++]);
      }
    }
    assert.equal(pos,data.length);
  }
  const header=JSON.stringify([street,columns.map(c=>c.length)]);
  const wire=gzipSync(Buffer.concat([Buffer.from("NPT1"+header+"\n"),...columns.map(c=>Buffer.from(c))]),{level:9});
  if (wire.length>=bytes.length) return bytes;
  // Exercise the browser decoder on every published table. This checks the
  // entire payload, including rare responses and EVs, without rounding.
  assert(JSON.stringify(unpackBoard(gunzipSync(wire)))===original,"Board transfer changed a decision");
  return wire;
}
