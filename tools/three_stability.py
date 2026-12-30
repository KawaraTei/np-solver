"""Measure variation in the BB decision from a change of sampled flops alone."""
import argparse
from pathlib import Path

import numpy as np

from feedback_data import COUNT, HANDS, expansion, legal_mass, load, read, save
from feedback_report import profile, rounded
from feedback_three import collect, estimate

SIZES = (16, 32, 64, 128, 256)
WATCH = ('87o','Q8o','T7o','77','A5s','KQo','54s','65s','76s','A8o','T9o')
SHARE = COUNT / 1326


def base(root):
    ref = read(root / 'pf/three-reference.json')
    assert ref['hands'] == HANDS and ref['source'] == read(root / 'plan.json')['source']
    r = np.array(ref['reference']['reach'])
    return r / r.max(axis=1,keepdims=True), np.array(ref['reference']['adjustment'])


def indexes(plan, panels):
    order = {b['id']: i for i,b in enumerate(plan['boards'])}
    return {k: np.array([order[x] for x in row]) for k,row in panels.items()}


def merge(root, previous, plan, reach, upto):
    """Only compress complete, validated chunks. Raw samples remain resumable."""
    boards = plan['boards']
    old = load(previous,plan,boards[:32],'turn')
    chunks = [old]
    lower = 32
    for upper in (64,128,256,512,768,1024,1280,1536,1755):
        if upper > upto:
            break
        subset = boards[lower:upper]
        name = f'chunk-{lower}-{upper}'
        path = root / (name+'.npz')
        if not path.exists():
            block = collect(root, dict(plan,boards=subset), reach, 'turn')
            np.savez_compressed(path, **block, source=plan['source'], ids=[b['id'] for b in subset])
            print('Turn EV checked through',upper,flush=True)
        chunks.append(load(root,plan,subset,name))
        lower = upper
    assert lower == upto
    merged = {k: np.concatenate([c[k] for c in chunks]) for k in old if k != 'source'}
    if upto == len(boards):
        np.testing.assert_allclose(merged['hands'][:,:,0].sum(axis=0), legal_mass(reach), rtol=1e-10)
        np.savez_compressed(root / 'census.npz', source=plan['source'], **merged)
    return merged


def mask(n, indices):
    out = np.zeros(n, dtype=bool)
    out[indices] = True
    return out


def price_samples(root, previous, upto):
    plan = read(root / 'plan.json')
    groups = indexes(plan, read(root / 'panels.json'))
    reach, prior = base(root)
    blocks = merge(root,previous,plan,reach,upto)
    p = dict(plan,boards=plan['boards'][:upto])
    def price(idx):
        return estimate(p, blocks['hands'], mask(upto,idx), reach, prior)
    targets = {}
    tests = []
    for n in SIZES:
        if 2*n > upto:
            break
        a,b = [side+str(n) for side in 'AB']
        for side in 'AB':
            targets[side+str(n)] = price(groups[side][:n])
        both = price(np.r_[groups['A'][:n],groups['B'][:n]])
        np.testing.assert_allclose((targets[a]+targets[b])/2,both,atol=1e-10)
        targets['pair'+str(2*n)] = both
        if n == 16:
            old = read(previous / 'turn.json')['threeBets']
            for side in 'AB':
                np.testing.assert_allclose(old['three'+side], targets[side+'16'], atol=1e-10)
        for x,y in ((a,b),(b,a)):
            tests.append(dict(prices=x, profiles=['base',y]))
    if upto == len(plan['boards']):
        for k,idx in groups.items():
            targets[k] = price(idx)
        targets['train'] = price(np.r_[groups['A'],groups['B']])
        targets['all'] = price(np.arange(upto))
        np.testing.assert_allclose(targets['all'],blocks['hands'][:,:,1].sum(axis=0)/legal_mass(reach),atol=1e-10)
        tests.append(dict(prices='V',profiles=['base',*[k for k in targets if k not in ('V','all')]]))
        tests.append(dict(prices='all', profiles=['base','all']))
    else:
        tests.append(dict(prices='pair32',profiles=['base',*[k for k in targets if k.startswith('pair')]]))
    batch = 'stability' if upto == 1755 else 'pilot'+str(upto)
    save(root/(batch+'.json'),dict(source=plan['source'],hands=HANDS,models={},tests=tests,
                                 threeBets={k:v.tolist() for k,v in targets.items()}))
    for n in SIZES:
        if 2*n <= upto:
            print(n,'A-B weighted absolute difference BB/BTN',
                  np.round(np.abs(targets['A'+str(n)]-targets['B'+str(n)])@SHARE,4))
    if upto == 1755:
        print('turn seconds',blocks['seconds'].sum(), 'gain pct pot',
              100*np.average(blocks['gain'].sum(axis=1),weights=blocks['mass'])/26.5)


def choice(tree):
    bb = profile(tree['nodes'][2])
    assert bb['moves'] == ['Fold','Call','ThreeBet','Jam'] and bb['to'][2] == 13
    mix = np.vstack((bb['mix'][:2],bb['mix'][2:].sum(axis=0)))
    ev = np.array(bb['ev'])
    return mix, ev[2]-ev[[0,1,3]].max(axis=0)


def best_margin(tree,reply):
    # After a very rare 3-bet the average BB continuation may be poor.
    # Freeze BTN and let BB optimize again after a 4-bet. Fold, call and
    # jam are terminal for BB in this preflop tree.
    ev=np.asarray(profile(tree['nodes'][2])['ev'])
    best=np.asarray(reply['bestRaise'])
    assert (best>=ev[2]-1e-5).all()  # displayed payoffs use five decimals
    return best-ev[[0,1,3]].max(axis=0)


def optimized_compare(trees,replies,left,right):
    a,b=[best_margin(trees[k],replies[k]) for k in (left,right)]
    flips=(a*b<0)&(np.minimum(abs(a),abs(b))>.05)
    return dict(flips=int(flips.sum()),distance=abs(a-b)@SHARE)


def compare(a, b, initial):
    x,dx = choice(a)
    y,dy = choice(b)
    def overlap(weights, k):
        common = np.minimum(x[k],y[k]) @ weights
        total = (x[k]+y[k]) @ weights
        return 2*common/total if total else None
    flip = (dx*dy < 0) & (np.minimum(np.abs(dx), np.abs(dy)) > .05)
    return dict(mass=np.stack([x@SHARE,y@SHARE]), same=np.minimum(x,y).sum(0)@SHARE,
                call=overlap(COUNT,1), raiseDice=overlap(COUNT,2),
                inside=overlap(COUNT*initial,2), outside=overlap(COUNT*~initial,2),
                flips=int(flip.sum()), outsideFlips=int(flip[~initial].sum()),
                evDistance=np.abs(dx-dy)@SHARE)


def display_compare(name, data):
    print(name,'call, raise, inside, outside, flips, EV diff',
          *[round(100*data[k],2) if data[k] is not None else '-' for k in ('call','raiseDice','inside','outside')],
          data['flips'],round(data['evDistance'],4))


def analyze(root, batch):
    solved = read(root/'pf'/(batch+'.scores.json'))
    replies = read(root/'pf'/(batch+'.responses.json'))['replies']
    r,_ = base(root)
    t = read(root/(batch+'.json'))
    assert solved['source'] == t['source']
    profiles = solved['profiles']
    rows = {}
    for key in [*map(str,SIZES),'']:
        left,right = 'A'+key, 'B'+key
        if right not in profiles:
            continue
        diff = compare(profiles[left],profiles[right],r[0]>0)
        diff['bestContinuation'] = optimized_compare(profiles,replies,left,right)
        ab = [np.array(t['threeBets'][k]) for k in (left,right)]
        diff['priceDistance'] = np.abs(ab[0]-ab[1]) @ SHARE
        if 'all' in t['threeBets']:
            diff['priceError'] = np.mean([np.abs(a-t['threeBets']['all']) @ SHARE for a in ab],axis=0)
        display_compare(key or 'complete panels',diff)
        rows[key or 'full'] = diff
    return rows


def influence(plan, previous, reach, prior):
    """Per-board contribution to the sampled correction vs the coarse prior."""
    boards = plan['boards'][:32]
    short = load(previous, plan, boards, 'turn')['hands']
    deep = load(previous, plan, boards, 'river')['hands']
    matched = collect(previous,dict(plan,boards=boards),reach,'turn',group='matched',steps=160)['hands']
    np.testing.assert_allclose(short[:,:,[0,2]], matched[:,:,[0,2]],atol=1e-8)
    np.testing.assert_allclose(deep[:,:,[0,2]], matched[:,:,[0,2]],atol=1e-8)
    w = expansion(plan, boards, np.ones(32,bool))
    def parts(block):
        return w[:,None,None]*(block[:,:,1]-prior*block[:,:,0])/legal_mass(reach)
    effect = parts(deep)
    bridge = parts(deep)-parts(matched)
    expected = read(previous/'river.json')['threeBets']['three']
    np.testing.assert_allclose(prior+effect.sum(axis=0),expected,atol=1e-9)
    activity = np.abs(bridge) @ SHARE
    rows = []
    for i,b in enumerate(boards):
        rows.append(dict(board=''.join(b['cards']), texture=b['type'], panel='AB'[i//16],
                         riverImpact=activity[i], riverDelta=bridge[i,0,HANDS.index('87o')],
                         BB={h:effect[i,0,HANDS.index(h)] for h in WATCH}))
    for h in ('87o','A5s','65s','77'):
        print(h,'largest contributions to evaluated 3bet pot, bb',
              [(x['board'],round(x['BB'][h],4)) for x in sorted(rows,key=lambda x:-abs(x['BB'][h]))[:4]])
    print('largest paired river effects',[(x['board'],x['riverImpact'].round(4)) for x in
                                         sorted(rows,key=lambda x:-x['riverImpact'].sum())[:5]])
    return rows


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('previous',type=Path)
    p.add_argument('root',type=Path)
    sub = p.add_subparsers(dest='stage',required=True)
    sub.add_parser('price').add_argument('upto',type=int)
    sub.add_parser('inspect').add_argument('batch')
    sub.add_parser('influence')
    args = p.parse_args()
    if args.stage == 'price':
        price_samples(args.root,args.previous,args.upto)
    elif args.stage == 'inspect':
        analyze(args.root,args.batch)
    else:
        rows = influence(read(args.root/'plan.json'),args.previous,*base(args.root))
        save(args.root/'influence.json',rounded(rows))


if __name__ == '__main__':
    main()
