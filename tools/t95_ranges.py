"""Separate BB's KQ and T9 calls on T95 rainbow. No chart inputs."""
from copy import deepcopy
from pathlib import Path
import argparse
import csv
import gzip
import hashlib
import json
import numpy as np

from feedback_data import CARDS, CLASS, HANDS, PAIRS, read, save
from feedback_report import rounded
from feedback_reprice import prepare_ranges

ARMS=('base','kq','rest','all')
KQ=np.isin(np.array(HANDS),['KQs','KQo'])
T9=np.isin(np.array(HANDS),['T9s','T9o'])
TWO_PLUS=('TT','99','55','T9s','T9o','T5s','T5o','95s','95o')


def board_strength(btn,bb,cutoff):
    """Reweight legal deals only. No inference about how BTN would bet."""
    live=~np.isin(PAIRS,[CARDS.index(c) for c in ('Ts','9h','5d')]).any(axis=1)
    def weights(node,move):
        action,=[a for a in node['actions'] if a['move']==move]
        raw=np.asarray(action['mix'])[CLASS]*live
        return np.where(raw>=cutoff*raw.max(),raw,0)
    opening=weights(btn,'Open')
    calls=weights(bb,'Call')
    cards=np.bincount(PAIRS.ravel(),np.repeat(opening,2),minlength=52)
    mass=calls*(opening.sum()-cards[PAIRS].sum(axis=1)+opening)
    share=np.bincount(CLASS,mass,minlength=len(HANDS))/mass.sum()
    return dict(T9s=share[HANDS.index('T9s')],T9o=share[HANDS.index('T9o')],
                sets=share[np.isin(HANDS,['TT','99','55'])].sum(),
                twoPlus=share[np.isin(HANDS,TWO_PLUS)].sum())


def setup(root,baseline,library):
    before=read(baseline/'four.json')
    run=read(root/'pf/stability.scores.json')
    plan=dict(before,source=run['source'])
    assert before['boards'][0]['cards']==['Ts','9h','5d']
    assert before['menu']['flop']==dict(lead=[],cbet=[33,50,75,125],jam=False)
    original=run['profiles']['base']['nodes']
    updated=run['profiles']['all']['nodes']
    assert all(a['id']==b['id'] for a,b in zip(original,updated))
    for key,swap in [('kq',KQ),('rest',~KQ),('all',np.ones(len(KQ),bool)),('t9',T9),('withoutT9',~T9)]:
        nodes=deepcopy(original)
        for a,b in zip(nodes[2]['actions'],updated[2]['actions'],strict=True):
            assert a['move']==b['move'] and a['to']==b['to']
            a['mix']=np.where(swap,b['mix'],a['mix']).tolist()
        folder=root/'t95'/key
        # These three nodes are an input only. None of the stale node-level
        # averages are used in the analysis. StartBoard reads per-hand weights.
        if not (folder/'plan.json').exists():
            prepare_ranges(plan,folder,library,key,nodes)
        shifted=read(folder/'plan.json')
        entry,=read(folder/'data/index.json')['entries']
        data=(folder/'data'/entry['file']).read_bytes()
        assert hashlib.sha256(data).hexdigest()==shifted['source']==entry['digest']
        assert json.loads(data)['nodes']==nodes
        assert shifted==dict(plan,source=entry['digest'],parent=run['source'])
        assert nodes[:2]==original[:2]
        assert nodes[2]['actions'][1]['move']=='Call'
        print(key, 'KQ and T9', np.array(nodes[2]['actions'][1]['mix'])[KQ|T9])
    return plan


def observe(path,steps,stage,source):
    s=json.loads(gzip.decompress(path.read_bytes()))
    game=s['street']
    r=game['result']
    assert s['version']==2 and game['source']==source and r['iterations']==steps
    assert game['pot']==5.5 and game['stack']==97.5 and game['board']==['Ts','9h','5d']
    m=dict(bets=[75],raisePot=[],jam=False)
    assert s['horizon']==dict(turn=m,river=m if stage=='river' else None)
    assert game['limits']['menu']==dict(bets=[],raisePot=[50,100],jam=False,
                                       flop=dict(lead=[],cbet=[33,50,75,125],jam=False))
    assert (game['limits']['rake'],game['limits']['cap'],game['limits']['cutoff'])==(.05,4,.0005)
    bb0=r['nodes'][0]
    check,=bb0['actions']
    assert check['move']=='Check'
    btn=r['nodes'][check['next']]
    to=[a['to'] for a in btn['actions']]
    np.testing.assert_allclose(to,[0,1.82,2.75,4.13,6.88],atol=1e-9)
    ids=np.array(r['combos'][1])
    count=len(ids)
    freq=np.array([a['frequency'] for a in btn['actions']])
    mass=np.array(btn['mass'][:count])
    mix=np.array([a['mix'][:count] for a in btn['actions']])
    ev=np.array([a['ev'][:count] for a in btn['actions']])
    np.testing.assert_allclose(mix.sum(0),1,rtol=0,atol=1e-8)
    np.testing.assert_allclose(mix@mass,freq,rtol=0,atol=1e-8)
    np.testing.assert_allclose(((mix*ev)@mass).sum(),r['ev'][1],rtol=0,atol=1e-8)
    bb=r['nodes'][btn['actions'][-1]['next']]
    hands=np.array(HANDS)[CLASS[r['combos'][0]]]
    n=len(hands)
    q=np.array(bb['mass'][:n])
    folds,calls,small,large=bb['actions']
    assert [folds['move'],calls['move'],small['move'],large['move']]==['Fold','Call','Raise','Raise']
    action=np.array([x['mix'][:n] for x in bb['actions']])
    initialMass=np.array(bb0['mass'][:n])
    np.testing.assert_allclose([initialMass.sum(),q.sum()],[1,freq[-1]],atol=1e-8)
    rows={}
    for h in ('all','KQs','KQo','KJs','KJo','T6s','87s','T9s','T9o','55','twoPlus'):
        target=(hands==h) if h!='all' else np.ones(n,bool)
        if h=='twoPlus':
            target=np.isin(hands,TWO_PLUS)
        w=q*target
        if w.sum()>0:
            f,c,a,b=action@w/w.sum()
            rows[h]=dict(initial=initialMass@target,vs125=w.sum()/q.sum(),reply=[f,c,a+b],
                         raiseShare=action[2:].sum(axis=0)@w/(q.sum()*(small['frequency']+large['frequency'])))
    assert np.allclose(rows['all']['reply'][:2],[folds['frequency'],calls['frequency']])
    assert np.isclose(sum(rows['all']['reply']),1)
    return dict(n=steps,frequency=freq,cb=1-freq[0],ev=r['ev'][1],gapPct=sum(r['gain'])*100/5.5,
                replies=rows),(ids,mass,mix,ev)


def btn_hands(old,current):
    """Condition each BTN action on legal BB combos, keeping suits distinct
    until the blocker and policy terms have both been computed."""
    ids,mass,mix,ev=current
    group=CLASS[ids]
    values={}
    for i in np.unique(group):
        keep=group==i
        w=mass[keep]
        weight=w.sum()
        f=mix[:,keep]@w/weight
        v=ev[:,keep]@w/weight
        blocker=old[2][-1,keep]@(w-old[1][keep])
        policy=(mix[-1,keep]-old[2][-1,keep])@w
        values[HANDS[i]]=np.r_[weight,100*f,v,v[-1]-v[0],100*blocker,100*policy]
    data=np.array(list(values.values()))
    np.testing.assert_allclose(data[:,0]@data[:,1:6],100*(mix@mass),rtol=0,atol=1e-8)
    np.testing.assert_allclose(data[:,-2:].sum(),100*(mix[-1]@mass-old[2][-1]@old[1]),rtol=0,atol=1e-8)
    return values


def compare(root,baseline,library,dest,end,include_t9):
    plan=setup(root,baseline,library)
    cases={}
    hand_rows=[]
    baseline_report=read(Path('benchmarks/t95-nl50-100.json'))
    base_nodes=read(root/'pf/stability.scores.json')['profiles']['base']['nodes']
    assert baseline_report['source']==plan['source']
    for stage in ('turn','river'):
        record={}
        for arm in (ARMS+('t9','withoutT9') if include_t9 else ARMS):
            folder=baseline/'four' if arm=='base' else root/'t95'/arm
            source=plan['source'] if arm=='base' else read(folder/'plan.json')['source']
            trace=[]
            prior=None
            for n in (120,240,480,720,960):
                if n>end:
                    break
                path=folder/'t-nine/sizes'/f'{stage}-{n}.json.gz'
                data,current=observe(path,n,stage,source)
                ids,mass,mix,_=current
                if prior is not None:
                    assert np.array_equal(ids,prior[0])
                    np.testing.assert_allclose(mass,prior[1],rtol=0,atol=1e-12)
                    data['movement']=.5*(abs(mix-prior[2]).sum(0)@mass)
                prior=current
                trace.append(data)
            if arm=='base':
                old=current
                expected=next(t for t in baseline_report['review']['four-'+stage]['trace'] if t['n']==end)
                np.testing.assert_allclose(data['frequency'],[expected['frequency'][k]
                  for k in ('X','B33','B50','B75','B125')],atol=1e-8)
            assert np.array_equal(ids,old[0])
            details=btn_hands(old,current)
            if arm=='base' and end==960:
                for h,v in baseline_report['review']['four-'+stage]['examples'].items():
                    np.testing.assert_allclose(details[h][[0,5,11]]/[1,100,1],
                        [v['weight'],v['rate'],v['evGap']],rtol=0,atol=1e-8)
            hand_rows.extend([stage,arm,h,*row.round(9)] for h,row in details.items())
            for h in ['KQs','KQo']:
                assert (h in data['replies'])==(arm in ('kq','all','withoutT9'))
            for h in ['T9s','T9o']:
                assert (h in data['replies'])==(arm in ('t9','rest','all'))
            nodes=base_nodes if arm=='base' else read(folder/'data'/f'ranges-{arm}.json')['nodes']
            strength=board_strength(nodes[0],nodes[2],plan['cutoff'])
            for h in ('T9s','T9o','twoPlus'):
                np.testing.assert_allclose(strength[h],data['replies'].get(h,{}).get('initial',0),
                                           rtol=0,atol=1e-8)
            np.testing.assert_allclose(data['replies']['all']['raiseShare'],1,atol=1e-8)
            composition=old[2]@(mass-old[1])
            policy=(mix-old[2])@mass
            np.testing.assert_allclose(composition+policy,data['frequency']-old[2]@old[1],atol=1e-8)
            record[arm]=dict(trace=trace,strength=strength,blockerShift=composition,policyShift=policy,
                             movement=.5*(abs(mix-old[2]).sum(0)@mass))
            print(stage,arm,'CB,125%, change from weights, policy (pt)',
                  np.round(100*np.array([data['cb'],data['frequency'][-1],composition[-1],policy[-1]]),4))
        values=[v['trace'][-1]['frequency'] for v in record.values()]
        cases[stage]=dict(cases=record,interaction=values[3]-values[2]-values[1]+values[0])
        if include_t9:
            cases[stage]['t9Interaction']=values[3]-values[5]-values[4]+values[0]
    dest.mkdir(parents=True,exist_ok=True)
    save(dest/'t95-ranges-nl50-100.json',rounded(dict(source=plan['source'],**cases)))
    labels=['check','B33','B50','B75','B125']
    with (dest/'t95-ranges-nl50-100.csv').open('w',encoding='utf-8-sig',newline='') as f:
        out=csv.writer(f,lineterminator='\n')
        out.writerow(['through','BB_range','BTN_hand','weight',*[k+'_pct' for k in labels],
                      *[k+'_EV_bb' for k in labels],'B125_minus_check_bb',
                      'B125_blocker_contribution_pt','B125_policy_contribution_pt'])
        out.writerows(hand_rows)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('baseline',type=Path)
    p.add_argument('stage',choices=['plan','report'])
    p.add_argument('--library',type=Path,default=Path('library'))
    p.add_argument('--steps',type=int,choices=[120,240,480,720,960],default=960)
    p.add_argument('--t9',action='store_true',help='include the additional top two pair controls')
    a=p.parse_args()
    if a.stage=='plan':
        setup(a.root,a.baseline,a.library)
    else:
        dest=Path('benchmarks') if a.steps==960 and a.t9 else a.root/'t95'
        compare(a.root,a.baseline,a.library,dest,a.steps,a.t9)
