"""Re-solve postflop at the actual ranges created by candidate updates.

Solve these ranges on both fit and held-out boards. Only the fit half is
used for the next strategy. The held-out half evaluates all strategies,
including the policy that led to each pair of ranges.
"""
from pathlib import Path
import argparse
import numpy as np

from feedback_data import HANDS, legal_mass, read, save
from feedback_report import rounded
from three_stability import base, compare, WATCH
from three_adaptation import frequencies, prepare
from three_evidence import test_rows
from three_policy import Study, primary, range_change
from three_policy_report import movement

# Choose by the experimental design, not by the scores on a reference chart.
VARIANTS=('quarter','full','weighted','robust')
CHECKS=('anchor',*VARIANTS)


def reach(root,batch,key):
    cutoff=read(root/'plan.json')['cutoff']
    return frequencies(root/'pf',batch,key,cutoff)


def setup(root):
    for k in CHECKS:
        r=reach(root,'policy',k)
        prepare(root,root/'reprice'/k,r,128)


def centers(previous,root):
    orig=primary(previous,root)
    first=read(root/'policy.json')
    study=Study(previous,root)
    for k in VARIANTS:
        study.add(k,first['threeBets'][k])
    study.add('originalTest',orig['hold'],score=False)
    for k in CHECKS:
        r,values=range_change(previous,root,root/'reprice'/k,orig)
        assert np.array_equal(reach(root,'policy',k),r)
        study.add(k+'Fit',values['fit'],r,score=False)
        study.add(k+'Test',values['hold'],r,score=False)
    study.write('centers')


def second(previous,root):
    centers=read(root/'centers.json')
    run=read(root/'pf/centers.scores.json')
    first=read(root/'pf/policy.scores.json')['profiles']
    assert all(first[k]==v for k,v in run['profiles'].items())
    study=Study(previous,root)
    diag=read(root/'policy-data.json')
    rates={'quarter':.25,'full':1.,'weighted':np.asarray(diag['weights']),
           'robust':np.asarray(diag['rangeWeights'])}
    for k in VARIANTS:
        study.add(k,centers['threeBets'][k])
        # Evaluate all old prices at the NEW opponent's distribution before
        # mixing them. Do not treat a change of opponent as a change of EV.
        fit=k+'Fit'
        rows=test_rows(run,fit)
        r=reach(root,'policy',k)
        new=np.asarray(centers['threeBets'][fit])
        old=np.asarray(rows['base']['threeAtTest'])
        current=np.asarray(rows[k]['threeAtTest'])
        replaced=old+rates[k]*(new-old)
        study.add(k+'Next',replaced,r)
        study.add(k+'Damped',(current+replaced)/2,r)
    for test in ('originalTest',*[k+'Test' for k in CHECKS]):
        center=centers['threeCenters'].get(test)
        study.add(test,centers['threeBets'][test],None if center is None else np.array(center),score=False)
    study.write('second')


def validation_components(r,values,at_test,initial,orig):
    """Compare the two samples at one fixed pair of reached ranges.
    Signed errors add across streets. Absolute differences need not."""
    mass=r*legal_mass(r)
    delta_turn=values['fitTurn']-values['holdTurn']
    delta_river=values['fitDelta']-values['holdDelta']
    delta=values['fit']-values['hold']
    np.testing.assert_allclose(delta_turn+delta_river,delta,rtol=0,atol=1e-9)
    def mean_abs(x):
        return (mass*abs(x)).sum(1)/mass.sum(1)
    profiles={}
    for i,seat in enumerate(('BB','BTN')):
        new=(initial[i]==0)&(r[i]>0)
        w=mass[i]*new
        profiles[seat]=dict(entered=new.sum(),share=w.sum()/mass[i].sum())
        if w.sum()>0:
            profiles[seat]['change']={part:w@(values[part][i]-at_test[i])/w.sum()
                                      for part in ('fit','hold')}
            # Each term here is above checking down against the opponent
            # for that particular solve. The other comparison ('change')
            # first transports the prior model to the new opponent.
            profiles[seat]['rangeEffect']={part:w@(values[part][i]-orig[part][i])/w.sum()
                for part in ('fitTurn','holdTurn','fitDelta','holdDelta','fit','hold')}
    return dict(turn=mean_abs(delta_turn),riverIncrement=mean_abs(delta_river),
                total=mean_abs(delta),entrants=profiles,
                bb={h:[at_test[0,j],values['fit'][0,j],values['hold'][0,j],
                       delta_turn[0,j],delta_river[0,j]]
                    for j,h in enumerate(HANDS) if h in WATCH})


def assess(previous,root,dest):
    report=read(dest/'three-second-nl50-100.json')
    runs={k:read(root/'pf'/(k+'.scores.json')) for k in ('policy','centers','second')}
    orig=primary(previous,root)
    initial=base(root)[0]
    spec=read(root/'centers.json')
    info={}
    for k in CHECKS:
        policy=runs['second']['profiles'][k]
        assert all(r['profiles'][k]==policy for r in runs.values())
        v=report['validation'][k+'Test']
        info[k]=dict(onOriginal=report['validation']['originalTest'][k],own=v[k])
        r,values=range_change(previous,root,root/'reprice'/k,orig)
        np.testing.assert_array_equal(r,reach(root,'policy',k))
        for part,tag in [('fit','Fit'),('hold','Test')]:
            np.testing.assert_allclose(values[part],spec['threeBets'][k+tag],rtol=0,atol=1e-10)
        at_test=np.array(test_rows(runs['centers'],k+'Test')[k]['threeAtTest'])
        info[k]['components']=validation_components(r,values,at_test,initial,orig)
        print(k,'gain over anchor, deviation gain on own test',
              round(v[k]['vsAnchor'],4),round(v[k]['sameGain'],4))
        if k=='anchor':
            continue
        for step in ('Next','Damped'):
            tag=k+step
            s=reach(root,'second',tag)
            comparison=compare(policy,runs['second']['profiles'][tag],initial[0]>0)
            info[k][step]=dict(move=comparison,overlap=movement(r,s),own=v[tag])
            print(tag, 'overlap and gap on previous test',movement(r,s).round(4),round(v[tag]['sameGain'],4))
    report['iterations']=rounded(info)
    save(dest/'three-second-nl50-100.json',report)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('previous',type=Path)
    parser.add_argument('root',type=Path)
    parser.add_argument('stage',choices=['plan','centers','second','assess'])
    parser.add_argument('dest',type=Path,nargs='?',default=Path('benchmarks'))
    args=parser.parse_args()
    if args.stage=='plan':
        setup(args.root)
    elif args.stage=='assess':
        assess(args.previous,args.root,args.dest)
    else:
        {'centers':centers,'second':second}[args.stage](args.previous,args.root)
