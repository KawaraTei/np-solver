"""Check one update at lower board precision or half the EV step, keeping both ranges fixed."""

import argparse
import shutil
from pathlib import Path

import numpy as np
from feedback_data import HANDS, legal_mass, read, save
from feedback_report import bb_flow, profile, rounded
from raised_batch import settings
from raised_cycle import BENCH, FRACTION, STEPS, feedback
from raised_cycle_report import strategy, tv
from raised_preflop import scored
from raised_report import W, collect, mae

TIE = 0.01


def prices(out, plan, post, w, saved):
    if saved:
        assert saved["source"] == post["source"]
        early = np.asarray(saved["earlyAdjustments"])
    else:
        data = collect(out, plan["boards"], "current", "one", STEPS[-2], post["source"], w)
        totals = data["hands"].sum(axis=0)
        universe = legal_mass(w)
        np.testing.assert_allclose(totals[:, 0], universe, rtol=1e-10)
        np.testing.assert_allclose(totals[:, 2] / universe, post["checkdown"], atol=1e-9, rtol=0)
        early = totals[:, 1] / universe
    drift = mae(early - np.asarray(post["adjustments"]))
    np.testing.assert_allclose(drift, post["history"][-1]["drift"], atol=1e-10, rtol=0)
    return early


def switches(before, chosen, after):
    # Three actions imply a unique transfer, even if two cells grow at once.
    # Compare those two actions, not necessarily the two highest EVs.
    assert all(not np.any(s["BB"]["mix"][3]) for s in (before, chosen))
    value = np.array([np.zeros(len(HANDS)), after["call"], after["bestRaise"]])
    moved = bb_flow((before, chosen))
    for i in range(len(moved)):
        moved[i, i] = 0
    gap = np.abs(value[:, None] - value[None, :])
    flows = moved @ W
    np.testing.assert_allclose(flows.sum(), tv(before, chosen)["BB"], atol=1e-10)
    return {"flow": flows, "closeFlow": (moved * (gap <= TIE)) @ W, "gapWeighted": (moved * gap) @ W}


def trial(root, out, exe, plan, index, saved):
    label = f"r{index:02}"
    post = read(root / label / "all-current-one.json")
    model = read(root / f"{label}.json")
    main, tests = scored(root, label)
    w = np.asarray(model["centers"]["full"])
    assert post["source"] == read(root / label / "ranges.json")["source"]
    assert post["count"] == len(plan["boards"]) and post["menu"] == "one"
    assert [h["steps"] for h in post["history"]] == STEPS
    assert model["models"]["full"] == post["adjustments"]
    assert model["centers"]["full"] == model["centers"]["next"]
    early = prices(root / label, plan, post, w, saved)
    anchor = np.asarray(tests["full"]["before"]["pricesAtTest"])
    target = np.asarray(post["adjustments"])
    np.testing.assert_allclose(
        anchor + FRACTION * (target - anchor), model["models"]["next"], atol=1e-10, rtol=0
    )
    controls = {
        "short": anchor + FRACTION * (early - anchor),
        "half": anchor + FRACTION / 2 * (target - anchor),
    }
    experiment = {
        "source": model["source"],
        "hands": HANDS,
        "threeBets": {},
        "centers": {key: w.tolist() for key in ("full", *controls)},
        "models": {key: t.tolist() for key, t in dict(full=target, **controls).items()},
        "tests": [{"prices": "full", "profiles": list(controls)}],
    }
    policies, audit = feedback(exe, out, label, experiment)
    trees = {key: {n["actor"]: profile(n) for n in main[key]["nodes"]} for key in ("before", "next")}
    best = read(root / "pf" / f"{label}.responses.json")["replies"]["next"]["bestRaise"]
    after, _ = strategy(main["next"], best, None)
    movement = switches(trees["before"], trees["next"], after)
    response = read(out / "pf" / f"{label}.responses.json")["replies"]
    result = {}
    for key, values in controls.items():
        test = audit["full"][key]
        np.testing.assert_allclose(test["pricesAtTest"], values, atol=1e-9, rtol=0)
        s, tree = strategy(policies[key], response[key]["bestRaise"], None)
        result[key] = {
            "rates": s["rates"],
            "mix": s["mix"],
            "call": s["call"],
            "bestRaise": s["bestRaise"],
            "fromInput": tv(trees["before"], tree),
            "versusMain": tv(trees["next"], tree),
            "fixedGain": test["same"]["gain"],
        }
    print(
        label,
        "BB main vs short, input vs half, close switches, total switches",
        np.round(
            [
                result["short"]["versusMain"]["BB"],
                result["half"]["fromInput"]["BB"],
                movement["closeFlow"].sum(),
                movement["flow"].sum(),
            ],
            6,
        ),
    )
    item = rounded(dict(index=index, source=post["source"], **result, **movement))
    item["earlyAdjustments"] = early.tolist()
    save(out / f"{label}.controls.json", item)
    return item


def main(args):
    out = args.root / "controls"
    (out / "pf").mkdir(parents=True, exist_ok=True)
    for path in (args.root / "pf").glob("*.prices.json.gz"):
        if not (out / "pf" / path.name).exists():
            shutil.copyfile(path, out / "pf" / path.name)
    plan = settings(BENCH)[0]
    study = read(args.root / "cycle.json")
    assert study["fraction"] == FRACTION and study["hands"] == HANDS and study["steps"] == STEPS
    replay = read(args.replay) if args.replay else None
    header = {
        "hands": HANDS,
        "fraction": FRACTION,
        "half": FRACTION / 2,
        "steps": STEPS,
        "tie": TIE,
        "source": study["source"],
    }
    if replay:
        assert all(replay[k] == v for k, v in header.items())
    rows = []
    for row in study["rounds"]:
        i = row["index"]
        if i >= args.start:
            saved = replay["rounds"][i - 1] if replay else None
            item = trial(args.root, out, args.exe, plan, i, saved)
        else:
            item = read(out / f"r{i:02}.controls.json")
        assert item["source"] == row["post"]["source"] and item["index"] == i
        np.testing.assert_allclose(np.sum(item["flow"]), row["tv"]["next"]["BB"], atol=5e-8, rtol=0)
        rows.append(item)
    save(args.root / "controls.json", dict(**header, rounds=rows))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("--exe", type=Path, required=True)
    cli.add_argument("--replay", type=Path, help="Use archived early EVs instead of GPU checkpoints")
    cli.add_argument("--start", type=int, default=1, help="Reuse earlier rounds, starting at this round")
    args = cli.parse_args()
    if args.start < 1:
        cli.error("Start with round 1 or later")
    main(args)
