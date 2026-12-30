"""Repeat the turn experiment without drawing any ranks from the test set.

Within each of A and B shuffle the orbits of each texture independently.
The depths are nested. Seeds share their draw pools and are a sensitivity
check, not a collection of independent replications.
"""
import argparse
from pathlib import Path
import numpy as np
from feedback_data import HANDS, load, read, save
from feedback_report import rounded
from feedback_three import estimate
from three_stability import base, compare, indexes, mask, SHARE
from three_evidence import combo_effect, test_rows

SEEDS = (1931, 2701, 5179, 8209)
DEPTHS = (32, 128, 256)


def draw(root):
    plan = read(root/'plan.json')
    groups = indexes(plan,read(root/'panels.json'))
    types = np.array([b['type'] for b in plan['boards']])
    selections = {}
    for seed in SEEDS:
        rng = np.random.Generator(np.random.PCG64(seed))
        for key in 'AB':
            order = groups[key].copy()
            for t in plan['types']:
                same = types[order] == t['type']
                order[same] = rng.permutation(order[same])
            assert set(order)==set(groups[key])
            for n in DEPTHS:
                assert np.array_equal(types[order[:n]],types[groups['A'][:n]])
                selections[f'{key}{n}s{seed}']=order[:n]
    assert not set(np.concatenate(list(selections.values()))) & set(groups['V'])
    return selections


def propose(root):
    plan = read(root/'plan.json')
    r,prior = base(root)
    h = load(root,plan,plan['boards'],'census')['hands']
    t = read(root/'stability.json')
    targets = {'V':t['threeBets']['V']}
    for k,sel in draw(root).items():
        targets[k] = estimate(plan,h,mask(len(h),sel),r,prior).tolist()
    tests = [dict(prices='V',profiles=['base',*list(targets)[1:]])]
    save(root/'redraw.json',dict(source=plan['source'],hands=HANDS,models={},tests=tests,threeBets=targets))


def report(root,dest):
    r,_ = base(root)
    rerun = read(root/'pf/redraw.scores.json')
    initial = read(root/'pf/stability.scores.json')
    scores = rerun['profiles']
    assert scores['base']==initial['profiles']['base']
    values = read(root/'redraw.json')['threeBets']
    v = test_rows(rerun,'V')
    assert v['base']==test_rows(initial,'V')['base']
    out = {}
    for n in DEPTHS:
        rows=[]
        for seed in SEEDS:
            a,b = [f'{k}{n}s{seed}' for k in 'AB']
            item = compare(scores[a],scores[b],r[0]>0)
            diff = np.abs(np.array(values[a])-values[b]) @ SHARE
            rows.append(dict(seed=seed,priceDistance=diff,**item,
                             first=[combo_effect(v,'base',k,'base')['first'] for k in (a,b)]))
        out[n]=rows
        for key in ('raiseDice','outside','call','flips','evDistance','first'):
            data=np.array([d[key] for d in rows])
            print(n,key,'min median max',np.round([data.min(),np.median(data),data.max()],4))
    save(dest/'three-redraw-nl50-100.json',rounded(dict(source=rerun['source'],pairs=out)))


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('stage',choices=['plan','price','report'])
    p.add_argument('dest',type=Path,nargs='?',default=Path('benchmarks'))
    a=p.parse_args()
    if a.stage=='price':
        propose(a.root)
    elif a.stage=='report':
        report(a.root,a.dest)
    else:
        for k,v in draw(a.root).items():
            print(k,len(v),v[:3])
