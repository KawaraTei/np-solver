import assert from "node:assert/strict";

// Fixed, disjoint groups for examining the composition of a range. Do
// not use the solver's action or the reference to decide group membership.
export function handGroups(rows) {
  const groups = {
    "22–66": /^(22|33|44|55|66)$/,
    "77–JJ": /^(77|88|99|TT|JJ)$/,
    "QQ+ / AK": /^(AA|KK|QQ|AK[so])$/,
    "A2s–A5s": /^A[2-5]s$/,
    "A2o–A8o": /^A[2-8]o$/,
    "54s–T9s": /^(54|65|76|87|98|T9)s$/,
    "54o–T9o": /^(54|65|76|87|98|T9)o$/,
    "KQ,KJ,KT,QJ,QT,JT (o)": /^(K[QJT]|Q[JT]|JT)o$/
  };
  const byName = new Map([...Object.keys(groups), "other"].map(name => [name, []]));
  for (const row of rows) {
    const matches = Object.keys(groups).filter(name => groups[name].test(row.h));
    assert(matches.length <= 1, "Overlapping groups");
    byName.get(matches[0] ?? "other").push(row);
  }
  return byName;
}
