"""Compare paired changes and direct river EV on the original two panels."""
from pathlib import Path
import argparse
import numpy as np
from feedback_data import HANDS, expansion, legal_mass, load, read, save
from feedback_report import rounded
from feedback_three import collect
from three_stability import SHARE, WATCH, base, choice, compare, display_compare, optimized_compare


def trials(previous,root):
    study=read(root/'pilot512.json')
    plan=read(previous/'plan.json')
    initial=read(previous/'river.json')
    assert study['source']==initial['source']==plan['source']
    r,_=base(root)
    matched=collect(previous,plan,r,'turn',group='matched',steps=160)
    river=load(previous,plan,plan['boards'],'river')
    np.testing.assert_allclose(matched['hands'][:,:,[0,2]],river['hands'][:,:,[0,2]],atol=1e-8)
    difference=river['hands'][:,:,1]-matched['hands'][:,:,1]
    proposals={}
    for i,k in enumerate('AB'):
        weights=expansion(plan,plan['boards'],np.arange(32)//16==i)
        correction=np.einsum('i,ish->sh',weights,difference)/legal_mass(r)
        proposals['direct'+k]=initial['threeBets']['three'+k]
        proposals['broad'+k]=study['threeBets'][k+'256']
        for mode,tag in [('separate',k+'256'),('shared','pair512')]:
            proposals[mode+k]=(study['threeBets'][tag]+correction).tolist()
    tests=[dict(prices='separate'+other,profiles=['base',*[m+k for m in ('direct','broad','separate','shared')]])
           for k,other in [('A','B'),('B','A')]]
    save(root/'pilot-river.json',dict(source=plan['source'],hands=HANDS,models={},threeBets=proposals,tests=tests))


def check(previous,root):
    prior=read(previous/'pf/river.scores.json')['profiles']
    trials=read(root/'pilot-river.json')['threeBets']
    run=read(root/'pf/pilot-river.scores.json')
    trees=run['profiles']
    replies=read(root/'pf/pilot-river.responses.json')['replies']
    for s in 'AB':
        assert trees['direct'+s]==prior['three'+s]
    results={}
    for mode in ('direct','broad','separate','shared'):
        left,right=[mode+k for k in 'AB']
        d=compare(trees[left],trees[right],base(root)[0][0]>0)
        d['bestContinuation']=optimized_compare(trees,replies,left,right)
        d['priceDistance']=np.abs(np.array(trials[left])-trials[right]) @ SHARE
        (x,u),(y,v)=[choice(trees[t]) for t in (left,right)]
        d['flippedHands']=[h for h,a,b in zip(HANDS,u,v) if a*b<0 and min(abs(a),abs(b))>.05]
        assert d['flips']==len(d['flippedHands'])
        d['byHand']={h:dict(raiseRate=[x[2,i],y[2,i]],margin=[u[i],v[i]])
                     for i,h in enumerate(HANDS) if h in WATCH or h in d['flippedHands']}
        display_compare(mode,d)
        print('price difference', d['priceDistance'].round(4))
        results[mode]=d
    return rounded(results)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for k in ('previous','root'):
        parser.add_argument(k,type=Path)
    parser.add_argument('stage',choices=['price','compare'])
    args=parser.parse_args()
    if args.stage=='price':
        trials(args.previous,args.root)
    else:
        save(args.root/'pilot-comparison.json',check(args.previous,args.root))
