"""LJ 2bb / four folds / BB call. Reprice the current 100bb range (#147)."""

import argparse
import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np

from feedback_data import CARDS, CLASS, COUNT, HANDS, PAIRS, legal_mass, read, save
from raised_batch import game_book, settings, solve_games
from raised_check import compare
from raised_report import (amounts, board_csv, checkdown, collect, csv_file, mae, panels,
                           serialize, summary)

BENCH = Path("benchmarks")
INPUT = BENCH / "raised-lj-input-nl50-100.json"
OPENING = "UTG.field"  # Stable library key for LJ at a six-handed table.
STEPS = [120, 240, 480]
MENU = "three"


def extract(library):
    data = library / "data"
    index = read(data / "index.json")
    entry, = [e for e in index["entries"] if e["stack"] == 100
              and e["opener"] == "UTG" and e.get("field")]
    path = data / entry["file"]
    assert hashlib.sha256(path.read_bytes()).hexdigest() == entry["digest"]
    assert index["hands"] == HANDS and (index["rake"], index["cap"]) == (.05, 4)
    tree = read(path)
    nodes = {n["id"]: n for n in tree["nodes"]}
    first = nodes[OPENING]
    opened, = [a for a in first["actions"] if a["move"] == "Open"]
    assert first["actor"] == "UTG" and opened["to"] == 2
    key = opened["next"]
    for seat in ("HJ", "CO", "BTN", "SB"):
        assert nodes[key]["actor"] == seat
        fold, = [a for a in nodes[key]["actions"] if a["move"] == "Fold"]
        key = fold["next"]
    bb = nodes[key]
    assert bb["actor"] == "BB" and bb["paid"] == 1 and bb["pot"] == 3.5
    actions = {a["move"]: a for a in bb["actions"]}
    call = actions["Call"]
    assert call["to"] == opened["to"] and call["next"] is None
    assert actions["ThreeBet"]["to"] == 12 and not any(actions["Fold"]["ev"])
    return dict(tree=entry["digest"], opening=OPENING, hands=HANDS, paid=bb["paid"],
                pot=bb["pot"] + call["to"] - bb["paid"], stack=tree["stack"] - call["to"],
                rake=index["rake"], cap=index["cap"], raw=[call["mix"], opened["mix"]],
                actions={k: dict(to=a["to"], mix=a["mix"], ev=a["ev"]) for k, a in actions.items()
                         if k in ("ThreeBet", "Jam")}, callEV=call["ev"])


def widen(inputs):
    # Stress-test a change to BB alone. The rule only uses the old preflop
    # table, never chart frequencies or EVs for any of the sampled flops.
    call, opened = np.array(inputs["raw"])
    fold = 1 - call - sum(np.array(a["mix"]) for a in inputs["actions"].values())
    assert fold.min() >= -1e-5
    extra = .25 * np.maximum(0, fold) * (np.array(inputs["callEV"]) >= -.15)
    return dict(inputs, raw=[(call + extra).tolist(), opened.tolist()])


def setup(root, inputs):
    plan, sample, _, _ = settings(BENCH)
    assert inputs["opening"] == OPENING and inputs["hands"] == HANDS
    assert (inputs["pot"], inputs["stack"], inputs["paid"]) == (4.5, 98, 1)
    assert len({tuple(c[0] for c in b["cards"]) for b in sample}) == 32
    plan.update(opening=OPENING, boards=sample)
    # Keep the 1,755-flop texture counts in plan["types"] for expansion.
    raw = np.array(inputs["raw"])
    weights = raw / raw.max(axis=1, keepdims=True)
    weights[weights < plan["cutoff"]] = 0
    game = game_book(plan)
    digest = hashlib.sha256(json.dumps([inputs, game], sort_keys=True).encode()).hexdigest()
    snapshot = {k: inputs[k] for k in ("opening", "hands", "pot", "stack", "rake", "cap", "raw")}
    snapshot["source"] = digest
    root.mkdir(parents=True, exist_ok=True)
    for name, value in (("ranges.json", snapshot), ("book.json", game)):
        path = root / name
        if path.exists():
            if read(path) != value:
                raise ValueError(f"Changed experiment in {root}. Use a separate directory.")
        else:
            save(path, value)
    return plan, sample, (root / "ranges.json", digest, weights)


def reference_board(boards, weights, wider):
    if not wider:
        return boards[0]
    # Check precisely the wide case that exercises the largest CUDA block.
    def width(board):
        live = ~np.isin(PAIRS, [CARDS.index(c) for c in board["cards"]]).any(axis=1)
        return np.count_nonzero(weights[0, CLASS[live]])
    return max(boards, key=width)


def panel_stats(contributions, passive):
    # Choose one of two representatives in each texture. These are
    # sensitivity checks on the same 32 flops, not independent samples.
    a, b = np.split(contributions, 2)
    estimates = passive + np.stack((a.sum(axis=0), b.sum(axis=0)))
    mean = estimates.mean(axis=0)
    low = passive + np.minimum(a, b).sum(axis=0)
    high = passive + np.maximum(a, b).sum(axis=0)
    positive = np.zeros_like(mean, dtype=int)
    for start in range(0, 1 << 16, 4096):
        bits = (np.arange(start, start + 4096)[:, None] >> np.arange(16)) & 1
        values = estimates[0] + bits @ (b - a)
        positive += (values > 0).sum(axis=0)
    assert np.all((positive == 65536) == (low > 0))
    assert np.all((positive == 0) == (high <= 0))
    return dict(ev=mean, a=estimates[0], b=estimates[1], low=low, high=high,
                positive=positive/65536)


def reprice(root, inputs):
    plan, boards, (_, digest, w) = setup(root, inputs)
    pot = inputs["pot"]
    price = plan["stack"] - inputs["stack"] - inputs["paid"]
    assert price == 1
    factors = panels(plan, boards)
    mass = legal_mass(w)[0]
    passive = checkdown(w, pot)[0] - price
    history, previous = [], None
    for step in STEPS:
        data = collect(root, boards, "lj", MENU, step, digest, w, pot)
        corrections = amounts(data, w, factors)[:, 0]
        row = dict(steps=step, **summary(data, factors.mean(axis=0), pot))
        if previous is not None:
            drift = (corrections - previous).mean(axis=0)
            row.update(bbDrift=mae(drift), maxBBDrift=np.max(np.abs(drift)))
        history.append(row)
        previous = corrections
    # Price only the betting adjustment from the sample. The checkdown
    # equity and the denominator integrate over the *entire* legal deck.
    mult = factors.sum(axis=0)[:, None] / mass
    parts = mult * data["hands"][:, 0, 1]
    best_gain = (mult * data["hands"][:, 0, 3]).sum(axis=0) / 2
    stats = panel_stats(parts, passive)
    for j, key in enumerate(("a", "b")):
        np.testing.assert_allclose(stats[key], passive + corrections[j], rtol=0, atol=1e-10)
    call = np.array(inputs["raw"][0])
    stats.update(call=call, active=w[0] > 0, passive=passive, drift=drift, bestGain=best_gain,
                 parts=parts, mass=mass)
    check = read(root / "check.json")
    assert check["source"] == digest and check["board"] in {b["id"] for b in boards}
    assert set(check["errors"]) == {"LJ", "BB"}
    assert max(v for s in check["errors"].values() for v in s.values()) < .0001
    info = dict(source=digest, history=history, combos=COUNT @ call, retainedHands=sum(w[0] > 0),
                cpu=check,
                bbPanelMAE=mae(stats["a"] - stats["b"]),
                mixedSigns=np.sum((stats["a"] > 0) != (stats["b"] > 0)))
    return boards, data, stats, info


def paired_effect(x, y, extra):
    # Pair the *same* choice of flops across BB ranges. Hold every other
    # preflop branch fixed. Unlike a chart, deals facing LJ are not uniform
    # across BB combos: account for the two players' card removal here.
    np.testing.assert_array_equal(x["mass"], y["mass"])
    prob = x["mass"] / x["mass"].sum()
    old = prob * x["call"] * x["active"]
    new = prob * y["call"] * y["active"]
    shifted = new - old
    diff = y["parts"] - x["parts"]
    by_hand = panel_stats(diff, np.zeros_like(prob))
    np.testing.assert_allclose(by_hand["ev"], y["ev"] - x["ev"], atol=1e-12)
    weights = extra / extra.sum()
    # Columns 0-1 are per added call; columns 2-4 are per 100 BB decisions.
    parts = np.column_stack((y["parts"] @ weights, diff @ weights, 100 * (y["parts"] @ shifted),
                             100 * (diff @ old), 100 * (y["parts"] @ new - x["parts"] @ old)))
    passive = x["passive"] @ weights
    paid = 100 * (x["passive"] @ shifted)
    pooled = panel_stats(parts, np.array([passive, 0, paid, 0, paid]))
    for col in ("ev", "a", "b"):
        np.testing.assert_allclose(pooled[col][4], pooled[col][2:4].sum(), atol=1e-12)
    names = ("addedEV", "addedChange", "addedPer100", "existingPer100", "totalPer100")
    return by_hand, {name: {k: v[i] for k, v in pooled.items()} for i, name in enumerate(names)}


def compare_chart(path, inputs, x, y):
    # Reporting only: no chart data is visible during board selection,
    # range construction or solving. Do not export hand-level readings.
    spot = read(path)["spots"]["UTG-BB"]
    obs = np.array([spot[h] for h in HANDS])
    assert obs.shape == (169, 3) and np.all((obs >= 0) & (obs <= 1))
    np.testing.assert_allclose(obs.sum(axis=1), 1, atol=1e-5)
    raises = sum(np.array(a["mix"]) for a in inputs["actions"].values())
    call = x["call"]
    fold = np.maximum(0, 1 - call - raises)
    needed = np.maximum(0, obs[:, 1] - call)
    added = y["call"] - call
    covered = np.minimum(added, needed)
    for name, z in (("base", x), ("wider", y)):
        shared = COUNT @ np.minimum(obs[:, 1], z["call"])
        print(name, "shared combos", shared, "call Dice", 2 * shared / (COUNT @ (obs[:, 1] + z["call"])))
    groups = [
        ("missing to fold", np.minimum(needed, np.maximum(0, fold - obs[:, 0])), np.zeros(len(HANDS))),
        ("missing to raise", np.minimum(needed, np.maximum(0, raises - obs[:, 2])),
         np.array(inputs["actions"]["ThreeBet"]["ev"])),
        ("added within chart", covered, np.zeros(len(HANDS))),
        ("added beyond chart", added - covered, np.zeros(len(HANDS))),
    ]
    for name, rate, price in groups:
        mass = COUNT * rate
        if not mass.any():
            continue
        print(name, "combos", mass.sum())
        for label, z in (("base", x), ("wider", y)):
            print(label, "mean edge", mass @ (z["ev"] - price) / mass.sum(),
                  "positive combos", mass @ (z["ev"] > price),
                  "both panels positive", mass @ (np.minimum(z["a"], z["b"]) > price))


def report(root, dest, inputs, observations):
    boards, base, x, normal = reprice(root, inputs)
    other, wider, y, changed = reprice(root / "wider", widen(inputs))
    assert boards == other and normal["source"] != changed["source"]
    np.testing.assert_array_equal(x["passive"], y["passive"])
    np.testing.assert_array_equal(base["hands"][:, 0, [0, 2]], wider["hands"][:, 0, [0, 2]])
    extra = (y["call"] - x["call"]) * COUNT
    assert extra.min() >= 0 and extra.sum() > 0
    delta, effect = paired_effect(x, y, extra)
    added = dict(combos=extra.sum(), before=extra @ x["ev"] / extra.sum(),
                 after=extra @ y["ev"] / extra.sum(),
                 beforeBest=extra @ (x["ev"] + x["bestGain"]) / extra.sum(),
                 afterBest=extra @ (y["ev"] + y["bestGain"]) / extra.sum())
    info = dict(tree=inputs["tree"], seats=["BB", "LJ"], boards=[b["id"] for b in boards],
                base=normal, wider=changed, added=added, paired=effect)
    dest.mkdir(parents=True, exist_ok=True)
    save(dest / "raised-lj-nl50-100.json", serialize(info))
    board_csv(dest / "raised-lj-boards-nl50-100.csv", boards,
              {("現行", MENU): base, ("拡張", MENU): wider}, inputs["pot"], ip="LJ")
    keys = ("call", "active", "ev", "a", "b", "positive", "low", "high", "drift", "bestGain")
    titles = ("コール頻度", "レンジ内", "コールEV", "A組", "B組", "プラスの組合せ割合",
              "組合せ最低", "組合せ最高", "480−240回", "最適応答の上積み")
    header = ["ハンド", "コンボ数", "従来コールEV", "従来3ベットEV", "チェックダウン−1bb",
              *(f"{name} {title}" for name in ("現行", "拡張") for title in titles),
              "拡張−現行", "両方を最適応答で比較した差", "同じ16枚での差の最低", "同じ16枚での差の最高",
              "拡張 最大変動のA組フロップ", "同類型のB組フロップ", "A組でこの1枚を替えたEV"]
    swaps = y["parts"][16:] - y["parts"][:16]
    rows = []
    for i, h in enumerate(HANDS):
        change = y["ev"][i] - x["ev"][i]
        k = np.argmax(np.abs(swaps[:, i]))
        rows.append([h, COUNT[i], inputs["callEV"][i], inputs["actions"]["ThreeBet"]["ev"][i],
                     x["passive"][i], *(int(state[k][i]) if k == "active" else state[k][i]
                                        for state in (x, y) for k in keys),
                     change, change + y["bestGain"][i] - x["bestGain"][i], delta["low"][i], delta["high"][i],
                     "".join(boards[k]["cards"]), "".join(boards[k + 16]["cards"]), y["a"][i] + swaps[k, i]])
    csv_file(dest / "raised-lj-hands-nl50-100.csv", header, rows)
    print("Added calls, weighted by extra combos", serialize(added))
    if observations:
        compare_chart(observations, inputs, x, y)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--extract", type=Path, metavar="LIBRARY")
    parser.add_argument("--solve", type=Path, metavar="EXE")
    parser.add_argument("--wider", action="store_true", help="Move part of BB folds to calls")
    parser.add_argument("--report", type=Path, metavar="DEST", help="Compare the two completed runs")
    parser.add_argument("--observations", type=Path, help="Local chart readings for optional aggregate comparison")
    args = parser.parse_args()
    if args.observations and not args.report:
        parser.error("--observations requires --report")
    if not (args.solve or args.extract or args.report):
        parser.error("Choose --solve, --extract or --report")
    if args.extract:
        save(INPUT, extract(args.extract))
    inputs = read(INPUT)
    root = args.root
    if args.wider:
        root, inputs = root / "wider", widen(inputs)
    plan, sample, snapshot = setup(root, inputs)
    if args.solve:
        folder = root / "cpu"
        board = reference_board(sample, snapshot[2], args.wider)
        subprocess.run([args.solve, "raised-input", root / "book.json", snapshot[0],
                        board["id"], folder, MENU, "1"], check=True)
        errors = serialize(compare(folder, ip="LJ"))
        print("CPU/CUDA", errors, flush=True)
        save(root / "check.json", dict(source=snapshot[1], board=board["id"], errors=errors))
        solve_games(args.solve, root, plan, sample, {"lj": snapshot}, [MENU], STEPS)
    if args.report:
        report(args.root, args.report, read(INPUT), args.observations)


if __name__ == "__main__":
    main()
