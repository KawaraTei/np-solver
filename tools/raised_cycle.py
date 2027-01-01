"""Alternate the BTN vs BB SRP census and the three-player preflop solve."""

import argparse
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
from feedback_data import HANDS, read, save
from raised_batch import fixture, game_book, settings, solve_games
from raised_preflop import inputs, scored
from raised_report import census_range, checkdown

BENCH = Path("benchmarks")
SEATS = ("BB", "BTN")
STEPS = [120, 240, 480]
FRACTION = 0.25


def actions(profile):
    nodes = {n["actor"]: n for n in profile["nodes"]}
    rows = [nodes[seat]["actions"][1] for seat in SEATS]
    assert [a["move"] for a in rows] == ["Call", "Open"] and all(a["to"] == 2.5 for a in rows)
    return np.asarray([a["mix"] for a in rows])


def previous(root, prior, number):
    source, models, centers = inputs(BENCH)
    if number == 1:
        folder, label, name = prior, "census", "updated"
        test = read(prior / "census.json")
        assert test["models"] == models and test["centers"] == centers
    else:
        folder, label, name = root, f"r{number - 1:02}", "next"
        test = read(root / f"{label}.json")
    assert test["source"] == source and test["threeBets"] == {}
    policies, _ = scored(folder, label)
    np.testing.assert_array_equal(actions(policies["base"]), read(fixture(BENCH, "base"))["raw"])
    return policies[name], test["models"][name], test["centers"][name]


def snapshot(out, profile, cutoff):
    data = read(fixture(BENCH, "base"))
    raw = actions(profile)
    data["raw"] = raw.tolist()
    data["source"] = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    path = out / "ranges.json"
    if path.exists():
        if read(path) != data:
            raise ValueError(f"{path} belongs to another range")
    else:
        save(path, data)
    weights = raw / raw.max(axis=1, keepdims=True)
    return path, data["source"], np.where(weights >= cutoff, weights, 0)


def feedback(exe, root, label, experiment):
    path = root / f"{label}.json"
    save(path, experiment)
    subprocess.run(
        [
            exe,
            "feedback",
            "config/nl50.json",
            "viewer/boards-btn-bb.json",
            "library",
            ".local/cache",
            root / "pf",
            path,
        ],
        check=True,
    )
    return scored(root, label)


def reprice(exe, root, label, prior, center, prices):
    # Evaluate yesterday's matched pairs against today's opponent first.
    # Interpolating two averages from different opponent ranges would
    # mistakenly damp the change in opponents, even at an unchanged leaf.
    policy, old_values, old_center = prior
    experiment = {
        "source": read(fixture(BENCH, "base"))["source"],
        "hands": HANDS,
        "threeBets": {},
        "centers": {"before": old_center, "full": center.tolist()},
        "models": {"before": old_values, "full": prices.tolist()},
        "tests": [{"prices": "full", "profiles": ["before"]}],
    }
    profiles, audit = feedback(exe, root, label + "-anchor", experiment)
    assert policy == profiles["before"]
    baseline = np.array(audit["full"]["before"]["pricesAtTest"])
    blended = baseline + FRACTION * (prices - baseline)
    experiment["models"]["next"] = blended.tolist()
    experiment["centers"]["next"] = center.tolist()
    experiment["tests"] = [
        {"prices": "before", "profiles": ["before"]},
        {"prices": "full", "profiles": ["base", "before", "next", "full"]},
        {"prices": "next", "profiles": ["next"]},
    ]
    profiles, tested = feedback(exe, root, label, experiment)
    assert profiles["before"] == policy and tested["full"]["before"] == audit["full"]["before"]
    np.testing.assert_allclose(tested["full"]["next"]["pricesAtTest"], blended, atol=1e-9, rtol=0)
    return profiles, tested


def replay(study, number, source, center):
    data = read(study)
    assert data["hands"] == HANDS and data["fraction"] == FRACTION and data["steps"] == STEPS
    row = data["rounds"][number - 1]
    post = row["post"]
    assert row["index"] == number and post["source"] == source
    assert post["menu"] == "one" and post["count"] == 1755
    assert [h["steps"] for h in post["history"]] == STEPS
    np.testing.assert_allclose(post["checkdown"], checkdown(center), rtol=0, atol=1e-9)
    return post


def main(args):
    plan, sample, _, _ = settings(BENCH)
    out = args.root / f"r{args.round:02}"
    out.mkdir(parents=True, exist_ok=True)
    prior = previous(args.root, args.prior, args.round)
    ranges = snapshot(out, prior[0], plan["cutoff"])
    _, source, center = ranges
    if args.replay:
        if (out / "current").exists():
            raise ValueError("Use a separate folder for replay")
        post = replay(args.replay, args.round, source, center)
        save(out / "all-current-one.json", post)
    else:
        if args.phase != "update":
            solve_games(args.exe, out, plan, plan["boards"], {"current": ranges}, ["one"], STEPS)
        if args.phase == "boards":
            return
        assert read(out / "book.json") == game_book(plan)
        post, _, _ = census_range(out, STEPS, "current", "one", plan, sample, source, center)
    last = post["history"][-1]
    if last["gap"] > 0.01 or last["drift"][0] > 0.01:
        raise ValueError("Inspect convergence of postflop games before feeding back")
    pf = args.root / "pf"
    pf.mkdir(exist_ok=True)
    for path in (args.prior / "pf").glob("*.prices.json.gz"):
        if not (pf / path.name).exists():
            shutil.copyfile(path, pf / path.name)
    reprice(args.exe, args.root, out.name, prior, center, np.asarray(post["adjustments"]))
    if args.measured:
        subprocess.run(
            ["node", "tools/feedback-overlap.mjs", args.root, args.measured, out.name], check=True
        )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("round", type=int)
    cli.add_argument("--exe", type=Path, required=True)
    cli.add_argument("--prior", type=Path, default=Path(".local/raised-pf"))
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument("--phase", choices=["boards", "update", "both"], default="both")
    mode.add_argument("--replay", type=Path, help="Re-run only preflop from the published cycle JSON")
    cli.add_argument("--measured", type=Path, help="Optional comparison after preflop training")
    args = cli.parse_args()
    if args.round < 1:
        cli.error("Start with round 1")
    main(args)
