"""Feed whole-flop SRP values into the original three-seat preflop game."""

import argparse
import csv
from pathlib import Path

import numpy as np
from feedback_data import COUNT, HANDS, PARTIAL, read, save
from feedback_report import bb_transitions, profile, rounded
from raised_batch import fixture, settings

STATES = ("base", "new")
DIRECT = ("original", "updated")
ESTIMATES = ("originalPlus", "updatedPlus")
FRACTIONS = {**PARTIAL, "threeQuarters": 0.75}


def inputs(bench):
    plan, _, digests, reach = settings(bench)
    pair = read(bench / "raised-paired-nl50-100.json")
    assert pair["sources"] == digests and pair["entries"] == len(plan["boards"])
    assert read(bench / "raised-pilot-nl50-100.json")["passed"]
    models, centers = {}, {}
    for j, s in enumerate(STATES):
        d = read(bench / f"raised-census-{s}-nl50-100.json")
        assert d["source"] == digests[s] and d["state"] == s and d["menu"] == "one"
        assert d["count"] == pair["entries"] and d["checkError"] < 1e-9
        assert [item["steps"] for item in d["history"]] == pair["steps"]
        # Adjustments are relative to checkdown. Never use gross EV,
        # subtract the blind again, or add the previous study's river term.
        models[DIRECT[j]] = d["adjustments"]
        models[ESTIMATES[j]] = pair["correctedAll"][j]
        for name in (DIRECT[j], ESTIMATES[j]):
            centers[name] = reach[s].tolist()
    return digests["base"], models, centers


def prepare(bench, root):
    source, models, centers = inputs(bench)
    names = ["base", *DIRECT, *ESTIMATES]
    tests = [{"prices": name, "profiles": names} for name in DIRECT]
    tests += [{"prices": name, "profiles": ["base", one, name]} for one, name in zip(DIRECT, ESTIMATES)]
    # An empty map requests best continuation values for rare 3-bets.
    # No 3-bet pot or other leaf is repriced.
    save(
        root / "census.json",
        {
            "source": source,
            "hands": HANDS,
            "models": models,
            "centers": centers,
            "tests": tests,
            "threeBets": {},
        },
    )


def scored(root, label):
    results = read(root / "pf" / f"{label}.scores.json")
    plan = read(root / f"{label}.json")
    assert results["source"] == plan["source"] and plan["hands"] == HANDS
    tests = {t["prices"]: {row["name"]: row for row in t["scores"]} for t in results["tests"]}
    for name, rows in tests.items():
        if name in rows:
            np.testing.assert_allclose(rows[name]["pricesAtTest"], plan["models"][name], rtol=0, atol=1e-9)
    return results["profiles"], tests


def sensitivity(bench, root):
    source, models, centers = inputs(bench)
    first = read(root / "census.json")
    assert first["source"] == source and first["models"] == models and first["centers"] == centers
    _, tests = scored(root, "census")
    # Re-evaluate the original continuation matrix against the *updated*
    # opponent before interpolating. The two native averages have different
    # denominators and would otherwise double count selection effects.
    baseline = np.asarray(tests["updated"]["base"]["pricesAtTest"])
    target = np.asarray(models["updated"])
    difference = target - baseline
    trials = {name: (baseline + alpha * difference).tolist() for name, alpha in FRACTIONS.items()}
    active = np.asarray(centers["updated"])[0] > 0
    ever = active | (np.asarray(centers["original"])[0] > 0)
    # Hold only the BB prices outside the mask at their previous value.
    # All BB hands retain all actions, BTN still uses the full new target.
    for label, mask in (("seen", ever), ("active", active)):
        mixed = target.copy()
        mixed[0, ~mask] = baseline[0, ~mask]
        trials[label] = mixed.tolist()
    names = ["base", *trials]
    rounds = [{"prices": name, "profiles": names} for name in DIRECT]
    save(
        root / "sensitivity.json",
        {
            "source": source,
            "hands": HANDS,
            "threeBets": {},
            "models": {**{k: models[k] for k in DIRECT}, **trials},
            "centers": {**{k: centers[k] for k in DIRECT}, **dict.fromkeys(trials, centers["updated"])},
            "tests": rounds,
        },
    )


def bb_table(root, policies, tests, replies):
    """One row per hand. Percentages are on a 0-100 scale, EV is in bb."""
    keys = ["base", *DIRECT, *ESTIMATES, *FRACTIONS, "seen", "active"]
    with (root / "preflop.csv").open("w", encoding="utf-8-sig", newline="") as file:
        csvout = csv.writer(file, lineterminator="\n")
        csvout.writerow(
            [
                "hand",
                "combos",
                *(f"{name}_{a}_pct" for name in keys for a in ("fold", "call", "raise")),
                *(
                    f"{name}_{a}_bb"
                    for name in DIRECT
                    for a in ("fixed_call", "call", "three_bet", "best_continuation_after_three_bet")
                ),
            ]
        )
        for i, h in enumerate(HANDS):
            row = [h, COUNT[i]]
            for k in keys:
                m = policies[k]["BB"]["mix"][:, i]
                row.extend(round(100 * p, 6) for p in (m[0], m[1], m[2:].sum()))
            for k in DIRECT:
                values = policies[k]["BB"]["ev"]
                row.extend(
                    round(v, 6)
                    for v in (
                        tests[k]["base"]["same"]["bbCall"][i],
                        values[1][i],
                        values[2][i],
                        replies[k]["bestRaise"][i],
                    )
                )
            csvout.writerow(row)


def summarize(bench, root, measured):
    source, models, centers = inputs(bench)
    reference = read(root / "pf" / "reference.json")
    assert reference["source"] == source and reference["hands"] == HANDS
    np.testing.assert_allclose(reference["reference"]["reach"], centers["original"])
    results, tests = scored(root, "census")
    more, cross = scored(root, "sensitivity")
    assert more["base"] == results["base"]
    for k in DIRECT:
        assert tests[k]["base"] == cross[k]["base"]
        tests[k].update(cross[k])
    results.update(more)
    replies, overlap = {}, {}
    if measured:
        chart = read(measured)
        assert chart["source"] == read(bench / "nl50-100.json")["source"]
        observed = np.asarray([chart["spots"]["BTN-BB"][h] for h in HANDS]).T
    for batch in ("census", "sensitivity"):
        plan = read(root / f"{batch}.json")
        assert plan["source"] == source and plan["threeBets"] == {}
        for k, prices in plan["models"].items():
            if k in models:
                assert prices == models[k] and plan["centers"][k] == centers[k]
            else:
                assert plan["centers"][k] == centers["updated"]
                np.testing.assert_allclose(tests["updated"][k]["pricesAtTest"], prices, atol=1e-9, rtol=0)
        response = read(root / "pf" / f"{batch}.responses.json")
        assert response["source"] == source and response["hands"] == HANDS
        replies.update(response["replies"])
        if measured:
            report = read(root / f"{batch}.overlap.json")
            assert report["digest"] == source and report["source"] == chart["source"]
            for spot, rows in report["comparison"].items():
                overlap.setdefault(spot, {}).update(rows)

    policies = {name: {n["actor"]: profile(n) for n in entry["nodes"]} for name, entry in results.items()}
    summary = {}
    for k, p in policies.items():
        bb = p["BB"]
        assert bb["moves"] == ["Fold", "Call", "ThreeBet", "Jam"] and bb["to"] == [1, 2.5, 13, 100]
        assert np.allclose(bb["ev"][0], 0) and not np.any(bb["mix"][3])
        assert np.all(np.asarray(replies[k]["bestRaise"]) >= np.asarray(bb["ev"][2]) - 1e-5)
        if k in models:
            own = tests[k][k]["same"]
            for i, action in ((1, "bbCall"), (2, "bbThreeBet")):
                np.testing.assert_allclose(bb["ev"][i], own[action], rtol=0, atol=5.1e-6)
            np.testing.assert_allclose(sum(own["gain"]), results[k]["gain"], atol=1e-9)
        row = {
            "btnOpen": p["BTN"]["freq"][1],
            "sb": p["SB"]["freq"],
            "bb": bb["freq"][:3],
            "reached": bb["reach"],
            "bbFirst": {s: tests[s][k]["first"][0] for s in DIRECT},
            "gain": results[k]["gain"],
            "mix": bb["mix"][:3],
            "call": bb["ev"][1],
            "raise13": bb["ev"][2],
            "bestRaise": replies[k]["bestRaise"],
        }
        if measured:
            match = overlap["BTN-BB"][k]
            np.testing.assert_allclose(row["bb"], match["model"], atol=1e-9)
            shared = np.minimum(observed, row["mix"]).sum(axis=0)
            np.testing.assert_allclose(shared @ COUNT / COUNT.sum(), match["scores"][0], atol=1e-9, rtol=0)
            row["scores"] = match["scores"]
            row["btnScores"] = overlap["BTN"][k]["scores"]
            row["sbScores"] = overlap["BTN-SB"][k]["scores"]
        summary[k] = row
        print(k, "BB %", np.round(100 * row["bb"], 2), "BTN open %", round(100 * row["btnOpen"], 2))

    missing = (np.asarray(centers["original"])[0] + np.asarray(centers["updated"])[0]) == 0
    pair = read(bench / "raised-paired-nl50-100.json")
    below = np.isin(HANDS, pair["groups"]["added"]["belowHands"])
    cohorts = {}
    # The three hands were selected by the previous study's shortfall
    # alone. Only aggregate agreement is exported, never reference rows.
    with (bench / "raised-paired-added-nl50-100.csv").open(encoding="utf-8-sig") as src:
        by_deficit = sorted(csv.DictReader(src), key=lambda r: -float(r["更新後の不足額に占める割合"]))
    main = np.isin(HANDS, [row["BBハンド"] for row in by_deficit[:3]])
    assert main.sum() == 3 and np.all(below[main])
    for group, mask in (("largestShortfall", main), ("belowCall", below), ("neither", missing)):
        cohorts[group] = {
            "hands": np.array(HANDS)[mask].tolist(),
            "combos": {k: p["mix"] @ (COUNT * mask) for k, p in summary.items()},
        }
        if measured:
            weights = COUNT * mask
            cohorts[group]["agreement"] = {
                k: np.minimum(observed, p["mix"]).sum(axis=0) @ weights / weights.sum()
                for k, p in summary.items()
            }
    changes = {k: bb_transitions((policies[k], policies["updated"])) for k in ("base", "original")}
    snap = read(fixture(bench, "new"))
    output = {
        "source": source,
        "shifted": snap["source"],
        "hands": HANDS,
        "steps": pair["steps"][-1],
        "iterations": reference["iterations"],
        "fractions": FRACTIONS,
        "profiles": summary,
        "fixedCall": {k: tests[k]["base"]["same"]["bbCall"] for k in models},
        "cohorts": cohorts,
        "changes": changes,
        "inputs": {s: np.asarray(read(fixture(bench, s))["raw"]) @ COUNT / COUNT.sum() for s in STATES},
        "settings": {
            "open": policies["base"]["BTN"]["to"][1],
            "threeBet": policies["base"]["BB"]["to"][2],
            "stack": snap["stack"] + policies["base"]["BTN"]["to"][1],
            "rake": snap["rake"],
            "cap": snap["cap"],
        },
    }
    if measured:
        output["chart"] = chart["source"]
    save(root / "preflop.json", rounded(output))
    bb_table(root, policies, tests, replies)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("step", choices=("prepare", "sensitivity", "report"))
    cli.add_argument("root", type=Path)
    cli.add_argument("--bench", type=Path, default=Path("benchmarks"))
    cli.add_argument("--measured", type=Path, help="Private chart measurements for scoring only")
    args = cli.parse_args()
    args.root.mkdir(exist_ok=True, parents=True)
    if args.step == "report":
        summarize(args.bench, args.root, args.measured)
    else:
        {"prepare": prepare, "sensitivity": sensitivity}[args.step](args.bench, args.root)
