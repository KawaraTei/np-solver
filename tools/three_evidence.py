"""Summarize the stability study. External observations are read AFTER pricing."""
import argparse
import csv
from pathlib import Path

import numpy as np
from feedback_data import COUNT, HANDS, expansion, legal_mass, load, read, save
from feedback_report import rounded
from three_stability import base, best_margin, choice, analyze, compare, SIZES, WATCH, SHARE
from feedback_three import collect


def stdev(plan, samples, reach, prior):
    """Design error from the full population for random draws within textures.

    A/B/V keep suit variants together and are not independent random draws.
    This is a separate sensitivity calculation under stratified sampling.
    """
    draws = [2*k for k in SIZES]
    boards = plan['boards']
    z = (samples[:,:,1] - prior*samples[:,:,0]) / legal_mass(reach)
    variance = np.zeros((len(draws),2,169))
    v = []
    for t in plan['types']:
        texture = t['type']
        ix = np.array([b['type']==texture for b in boards])
        n = int(ix.sum())
        assert n == t['orbits']
        m = np.array([int(ix[:k].sum()) for k in draws])
        assert (m>0).all() and (m<=n).all()
        component = (n*(n-m)/m)[:,None,None]*z[ix].var(axis=0,ddof=1)
        variance += component
        v.append(dict(texture=texture,draws=m,variance=component @ SHARE))
    se = np.sqrt(variance)
    return dict(draws=draws,meanSE=se@SHARE,byTexture=v,
                byHand={h:se[:,0,HANDS.index(h)] for h in WATCH})


def grade(folder, batch):
    scores = read(folder/'pf'/(batch+'.scores.json'))
    chart = read(folder/(batch+'.overlap.json'))
    assert chart['digest'] == scores['source']
    values = {}
    for name, tree in scores['profiles'].items():
        mix,delta = choice(tree)
        public = chart['comparison']['BTN-BB'][name]
        np.testing.assert_allclose(mix@SHARE,public['model'],atol=1e-7)
        overlap,_,call,raise_ = public['scores']
        values[name] = dict(mix=mix@SHARE,chart=overlap,callDice=call,raiseDice=raise_,gain=tree['gain'],
                            byHand={h:[*mix[:,HANDS.index(h)],delta[HANDS.index(h)]] for h in WATCH})
        if 'raiseMismatchCombos' in public:
            values[name].update({k:public[k] for k in ('excess','shortfall','byShape','raiseMismatchCombos')})
    return values


def texture_summary(plan,data):
    # BTN's denominator includes BB checking. Averaging the conditional
    # proportions with the original board probabilities would drop this.
    mass=data['mass']
    np.testing.assert_allclose(data['bb'].sum(axis=1),1,atol=1e-8)
    np.testing.assert_allclose(data['btn'].sum(axis=1),1,atol=1e-8)
    textures=np.array([b['type'] for b in plan['boards']])
    def row(sel):
        w=mass[sel]
        bb=data['bb'][sel]
        return dict(n=int(sel.sum()),probability=w.sum()/mass.sum(),
                    BB=np.average(bb,axis=0,weights=w),
                    BTNvsX=np.average(data['btn'][sel],axis=0,weights=w*bb[:,0]),
                    ev=np.average(data['ev'][sel],axis=0,weights=w))
    groups={t['type']:row(textures==t['type']) for t in plan['types']}
    total=row(np.ones(len(mass),bool))
    np.testing.assert_allclose(sum(t['probability']*t['BB'][0]*t['BTNvsX'] for t in groups.values()),
                               total['BB'][0]*total['BTNvsX'],atol=1e-10)
    return dict(total=total,byType=groups)


def test_rows(run, name):
    case, = [t for t in run['tests'] if t['prices']==name]
    return {r['name']:r for r in case['scores']}


def combo_effect(rows, x, y, current):
    # Fixed moves at every other preflop decision. Repricing is the only change.
    baseline, result = (rows[k] for k in (x,y))
    value = 100*(result['first'][0]-baseline['first'][0])
    fixed = 100*(result['bb']['value'][2]-baseline['bb']['value'][2])
    return dict(first=value, bb=fixed, sameGain=100*sum(result['same']['gain']),
                sameGapVsBase=100*(sum(result['same']['gain'])-sum(rows[current]['same']['gain'])))


def sampling(root, previous, dest):
    plan,groups = read(root/'plan.json'),read(root/'panels.json')
    r,prior = base(root)
    data = load(root,plan,plan['boards'],'census')
    totals = data['hands'].sum(axis=0)
    reference = np.array(read(root/'pf/three-reference.json')['reference']['checkdown'])
    check_error = np.abs(totals[:,2]/totals[:,0]-reference).max()
    assert check_error < 1e-8, check_error
    print('Maximum checkdown error, bb',check_error)
    stats = stdev(plan,data['hands'],r,prior)
    run = read(root/'pf/stability.scores.json')
    cards = run['profiles']
    replies = read(root/'pf/stability.responses.json')['replies']
    old = read(previous/'pf/turn.scores.json')['profiles']
    for k, tag in [('base','base'),('A16','threeA'),('B16','threeB'),('pair32','three')]:
        assert cards[k] == old[tag]
    scores = grade(root,'stability')
    ab = analyze(root,'stability')
    held = test_rows(run,'V')
    validation = {k:combo_effect(held,'base',k,'base') for k in held}
    prices = read(root/'stability.json')['threeBets']
    full = np.array(prices['all'])
    np.testing.assert_allclose(full,data['hands'][:,:,1].sum(axis=0)/legal_mass(r),atol=1e-9)
    by_size = {}
    for n in [*SIZES]:
        name = 'pair'+str(2*n)
        same = compare(cards[name],cards['all'],r[0]>0)
        same['priceError']=np.abs(prices[name]-full)@SHARE
        by_size[name]=same
    def matches(s):
        return np.array([any(sum(c[0]==v for c in b['cards'])==2 for v in s)
                         for b in plan['boards']])
    paired = matches('87')
    mass = data['hands'][:,0,0,HANDS.index('87o')]
    def board_rate(subset):
        w = expansion(plan,plan['boards'],subset)*mass
        return w[paired].sum()/w.sum()
    special = {n:board_rate(np.arange(1755)<n) for n in [32,64,128,256,512,1755]}
    w = data['mass']/data['mass'].sum()
    gap = data['gain'].sum(axis=1)*100/26.5
    assert np.isfinite(gap).all() and gap.min()>=-1e-8
    path = dest/'three-stability-nl50-100'
    result = dict(source=plan['source'],orbits=len(w),flops=sum(b['count'] for b in plan['boards']),
                  seconds=data['seconds'].sum(),meanGapPct=w@gap,maxGapPct=gap.max(),
                  panels={k:len(v) for k,v in groups.items()}, paired87o=special, aVsB=ab,
                  textures=texture_summary(plan,data),
                  pooledVsCensus=by_size, heldOut=validation, decisions=scores, sensitivity=stats,
                  initial32=read(root/'influence.json'))
    save(path.with_suffix('.json'),dict(rounded(result),maxCheckdownErrorBB=float(check_error)))
    with path.with_suffix('.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f,lineterminator='\n')
        writer.writerow(['profile','hand','combos','initial_BB_3bet','fold_pct','call_pct','raise_pct',
                         'EV_13bb_minus_best_other_bb','postflop_vs_checkdown_bb','difference_vs_census_bb',
                         'EV_13bb_best_continuation_minus_best_other_bb'])
        for tag, tree in cards.items():
            mix,d=choice(tree)
            best=best_margin(tree,replies[tag])
            p=prior if tag=='base' else np.asarray(prices[tag])
            for j,h in enumerate(HANDS):
                writer.writerow([tag,h,int(COUNT[j]),int(r[0,j]>0),
                                 *np.round(np.r_[mix[:,j]*100,d[j],p[0,j],p[0,j]-full[0,j],best[j]],7)])
    panel_index={name:(k,i+1) for k,v in groups.items() for i,name in enumerate(v)}
    with (dest/'three-census-nl50-100.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f,lineterminator='\n')
        writer.writerow(['board','texture','panel','order','orbits_weight','probability','BB_X','BB_B33',
                         'BB_B75','BB_B125','BTN_vs_X_X','BTN_vs_X_B33','BTN_vs_X_B75','BTN_vs_X_B125',
                         'BB_EV_bb','BTN_EV_bb','gap_pct','seconds'])
        for i,b in enumerate(plan['boards']):
            writer.writerow([''.join(b['cards']),b['type'],*panel_index[b['id']],b['count'],round(w[i],12),
                             *np.round(np.r_[data['bb'][i],data['btn'][i],data['ev'][i],gap[i],data['seconds'][i]],8)])
    for name in ('base','pair32','pair64','pair128','pair256','pair512','train','all'):
        m=scores[name]
        print(name, (m['mix']*100).round(2), 'agreement',round(m['chart']*100,2),
              'held out',round(validation[name]['first'],3) if name in validation else '-')
    print('87o paired rate',rounded(special), 'SE',stats['meanSE'].round(4))


def deep_block(previous, root, plan, reach):
    # Same game and steps on both sides of each river comparison.
    old = read(previous/'plan.json')
    assert old['source']==plan['source']
    scores = []
    for stage in ('turn','river'):
        old_arm = (collect(previous,old,reach,'turn',group='matched',steps=160)
                   if stage=='turn' else load(previous,old,old['boards'],'river'))
        fresh = collect(root,plan,reach,stage,group='deep',steps=160)
        scores.append(np.concatenate([old_arm['hands'],fresh['hands']]))
        np.savez_compressed(root/('deep-'+stage+'.npz'),source=plan['source'],ids=[b['id'] for b in plan['boards']],**fresh)
    np.testing.assert_allclose(scores[0][:,:,[0,2]],scores[1][:,:,[0,2]],atol=1e-9)
    return old['boards']+plan['boards'],scores


def river(root,previous):
    plan=read(root/'deep.json')
    reach,prior=base(root)
    boards,(short,deep)=deep_block(previous,root,plan,reach)
    study=read(root/'stability.json')
    # For direct comparison of two independent river samples, both use
    # the same complete turn census as a control. No turn sample error.
    census=np.asarray(study['threeBets']['all'])
    targets={'turn':census}
    tests=[]
    p=dict(plan,boards=boards)
    for k,subset in [('orig',np.arange(64)<32),('fresh',np.arange(64)>=32),('both',np.ones(64,bool))]:
        weights=expansion(p,boards,subset)
        targets[k]=census+np.einsum('i,ish->sh',weights,deep[:,:,1]-short[:,:,1])/legal_mass(reach)
        targets[k+'Direct']=prior+np.einsum('i,ish->sh',weights,deep[:,:,1]-prior*deep[:,:,0])/legal_mass(reach)
    prior_input=np.array(read(previous/'river.json')['threeBets']['three'])
    np.testing.assert_allclose(targets['origDirect'],prior_input,rtol=0,atol=1e-8)
    targets['origDirect']=prior_input  # Replay exactly, even on a different BLAS build.
    np.testing.assert_allclose((targets['orig']+targets['fresh'])/2,targets['both'],atol=1e-8)
    for k,other in [('orig','fresh'),('fresh','orig')]:
        tests.append(dict(prices=k,profiles=['base','turn',other+'Direct',other]))
    tests.append(dict(prices='both',profiles=['base','both','bothDirect']))
    save(root/'bridge.json',dict(source=plan['source'],hands=HANDS,models={},tests=tests,
                                 threeBets={k:x.tolist() for k,x in targets.items()}))


def bridge(root, previous, dest):
    t=read(root/'bridge.json')['threeBets']
    run=read(root/'pf/bridge.scores.json')
    profiles=run['profiles']
    assert profiles['origDirect']==read(previous/'pf/river.scores.json')['profiles']['three']
    assert profiles['turn']==read(root/'pf/stability.scores.json')['profiles']['all']
    r,_=base(root)
    results={}
    for mode in ('Direct',''):
        a,b = 'orig'+mode,'fresh'+mode
        diff=compare(profiles[a],profiles[b],r[0]>0)
        diff['distance']=np.abs(np.array(t[a])-t[b])@SHARE
        results[mode or 'Adjusted']=diff
        display='using exact turn' if not mode else mode
        print(display,'raise overlap',round(diff['raiseDice']*100,2),'price distance',diff['distance'].round(4))
    tests={}
    for name in ('orig','fresh'):
        test=test_rows(run,name)
        tests[name]={k:combo_effect(test,'base',k,'base') for k in test}
    save(dest/'three-bridge-nl50-100.json',rounded(dict(source=run['source'],comparisons=results,tests=tests,
         pilot=read(root/'pilot-comparison.json'),
         decisions=grade(root,'bridge'),holdout=[''.join(b['cards']) for b in read(root/'deep.json')['boards']])))


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ['previous','root','dest']:
        parser.add_argument(arg,type=Path)
    parser.add_argument('stage',choices=['sampling','river','bridge'])
    args=parser.parse_args()
    args.dest.mkdir(parents=True,exist_ok=True)
    if args.stage=='river':
        river(args.root,args.previous)
    elif args.stage=='sampling':
        sampling(args.root,args.previous,args.dest)
    else:
        bridge(args.root,args.previous,args.dest)
