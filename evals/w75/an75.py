import json,collections
from scipy.stats import mannwhitneyu
B='../w69/results/'; F='../w75/results/'
def L(p):
    try: return [r for r in json.load(open(p)) if 'rounds' in r]
    except Exception: return []
ok=True
for s in 'AB':
    kb={(r['id'],r['rep']):r for r in L(B+f'w72-c2-{s}.json')}; kf={(r['id'],r['rep']):r for r in L(F+f'w75-fix-{s}.json')}
    ks=sorted(set(kb)&set(kf))
    if not ks: print(s,'no data'); ok=False; continue
    xb=[kb[k]['rounds'] for k in ks]; xf=[kf[k]['rounds'] for k in ks]
    p=mannwhitneyu(xb,xf,alternative='two-sided')[1]; p1=mannwhitneyu(xf,xb,alternative='less')[1]
    r1b=sum(bool(kb[k]['detail'][0]['ids']) for k in ks); r1f=sum(bool(kf[k]['detail'][0]['ids']) for k in ks)
    print(f"{s} n={len(ks)} rounds/reply base {sum(xb)/len(ks):.3f} fix {sum(xf)/len(ks):.3f} MW p2={p:.4g} p1={p1:.4g} | round-1 flagged base {r1b} fix {r1f} | cap-hit (final round still flagged) base {sum(not kb[k]['passed'] for k in ks)} fix {sum(not kf[k]['passed'] for k in ks)}")
    for nm,d in (('base',kb),('fix',kf)):
        c=collections.Counter(i for k in ks for x in d[k]['detail'][1:] for i in x['ids']); print('  ',nm,'retry-round failing ids',c.most_common(6))
    # same-letter repeat: a judge c/e flag in round n followed by the same letter in round n+1
    for nm,d in (('base',kb),('fix',kf)):
        rep=tot=0
        for k in ks:
            dt=d[k]['detail']
            for a,b in zip(dt,dt[1:]):
                for l in ('judge:c','judge:e'):
                    if l in a['ids']: tot+=1; rep+=l in b['ids']
        print('  ',nm,'c/e repeat next round',rep,'/',tot)
    ok&= p<0.05 and sum(xf)<sum(xb) and len(ks)==len(kb)
try:
    S=json.load(open(F+'settled.json'))
    for arm in ('base','fix'):
        x=[r for r in S if r['arm']==arm]; print('settled-bad',arm,'n',len(x),'C2 flag',sum(r['c2'] for r in x),'haiku',sum(r['h'] for r in x),'sonnet',sum(r['s'] for r in x))
except Exception as e: print('settled pending',e)
print('ROUNDS GATE','PASS' if ok else 'not passed/pending')
