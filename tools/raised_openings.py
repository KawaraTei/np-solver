"""Trace BTN opens using the existing SRP solves and six updates (#142, #145)."""

import argparse
from pathlib import Path

import numpy as np

from feedback_data import HANDS, read
from raised_report import csv_file


def report(initial, cycle, target):
    history = read(Path("benchmarks/raised-cycle-nl50-100.json"))
    baseline = read(initial / "pf/census.scores.json")
    assert history["hands"] == HANDS and baseline["source"] == history["source"]
    rows = [[h] for h in HANDS]
    header = ["hand"]

    def opening(name, strategy, expected=None):
        root = strategy["nodes"][0]
        assert root["actor"] == "BTN" and root["id"] == "BTN.SB.BB.joint"
        fold, action = root["actions"][:2]
        assert fold["move"] == "Fold" and action["move"] == "Open" and action["to"] == 2.5
        assert not any(fold["ev"])
        if expected is not None:
            np.testing.assert_allclose(action["mix"], expected, rtol=0, atol=1e-10)
        header.extend([name + "_open", name + "_open_ev_bb"])
        for row, freq, ev in zip(rows, action["mix"], action["ev"], strict=True):
            row.extend([freq, ev])

    opening("base", baseline["profiles"]["base"])
    update, = [t for t in baseline["tests"] if t["prices"] == "updated"]
    fixed, = [s["same"]["btnOpen"] for s in update["scores"] if s["name"] == "base"]
    header.append("updated_at_base_strategy_ev_bb")
    for row, value in zip(rows, fixed, strict=True):
        row.append(value)
    previous = baseline["profiles"]["updated"]
    opening("updated", previous, history["rounds"][0]["before"]["open"])
    for step in history["rounds"]:
        name = f'r{step["index"]:02}'
        result = read(cycle / "pf" / (name + ".scores.json"))
        assert result["source"] == history["source"]
        assert result["profiles"]["before"] == previous
        previous = result["profiles"]["next"]
        opening(name, previous, step["next"]["open"])
    csv_file(target, header, rows)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("initial", type=Path)
    cli.add_argument("cycle", type=Path)
    cli.add_argument("target", type=Path)
    args = cli.parse_args()
    report(args.initial, args.cycle, args.target)
