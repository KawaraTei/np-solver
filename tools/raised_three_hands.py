"""Report BB play in the 3-bet pot, conditioning each line on legal BTN hands."""

import argparse
import json
from pathlib import Path

import numpy as np

from feedback_data import A, B, CARDS, CLASS, HANDS, legal_mass, read, save
from raised_batch import file
from raised_report import csv_file, serialize
from raised_three import POT, SPOTLIGHT, STATES, STEPS, setup
from raised_three_preflop import read_controls

# The seven lines are mutually exclusive and cover every deal. Sizes and
# response frequencies below are conditional on reaching their parent.
LINES = ("mass", "passive", "ev", "xx", "xbf", "xbc", "xbr", "bf", "bc", "br",
         "b33", "b75", "b125")
N = len(LINES)


def branches(row):
    """Joint BB hand mass for XX, XBF/XBC/XBR and BF/BC/BR per flop."""
    graph = json.loads(str(row["flopTree"]))
    active = [np.flatnonzero(w) for w in row["weights"]]
    hands = [row["combos"][indices] for indices in active]
    policy = [row["bbMix"].astype(float), row["btnMix"].astype(float)]
    offset, mixes = [0, 0], []
    for node in graph:
        seat, size = node["actor"], len(node["edges"])
        p = policy[seat][offset[seat]:offset[seat]+size]
        offset[seat] += size
        mixes.append(p / p.sum(axis=0))
    assert offset == [len(a) for a in policy] and graph[0]["actor"] == 0
    assert len(mixes[0]) == len(row["cb"])
    a, b = A[hands[0]], B[hands[0]]
    opponent = np.zeros(len(A))

    def compatible(p):
        opponent[hands[1]] = row["weights"][1, active[1]] * p
        by_card = np.bincount(A, opponent, 52) + np.bincount(B, opponent, 52)
        return opponent.sum() - by_card[a] - by_card[b] + opponent[hands[0]]

    mass = row["mass"][0, active[0]]
    result = np.zeros((len(mass), N))
    result[:, 0] = mass
    for i, key in enumerate(("passive", "played")):
        result[:, 1+i] = row[key][0, active[0]] * mass
    for i, action in enumerate(graph[0]["edges"]):
        child = action["child"]
        assert graph[child]["actor"] == 1
        if i:
            result[:, 9+i] = mixes[0][i] * mass
        for j, response in enumerate(graph[child]["edges"]):
            reach = mixes[0][i] * compatible(mixes[child][j])
            if i:
                assert response["move"] in ("Fold", "Call", "Raise", "Jam")
                result[:, 7+min(j, 2)] += reach
            elif not j:
                assert response["move"] == "Check"
                result[:, 3] = reach
            else:
                node = response["child"]
                assert graph[node]["actor"] == 0
                result[:, 4] += reach * mixes[node][0]
                result[:, 5] += reach * mixes[node][1]
                result[:, 6] += reach * mixes[node][2:].sum(axis=0)
    np.testing.assert_allclose(result[:, 3:10].sum(axis=1), mass, atol=1e-9, rtol=0)
    np.testing.assert_allclose(result[:, 7:10].sum(axis=1), result[:, 10:].sum(axis=1), atol=1e-9)
    check = row["weights"][0, active[0]] @ result
    np.testing.assert_allclose(check[2] / check[0], row["ev"][0], atol=1e-9)
    np.testing.assert_allclose(check[10:] / check[0], np.pad(row["cb"][1:], (0, 4-len(row["cb"]))), atol=1e-7)
    return hands[0], result


def describe(row):
    m, passive, ev, xx, xf, xc, xr, bf, bc, br, small, medium, large = row
    assert m > 0
    bet, faced = bf+bc+br, xf+xc+xr
    ratio = lambda x, y: x / y if y else None
    return dict(ev=ev/m, checkdown=passive/m, adjustment=(ev-passive)/m, realization=ratio(ev, passive),
                cb=bet/m, b33=small/m, b75=medium/m, b125=large/m,
                btnFold=ratio(bf, bet), btnCall=ratio(bc, bet), btnRaise=ratio(br, bet),
                btnBetAfterX=ratio(faced, xx+faced), bbFold=ratio(xf, faced),
                bbCall=ratio(xc, faced), bbRaise=ratio(xr, faced))


def matched(ids, lines, cards, store):
    # Same unpaired two-tone flop, neither hole rank hits. Match the three
    # possible suit relations *within* each board before weighting boards.
    if len(set(c[0] for c in cards)) != 3 or len(set(c[1] for c in cards)) != 2:
        return
    suits = np.bincount([CARDS.index(c) % 4 for c in cards], minlength=4)
    for h in SPOTLIGHT:
        if any(c[0] in h[:2] for c in cards):
            continue
        k = CLASS[ids] == HANDS.index(h)
        if not k.any():
            continue
        a, b = A[ids[k]] % 4, B[ids[k]] % 4
        count = 1 + (a == b) + np.maximum(suits[a], suits[b])
        x = lines[k]
        for name, take in (("flushDraw", count == 4), ("backdoor", count == 3), ("neither", count < 3)):
            if take.any():
                group = x[take].sum(axis=0)
                store.setdefault((h, name), np.zeros(N))[:] += group * x[:, 0].sum() / group[0]


def analyze(out, boards, state, source, weights, menu, post):
    types, suits = {}, {}
    for b in boards:
        with np.load(file(out, state, b, menu, STEPS[-1])) as z:
            row = dict(z)
        assert row["id"] == b["id"] and row["source"] == source and row["pot"] == POT
        ids, values = branches(row)
        values *= b["count"]
        rank = CLASS[ids]
        np.add.at(types.setdefault(b["type"], np.zeros((169, N))), rank, values)
        matched(ids, values, b["cards"], suits)
    hands = sum(types.values())
    live = weights[0] > 0
    expected = (np.array(post["checkdown"]) + post["adjustments"])[0]
    np.testing.assert_allclose(hands[live, 0], legal_mass(weights)[0, live], rtol=1e-10)
    np.testing.assert_allclose(hands[live, 2] / hands[live, 0], expected[live], rtol=0, atol=1e-9)
    total = weights[0] @ hands
    np.testing.assert_allclose(total[2] / total[0], post["history"][-1]["ev"][0], rtol=0, atol=1e-9)
    result = dict(overall=describe(total), byTexture={}, bySuit={}, byHand={}, byHandTexture={})
    for t, table in types.items():
        row = weights[0] @ table
        result["byTexture"][t] = dict(probability=row[0]/total[0], **describe(row))
        for h in SPOTLIGHT:
            j = HANDS.index(h)
            if table[j, 0]:
                p = table[j, 0] / hands[j, 0]
                result["byHandTexture"].setdefault(h, {})[t] = dict(probability=p, **describe(table[j]))
    for (h, label), row in suits.items():
        result["bySuit"].setdefault(h, {})[label] = describe(row)
    for h, row in zip(HANDS, hands, strict=True):
        if row[0] > 0:
            result["byHand"][h] = describe(row)
    for h, parts in result["byHandTexture"].items():
        contribution = sum(v["probability"] * v["adjustment"] for v in parts.values())
        np.testing.assert_allclose(contribution, post["adjustments"][0][HANDS.index(h)], atol=1e-9, rtol=0)
    return result


def report(root, cycle):
    plan, _, snapshots = setup(root, cycle)
    pilot = read(root / "pilot.json")
    menu = pilot["menu"]
    controls = read_controls(root, menu, snapshots)
    result = {}
    prices, textures, suits, detail = [], [], [], []
    for state in STATES:
        _, source, weights = snapshots[state]
        out = root / "all"
        post = read(out / f"all-{state}-{menu}.json")
        assert post["source"] == source and post["count"] == len(plan["boards"]) == 1755
        data = result[state] = analyze(out, plan["boards"], state, source, weights, menu, post)
        ref = controls[state]
        for j, h in enumerate(HANDS):
            check = post["checkdown"][0][j]
            adj = post["adjustments"][0][j]
            ev = check + adj
            live = data["byHand"].get(h)
            rates = [live.get(k) if live else None for k in list(data["overall"])[4:]]
            prices.append([state, h, weights[0, j], "average" if live else "best_response", check,
                           ref["reference"]["adjustment"][0][j], ref["standard"]["adjustment"][0][j],
                           ref["matched"]["adjustment"][0][j], pilot["adjustments"][state][menu][0][j],
                           adj, ev, ev/check, post["bestGain"][0][j] if live else None, *rates])
        for t, row in data["byTexture"].items():
            textures.append([state, t, *row.values()])
        for h, groups in data["byHandTexture"].items():
            for t, row in groups.items():
                detail.append([state, h, t, *row.values(), row["probability"] * row["adjustment"]])
        for h, groups in data["bySuit"].items():
            for k, row in groups.items():
                suits.append([state, h, k, *row.values()])
    fields = list(result["base"]["overall"])
    csv_file(root / "3bp-hands.csv", ["range", "hand", "weight", "method", "checkdown", "frozen",
             "bucketStandard", "bucketMatched", "pilot", "adjustment", "ev", "realization", "bestGain",
             *fields[4:]], prices)
    csv_file(root / "3bp-textures.csv", ["range", "texture", "probability", *fields], textures)
    csv_file(root / "3bp-hand-textures.csv", ["range", "hand", "texture", "probability", *fields,
             "contribution_bb"], detail)
    csv_file(root / "3bp-suits.csv", ["range", "hand", "suitRelation", *fields], suits)
    save(root / "3bp-lines.json", serialize(result))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--cycle", type=Path, default=Path(".local/raised-cycle"))
    args = parser.parse_args()
    report(args.root, args.cycle)
