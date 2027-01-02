"""Heads-up SRP and 3-bet games. One GPU, exact ordered public draws.

The CPU exports the game, ranks and ranges. Python traverses the small flop,
and CUDA visits all turn and river histories on each player traversal.
Run with one BLAS thread. No pre-existing turn or river strategy is used.
"""

from pathlib import Path

import cupy as cp
import numpy as np
from feedback_data import CARDS, PAIRS, read

N, D = 1176, 49 * 48
# The wider LJ range leaves up to 653 live BB combos on the pilot and 688
# on the full flop inventory. Round capacity up to a whole warp. Actual
# launches still use the smallest legal block for the current board.
MAX_WIDTH = 22 * 32
PROGRAM = cp.RawModule(code=Path(__file__).with_suffix(".cu").read_text(encoding="utf-8"),
                       options=(f"-DNP_RANGE_WIDTH={MAX_WIDTH}",))
SCORES, REACH, TURN, RIVER = [PROGRAM.get_function(k) for k in ("scores", "reach", "turn", "river")]


def prize(info, matched):
    pot = info["pot"] + 2 * matched
    return pot - min(info["cap"], pot * info["rake"])


def late(info, rounds):
    """Consume the exact chip amounts of the two opening directions."""
    rows = []
    start = 0
    for g in rounds:
        nodes = g["nodes"]
        opens = [n["edges"][1] for n in nodes[:2]]
        faced = [nodes[e["child"]]["edges"] for e in opens]
        assert [n["actor"] for n in nodes[:2]] == [0, 1]
        assert all(len(n["edges"]) == 2 for n in nodes[:2])
        assert [a["to"] for a in faced[0]] == [a["to"] for a in faced[1]]
        bet = opens[0]["to"]
        assert bet == opens[1]["to"]
        can = len(faced[0]) == 3
        raised = faced[0][-1]["to"]
        if can:
            assert all(
                [x["move"] for x in nodes[e[-1]["child"]]["edges"]] == ["Fold", "Call"] for e in faced
            )
        else:
            assert g["spent"] + bet == round(100 * info["stack"])
        count = len(g["matched"])
        assert g["matched"] == [0] + {1: [], 3: [bet], 5: [bet, raised]}[count] * 2
        costs = [(g["spent"] + x) / 100 for x in (0, bet, raised)]
        rows.append((*costs, *(prize(info, x) for x in costs), can, start, count))
        start += count
    return cp.asarray(np.array(rows, dtype=",".join(["f4"] * 6 + ["i4"] * 3)).view("u1"))


def rank_table(folder):
    # Reconstitute both orders without sharing their strategies.
    a, b = np.triu_indices(49, 1)
    keys = np.zeros((49, 49), dtype=int)
    keys[a, b] = keys[b, a] = np.arange(len(a))
    ranks = np.fromfile(folder / "ranks.bin", "<i4").reshape(len(a), N)
    return ranks[keys[~np.eye(49, dtype=bool)]]


class Deal:
    """Tables indexed by *all* hero hands, even when trained out of range."""

    def __init__(self, folder):
        self.info = info = read(folder / "game.json")
        self.combos = np.array(info["combos"])
        board = [CARDS.index(c) for c in info["board"]]
        np.testing.assert_array_equal(self.combos, np.flatnonzero(~np.isin(PAIRS, board).any(axis=1)))
        self.loc = [np.searchsorted(self.combos, s["ids"]) for s in info["seats"]]
        self.weights = [np.array(s["weights"]) for s in info["seats"]]
        self.width = [len(w) for w in self.weights]
        self.block = (max(224, (max(self.width) + 31) // 32 * 32),)
        if self.block[0] > MAX_WIDTH:
            raise ValueError(f"{info['id']} needs {max(self.width)} combos, limit {MAX_WIDTH}")
        # Prepare the next flop on the CPU while the GPU solves this one.
        self.ranks = ranks = rank_table(folder)
        masks = (np.uint64(1) << PAIRS[self.combos].astype("u8")).sum(axis=1)
        self.pending = []
        for s in (0, 1):
            o = 1 - s
            ix = self.loc[o]
            values = ranks[:, ix].copy()
            order = np.argsort(values, axis=1, kind="stable").astype("i2")
            sorted_ranks = np.take_along_axis(values, order, axis=1)
            bounds = np.empty((D, N, 2), dtype="u2")
            for d in range(D):
                for j, side in enumerate(("left", "right")):
                    bounds[d, :, j] = np.searchsorted(sorted_ranks[d], ranks[d], side=side)
            overlap = (masks[:, None] & masks[ix]) != 0
            conflicts = np.full((overlap.sum(axis=1).max() + 1, N), -1, dtype="i2")
            for i, row in enumerate(overlap):
                js = np.flatnonzero(row)
                conflicts[: len(js), i] = js
            self.pending.append((overlap, order, bounds, conflicts))

    def upload(self):
        """Only the main thread touches the CUDA context."""
        self.full = cp.asarray(np.arange(N, dtype=np.int16))
        self.index = [cp.asarray(x.astype("i2")) for x in self.loc]
        self.rank = cp.asarray(self.ranks)
        self.tables, self.allowed, self.passive, self.mass = [], [], [], []
        self.all_in = []
        for s, (overlap, order, bounds, conflicts) in enumerate(self.pending):
            o = 1 - s
            m = self.width[o]
            scores = cp.empty((49, m, N), dtype="i1")
            legal = cp.asarray(np.ascontiguousarray(~overlap.T, dtype="u1"))
            SCORES(
                ((N + 127) // 128, m, 49), (128,), (self.rank, self.index[o], legal, scores, np.int32(m))
            )
            self.tables.append((cp.asarray(order), cp.asarray(bounds), cp.asarray(conflicts), scores))
            raw = scores.get()
            np.testing.assert_array_equal((raw != -127).sum(axis=0), (~overlap.T) * 45)
            raw[raw == -127] = 0
            self.allowed.append((~overlap).astype("f8"))
            w = self.weights[o]
            mass = self.allowed[s] @ w
            self.mass.append(mass)
            # Called flop jams have no turn strategy. Retain each matchup's
            # net showdown payout, since the caller's range evolves in CFR.
            signed = raw.sum(axis=0, dtype="i4").T / (45 * 44)
            adv = signed @ w
            if len(self.info["one"]["nodes"][0]["edges"]) > 1:
                paid = self.info["stack"]
                net = 0.5 * prize(self.info, paid) * (self.allowed[s] + signed) - paid * self.allowed[s]
                self.all_in.append((net[self.loc[s]], net))
            self.passive.append(0.5 * prize(self.info, 0) * (1 + adv / mass))
        joint = [self.mass[s][self.loc[s]] @ self.weights[s] for s in (0, 1)]
        np.testing.assert_allclose(*joint, rtol=1e-12)
        self.joint = joint[0]
        del self.ranks, self.pending


class Node:
    def __init__(self, node, deal):
        self.actor, self.edges = node["actor"], node["edges"]
        shape = (len(self.edges), deal.width[self.actor])
        self.r = np.zeros(shape)
        self.avg = np.zeros(shape)

    def play(self, step):
        pos = np.maximum(self.r, 0)
        if step <= 0:
            pos = np.where(self.avg.sum(axis=0) > 0, self.avg, pos)
        z = pos.sum(axis=0)
        self.mix = np.divide(pos, z, out=np.full_like(pos, 1 / len(pos)), where=z > 0)
        return self.mix

    def choose(self, values, step, disc):
        if step < 0:
            return values.max(axis=0)
        v = (values * self.mix).sum(axis=0)
        if step > 0 and len(self.edges) > 1:
            self.avg += step**2 * self.own * self.mix
            delta = values - v
            delta[np.abs(delta) <= 1e-12 * np.maximum(1, np.abs(v))] = 0
            self.r += delta
            self.r *= np.where(self.r > 0, disc, 0.5)
        return v


class Solver:
    def __init__(self, deal, menu):
        self.deal, self.menu = deal, menu
        tree = deal.info[menu]
        self.flop = [Node(x, deal) for x in tree["nodes"]]
        turns = tree["next"]
        rivers = [r for t in turns for r in t["next"]]
        assert all(len(t["matched"]) in (1, 3, 5) for t in turns)
        self.F, self.R = len(turns), len(rivers)
        self.turns, self.rivers = late(deal.info, turns), late(deal.info, rivers)
        self.turn, self.river, self.enter, self.draw = [], [], [], []
        self.iterations = 0
        for n in deal.width:
            self.enter.append(cp.empty((self.F, n), "f4"))
            self.draw.append(cp.empty((self.R, 49, n), "f4"))
            self.turn.append(cp.zeros((self.F * 49, 14, n), "f4"))
            self.river.append(cp.zeros((self.R * D, 14, n), "f4"))
        self.out = cp.empty(self.R * D * N, "f4")
        self.usage = cp.empty((self.R * D + self.F * 49, 2), "f4")
        self.sums = np.zeros((2, 2, 2))

    def visit(self, hero, step):
        # 1. Determine both reaches. Best response never reads hero policy.
        d = self.deal
        o = 1 - hero
        n, m = N if step < 0 else d.width[hero], d.width[o]
        index = d.full if step < 0 else d.index[hero]
        allow = d.allowed[hero]
        if step >= 0:
            allow = allow[d.loc[hero]]
        power = step**1.5 if step > 0 else 0
        disc = power / (power + 1)
        paths = [np.empty((self.F, w), "f4") for w in d.width]
        nodes = self.flop
        nodes[0].start = d.weights
        for node in nodes:
            s = node.actor
            node.own = node.start[s]
            p = node.play(step)
            node.terminal = {}
            for j, e in enumerate(node.edges):
                new = node.start.copy()
                new[s] = node.own * p[j]
                if e["child"] is not None:
                    nodes[e["child"]].start = new
                elif e["advance"] is not None:
                    for i in (0, 1):
                        paths[i][e["advance"]] = new[i]
                elif e["move"] == "Call":
                    assert e["to"] == round(d.info["stack"] * 100)
                    node.terminal[j] = d.all_in[hero][step < 0] @ new[o]
                else:
                    assert e["move"] == "Fold"
                    paid = e["to"] / 100
                    payoff = -paid if s == hero else prize(d.info, paid) - paid
                    node.terminal[j] = payoff * (allow @ new[o]) if payoff else np.zeros(n)
        # 2. Solve every later history before backing up the flop.
        for s in (hero, o):
            if s == hero and step < 0:
                continue
            self.enter[s].set(paths[s])
            REACH(
                (self.F * 49,),
                d.block,
                (
                    self.turns,
                    self.enter[s],
                    self.turn[s],
                    self.draw[s],
                    np.int32(s),
                    np.int32(d.width[s]),
                    np.int32(step),
                ),
            )
        order, bounds, conflicts, scores = d.tables[hero]
        counts = (np.int32(hero), np.int32(n), np.int32(m), np.int32(step), np.float32(disc))
        if step == 0:
            self.usage.fill(0)
        RIVER(
            (self.R * D,),
            d.block,
            (
                self.rivers,
                d.rank,
                index,
                d.index[o],
                order,
                bounds,
                conflicts,
                self.draw[hero],
                self.draw[o],
                self.river[hero],
                self.river[o],
                self.out,
                *counts,
                self.usage,
            ),
        )
        result = cp.empty((self.F, 49, n), "f4")
        TURN(
            (self.F * 49,),
            d.block,
            (
                self.turns,
                scores,
                index,
                self.enter[hero],
                self.enter[o],
                self.turn[hero],
                self.turn[o],
                self.out,
                result,
                *counts,
                self.usage[self.R * D :],
            ),
        )
        values = result.get().sum(axis=1, dtype="f8") / 45
        if step == 0:
            u = self.usage.get()
            self.sums[hero, 0] = u[self.R * D :].sum(axis=0, dtype="f8") / (d.joint * 45)
            self.sums[hero, 1] = u[: self.R * D].sum(axis=0, dtype="f8") / (d.joint * 45 * 44)
        for node in reversed(nodes):
            a = np.array(
                [
                    nodes[e["child"]].value
                    if e["child"] is not None
                    else values[e["advance"]]
                    if e["advance"] is not None
                    else node.terminal[j]
                    for j, e in enumerate(node.edges)
                ]
            )
            node.value = node.choose(a, step, disc) if node.actor == hero else a.sum(axis=0)
        return nodes[0].value

    def train(self, target):
        if target <= self.iterations:
            raise ValueError("Expected increasing iteration counts")
        for step in range(self.iterations + 1, target + 1):
            self.visit(0, step)
            self.visit(1, step)
            self.iterations = step

    def flop_strategy(self):
        """Compact on-range flop policies after measure(), in CPU graph order."""
        import json

        graph = self.deal.info[self.menu]["nodes"]
        result = {"flopTree": json.dumps(graph, separators=(",", ":"))}
        for s, name in enumerate(("bbMix", "btnMix")):
            rows = []
            for node in self.flop:
                if node.actor != s:
                    continue
                np.testing.assert_allclose(node.mix.sum(axis=0), 1, rtol=0, atol=1e-10)
                rows.append(node.mix)
            result[name] = np.vstack(rows).astype("f4")
        return result

    def measure(self):
        d = self.deal
        best = np.array([self.visit(s, -1) / d.mass[s] for s in (0, 1)])
        played = best.copy()
        ev, gain = [], []
        for s in (0, 1):
            ids = d.loc[s]
            played[s, ids] = self.visit(s, 0) / d.mass[s][ids]
            weights = d.mass[s][ids] * d.weights[s] / d.joint
            ev.append(played[s, ids] @ weights)
            gain.append((best[s, ids] - played[s, ids]) @ weights)
        if (
            not np.isfinite(played).all()
            or not np.isfinite(best).all()
            or (best - played).min() < -1e-4
            or not d.info["pot"] - d.info["cap"] - 1e-4 <= sum(ev) <= d.info["pot"]
        ):
            raise ValueError(f"Invalid EVs {ev} {gain} {(best - played).min()}")
        mass = np.array(d.mass)
        weight = np.zeros_like(mass)
        for s in (0, 1):
            weight[s, d.loc[s]] = d.weights[s]
        aggressor = self.flop[0] if len(self.flop[0].edges) > 1 else self.flop[1]
        s = aggressor.actor
        cb = aggressor.mix @ (weight[s] * mass[s])[d.loc[s]] / d.joint
        late = np.array(
            [d.info["horizon"][k]["bets"] + d.info["horizon"][k]["raisePot"] for k in ("turn", "river")]
        )
        return {
            "steps": self.iterations,
            "ev": np.array(ev),
            "gain": np.array(gain),
            "cb": cb,
            "cbSeat": s,
            "pot": d.info["pot"],
            "usage": self.sums.copy(),
            "late": late,
            "combos": d.combos,
            "weights": weight,
            "mass": mass,
            "played": played,
            "best": best,
            "passive": np.array(d.passive),
            "id": d.info["id"],
            "source": d.info["source"],
            "menu": self.menu,
        }
