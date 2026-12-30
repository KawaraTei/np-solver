"""Measure the two range changes on the same flops, including their interaction."""
from pathlib import Path
import argparse
import csv
import gzip
import json

import numpy as np
from feedback_data import CLASS, COUNT, HANDS, PAIRS, decision, expansion, hand_values, legal_mass, read, save
from feedback_report import rounded
from feedback_three import collect
from three_stability import base, best_margin, choice, compare, SHARE, WATCH
from three_adaptation import ARMS, KEYS, checkdown, keep, collect_variant, original
from three_evidence import grade, test_rows, combo_effect

# Two large influences on 87o and two different connected boards, all
# chosen on the old data before measuring any responses to the new ranges.
REPEAT = ['f-7s7h2s','f-ts8s8h','f-5s4s2h','f-8s6h4d']
SEATS = ('BB','BTN')


def repeats(root):
    cross=root/'cross'
    for key in KEYS:
        parent=root if key=='original' else cross/key
        p=read(parent/'plan.json')
        by_id={b['id']:b for b in p['boards'][:32]}
        keep(cross/key/'refine.json',dict(p,boards=[by_id[n] for n in REPEAT]))


def support(root):
    old=base(root)[0]
    new=np.array(read(root/'cross/joint/plan.json')['probeRanges']['weights'])
    return old,new


def memberships(before,after):
    return dict(enter=(before==0)&(after>0), keep=(before>0)&(after>0),
                exit=(before>0)&(after==0), absent=(before==0)&(after==0))


def gap_summary(data):
    w=data['mass']/sum(data['mass'])
    g=data['gain'].sum(axis=1)/26.5*100
    return dict(n=len(g),meanGapPct=w@g,maxGapPct=max(g),seconds=data['seconds'].sum())


def precision(previous,root):
    cross=root/'cross'
    repeats(root)
    old,new=support(root)
    report={}
    for key in KEYS:
        folder=cross/key
        if key=='original':
            p=read(previous/'plan.json')
            r,raw=original(root,previous,dict(p,boards=p['boards']+read(root/'deep.json')['boards']),'river')
            loc=[previous/'main']*32+[root/'deep']*32
            p=dict(p,boards=p['boards']+read(root/'deep.json')['boards'])
        else:
            p,r,data=collect_variant(root,folder,'river',64)
            raw=data['hands']
            loc=[folder/'main']*64
        j=[next(i for i,b in enumerate(p['boards']) if b['id']==n) for n in REPEAT]
        info={}
        for n in [80,160]:
            loss,ev,seconds=[],[],[]
            for parent,b in zip(loc,p['boards']):
                doc=json.loads(gzip.decompress((parent/b['id']/'sizes'/f'river-{n}.json.gz').read_bytes()))
                res=doc['street']['result']
                assert doc['street']['source']==p['source'] and res['iterations']==n
                loss.append(res['gain'])
                ev.append(res['ev'])
                seconds.append(doc['seconds'])
            info[n]=dict(gain=np.array(loss),seconds=np.array(seconds),
                         mass=raw[:,0,0]@r[0],ev=np.array(ev))
        q=read(folder/'refine.json')
        hi=collect(folder,q,r,'river',group='refine',steps=320)
        lo=raw[j]
        np.testing.assert_allclose(lo[:,:,[0,2]],hi['hands'][:,:,[0,2]],atol=1e-8)
        w=expansion(p,p['boards'],np.arange(64)<32)[j]
        change=np.einsum('i,ish->sh',w,hi['hands'][:,:,1]-lo[:,:,1])/legal_mass(r)
        mass=info[160]['mass']
        focused={k:v[j] for k,v in info[160].items()}
        entrants=[]
        for seat in (0,1):
            inside=memberships(old[seat],new[seat])['enter']
            entrants.append(np.average(change[seat,inside],weights=COUNT[inside]))
        report[key]=dict(steps80=gap_summary(info[80]),steps160=gap_summary(info[160]),
            evDrift80to160=np.average(np.abs(info[80]['ev']-info[160]['ev']),axis=0,weights=mass),
            focused160=gap_summary(focused),focused320=gap_summary(hi),priceShift=change,
            meanAbsShift=np.abs(change)@SHARE,entrantShift=entrants)
        print(key,'gap %',*[round(report[key][k]['meanGapPct'],4)
              for k in ('steps80','steps160','focused160','focused320')],
              'entrants (bb)', np.round(entrants,4))
    return dict(boards=REPEAT,arms=report)


def factors(d,seat,field):
    a,b,c,j=[np.array(d[k][field])[seat] for k in KEYS]
    return dict(start=a,bb=b-a,btn=c-a,interaction=j-b-c+a,joint=j-a)


def weighted(values,weights):
    return {k:float(v@weights/weights.sum()) for k,v in values.items()}


def impacts(root,mode,dest):
    old,new=support(root)
    diag=read(root/'cross'/(mode+'-decomposition.json'))
    result={}
    with (dest/f'three-response-{mode}-nl50-100.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f,lineterminator='\n')
        labels=['start','bb','btn','interaction','joint']
        writer.writerow(['split','seat','hand','combos','group','old_reach','new_reach',
            *[m+'_'+k+'_bb' for m in ('adjustment','best','missed','checkdown','value') for k in labels],
            *[k+'_sampled_checkdown_bb' for k in KEYS]])
        for part,d in diag.items():
            result[part]={}
            for i,seat in enumerate(SEATS):
                groups=memberships(old[i],new[i])
                series={k:factors(d,i,k) for k in ('price','best','missed','checkdown','value')}
                for k in labels:
                    np.testing.assert_allclose(series['price'][k]+series['missed'][k],series['best'][k],atol=1e-8)
                    np.testing.assert_allclose(series['price'][k]+series['checkdown'][k],series['value'][k],atol=1e-8)
                np.testing.assert_allclose(series['checkdown'][seat.lower()],0,atol=1e-9)
                np.testing.assert_allclose(series['checkdown']['interaction'],0,atol=1e-9)
                summary={}
                for group,mask in groups.items():
                    w=COUNT*mask
                    row=dict(classes=int(mask.sum()),combos=int(w.sum()))
                    for item,fields in series.items():
                        row[item]=weighted(fields,w)
                    if new[i]@w:
                        row['newWeighted']=weighted(series['price'],w*new[i])
                    summary[group]=row
                result[part][seat]=summary
                print(mode,part,seat,'entrants',rounded(summary['enter']['price'],4))
                for a,h in enumerate(HANDS):
                    tag,=[k for k,v in groups.items() if v[a]]
                    writer.writerow([part,seat,h,COUNT[a],tag,*np.round([old[i,a],new[i,a],
                        *[m[k][a] for m in series.values() for k in labels],
                        *[d[key]['sampledCheckdown'][i][a] for key in KEYS]],8)])
    return result


def rerun(previous,root,mode,dest):
    batch='cross-'+mode
    run=read(root/'pf'/(batch+'.scores.json'))
    replies=read(root/'pf'/(batch+'.responses.json'))['replies']
    profiles=run['profiles']
    prior=read(previous/'pf/river.scores.json')['profiles']
    assert profiles['base']==prior['base'] and profiles['anchor']==prior['repeat']
    if mode=='river':
        assert profiles['old']==prior['repeat3']
    rates=grade(root,batch)
    data=read(root/(batch+'.json'))['threeBets']
    initial,_=support(root)
    inside=initial[0]>0
    shift={k:compare(profiles['old'],p,inside) for k,p in profiles.items()}
    validation={}
    for tag,t in data.items():
        if tag not in {v['prices'] for v in run['tests']}:
            continue
        rows=test_rows(run,tag)
        # Rates in a profile are independent of which price tree grades it.
        # The EV and best response on this tree are not.
        validation[tag]={}
        for key,r in rows.items():
            errors=np.asarray(r['threeAtTest'])-t
            if key==tag:
                np.testing.assert_allclose(errors,0,atol=1e-8)
                np.testing.assert_allclose(sum(r['same']['gain']),profiles[key]['gain'],atol=1e-7)
            validation[tag][key]=dict(**combo_effect(rows,'anchor',key,'anchor'),
                                      postflopError=np.abs(errors)@SHARE)
        print(tag,'first vs anchor, bb/100',
              {k:round(m['first'],3) for k,m in validation[tag].items()})
    handlist={}
    with (dest/f'three-choices-{mode}-nl50-100.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f,lineterminator='\n')
        writer.writerow(['profile','hand','fold_pct','call_pct','raise_pct','EV_13bb_minus_best_other_bb',
            'EV_13_best_continuation_margin_bb',
            *[tag+'_'+k+'_bb' for tag in validation for k in ['13','call']]])
        for k,game in profiles.items():
            x,delta=choice(game)
            optimal=best_margin(game,replies[k])
            handlist[k]={}
            own={tag:test_rows(run,tag)[k]['same'] for tag in validation}
            for i,h in enumerate(HANDS):
                writer.writerow([k,h,*np.round(np.r_[x[:,i]*100,delta[i],optimal[i],
                    [s[v][i] for s in own.values() for v in ('bbThreeBet','bbCall')]],7)])
                if h in WATCH:
                    handlist[k][h]={tag:[s[v][i] for v in ('bbThreeBet','bbCall')] for tag,s in own.items()}
    return dict(decisions=rates,vsOld=shift,validation=validation,handEV=handlist)


def by_flop(previous,root,mode):
    # Keep BTN's range fixed. Both sides have the same legal opponent
    # mass, so even the control terms cancel board by board.
    folder=root/'cross/bb'
    n=64 if mode=='river' else 512
    p,r,changed=collect_variant(root,folder,mode,n)
    parent=read(root/'plan.json')
    assert p['probeRanges']['parent']==parent['source']
    r0,baseline=original(root,previous,dict(parent,boards=p['boards']),mode)
    np.testing.assert_allclose(changed['hands'][:,0,0],baseline[:,0,0],atol=1e-8,rtol=1e-10)
    assert np.array_equal(r[1],r0[1])
    diff=changed['hands'][:,0,1]-baseline[:,0,1]
    masks=np.array(read(folder/'groups.json')['train'][:n])
    panels={'fit':masks,'hold':~masks}
    if mode=='turn':
        panels.update(first32=np.arange(n)<32,second32=(np.arange(n)>=32)&(np.arange(n)<64))
    report={}
    for tag,mask in panels.items():
        w=expansion(p,p['boards'],mask)
        delta=w[:,None]*diff/legal_mass(r)[0]
        by_type={}
        for t in p['types']:
            ids=[j for j,b in enumerate(p['boards']) if b['type']==t['type']]
            by_type[t['type']]=delta[ids].sum(axis=0)
        np.testing.assert_allclose(sum(by_type.values()),delta.sum(axis=0),atol=1e-8)
        groups={}
        for hand in ('87o','Q8o','T7o','77','A5s','KQo','76s','65s','54s','entrants'):
            weights=(r[0]>0)*(r0[0]==0)*COUNT if hand=='entrants' else (np.array(HANDS)==hand)*COUNT
            weights=weights/weights.sum()
            v=delta@weights
            top=np.argsort(-np.abs(v))[:4]
            groups[hand]=dict(total=v.sum(),byType={k:g@weights for k,g in by_type.items()},
                largest={''.join(p['boards'][i]['cards']):v[i] for i in top})
        report[tag]=groups
    return report


def opponents_on_entry(root):
    """Who do the new hands face? Condition each on legal opponent combos."""
    old,new=support(root)
    report={}
    for i,seat in enumerate(SEATS):
        w=COUNT*memberships(old[i],new[i])['enter']
        w=w/w.sum()
        groups=memberships(old[1-i],new[1-i])
        sides={}
        for label,r in [('original',old),('changed',new)]:
            total=legal_mass(r)[i]
            rows={}
            for group,mask in groups.items():
                subset=r.copy()
                subset[1-i]*=mask
                if not subset[1-i].any():
                    continue
                mass=w*legal_mass(subset)[i]/total
                rows[group]=dict(share=mass.sum(),value=mass@checkdown(subset)[i]/mass.sum())
            avg=w@checkdown(r)[i]
            np.testing.assert_allclose(sum(g['share'] for g in rows.values()),1,atol=1e-10)
            np.testing.assert_allclose(sum(g['share']*g['value'] for g in rows.values()),avg,atol=1e-10)
            sides[label]=dict(groups=rows,value=avg)
        report[seat]=sides
    return report


def trips_example(previous,root,mode,key,*,refine=False):
    """BTN reactions if BB holds 87o on a paired seven, before and after.

    Force each lead for every live 87o combo. Condition on legal *preflop*
    opponents, not on the posterior BTN mass under a particular BB policy.
    The original BB strategy has no 87o at all.
    """
    plan=read(root/'cross/bb/plan.json')
    parent=read(root/'plan.json')
    assert parent['source']==plan['probeRanges']['parent']
    board,=[b for b in plan['boards'] if b['id']==key]
    first=key in {b['id'] for b in read(previous/'plan.json')['boards']}
    start=previous/'main' if first else root/('main' if mode=='turn' else 'deep')
    after=root/'cross/bb/main'
    n=240 if mode=='turn' else 160
    if refine:
        assert key in REPEAT and mode=='river'
        start=root/'cross/original/refine'
        after=root/'cross/bb/refine'
        n=320
    i=HANDS.index('87o')
    raw=base(root)[0]
    r=np.array(plan['probeRanges']['weights'])
    assert np.array_equal(raw[1],r[1]) and raw[0,i]==0 and r[0,i]>0
    results={}
    for label,path,reach,source in [('original',start,raw,parent),('bb',after,r,plan)]:
        doc=json.loads(gzip.decompress((path/key/'sizes'/f'{mode}-{n}.json.gz').read_bytes()))
        street=doc['street']
        result=street['result']
        assert street['source']==source['source'] and street['board']==board['cards']
        assert result['iterations']==n and board['cards'][:2]==['7s','7h']
        live=CLASS[doc['prices'][0]['combos']]
        scale=reach[:,live].max(axis=1,keepdims=True)
        mass,edge,passive,gap=hand_values(doc,board,reach/scale,bb_bets=True)[0][0,:,i]
        holes=np.array(doc['prices'][0]['combos'])[live==i]
        bb,btn=map(np.asarray,result['combos'])
        legal=(PAIRS[holes,None,:,None]!=PAIRS[None,btn,None,:]).all(axis=(2,3))
        w=legal.sum(axis=0)*reach[1,CLASS[btn]]
        np.testing.assert_allclose(w.sum()*board['count'],mass*scale[1,0],rtol=1e-9)
        replies={}
        leads=result['nodes'][0]['actions']
        for tag,a in zip(('X','B33','B75','B125'),leads,strict=True):
            response=result['nodes'][a['next']]
            assert response['actor']==1
            mix=np.array([m['mix'][:len(btn)] for m in response['actions']])
            replies[tag]=mix@(w/w.sum())
            np.testing.assert_allclose(replies[tag].sum(),1,atol=1e-8)
        m,mix,_=decision(result['nodes'][0],len(bb))
        seven=np.array(['7' in HANDS[j] for j in CLASS[bb]])
        p75=m*mix[:,2]
        actions=None
        if reach[0,i]>0:
            which=CLASS[bb]==i
            actions=np.average(mix[which],axis=0,weights=m[which])
        results[label]=dict(passive=passive/mass,ev=(edge+passive)/mass,
            best=(edge+passive+gap)/mass,btnReplies=replies,lead87o=actions,
            seven=m@seven,lead75=p75.sum(),sevenAfter75=p75@seven/p75.sum())
    np.testing.assert_allclose(results['original']['passive'],results['bb']['passive'],atol=1e-9)
    return results


def summarize(previous,root,mode,dest):
    effects=impacts(root,mode,dest)
    choices=rerun(previous,root,mode,dest)
    n=64 if mode=='river' else 512
    runs={k:gap_summary(collect_variant(root,root/'cross'/k,mode,n)[2]) for k in ARMS}
    breakdown=by_flop(previous,root,mode)
    for split in ('fit','hold'):
        np.testing.assert_allclose(breakdown[split]['entrants']['total'],
                                   effects[split]['BB']['enter']['price']['bb'],atol=1e-9)
    ids=read(root/'cross/bb/plan.json')['boards'][:n]
    groups=read(root/'cross/bb/groups.json')['train'][:n]
    report=dict(source=read(root/'plan.json')['source'],runs=runs,effects=effects,
                BBchangeByFlop=breakdown,**choices,
                flops={name:[''.join(b['cards']) for b,flag in zip(ids,groups) if flag==sel]
                       for name,sel in [('fit',True),('hold',False)]})
    report['trips87o']={key:trips_example(previous,root,mode,key) for key in ('f-7s7h2s','f-7s7h5d')}
    if mode=='river':
        report['opponentsOnEntry']=opponents_on_entry(root)
        report['precision']=precision(previous,root)
        report['precision']['trips87o']=trips_example(previous,root,mode,'f-7s7h2s',refine=True)
    save(dest/f'three-response-{mode}-nl50-100.json',rounded(report))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ('previous','root','dest'):
        parser.add_argument(arg,type=Path)
    parser.add_argument('stage',choices=['prepare','turn','river'])
    args=parser.parse_args()
    if args.stage=='prepare':
        repeats(args.root)
    else:
        args.dest.mkdir(parents=True,exist_ok=True)
        summarize(args.previous,args.root,args.stage,args.dest)
