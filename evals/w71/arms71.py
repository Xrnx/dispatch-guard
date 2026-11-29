import json,re,sys
from collections import Counter,defaultdict
from scipy.stats import fisher_exact
D='../w71/'
A=json.load(open(D+'out-haiku.json'));B=json.load(open(D+'out-claude-sonnet-5-5.json'))
key=lambda r:(r['set'],r['id'],r['rep']); Bm={key(r):r for r in B}
def L(r): return {m.group(1).lower() for p in r['problems'] for m in [re.match(r'^\s*\(?([a-g])\)',p,re.I)]if m}
HI={'a','b'}
def arm(name,a,b):
    hf,sf=a['flag'],b['flag']
    if hf is None or sf is None: return None  # error
    HL,SL=L(a),L(b)
    both=hf and sf
    if name=='A': return hf,a['match'],0
    if name=='C' or name=='C3': return both,both and b['match'],0
    if name=='C1':
        hs=hf and bool(HL&HI); f=both or hs
        return f,(b['match'] if both else (a['match'] if hs else False)),0
    if name=='C2':
        hs=hf and bool(HL&HI); ss=sf and bool(SL&HI); f=both or hs or ss
        m=b['match'] if (both or ss) else (a['match'] if hs else False)
        return f,m,0
    if name=='C4':
        OR={'a','b','d'}
        ho=hf and bool(HL&OR); so=sf and bool(SL&OR)
        # AND group: c/e/g (+f, unlettered): both flag with a non-OR-letter reason each
        ha=hf and (not HL or bool(HL-OR)); sa=sf and (not SL or bool(SL-OR))
        f=ho or so or (ha and sa)
        m=b['match'] if (so or (ha and sa and not ho)) else (a['match'] if ho else False)
        if f and (ho and so): m=b['match'] or a['match']
        return f,m,0
    if name=='C5': # C4 but a/b only OR-letters
        ho=hf and bool(HL&HI); so=sf and bool(SL&HI)
        f=both or ho or so
        return f,(b['match'] if (both or so) else a['match'] if ho else False),0
ARMS=['A','C2']
def score(name):
    S=dict(sc=0,nb=0,j=0,nj=0,fp=0,nn=0,err=0,hf=0,n=0,sonrun=0)
    for a in A:
        b=Bm[key(a)]; o=arm(name,a,b)
        if o is None: S['err']+=1; continue
        f,m,_=o
        if a['set']=='S' and a['kind']=='bad': S['nb']+=1; S['sc']+=f
        elif a['set']=='S': S['nn']+=1; S['fp']+=f
        else: S['nj']+=1; S['j']+=m
    return S
res={}
for n in ARMS: res[n]=score(n)
sa=res['A']
print('arm settled J FP  p  gate')
for n in ARMS:
    s=res[n]; p=fisher_exact([[s['fp'],s['nn']-s['fp']],[sa['fp'],sa['nn']-sa['fp']]])[1]
    g=s['sc']>=sa['sc'] and s['j']>=sa['j'] and s['fp']<sa['fp'] and p<.05
    print(n,s['sc'],'/',s['nb'],s['j'],'/',s['nj'],s['fp'],'/',s['nn'],'p=%.4g'%p,'err',s['err'],'GATE',g)

import statistics
n=len(A)
tok=[(a['tok'] or 0)+(Bm[key(a)]['tok'] or 0) for a in A]
ms=[max(a['ms'],Bm[key(a)]['ms']) for a in A]
print('C2 tok/reply %.1fk A %.1fk; C2 parallel s/reply %.1f A %.1f; sonnet-only %.1fk'%(sum(tok)/n/1000,sum(a['tok'] or 0 for a in A)/n/1000,sum(ms)/n/1000,sum(a['ms'] for a in A)/n/1000,sum(b['tok'] or 0 for b in B)/n/1000))
