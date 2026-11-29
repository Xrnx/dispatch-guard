import json,sys,collections
from scipy.stats import mannwhitneyu
R='../w69/results/'
def L(n):
    try: return [r for r in json.load(open(R+n+'.json')) if 'rounds' in r]
    except Exception: return []
ok=True
for s in 'AB':
    b,f=L('w72-base-'+s),L('w72-c2-'+s)
    # pair on (id,rep) present in both
    kb={(r['id'],r['rep']):r for r in b}; kf={(r['id'],r['rep']):r for r in f}
    ks=sorted(set(kb)&set(kf)); xb=[kb[k]['rounds'] for k in ks]; xf=[kf[k]['rounds'] for k in ks]
    if not ks: print(s,'no data'); continue
    p=mannwhitneyu(xb,xf,alternative='two-sided')[1]
    print(s,'n paired',len(ks),'rounds/reply base',sum(xb)/len(ks),'fix',sum(xf)/len(ks),'cap-hit base',sum(not kb[k]['passed'] for k in ks),'fix',sum(not kf[k]['passed'] for k in ks),'MW p',p)
    for nm,d in (('base',kb),('fix',kf)):
        c=collections.Counter(i for k in ks for x in d[k]['detail'] for i in x['ids']); print(' ',nm,'failing ids',c.most_common(8))
    ok&= p<0.05 and sum(xf)<sum(xb)
print('GATE','PASS' if ok else 'not passed/pending')
