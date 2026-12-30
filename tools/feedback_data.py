"""Compress the board experiments into exact per-class masses and values.

Run with python -X utf8. Only local files are read. BB, BTN is the seat order
throughout, except in the three-seat preflop profiles (BTN, SB, BB).
"""
from __future__ import annotations
import argparse
import csv
import gzip
import hashlib
import itertools
import json
from pathlib import Path

import numpy as np

RANKS = "AKQJT98765432"
CARDS = [rank + suit for rank in RANKS for suit in "shdc"]
PAIRS = np.asarray(list(itertools.combinations(range(52), 2)))
A, B = PAIRS.T
ROWS, COLS = A // 4, B // 4
CLASS = np.where(A % 4 == B % 4, ROWS * 13 + COLS, COLS * 13 + ROWS)
COUNT = np.bincount(CLASS)
HANDS = [x + y if i == j else x + y + 's' if i < j else y + x + 'o'
         for i, x in enumerate(RANKS) for j, y in enumerate(RANKS)]
PARTIAL = {'quarter': .25, 'half': .5}


def read(path):
    return json.loads(path.read_bytes())


def save(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n',
                    encoding='utf-8')


def sample(root, plan, board, mode, steps, group='main', lock=None):
    folder = root / group / board['id'] / 'sizes'
    path = (folder / ('lock-' + lock) if lock else folder) / f'{mode}-{steps}.json.gz'
    with gzip.open(path, 'rb') as f:
        record = json.load(f)
    street = record['street']
    result = street['result']
    settings = street['limits']
    assert record['version'] == 2 and street['source'] == plan['source']
    assert street['board'] == board['cards'] and result['iterations'] == steps
    assert (street['pot'], street['stack'], settings['rake'], settings['cap']) == (5.5, 97.5, .05, 4)
    assert settings['cutoff'] == plan['cutoff']
    assert settings['menu'] == dict(bets=[], raisePot=plan['menu']['raisePot'], jam=False,
                                    flop=dict(lead=[], cbet=plan['menu']['bets'], jam=False))
    later = dict(bets=[plan['menu']['bets'][1]], raisePot=[], jam=False)
    assert record['horizon'] == dict(turn=later, river=later if mode == 'river' else None)
    return record


def distribution(node):
    freq = [a['frequency'] for a in node['actions']]
    assert np.isclose(sum(freq), 1, atol=1e-9)
    return np.array(freq)


def decision(node, n):
    # The solver aligns scratch buffers to a multiple of eight.
    arrays = [np.array([a[key][:n] for a in node['actions']]).T for key in ('mix', 'ev')]
    return np.array(node['mass'][:n]), *arrays


def hand_values(record, board, reach, *, bb_bets=False):
    result = record['street']['result']
    nodes = result['nodes']
    # [class mass, contribution above checkdown, checkdown, best response gain]
    hand = np.zeros((2, 4, 169))
    for s in (0, 1):
        p = record['prices'][s]
        ids = np.asarray(p['combos'])
        blocked = [CARDS.index(c) for c in board['cards']]
        assert np.array_equal(ids, np.flatnonzero(~np.isin(PAIRS, blocked).any(axis=1)))
        mass = np.array(p['mass'])
        passive = np.array(p['checkdown'])
        best = np.array(p['best'])
        played = best.copy()
        rows = result['combos'][s]
        loc = np.flatnonzero(reach[s, CLASS[ids]])
        assert np.array_equal(ids[loc], rows)
        if bb_bets and s == 1:
            # BTN acts after every possible BB open action. The distribution
            # of those actions varies with BTN's cards, even before BTN acts.
            value = np.zeros(len(rows))
            prob = np.zeros(len(rows))
            for a in nodes[0]['actions']:
                n = nodes[a['next']]
                assert n['actor'] == 1 and n['paid'] == 0
                m, mix, ev = decision(n, len(rows))
                prob += m
                value += m * (mix * ev).sum(axis=1)
            expected = mass[loc] * reach[s, CLASS[ids[loc]]]
            np.testing.assert_allclose(prob, expected / expected.sum(), atol=1e-10)
            played[loc] = value / prob
        else:
            m, mix, ev = decision(nodes[s], len(rows))
            assert np.isclose(m.sum(), 1)
            played[loc] = (mix * ev).sum(axis=1)
        # Active hands use the averaged policy. Only deviations with zero
        # prior reach use a unilateral best response against that opponent.
        assert np.min(best - played) > -1e-7
        for j, x in enumerate((np.ones_like(mass), played - passive, passive, best - played)):
            hand[s, j] = np.bincount(CLASS[ids], x * mass * board['count'], minlength=169)
        active = hand[s] @ reach[s]
        np.testing.assert_allclose([(active[1] + active[2]) / active[0], active[3] / active[0]],
                                   [result['ev'][s], result['gain'][s]], atol=1e-8, rtol=0)
    joint = np.sum(hand[:, 0] * reach, axis=1)
    np.testing.assert_allclose(joint[0], joint[1], rtol=1e-10)
    return hand, joint[0]


def compress(record, board, reach):
    result = record['street']['result']
    nodes = result['nodes']
    hand, mass = hand_values(record, board, reach)
    btn = distribution(nodes[1])
    replies = np.array([distribution(nodes[a['next']]) for a in nodes[1]['actions'][1:]])
    assert btn.shape == (4,) and replies.shape == (3, 4)
    row = dict(hands=hand, mass=mass, btn=btn, replies=replies, ev=result['ev'],
               gain=result['gain'], seconds=record['seconds'], steps=result['iterations'])
    if 'audit' in record:
        audit = record['audit']
        assert min(audit['combinedGain']) >= -1e-8
        assert 5.5 - 4 - 1e-8 <= sum(audit['combinedEv']) <= 5.5 + 1e-8
        # The C# implementation, like the price arrays, is in BB/BTN
        # order. Only the display summary will reverse these columns.
        row.update(audit)
    return row


def partitions(boards, types):
    """Spread ranks across four folds, always keeping suit variants together."""
    rank = lambda b: ''.join(c[0] for c in b['cards'])
    index = [t['type'] for t in types]
    keys = sorted(set(map(rank, boards)))
    groups = np.array([[sum(rank(b) == key and b['type'] == t for b in boards)
                        for t in index] for key in keys])
    # Balance samples, not any observed policy or EV. An exhaustive search
    # over the small set of swap moves avoids a random train/test choice.
    def cost(counts):
        return (counts ** 2).sum() + .2 * (counts.sum(axis=1) ** 2).sum()
    weights = np.zeros((4, len(index)), dtype=int)
    folds = np.zeros(len(keys), dtype=int)
    for i in np.argsort(-(groups ** 2).sum(axis=1), kind='stable'):
        f = min(range(4), key=lambda j: groups[i] @ weights[j] + .2 * groups[i].sum() * weights[j].sum())
        weights[f] += groups[i]
        folds[i] = f
    for _ in range(8):
        changed = False
        for i, j in itertools.combinations(range(len(keys)), 2):
            x, y = folds[i], folds[j]
            if x == y:
                continue
            delta = groups[j] - groups[i]
            current = weights[[x, y]]
            new = current + np.array([delta, -delta])
            if cost(new) < cost(current) - .01:
                weights[[x, y]] = new
                folds[i], folds[j] = y, x
                changed = True
        if not changed:
            break
    assert weights.min() > 0
    return np.array([folds[keys.index(rank(b))] for b in boards])


def package(root, plan, boards, reach, mode, group, steps, tag):
    rows = []
    for i, b in enumerate(boards):
        current = sample(root, plan, b, mode, steps(i), group)
        rows.append(compress(current, b, reach))
        if (i + 1) % 250 == 0:
            print(tag, i + 1, flush=True)
    values = {k: np.array([r[k] for r in rows]) for k in rows[0]}
    values['ids'] = np.array([b['id'] for b in boards])
    values['source'] = np.array(plan['source'])
    assert all(np.isfinite(v).all() for v in values.values() if v.dtype.kind in 'fi')
    np.savez_compressed(root / (tag + '.npz'), **values)
    return values


def load(root, plan, boards, name):
    with np.load(root / (name + '.npz')) as archive:
        result = dict(archive)
    assert result['source'] == plan['source']
    assert result['ids'].tolist() == [b['id'] for b in boards]
    return result


def reference(root, plan):
    ref = read(root / 'pf' / 'reference.json')
    assert ref['hands'] == HANDS and ref['source'] == plan['source']
    return {k: np.array(v) for k, v in ref['reference'].items()}


def legal_mass(reach):
    # Each legal pair of pocket combinations sees C(48,3) flops.
    mass = []
    for i in range(2):
        opp = reach[1 - i, CLASS]
        by_card = np.bincount(A, opp, minlength=52) + np.bincount(B, opp, minlength=52)
        deals = np.bincount(CLASS, opp.sum() - by_card[A] - by_card[B] + opp)
        mass.append(deals * 17296)
    return np.array(mass)


def census(root, plan, boards, ref):
    data = package(root, plan, boards, ref['reach'], 'turn', 'main', lambda _: 240, 'census')
    h = data['hands'].sum(axis=0)
    # Integrating checkdown must recover hu.win independently of betting.
    np.testing.assert_allclose(h[:, 0], legal_mass(ref['reach']), rtol=1e-10)
    error = np.abs(h[:, 2] / h[:, 0] - ref['checkdown']).max()
    assert error < 1e-8, error
    print('Max showdown price error, bb', error)
    # A compact table for exploring every flop, independent of the subset
    # sampled for the more expensive paired comparison.
    with (root / 'census.csv').open('w', encoding='utf-8-sig', newline='') as file:
        writer = csv.writer(file, lineterminator='\n')
        writer.writerow(['フロップ', '類型', '同型数', '出現確率', 'BTN Check', 'BTN B33', 'BTN B75', 'BTN B125',
                         *(f'BB vs {size} {move}' for size in (33, 75, 125)
                           for move in ('Fold', 'Call', 'R50', 'R100')),
                         'BTN EV (bb)', 'BB EV (bb)', '両者の改善余地 (bb)'])
        for i, board in enumerate(boards):
            values = np.r_[data['btn'][i], data['replies'][i].ravel(),
                           data['ev'][i, ::-1], data['gain'][i].sum()]
            writer.writerow([''.join(board['cards']), board['type'], board['count'],
                             f"{board['mass']:.12f}", *[f'{x:.8f}' for x in values]])
    return data


def read_census(root, plan):
    return load(root, plan, plan['boards'], 'census')


def expansion(plan, selected, subset):
    """Inverse sampling fractions per stratum, applied to legal deals.

    A particular pocket pair may be impossible on the only trips board
    in a test fold. That contribution is zero. Always divide by the exact
    census mass, not a noisy sample count that can itself be zero.
    """
    types = np.array([b['type'] for b in selected])
    out = np.zeros(len(selected))
    for t in plan['types']:
        idx = subset & (types == t['type'])
        if not idx.any():
            raise ValueError(f"Empty cell in {t['type']}")
        out[idx] = t['orbits'] / idx.sum()
    return out


def probabilities(plan, boards):
    """Use the exact total probability of every texture, even after rounding the allocation."""
    mass = np.array([b['mass'] for b in boards])
    for cell in plan['types']:
        match = [b['type'] == cell['type'] for b in boards]
        if not any(match):
            raise ValueError(f"Missing texture {cell['type']}")
        mass[match] *= cell['mass'] / mass[match].sum()
    assert np.isclose(mass.sum(), 1)
    return mass


def model_plan(root, plan, deep, full):
    boards = deep['boards']
    shallow = load(root, plan, boards, 'matched')
    river = load(root, plan, boards, 'river')
    slots = {b['id']: i for i, b in enumerate(plan['boards'])}
    small = full['hands'][[slots[b['id']] for b in boards]]
    for data in (shallow, river):
        np.testing.assert_allclose(small[:, :, [0, 2]], data['hands'][:, :, [0, 2]], rtol=1e-10)
    assert np.array_equal(shallow['steps'], river['steps'])
    buckets = read(root / 'pf' / 'buckets.json')
    assert buckets['source'] == plan['source'] and buckets['hands'] == HANDS
    # The complete census is a control variate. Only the change induced
    # by deeper play on each board needs to be estimated from the sample.
    folds = partitions(boards, plan['types'])
    total = full['hands'].sum(axis=0)
    simple = total[:, 1] / total[:, 0]

    def corrected(data, mask):
        change = data['hands'][:, :, 1] - small[:, :, 1]
        return simple + np.einsum('i,ish->sh', expansion(plan, boards, mask), change) / total[:, 0]

    all_boards = np.ones(len(boards), dtype=bool)
    ref = reference(root, plan)
    active = ref['reach'] > 0
    # Hands outside the original SRP are priced as unilateral deviations.
    # Switch their prices separately to isolate a possible source of bias.
    # Since their original mass is zero, both switches preserve aggregate
    # consistency between BB and BTN conditional means.
    def restrict(target, mask):
        return np.where(mask, target, ref['adjustment']).tolist()
    def shrink(target, scale):
        return (ref['adjustment'] + scale * (np.asarray(target) - ref['adjustment'])).tolist()
    expanded = corrected(river, all_boards)
    models = dict(bucket=buckets['buckets']['adjustment'], census=simple.tolist(),
                  turn=corrected(shallow, all_boards).tolist(),
                  integrated=expanded.tolist(), inside=restrict(expanded, active),
                  outside=restrict(expanded, ~active))
    for name, scale in PARTIAL.items():
        models[name] = shrink(expanded, scale)
    tests = []
    for i in range(4):
        fit, test = 'fit' + str(i), 'hold' + str(i)
        models[fit] = corrected(river, folds != i).tolist()
        models[test] = corrected(river, folds == i).tolist()
        models[fit + 'Inside'] = restrict(models[fit], active)
        for name, scale in PARTIAL.items():
            models[fit + name.title()] = shrink(models[fit], scale)
        tests.append(dict(prices=test, profiles=['base', 'bucket', 'census', fit, fit + 'Inside',
                                                  *(fit + name.title() for name in PARTIAL)]))
    # These two comparisons are descriptive only. They use all labels.
    tests.append(dict(prices='integrated', profiles=['base', 'bucket', 'census', 'turn', 'integrated',
                                                    'inside', 'outside', *PARTIAL]))
    tests.append(dict(prices='base', profiles=['base', 'integrated']))
    # Hold the old policies fixed while varying the amount of EV feedback.
    for name in PARTIAL:
        tests.append(dict(prices=name, profiles=['base']))
    save(root / 'models.json', dict(source=plan['source'], hands=HANDS, models=models, tests=tests))
    print('Independent evaluation folds', np.bincount(folds), 'deep / census RMSE by seat',
          np.mean((np.array(models['integrated']) - simple) ** 2, axis=1) ** .5)


def main():
    cmd = argparse.ArgumentParser(description=__doc__)
    cmd.add_argument('root', type=Path)
    cmd.add_argument('step', choices=['folds', 'preview', 'census', 'matched', 'river', 'models'])
    cmd.add_argument('--limit', type=int, default=8)
    cmd.add_argument('--library', type=Path, default=Path('library'))
    args = cmd.parse_args()
    root = args.root
    plan, deep = read(root / 'plan.json'), read(root / 'deep.json')
    assert plan['source'] == deep['source']
    boards = deep['boards']
    if args.step == 'folds':
        folds = partitions(boards, plan['types'])
        print('Folds', np.bincount(folds))
        for t in plan['types']:
            print(t['type'], np.bincount(folds[[b['type'] == t['type'] for b in boards]]))
        return
    if args.step == 'preview':
        # Smoke check while the independent preflop replay is still running.
        path = args.library / 'data'
        index = read(path / 'index.json')
        entry = next(e for e in index['entries'] if e['digest'] == plan['source'])
        raw = (path / entry['file']).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == plan['source'] and index['hands'] == HANDS
        profile = {n['id']: n for n in json.loads(raw)['nodes']}
        opener = profile[plan['opening']]
        bb = profile[plan['opening'] + '-o-f']
        reach = np.array([bb['actions'][1]['mix'], opener['actions'][1]['mix']])
        reach[reach < plan['cutoff'] * reach.max(axis=1, keepdims=True)] = 0
        data = package(root, plan, plan['boards'][:args.limit], reach, 'turn', 'main', lambda _: 240, 'preview')
        print('Preview only', len(data['mass']), 'CB mean', 1 - data['btn'][:, 0].mean())
        return
    ref = reference(root, plan)
    if args.step == 'census':
        census(root, plan, plan['boards'], ref)
    elif args.step in ('matched', 'river'):
        mode = 'turn' if args.step == 'matched' else 'river'
        group = 'paired' if mode == 'turn' else 'audit'
        package(root, plan, boards, ref['reach'], mode, group, lambda i: boards[i][mode][-1], args.step)
    elif args.step == 'models':
        full = read_census(root, plan)
        model_plan(root, plan, deep, full)


if __name__ == '__main__':
    main()
