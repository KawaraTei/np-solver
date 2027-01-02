"""Compare paired flop menus, including errors after a change of ranges."""

import argparse
import csv
from math import comb
from pathlib import Path

import numpy as np
from feedback_data import CLASS, COUNT, HANDS, expansion, legal_mass, read, save
from raised_batch import SRP_POT, THREE_BET_POT, file, fixture, settings, validate

SEATS = ("BB", "BTN")
MENUS = ("one", "three")
STATES = ("base", "new")
W = COUNT / COUNT.sum()


def checkdown(weights, pot=SRP_POT):
    wins = np.fromfile(
        Path(__file__).resolve().parents[1] / "src/NpSolver.Core/Data/hu.win", dtype="<i4"
    ).reshape(169, 169)
    total = legal_mass(weights) / comb(48, 3) * comb(48, 5)
    return pot * 0.95 * (0.5 + 0.5 * (weights[::-1] @ (wins - wins.T).T) / total)


def collect(output, boards, state, menu, point, source, weights, pot=SRP_POT):
    records = []
    for b in boards:
        with np.load(file(output, state, b, menu, point)) as z:
            d = dict(z)
        validate(d, source, b, menu, point, weights, pot)
        h = np.zeros((2, 4, 169))
        for s in range(2):
            played, mass = d["played"][s], d["mass"][s]
            passive, best = d["passive"][s], d["best"][s]
            assert (best - played).min() >= -1e-4
            assert np.all(played[d["weights"][s] == 0] == best[d["weights"][s] == 0])
            for k, v in enumerate((1, played - passive, passive, best - played)):
                h[s, k] = np.bincount(CLASS[d["combos"]], v * mass * b["count"], minlength=169)
            total, price, base, extra = h[s] @ weights[s]
            np.testing.assert_allclose(
                [(price + base) / total, extra / total], [d["ev"][s], d["gain"][s]], rtol=0, atol=1e-10
            )
        joint = np.sum(h[:, 0] * weights, axis=1)
        np.testing.assert_allclose(*joint, rtol=1e-11)
        records.append(
            dict(hands=h, joint=joint[0], **{k: d[k] for k in ("ev", "gain", "cb", "usage", "seconds")})
        )
    return {k: np.stack([x[k] for x in records]) for k in records[0]}


def panels(plan, boards):
    # First and second example per type, fixed before solving. Distinct
    # flops, not a split of individual combos from the same board.
    return np.stack([expansion(plan, boards, np.arange(32) // 16 == k) for k in (0, 1)])


def amounts(data, weights, mult):
    return np.einsum("bi,isk->bsk", mult, data["hands"][:, :, 1]) / legal_mass(weights)


def summary(data, factor, pot=SRP_POT):
    prob = data["joint"] * factor
    prob /= prob.sum()
    mean = lambda a: np.tensordot(prob, a, axes=1)
    use = mean(data["usage"])
    gap = data["gain"].sum(axis=1) / pot
    return {
        "ev": mean(data["ev"]),
        "cb": mean(data["cb"]),
        "gap": mean(gap),
        "meanGap": gap.mean(),
        "maxGap": gap.max(),
        "eligible": use[:, :, 0],
        "raised": use[:, :, 1],
        "raiseRate": use[:, :, 1] / use[:, :, 0],
        "seconds": data["seconds"].sum(),
    }


def mae(v):
    return np.abs(v) @ W


def score(one, three):
    # [panel, seat, hand]. Express every error in bb per hand.
    diff = one - three
    pooled = diff.mean(axis=0)
    target = three.mean(axis=0)
    qualified = np.abs(target) >= 0.05
    same = (np.sign(one.mean(axis=0)) == np.sign(target)) & qualified
    return {
        "error": mae(pooled),
        "bias": pooled @ W,
        "zero": mae(target),
        "panelError": mae(diff),
        "panelZero": mae(three),
        "correct": same.sum(axis=1),
        "eligible": qualified.sum(axis=1),
        "fraction": same.sum(axis=1) / np.maximum(1, qualified.sum(axis=1)),
        "comboFraction": (same @ COUNT) / np.maximum(1, qualified @ COUNT),
        # Train the correction on the other panel only. Averaging
        # the signed errors of these two folds would always give zero!
        "correctedTest": mae(diff - diff[::-1]).mean(axis=0),
        "uncorrectedTest": mae(diff).mean(axis=0),
    }


def board_error(data, weights, factor):
    # Contrast the cross-board estimate with the typical discrepancy
    # on a particular flop. Taking the absolute value first prevents
    # opposite-signed errors on different textures from cancelling.
    one, three = data
    diff = one["hands"][:, :, 1] - three["hands"][:, :, 1]
    per_hand = np.einsum("i,ish->sh", factor, np.abs(diff)) / legal_mass(weights)
    dist = one["joint"] * factor
    dist /= dist.sum()
    active = np.abs(one["ev"] - three["ev"])
    return {"handMAE": mae(per_hand), "rangeMAE": dist @ active, "maxRangeError": active.max(axis=0)}


def serialize(obj):
    if isinstance(obj, dict):
        return {k: serialize(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [serialize(v) for v in obj]
    if isinstance(obj, np.ndarray):
        return obj.tolist()
    return obj.item() if isinstance(obj, np.generic) else obj


def csv_file(path, header, rows):
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream, lineterminator="\n")
        writer.writerow(header)
        for row in rows:
            writer.writerow([f"{v:.8f}" if isinstance(v, float) else v for v in row])


def board_csv(path, boards, data, pot=SRP_POT, *, ip="BTN"):
    aggressor = "BB" if pot == THREE_BET_POT else ip

    def rows():
        for i, b in enumerate(boards):
            for (s, m), d in data.items():
                usage = d["usage"][i]
                yield [
                    "".join(b["cards"]),
                    b["type"],
                    b["count"],
                    s,
                    m,
                    *d["ev"][i],
                    d["gain"][i].sum() / pot,
                    *d["cb"][i],
                    *(["", ""] if m == "one" else []),
                    *(usage[:, :, 1] / usage[:, :, 0]).ravel(),
                ]

    csv_file(
        path,
        [
            "フロップ",
            "類型",
            "同型数",
            "レンジ",
            "CB候補",
            "BB EV (bb)",
            f"{ip} EV (bb)",
            "両席の改善幅 / ポット",
            *(f"{aggressor} {act}" for act in ("X", "B33", "B75", "B125")),
            "BB ターンR",
            "BB リバーR",
            f"{ip} ターンR",
            f"{ip} リバーR",
        ],
        rows(),
    )


def hand_csv(path, prices, weights):
    def rows():
        for i, seat in enumerate(SEATS):
            for j, h in enumerate(HANDS):
                values = {k: a[i, j] for k, a in prices.items()}
                yield [
                    seat,
                    h,
                    COUNT[j],
                    *(weights[s][i, j] for s in STATES),
                    *(values[s, m] for s in STATES for m in MENUS),
                    *(values["new", m] - values["base", m] for m in MENUS),
                    (values["new", "one"] - values["base", "one"])
                    - (values["new", "three"] - values["base", "three"]),
                ]

    csv_file(
        path,
        [
            "席",
            "ハンド",
            "コンボ数",
            "通常の重み",
            "更新後の重み",
            "通常 1サイズ",
            "通常 3サイズ",
            "更新後 1サイズ",
            "更新後 3サイズ",
            "変化 1サイズ",
            "変化 3サイズ",
            "変化の誤差 1−3",
        ],
        rows(),
    )


def pilot(root, out, steps):
    plan, boards, sources, weights = settings(root)
    multi = panels(plan, boards)
    chk = {s: checkdown(weights[s]) for s in STATES}
    stats, final, estimates = {}, {}, {}
    for s in STATES:
        for m in MENUS:
            story = []
            previous = None
            for n in steps:
                data = collect(out, boards, s, m, n, sources[s], weights[s])
                estimate = amounts(data, weights[s], multi)
                row = dict(steps=n, **summary(data, multi.mean(axis=0)))
                if previous is not None:
                    row["drift"] = mae((estimate - previous).mean(axis=0))
                story.append(row)
                previous = estimate
            stats[s + "-" + m] = story
            final[s, m] = data
            estimates[s, m] = estimate
        np.testing.assert_allclose(
            final[s, "one"]["hands"][:, :, [0, 2]], final[s, "three"]["hands"][:, :, [0, 2]]
        )
    # Absolute errors use the same opponent-specific showdown base for
    # both menus. The gate on changes uses *only* the strategic adjustment.
    levels = {s: score(*(estimates[s, m] for m in MENUS)) for s in STATES}
    local = {s: board_error([final[s, m] for m in MENUS], weights[s], multi.mean(axis=0)) for s in STATES}
    delta = {m: estimates["new", m] - estimates["base", m] for m in MENUS}
    change = score(*delta.values())
    net = score(*(v + chk["new"] - chk["base"] for v in delta.values()))
    new = (weights["base"][0] == 0) & (weights["new"][0] > 0)
    newcomers = W * weights["new"][0] * new
    newcomers /= newcomers.sum()
    entered = {
        "hands": np.array(HANDS)[new],
        "count": new.sum(),
        "error": abs((delta["one"] - delta["three"]).mean(axis=0)[0]) @ newcomers,
    }
    for m in MENUS:
        entered[m] = delta[m].mean(axis=0)[0] @ newcomers
    # Preregistered decision for BB, issue #140. No chart is used.
    gates = {
        "level": all(v["error"][0] <= 0.05 for v in levels.values()),
        "change": change["error"][0] <= 0.025,
        "bothPanels": np.all(change["panelError"][:, 0] < change["panelZero"][:, 0]),
        "direction": change["eligible"][0] > 0 and change["fraction"][0] >= 0.80,
        "gap": all(a[-1]["gap"] <= 0.01 for a in stats.values()),
        "drift": all(a[-1]["drift"][0] <= 0.01 for a in stats.values()),
    }
    result = {
        "sources": sources,
        "ids": [b["id"] for b in boards],
        "steps": steps,
        "estimates": stats,
        "levels": levels,
        "withinFlop": local,
        "delta": change,
        "withCheckdown": net,
        "newBB": entered,
        "gates": gates,
        "passed": all(gates.values()),
    }
    board_csv(out / "pilot-boards.csv", boards, final)
    # Price columns are *adjustments over checkdown* in bb from this
    # matched panel. They are not the preflop EV of a BB call.
    hand_csv(out / "pilot-hands.csv", {k: v.mean(axis=0) for k, v in estimates.items()}, weights)
    save(out / "pilot.json", serialize(result))
    print("Criteria", serialize(gates))
    for s in STATES:
        print(s, "MAE BB, BTN", levels[s]["error"])
    print("Delta", serialize(change))
    print("New calls", serialize(entered))
    print("Passed", result["passed"])


def census(root, out, steps, state, menu):
    plan, sample, sources, weights = settings(root)
    return census_range(out, steps, state, menu, plan, sample, sources[state], weights[state])


def census_range(out, steps, state, menu, plan, sample, source, w, pot=SRP_POT):
    boards = plan["boards"]
    universe = legal_mass(w)
    passive = checkdown(w, pot)
    history, previous = [], None
    for point in steps:
        data = collect(out, boards, state, menu, point, source, w, pot)
        totals = data["hands"].sum(axis=0)
        np.testing.assert_allclose(totals[:, 0], universe, rtol=1e-10)
        np.testing.assert_allclose(totals[:, 2] / universe, passive, rtol=0, atol=1e-9)
        price = totals[:, 1] / universe
        info = dict(steps=point, **summary(data, np.ones(len(boards)), pot))
        if previous is not None:
            info["drift"] = mae(price - previous)
        history.append(info)
        previous = price
    index = {b["id"]: i for i, b in enumerate(boards)}
    subset = {k: v[[index[b["id"]] for b in sample]] for k, v in data.items()}
    panel = amounts(subset, w, panels(plan, sample))
    result = {
        "source": source,
        "state": state,
        "menu": menu,
        "count": len(boards),
        "history": history,
        "checkError": np.abs(totals[:, 2] / universe - passive).max(),
        "pilotError": mae(panel.mean(axis=0) - price),
        "halfError": mae(panel - price),
        "adjustments": price,
        "checkdown": passive,
        "bestGain": totals[:, 3] / universe,
    }
    label = f"all-{state}-{menu}"
    save(out / (label + ".json"), serialize(result))
    board_csv(out / (label + "-boards.csv"), boards, {(state, menu): data}, pot)
    header = [
        "席",
        "ハンド",
        "コンボ数",
        "重み",
        "チェックダウン",
        "調整額",
        "フロップ開始時EV",
        "最適応答の改善幅",
        "32例の調整額",
    ]
    rows = (
        [
            seat,
            h,
            COUNT[j],
            w[i, j],
            passive[i, j],
            price[i, j],
            passive[i, j] + price[i, j],
            result["bestGain"][i, j],
            panel[:, i, j].mean(),
        ]
        for i, seat in enumerate(SEATS)
        for j, h in enumerate(HANDS)
    )
    csv_file(out / (label + "-hands.csv"), header, rows)
    print(
        label,
        "pilot MAE",
        result["pilotError"],
        "gap",
        history[-1]["gap"],
        "checkdown error",
        result["checkError"],
    )
    return result, data, panel


def paired_boards(path, boards, data, added):
    # Keep the two versions of a given quantity side by side. EV here is
    # conditional on this flop, while "contribution" includes its probability.
    labels = [
        "出現率",
        "BB EV",
        "BTN EV",
        "BTN CB",
        "BB ターンR",
        "BTN ターンR",
        "BB リバーR",
        "BTN リバーR",
    ]
    header = ["フロップ", "類型", "同型数", "BB EV差", "新規コール調整差への寄与"]
    fields = []
    for d in data:
        u = d["usage"]
        rates = (u[:, :, :, 1] / u[:, :, :, 0]).transpose(0, 2, 1).reshape(len(boards), 4)
        fields.append(np.column_stack((d["joint"] / d["joint"].sum(), d["ev"], d["cb"][:, 1], rates)))
    both = np.stack(fields, axis=2).reshape(len(boards), -1)
    header.extend(f"{label} {state}" for label in labels for state in ("通常", "更新後"))
    rows = (
        [
            "".join(b["cards"]),
            b["type"],
            b["count"],
            fields[1][i, 1] - fields[0][i, 1],
            added[i],
            *both[i],
        ]
        for i, b in enumerate(boards)
    )
    csv_file(path, header, rows)


def split_change(data, ranges):
    """Split a change of conditional expectations, holding hero class fixed.

    Average the two possible orders of changing board probabilities and
    within-board values. A board blocking a hand has zero mass in both runs.
    """
    prob, value = [], []
    for d, w in zip(data, ranges, strict=True):
        mass, money = d["hands"][:, :, 0], d["hands"][:, :, 1]
        p = mass / legal_mass(w)
        np.testing.assert_allclose(p.sum(axis=0), 1, rtol=0, atol=1e-10)
        prob.append(p)
        value.append(np.divide(money, mass, out=np.zeros_like(money), where=mass > 0))
    a, b = prob
    x, y = value
    np.testing.assert_array_equal(a > 0, b > 0)
    distribution = (b - a) * (x + y) * 0.5
    within = (a + b) * (y - x) * 0.5
    np.testing.assert_allclose(distribution + within, b * y - a * x, rtol=0, atol=1e-12)
    return distribution, within


def paired_census(root, out, steps):
    plan, sample, sources, reach = settings(root)
    # Additional price after posting the big blind, for this heads-up
    # diagnostic only. The preflop fold by SB is not range-conditioned.
    call_cost = plan["stack"] - read(fixture(root, "new"))["stack"] - 1
    boards = plan["boards"]
    rows = [census(root, out, steps, s, "one") for s in STATES]
    adj = np.stack([r[0]["adjustments"] for r in rows])
    check = np.stack([r[0]["checkdown"] for r in rows])
    ev = adj + check
    short = np.stack([r[2] for r in rows])
    # The 3-size estimate uses only the difference on identical flops.
    # Report the exact one-size calculation and the estimate separately.
    multi = panels(plan, sample)
    wide = np.stack(
        [
            amounts(collect(out, sample, s, "three", steps[-1], sources[s], reach[s]), reach[s], multi)
            for s in STATES
        ]
    )
    corrected = adj[:, None] + wide - short
    shift = adj[1] - adj[0]
    delta = ev[1] - ev[0]
    predicted = corrected[1] - corrected[0]
    shift32 = (short[1] - short[0]).mean(axis=0)
    wide32 = wide[1] - wide[0]
    passive = check[1] - check[0]
    # A zero-reach hand is evaluated by best response. Put both endpoints
    # on that same basis to isolate the effect of switching evaluators.
    best_gain = np.stack([r[0]["bestGain"] for r in rows])
    best_delta = delta + best_gain[1] - best_gain[0]
    frequency, within = split_change([r[1] for r in rows], [reach[s] for s in STATES])
    per_flop = frequency + within
    frequency_total, within_total = frequency.sum(axis=0), within.sum(axis=0)
    np.testing.assert_allclose(per_flop.sum(axis=0), shift, rtol=0, atol=1e-10)
    # Apply identical hand weights before/after, separating the change in
    # the set of calling hands from the change in those hands' values.
    was, now = [reach[s][0] > 0 for s in STATES]
    masks = {"added": now & ~was, "retained": now & was, "dropped": was & ~now}
    groups = {}
    for name, mask in masks.items():
        w = W * mask * reach["base" if name == "dropped" else "new"][0]
        w /= w.sum()
        groups[name] = {
            "count": mask.sum(),
            "hands": np.array(HANDS)[mask],
            "ev": ev[:, 0] @ w,
            "strategic": shift[0] @ w,
            "frequency": frequency_total[0] @ w,
            "within": within_total[0] @ w,
            "checkdown": passive[0] @ w,
            "change": delta[0] @ w,
            "negative": (delta[0] < 0) @ w,
            "belowCall": (ev[:, 0] < call_cost) @ w,
            "sample": shift32[0] @ w,
            "corrected": predicted[:, 0].mean(axis=0) @ w,
            "bestGains": best_gain[:, 0] @ w,
            "bestChange": best_delta[0] @ w,
            "lowerCount": ((delta[0] < 0) & mask).sum(),
            "lostStrategicCount": ((shift[0] < 0) & mask).sum(),
        }
    entered = W * masks["added"] * reach["new"][0]
    entered /= entered.sum()
    margin = ev[:, 0] - call_cost
    best_margin = margin[1] + best_gain[1, 0]
    adjusted = corrected[1, :, 0] + check[1, 0] - call_cost
    below = (entered > 0) & (margin[1] < 0)
    sensitive = (best_margin < 0) & (adjusted.max(axis=0) < 0)
    # Keep the opponent fixed. This ranks hands for follow-up, not the
    # gain from a new preflop strategy after the opponent adjusts.
    shortfall = entered * np.maximum(-margin[1], 0)
    share = shortfall / shortfall.sum() if shortfall.any() else np.zeros_like(shortfall)
    groups["added"].update(
        belowHands=np.array(HANDS)[below],
        belowAllChecks=np.array(HANDS)[below & sensitive],
        callCost=call_cost,
        shortfall=shortfall.sum(),
    )
    rank = np.argsort(margin[1])
    csv_file(
        out / "paired-added.csv",
        [
            "BBハンド",
            "新規コール内の割合",
            "通常EV−追加額",
            "更新後EV−追加額",
            "EV差",
            "更新後 最適応答EV−追加額",
            "前半16例で補正",
            "後半16例で補正",
            "32例で補正",
            "更新後の不足額に占める割合",
        ],
        (
            [
                HANDS[i],
                entered[i],
                *margin[:, i],
                delta[0, i],
                best_margin[i],
                *adjusted[:, i],
                adjusted[:, i].mean(),
                share[i],
            ]
            for i in rank
            if entered[i] > 0
        ),
    )
    added = per_flop[:, 0] @ entered
    paired_boards(out / "paired-boards.csv", boards, [r[1] for r in rows], added)
    kinds = np.array([b["type"] for b in boards])
    by_type = []
    for t in plan["types"]:
        ix = kinds == t["type"]
        # Design variance for a 32-flop sample drawn without
        # replacement within each texture (two flops total per texture).
        n = ix.sum()
        scale = n * n * (0.5 - 1 / n)
        texture = {
            "type": t["type"],
            "count": n,
            "added": added[ix].sum(),
            "addedFrequency": frequency[ix, 0].sum(axis=0) @ entered,
            "addedWithin": within[ix, 0].sum(axis=0) @ entered,
            "variance32": scale * (per_flop[ix].var(axis=0, ddof=1) @ W),
            "addedVariance32": scale * added[ix].var(ddof=1),
        }
        for (_, data, _), s in zip(rows, STATES, strict=True):
            weights = data["joint"][ix]
            w = weights / weights.sum()
            texture[s] = {
                "mass": weights.sum() / data["joint"].sum(),
                "cb": w @ data["cb"][ix, 1],
                "ev": w @ data["ev"][ix],
            }
        by_type.append(texture)
    np.testing.assert_allclose(sum(t["added"] for t in by_type), groups["added"]["strategic"], atol=1e-11)
    csv_file(
        out / "paired-types.csv",
        [
            "類型",
            "フロップ数",
            "出現率 通常",
            "出現率 更新後",
            "BTN CB 通常",
            "BTN CB 更新後",
            "BB EV 通常",
            "BB EV 更新後",
            "新規コール調整差への寄与",
            "うち出現率の変化",
            "うち同一ボード内の変化",
        ],
        (
            [
                t["type"],
                t["count"],
                *(t[s]["mass"] for s in STATES),
                *(t[s]["cb"] for s in STATES),
                *(t[s]["ev"][0] for s in STATES),
                t["added"],
                t["addedFrequency"],
                t["addedWithin"],
            ]
            for t in by_type
        ),
    )
    important = np.abs(shift) >= 0.05
    report = {
        "sources": sources,
        "steps": steps,
        "entries": len(boards),
        "groups": groups,
        "textures": by_type,
        "delta": mae(shift),
        "priceDelta": mae(delta),
        "sampleError": mae(shift32 - shift),
        "sampleRMSE": np.sqrt((shift32 - shift) ** 2 @ W),
        "random32RMSE": np.sqrt(sum(t["variance32"] for t in by_type)),
        "random32AddedSD": np.sqrt(sum(t["addedVariance32"] for t in by_type)),
        "panelError": mae(short[1] - short[0] - shift),
        "sampleEligible": important.sum(axis=1),
        "sampleCorrect": ((shift32 * shift > 0) & important).sum(axis=1),
        "spreadRaw": mae(wide32[0] - wide32[1]),
        "spreadWithCensus": mae(predicted[0] - predicted[1]),
        "correctedDelta": predicted.mean(axis=0),
        "correctedAll": corrected.mean(axis=1),
    }
    save(out / "paired.json", serialize(report))
    header = [
        "席",
        "ハンド",
        "コンボ数",
        "通常の重み",
        "更新後の重み",
        "通常EV",
        "更新後EV",
        "EV差",
        "チェックダウン差",
        "調整額の差",
        "うち出現率の変化",
        "うち同一ボード内の変化",
        "32例での調整額の差",
        "3サイズ推定の調整額の差",
        "通常の最適応答改善幅",
        "更新後の最適応答改善幅",
        "両時点を最適応答で評価したEV差",
    ]
    items = (
        [
            seat,
            h,
            COUNT[j],
            *(reach[s][i, j] for s in STATES),
            *ev[:, i, j],
            delta[i, j],
            passive[i, j],
            shift[i, j],
            frequency_total[i, j],
            within_total[i, j],
            shift32[i, j],
            report["correctedDelta"][i, j],
            *(r[0]["bestGain"][i, j] for r in rows),
            best_delta[i, j],
        ]
        for i, seat in enumerate(SEATS)
        for j, h in enumerate(HANDS)
    )
    csv_file(out / "paired-hands.csv", header, items)
    print("Change MAE, pilot error", report["delta"], report["sampleError"])
    print("New calls", serialize(groups["added"]))


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("root", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--steps", nargs="+", type=int, default=[120, 240, 480])
    cli.add_argument("--census", action="store_true")
    args = cli.parse_args()
    if len(args.steps) < 2 or args.steps != sorted(set(args.steps)):
        cli.error("Specify at least two increasing iteration counts")
    if args.census:
        paired_census(args.root, args.output, args.steps)
    else:
        pilot(args.root, args.output, args.steps)
