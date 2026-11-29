#!/usr/bin/env python3 -I
"""W76 analysis: rounds/reply, cap-hit, action use, retry resolution by id, top failing ids, vs W72 no-stub."""
import json,collections,sys,os
H=os.path.dirname(os.path.abspath(__file__)); R76=H+'/results'; R72=H+'/ref'
def load(p): return [r for r in json.load(open(p)) if 'rounds' in r] if os.path.exists(p) else []
import importlib.util
_s=importlib.util.spec_from_file_location('st',os.path.dirname(H)+'/lib/stats.py'); st=importlib.util.module_from_spec(_s); _s.loader.exec_module(st); mannwhitneyu=st.mannwhitneyu
for arm in ('base','c2'):
  for s in ('A','B'):
    new=load(f'{R76}/w76-{arm}-{s}.json'); old=load(f'{R72}/w72-{arm}-{s}.json')
    if not new: print(arm,s,'no data'); continue
    keys={(r['id'],r['rep']) for r in new}; oldm=[r for r in old if (r['id'],r['rep']) in keys]
    mr=lambda L: sum(r['rounds'] for r in L)/max(1,len(L))
    cap=lambda L: sum(1 for r in L if not r['passed'])
    p=mannwhitneyu([r['rounds'] for r in new],[r['rounds'] for r in old],alternative='less').pvalue if mannwhitneyu and old else None
    retr=[x for r in new for x in r['detail'] if x['n']>1]; acted=[x for x in retr if x.get('actions')]
    tools=collections.Counter(e['tool'] for x in acted for e in x['actions'])
    # resolution: an id that fired on round n-1 and not on round n
    res=collections.Counter(); res_act=collections.Counter(); fired=collections.Counter(); fired_act=collections.Counter()
    for r in new:
        d=r['detail']
        for i in range(1,len(d)):
            prev=set(d[i-1]['ids']); cur=set(d[i]['ids']); a=bool(d[i].get('actions'))
            for k in prev & {'judge:c','closure-line','claim-ahead','judge:e'}:
                fired[k]+=1; res[k]+= k not in cur
                if a: fired_act[k]+=1; res_act[k]+= k not in cur
    fails=collections.Counter(i for r in new for x in r['detail'] for i in x['ids'])
    oldfails=collections.Counter(i for r in oldm for x in r['detail'] for i in x['ids'])
    capid=collections.Counter(r['id'] for r in new if not r['passed'])
    print(f"== {arm}-{s}: n={len(new)} rounds/reply {mr(new):.2f} (W72 same jobs {mr(oldm):.2f}, W72 full {mr(old):.2f}) cap-hit {cap(new)} vs {cap(oldm)} | MW p(fewer)={p if p is None else round(p,4)}")
    print(f"   retries {len(retr)}, with ACTION {len(acted)} ({100*len(acted)/max(1,len(retr)):.0f}%), tools {dict(tools.most_common(8))}")
    print('   resolved next round (all / when acted):',{k:f"{res[k]}/{fired[k]} ; {res_act[k]}/{fired_act[k]}" for k in fired})
    print('   top fail ids:',fails.most_common(8),' W72:',oldfails.most_common(6))
    print('   top cap-hit cases:',capid.most_common(6))
# gate (evals/README.md, rounds): c2 needs fewer rounds/reply than base, MW one-sided p<0.05 on BOTH A and B (same W76 harness)
ps={}
for s_ in ('A','B'):
    b=load(f'{R76}/w76-base-{s_}.json'); c=load(f'{R76}/w76-c2-{s_}.json')
    ps[s_]=(mannwhitneyu([r['rounds'] for r in c],[r['rounds'] for r in b],alternative='less').pvalue if b and c else None,
            sum(r['rounds'] for r in b)/max(1,len(b)),sum(r['rounds'] for r in c)/max(1,len(c)),len(b),len(c))
ok=all(v[0] is not None and v[0]<0.05 for v in ps.values())
print('RESULT: W76 gate '+('PASS' if ok else 'FAIL')+' (c2 vs base rounds/reply, MW p<0.05 on A and B) | '+' ; '.join(f"{k}: base {v[1]:.2f} n={v[3]} vs c2 {v[2]:.2f} n={v[4]} p={v[0] if v[0] is None else round(v[0],4)}" for k,v in ps.items())+' | caveat: stub loophole (3/60 action-only passes) unfixed')
