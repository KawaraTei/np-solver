"""A second original-tree pass using freshly solved postflop ranges.

Only the isolated experimental folder contains a three-node range input.
No alternate catalog or preflop strategy is written into the user's library.
"""
import argparse
import hashlib
from pathlib import Path

import numpy as np
from feedback_data import (COUNT, HANDS, PARTIAL, expansion, legal_mass, load, package, read,
                           read_census, reference, save)
from feedback_report import rounded, weighted_error, profile


def initial(root, plan):
    total = read_census(root, plan)['hands'].sum(axis=0)
    census = total[:, 1] / total[:, 0]
    save(root / 'initial.json', dict(source=plan['source'], hands=HANDS,
         models=dict(census=census.tolist()), tests=[dict(prices='census', profiles=['base', 'census'])]))


def prepare(root, plan, folder, library, batch, strategy):
    results = read(root / 'pf' / (batch + '.scores.json'))
    assert results['source'] == plan['source']
    prepare_ranges(plan, folder, library, strategy, results['profiles'][strategy]['nodes'])


def prepare_ranges(plan, folder, library, strategy, nodes):
    index = read(library / 'data' / 'index.json')
    assert index['hands'] == HANDS
    entry = next(e for e in index['entries'] if e['digest'] == plan['source'])
    # This file is only used by StartBoard, which reads the 3 nodes on
    # BTN open -> SB fold -> BB call. Keep a distinct digest and catalog.
    data = folder / 'data'
    data.mkdir(exist_ok=True, parents=True)
    assert [n['actor'] for n in nodes] == ['BTN', 'SB', 'BB']
    name = 'ranges-' + strategy
    save(data / (name + '.json'), dict(id=name, stack=plan['stack'], opener='BTN', history=[], nodes=nodes))
    digest = hashlib.sha256((data / (name + '.json')).read_bytes()).hexdigest()
    assert digest != plan['source']
    index['entries'] = [dict(entry, file=name + '.json', digest=digest)]
    save(data / 'index.json', index)
    save(folder / 'plan.json', dict(plan, source=digest, parent=plan['source']))
    print(len(plan['boards']), 'reprice', strategy, digest[:16])


def collect(root, folder, plan, mode):
    shifted = read(folder / 'plan.json')
    assert shifted['parent'] == plan['source'] and shifted['boards'] == plan['boards']
    data = folder / 'data'
    entry = read(data / 'index.json')['entries'][0]
    raw = (data / entry['file']).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == shifted['source'] == entry['digest']
    btn, _, bb = read(data / entry['file'])['nodes']
    assert btn['actions'][1]['move'] == 'Open' and bb['actions'][1]['move'] == 'Call'
    reach = np.array([n['actions'][1]['mix'] for n in (bb, btn)], dtype=float)
    # BoardRange divides each player's weights by the largest live value.
    # Check this assumption via the combo masses when packaging the games.
    reach /= reach.max(axis=1, keepdims=True)
    reach[reach < plan['cutoff']] = 0
    new = package(folder, shifted, shifted['boards'], reach, mode, 'main', lambda _: 240, mode)
    return reach, new


def reprice(root, plan, folder, batch, strategy):
    full_plan = read(root / 'plan.json')
    full = read_census(root, full_plan)
    index = {b['id']: i for i, b in enumerate(full_plan['boards'])}
    boards = plan['boards']
    reach, new = collect(root, folder, plan, 'turn')
    prev = full['hands'][[index[b['id']] for b in boards]]
    original = reference(root, plan)['reach']
    np.testing.assert_array_less(np.zeros(2), np.abs(reach - original).sum(axis=1))
    # Paired control variate for the *change* when both ranges move. Use
    # exact legal-deal denominators for each player and each distribution.
    change = (new['hands'][:, :, 1] / legal_mass(reach)
              - prev[:, :, 1] / legal_mass(original))
    first = read(root / (batch + '.json'))
    assert first['source'] == plan['source'] and first['hands'] == HANDS
    previous = np.array(first['models'][strategy])
    weights = expansion(plan, boards, np.ones(len(boards), bool))
    adjustment = np.einsum('i,ish->sh', weights, change)
    updated = previous + adjustment
    tag = strategy + '-repeat'
    models = {strategy: previous.tolist(), tag: updated.tolist()}
    # Stress the partial updates on the same changed-range prices. This
    # does not claim that they would reach the full update's ranges.
    if strategy == 'integrated':
        for name in ('inside', *PARTIAL):
            models[name] = first['models'][name]
    save(root / (tag + '.json'), dict(source=plan['source'], hands=HANDS,
         models=models, centers={tag: reach.tolist()},
         tests=[dict(prices=tag, profiles=['base', *models])]))
    print('Absolute change after re-solving with new ranges, bb',
          np.round(weighted_error(previous, updated)['mae'], 5))


def grading(run, tag):
    test, = [t for t in run['tests'] if t['prices'] == tag]
    assert test['scores'][0]['name'] == 'base'
    return test['scores']


def scores(root, strategy):
    tag = strategy + '-repeat'
    run = read(root / 'pf' / (tag + '.scores.json'))
    rows = grading(run, tag)
    proposed = read(root / (tag + '.json'))
    assert proposed['source'] == run['source'] and proposed['hands'] == HANDS
    prices = np.array(proposed['models'][tag])
    baseline = rows[0]['same']['value']
    results = {}
    for s in rows:
        k = s['name']
        ev = [s['bb']['value'][2] - baseline[2], s['btn']['value'][0] - baseline[0]]
        f = {n['actor']: profile(n)['freq'] for n in run['profiles'][k]['nodes']}
        error = weighted_error(np.array(s['pricesAtTest']), prices)
        results[k] = dict(**error, gain=ev, sumGain=sum(s['same']['gain']), freq=f)
        if k == tag:
            assert max(error['rmse']) < 1e-9
    return results


def entrants(root, plan, river=False):
    """Track BB hands brought into the SRP by the initial price update.

    Pair each old and new price matrix against the *same new BTN range*.
    Also score the BB call at the original three-seat policy. These are
    different diagnostics: the latter retains the original SB removal.
    """
    strategy = 'integrated'
    folder = root / ('rerun-' + strategy)
    shifted = read(folder / 'plan.json')
    tag = 'river-repeat' if river else strategy + '-repeat'
    plan_prices = read(root / (tag + '.json'))
    reach = np.array(plan_prices['centers'][tag])
    ref = reference(root, plan)
    rows = plan['boards']
    turn = load(folder, shifted, rows, 'turn')

    def gain(selected, values):
        weights = expansion(plan, selected, np.ones(len(selected), bool))
        return weights @ values[:, 0, 3] / legal_mass(reach)[0]

    # The old price of an absent hand already uses a best response. Estimate
    # the part due to using the average policy instead once it is played.
    br = gain(rows, turn['hands'])
    if river:
        selected = read(folder / 'river.json')['boards']
        data = load(folder, shifted, selected, 'river')
        ix = [rows.index(b) for b in selected]
        br += gain(selected, data['hands'] - turn['hands'][ix])
    result = read(root / 'pf' / (tag + '.scores.json'))
    assert result['source'] == plan['source']
    scored = {r['name']: r for r in grading(result, tag)}
    change = (np.array(scored[tag]['pricesAtTest'][0])
              - np.array(scored[strategy]['pricesAtTest'][0]))
    previous = read(root / 'pf' / 'models.scores.json')
    fixed = next(t for t in previous['tests'] if t['prices'] == 'integrated')
    assert fixed['scores'][0]['name'] == 'base'
    old_call = np.asarray(fixed['scores'][0]['same']['bbCall'])
    new_call = np.asarray(scored['base']['same']['bbCall'])
    p = profile(result['profiles'][strategy]['nodes'][2])
    np.testing.assert_allclose(p['mix'][1, reach[0] > 0] / p['mix'][1].max(),
                               reach[0, reach[0] > 0], atol=2e-5)
    weight = COUNT * p['mix'][1] / COUNT.sum()
    groups = {}
    for group, prior in [('new', False), ('retained', True)]:
        mask = ((ref['reach'][0] > 0) == prior) & (reach[0] > 0)
        w = weight * mask
        mean = lambda a: np.dot(w, a) / w.sum()
        groups[group] = dict(share=w.sum(), count=mask.sum(), change=mean(change),
                             bestGain=mean(br), fixedCall=mean(new_call-old_call),
                             lower=mean(change < 0))
    return dict(groups=groups, change=change, bestGain=br, fixedCall=new_call,
                included=np.flatnonzero((ref['reach'][0] == 0) & (reach[0] > 0)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('step', choices=('initial', 'prepare', 'reprice', 'report'))
    parser.add_argument('--strategy', choices=('census', 'integrated'), default='census')
    parser.add_argument('--library', type=Path, default=Path('library'))
    args = parser.parse_args()
    root, k = args.root, args.strategy
    plan = read(root / 'deep.json')
    folder = root / ('rerun-' + k)
    batch = 'initial' if k == 'census' else 'models'
    if args.step == 'initial':
        full = read(root / 'plan.json')
        assert full['source'] == plan['source']
        initial(root, full)
    elif args.step == 'prepare':
        prepare(root, plan, folder, args.library, batch, k)
    elif args.step == 'reprice':
        reprice(root, plan, folder, batch, k)
    else:
        result = scores(root, k)
        record = dict(source=plan['source'], results=rounded(result))
        if k == 'integrated':
            record['entrants'] = rounded(entrants(root, plan))
            print('BB repricing', record['entrants']['groups'])
        save(folder / 'measured.json', record)
        for key, row in result.items():
            print(key, 'joint deviations', round(100*row['sumGain'], 4),
                  'gain', np.round(100*np.array(row['gain']), 4),
                  'BB', np.round(100*row['freq']['BB'], 2))


if __name__ == '__main__':
    main()
