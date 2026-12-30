"""Measure how the river correction itself changes under updated ranges.

Two disjoint panels, each with one matched 480-iteration river solve per
texture. Estimate the change of the correction, not the original level.
"""
import argparse
import csv
from pathlib import Path

import numpy as np

from feedback_data import (COUNT, HANDS, expansion, legal_mass, load, package, read,
                           read_census, reference, save)
from feedback_report import bb_transitions, profile, rounded
from feedback_reprice import entrants, grading, scores

BEFORE, AFTER = 'integrated-repeat', 'river-repeat'
PANELS = ('river-a', 'river-b')


def select(plan):
    # Preserve the deterministic within-texture order. All chosen boards
    # have the same 480-step endpoint both before and after the range shift.
    groups = [[b for b in plan['boards'] if b['type'] == t['type'] and b['river'][-1] == 480]
              for t in plan['types']]
    assert all(len(g) >= 2 for g in groups)
    return [g[i] for i in range(2) for g in groups]


def estimate(root, plan, folder):
    original_plan = read(root / 'plan.json')
    shifted = read(folder / 'plan.json')
    selected = read(folder / 'river.json')
    assert shifted['parent'] == original_plan['source'] == plan['source']
    assert shifted['boards'] == plan['boards']
    boards = select(plan)
    assert selected == dict(shifted, boards=boards)
    prior = read(root / (BEFORE + '.json'))
    assert prior['source'] == plan['source'] and prior['hands'] == HANDS
    base_reach = reference(root, plan)['reach']
    new_reach = np.array(prior['centers'][BEFORE])
    old_short = read_census(root, original_plan)
    old_river = load(root, plan, plan['boards'], 'river')
    new_short = load(folder, shifted, shifted['boards'], 'turn')
    new_river = package(folder, selected, boards, new_reach, 'river', 'deep', lambda _: 480, 'river')
    full = [b['id'] for b in original_plan['boards']]
    small = [b['id'] for b in plan['boards']]
    all_idx = [full.index(b['id']) for b in boards]
    idx = [small.index(b['id']) for b in boards]
    assert (old_river['steps'][idx] == new_river['steps']).all()

    def change(shallow, deep, s, d, reach):
        left = shallow['hands'][s]
        right = deep['hands'][d]
        np.testing.assert_allclose(left[:, :, [0, 2]], right[:, :, [0, 2]], rtol=1e-10)
        return (right[:, :, 1] - left[:, :, 1]) / legal_mass(reach)

    # Difference in differences: remove both the old river correction
    # and the turn-only effect of moving from the old ranges to the new.
    extra = (change(new_short, new_river, idx, slice(None), new_reach)
             - change(old_short, old_river, all_idx, idx, base_reach))
    n = len(plan['types'])

    def correction(mask):
        return np.einsum('i,ish->sh', expansion(plan, boards, mask), extra)
    corrections = np.stack([correction(np.arange(2*n)//n == k) for k in (0, 1)])
    pooled = correction(np.ones(2*n, bool))
    np.testing.assert_allclose(corrections.mean(axis=0), pooled, rtol=1e-10, atol=1e-12)
    models = dict(prior['models'])
    centers = dict(prior['centers'])
    for name, delta in zip([AFTER, *PANELS], [pooled, *corrections], strict=True):
        models[name] = (np.asarray(models[BEFORE]) + delta).tolist()
        centers[name] = new_reach.tolist()
    tests = [dict(prices=AFTER, profiles=['base', *models])]
    # Only the *change* in the river adjustment is split. The two panels
    # share the same turn study, old river study and starting ranges.
    for train, test in zip(PANELS, reversed(PANELS)):
        tests.append(dict(prices=test, profiles=['base', BEFORE, train]))
    save(root / (AFTER + '.json'), dict(source=plan['source'], hands=prior['hands'], models=models,
                                        centers=centers, tests=tests))
    absolute = lambda a: np.abs(a) @ (COUNT / COUNT.sum())
    details = dict(source=plan['source'], shifted=shifted['source'], boards=[b['id'] for b in boards],
                   seconds=float(new_river['seconds'].sum()), panels=corrections, correction=pooled,
                   meanAbsolute=absolute(pooled), panelDifference=absolute(corrections[0]-corrections[1]),
                   gap=np.quantile(new_river['gain'].sum(axis=1), [.5, .9, 1]))
    save(folder / 'interaction.json', rounded(details))
    print('Absolute correction and panel difference in bb (BB, BTN)', details['meanAbsolute'],
          details['panelDifference'])


def compare(root, measurements):
    run = read(root / 'pf' / (AFTER + '.scores.json'))
    old = read(root / 'pf' / (BEFORE + '.scores.json'))
    assert run['source'] == old['source'] == measurements['source']
    # Replay the old strategies in the new batch, including every action
    # on every hand. This checks more than just the aggregate percentages.
    for name, prior in old['profiles'].items():
        assert run['profiles'][name] == prior, name
    rows = grading(run, AFTER)
    measurements['first'] = {s['name']: s['first'] for s in rows}
    pair = (BEFORE, AFTER)
    labels = {'base': 'base', 'quarter': 'quarter', 'half': 'half', 'integrated': 'full',
              BEFORE: 'before', AFTER: 'after', PANELS[0]: 'panel_a', PANELS[1]: 'panel_b'}
    policies = {k: {n['actor']: profile(n) for n in run['profiles'][k]['nodes'] if n['actor'] != 'SB'}
                for k in labels}
    measurements['profiles'] = {k: policies[k] for k in pair}
    measurements['bbTransitions'] = {k: bb_transitions((policies[k], policies[AFTER]))
                                     for k in ('base', 'integrated', BEFORE)}
    checks = {}
    for train, test in zip(PANELS, reversed(PANELS)):
        base, before, trial = grading(run, test)
        assert (before['name'], trial['name']) == (BEFORE, train)

        def gain(row):
            prior = base['same']['value']
            return [row['bb']['value'][2] - prior[2], row['btn']['value'][0] - prior[0]]

        checks[train] = dict(against=test, before=gain(before), after=gain(trial),
                             firstChange=np.subtract(trial['first'], before['first']))
    measurements['cross'] = checks
    # A common opponent makes the direct effect on call EV comparable.
    # The viewer also shows action EVs after all three seats adapt.
    measurements['boundary'] = {}
    for key in ('bbCall', 'btnOpen'):
        measurements['boundary'][key] = {BEFORE: grading(old, BEFORE)[0]['same'][key],
                                          AFTER: rows[0]['same'][key]}
    bb = {k: policies[k]['BB'] for k in labels}
    assert all(p['moves'] == ['Fold', 'Call', 'ThreeBet', 'Jam'] for p in bb.values())
    assert all(p['to'] == [1, 2.5, 13, 100] and np.allclose(p['ev'][0], 0) for p in bb.values())
    with (root / 'bb-river.csv').open('w', newline='', encoding='utf-8') as out:
        writer = csv.writer(out, lineterminator='\n')
        writer.writerow(['hand', 'combos', *(k + '_call_pct' for k in labels.values()), 'call_change_pt',
                         *(labels[k] + '_' + col for k in pair for col in
                           ('fold_pct', 'raise_pct', 'call_ev_bb', 'threebet_ev_bb', 'fixed_call_ev_bb'))])
        for i, hand in enumerate(HANDS):
            calls = [100 * bb[k]['mix'][1, i] for k in labels]
            values = [*calls, 100 * (bb[AFTER]['mix'][1, i] - bb[BEFORE]['mix'][1, i])]
            for k in pair:
                p = bb[k]
                values.extend([100 * p['mix'][0, i], 100 * p['mix'][2:, i].sum(),
                               p['ev'][1][i], p['ev'][2][i], measurements['boundary']['bbCall'][k][i]])
            writer.writerow([hand, COUNT[i], *[round(x, 6) for x in values]])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('step', choices=['plan', 'reprice', 'report'])
    parser.add_argument('--measured', action='store_true')
    args = parser.parse_args()
    root = args.root
    folder = root / 'rerun-integrated'
    plan = read(root / 'deep.json')
    if args.step == 'plan':
        shifted = read(folder / 'plan.json')
        assert shifted['parent'] == plan['source'] and shifted['boards'] == plan['boards']
        boards = select(plan)
        save(folder / 'river.json', dict(shifted, boards=boards))
        print('River retest', len(boards), 'flops')
    elif args.step == 'reprice':
        estimate(root, plan, folder)
    else:
        measurements = read(folder / 'interaction.json')
        assert measurements['source'] == plan['source']
        measurements['results'] = scores(root, 'river')
        measurements['entrants'] = entrants(root, plan, river=True)
        compare(root, measurements)
        np.testing.assert_allclose(measurements['boundary']['bbCall'][AFTER],
                                   measurements['entrants']['fixedCall'], atol=1e-10)
        print('BB repricing', measurements['entrants']['groups'])
        if args.measured:
            charts = read(root / 'river-repeat.overlap.json')
            assert charts['digest'] == plan['source']
            for k, result in measurements['results'].items():
                fold, call, raise_to, jam = result['freq']['BB']
                np.testing.assert_allclose(charts['comparison']['BTN-BB'][k]['model'],
                                           [fold, call, raise_to + jam], atol=1e-9)
            measurements['observations'] = charts
        save(root / 'interaction.json', rounded(measurements))
        for name, row in measurements['results'].items():
            print(name, 'gain', np.round(100*np.array(row['gain']), 4), 'gap', round(100*row['sumGain'], 4),
                  'BB', np.round(100*row['freq']['BB'], 2))


if __name__ == '__main__':
    main()
