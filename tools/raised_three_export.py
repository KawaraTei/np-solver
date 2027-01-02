"""Publish small, reproducible BTN vs BB 3-bet comparisons from local solves."""

import argparse
import csv
import shutil
from pathlib import Path

import numpy as np

from feedback_data import COUNT, HANDS, read
from feedback_report import profile
from raised_report import csv_file
from raised_three import SPOTLIGHT, STATES, STEPS


def table(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        head, *rows = csv.reader(stream)
    assert all(len(row) == len(head) for row in rows)
    return head, rows


def comparison(path, hands, results):
    """One row per BB hand. Keep the two starting ranges side by side."""
    with hands.open(encoding="utf-8-sig", newline="") as stream:
        ev = {(r["range"], r["hand"]): r for r in csv.DictReader(stream)}
    fields = ["hand"]
    rows = [[h] for h in HANDS]
    for col in ("ev", "checkdown", "frozen", "adjustment", "method"):
        for state in STATES:
            fields.append(f"{state}_{col}")
            for row in rows:
                row.append(ev[state, row[0]][col])
    for variants in (("", "_25", "_100"), ("_call", "_raise"), ("_25_call", "_25_raise"),
                     ("_100_call", "_100_raise")):
        for state in STATES:
            for suffix in variants:
                key = state + suffix
                fields.append(f"{key}_raise13")
                for row, freq in zip(rows, results[key]["bbMix"][2], strict=True):
                    row.append(freq)
    csv_file(path, fields, rows)


def external(root, key, row, long_bb):
    short = row["scores"]
    if not short:
        return [None] * 6
    batch = "control" if row["prices"] == row["anchor"] else "repriced"
    values = []
    for suffix in ("", "-long"):
        data = read(root / f"{batch}{suffix}.overlap.json")
        assert tuple(data["focus"]) == SPOTLIGHT
        comparison = data["comparison"]["BTN-BB"][key]
        if not suffix:
            assert comparison["scores"] == short
        else:
            np.testing.assert_allclose(comparison["model"], [*long_bb[:2], sum(long_bb[2:])], atol=1e-9)
            values.extend(comparison["scores"])
        values.append(comparison["focusErrorCombos"])
    return values


def publish(root, out):
    out.mkdir(parents=True, exist_ok=True)

    def dest(stem, ext="csv"):
        return out / f"raised-three-{stem}-nl50-100.{ext}"

    def copy(source, target):
        if target.exists() and source.read_bytes() == target.read_bytes():
            return
        shutil.copyfile(source, target)

    pilot = read(root / "pilot.json")
    assert pilot["passed"] and all(pilot["gates"].values()) and pilot["steps"] == STEPS
    menu = pilot["menu"]
    copy(root / "pilot.json", dest("pilot", "json"))
    copy(root / "pilot-boards.csv", dest("pilot-boards"))
    boards = []
    for state in STATES:
        label = root / "all" / f"all-{state}-{menu}"
        post = read(label.with_suffix(".json"))
        assert post["source"] == pilot["sources"][state] and post["count"] == 1755
        assert post["checkError"] < 1e-9 and post["history"][-1]["steps"] == STEPS[-1]
        assert post["history"][-1]["gap"] <= .01 and post["history"][-1]["drift"][0] <= .05
        copy(label.with_suffix(".json"), dest(f"census-{state}", "json"))
        header, rows = table(label.with_name(label.name + "-boards.csv"))
        assert len(rows) == len(set(row[0] for row in rows)) == post["count"]
        assert sum(int(row[2]) for row in rows) == 22100 and all(r[3:5] == [state, menu] for r in rows)
        if boards:
            assert [r[:3] for r in rows] == [r[:3] for r in boards[0]]
        boards.append(rows)
    csv_file(dest("boards"), header, [row for pair in zip(*boards, strict=True) for row in pair])

    study = read(root / "3bp-preflop.json")
    assert study["hands"] == HANDS
    assert set(study["results"]) == {s + p + k for s in STATES for p in ("", "_25", "_100")
                                     for k in ("", "_call", "_raise")}
    rates = []
    repeated = {}
    for batch in ("control", "repriced"):
        dataset = root / "pf" / f"{batch}-long"
        strategies = read(dataset.with_suffix(".scores.json"))["profiles"]
        replies = read(dataset.with_suffix(".responses.json"))["replies"]
        for key, info in strategies.items():
            data = (profile(info["nodes"][0]), profile(info["nodes"][2]), profile(replies[key]["node"]))
            if key in repeated:
                assert key in STATES
                for a, b in zip(repeated[key], data, strict=True):
                    for field in ("mix", "ev", "reach"):
                        np.testing.assert_array_equal(a[field], b[field])
            repeated[key] = data
    _, hand_rows = table(root / "3bp-hands.csv")
    outside = {s: np.array([r[3] == "best_response" for r in hand_rows if r[0] == s]) for s in STATES}
    for state in STATES:
        assert [r[1] for r in hand_rows if r[0] == state] == HANDS
    for key, row in study["results"].items():
        mixes = np.asarray(row["bbMix"])
        np.testing.assert_allclose(mixes.sum(axis=0), 1, rtol=0, atol=1e-10)
        np.testing.assert_allclose(mixes @ COUNT / COUNT.sum(), row["bbRate"], rtol=0, atol=1e-10)
        scores = row["scores"] or [None] * 4
        combos = mixes[2] * COUNT
        opening, bb, reply = repeated[key]
        movement = np.abs(mixes - bb["mix"]).sum(axis=0) @ COUNT / (2 * COUNT.sum())
        rates.append([key, row["btnOpen"], row["sbCall"], *row["bbRate"], *row["btnReply"], *scores,
                      row["groups"]["offsuit"][2], row["groups"]["suited"][2],
                      combos.sum(), combos[outside[row["anchor"]]].sum(), *external(root, key, row, bb["freq"]),
                      movement, opening["freq"][1], *bb["freq"], *reply["reach"]])
    csv_file(dest("summary"), ["profile", "btn_open", "sb_call", "bb_fold", "bb_call", "bb_raise13", "bb_jam",
             "btn_vs13_fold", "btn_vs13_call", "btn_vs13_4bet", "btn_vs13_jam", "overlap", "vpip_dice",
             "call_dice", "raise_dice", "T8o_T9o_J9o_raise13_combos", "Q2s_to_Q5s_raise13_combos",
             "raise13_combos", "raise13_from_outside_combos", "focus_error_combos", "long_overlap",
             "long_vpip_dice", "long_call_dice", "long_raise_dice", "long_focus_error_combos",
             "bb_changed", "long_btn_open", "long_bb_fold", "long_bb_call", "long_bb_raise13", "long_bb_jam",
             "long_btn_vs13_fold", "long_btn_vs13_call", "long_btn_vs13_4bet", "long_btn_vs13_jam"], rates)
    for key in ("hands", "textures", "hand-textures", "suits", "preflop"):
        src = root / f"3bp-{key}.csv"
        _, rows = table(src)
        if key in ("hands", "preflop"):
            names = STATES if key == "hands" else study["results"]
            assert len(rows) == len(names) * len(HANDS)
            assert {(r[0], r[1]) for r in rows} == {(s, h) for s in names for h in HANDS}
        elif key == "textures":
            for state in STATES:
                series = [float(r[2]) for r in rows if r[0] == state]
                assert len(series) == 16 and abs(sum(series) - 1) < 1e-6
        copy(src, dest(key))

    comparison(dest("comparison"), dest("hands"), study["results"])
    check = {}
    for test in ("control", "repriced"):
        header, rows = table(root / f"{test}-long.csv")
        for row in rows:
            k = tuple(row[:2])
            name, hand = k
            j = HANDS.index(hand)
            opening, bb, reply = repeated[name]
            np.testing.assert_allclose(np.array(row[7:11], float), bb["mix"][:, j], rtol=0, atol=1e-8)
            row.extend([bb["ev"][1][j], bb["ev"][2][j], *reply["mix"][:, j],
                        opening["mix"][1, j], opening["ev"][1][j]])
            if k in check:
                assert check[k] == row
            check[k] = row
    assert set(check) == {(k, h) for k in study["results"] for h in HANDS}
    csv_file(dest("iterations"), [*header, "long_call_ev", "long_raise13_ev", "long_btn_fold_as_hand",
             "long_btn_call_as_hand", "long_btn_4bet_as_hand", "long_btn_jam_as_hand",
             "long_btn_open", "long_btn_open_ev"], check.values())
    print(len(rates), "strategies,", len(check), "hand-level checks,", sum(map(len, boards)), "board/range pairs")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    publish(args.root, args.out)
