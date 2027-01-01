"""Compare a CPU BoardGame reference and CUDA measurement of the same game."""

import argparse
from pathlib import Path

import numpy as np
from feedback_data import read


def compare(folder, gpu_path=None):
    cpu = read(folder / "reference.json")
    ref = cpu["result"]
    menu = "one" if len(ref["nodes"][1]["actions"]) == 2 else "three"
    if gpu_path is None:
        from raised_srp import Deal, Solver

        deal = Deal(folder)
        deal.upload()
        game = Solver(deal, menu)
        game.train(ref["iterations"])
        gpu = game.measure()
    else:
        with np.load(gpu_path) as z:
            gpu = dict(z)
    assert cpu["source"] == gpu["source"] and cpu["id"] == gpu["id"]
    assert ref["iterations"] == gpu["steps"]
    assert len(ref["nodes"][1]["actions"]) == (2 if gpu["menu"] == "one" else 4)
    for k in ("turn", "river"):
        assert cpu["horizon"][k] == {"bets": [75], "raisePot": [50], "jam": False}
    np.testing.assert_equal(gpu["late"], [[75, 50], [75, 50]])
    result = {}
    for s, name in enumerate(("BB", "BTN")):
        node = ref["nodes"][s]
        prices = cpu["prices"][s]
        active = np.flatnonzero(gpu["weights"][s])
        np.testing.assert_equal(gpu["combos"], prices["combos"])
        np.testing.assert_equal(gpu["combos"][active], ref["combos"][s])
        np.testing.assert_allclose(gpu["mass"][s], prices["mass"], rtol=0, atol=1e-9)
        np.testing.assert_allclose(gpu["passive"][s], prices["checkdown"], rtol=0, atol=1e-10)
        live = sum(np.array(a["mix"]) * a["ev"] for a in node["actions"])[: len(active)]
        err = abs(gpu["played"][s, active] - live)
        best = abs(gpu["best"][s] - prices["best"])
        ev = abs(ref["ev"][s] - gpu["ev"][s])
        gain = abs(ref["gain"][s] - gpu["gain"][s])
        result[name] = {
            "ev": ev,
            "gain": gain,
            "liveMean": err.mean(),
            "liveMax": err.max(),
            "bestMean": best.mean(),
            "bestMax": best.max(),
        }
        # At one iteration all actions have positive uniform probability.
        # In long runs the two precisions can break near ties differently.
        if ref["iterations"] == 1:
            assert max(result[name].values()) < 0.0001
        else:
            assert max(ev, gain, err.mean(), best.mean()) < 0.005
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cpu", type=Path, help="raised-input output directory")
    parser.add_argument("gpu", nargs="?", type=Path, help="Use an existing GPU measurement")
    args = parser.parse_args()
    for seat, errors in compare(args.cpu, args.gpu).items():
        print(seat, *(f"{key}={v:.9f}" for key, v in errors.items()))
