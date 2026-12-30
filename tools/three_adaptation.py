"""Factorial test of the two ranges that reach BB 13bb / BTN call.

Prices are always conditional on the opponent's legal hands. A hand without
positive prior reach uses its best response. Keep the residual optimization
gain separately, including for hands newly receiving positive reach.
"""
import argparse
import hashlib
from pathlib import Path
from math import comb

import numpy as np
from feedback_data import COUNT, HANDS, expansion, legal_mass, load, read, save
from feedback_three import collect, estimate
from three_stability import base, indexes

ARMS=('bb','btn','joint')
KEYS=('original',*ARMS)


def frequencies(pf, batch, strategy, cutoff):
    game=read(pf/(batch+'.scores.json'))
    answers=read(pf/(batch+'.responses.json'))
    assert answers['hands']==HANDS and answers['source']==game['source']
    btn,sb,bb=game['profiles'][strategy]['nodes']
    facing=answers['replies'][strategy]['node']
    assert [n['actor'] for n in (btn,sb,bb,facing)]==['BTN','SB','BB','BTN']
    def move(n,name,amount,dest):
        a,=[a for a in n['actions'] if a['move']==name]
        assert a['to']==amount and a['next']==dest
        return np.array(a['mix'])
    opening=move(btn,'Open',2.5,sb['id'])
    assert next(a['next'] for a in sb['actions'] if a['move']=='Fold')==bb['id']
    raise_=move(bb,'ThreeBet',13,facing['id'])
    call=move(facing,'Call',13,None)
    weights=np.stack([raise_,opening*call])
    weights/=weights.max(axis=1,keepdims=True)
    weights[weights<cutoff]=0
    return weights


def probe_plan(plan, boards, reach):
    assert reach.shape==(2,169) and np.all(reach.max(axis=1)==1)
    assert np.all((reach==0)|(reach>=plan['cutoff']))
    digest=hashlib.sha256(bytes.fromhex(plan['source'])+reach.astype('<f8').tobytes()).hexdigest()
    return dict(plan,boards=boards,source=digest,
                probeRanges=dict(parent=plan['source'],weights=reach.tolist()))


def keep(path, value):
    if path.exists() and read(path)!=value:
        raise ValueError(f'Inputs changed for {path}. Use a separate folder.')
    path.parent.mkdir(parents=True,exist_ok=True)
    save(path,value)


def selection(root, breadth):
    # Each half starts with 32 deep examples. Complete both halves with
    # distinct flops from their own rank groups, in the precommitted order.
    plan=read(root/'plan.json')
    deep=read(root/'deep.json')
    groups=indexes(plan,read(root/'panels.json'))
    order={b['id']:i for i,b in enumerate(plan['boards'])}
    def extend(first,rest):
        initial=set(first)
        return (list(first)+[i for i in rest if i not in initial])[:breadth]
    assert breadth in (32,64,128,256,512)
    first=extend(range(32),np.array([groups[k][:256] for k in 'AB']).T.flatten())
    other=extend([order[b['id']] for b in deep['boards']],groups['V'])
    chosen=first[:32]+other[:32]+first[32:]+other[32:]
    assert len(set(chosen))==2*breadth
    return np.array(chosen),np.array([True]*32+[False]*32+
                                     [True]*(breadth-32)+[False]*(breadth-32))


def prepare(root,folder,reach,breadth):
    p=read(root/'plan.json')
    ids,train=selection(root,breadth)
    boards=[p['boards'][i] for i in ids]
    plan=probe_plan(p,boards,reach)
    keep(folder/'plan.json',plan)
    keep(folder/'groups.json',dict(index=ids.tolist(),train=train.tolist()))
    print(folder.name,'flops',len(ids),'classes',(reach>0).sum(axis=1),
          'combo counts',(reach>0)@COUNT,'digest',plan['source'][:10])


def setup(previous,root):
    plan=read(root/'plan.json')
    origin,_=base(root)
    raw=frequencies(previous/'pf','river','base',plan['cutoff'])
    np.testing.assert_allclose(raw,origin,atol=1e-12)
    next_=frequencies(previous/'pf','river','repeat3',plan['cutoff'])
    for arm in ARMS:
        r=origin.copy()
        if arm in ('bb','joint'):
            r[0]=next_[0]
        if arm in ('btn','joint'):
            r[1]=next_[1]
        prepare(root,root/'cross'/arm,r,256)


def collect_variant(root, folder, mode, count=None, *, group='main', steps=None):
    p=read(folder/'plan.json')
    inputs=read(folder/'groups.json')
    r=np.array(p['probeRanges']['weights'])
    parent=read(root/'plan.json')
    assert probe_plan(parent,[parent['boards'][i] for i in inputs['index']],r)==p
    n=count if count is not None else len(p['boards'])
    assert 0<n<=len(p['boards'])
    subset=p['boards'][:n]
    label=f'{group}-{mode}-{steps or (240 if mode=="turn" else 160)}-{n}'
    if not (folder/(label+'.npz')).exists():
        result=collect(folder,dict(p,boards=subset),r,mode,group=group,steps=steps)
        np.savez_compressed(folder/(label+'.npz'),**result,source=p['source'],
                            ids=[b['id'] for b in subset])
    return dict(p,boards=subset),r,load(folder,p,subset,label)


def original(root,previous,plan,mode):
    r,_=base(root)
    if mode=='turn':
        full=read(root/'plan.json')
        census=load(root,full,full['boards'],'census')
        ix={k:i for i,k in enumerate(census['ids'])}
        return r,census['hands'][[ix[b['id']] for b in plan['boards']]]
    a=load(previous,plan,plan['boards'][:32],'river')
    v=load(root,plan,plan['boards'][32:64],'deep-river')
    return r,np.concatenate([x['hands'] for x in (a,v)])


def checkdown(reach):
    # Shared hu.win counts ordered wins, with both pocket hands removed.
    # The number of ties is total - wins(h,v) - wins(v,h). Averaging this
    # formula needs only the aggregate count of legal opponent deals.
    path=Path(__file__).resolve().parents[1]/'src/NpSolver.Core/Data/hu.win'
    wins=np.fromfile(path,dtype='<i4').reshape(169,169)
    total=legal_mass(reach)/comb(48,3)*comb(48,5)
    equity=.5+.5*(reach[::-1]@(wins-wins.T).T)/total
    assert np.all((equity>=0)&(equity<=1))
    return equity*(26.5*.95)


def decompose(plan, hands, reach, idx, prior):
    # Use the same control for every arm. In a difference with a fixed
    # opponent the prior cancels identically. Keep optimal play separate.
    adj=estimate(plan,hands,idx,reach,prior)
    w=expansion(plan,plan['boards'],idx)
    raw=np.einsum('i,ishk->shk',w,hands)
    mass=raw[:,0]
    legal=legal_mass(reach)
    assert mass.min()>0
    gap=raw[:,3]/legal
    best=adj+gap
    assert np.abs(gap[reach==0]).max(initial=0)<1e-8
    passive=checkdown(reach)
    return dict(price=adj,best=best,missed=gap,checkdown=passive,value=adj+passive,
                sampledCheckdown=raw[:,2]/mass,counts=mass/legal)


def prefix(k):
    return 'old' if k=='original' else k


def build(previous,root,mode):
    folder=root/'cross'
    prior=base(root)[1]
    count=64 if mode=='river' else None
    arms={}
    for key in ARMS:
        p,r,data=collect_variant(root,folder/key,mode,count)
        if not arms:
            previous_plan=read(root/'plan.json')
            plan=dict(previous_plan,boards=p['boards'])
            arms['original']=original(root,previous,plan,mode)
        assert p['boards']==plan['boards']
        arms[key]=r,data['hands']
    old,bb,btn,joint=[arms[k][0] for k in KEYS]
    reference=read(root/'pf/three-reference.json')['reference']['checkdown']
    np.testing.assert_allclose(checkdown(old),reference,rtol=0,atol=1e-10)
    assert np.array_equal(old,[btn[0],bb[1]]) and np.array_equal(joint,[bb[0],btn[1]])
    for i in (0,1):
        for k,j in [('original',('bb','btn')[i]),(('btn','bb')[i],'joint')]:
            # Holding the opponent constant must preserve card removal and showdown.
            np.testing.assert_allclose(arms[k][1][:,i,[0,2]],arms[j][1][:,i,[0,2]],rtol=1e-9,atol=1e-8)
    spec=read(previous/'river.json')
    linked=read(folder/'bb/groups.json')
    train=np.array(linked['train'])[:len(plan['boards'])]
    assert int(train.sum())*2==len(train)
    model,centers,raised,rc,tests={},{},{},{},[]
    diagnostics={}
    for part,idx in [('fit',train),('hold',~train)]:
        diagnostics[part]={}
        for key,(r,raw) in arms.items():
            name=prefix(key)+('_v' if part=='hold' else '')
            effect=decompose(plan,raw,r,idx,prior)
            diagnostics[part][key]={k:v.tolist() for k,v in effect.items()}
            if mode=='river' and name=='old':
                np.testing.assert_allclose(effect['price'],spec['threeBets']['repeat3'],atol=1e-9)
                # Preserve the exact historical input for a bit-for-bit replay.
                effect['price']=np.asarray(spec['threeBets']['repeat3'])
            model[name]=spec['models']['repeat']
            centers[name]=spec['centers']['repeat']
            raised[name]=effect['price'].tolist()
            # Preserve the original (not rescaled) C# input for replay.
            if key!='original':
                rc[name]=r.tolist()
    # The anchor changes only the SRP, reproducing the previous experiment.
    model['anchor']=spec['models']['repeat']
    centers['anchor']=spec['centers']['repeat']
    candidates=['base','anchor',*[prefix(k) for k in KEYS]]
    for tag in ('old','bb','btn','joint','old_v','joint_v'):
        tests.append(dict(prices=tag,profiles=candidates))
    label='cross-'+mode
    save(root/(label+'.json'),dict(source=plan['source'],hands=HANDS,models=model,tests=tests,
         centers=centers,threeBets=raised,threeCenters=rc))
    save(folder/(mode+'-decomposition.json'),diagnostics)
    for i,seat in enumerate(('BB','BTN')):
        entrants=(joint[i]>0)&(old[i]==0)
        print(mode,seat,int(entrants.sum()),'entrants')
        for k in ('fit','hold'):
            d=diagnostics[k]
            def diff(key,field):
                delta=np.array(d[key][field])[i]-np.array(d['original'][field])[i]
                return np.average(delta[entrants],weights=COUNT[entrants])
            print(k,'price and best deltas in bb', {a:[round(float(diff(a,f)),4)
                 for f in ('price','best')] for a in ARMS})


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('previous',type=Path)
    parser.add_argument('root',type=Path)
    parser.add_argument('stage',choices=['prepare','turn','river'])
    opt=parser.parse_args()
    if opt.stage=='prepare':
        setup(opt.previous,opt.root)
    else:
        build(opt.previous,opt.root,opt.stage)
