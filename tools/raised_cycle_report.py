"""Audit exact feedback steps and export the BB decision path for every hand."""

import argparse
from itertools import pairwise
from pathlib import Path

import numpy as np
from feedback_data import COUNT, HANDS, read, save
from feedback_report import profile, rounded
from raised_batch import settings
from raised_cycle import BENCH, FRACTION, STEPS, previous, snapshot
from raised_preflop import scored
from raised_report import W, csv_file, mae

POSITIONS = ("BTN", "SB", "BB")
SPOTS = ("BTN", "BTN-SB", "BTN-BB")
LIMITS = {"rates": 0.0025, "step": 0.01, "full": 0.02, "prices": 0.01, "consecutive": 2}


def strategy(p, best, score):
    nodes = {n["actor"]: profile(n) for n in p["nodes"]}
    bb = nodes["BB"]
    assert bb["moves"] == ["Fold", "Call", "ThreeBet", "Jam"] and bb["to"] == [1, 2.5, 13, 100]
    assert not np.any(bb["mix"][3]) and np.allclose(bb["ev"][0], 0)
    assert np.all(np.asarray(best) >= np.asarray(bb["ev"][2]) - 1e-5)
    result = {
        "rates": {s: nodes[s]["freq"] for s in POSITIONS},
        "reached": bb["reach"],
        "mix": bb["mix"][:3],
        "call": bb["ev"][1],
        "raise13": bb["ev"][2],
        "bestRaise": best,
        "open": nodes["BTN"]["mix"][1],
        "gain": p["gain"],
    }
    if score:
        np.testing.assert_allclose(bb["freq"][:3], score[2]["model"], rtol=0, atol=1e-9)
        result["scores"] = [s["scores"] for s in score]
    return result, nodes


def tv(old, new):
    return {s: np.abs(new[s]["mix"] - old[s]["mix"]).sum(axis=0) @ W / 2 for s in POSITIONS}


def rates(nodes):
    return np.array([nodes["BTN"]["freq"][1], *nodes["BB"]["freq"][1:3]])


def evaluate(policies, tests, replies, post, scores):
    tree, study = {}, {}
    for key in ("before", "next", "full"):
        matches = [scores[s][key] for s in SPOTS] if scores else None
        study[key], tree[key] = strategy(policies[key], replies[key]["bestRaise"], matches)
        # The BB 3-bet and its later decisions do not touch the repriced SRP.
        for model in (key, "full"):
            same = tests[model][key]["same"]
            np.testing.assert_allclose(same["bbThreeBet"], study[key]["raise13"], rtol=0, atol=5.1e-6)
        own = tests[key][key]["same"]
        np.testing.assert_allclose(own["bbCall"], study[key]["call"], rtol=0, atol=5.1e-6)
        np.testing.assert_allclose(sum(own["gain"]), policies[key]["gain"], rtol=0, atol=1e-9)
    x = tests["full"]
    target = np.array(post["adjustments"])
    baseline = np.array(x["before"]["pricesAtTest"])
    residual = target - baseline
    np.testing.assert_allclose(x["full"]["pricesAtTest"], target, rtol=0, atol=1e-9)
    np.testing.assert_allclose(x["next"]["pricesAtTest"], baseline + FRACTION * residual, rtol=0, atol=1e-9)
    change = rates(tree["next"]) - rates(tree["before"])
    movements = {k: tv(tree["before"], tree[k]) for k in ("next", "full")}
    error = mae(residual)
    criteria = {
        "rates": bool(np.max(np.abs(change)) <= LIMITS["rates"]),
        "step": bool(max(movements["next"].values()) <= LIMITS["step"]),
        "full": bool(max(movements["full"].values()) <= LIMITS["full"]),
        "prices": bool(max(error) <= LIMITS["prices"]),
    }
    fixed = x["before"]["same"]
    gross = np.asarray(post["checkdown"]) + target
    return {
        "criteria": criteria,
        "passed": all(criteria.values()),
        "rateDelta": change,
        "tv": movements,
        "mae": error,
        "fixedGain": {k: x[k]["same"]["gain"] for k in study},
        "fixedCall": fixed["bbCall"],
        "postCall": gross[0] - 1.5,
        "postBest": gross[0] - 1.5 + post["bestGain"][0],
        "bbResidual": residual[0],
        **study,
    }


def audit(root, number, prior, measured, plan):
    label = f"r{number:02}"
    out = root / label
    policies, tests = scored(root, label)
    old, model, old_center = previous(root, prior, number)
    assert old == policies["before"]
    assert (out / "ranges.json").is_file()
    _, digest, center = snapshot(out, old, plan["cutoff"])
    exp = read(root / f"{label}.json")
    assert exp["threeBets"] == {} and exp["centers"]["before"] == old_center
    assert exp["models"]["before"] == model
    post = read(out / "all-current-one.json")
    assert post["source"] == digest and post["menu"] == "one" and post["count"] == 1755
    assert [v["steps"] for v in post["history"]] == STEPS and post["checkError"] < 1e-9
    assert exp["models"]["full"] == post["adjustments"]
    for key in ("next", "full"):
        np.testing.assert_array_equal(exp["centers"][key], center)
    response = read(root / "pf" / f"{label}.responses.json")
    assert response["source"] == exp["source"] and response["hands"] == HANDS
    scores = None
    if measured:
        ref = read(root / f"{label}.overlap.json")
        assert ref["digest"] == exp["source"] and ref["source"] == read(measured)["source"]
        scores = ref["comparison"]
    row = evaluate(policies, tests, response["replies"], post, scores)
    row.update(
        index=number,
        active=(center[0] > 0).astype(int),
    )
    print(
        label,
        "BB F/C/R",
        np.round(100 * row["next"]["rates"]["BB"][:3], 3),
        "MAE",
        row["mae"],
        "TV BB",
        *(row["tv"][k]["BB"] for k in ("next", "full")),
        "met",
        [k for k, v in row["criteria"].items() if v],
    )
    # Keep the 338 adjustments at round-trip precision so the next
    # range (including mixes close to the cutoff) can be replayed on CPU.
    return row, post


def hands_csv(path, rounds):
    header = [
        "round",
        "hand",
        "combos",
        "in_BB_call_range",
        "flop_minus_cost_bb",
        "flop_best_minus_cost_bb",
        "adjustment_residual_bb",
        "fixed_call_bb",
    ]
    for key in ("before", "next", "full"):
        header.extend(
            f"{key}_{field}"
            for field in ("fold_pct", "call_pct", "raise_pct", "call_bb", "raise13_bb", "best_raise13_bb")
        )

    def rows():
        for d in rounds:
            for h, hand in enumerate(HANDS):
                line = [
                    d["index"],
                    hand,
                    COUNT[h],
                    d["active"][h],
                    d["postCall"][h],
                    d["postBest"][h],
                    d["bbResidual"][h],
                    d["fixedCall"][h],
                ]
                for key in ("before", "next", "full"):
                    p = d[key]
                    line.extend([*(100 * p["mix"][:, h]), p["call"][h], p["raise13"][h], p["bestRaise"][h]])
                yield line

    csv_file(path, header, rows())


def report(root, count, prior, measured):
    plan, _, _, _ = settings(BENCH)
    rows, inputs = zip(*(audit(root, i + 1, prior, measured, plan) for i in range(count)))
    for last, current in pairwise(rows):
        assert rounded(last["next"], 14) == rounded(current["before"], 14)
    n = LIMITS["consecutive"]
    success = count >= n and all(row["passed"] for row in rows[-n:])
    ref = read(root / "pf/reference.json")
    assert ref["hands"] == HANDS and ref["iterations"] == 1500
    out = {
        "source": ref["source"],
        "hands": HANDS,
        "fraction": FRACTION,
        "limits": LIMITS,
        "flops": len(plan["boards"]),
        "iterations": ref["iterations"],
        "steps": STEPS,
        "converged": success,
        "rounds": rows,
    }
    if measured:
        out["chart"] = read(measured)["source"]
    data = rounded(out)
    for row, post in zip(data["rounds"], inputs, strict=True):
        row["post"] = post
    save(root / "cycle.json", data)
    hands_csv(root / "cycle-hands.csv", rows)
    print("Converged", success)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("count", type=int)
    cli.add_argument("--prior", type=Path, default=Path(".local/raised-pf"))
    cli.add_argument("--measured", type=Path)
    args = cli.parse_args()
    if args.count < 1:
        cli.error("At least one interleaved round is required")
    report(args.root, args.count, args.prior, args.measured)
