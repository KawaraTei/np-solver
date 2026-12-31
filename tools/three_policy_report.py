"""Out-of-sample evaluations, kept separate from the price experiment."""
import argparse
import csv
from pathlib import Path
import numpy as np

from feedback_data import COUNT, HANDS, legal_mass, read, save
from feedback_report import rounded
from three_stability import base, best_margin, choice, compare, optimized_compare, SHARE, WATCH
from three_adaptation import frequencies
from three_evidence import grade, test_rows, combo_effect
from t95_ranges import board_strength


def observed_error(rates,reference,reach):
    # Conditional on this test opponent. The first pair of errors weights
    # all 1,326 hands. The second uses the hands actually in this pot.
    err=np.abs(np.asarray(rates)-reference)
    m=reach*legal_mass(reach)
    return dict(allCombos=err@SHARE,inPot=(err*m).sum(axis=1)/m.sum(axis=1))


def margin_at_test(tree,reply,same):
    """Freeze the strategy of both opponents on this tree. Only the call
    leaf changes after 13bb, so BB's optimal response to a 4-bet adds the
    same amount to the old and new raise EVs. Jam and fold are terminal."""
    ev=np.array([a['ev'] for a in tree['nodes'][2]['actions']])
    before=np.sum(np.multiply(reply['conditional'],reply['payoffs']),axis=0)
    np.testing.assert_allclose(before,ev[2],rtol=0,atol=5.1e-6)
    option=np.asarray(reply['bestRaise'])-before
    assert option.min()>=-1e-8
    best_other=np.maximum.reduce([ev[0],same['bbCall'],ev[3]])
    return same['bbThreeBet']+option-best_other


def evaluation(p,run,replies,tag,r0):
    reach=np.asarray(p['threeCenters'].get(tag,r0))
    target=p['threeBets'][tag]
    outcome=test_rows(run,tag)
    out={}
    for k,row in outcome.items():
        errors=observed_error(row['threeAtTest'],target,reach)
        tree=run['profiles'][k]
        mix=np.array(tree['nodes'][2]['actions'][2]['mix'])
        gap=margin_at_test(tree,replies[k],row['same'])
        # Count off by >0.05bb in either direction without offsetting
        # missed raises on one hand with excessive raises on another.
        result13=dict(missed=COUNT@((1-mix)*(gap>.05)),excess=COUNT@(mix*(gap<-.05)),
                      byHand={h:gap[HANDS.index(h)] for h in WATCH})
        result=combo_effect(outcome,'base',k,'base')
        result['vsAnchor']=result['first']-outcome['anchor']['first'][0]*100
        result['gainBySeat']=100*np.asarray(row['same']['gain'])
        result['priceError']=errors
        result['decision13']=result13
        out[k]=result
    return out


def movement(a,b):
    # Overlap of conditional distributions (unlike the raw action Dice).
    share=[x*COUNT/(x@COUNT)[:,None] for x in (a,b)]
    return np.minimum(*share).sum(axis=1)


def paired_changes(root,data,r0):
    """Effect on EV above a checkdown, with the turn census split kept separate."""
    r1=np.asarray(read(root/'cross/joint/plan.json')['probeRanges']['weights'])
    effects={}
    for seat,name in enumerate(('BB','BTN')):
        old,new=r0[seat]>0,r1[seat]>0
        groups={'enter':~old&new,'keep':old&new,'exit':old&~new,'absent':~old&~new}
        report={'turnOnly':{}}
        for period in ('fit','hold'):
            start=np.asarray(data['initial'][period])[seat]
            diff={k:np.asarray(data[k][period])[seat]-start for k in ('bb','btn','joint','explore')}
            diff['interaction']=diff['joint']-diff['bb']-diff['btn']
            def values(w):
                return {k:x@w/w.sum() for k,x in diff.items()}
            report[period]=dict(group={k:values(COUNT*b) for k,b in groups.items()},
                byHand={h:{k:x[HANDS.index(h)] for k,x in diff.items()} for h in WATCH})
            # The uniform probe reuses the old river increment. To compare
            # it with a real range change, hold both studies at turn depth.
            w=COUNT*groups['enter']
            t=period+'Turn'
            report['turnOnly'][period]={k:np.average(
                np.subtract(data[k][t][seat],data['initial'][t][seat]),weights=w)
                for k in ('explore',name.lower())}
        report['weights']={}
        for k,mask in dict(all=np.ones_like(old),**groups).items():
            report['weights'][k]={m:np.average(np.asarray(data[m])[seat,mask],weights=COUNT[mask])
                                  for m in ('noise','weights','rangeShift','rangeWeights')}
        effects[name]=report
    return effects


def summarize(previous,root,dest,batch):
    p=read(root/(batch+'.json'))
    run=read(root/'pf'/(batch+'.scores.json'))
    trees=run['profiles']
    replies=read(root/'pf'/(batch+'.responses.json'))['replies']
    prior=read(previous/'pf/river.scores.json')['profiles']
    assert trees['base']==prior['base'] and trees['anchor']==prior['repeat']
    if 'raw' in trees:
        assert trees['raw']==prior['repeat3']
    r0,initial=base(root)
    summary=grade(root,batch)
    tests={}
    for t in run['tests']:
        key=t['prices']
        if key not in trees:
            tests[key]=evaluation(p,run,replies,key,r0)
        else:
            row=test_rows(run,key)[key]
            np.testing.assert_allclose(row['threeAtTest'],p['threeBets'][key],rtol=0,atol=1e-8)
            np.testing.assert_allclose(sum(row['same']['gain']),trees[key]['gain'],rtol=0,atol=1e-7)
            np.testing.assert_allclose(margin_at_test(trees[key],replies[key],row['same']),
                                       best_margin(trees[key],replies[key]),rtol=0,atol=5.1e-6)
    data=read(root/'policy-data.json')
    weights=np.array(data['weights'])
    standard={}
    holdout={k:test_rows(run,k) for k in tests}
    saved={}
    cutoff=read(root/'plan.json')['cutoff']
    for name,tree in trees.items():
        r=frequencies(root/'pf',batch,name,cutoff)
        saved[name]=r
        standard[name]=dict(vsBase=compare(trees['base'],tree,r0[0]>0),
            vsAnchor=compare(trees['anchor'],tree,r0[0]>0),active=(r>0).sum(axis=1),
            composition=movement(r0,r),
            t95FixedBTN=board_strength(trees['base']['nodes'][0],tree['nodes'][2],cutoff))
        print(name,*(round(100*x,2) for x in [*summary[name]['mix'][1:],summary[name]['chart']]),
              'first relative to anchor',np.round([t[name]['vsAnchor'] for t in tests.values()],3),
              'gap',np.round([t[name]['sameGain'] for t in tests.values()],3))
    stability={}
    for k in trees:
        if k+'A' not in trees or k+'B' not in trees:
            continue
        stability[k]=compare(trees[k+'A'],trees[k+'B'],r0[0]>0)
        stability[k]['bestContinuation']=optimized_compare(trees,replies,k+'A',k+'B')
    path=dest/f'three-{batch}-nl50-100'
    report=dict(source=run['source'],decisions=summary,change=standard,validation=tests,stability=stability)
    if batch=='policy':
        report['pairedChanges']=paired_changes(root,data,r0)
    save(path.with_suffix('.json'),rounded(report))
    with path.with_suffix('.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f,lineterminator='\n')
        writer.writerow(['model','hand','combos','fold_pct','call_pct','raise_pct',
             'EV_13_minus_best_other_bb','relative_BB_13','relative_BTN_open_call','noise_bb',
             'reliability_weight','own_range_shift_bb','range_adjusted_weight',
             'BB_increment_vs_checkdown_bb','EV_13_best_continuation_margin_bb',
             *[tag+'_'+a+'_bb' for tag in tests for a in ['13','call','13_best_continuation_margin']]])
        for k,tree in trees.items():
            mix,margin=choice(tree)
            optimized=best_margin(tree,replies[k])
            price=np.asarray(p['threeBets'].get(k,initial))
            values=[]
            for outcomes in holdout.values():
                same=outcomes[k]['same']
                values.extend([same['bbThreeBet'],same['bbCall'],margin_at_test(tree,replies[k],same)])
            values=np.asarray(values)
            for i,h in enumerate(HANDS):
                writer.writerow([k,h,COUNT[i],*np.round(np.r_[mix[:,i]*100,margin[i],saved[k][:,i],
                    data['noise'][0][i],weights[0,i],data['rangeShift'][0][i],
                    data['rangeWeights'][0][i],price[0,i],optimized[i],
                    values[:,i]],8)])


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ('previous','root','dest'):
        parser.add_argument(arg,type=Path)
    parser.add_argument('batch',nargs='?',default='policy')
    args=parser.parse_args()
    args.dest.mkdir(parents=True,exist_ok=True)
    summarize(args.previous,args.root,args.dest,args.batch)
