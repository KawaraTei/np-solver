"""Audit the preflop comparison, including the two KQo constraints (#144)."""

import argparse
from pathlib import Path

import numpy as np

from feedback_data import COUNT, HANDS, read, save
from feedback_report import profile
from raised_report import csv_file, serialize
from raised_three import GROUPS, STATES

KQ = HANDS.index("KQo")


def decisions(p, reply, same, score):
    btn, sb, bb = map(profile, p["nodes"])
    assert btn["moves"][:2] == ["Fold", "Open"] and btn["to"][1] == 2.5
    np.testing.assert_allclose(btn["ev"][0], 0, rtol=0, atol=1e-10)
    np.testing.assert_allclose(btn["ev"][1], same["btnOpen"], rtol=0, atol=5.1e-6)
    assert bb["moves"] == ["Fold", "Call", "ThreeBet", "Jam"]
    assert bb["to"] == [1, 2.5, 13, 100] and np.allclose(bb["ev"][0], 0)
    response = profile(reply["node"])
    assert response["moves"] == ["Fold", "Call", "FourBet", "Jam"]
    conditional = np.array(reply["conditional"])
    payoffs = np.asarray(reply["payoffs"])
    parts = conditional * payoffs
    np.testing.assert_allclose(conditional.sum(axis=0), 1, atol=1e-10)
    np.testing.assert_allclose(payoffs[0], 4, atol=1e-10, rtol=0)
    np.testing.assert_allclose(parts.sum(axis=0), same["bbThreeBet"], atol=1e-7, rtol=0)
    for field, index in (("bbCall", 1), ("bbThreeBet", 2)):
        np.testing.assert_allclose(bb["ev"][index], same[field], atol=5.1e-6, rtol=0)
    np.testing.assert_allclose(sum(same["gain"]), p["gain"], atol=1e-9, rtol=0)
    if score:
        np.testing.assert_allclose(bb["freq"][:2], score["model"][:2], atol=1e-9)
        np.testing.assert_allclose(bb["freq"][2:].sum(), score["model"][2], atol=1e-9)
    groups = {}
    for group, hands in GROUPS.items():
        ix = [HANDS.index(h) for h in hands]
        groups[group] = bb["mix"][:, ix] @ COUNT[ix]
    return dict(bbMix=bb["mix"], bbRate=bb["freq"], bbReach=bb["reach"],
                call=same["bbCall"], raise13=same["bbThreeBet"], jam=bb["ev"][3], best13=reply["bestRaise"],
                btnOpen=btn["freq"][1], btnOpenMix=btn["mix"][1], btnOpenEv=same["btnOpen"],
                sbCall=sb["freq"][1], btnReply=response["reach"],
                btnVs13=response["mix"], conditional=conditional, called=payoffs[1], parts=parts,
                gain=p["gain"], groups=groups, scores=score["scores"] if score else None)


def evaluate(root, batch, measured):
    plan = read(root / f"{batch}.json")
    report = read(root / "pf" / f"{batch}.scores.json")
    responses = read(root / "pf" / f"{batch}.responses.json")
    assert plan["hands"] == responses["hands"] == HANDS
    assert plan["source"] == report["source"] == responses["source"]
    scores = {}
    if measured:
        observations = read(root / f"{batch}.overlap.json")
        assert observations["digest"] == plan["source"]
        scores = observations["comparison"]["BTN-BB"]
        assert scores.keys() == report["profiles"].keys()
    results, variants = {}, {}
    for test in report["tests"]:
        key = test["prices"]
        rows = {r["name"]: r for r in test["scores"]}
        anchor = key.split("_")[0]
        assert anchor in STATES
        fixed = rows[anchor]["same"]
        # Prices change at a single continuation. The direct call cannot
        # change value until the opponent or SRP itself changes.
        np.testing.assert_allclose(fixed["bbCall"], report["profiles"][anchor]["nodes"][2]
                                   ["actions"][1]["ev"], atol=5.1e-6, rtol=0)
        for name, row in rows.items():
            if key != anchor and name == anchor:
                continue
            if key in plan["threeBets"]:
                np.testing.assert_allclose(row["threeAtTest"], plan["threeBets"][key], rtol=0, atol=1e-9)
            data = decisions(report["profiles"][name], responses["replies"][name], row["same"], scores.get(name))
            data.update(anchor=anchor, prices=key, fixedRaise13=fixed["bbThreeBet"], fixedOpen=fixed["btnOpen"])
            if name in plan["bbLocks"]:
                lock = plan["bbLocks"][name]
                assert lock["hand"] == HANDS[KQ]
                column = 1 if lock["action"] == "Call" else 2
                assert data["bbMix"][column, KQ] == 1
                for field in ("models", "centers", "threeBets", "threeCenters"):
                    assert name not in plan[field]
            results[name] = data
        if key + "_call" in rows:
            a, b = (results[key + k] for k in ("_call", "_raise"))
            movement = (b["bbMix"] - a["bbMix"]) * COUNT
            np.testing.assert_array_equal(movement[:, KQ], [0, -12, 12, 0])
            movement[:, KQ] = 0
            variants[key] = dict(otherCombosMoved=np.abs(movement).sum() / 2,
                                 otherNet=movement.sum(axis=1),
                                 btnReplyChange=np.subtract(b["btnReply"], a["btnReply"]))
    assert results.keys() == report["profiles"].keys()
    return results, variants


def report(root, measured, before_only):
    results, variants = evaluate(root, "control", measured)
    if not before_only:
        after, changes = evaluate(root, "repriced", measured)
        for key in STATES:
            assert serialize(results[key]) == serialize(after[key])
        results.update(after)
        variants.update(changes)
    rows = []
    for name, d in results.items():
        print(name, "BB", d["bbRate"].round(5), "BTN vs 13", np.round(d["btnReply"], 5))
        for j, hand in enumerate(HANDS):
            rows.append([name, hand, *d["bbMix"][:, j], d["call"][j], d["raise13"][j], d["jam"][j],
                         d["best13"][j], d["fixedRaise13"][j], *d["conditional"][:, j],
                         d["called"][j], *d["btnVs13"][:, j], *d["parts"][:, j],
                         d["raise13"][j] - max(0, d["call"][j]), d["btnOpenMix"][j], d["btnOpenEv"][j],
                         d["fixedOpen"][j]])
    label = "3bp-control" if before_only else "3bp-preflop"
    save(root / (label + ".json"), serialize(dict(hands=HANDS, results=results, locks=variants)))
    csv_file(root / (label + ".csv"), [
        "profile", "hand", "fold", "call", "raise13", "jam", "call_ev", "raise13_ev", "jam_ev", "best_continuation_13_ev",
        "raise13_ev_at_fixed_anchor", "btn_fold_given_bb_hand", "btn_call_given_bb_hand",
        "btn_4bet_given_bb_hand", "btn_jam_given_bb_hand", "bb_ev_when_called", "btn_fold_as_hand",
        "btn_call_as_hand", "btn_4bet_as_hand", "btn_jam_as_hand", "btn_fold_contribution_bb",
        "btn_call_contribution_bb", "btn_4bet_contribution_bb", "btn_jam_contribution_bb",
        "raise13_minus_best_of_call_fold_bb", "btn_open", "btn_open_ev", "btn_open_ev_at_fixed_anchor"], rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--measured", action="store_true")
    parser.add_argument("--before-only", action="store_true")
    args = parser.parse_args()
    report(args.root, args.measured, args.before_only)
