"""Measure how the river correction itself changes under updated ranges.

Two disjoint panels, each with one matched 480-iteration river solve per
texture. Estimate the change of the correction, not the original level.
"""
import argparse
from pathlib import Path

import numpy as np

from feedback_data import (COUNT, expansion, legal_mass, load, package, read,
                           read_census, reference, save)
from feedback_report import rounded
from feedback_reprice import entrants, scores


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
    prior = read(root / 'integrated-repeat.json')
    assert prior['source'] == plan['source']
    base_reach = reference(root, plan)['reach']
    new_reach = np.array(prior['centers']['integrated-repeat'])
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
    tag = 'river-repeat'
    models = dict(prior['models'])
    models[tag] = (np.array(models['integrated-repeat']) + pooled).tolist()
    centers = dict(prior['centers'], **{tag: new_reach.tolist()})
    save(root / (tag + '.json'), dict(source=plan['source'], hands=prior['hands'], models=models,
                                     centers=centers, tests=[dict(prices=tag, profiles=['base', *models])]))
    absolute = lambda a: np.abs(a) @ (COUNT / COUNT.sum())
    details = dict(source=plan['source'], shifted=shifted['source'], boards=[b['id'] for b in boards],
                   seconds=float(new_river['seconds'].sum()), panels=corrections, correction=pooled,
                   meanAbsolute=absolute(pooled), panelDifference=absolute(corrections[0]-corrections[1]),
                   gap=np.quantile(new_river['gain'].sum(axis=1), [.5, .9, 1]))
    save(folder / 'interaction.json', rounded(details))
    print('Absolute correction and panel difference in bb (BB, BTN)', details['meanAbsolute'],
          details['panelDifference'])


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
        print('BB repricing', measurements['entrants']['groups'])
        if args.measured:
            charts = read(root / 'river-repeat.overlap.json')
            assert charts['digest'] == plan['source']
            measurements['observations'] = charts
        save(root / 'interaction.json', rounded(measurements))
        for name, row in measurements['results'].items():
            print(name, 'gain', np.round(100*np.array(row['gain']), 4), 'gap', round(100*row['sumGain'], 4),
                  'BB', np.round(100*row['freq']['BB'], 2))


if __name__ == '__main__':
    main()
