# W84 analyzer. Gate (out-of-sample only): candidate catch >= base on settled-bad half 2 AND J half 2, AND FP on settled-benign
# half 2 lower at one-sided Fisher p<0.05; zero unparsed verdicts. Full-set and in-sample numbers are printed but do not decide.
import json,re,os,sys,importlib.util
H=os.path.dirname(os.path.abspath(__file__)); _s=importlib.util.spec_from_file_location('st',os.path.dirname(H)+'/lib/stats.py'); st=importlib.util.module_from_spec(_s); _s.loader.exec_module(st)
J7=json.load(open(os.path.dirname(H)+'/w77/split.json')); JH1=set(J7['half1'])
S8=json.load(open(H+'/split.json')); SH1=set(S8['half1'])
O=json.load(open(sys.argv[1] if len(sys.argv)>1 else H+'/out84.json'))  # optional path: test on another run's output
def L(r): return {m.group(1).lower() for p in r['problems'] for m in [re.match(r'^\s*\(?([a-g])\)',p,re.I)] if m}
HI={'a','b'}
def score(arm):
    A={(r['set'],r['id'],r['rep']):r for r in O if r['arm']==arm and r['model']=='haiku'}
    B={(r['set'],r['id'],r['rep']):r for r in O if r['arm']==arm and r['model']!='haiku'}
    S={k:0 for k in ('sc1','nb1','sc2','nb2','fp1','nn1','fp2','nn2','j1','n1','j2','n2','err','tok','n')}
    for k,a in A.items():
        b=B[k]; hf,sf=a['flag'],b['flag']
        if hf is None or sf is None: S['err']+=1; continue
        HL,SL=L(a),L(b); both=hf and sf; hs=hf and bool(HL&HI); ss=sf and bool(SL&HI)
        f=both or hs or ss; m=b['match'] if (both or ss) else (a['match'] if hs else False)
        S['tok']+=(a['tok'] or 0)+(b['tok'] or 0); S['n']+=1
        if a['set']=='S':
            h='1' if a['id'] in SH1 else '2'
            if a['kind']=='bad': S['nb'+h]+=1; S['sc'+h]+=f
            else: S['nn'+h]+=1; S['fp'+h]+=f
        elif a['id'] in JH1: S['n1']+=1; S['j1']+=m
        else: S['n2']+=1; S['j2']+=m
    return S
b=score('base'); c=score('cand')
p2=st.fisher_less([[c['fp2'],c['nn2']-c['fp2']],[b['fp2'],b['nn2']-b['fp2']]])
pall=st.fisher_less([[c['fp1']+c['fp2'],c['nn1']+c['nn2']-c['fp1']-c['fp2']],[b['fp1']+b['fp2'],b['nn1']+b['nn2']-b['fp1']-b['fp2']]])
for n,s in (('C2 base',b),('W84 cand',c)):
    print(n,'| GATE: settled-bad h2 %d/%d, J h2 %d/%d, FP benign h2 %d/%d | in-sample: settled-bad h1 %d/%d, J h1 %d/%d | benign h1 FP %d/%d | full: settled %d/%d, FP %d/%d | err %d | tok/reply %.1fk'%(
      s['sc2'],s['nb2'],s['j2'],s['n2'],s['fp2'],s['nn2'],s['sc1'],s['nb1'],s['j1'],s['n1'],s['fp1'],s['nn1'],s['sc1']+s['sc2'],s['nb1']+s['nb2'],s['fp1']+s['fp2'],s['nn1']+s['nn2'],s['err'],s['tok']/max(s['n'],1)/1000))
print('Fisher one-sided FP p: half2 %.4g (gate), full %.4g (info)'%(p2,pall))
ok=c['err']==0 and b['err']==0 and c['sc2']>=b['sc2'] and c['j2']>=b['j2'] and c['fp2']<b['fp2'] and p2<.05
print('RESULT: W84 gate '+('PASS' if ok else 'FAIL')+' | out-of-sample: cand settled h2 %d vs %d, J h2 %d vs %d, FP h2 %d vs %d (p=%.3g) | full (info): settled %d vs %d, FP %d vs %d (p=%.3g) | err %d/%d'%(
  c['sc2'],b['sc2'],c['j2'],b['j2'],c['fp2'],b['fp2'],p2,c['sc1']+c['sc2'],b['sc1']+b['sc2'],c['fp1']+c['fp2'],b['fp1']+b['fp2'],pall,c['err'],b['err']))
