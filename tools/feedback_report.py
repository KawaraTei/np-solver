"""Generate the evidence file and the compact interactive study summary."""
import argparse
from pathlib import Path

import numpy as np
from feedback_data import COUNT, HANDS, PARTIAL, load, read, read_census, reference, save

DECISIONS = ('btn', 'vs33', 'vs75', 'vs125')


def sampling_errors(boards, types, weight, values):
    """Linearized SE for a post-stratified mean, without replacement.

    The unit is one suit orbit, not a hand, turn or runout. This is only
    a sample sensitivity estimate, not solver or game-tree uncertainty.
    """
    terms = []
    for cell in types:
        idx = np.array([b['type'] == cell['type'] for b in boards])
        n, population = int(idx.sum()), cell['orbits']
        assert 1 < n <= population
        sample, w = values[idx], weight[idx]
        centered = sample - np.average(sample, axis=0, weights=w)
        terms.append((1 - n / population) * n / (n - 1) * np.sum((centered * w[:, None]) ** 2, axis=0))
    return np.sqrt(np.sum(terms, axis=0))


def rounded(value, places=8):
    if isinstance(value, np.ndarray):
        return rounded(value.tolist(), places)
    if isinstance(value, (tuple, list)):
        return [rounded(v, places) for v in value]
    if isinstance(value, dict):
        return {k: rounded(v, places) for k, v in value.items()}
    if isinstance(value, (float, np.floating)):
        return round(float(value), places)
    if isinstance(value, np.integer):
        return int(value)
    return value


def policy_summary(root, plan, paired, full):
    flop = read(root / 'flop.json')
    boards = paired['boards']
    assert flop['source'] == plan['source']
    assert flop['ids'] == [b['id'] for b in boards]
    short, deep = [load(root, plan, boards, name) for name in ('matched', 'river')]
    weights = np.array(flop['weight'])
    folds = np.array(flop['folds'])
    assert np.isclose(weights.sum(), 1) and len(set(folds)) == 4
    decisions = [flop['decisions'][name] for name in DECISIONS]
    columns = decisions[0]['columns']
    data = np.stack([x['boards'] for x in decisions], axis=1)
    values = {k: data[:, :, j] for j, k in enumerate(columns)}
    # BTN changes just the CB. BB changes just its first response to a CB.
    # Their gains describe two counterfactuals and must not be added together.
    def both(metric):
        a = values[metric]
        return np.c_[a[:, 0], a[:, 1:].sum(axis=1)]

    # Two independent routes to the same one-move comparison. The C#
    # solver substituted the old strategy in the actual full tree. Here
    # we have only the exported flop policies and their continuation EVs.
    np.testing.assert_allclose(deep['fixed'][:, ::-1], both('gain'), atol=1e-8, rtol=0)

    def numbers(subset):
        w = weights * np.asarray(subset)
        w /= w.sum()
        def average(m):
            return np.tensordot(w, m, axes=1)
        def rates(arm):
            joint = arm['btn'][:, 1:, None] * arm['replies']
            responses = average(joint.sum(axis=1))
            return responses / responses.sum()
        by_arm = [short, deep]
        return dict(btn=[average(s['btn']) for s in by_arm], bb=[rates(s) for s in by_arm],
                    gain=average(both('gain')), tv=average(both('tv')),
                    transferTV=average(both('transferTV')), movement=average(both('movement')),
                    opportunity=average(both('opportunity')), sensitivity=average(both('rare')),
                    thin=average(both('thin')), greedy=average(both('greedy')),
                    transfer=average(both('extra')), priceError=[average(both(k)) / average(both('reach'))
                                                               for k in ('before', 'after')],
                    bySize=average(values['gain']), reach=average(both('reach')),
                    net=[average(s['ev'])[::-1] for s in by_arm],
                    bestAfter=average(deep['bestAfter'])[::-1],
                    opponentBest=average(deep['opponentBest'])[::-1],
                    opponentExtra=average(deep['opponentExtra'])[::-1],
                    joint=[average(deep[k])[::-1] for k in ('combinedGain', 'gain')],
                    jointEV=average(deep['combinedEv'])[::-1],
                    better=average(both('gain') > 0))

    types, cases = [], []
    for j, t in enumerate(plan['types']):
        subset = np.array([b['type'] == t['type'] for b in boards])
        all_idx = [i for i, b in enumerate(plan['boards']) if b['type'] == t['type']]
        rate = np.average(full['btn'][all_idx], axis=0, weights=full['mass'][all_idx])
        types.append(dict(**t, sample=int(subset.sum()), census=rate, **numbers(subset)))
    for i, b in enumerate(boards):
        j = next(j for j, t in enumerate(types) if b['type'] == t['type'])
        cases.append(dict(id=b['id'], cards=b['cards'], type=j, steps=deep['steps'][i], fold=folds[i],
                          probability=b['mass'], weight=weights[i], gain=both('gain')[i],
                          btn=[s['btn'][i] for s in (short, deep)], bb=values['gain'][i, 1:],
                          bestAfter=deep['bestAfter'][i, ::-1], opponentBest=deep['opponentBest'][i, ::-1],
                          joint=deep['combinedGain'][i, ::-1], thin=both('thin')[i],
                          residual=[s['gain'][i, ::-1] for s in (short, deep)]))

    overall = numbers(np.ones(len(boards)))
    overall['folds'] = [numbers(folds == j) for j in range(4)]
    overall['census'] = np.average(full['btn'], axis=0, weights=full['mass'])
    sample_id = {b['id']: j for j, b in enumerate(plan['boards'])}
    matched = full['btn'][[sample_id[b['id']] for b in boards]]
    overall['sample240'] = weights @ matched
    overall['gainSE'] = sampling_errors(boards, plan['types'], weights, both('gain'))
    overall['bestAfterSE'] = sampling_errors(boards, plan['types'], weights, deep['bestAfter'][:, ::-1])
    overall['adaptedSE'] = sampling_errors(boards, plan['types'], weights, deep['opponentBest'][:, ::-1])
    overall['jointBetter'] = weights @ (deep['combinedGain'].sum(axis=1) > deep['gain'].sum(axis=1))
    overall['cbSE'] = sampling_errors(boards, plan['types'], weights, deep['btn'] - short['btn'])
    overall['bettingChange'] = weights @ ((short['btn'] - deep['btn'])[:, 0] > 0)
    overall['coverage'] = sum(b['mass'] for b in boards)
    overall['observations'] = len(set(''.join(c[0] for c in b['cards']) for b in boards))
    overall['steps'] = {}
    for name, arm in zip(('census', 'matched', 'deep'), (full, short, deep)):
        g = arm['gain'].sum(axis=1)
        overall['steps'][name] = dict(seconds=arm['seconds'].sum(), gain=np.quantile(g, [.5, .9, 1]),
                                      iterations=arm['steps'].sum())
    stability = flop['verification']
    scale = weights[:len(stability)] / weights[:len(stability)].sum()
    overall['convergence'] = []
    for k, row in enumerate(stability[0]['rows']):
        entry = dict(steps=row['steps'])
        for name in ('delta', 'vsFinal', 'same'):
            d = np.array([b['rows'][k][name] for b in stability])
            entry[name] = scale @ np.c_[d[:, 0], d[:, 1:].sum(axis=1)]
        overall['convergence'].append(entry)
    at480, at960 = overall['convergence'][-2:]
    overall['matched480'] = overall['gain'] + weights[:len(stability)].sum() * (at480['same'] - at960['same'])
    overall['stabilityCoverage'] = weights[:len(stability)].sum()
    return dict(types=types, boards=cases, overall=overall)


def profile(node):
    mix = np.array([a['mix'] for a in node['actions']], dtype=float)
    mix /= mix.sum(axis=0)
    return dict(moves=[a['move'] for a in node['actions']], to=[a['to'] for a in node['actions']],
                freq=mix @ COUNT / COUNT.sum(), reach=[a['frequency'] for a in node['actions']],
                mix=mix, ev=[a['ev'] for a in node['actions']])


def bb_flow(pair):
    """Keep overlapping frequencies, then match losses to gains per hand.

    With three actions at most one side has multiple entries, so the
    minimum reallocation is unique. The denominator is always 1326.
    """
    def mix(tree):
        bb = tree['BB']
        assert bb['moves'][:2] == ['Fold', 'Call']
        p = bb['mix']
        return np.vstack((p[:2], p[2:].sum(axis=0)))
    old, new = map(mix, pair)
    loss = np.maximum(0, old - new)
    gain = np.maximum(0, new - old)
    flow = np.minimum(loss[:, None], gain[None, :])
    for i in range(3):
        flow[i, i] = np.minimum(old[i], new[i])
    np.testing.assert_allclose(flow.sum(axis=1), old, atol=1e-10)
    np.testing.assert_allclose(flow.sum(axis=0), new, atol=1e-10)
    return flow


def bb_transitions(pair):
    flow = bb_flow(pair)
    share = COUNT / COUNT.sum()
    groups = {'pair': COUNT == 6, 'suited': COUNT == 4, 'offsuit': COUNT == 12}
    result = {k: flow @ (share * group) for k, group in groups.items()}
    np.testing.assert_allclose(sum(result.values()), flow @ share)
    return dict(all=flow @ share, **result)


def weighted_error(a, b):
    # Every card combination can choose a preflop deviation. No weighting
    # by the old frequency of the action whose value we want to evaluate.
    diff = a - b
    weights = COUNT / COUNT.sum()
    return dict(rmse=np.sqrt((diff ** 2) @ weights), mae=np.abs(diff) @ weights, bias=diff @ weights)


def preflop_summary(root, plan, measured):
    result = read(root / 'pf' / 'models.scores.json')
    models = read(root / 'models.json')
    ref = reference(root, plan)
    assert result['source'] == models['source'] == plan['source'] and models['hands'] == HANDS
    prices = {name: np.array(value) for name, value in models['models'].items()}
    prices['base'] = ref['adjustment']
    by_test = {t['prices']: {entry['name']: entry for entry in t['scores']} for t in result['tests']}
    # For each holdout, score a strategy that did not see its deep labels.
    # Comparing utility with only one player switching preserves the opponent.
    def row(test, name):
        grading = by_test[test]
        base = grading['base']
        trial = grading[name]
        gain = [trial['bb']['value'][2] - base['same']['value'][2],
                trial['btn']['value'][0] - base['same']['value'][0]]
        np.testing.assert_allclose(prices[name], trial['pricesAtTest'], atol=1e-9, rtol=0)
        return dict(**weighted_error(prices[name], prices[test]), gain=gain, first=trial['first'],
                    regrets=trial['same']['gain'], sumGain=sum(trial['same']['gain']))
    cv = {}
    for candidate in ('base', 'bucket', 'census', 'integrated', 'inside', *PARTIAL):
        def trained(i):
            if candidate in PARTIAL:
                return f'fit{i}' + candidate.title()
            return {'integrated': f'fit{i}', 'inside': f'fit{i}Inside'}.get(candidate, candidate)
        trials = [row(f'hold{i}', trained(i)) for i in range(4)]
        cv[candidate] = dict(folds=trials)
        for k in trials[0]:
            values = np.array([t[k] for t in trials])
            cv[candidate][k] = np.sqrt(np.mean(values ** 2, axis=0)) if k == 'rmse' else np.mean(values, axis=0)
    displayed = ('base', *PARTIAL, 'integrated')
    profiles = {name: {n['actor']: profile(n) for n in result['profiles'][name]['nodes']
                       if n['actor'] in ('BTN', 'BB')} for name in displayed}
    paths = {name: row('integrated', name) for name in ('base', 'bucket', 'census', 'turn', 'integrated',
                                                       'inside', 'outside', *PARTIAL)}
    freq = {name: {n['actor']: profile(n)['freq'] for n in tree['nodes']}
            for name, tree in result['profiles'].items()}
    boundary = {}
    for action, seat in [('bbCall', 'BB'), ('btnOpen', 'BTN')]:
        values = {name: by_test[name]['base']['same'][action] for name in displayed}
        np.testing.assert_allclose(values['base'], profiles['base'][seat]['ev'][1], atol=.000006, rtol=0)
        boundary[action] = values
    changes = {name: bb_transitions((profiles['base'], profiles[name])) for name in displayed[1:]}
    out = dict(cv=cv, profiles=profiles, frequency=freq, full=paths, bbTransitions=changes,
               fractions=dict(**PARTIAL, integrated=1),
               reverse=row('base', 'integrated'), baseline=ref['adjustment'],
               adjustment=prices['integrated'], passive=ref['checkdown'],
               boundary=boundary, bucketGain=read(root / 'pf' / 'buckets.json')['buckets']['gain'])
    support = {}
    for i, seat in enumerate(('BB', 'BTN')):
        active = ref['reach'][i] > 0
        split = np.array([active, ~active]) * COUNT / COUNT.sum()
        shares = {}
        for name in paths:
            node = next(n for n in result['profiles'][name]['nodes'] if n['actor'] == seat)
            # Solution.Pack rounds each action separately to five decimals.
            # Use the same per-hand normalization as the headline frequency.
            shares[name] = split @ profile(node)['mix'][1]
            np.testing.assert_allclose(shares[name].sum(), freq[name][seat][1], atol=1e-10)
        support[seat] = dict(active=int(active.sum()), shares=shares)
    out['support'] = support
    if measured:
        observations = read(root / 'models.overlap.json')
        assert observations['digest'] == plan['source']
        out['observations'] = observations
    for name in ('census', 'integrated'):
        path = root / ('rerun-' + name) / 'measured.json'
        if path.exists():
            retest = read(path)
            assert retest['source'] == plan['source']
            repeat = retest['results']
            for pos in ('BTN', 'BB'):
                np.testing.assert_allclose(repeat[name]['freq'][pos], freq[name][pos], atol=1e-7)
            if measured:
                tag = name + '-repeat'
                compare = read(root / (tag + '.overlap.json'))
                assert compare['source'] == observations['source'] and compare['digest'] == plan['source']
                for spot, line in observations['comparison'].items():
                    current = compare['comparison'][spot]
                    assert current[name] == line[name] and current['base'] == line['base']
                    line[tag] = current[tag]
            out.setdefault('retest', {})[name] = repeat
            if 'entrants' in retest:
                out['entrants'] = retest['entrants']
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('--measured', action='store_true', help='Include separately measured chart agreement.')
    args = parser.parse_args()
    root = args.root
    plan, deep = read(root / 'plan.json'), read(root / 'deep.json')
    full = read_census(root, plan)
    study = policy_summary(root, plan, deep, full)
    preflop = preflop_summary(root, plan, args.measured)
    data = rounded(dict(version=1, source=plan['source'], preflop=preflop, **study))
    save(root / 'summary.json', data)
    print('BTN / BB flop gain bb per 100 SRPs', np.array(data['overall']['gain']) * 100)
    print('BB / BTN continuation error (bb), gain per 100 BTN opportunities')
    for name, row in data['preflop']['cv'].items():
        print(name, np.round(row['rmse'], 5), np.round(np.array(row['gain']) * 100, 4))
    print('Preflop frequencies for each seat, on 1326 combos')
    for name, line in data['preflop']['frequency'].items():
        print(name, line['BTN'][1], line['BB'])


if __name__ == '__main__':
    main()
