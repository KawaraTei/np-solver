"""BTN open / SB fold / BB 13 / BTN call. GPU pilot and census (#144)."""

import argparse
import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np

from feedback_data import HANDS, read, save
from raised_batch import THREE_BET_POT as POT, fixture, game_book, settings, solve_games
from raised_report import (amounts, board_csv, census_range, collect, mae,
                           panels, score, serialize, summary)

BENCH = Path("benchmarks")
STATES = ("base", "r06")
MENUS = ("one", "three")
STEPS = [120, 240, 480]
GROUPS = {"offsuit": ["T8o", "T9o", "J9o"], "suited": ["Q2s", "Q3s", "Q4s", "Q5s"]}
SPOTLIGHT = (*GROUPS["offsuit"], *GROUPS["suited"], "KQo")


def reached(profile, response):
    btn, sb, bb = profile["nodes"]
    opening = btn["actions"][1]
    fold = sb["actions"][0]
    raise13 = bb["actions"][2]
    reply = response["node"]
    call = reply["actions"][1]
    assert [n["actor"] for n in (btn, sb, bb, reply)] == ["BTN", "SB", "BB", "BTN"]
    assert [a["move"] for a in (opening, fold, raise13, call)] == ["Open", "Fold", "ThreeBet", "Call"]
    assert [a["next"] for a in (opening, fold, raise13)] == [n["id"] for n in (sb, bb, reply)]
    assert opening["to"] == 2.5 and raise13["to"] == call["to"] == 13
    assert reply["pot"] + call["to"] - reply["paid"] == POT
    # Each side contributes only its own realization probabilities.
    return np.array([raise13["mix"], np.multiply(opening["mix"], call["mix"])])


def setup(root, cycle):
    plan, sample, _, _ = settings(BENCH)
    plan["potKind"] = "ThreeBet"
    root.mkdir(parents=True, exist_ok=True)
    prior = read(cycle / "pf/r06.scores.json")
    replies = read(cycle / "pf/r06.responses.json")["replies"]
    template = read(fixture(BENCH, "base"))
    assert prior["source"] == template["source"]
    assert len({tuple(c[0] for c in b["cards"]) for b in sample}) == 32
    snapshots = {}
    for state, key in zip(STATES, ("base", "next")):
        raw = reached(prior["profiles"][key], replies[key])
        weights = raw / raw.max(axis=1, keepdims=True)
        weights[weights < plan["cutoff"]] = 0
        paid = replies[key]["node"]["actions"][1]["to"]
        data = dict(template, pot=POT, stack=plan["stack"] - paid, raw=raw.tolist())
        data["source"] = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
        path = root / f"{state}-ranges.json"
        if path.exists():
            if read(path) != data:
                raise ValueError(f"Different ranges in {path}")
        else:
            save(path, data)
        snapshots[state] = path, data["source"], weights
    book = root / "book.json"
    if book.exists() and read(book) != game_book(plan):
        raise ValueError("Existing game does not match the 3-bet run")
    if not book.exists():
        save(book, game_book(plan))
    return plan, sample, snapshots


def pilot_report(root, plan, sample, snapshots):
    factor = panels(plan, sample)
    history, final, estimates = {}, {}, {}
    for state, (_, source, weights) in snapshots.items():
        for menu in MENUS:
            story = []
            for point in STEPS:
                data = collect(root, sample, state, menu, point, source, weights, POT)
                panel = amounts(data, weights, factor)
                row = dict(steps=point, **summary(data, factor.mean(axis=0), POT))
                if story:
                    row["drift"] = mae((panel - estimates[state, menu]).mean(axis=0))
                story.append(row)
                estimates[state, menu] = panel
            history[state + "-" + menu] = story
            final[state, menu] = data
        np.testing.assert_array_equal(final[state, "one"]["hands"][:, :, [0, 2]],
                                      final[state, "three"]["hands"][:, :, [0, 2]])
    levels = {s: score(*(estimates[s, m] for m in MENUS)) for s in STATES}
    delta = score(*(estimates["r06", m] - estimates["base", m] for m in MENUS))
    gates = {
        "gap": all(rows[-1]["gap"] <= .01 for rows in history.values()),
        "drift": all(rows[-1]["drift"][0] <= .05 for rows in history.values()),
        "raises": all((rows[-1]["raised"] > 0).all() for rows in history.values()),
    }
    # No preflop chart or hand-level preferences enter the choice of sizes.
    menu = "one" if all(levels[s]["error"][0] <= .05 for s in STATES) else "three"
    result = dict(sources={s: value[1] for s, value in snapshots.items()},
                  ids=[b["id"] for b in sample], steps=STEPS, gates=gates,
                  passed=all(gates.values()), menu=menu, history=history, levels=levels, delta=delta,
                  adjustments={s: {m: estimates[s, m].mean(axis=0) for m in MENUS} for s in STATES})
    save(root / "pilot.json", serialize(result))
    board_csv(root / "pilot-boards.csv", sample, final, POT)
    print("32 boards", gates, menu)
    for name, rows in history.items():
        r = rows[-1]
        print(name, "gap", r["gap"], "drift", r["drift"], "seconds", round(r["seconds"], 1))
    for s in STATES:
        print(s, "1 vs 3 sizes MAE", levels[s]["error"])
    print("Range change MAE", delta["error"])
    return result


def main(args):
    root = args.root
    plan, sample, snapshots = setup(root, args.cycle)
    if args.phase == "reference":
        subprocess.run([args.exe, "raised-input", root / "book.json", snapshots["base"][0],
                        sample[0]["id"], root / "cpu", "three", "1"], check=True)
    elif args.phase == "pilot":
        solve_games(args.exe, root, plan, sample, snapshots, MENUS, STEPS)
        pilot_report(root, plan, sample, snapshots)
    else:
        passed = pilot_report(root, plan, sample, snapshots)
        if args.phase == "report":
            return
        if not passed["passed"]:
            raise ValueError("Review the 32-board comparison before continuing")
        menu = passed["menu"]
        # Store all flop decisions for the census. Keep the independent
        # pilot in place to cross-check its 32 shared measurements.
        out = root / "all"
        if args.phase == "census":
            solve_games(args.exe, out, plan, plan["boards"], snapshots, [menu], STEPS, keep_flop=True)
        for state, (_, source, weights) in snapshots.items():
            row, _, panel = census_range(out, STEPS, state, menu, plan, sample, source, weights, POT)
            np.testing.assert_allclose(panel.mean(axis=0), passed["adjustments"][state][menu], rtol=0, atol=1e-6)
            final = row["history"][-1]
            if final["gap"] > .01 or final["drift"][0] > .05:
                raise ValueError(f"Review postflop convergence for {state}")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("phase", choices=["reference", "pilot", "report", "census", "aggregate"])
    cli.add_argument("--cycle", type=Path, default=Path(".local/raised-cycle"))
    cli.add_argument("--exe", type=Path)
    args = cli.parse_args()
    if not args.exe:
        args.exe = args.root / "bin/NpSolver.exe"
    main(args)
