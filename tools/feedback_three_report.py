"""BB decision audit. Public chart observations are used only for scoring."""
import argparse
import csv
import gzip
import json
from pathlib import Path

import numpy as np

from feedback_data import HANDS, COUNT, distribution, expansion, load, read, save
from feedback_report import bb_transitions, profile, rounded

MAIN = ('base', 'srp', 'three', 'both')
SHARE = COUNT / COUNT.sum()


def street(file):
    return json.loads(gzip.decompress(file.read_bytes()))['street']


def summary(root, stage, chart):
    batch = read(root / 'pf' / (stage + '.scores.json'))
    answers = read(root / 'pf' / (stage + '.responses.json'))
    external = read(root / (stage + '.overlap.json'))
    assert answers['source'] == batch['source'] == external['digest'] == read(root / 'plan.json')['source']
    assert answers['hands'] == HANDS and external['source'] == chart['source']
    assert len(batch['tests']) == (4 if stage == 'river' else 3)
    chart_mix = np.array([chart['spots']['BTN-BB'][h] for h in HANDS]).T
    ref = dict(BB=dict(moves=['Fold','Call','ThreeBet'], mix=chart_mix))
    models = {}
    for key, tree in batch['profiles'].items():
        bb = profile(tree['nodes'][2])
        assert bb['moves'] == ['Fold','Call','ThreeBet','Jam'] and bb['to'][2] == 13
        reply = answers['replies'][key]
        assert [a['move'] for a in reply['node']['actions']] == ['Fold','Call','FourBet','Jam']
        flow = bb_transitions([dict(BB=bb), ref])['all']
        scores = external['comparison']['BTN-BB'][key]['scores']
        np.testing.assert_allclose(flow.trace(), scores[0], atol=1e-6)
        diffs = (flow + flow.T)[np.triu_indices(3, 1)]
        models[key] = dict(foldCallRaise=flow.sum(axis=1), agreement=flow.trace(), callDice=scores[2],
                           raiseDice=scores[3], mismatchesFC_FR_CR=diffs, gain=tree['gain'],
                           btn=[a['frequency'] for a in reply['node']['actions']])
    tests = []
    for t in batch['tests']:
        assert t['scores'][0]['name'] == 'base'
        tests.append(dict(prices=t['prices'], deltaPer100OpensOffered={
            r['name']: r['first'][0]*100 for r in t['scores']}))
    return dict(models=models, tests=tests)


def local_differences(root, chart):
    """Keep per-hand comparisons in the local study directory only."""
    batch = read(root / 'pf/river.scores.json')
    observed = np.array([chart['spots']['BTN-BB'][h] for h in HANDS])
    labels = ['Fold', 'Call', 'Raise']
    rows = []
    for tag in (*MAIN, 'repeat', 'repeat3'):
        mix = profile(batch['profiles'][tag]['nodes'][2])['mix']
        diff = np.column_stack([mix[0], mix[1], mix[2:].sum(axis=0)]) - observed
        # Directed excesses in combos, with mixed actions cancelling per hand.
        flow = np.minimum(np.maximum(diff[:, :, None], 0), np.maximum(-diff[:, None, :], 0))
        flow *= COUNT[:, None, None]
        np.testing.assert_allclose(flow.sum(axis=2) - flow.sum(axis=1), diff * COUNT[:, None], atol=1e-8)
        for h, i, j in zip(*np.where(flow > 1e-8)):
            rows.append([tag, HANDS[h], labels[i], labels[j], round(flow[h,i,j], 8)])
    with (root / 'pf/hand-differences.csv').open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f, lineterminator='\n')
        writer.writerow(['model', 'hand', 'solver_action', 'chart_action', 'combos'])
        writer.writerows(rows)


def hand_table(root, dest):
    batch = read(root / 'pf/river.scores.json')
    replies = read(root / 'pf/river.responses.json')['replies']
    ref = read(root / 'pf/three-reference.json')['reference']
    prior = np.array(ref['adjustment'])
    prices = read(root / 'river.json')['threeBets']
    header = ['hand', 'combos', 'BB_initial_3bet_range', 'BTN_initial_open_call_range']
    data = [COUNT, *ref['reach']]
    for tag in (*MAIN, 'repeat', 'repeat3'):
        bb = profile(batch['profiles'][tag]['nodes'][2])
        header.extend(tag + '_' + label for label in (
            'Fold_pct','Call_pct','Raise_pct','CallEV_bb','3betEV_bb','3betEV_bestContinuation_bb'))
        data.extend([100*bb['mix'][0], 100*bb['mix'][1], 100*bb['mix'][2:].sum(axis=0),
                     bb['ev'][1], bb['ev'][2], replies[tag]['bestRaise']])
        cond = np.array(replies[tag]['conditional'])
        payoffs = np.array(replies[tag]['payoffs'])
        np.testing.assert_allclose(cond.sum(axis=0), 1, atol=1e-9)
        np.testing.assert_allclose((cond*payoffs).sum(axis=0), bb['ev'][2], atol=1e-5)
        if tag in ('base', 'both'):
            for i, move in enumerate(('Fold','Call','4bet','Jam')):
                header.extend([tag+'_BTN_'+move+'_pct', tag+'_BB_EV_if_'+move+'_bb'])
                data.extend([cond[i]*100,payoffs[i]])
    for tag in ('both','bothA','bothB'):
        header.append(tag + '_BB_3betpot_price_change_bb')
        data.append(np.array(prices[tag])[0] - prior[0])
    values = np.stack(data, axis=1)
    assert np.isfinite(values).all() and values.shape == (169,len(header)-1)
    with dest.open('w',newline='',encoding='utf-8-sig') as f:
        writer = csv.writer(f,lineterminator='\n')
        writer.writerow(header)
        for hand, row in zip(HANDS,values):
            writer.writerow([hand, *np.round(row,6)])
    diagnostic = []
    reach = np.array(ref['reach'])
    for s in (0,1):
        change = prices['both'][s] - prior[s]
        distance = np.abs(np.array(prices['bothA'][s]) - prices['bothB'][s])
        for current in (True, False):
            mask = (reach[s] > 0) == current
            diagnostic.append(dict(seat=['BB','BTN'][s], initial=current, classes=int(mask.sum()),
                                   delta=np.average(change[mask],weights=COUNT[mask]),
                                   panelDistance=np.average(distance[mask],weights=COUNT[mask])))
    return diagnostic


def boards(old, root, plan):
    census = load(old, plan, read(old / 'plan.json')['boards'], 'census')
    early, full = [load(root, plan, plan['boards'], k) for k in ('turn','river')]
    np.testing.assert_allclose(early['hands'][:,:,[0,2]], full['hands'][:,:,[0,2]], atol=1e-8)
    w = expansion(plan,plan['boards'],np.ones(32,bool)) * full['mass']
    w /= w.sum()
    rows = []
    for i,b in enumerate(plan['boards']):
        id_ = b['id']
        half = street(root / 'main' / id_ / 'sizes/river-80.json.gz')
        path = root / 'matched' / id_ / 'sizes/turn-160.json.gz'
        pair = json.loads(gzip.decompress(path.read_bytes()))
        match = pair['street']
        assert pair['horizon'] == dict(turn=dict(bets=[75], raisePot=[], jam=False), river=None)
        for key in ('source', 'board', 'pot', 'stack'):
            assert half[key] == match[key]
        assert half['source'] == plan['source'] and half['board'] == b['cards']
        assert match['result']['iterations'] == 160 and match['result']['combos'] == half['result']['combos']
        assert match['limits']['menu'] == half['limits']['menu']
        row = dict(board=''.join(b['cards']),texture=b['type'],panel='AB'[i//16], weight=w[i],
                   bbTurn=distribution(match['result']['nodes'][0]), bbTurn240=early['bb'][i],
                   bbRiver=full['bb'][i], btnAfterCheck=full['btn'][i],
                   evBB=full['ev'][i,0], gapPct=100*full['gain'][i].sum()/26.5,
                   gap80Pct=100*sum(half['result']['gain'])/26.5,
                   bb80=distribution(half['result']['nodes'][0]))
        if i < 16:
            k = list(census['ids']).index(id_)
            probe = root / 'srp' / id_ / 'sizes'
            trials = [street(probe / name / 'turn-240.json.gz') for name in ('turn-bets','turn-raises')]
            four = street(root / 'four' / id_ / 'sizes/turn-240.json.gz')
            assert all(s['source'] == plan['source'] and s['board'] == b['cards']
                       and s['result']['iterations'] == 240 for s in [*trials,four])
            assert all((s['pot'],s['stack']) == (5.5,97.5) for s in trials)
            assert (four['pot'], four['stack']) == (54.5,73)
            row['srpCB'] = [1-census['btn'][k,0], *[1-distribution(s['result']['nodes'][1])[0] for s in trials]]
            row['srpBtnEv'] = [census['ev'][k,1], *[s['result']['ev'][1] for s in trials]]
            row['srpGap'] = [census['gain'][k].sum(), *[sum(s['result']['gain']) for s in trials]]
            row['fourBB'] = distribution(four['result']['nodes'][0])
            assert four['result']['nodes'][0]['actions'][0]['next'] == 1
            row['fourBTN'] = distribution(four['result']['nodes'][1])
            row['fourGapPct'] = 100*sum(four['result']['gain'])/54.5
        rows.append(row)
    return rows


def board_table(rows, dest):
    with dest.open('w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f, lineterminator='\n')
        def menu(label):
            return [label + '_' + name + '_pct' for name in ('Check','B33','B75','B125')]
        writer.writerow(['board','texture','panel','sample_weight_pct',
                         *menu('3BP_BB_turn'), *menu('3BP_BB_river'), *menu('3BP_BTN_vs_check'),
                         '3BP_BB_EV_bb','gap80_pct','gap160_pct',
                         'SRP_BTN_CB_turn75_pct','SRP_BTN_CB_turn3_pct','SRP_BTN_CB_turn3_raise_pct',
                         *menu('4BP_BB'), *menu('4BP_BTN_vs_check')])
        for b in rows:
            extra = np.round(100*np.r_[b['srpCB'], b['fourBB'], b['fourBTN']],4) if 'srpCB' in b else ['']*11
            writer.writerow([b['board'], b['texture'], b['panel'], round(100*b['weight'],6),
                             *np.round(100*np.r_[b['bbTurn'], b['bbRiver'], b['btnAfterCheck']],4),
                             *[round(b[k],6) for k in ('evBB','gap80Pct','gapPct')], *extra])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ['old','root','chart','out']:
        parser.add_argument(arg,type=Path)
    a = parser.parse_args()
    plan = read(a.root / 'plan.json')
    chart = read(a.chart)
    a.out.mkdir(exist_ok=True, parents=True)
    result = dict(source=plan['source'], chart=chart['source'],
                  turn=summary(a.root, 'turn', chart), river=summary(a.root, 'river', chart),
                  boards=boards(a.old, a.root, plan), catch=read(a.root / 'catch.json'))
    board_table(result['boards'], a.out / 'feedback-three-boards-nl50-100.csv')
    result['prices'] = hand_table(a.root, a.out / 'feedback-three-hands-nl50-100.csv')
    local_differences(a.root, chart)
    save(a.out / 'feedback-three-nl50-100.json', rounded(result))
