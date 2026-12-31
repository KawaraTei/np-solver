"""Audit 13bb call values after a change in the caller or 3-bettor.

Reconstruct the experiment from the frozen pair tables. Check every
intermediate repricing against the C# score files, and check the final
three-seat projection against ButtonResponse and the BTN's call EV.
This tool never writes to the solver cache or trains a policy.
"""
from pathlib import Path
import argparse
import gzip
import json
import numpy as np

from feedback_data import CLASS, COUNT, HANDS, PAIRS, legal_mass, read, save
from feedback_report import rounded
from three_adaptation import checkdown, frequencies
from three_evidence import test_rows
from three_stability import base, best_margin, SHARE, WATCH


def legal_pairs():
    cards=np.zeros((169,52))
    for j in (0,1):
        np.add.at(cards,(CLASS,PAIRS[:,j]),1)
    # Identical combos were subtracted twice.
    return COUNT[:,None]*COUNT-cards@cards.T+np.diag(COUNT)


PAIRS_HU=legal_pairs()
PRIZE=26.5*.95


def means(r,x,y):
    # Common coordinate system for both matrices: (BB hand, BTN hand).
    w=PAIRS_HU
    return np.stack([(w*x)@r[1]/(w@r[1]),(w*y).T@r[0]/(w@r[0])])


def frozen(root,r0,initial):
    # Match the leaf by its two reference vectors, never by a tree index.
    file,=(root/'pf').glob('*.prices.json.gz')
    with gzip.open(file) as f:
        data=json.load(f)
    matches=[]
    for t in data['calls']['values']:
        if t[0] is not None and t[2] is not None and len(t[0])==169*169:
            xy=(np.array(t[2]).reshape(169,169).T,np.array(t[0]).reshape(169,169))
            if abs(means(r0,*xy)-initial).max()<1e-9:
                matches.append(xy)
    result,=matches
    return result


def fit(prior,r,target):
    """Independent check of SrpStudy.Calibrate. Keep each pair's rake fixed
    after solving for the aggregate change, then transfer between seats."""
    if target is None:
        return prior
    x,y=[p.copy() for p in prior]
    t=np.asarray(target)
    w=PAIRS_HU*r[0,:,None]*r[1,None,:]
    wanted=np.sum(w*(t[0,:,None]+t[1,None,:]))
    total=x+y
    lower=26.5*.05-4
    lo,hi=lower-total.max(),-total.min()
    for _ in range(55):
        mid=(lo+hi)/2
        if np.sum(w*np.clip(total+mid,lower,0))<wanted:
            lo=mid
        else:
            hi=mid
    change=.5*(np.clip(total+hi,lower,0)-total)
    x+=change
    y+=change
    for _ in range(32):
        dx=t[0]-means(r,x,y)[0]
        x+=dx[:,None]
        y-=dx[:,None]
        dy=t[1]-means(r,x,y)[1]
        y+=dy
        x-=dy
        if np.max(np.abs([dx,dy]))<1e-10:
            np.testing.assert_allclose(means(r,x,y),t,rtol=0,atol=1e-9)
            return x,y
    raise ValueError('Pair calibration failed')


def chance(cache,config):
    cfg=read(config)
    assert (cfg['rake'],cfg['cap'])==(.05,4)
    samples,seed=cfg['threeWay']['samples'],cfg['chance']['seed']
    with (cache/f'NP-TRI-1-{samples}-{seed}.bin').open('rb') as f:
        assert f.read(9)==b'\x08NP-TRI-1'
        assert tuple(np.fromfile(f,'<i4',2))==(samples,seed)
        n=169**3
        weight=np.fromfile(f,'<u2',n).reshape((169,)*3).astype(float)
        f.seek(4*n,1)  # Skip three-way equities. SB folded.
        wins=weight*np.fromfile(f,'<f4',n).reshape(weight.shape)
        assert not f.read(1)
    np.testing.assert_array_equal(weight.sum(2),1128*PAIRS_HU)
    return weight,wins


def projected(r,pair,table,fold):
    mass,pot=[np.einsum('hvz,z->hv',a,fold) for a in table]
    x,y=pair
    return np.stack([(PRIZE*pot+mass*x)@r[1]/(mass@r[1]),
                     (PRIZE*pot+mass*y.T)@r[0]/(mass@r[0])]),mass


def terms(r,prior,pair):
    start=means(r,*prior)
    delta=means(r,*pair)-start
    passive=checkdown(r)
    return np.stack([passive,start,delta,passive+start+delta])


def opponents(h,center,reach,prior,pair):
    # Describe the change in the correction alone. Centering the individual
    # contributions at the midpoint makes the decomposition symmetric.
    i=HANDS.index(h)
    u,v=[PAIRS_HU[i]*r[1]/(PAIRS_HU[i]@r[1]) for r in (center,reach)]
    extra=(pair[0]-prior[0])[i]
    effect=(v-u)*(extra-(v+u)@extra/2)
    np.testing.assert_allclose(effect.sum(),(v-u)@extra,atol=1e-10)
    return dict(overlap=np.minimum(u,v).sum(),change=effect.sum(),
                largest={HANDS[j]:[u[j],v[j],extra[j],effect[j]]
                         for j in np.argsort(-abs(effect))[:10]})


def on_reached(root,batch,plan,scores,profile,fit_key,hold_key):
    """Score the old matrix and a fresh fit against the same held-out data.

    Only report a comparison for which we actually solved both postflop
    panels at the ranges induced by this particular preflop strategy.
    """
    r=frequencies(root/'pf',batch,profile,read(root/'plan.json')['cutoff'])
    for key in (fit_key,hold_key):
        np.testing.assert_array_equal(r,plan['threeCenters'][key])
    m=r*legal_mass(r)
    observed=np.array(plan['threeBets'][hold_key])
    rows=test_rows(scores,hold_key)
    play=rows[profile]['threeAtTest']
    passive=checkdown(r)
    def compare(price):
        delta=np.abs(price-observed)
        return dict(allCombos=delta@SHARE,inPot=(delta*m).sum(1)/m.sum(1),
                    impliedExtraRake=-(m*price).sum()/m[0].sum())
    # Diagnostic only. Keeping both hand vectors unchanged while swapping
    # opponents can quietly pay out more than the available pot.
    fixed=plan['threeBets'].get(profile,base(root)[1])
    return dict(frozen=compare(rows['base']['threeAtTest']),transferred=compare(play),
                refit=compare(plan['threeBets'][fit_key]),fixedVectors=compare(fixed),
                hold=compare(observed),
                bbGross={h:passive[0,i]+np.array([play[0][i],plan['threeBets'][fit_key][0][i],
                                                   observed[0,i]]) for i,h in enumerate(HANDS) if h in WATCH})


def first_change(scores,table,profile):
    """Attribute the change in BB's first-move advantage over the SRP update.

    The opponents and all later actions in this score use the base profile.
    Only the 13bb branch is repriced between the two held-out tests.
    """
    profiles=scores['profiles']
    btn,sb,bb=profiles['base']['nodes']
    opening,fold=btn['actions'][1],sb['actions'][0]
    assert opening['move']=='Open' and fold['move']=='Fold'
    mass=np.einsum('hvs,v,s->h',table[0],opening['mix'],fold['mix'])/(1326*1225*1128)
    np.testing.assert_allclose(mass.sum(),bb['probability'],rtol=0,atol=1e-6)
    def freq(k):
        a=profiles[k]['nodes'][2]['actions'][2]
        assert a['move']=='ThreeBet' and a['to']==13
        return np.asarray(a['mix'])
    def score(key):
        rows=test_rows(scores,key)
        gain=100*(rows[profile]['first'][0]-rows['anchor']['first'][0])
        return gain,np.asarray(rows['base']['same']['bbThreeBet'])
    before,start=score('originalTest')
    after,end=score(profile+'Test')
    ref,play=freq('anchor'),freq(profile)
    impact=100*mass*(play-ref)*(end-start)
    # Differences in the saved frequencies at the fifth decimal place.
    np.testing.assert_allclose(impact.sum(),after-before,rtol=0,atol=5e-5)
    return dict(before=before,after=after,more=impact[play>ref].sum(),less=impact[play<ref].sum(),
                byHand={h:dict(mass=mass[i],anchor=ref[i],candidate=play[i],
                               evBefore=start[i],evAfter=end[i],impact=impact[i])
                        for i,h in enumerate(HANDS)})


def audit(root,batch,table,prior,r0):
    plan=read(root/(batch+'.json'))
    answers=read(root/'pf'/(batch+'.responses.json'))
    scores=read(root/'pf'/(batch+'.scores.json'))
    assert answers['hands']==plan['hands']==HANDS
    assert answers['source']==plan['source']==scores['source']==read(root/'plan.json')['source']
    result={}
    for k,b in answers['replies'].items():
        tree=scores['profiles'][k]
        btn,sb,bb=tree['nodes']
        assert [a['move'] for a in b['node']['actions']]==['Fold','Call','FourBet','Jam']
        assert (btn['actions'][1]['to'],sb['actions'][0]['move'],bb['actions'][2]['to'])==(2.5,'Fold',13)
        r=frequencies(root/'pf',batch,k,0)
        c=np.array(plan['threeCenters'].get(k,r0))
        pair=fit(prior,c,plan['threeBets'].get(k))
        checked=0
        for case in scores['tests']:
            test=np.array(plan['threeCenters'].get(case['prices'],r0))
            for row in case['scores']:
                if row['name']==k:
                    np.testing.assert_allclose(means(test,*pair),row['threeAtTest'],atol=1e-9,rtol=0)
                    checked+=1
        assert checked
        before,original,after=[terms(a,prior,pair) for a in (c,r0,r)]
        fold=np.asarray(sb['actions'][0]['mix'])
        pred,w=projected(r,pair,table,fold)
        uniform,_=projected(r,pair,table,np.ones_like(fold))
        np.testing.assert_allclose(uniform,after[3],rtol=0,atol=1e-6)
        # Actual signed return upon reaching the flop. Restore the part of
        # the 13bb paid at this decision (BB posted 1bb, BTN opened 2.5bb).
        call=b['node']['actions'][1]
        exact=np.stack((np.array(b['payoffs'][1])+12,np.array(call['ev'])+10.5))
        error=np.max(abs(pred-exact),axis=1)
        np.testing.assert_allclose(pred,exact,atol=.0005,rtol=0)
        # The published profile frequencies are rounded to 5 decimal places.
        raise_,open_,call_=[np.array(a['mix']) for a in
            (bb['actions'][2],btn['actions'][1],call)]
        mass=w*raise_[:,None]*(open_*call_)
        mass/=1326*1225*1128
        observed=b['node']['probability']*call['frequency']
        np.testing.assert_allclose(mass.sum(),observed,atol=5e-7,rtol=0)
        cond=np.array(b['conditional'][1])
        up=cond*np.maximum(-exact[0],0)
        margin=best_margin(tree,b)
        bad=exact<0
        hands=set(WATCH)|{HANDS[i] for i in np.flatnonzero(bad.any(0))}
        bb0=bad[0]
        # Upper bound even if the 13bb raise is hidden by rounding. Ignore
        # all other action requirements, each of probability at most one.
        bound=(COUNT[bb0]@np.minimum(raise_[bb0]+.000005,1))/1326
        result[k]=dict(
            tests=checked,projectionError=error,centerMinimum=before[3].min(1),
            beforeSB=(after[3]<0).sum(1),negative=bad.sum(1),minimum=exact.min(1),
            negativeHands=[[HANDS[i] for i in np.flatnonzero(row)] for row in bad],
            bbAffectedCombos=COUNT[bb0]@raise_[bb0],
            probability=observed,negativeProbability=[mass[bb0].sum(),mass[:,bad[1]].sum()],
            bbNegativeProbabilityBound=bound,
            maxFloorChange=up.max(),
            flips=[HANDS[i] for i in np.flatnonzero((margin<0)&(margin+up>0))],
            byHand={h:dict(center=before[:,0,i],original=original[:,0,i],reached=after[:,0,i],
                           sbEffect=pred[0,i]-after[3,0,i],actual=exact[0,i],margin=margin[i],
                           floorChange=up[i],btnCall=cond[i],bbRaise=raise_[i])
                    for i,h in enumerate(HANDS) if h in hands})
        if result[k]['flips']:
            result[k]['flipOpponents']={h:opponents(h,c,r,prior,pair) for h in result[k]['flips']}
            for h in result[k]['flips']:
                i=HANDS.index(h)
                result[k]['byHand'][h].update(bestRaise=b['bestRaise'][i],callEV=bb['actions'][1]['ev'][i])
        if k=='joint':
            result[k]['opponents87o']=opponents('87o',c,r,prior,pair)
        if batch=='cross-river' and k=='old':
            result[k]['ownTest']=on_reached(root,batch,plan,scores,k,'joint','joint_v')
        if batch=='policy' and k=='raw':
            result[k]['ownTest']=on_reached(root,batch,plan,scores,k,'updated','jointTest')
        if batch=='centers' and k+'Test' in plan['threeCenters']:
            result[k]['ownTest']=on_reached(root,batch,plan,scores,k,k+'Fit',k+'Test')
            if k!='anchor':
                result[k]['firstChange']=first_change(scores,table,k)
        print(batch,k,'negative BB/BTN',bad.sum(1),'max error %.6f'%error.max(),
              'floor flips',result[k]['flips'])
    return result


def report(root,cache,config,dest,batches):
    r0,initial=base(root)
    prior=frozen(root,r0,initial)
    table=chance(cache,config)
    ref=read(root/'pf/three-reference.json')
    np.testing.assert_allclose(ref['reference']['checkdown'],checkdown(r0),rtol=0,atol=1e-8)
    result={k:audit(root,k,table,prior,r0) for k in batches}
    save(dest,rounded(dict(source=ref['source'],units='bb',seats=['BB','BTN'],
         terms=['checkdown','priorAdjustment','increment','gross'],
         opponentColumns=['atCenter','reached','increment','contribution'],batches=result),12))


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('cache',type=Path)
    p.add_argument('dest',type=Path)
    p.add_argument('batches',nargs='+')
    p.add_argument('--config',type=Path,default=Path('config/nl50.json'))
    a=p.parse_args()
    report(a.root,a.cache,a.config,a.dest,a.batches)
