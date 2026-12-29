"""Flop decisions scored one at a time in a common river-betting game.

The cheap transfer uses a ridge fit of action-value differences. Every
prediction is out of fold, with all suit variants of a rank triple together.
The full-solve comparison never uses this fit.
"""
import os
os.environ['OPENBLAS_NUM_THREADS'] = '1'
os.environ['MKL_NUM_THREADS'] = '1'

import argparse
import base64
from pathlib import Path

import numpy as np
from feedback_data import (CARDS, CLASS, HANDS, PAIRS, decision, probabilities, partitions,
                           read, reference, sample, save)

DECISIONS = ('btn', 'vs33', 'vs75', 'vs125')
# None keeps the average shallow strategy. Zero is greedy without
# training. A margin avoids breaking a mix for a negligible EV difference.
OPTIONS = (None, *((scale, margin) for margin in (0, .05) for scale in (0, .25, .5, .75, 1)))
PENALTY = .001


def nodes(s):
    result = s['street']['result']
    btn = result['nodes'][1]
    return [btn] + [result['nodes'][a['next']] for a in btn['actions'][1:]]


def combo_features(b, tags, ids, eq, role, mix, values, mass, texture, shallow_cb):
    """All inputs to the fitted policy are available without a river solve."""
    rank = 14 - PAIRS[ids] // 4
    flop = 14 - np.array([CARDS.index(c) for c in b['cards']]) // 4
    made, draw = role[ids].T
    assert max(made.max(), draw.max()) < 255
    # Equity against the original opposing SRP range, not a hindsight
    # range filtered by the river-aware opponent's flop play.
    low, high = rank[:, 1] / 14, rank[:, 0] / 14
    eq_grid = np.maximum(eq[:, None] - np.arange(.1, 1, .1), 0)
    gap = np.maximum((values - values.max(axis=1, keepdims=True)) / 5.5, -1)
    delta = np.clip(gap * 15, -1, 0)
    board = np.broadcast_to(np.r_[1., flop / 14, texture, shallow_cb], (len(ids), 23))
    roles = np.eye(len(tags['made']))[made]
    draws = np.eye(len(tags['draw']))[draw]
    return np.column_stack((board, high, low, rank[:, 0] == rank[:, 1], eq, eq_grid,
                            roles, draws, mix, gap, delta, np.sqrt(mass * len(ids)),
                            eq[:, None] * mix, eq[:, None] * gap,
                            eq[:, None] * roles, eq[:, None] * draws)).astype(np.float32)


def matrix(record, seat):
    p = record['prices'][seat]
    out = np.full(len(PAIRS), np.nan)
    out[p['combos']] = np.array(p['checkdown']) / (record['street']['pot'] * (1 - record['street']['limits']['rake']))
    return out


def extract(root, plan, tags, index, board, steps):
    t = sample(root, plan, board, 'turn', steps, 'paired')
    r = sample(root, plan, board, 'river', steps, 'audit')
    tx, rx = (z['street']['result'] for z in (t, r))
    assert tx['combos'] == rx['combos']
    role = np.frombuffer(base64.b64decode(tags['rows'][board['id']]), np.uint8).reshape(-1, 2)
    texture = np.eye(len(plan['types']))[[x['type'] for x in plan['types']].index(board['type'])]
    cb = [a['frequency'] for a in tx['nodes'][1]['actions'][1:]]
    equity = [matrix(t, s) for s in (0, 1)]
    out = []
    tn, rn = nodes(t), nodes(r)
    for j, (u, v) in enumerate(zip(tn, rn)):
        seat = int(j == 0)
        ids = np.array(tx['combos'][seat])
        assert u['actor'] == v['actor'] == seat
        assert [(a['move'], a['to']) for a in u['actions']] == [(a['move'], a['to']) for a in v['actions']]
        tm, tp, tv = decision(u, len(ids))
        rm, rp, rv = decision(v, len(ids))
        np.testing.assert_allclose(rp.sum(axis=1), 1, atol=1e-8)
        np.testing.assert_allclose(tp.sum(axis=1), 1, atol=1e-8)
        np.testing.assert_allclose([tm.sum(), rm.sum()], [u['reach'], v['reach']], atol=1e-10)
        x = combo_features(board, tags, ids, equity[seat][ids], role, tp, tv,
                           tm / tm.sum(), texture, cb)
        out.append(dict(x=x, tm=tm, tp=tp, tv=tv, rm=rm, rp=rp, rv=rv, ids=ids,
                        role=role[ids], board=np.full(len(ids), index)))
    return out


def join_rows(rows, i):
    return {key: np.concatenate([row[i][key] for row in rows]) for key in rows[0][i]}


def evaluate(p, values):
    return (p * values).sum(axis=1)


def revised(mix, t, adjustment, option):
    if option is None:
        return mix
    scale, margin = option
    q = t.copy()
    q[:, 1:] += scale * adjustment
    selected = np.eye(q.shape[1])[q.argmax(axis=1)]
    if margin:
        keep = q.max(axis=1) - evaluate(mix, q) < margin
        selected[keep] = mix[keep]
    return selected


def fit_policy(a, weights, assignment):
    """Cross-fit without using the target fold to tune the update."""
    x, t, r = (a[k] for k in ('x', 'tv', 'rv'))
    # Comparing to the same check/fold removes the irrelevant level.
    y = r - t
    y = y[:, 1:] - y[:, :1]
    board = a['board']
    fold = assignment[board]
    played = evaluate(a['tp'], r)
    w = weights[board] * a['rm']
    train_w = weights[board] * a['tm']
    prediction = np.zeros_like(a['tp'])
    fitted = np.zeros_like(y)
    choices = []
    # Form the sufficient statistics once per group, using shallow reach
    # for the fits and river-aware reach for validation of actual EV.
    moments = []
    for f in range(4):
        pick = fold == f
        z = x[pick].astype(np.float64)
        weighted = z.T * train_w[pick]
        moments.append((weighted @ z, weighted @ y[pick], train_w[pick].sum()))

    def predict(train, dest):
        xx, xy, size = map(sum, zip(*(moments[i] for i in train)))
        penalty = np.eye(xx.shape[0]) * size * PENALTY
        penalty[0, 0] = 0
        return x[dest] @ np.linalg.solve(xx + penalty, xy)

    for test in range(4):
        remaining = set(range(4)) - {test}
        validation = np.zeros(len(OPTIONS))
        for valid in remaining:
            idx = fold == valid
            adjust = predict(remaining - {valid}, idx)
            mix, shallow, deep = a['tp'][idx], t[idx], r[idx]
            for j, option in enumerate(OPTIONS):
                validation[j] += evaluate(revised(mix, shallow, adjust, option), deep) @ w[idx]
        use = int(validation.argmax())
        choices.append(OPTIONS[use])
        target = fold == test
        fitted[target] = predict(remaining, target)
        prediction[target] = revised(a['tp'][target], t[target], fitted[target], OPTIONS[use])
    np.testing.assert_allclose(prediction.sum(axis=1), 1, atol=1e-8)
    a['predicted'] = prediction
    a['extra'] = evaluate(prediction, r) - played
    a['transferTV'] = np.abs(prediction - a['rp']).sum(axis=1) / 2
    a['movement'] = np.abs(prediction - a['tp']).sum(axis=1) / 2
    a['greedy'] = r[np.arange(len(t)), t.argmax(axis=1)] - played
    a['before'] = np.mean(np.abs(y), axis=1)
    a['after'] = np.mean(np.abs(y - fitted), axis=1)
    return choices


def per_board(a, weights, n):
    """Each result is in bb per entry to the SRP, not per facing a bet."""
    def total(x):
        return np.bincount(a['board'], x, minlength=n)
    mass = a['rm']
    contribution = evaluate(a['rp'] - a['tp'], a['rv'])
    tv = np.abs(a['rp'] - a['tp']).sum(axis=1) / 2
    # Inspect the potentially fragile part depending on a nearly unused CB.
    reached = total(mass)
    rare = reached[a['board']] < .001
    best = a['rv'].max(axis=1)
    a['value'] = contribution
    a['weight'] = mass * weights[a['board']]
    out = dict(gain=total(mass * contribution), opportunity=total(mass * (best - evaluate(a['tp'], a['rv']))),
               reach=reached, tv=total(mass * tv), rare=total(mass * contribution * rare))
    for k in ('extra', 'greedy', 'before', 'after', 'transferTV', 'movement'):
        if k in a:
            out[k] = total(mass * a[k])
    # Separate the part of the improvement coming from actions that are
    # almost absent in the deeper game. Their later EV may be unstable.
    rate = np.column_stack([total(mass * p) for p in a['rp'].T])
    unused = rate[a['board']] < .001 * reached[a['board'], None]
    center = evaluate(a['rp'], a['rv'])[:, None]
    out['thin'] = total(mass * (a['tp'] * (center - a['rv']) * unused).sum(axis=1))
    return np.column_stack(list(out.values())), list(out)


def groups(a, labels, k):
    out = []
    for i, name in enumerate(labels):
        idx = a['role'][:, k] == i
        w = a['weight'][idx]
        if w.sum() <= 0:
            continue
        out.append(dict(name=name, reach=w.sum(), delta=w @ a['value'][idx] / w.sum(),
                        transferred=w @ a['extra'][idx] / w.sum(),
                        turn=(w @ a['tp'][idx] / w.sum()).tolist(),
                        river=(w @ a['rp'][idx] / w.sum()).tolist()))
    return out


def examples(a, boards):
    """Largest positive and negative changes by weighted EV contribution."""
    delta = a['extra'] * a['weight']
    rows = []
    for sign in (1, -1):
        for i in np.argsort(-sign * delta)[:4]:
            if sign * delta[i] <= 0:
                break
            cards = ''.join(CARDS[c] for c in PAIRS[a['ids'][i]])
            rows.append(dict(id=boards[a['board'][i]]['id'], hand=cards,
                             delta=a['extra'][i], weight=a['weight'][i],
                             **{k: a[k][i].tolist() for k in ('tp', 'predicted', 'rp', 'rv')}))
    return rows


def facing_raise(root, plan, flop, holding):
    """What calls the smaller raise? Condition on BB's two blockers.

    Both raise sizes face exactly the same BTN small-CB range. The hand
    affects the legal deals, not what BTN knows at its decision.
    """
    b = next(b for b in plan['boards'] if b['id'] == flop)
    record = sample(root, plan, b, 'river', b['river'][-1], 'audit')
    game = record['street']['result']
    cards = [CARDS.index(c) for c in (holding[:2], holding[2:])]
    assert (PAIRS[game['combos'][0]] == sorted(cards)).all(axis=1).any()
    ids = np.array(game['combos'][1])
    n = len(ids)
    weight = reference(root, plan)['reach'][1, CLASS[ids]]
    weight[np.isin(PAIRS[ids], cards).any(axis=1)] = 0
    cb = game['nodes'][1]
    weight *= decision(cb, n)[1][:, 1]
    weight /= weight.sum()
    raises = game['nodes'][cb['actions'][1]['next']]['actions'][2:]
    calls = []
    for action in raises:
        facing = game['nodes'][action['next']]
        assert facing['actor'] == 1 and [a['move'] for a in facing['actions']] == ['Fold', 'Call']
        calls.append(decision(facing, n)[1][:, 1])
    rows = np.column_stack([np.bincount(CLASS[ids], weight*p, minlength=169)
                            for p in (np.ones(n), *calls)])
    hands = {h: dict(mass=m, call=[x/m, y/m]) for h, (m, x, y) in zip(HANDS, rows) if m > 0}
    return dict(id=flop, holding=holding, bet=cb['actions'][1]['to'], to=[a['to'] for a in raises],
                call=rows[:, 1:].sum(axis=0).tolist(), hands=hands)


def high_precision(root, plan):
    """Change first decisions only, retaining the later 960-step EVs."""
    checked = []
    for board in plan['boards']:
        if len(board['turn']) < 3:
            continue
        ref = sample(root, plan, board, 'river', board['turn'][-1], 'audit')
        rows = []
        for steps in board['turn']:
            shorter = sample(root, plan, board, 'turn', steps, 'paired')
            longer = sample(root, plan, board, 'river', steps, 'audit')
            delta, other, own = np.zeros(4), np.zeros(4), np.zeros(4)
            for j, (x, y, z) in enumerate(zip(nodes(shorter), nodes(longer), nodes(ref))):
                n = len(ref['street']['result']['combos'][z['actor']])
                m, p, v = decision(z, n)
                delta[j] = m @ evaluate(decision(y, n)[1] - decision(x, n)[1], v)
                other[j] = m @ evaluate(p - decision(y, n)[1], v)
                mass, policy, prices = decision(y, n)
                own[j] = mass @ evaluate(policy - decision(x, n)[1], prices)
            rows.append(dict(steps=steps, delta=delta.tolist(), vsFinal=other.tolist(), same=own.tolist()))
        checked.append(dict(id=board['id'], rows=rows))
    return checked


def study(root):
    plan = read(root / 'deep.json')
    tags = read(root / 'features.json')
    assert tags['source'] == plan['source']
    boards = plan['boards']
    weights = probabilities(plan, boards)
    folds = partitions(boards, plan['types'])
    assert all(b['turn'][-1] == b['river'][-1] for b in boards)
    rows = [extract(root, plan, tags, i, b, b['turn'][-1]) for i, b in enumerate(boards)]
    summaries = {}
    for j, name in enumerate(DECISIONS):
        a = join_rows(rows, j)
        choices = fit_policy(a, weights, folds)
        table, columns = per_board(a, weights, len(boards))
        assert np.isfinite(table).all()
        means = dict(zip(columns, weights @ table))
        print(name, {k: round(v.item(), 6) for k, v in means.items()}, 'scales', choices, flush=True)
        summaries[name] = dict(columns=columns, choices=choices, boards=table.tolist(), examples=examples(a, boards),
                               made=groups(a, tags['made'], 0), draw=groups(a, tags['draw'], 1))
    raised = [facing_raise(root, plan, flop, hand) for flop, hand in
              [('f-8s5h4s', '5d4d'), ('f-qs7s7h', 'Qd7d'), ('f-qs8s4s', 'KsTs')]]
    save(root / 'flop.json', dict(source=plan['source'], ids=[b['id'] for b in boards], weight=weights.tolist(),
                                  folds=folds.tolist(), decisions=summaries, verification=high_precision(root, plan),
                                  facingRaise=raised))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    options = parser.parse_args()
    study(options.root)
