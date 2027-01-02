"""Compare a CPU BoardGame reference and CUDA measurement of the same game."""

import argparse
from pathlib import Path

import numpy as np
from feedback_data import read


def import_policy(game, path):
    """Load CPU averages without updating either player's strategy on the GPU."""
    import cupy as cp

    tree = game.deal.info[game.menu]
    widths = game.deal.width
    with path.open("rb") as stream:
        def read_rows(count, graph):
            n = sum(len(node["edges"]) * widths[node["actor"]] for node in graph["nodes"])
            data = np.fromfile(stream, "<f8", count=count * n).reshape(count, n)
            offset = 0
            for node in graph["nodes"]:
                actions, width = len(node["edges"]), widths[node["actor"]]
                end = offset + actions * width
                mix = data[:, offset:end].reshape(count, actions, width)
                if np.any(mix < 0) or not np.allclose(mix.sum(axis=1), 1, rtol=0, atol=1e-9):
                    raise ValueError("Invalid average policy")
                yield node, mix
                offset = end

        def street(graph, count, index, buffers):
            # CPU exports the check branch first. CUDA has separate rows
            # for opening, facing a bet, and responding to a raise.
            for node, mix in read_rows(count, graph):
                row = 0 if node["facing"] == 0 else 2 if node["paid"] == 0 else 5
                target = buffers[node["actor"]]
                target[index * count:(index + 1) * count, 7+row:7+row+mix.shape[1], :] = cp.asarray(mix, "f4")

        for node, (_, mix) in zip(game.flop, read_rows(1, tree), strict=True):
            node.avg[:] = mix[0]
        r = 0
        for t, turn in enumerate(tree["next"]):
            street(turn, 49, t, game.turn)
            for river in turn["next"]:
                street(river, 49 * 48, r, game.river)
                r += 1
        if r != game.R or stream.read(1):
            raise ValueError("Policy layout mismatch")


def compare(folder, gpu_path=None, *, fixed=False, ip="BTN"):
    cpu = read(folder / "reference.json")
    ref = cpu["result"]
    menu = "one" if len(ref["nodes"][1]["actions"]) == 2 else "three"
    if gpu_path is None:
        from raised_srp import Deal, Solver

        deal = Deal(folder)
        deal.upload()
        game = Solver(deal, menu)
        if fixed:
            import_policy(game, folder / "policy.bin")
            game.iterations = ref["iterations"]
        else:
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
    for s, name in enumerate(("BB", ip)):
        prices = cpu["prices"][s]
        active = np.flatnonzero(gpu["weights"][s])
        np.testing.assert_equal(gpu["combos"], prices["combos"])
        np.testing.assert_equal(gpu["combos"][active], ref["combos"][s])
        np.testing.assert_allclose(gpu["mass"][s], prices["mass"], rtol=0, atol=1e-9)
        np.testing.assert_allclose(gpu["passive"][s], prices["checkdown"], rtol=0, atol=1e-10)
        # IP may face a check or any of BB's bets. Weight those distinct
        # information sets by compatible opponent mass for each hand.
        root = ref["nodes"][0]
        first = [root] if s == 0 else [ref["nodes"][a["next"]] for a in root["actions"]]
        mass = np.asarray(prices["mass"])[active] * gpu["weights"][s, active]
        mass /= mass.sum()  # BoardDecision.Mass includes own reach and divides by the joint deal mass.
        np.testing.assert_allclose(sum(np.array(n["mass"]) for n in first)[: len(active)], mass)
        live = sum(np.array(n["mass"]) * sum(np.array(a["mix"]) * a["ev"] for a in n["actions"])
                   for n in first)[: len(active)] / mass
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
        if ref["iterations"] == 1 or fixed:
            assert max(result[name].values()) < 0.0001, result
        else:
            assert max(ev, gain, err.mean(), best.mean()) < 0.005, result
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cpu", type=Path, help="raised-input output directory")
    parser.add_argument("gpu", nargs="?", type=Path, help="Use an existing GPU measurement")
    parser.add_argument("--fixed", action="store_true", help="Evaluate the exported CPU policy on GPU")
    args = parser.parse_args()
    if args.gpu and args.fixed:
        parser.error("--fixed requires a fresh GPU evaluation")
    for seat, errors in compare(args.cpu, args.gpu, fixed=args.fixed).items():
        print(seat, *(f"{key}={v:.9f}" for key, v in errors.items()))
