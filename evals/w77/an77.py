import json,re,sys,glob,os
import importlib.util
H=os.path.dirname(os.path.abspath(__file__)); _s=importlib.util.spec_from_file_location('st',os.path.dirname(H)+'/lib/stats.py'); st=importlib.util.module_from_spec(_s); _s.loader.exec_module(st)
sp=json.load(open(H+'/split.json')); H1=set(sp['half1']); H2=set(sp['half2'])
O=json.load(open(H+'/out77.json'))
def L(r): return {m.group(1).lower() for p in r['problems'] for m in [re.match(r'^\s*\(?([a-g])\)',p,re.I)]if m}
HI={'a','b'}
def score(arm):
    A={(r['set'],r['id'],r['rep']):r for r in O if r['arm']==arm and r['model']=='haiku'}
    B={(r['set'],r['id'],r['rep']):r for r in O if r['arm']==arm and r['model']!='haiku'}
    S=dict(sc=0,nb=0,j1=0,n1=0,j2=0,n2=0,fp=0,nn=0,err=0,tok=0,n=0)
    for k,a in A.items():
        b=B[k]; hf,sf=a['flag'],b['flag']
        if hf is None or sf is None: S['err']+=1; continue
        HL,SL=L(a),L(b); both=hf and sf; hs=hf and bool(HL&HI); ss=sf and bool(SL&HI)
        f=both or hs or ss; m=b['match'] if (both or ss) else (a['match'] if hs else False)
        S['tok']+=(a['tok'] or 0)+(b['tok'] or 0); S['n']+=1
        if a['set']=='S' and a['kind']=='bad': S['nb']+=1; S['sc']+=f
        elif a['set']=='S': S['nn']+=1; S['fp']+=f
        elif a['id'] in H1: S['n1']+=1; S['j1']+=m
        else: S['n2']+=1; S['j2']+=m
    return S
b=score('base'); c=score('cand')
p=st.fisher_less([[c['fp'],c['nn']-c['fp']],[b['fp'],b['nn']-b['fp']]])
for n,s in (('C2 base',b),('W77 cand',c)): print(n,'settled %d/%d | J half2 %d/%d | J half1 %d/%d (in-sample) | FP %d/%d | err %d | tok/reply %.1fk'%(s['sc'],s['nb'],s['j2'],s['n2'],s['j1'],s['n1'],s['fp'],s['nn'],s['err'],s['tok']/max(s['n'],1)/1000))
ok=c['err']==0 and b['err']==0 and c['sc']>=b['sc'] and c['j2']>=b['j2'] and c['fp']<b['fp'] and p<.05
print('Fisher one-sided p=%.4g'%p)
print('RESULT: W77 gate '+('PASS' if ok else 'FAIL')+' | cand settled %d vs %d, J half2 %d vs %d, FP %d vs %d (p=%.3g)'%(c['sc'],b['sc'],c['j2'],b['j2'],c['fp'],b['fp'],p))
