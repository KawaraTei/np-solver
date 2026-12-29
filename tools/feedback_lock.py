"""Re-solve a river-betting game under one player's old first decision.

Keep the originally chosen action probabilities, even for hands where a
fresh solution would almost never use that line. Both players retrain all
other actions. The constrained and unconstrained deviations are distinct.
"""
import argparse
import base64
from pathlib import Path

import numpy as np
from feedback_data import CLASS, HANDS, decision, distribution, read, sample, save
from feedback_report import rounded


def hand_values(node, ids, names):
    mass, mix, ev = decision(node, len(ids))
    values = {}
    for name in names:
        here = CLASS[ids] == HANDS.index(name)
        if mass[here].sum() > 0:
            weights = mass[here] / mass[here].sum()
            values[name] = dict(mix=weights @ mix[here], ev=weights @ ev[here])
    return values


def describe(result, tags, board):
    # A lock fixes the mix of each hand. Aggregate BB frequencies can
    # still change as BTN sends a different range to the chosen size.
    btn = result['nodes'][1]
    replies = [distribution(result['nodes'][a['next']]) for a in btn['actions'][1:]]
    rake = 5.5 - sum(result['ev'])
    assert 0 <= rake <= 4
    ids = np.asarray(result['combos'][1])
    examples = hand_values(btn, ids, ('KQo', 'AQo', '76s', '88', 'JJ', '99', 'AJo', '33', '87s'))
    out = dict(btn=distribution(btn), bb=replies, ev=result['ev'], rake=rake, hands=examples)
    # Measure the range sent to the large bet separately from BB's
    # response to it. Do not describe lines with negligible reach.
    if out['btn'][3] >= .005:
        assert len(btn['actions']) == 4
        mass, mix, _ = decision(btn, len(ids))
        arriving = mass * mix[:, 3]
        np.testing.assert_allclose(arriving.sum(), out['btn'][3], atol=1e-7)
        labels = np.frombuffer(base64.b64decode(tags['rows'][board['id']]), np.uint8).reshape(-1, 2)

        def shares(group, column):
            weights = np.bincount(labels[ids, column], weights=arriving / arriving.sum(),
                                  minlength=len(tags[group]))
            assert len(weights) == len(tags[group])
            return {k: v for k, v in zip(tags[group], weights) if v > 0}

        reply = result['nodes'][btn['actions'][3]['next']]
        out['overbet'] = dict(
            composition=shares('made', 0), draws=shares('draw', 1),
            responses=hand_values(reply, np.asarray(result['combos'][0]),
                                  ('KJo', 'QJo', 'JTo', 'QTo', 'A9o')))
    return out


def compare(root, plan, b, actor):
    seat = int(actor == 'BTN')
    other = 1 - seat
    steps = b['river'][-1]
    short = sample(root, plan, b, 'turn', steps, 'paired')['street']['result']
    ref = sample(root, plan, b, 'river', steps, 'audit')
    deep = ref['street']['result']
    assert sum(deep['ev']) <= 5.5 + 1e-8
    ids = [1] if seat else [a['next'] for a in short['nodes'][1]['actions'][1:]]
    checks = []
    for n in b['river'][-2:]:
        locked = sample(root, plan, b, 'river', n, 'lock-' + actor, lock=actor)
        trial = locked['street']['result']
        assert trial['combos'] == short['combos'] == deep['combos']
        for i in ids:
            assert trial['nodes'][i]['actor'] == short['nodes'][i]['actor'] == seat
            assert [a['mix'] for a in trial['nodes'][i]['actions']] == [
                a['mix'] for a in short['nodes'][i]['actions']]
        assert min(trial['gain']) >= -1e-8
        checks.append(dict(iterations=n, ev=trial['ev'], gap=trial['gain']))
    assert locked['lock']['seat'] == actor and locked['lock']['releasedGain'] >= trial['gain'][seat] - 1e-8
    delta = deep['ev'][seat] - trial['ev'][seat]
    opponent = trial['ev'][other] - deep['ev'][other]
    tags = read(root / 'features.json')
    assert tags['source'] == plan['source'] and plan['menu']['bets'] == [33, 75, 125]
    lock, ordinary = describe(trial, tags, b), describe(deep, tags, b)
    np.testing.assert_allclose(delta, opponent + lock['rake'] - ordinary['rake'], atol=1e-10)
    return dict(iterations=steps, seconds=locked['seconds'], checks=checks,
                shallow=describe(short, tags, b), ordinary=ordinary, locked=lock,
                delta=delta, opponent=opponent, rake=lock['rake']-ordinary['rake'],
                released=locked['lock']['releasedGain'],
                direct=ref['audit']['fixed'][seat],
                optimized=ref['audit']['bestAfter'][seat],
                unadjustedOpponent=ref['audit']['opponentBest'][seat],
                gap=sum(trial['gain']), referenceGap=sum(deep['gain']))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('step', choices=['plan', 'report'])
    args = parser.parse_args()
    root = args.root
    plan = read(root / 'deep.json')
    # Four high-frequency textures, plus four diagnostic cases. The latter
    # were selected after observing a large discrepancy. No global estimate.
    examples = ['f-asah2d', 'f-as9h2d', 'f-jsjh2d', 'f-qs8s4s']
    by_id = {b['id']: b for b in plan['boards']}
    chosen = plan['boards'][:4] + [by_id[board] for board in examples]
    if args.step == 'plan':
        save(root / 'lock.json', dict(plan, boards=chosen))
        print([b['id'] for b in chosen])
        return
    assert read(root / 'lock.json') == dict(plan, boards=chosen)
    results = []
    keys = ('direct', 'optimized', 'unadjustedOpponent', 'delta', 'opponent', 'released', 'gap')
    print('bb per 100 SRPs', *keys)
    for b in chosen:
        row = dict(id=b['id'], cards=b['cards'])
        for actor in ('BTN', 'BB'):
            item = compare(root, plan, b, actor)
            row[actor] = item
            print(b['id'], actor, np.round([100*item[k] for k in keys], 4))
        results.append(row)
    save(root / 'locks.json', rounded(dict(source=plan['source'], results=results)))


if __name__ == '__main__':
    main()
