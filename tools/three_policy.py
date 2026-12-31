"""Prices for a 3-bet policy update. The public chart is never an input.

Use A+B (train) and V (hold) separately even when a common turn census
would be cheaper. Adjust a broad estimate with a paired change of ranges,
then add the measured river increment for that range.
"""
from pathlib import Path
import argparse
import numpy as np
from feedback_data import COUNT, HANDS, expansion, legal_mass, load, read, save
from feedback_three import collect, estimate
from feedback_report import rounded
from three_stability import base
from three_adaptation import collect_variant, original, prepare, ARMS

PARTS = ('fit','hold')
EPS = 0.02


def exploratory(root):
    r,_ = base(root)
    # The uniform component is a share of *combos*, not of hand classes.
    w = (1-EPS)*r/(r@COUNT)[:,None]+EPS/1326
    np.testing.assert_allclose(w@COUNT,1)
    w /= w.max(axis=1,keepdims=True)
    assert np.all(w>=read(root/'plan.json')['cutoff'])
    prepare(root,root/'explore',w,128)


def increment(plan,river,turn,mask,r):
    assert len(river)==len(turn)==len(mask)==len(plan['boards'])
    np.testing.assert_allclose(river[:,:,[0,2]],turn[:,:,[0,2]],rtol=1e-9,atol=1e-8)
    w=expansion(plan,plan['boards'],mask)
    return np.einsum('i,ish->sh',w,river[:,:,1]-turn[:,:,1])/legal_mass(r)


def primary(previous,root):
    r,prior=base(root)
    t=read(root/'stability.json')['threeBets']
    plan=read(previous/'plan.json')
    river=load(previous,plan,plan['boards'],'river')['hands']
    turn=collect(previous,plan,r,'turn',group='matched',steps=160)['hands']
    fit=increment(plan,river,turn,np.ones(32,bool),r)
    p=read(root/'deep.json')
    hold=increment(p,*[load(root,p,p['boards'],'deep-'+k)['hands'] for k in ('river','turn')],
                   np.ones(32,bool),r)
    first={k:t[k]+increment(plan,river,turn,np.arange(32)//16==i,r) for i,k in enumerate('AB')}
    out=dict(fit=t['train']+fit,hold=t['V']+hold,initial=prior,fitTurn=np.array(t['train']),
             holdTurn=np.array(t['V']),fitDelta=fit,holdDelta=hold,**first)
    shared=read(root/'bridge.json')['threeBets']
    for tag,d in [('orig',fit),('fresh',hold)]:
        np.testing.assert_allclose(d,np.subtract(shared[tag],shared['turn']),atol=1e-9)
    return out


def range_change(previous,root,folder,anchor,*,turn_only=False):
    # Only compare identical board selections. With the same ranges the
    # correction vanishes. This does not pair different rank triples.
    p,r,new=collect_variant(root,folder,'turn')
    fit=np.array(read(folder/'groups.json')['train'])
    r0,old=original(root,previous,p,'turn')
    prior=anchor['initial']
    priced={}
    if not turn_only:
        sub,r1,deep=collect_variant(root,folder,'river',64)
        same,r2,matched=collect_variant(root,folder,'turn',64,group='matched',steps=160)
        assert np.array_equal(r,r1) and np.array_equal(r,r2) and same==sub
    for part,mask in zip(PARTS,(fit,~fit)):
        dx=estimate(p,new['hands'],mask,r,prior)-estimate(p,old,mask,r0,prior)
        if turn_only:
            delta=anchor[part+'Delta']
        else:
            delta=increment(sub,deep['hands'],matched['hands'],mask[:64],r)
        priced[part+'Turn']=anchor[part+'Turn']+dx
        priced[part+'Delta']=delta
        priced[part]=priced[part+'Turn']+delta
    return r,priced


def adaptive_weight(full,prior,noise):
    signal2=(full-prior)**2
    return np.divide(signal2,signal2+noise**2,out=np.zeros_like(full),where=signal2+noise**2>0)


class Study:
    def __init__(self,previous,root):
        self.root=root
        self.spec=read(previous/'river.json')
        self.plan=read(root/'plan.json')
        assert self.spec['source']==self.plan['source'] and self.spec['hands']==HANDS
        self.prices={}
        self.centers={}
        self.tests=[]
        self.hold=[]
        self.single=['anchor']
        self.candidates=['base','anchor']

    def add(self,tag,price,center=None,*,srp=True,score=True):
        assert tag not in self.prices and tag not in ('base','anchor')
        if center is not None:
            self.centers[tag]=center.tolist()
        else:
            center=base(self.root)[0]
        # The postflop pot pays 1.325bb if checked down, 4bb at the cap.
        m=legal_mass(center)*center
        combined=float(np.sum(m*price)/m[0].sum())
        if not -2.675 <= combined <= 0:
            raise ValueError(f'Inconsistent incremental rake for {tag}: {combined}')
        self.prices[tag]=np.asarray(price).tolist()
        if srp:
            self.single.append(tag)
        if score:
            self.candidates.append(tag)
        else:
            self.hold.append(tag)

    def write(self,name):
        assert self.hold
        s=self.spec
        tests=[dict(prices=k,profiles=self.candidates) for k in self.hold]
        tests += [dict(prices=k,profiles=['base',k]) for k in self.candidates if k not in ('base','anchor')]
        out=dict(source=self.plan['source'],hands=HANDS,tests=tests,
                 models={k:s['models']['repeat'] for k in self.single},
                 centers={k:s['centers']['repeat'] for k in self.single},
                 threeBets=self.prices,threeCenters=self.centers)
        save(self.root/(name+'.json'),out)


def candidates(previous,root,orig):
    r,prior=base(root)
    full=orig['fit']
    noise=abs(orig['A']-orig['B'])/2
    weights=adaptive_weight(full,prior,noise)
    prices={}
    for k,f in [('quarter',.25),('half',.5),('full',1),('weighted',weights),
                ('inside',np.where(r>0,1,0)),('limited',np.where(r>0,1,.25))]:
        prices[k]=prior+f*(full-prior)
    diag={'weights':weights,'noise':noise,'initial':orig}
    centers={}
    for key in ARMS:
        centers[key],diag[key]=range_change(previous,root,root/'cross'/key,orig)
    # Sampling noise can be small even for a hand whose EV falls when
    # it becomes common. Change only the player's own range at each of
    # the two opponent ranges. No held-out observation enters this step.
    shock=[]
    for i,(own,other) in enumerate([('bb','btn'),('btn','bb')]):
        a=diag[own]['fit'][i]-orig['fit'][i]
        b=diag['joint']['fit'][i]-diag[other]['fit'][i]
        shock.append(np.sqrt((a*a+b*b)/2))
    diag['rangeShift']=np.array(shock)
    diag['rangeWeights']=adaptive_weight(full,prior,np.hypot(noise,diag['rangeShift']))
    prices['robust']=prior+diag['rangeWeights']*(full-prior)
    return prices,diag,centers


def policy(previous,root):
    orig=primary(previous,root)
    prior=orig['initial']
    prices,diag,centers=candidates(previous,root,orig)
    noise=diag['noise']
    study=Study(previous,root)
    study.add('raw',study.spec['threeBets']['repeat3'])
    for k,values in prices.items():
        study.add(k,values)
    # Separate the effects of a 3-bet update and the earlier SRP update.
    for k in ('quarter','half','full','weighted'):
        study.add(k+'Only',study.prices[k],srp=False)
    # Each split uses its own prices. The size of the disagreement is
    # symmetric. Neither the public chart nor V is used to set the weights.
    for part in 'AB':
        for k,c in [('full',1),('half',.5),('quarter',.25),
                    ('weighted',adaptive_weight(orig[part],prior,noise)),
                    ('robust',adaptive_weight(orig[part],prior,np.hypot(noise,diag['rangeShift'])))]:
            study.add(k+part,prior+c*(orig[part]-prior))
    study.add('originalTest',orig['hold'],score=False)
    for key in ARMS:
        center,values=centers[key],diag[key]
        if key=='joint':
            study.add('updated',values['fit'],center)
        study.add(key+'Test',values['hold'],center,score=False)
    # The uniform perturbation is evaluated at turn depth. Reuse the
    # original river increment to isolate its effect at that horizon.
    center,x=range_change(previous,root,root/'explore',orig,turn_only=True)
    study.add('explore',x['fit'],center)
    study.add('exploreTest',x['hold'],center,score=False)
    diag['explore']=x
    study.write('policy')
    save(root/'policy-data.json',rounded(diag,13))
    print('weights',diag['weights']@COUNT/1326,'incl. range change',diag['rangeWeights']@COUNT/1326)
    for k in [*ARMS,'explore']:
        print(k,[(abs(diag[k][s]-orig[s])@COUNT/1326).round(4) for s in PARTS])


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('previous',type=Path)
    p.add_argument('root',type=Path)
    p.add_argument('stage',choices=['explore','policy'])
    a=p.parse_args()
    if a.stage=='explore':
        exploratory(a.root)
    else:
        policy(a.previous,a.root)
