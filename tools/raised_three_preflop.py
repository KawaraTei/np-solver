"""Reprice the called 13bb branch only, then let all three seats respond (#144)."""

import argparse
import shutil
import subprocess
from pathlib import Path

import numpy as np

from feedback_data import COUNT, HANDS, read, save
from feedback_report import profile
from raised_batch import fixture
from raised_report import checkdown, csv_file
from raised_three import BENCH, POT, STATES, STEPS, setup


def experiment(cycle):
    source = read(fixture(BENCH, "base"))["source"]
    srp = read(cycle / "r06.json")
    assert srp["source"] == source and srp["hands"] == HANDS and srp["threeBets"] == {}
    return dict(source=source, hands=HANDS, models={"r06": srp["models"]["next"]},
                centers={"r06": srp["centers"]["next"]}, threeBets={}, threeCenters={},
                tests=[], bbLocks={})


def solve(args, spec, name):
    root = args.root
    work = root / "pf"
    work.mkdir(exist_ok=True)
    frozen, = (args.cycle / "pf").glob("*.prices.json.gz")
    if not (work / frozen.name).exists():
        shutil.copyfile(frozen, work / frozen.name)
    path = root / (name + ".json")
    save(path, spec)
    subprocess.run([args.exe, "feedback", "config/nl50.json", "viewer/boards-btn-bb.json",
                    "library", ".local/cache", work, path], check=True)
    result = read(work / f"{name}.scores.json")
    prior = read(args.cycle / "pf/r06.scores.json")
    assert result["source"] == prior["source"] == spec["source"]
    assert result["profiles"]["base"] == prior["profiles"]["base"]
    if not spec.get("doubleIterations"):
        assert result["profiles"]["r06"] == prior["profiles"]["next"]
    if args.measured and not spec.get("doubleIterations"):
        subprocess.run(["node", "tools/feedback-overlap.mjs", root, args.measured, name], check=True)
    return result


def lock_pair(spec, name):
    """Change a single BB choice. Both locks use the free profile's exact prices."""
    variants = [name]
    for ending, action in (("call", "Call"), ("raise", "ThreeBet")):
        variant = name + "_" + ending
        for field in ("models", "centers", "threeBets", "threeCenters"):
            if name in spec[field]:
                spec[field][variant] = spec[field][name]
        spec["bbLocks"][variant] = dict(hand="KQo", action=action)
        variants.append(variant)
    return variants


def controls(args, menu, snapshots):
    spec = experiment(args.cycle)
    spec["tests"] = [dict(prices="base", profiles=["base"]),
                     dict(prices="r06", profiles=lock_pair(spec, "r06"))]
    spec["threeBuckets"] = dict(menu=menu, ranges={k: v[2].tolist() for k, v in snapshots.items()})
    solve(args, spec, "control")
    read_controls(args.root, menu, snapshots)


def read_controls(root, menu, snapshots):
    data = read(root / "pf/three-buckets.json")
    assert data["menu"] == menu and data["hands"] == HANDS
    assert data["source"] == read(fixture(BENCH, "base"))["source"]
    for key, row in data["observations"].items():
        w = snapshots[key][2]
        np.testing.assert_array_equal(row["reference"]["reach"], w)
        np.testing.assert_allclose(row["reference"]["checkdown"], checkdown(w, POT), atol=1e-9, rtol=0)
        print(key, "gain as share of pot", *(row[k]["gain"] / POT for k in ("standard", "matched")))
    return data["observations"]


def reprice(args, menu, snapshots):
    spec = experiment(args.cycle)
    controls = read_controls(args.root, menu, snapshots)
    for state, (_, source, weights) in snapshots.items():
        post = read(args.replay / f"raised-three-census-{state}-nl50-100.json" if args.replay else
                    args.root / "all" / f"all-{state}-{menu}.json")
        assert post["source"] == source and post["state"] == state and post["menu"] == menu
        assert post["count"] == 1755 and post["checkError"] < 1e-9
        np.testing.assert_allclose(post["checkdown"], checkdown(weights, POT), rtol=0, atol=1e-9)
        assert [x["steps"] for x in post["history"]] == STEPS
        last = post["history"][-1]
        assert last["gap"] <= .01 and last["drift"][0] <= .05
        # Evaluate the frozen matrix against this same opponent. The
        # adjustment excludes checkdown and all preflop payments.
        before = np.asarray(controls[state]["reference"]["adjustment"])
        after = np.asarray(post["adjustments"])
        spec["tests"].append(dict(prices=state, profiles=[state]))
        for percent in (25, 100):
            target = (before + percent / 100 * (after - before)).tolist()
            name = f"{state}_{percent}"
            spec["threeBets"][name] = target
            spec["threeCenters"][name] = weights.tolist()
            if state == "r06":
                for field in ("models", "centers"):
                    spec[field][name] = spec[field][state]
            spec["tests"].append(dict(prices=name, profiles=[state, *lock_pair(spec, name)]))
    solve(args, spec, "repriced")


def stability(args):
    # Keep the board EV matrices, ranges and forced choices unchanged.
    # Run the original 1500-iteration base replay as an identity check only.
    root = args.root
    name = args.repeat
    spec = read(root / f"{name}.json")
    spec.pop("threeBuckets", None)
    spec["doubleIterations"] = True
    original = read(root / "pf" / f"{name}.scores.json")
    label = name + "-long"
    trial = solve(args, spec, label)
    results = []
    for key, p in trial["profiles"].items():
        if key == "base":
            continue
        first, second = (profile(x["nodes"][2]) for x in (original["profiles"][key], p))
        if key in spec["bbLocks"]:
            np.testing.assert_array_equal(first["mix"][:, HANDS.index("KQo")],
                                          second["mix"][:, HANDS.index("KQo")])
        change = abs(first["mix"] - second["mix"]).sum(axis=0) / 2
        print(key, "BB changed", change @ COUNT / COUNT.sum(), "TV, 3bet", second["freq"][2])
        for j, h in enumerate(HANDS):
            results.append([key, h, change[j], *first["mix"][:, j], *second["mix"][:, j],
                            *[x["ev"][2][j]-x["ev"][1][j] for x in (first, second)]])
    csv_file(root / (label + ".csv"), ["profile", "hand", "changed", "fold", "call", "raise13", "jam",
             "long_fold", "long_call", "long_raise13", "long_jam", "raise_minus_call", "long_raise_minus_call"],
             results)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("root", type=Path)
    cli.add_argument("phase", choices=["control", "reprice"])
    cli.add_argument("--cycle", type=Path, default=Path(".local/raised-cycle"))
    cli.add_argument("--exe", type=Path)
    cli.add_argument("--measured", type=Path)
    cli.add_argument("--replay", type=Path, help="Read the archived 32-board gate and full hand values here")
    cli.add_argument("--double", action="store_true", help="Repeat an existing preflop study at twice the iterations")
    args = cli.parse_args()
    if not args.exe:
        args.exe = args.root / "bin/NpSolver.exe"
    _, sample, snapshots = setup(args.root, args.cycle)
    pilot = read(args.replay / "raised-three-pilot-nl50-100.json" if args.replay else args.root / "pilot.json")
    assert pilot["passed"] and all(pilot["gates"].values())
    assert pilot["sources"] == {k: v[1] for k, v in snapshots.items()}
    assert pilot["ids"] == [b["id"] for b in sample] and pilot["steps"] == STEPS
    if args.double:
        args.repeat = "control" if args.phase == "control" else "repriced"
        stability(args)
    else:
        (controls if args.phase == "control" else reprice)(args, pilot["menu"], snapshots)
