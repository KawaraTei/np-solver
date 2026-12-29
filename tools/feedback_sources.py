"""Identify which price updates change the BB policy and chart overlap.

The three disjoint blocks are the original SRP support (both seats
together), previously absent BB hands, and previously absent BTN hands.
Use the precomputed board prices. Never use chart measurements to train.
"""
import argparse
from itertools import permutations
from pathlib import Path

import numpy as np
from feedback_data import read, reference, save
from feedback_report import profile, rounded

BLOCKS = ['inRange', 'extraBB', 'extraBTN']
OLD = {'base': {0: 'base', 1: 'inside', 6: 'outside', 7: 'integrated'},
       'quarter': {0: 'quarter', 7: 'integrated'}}


def key(start, mask):
    return OLD[start].get(mask, start + '-' + str(mask))


def prepare(root, plan):
    first = read(root / 'models.json')
    assert first['source'] == plan['source']
    ref = reference(root, plan)
    high = np.array(first['models']['integrated'])
    active = ref['reach'] > 0
    blocks = [active, ~active & np.array([[True], [False]]),
              ~active & np.array([[False], [True]])]
    assert (np.sum(blocks, axis=0) == 1).all()
    # The active block is varied jointly to keep the target rake consistent.
    # A hand absent from the old range has zero weight in this constraint.
    models = {}
    for start, reused in OLD.items():
        low = ref['adjustment'] if start == 'base' else np.array(first['models'][start])
        for mask in range(8):
            selected = np.zeros_like(active)
            for j, group in enumerate(blocks):
                if mask & (1 << j):
                    selected |= group
            target = np.where(selected, high, low)
            name = key(start, mask)
            if mask in reused:
                prior = ref['adjustment'] if name == 'base' else first['models'][name]
                np.testing.assert_array_equal(target, prior)
            else:
                models[name] = target.tolist()
    candidates = list(models)
    models['integrated'] = high.tolist()
    save(root / 'sources.json', dict(source=plan['source'], hands=first['hands'], models=models,
         tests=[dict(prices='integrated', profiles=['base', *candidates])]))
    print(len(candidates), 'new price combinations')


def effect(rows):
    # Average marginal contributions over all six orders. Keep the range
    # across orders to make interactions visible.
    metrics = list(rows[0])
    values = np.array([[row[m] for m in metrics] for row in rows])
    change = np.zeros((6, 3, len(metrics)))
    for i, order in enumerate(permutations(range(3))):
        mask = 0
        for j in order:
            next_mask = mask | (1 << j)
            change[i, j] = values[next_mask] - values[mask]
            mask = next_mask
        np.testing.assert_allclose(change[i].sum(axis=0), values[7] - values[0], atol=1e-12)
    out = {}
    for j, block in enumerate(BLOCKS):
        deltas = change[:, j]
        out[block] = {m: dict(mean=deltas[:, k].mean(), min=deltas[:, k].min(), max=deltas[:, k].max())
                      for k, m in enumerate(metrics)}
    return out


def report(root, plan, measured):
    combined = {}
    for batch in ('models', 'sources'):
        data = read(root / 'pf' / (batch + '.scores.json'))
        assert data['source'] == plan['source']
        test, = [t for t in data['tests'] if t['prices'] == 'integrated']
        base = test['scores'][0]
        assert base['name'] == 'base'
        if measured:
            obs = read(root / (batch + '.overlap.json'))
            assert obs['digest'] == plan['source']
            charts = obs['comparison']
        for result in test['scores']:
            name = result['name']
            prof = {n['actor']: profile(n) for n in data['profiles'][name]['nodes']}
            freq = prof['BB']['freq']
            row = dict(btnOpen=prof['BTN']['freq'][1], bbCall=freq[1], bbRaise=freq[2:].sum(),
                       bbGain=result['bb']['value'][2] - base['same']['value'][2],
                       btnGain=result['btn']['value'][0] - base['same']['value'][0])
            if measured:
                row.update(bbOverlap=charts['BTN-BB'][name]['scores'][0],
                           btnOverlap=charts['BTN'][name]['scores'][0])
            if name in combined:
                assert row == combined[name]
            combined[name] = row
    study = dict(source=plan['source'], blocks=BLOCKS)
    for start in OLD:
        rows = [combined[key(start, m)] for m in range(8)]
        study[start] = dict(rows=rows, effects=effect(rows))
        print(start, 'to full, percentages and bb/100')
        for i, row in enumerate(rows):
            print(i, np.round(100 * np.array(list(row.values())), 4))
        for block, metrics in study[start]['effects'].items():
            print(block, np.round(100 * np.array([v['mean'] for v in metrics.values()]), 4))
    save(root / 'source-effects.json', rounded(study))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('root', type=Path)
    p.add_argument('step', choices=['plan', 'report'])
    p.add_argument('--measured', action='store_true')
    args = p.parse_args()
    plan = read(args.root / 'deep.json')
    if args.step == 'plan':
        prepare(args.root, plan)
    else:
        report(args.root, plan, args.measured)


if __name__ == '__main__':
    main()
