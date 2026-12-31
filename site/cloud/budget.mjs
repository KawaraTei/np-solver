import assert from "node:assert/strict";

// Deliberately below R2 Standard's account-wide free allowances. Keep the
// inventory under one API page, including old versions and interrupted uploads.
export const limits = {bytes:8_000_000_000, objects:800, batch:100, classA:500_000, total:8_000_000};

export function checkAccount(subscriptions, bucket, european, managed, custom) {
  assert(subscriptions.length===1 && subscriptions[0].rate_plan?.id==="r2_paid" &&
    subscriptions[0].price===0, "Expected only the zero-base-price R2 subscription and Workers Free");
  assert(bucket.storage_class==="Standard" && european.length===0,
    "Expected one dedicated R2 Standard bucket");
  assert(managed.enabled===false && custom.domains.length===0, "Direct R2 public access must be off");
}

export function checkBudget(existing, planned, rows) {
  assert(Array.isArray(rows) && rows.length<100, "Incomplete R2 usage");
  let classA=0, total=0;
  for (const {dimensions:{actionType},sum:{requests}} of rows) {
    assert(Number.isSafeInteger(requests) && requests>=0);
    // Count unknown operations against the smaller Class A allowance too.
    if (!["GetObject","HeadObject"].includes(actionType)) classA+=requests;
    total+=requests;
  }
  const stored=new Map();
  let bytes=0;
  for (const {key,size,storage_class} of existing) {
    assert(storage_class==="Standard" && Number.isSafeInteger(size) && size>0);
    assert(/^(packs\/[a-f0-9]{64}|releases\/[a-f0-9]{32}\.json)$/.test(key),"Unexpected R2 object");
    bytes+=size;
    stored.set(key,size);
  }
  const changes=[];
  for (const file of planned) {
    assert(Number.isSafeInteger(file.size) && file.size>0);
    if (stored.has(file.key)) {
      assert.equal(stored.get(file.key),file.size,"Existing object size mismatch");
    } else {
      changes.push(file);
      bytes+=file.size;
    }
  }
  const objects=existing.length+changes.length;
  assert(bytes<=limits.bytes && objects<=limits.objects,"R2 storage or object safety limit reached");
  assert(changes.length<=limits.batch,"R2 upload batch too large");
  // Include inventory calls, one PUT per new object and readback of every planned object.
  assert(classA+10+changes.length<=limits.classA && total+10+changes.length+planned.length<=limits.total,
    "R2 operations safety limit reached");
  return {changes,bytes,objects,classA,total};
}
