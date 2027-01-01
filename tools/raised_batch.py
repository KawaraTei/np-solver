"""Reproducible raised SRP runs. Finish a board before moving to the next."""

import argparse
import csv
import subprocess
import tempfile
from pathlib import Path
from time import perf_counter

import numpy as np
from feedback_data import CLASS, HANDS, read, save


def fixture(root, state):
    return root / f"raised-{state}-nl50-100.json"


def settings(root):
    # Take only board identity, texture and multiplicity from the old
    # inventory. Neither an old EV nor an old policy enters the game.
    plan = read(Path(__file__).resolve().parents[1] / "viewer/boards-btn-bb.json")
    panel = read(root / "feedback-interaction-nl50-100.json")
    lookup = {}
    with (root / "feedback-census-nl50-100.csv").open(encoding="utf-8-sig") as f:
        rows = csv.reader(f)
        next(rows)
        for name, kind, count, *_ in rows:
            key = "f-" + name.lower()
            lookup[key] = {
                "id": key,
                "type": kind,
                "count": int(count),
                "cards": [name[i : i + 2] for i in (0, 2, 4)],
            }
    pilot = [lookup[k] for k in panel["boards"]]
    plan["boards"] = list(lookup.values())
    types = [b["type"] for b in plan["boards"]]
    plan["types"] = [{"type": t, "orbits": types.count(t)} for t in dict.fromkeys(types)]
    assert len(lookup) == 1755 and sum(b["count"] for b in lookup.values()) == 22100
    assert len({b["id"] for b in pilot}) == len(pilot) == 32
    assert [b["type"] for b in pilot] == [t["type"] for t in plan["types"]] * 2
    sources = {"base": panel["source"], "new": panel["shifted"]}
    reach = {}
    for s, digest in sources.items():
        data = read(fixture(root, s))
        assert data["hands"] == HANDS and data["source"] == digest
        raw = np.array(data["raw"])
        w = raw / raw.max(axis=1, keepdims=True)
        reach[s] = np.where(w >= plan["cutoff"], w, 0)
    return plan, pilot, sources, reach


def file(output, state, board, menu, point):
    return output / state / board["id"] / f"{menu}-{point}.npz"


def validate(row, source, board, menu, point, weights):
    assert row["source"] == source and row["id"] == board["id"] and row["steps"] == point
    assert row["menu"] == menu and row["late"].tolist() == [[75, 50], [75, 50]]
    assert row["cb"].shape == (2 if menu == "one" else 4,)
    assert np.all((row["cb"] >= 0) & (row["cb"] <= 1))
    np.testing.assert_allclose(row["cb"].sum(), 1, atol=1e-10)
    np.testing.assert_allclose(row["weights"], weights[:, CLASS[row["combos"]]], atol=1e-12)
    u = row["usage"]
    assert np.all(u[:, :, 0] >= u[:, :, 1]) and np.all(u[:, :, 1] > 0)
    for field in ("played", "best", "mass", "passive"):
        assert row[field].shape == (2, 1176) and np.isfinite(row[field]).all()
    assert 1.5 <= row["ev"].sum() <= 5.5 and np.all(row["gain"] >= -1e-5)


def run(args):
    root, out = args.root, args.output
    plan, pilot, sources, weights = settings(root)
    book = {
        k: plan[k]
        for k in (
            "stack",
            "opening",
            "menu",
            "cutoff",
            "maxPairLoss",
            "iterations",
            "interval",
            "targetPercent",
        )
    }
    book["boards"] = [{k: b[k] for k in ("id", "type", "cards")} for b in plan["boards"]]
    if args.census:
        if not (out / "pilot.json").is_file():
            raise ValueError("Run the 32-flop comparison and raised_report.py first")
        gate = read(out / "pilot.json")
        if (
            not gate["passed"]
            or not all(gate["gates"].values())
            or gate["sources"] != sources
            or gate["steps"] != args.steps
            or gate["ids"] != [b["id"] for b in pilot]
        ):
            raise ValueError("A passed 32-flop comparison with matching settings is required")
        boards, menus, ranges = plan["boards"], ("one",), ("base", "new")
    else:
        boards, menus, ranges = pilot, ("one", "three"), ("base", "new")
    from raised_srp import Deal, Solver, cp

    out.mkdir(exist_ok=True, parents=True)
    save(out / "book.json", book)
    started = perf_counter()
    for j, b in enumerate(boards):
        for s in ranges:
            need = []
            for menu in menus:
                for point in args.steps:
                    path = file(out, s, b, menu, point)
                    if not path.is_file():
                        need.append(menu)
                        break
                    with np.load(path) as row:
                        validate(row, sources[s], b, menu, point, weights[s])
            if not need:
                continue
            with tempfile.TemporaryDirectory(dir=out) as tmp:
                subprocess.run(
                    [args.exe, "raised-input", out / "book.json", fixture(root, s), b["id"], tmp],
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
                deal = Deal(Path(tmp))
            info = deal.info
            assert info["source"] == sources[s] and info["board"] == b["cards"]
            assert (info["pot"], info["stack"], info["rake"], info["cap"], info["cutoff"]) == (
                5.5,
                97.5,
                0.05,
                4,
                0.0005,
            )
            for menu in need:
                start = perf_counter()
                game = Solver(deal, menu)
                for point in args.steps:
                    game.train(point)
                    row = game.measure()
                    row.update(seconds=perf_counter() - start)
                    validate(row, sources[s], b, menu, point, weights[s])
                    path = file(out, s, b, menu, point)
                    path.parent.mkdir(parents=True, exist_ok=True)
                    temp = path.with_suffix(".part")
                    with temp.open("wb") as stream:
                        np.savez_compressed(stream, **row)
                    temp.replace(path)
                print(
                    f"{j + 1:4}/{len(boards)} {b['id']} {s} {menu} {point} "
                    f"BB {row['ev'][0]:.6f} BTN {row['ev'][1]:.6f} "
                    f"gap {row['gain'].sum() / info['pot']:.4%} "
                    f"{row['seconds']:.2f}s total {perf_counter() - started:.1f}s",
                    flush=True,
                )
                del game
                cp.get_default_memory_pool().free_all_blocks()
            del deal


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("exe", type=Path)
    cli.add_argument("root", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--steps", nargs="+", type=int, default=[120, 240, 480])
    cli.add_argument("--census", action="store_true", help="Run both ranges after passing the pilot")
    options = cli.parse_args()
    if len(options.steps) < 2 or options.steps != sorted(set(options.steps)) or min(options.steps) < 1:
        cli.error("Specify at least two increasing iteration counts")
    run(options)
