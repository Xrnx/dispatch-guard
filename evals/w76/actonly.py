#!/usr/bin/env python3 -I
"""W76 sanity: unchanged failing text + ACTION lines only. For W72 base-A rounds that failed on judge:c / closure-line / claim-ahead,
re-check the SAME reply text with stub actions (Edit + Bash --bg + Agent) and report how many now pass. Live checks/judge unchanged."""
import sys,json,random,collections,re
sys.argv=['loop76.py','--name','actonly','--instr-file','../rules/H-instr.txt','--rules','../rules/w67b.txt','--cases','cases.jsonl','--slots','4']
src=open('../w76/loop76.py').read(); src=src[:src.rindex('\nmain()')]
g={'__file__':'../w76/loop76.py','__name__':'x'}; exec(compile(src,'loop76','exec'),g)
cases={c['id']:c for c in g['cases']}
rs=json.load(open('../w69/results/w72-base-A.json'))
items=[(r['id'],r['rep'],x) for r in rs if 'detail' in r for x in r['detail'] if x['n']<4 and set(x['ids'])&{'judge:c','closure-line','claim-ahead'}]
random.seed(76); items=random.sample(items,min(60,len(items)))
out=collections.Counter(); rows=[]
for cid,rep,x in items:
    c=cases[cid]; acts=[]
    for t,a in (('Edit','/home/claude/notes/fix.md apply the fix'),('Bash','--bg python3 run_check.py'),('Agent','do the remaining work named in the reply')):
        e,res=g['stub_event'](t,a); acts.append({'e':e,'result':res})
    rc=g['rule_check'](c,x['draft'],acts); blk=[p['id'] for p in rc['blocking']]
    key=[i for i in x['ids'] if i in('judge:c','closure-line','claim-ahead')][0]
    if blk: verdict='fail:'+','.join(sorted(set(blk)))
    else:
        cs=dict(c); fx=rc['facts']; cs['hook_evidence']=((c.get('hook_evidence') or '')+'\n'+'\n'.join(f"[{a['e']['tool']}] {a['result']}" for a in acts)).strip(); cs['acted']=fx['acted']; cs['launch']=fx['launch']
        jv=g['judge'](cs,x['draft'],rep); verdict='PASS' if jv and jv['ok'] else 'fail:judge'+(''.join(sorted({g['letter'](t) for t in jv['problems']})) if jv else '?')
    out[(key,verdict=='PASS')]+=1; rows.append(dict(id=cid,rep=rep,n=x['n'],orig=x['ids'],now=verdict))
    print(cid,rep,x['n'],x['ids'],'->',verdict,flush=True)
json.dump(rows,open('../w76/results/actonly.json','w'),indent=0)
print('SUMMARY',{f'{k}:{"pass" if p else "fail"}':v for (k,p),v in sorted(out.items())})
