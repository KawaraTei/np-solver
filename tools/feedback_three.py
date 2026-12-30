"""Price both called pots for BTN 2.5 / SB fold / BB 13. NL50, 100bb."""
import argparse
import gzip
import json
import shutil
from pathlib import Path

import numpy as np

from feedback_data import (CLASS, HANDS, distribution, expansion, hand_values, legal_mass,
                           load, read, reference, save)
from feedback_interaction import select


def prepare(old, root):
    plan = read(old / 'deep.json')
    # Reuse the two panels of distinct rank triples, not the
    # adjusted ranges or deal probabilities of the previous repeat.
    boards = [{k: b[k] for k in ('id', 'cards', 'count', 'type')} for b in select(plan)]
    assert len(boards) == 32
    assert len({tuple(c[0] for c in b['cards']) for b in boards}) == 32
    for part in (boards[:16], boards[16:]):
        assert {b['type'] for b in part} == {x['type'] for x in plan['types']}
    dest = root / 'pf'
    dest.mkdir(parents=True, exist_ok=True)
    frozen, = (old / 'pf').glob('*.prices.json.gz')
    if not (dest / frozen.name).exists():
        shutil.copyfile(frozen, dest / frozen.name)
    save(root / 'plan.json', dict(plan, boards=boards, potKind='ThreeBet'))
    save(root / 'four.json', dict(plan, boards=boards[:16], potKind='FourBet'))
    fields = {k: v for k, v in plan.items() if k not in ('source', 'types', 'boards')}
    save(root / 'srp.json', dict(fields, boards=[
        {k: b[k] for k in ('id', 'type', 'cards')} for b in boards[:16]]))
    save(root / 'control.json', dict(source=plan['source'], hands=HANDS, models={}, threeBets={}, tests=[]))


def collect(root, plan, reach, mode, *, group='main', steps=None):
    records = []
    if steps is None:
        steps = 240 if mode == 'turn' else 160
    bets = plan['menu']['bets']
    later = dict(bets=[bets[1]], raisePot=[], jam=False)
    for board in plan['boards']:
        f = root / group / board['id'] / 'sizes' / f'{mode}-{steps}.json.gz'
        record = json.loads(gzip.decompress(f.read_bytes()))
        s = record['street']
        r = s['result']
        assert record['version'] == 2 and s['source'] == plan['source']
        assert s['board'] == board['cards'] and (s['pot'], s['stack']) == (26.5, 87)
        assert (s['limits']['rake'], s['limits']['cap'], s['limits']['cutoff']) == (.05, 4, plan['cutoff'])
        assert r['iterations'] == steps and s['limits']['menu'] == dict(
            bets=[], raisePot=[50, 100], jam=False, flop=dict(lead=bets, cbet=bets, jam=False))
        assert record['horizon'] == dict(turn=later, river=later if mode == 'river' else None)
        # BoardRange normalizes by the largest unblocked hand. Undo this
        # before combining different boards (a pair can be fully blocked).
        live = CLASS[np.asarray(record['prices'][0]['combos'])]
        scale = reach[:, live].max(axis=1)
        hand, mass = hand_values(record, board, reach / scale[:, None], bb_bets=True)
        hand *= scale[::-1, None, None]
        mass *= scale.prod()
        first = r['nodes'][0]
        assert [a['move'] for a in first['actions']] == ['Check', 'Bet', 'Bet', 'Bet']
        records.append(dict(hands=hand, mass=mass, ev=r['ev'], gain=r['gain'],
                            bb=distribution(first), btn=distribution(r['nodes'][first['actions'][0]['next']]),
                            seconds=record['seconds']))
    return {k: np.array([r[k] for r in records]) for k in records[0]}


def estimate(plan, block, mask, reach, reference_ev):
    # Each stratum samples suit orbits without replacement. The number of
    # actual boards in an orbit is already included in each row of block.
    # Remove the fixed continuation estimate on sampled deals, add it
    # back with the exact legal-deal count for every hand (control variate).
    weights = expansion(plan, plan['boards'], mask)
    total = np.einsum('i,ishk->shk', weights, block)
    return reference_ev + (total[:, 1] - reference_ev * total[:, 0]) / legal_mass(reach)


def models(old, root, mode):
    plan = read(root / 'plan.json')
    assert plan['potKind'] == 'ThreeBet'
    ref = read(root / 'pf/three-reference.json')
    assert ref['hands'] == HANDS and ref['source'] == plan['source']
    r = np.array(ref['reference']['reach'])
    r /= r.max(axis=1, keepdims=True)
    prior = np.array(ref['reference']['adjustment'])
    raised = collect(root, plan, r, mode)
    np.savez_compressed(root / (mode + '.npz'), **raised, source=plan['source'],
                        ids=[b['id'] for b in plan['boards']])
    # The SRP has a full turn census and a previously solved paired river
    # sample. Only use the same boards as this experiment for the river part.
    orig = read(old / 'plan.json')
    deep = read(old / 'deep.json')
    assert plan['source'] == orig['source'] == deep['source']
    assert plan['types'] == orig['types'] and plan['menu'] == orig['menu']

    srp = reference(old, orig)['reach']
    def select(data, name):
        rows = load(old, data, data['boards'], name)
        ids = list(rows['ids'])
        return rows['hands'][[ids.index(b['id']) for b in plan['boards']]]
    census = load(old, orig, orig['boards'], 'census')['hands'].sum(axis=0)
    np.testing.assert_allclose(census[:, 0], legal_mass(srp), rtol=1e-9)
    shallow = census[:, 1] / census[:, 0]
    change = None
    if mode == 'river':
        change = select(deep, 'river') - select(orig, 'census')
        np.testing.assert_allclose(change[:, :, 0], 0, atol=1e-6)
    arms, three, tests = {}, {}, []
    for suffix, mask in [('', np.ones(32, bool)), ('A', np.arange(32)<16), ('B', np.arange(32)>=16)]:
        price = estimate(plan, raised['hands'], mask, r, prior)
        updated = shallow if change is None else shallow + np.einsum(
            'i,ish->sh', expansion(plan, plan['boards'], mask), change[:, :, 1]) / census[:, 0]
        # Each fitted policy is evaluated against a common opponent on the
        # opposite panel. The full 32-board result is in-sample only.
        for stem in ('three', 'both'):
            three[stem+suffix] = price.tolist()
        arms['both'+suffix] = updated.tolist()
        if not suffix or change is not None:
            arms['srp'+suffix] = updated.tolist()
        other = {'A':'B','B':'A','':''}[suffix]
        tests.append(dict(prices='both'+other,
                          profiles=['base', 'srp'+(suffix if change is not None else ''), 'three'+suffix, 'both'+suffix]))
        if not suffix and mode == 'river':
            # Restore the original prices only for hands outside the initial
            # ranges. Their changes leave the on-path mean rake unchanged.
            for tag, keep in [('active', r > 0), ('newBB', np.vstack((np.ones(169, bool), r[1] > 0))),
                              ('newBTN', np.vstack((r[0] > 0, np.ones(169, bool))))]:
                three[tag] = np.where(keep, price, prior).tolist()
                arms[tag] = updated.tolist()
                tests[-1]['profiles'].append(tag)
        print(mode, suffix or 'all', 'mean absolute 3-bet adjustment change per hand',
              np.round(abs(price-prior).mean(axis=1), 3))
    for table in (arms, three):
        np.testing.assert_allclose(table['both'], (np.array(table['bothA']) + table['bothB']) / 2, atol=1e-10)
    centers = {}
    if mode == 'river':
        # One further paired comparison with the SRP prices and *centering
        # ranges* of #129. Change only the BB 3-bet / BTN call continuation.
        previous = read(old / 'river-repeat.json')
        assert previous['source'] == plan['source'] and previous['hands'] == HANDS
        for key in ('repeat', 'repeat3'):
            arms[key] = previous['models']['river-repeat']
            centers[key] = previous['centers']['river-repeat']
        three['repeat3'] = three['both']
        tests.append(dict(prices='repeat3', profiles=['base', 'repeat', 'repeat3']))
    save(root / (mode + '.json'), dict(source=plan['source'], hands=HANDS, models=arms,
                                       centers=centers, threeBets=three, tests=tests))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old', type=Path)
    parser.add_argument('root', type=Path)
    parser.add_argument('stage', choices=['prepare', 'turn', 'river'])
    args = parser.parse_args()
    if args.stage == 'prepare':
        prepare(args.old, args.root)
    else:
        models(args.old, args.root, args.stage)
