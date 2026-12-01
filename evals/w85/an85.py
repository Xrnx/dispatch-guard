# W85 analyzer: arms B (per-problem, Haiku+Sonnet), C (2xHaiku), D (2xSonnet) vs A (live rule). Tests (one-sided, as W84): Fisher on replies; Mann-Whitney on per-case rates over reps (info).
# Gate: an arm PASSES if false flags (settled-benign flagged replies) drop vs A at Fisher p<0.05 AND settled catch is not lower at p<0.05 AND J catch (J-point matches) is not lower (count >= A). Zero errors required.
import json,os,sys,importlib.util
H=os.path.dirname(os.path.abspath(__file__)); _s=importlib.util.spec_from_file_location('st',os.path.dirname(H)+'/lib/stats.py'); st=importlib.util.module_from_spec(_s); _s.loader.exec_module(st)
O=json.load(open(sys.argv[1] if len(sys.argv)>1 else H+'/out85.json'))
def tot(a):
    S=dict(sc=0,nb=0,fp=0,nn=0,j=0,nj=0,tok=0,n=0,err=0,cb={},cn={},cj={})
    for r in O:
        if r['err']: S['err']+=1; continue
        x=r['arms'][a]; S['tok']+=x['tok']; S['n']+=1; i=r['id']
        if r['set']=='S':
            if r['kind']=='bad': S['nb']+=1; S['sc']+=x['flag']; S['cb'].setdefault(i,[]).append(x['flag'])
            else: S['nn']+=1; S['fp']+=x['flag']; S['cn'].setdefault(i,[]).append(x['flag'])
        else: S['nj']+=1; S['j']+=x['match']; S['cj'].setdefault(i,[]).append(x['match'])
    return S
def rates(d): return [sum(v)/len(v) for v in d.values()]
def mw(x,y,alt): return st.mannwhitneyu(x,y,alternative=alt).pvalue if x and y else float('nan')
A=tot('A'); R={a:tot(a) for a in 'ABCD'}
for a,n in zip('ABCD',('A live (H+S per reply)','B per-problem (H+S)','C 2xHaiku per-problem','D 2xSonnet per-problem')):
    s=R[a]; print('%s | settled catch %d/%d | J catch %d/%d | false flags %d/%d | err %d | tok/reply %.1fk'%(n,s['sc'],s['nb'],s['j'],s['nj'],s['fp'],s['nn'],s['err'],s['tok']/max(s['n'],1)/1000))
res=[]; passed=[]
for a in 'BCD':
    s=R[a]
    pfp=st.fisher_less([[s['fp'],s['nn']-s['fp']],[A['fp'],A['nn']-A['fp']]])      # false flags fewer than A
    pcl=st.fisher_less([[s['sc'],s['nb']-s['sc']],[A['sc'],A['nb']-A['sc']]])      # settled catch lower than A
    pjl=st.fisher_less([[s['j'],s['nj']-s['j']],[A['j'],A['nj']-A['j']]])          # J catch lower (info)
    mfp=mw(rates(s['cn']),rates(A['cn']),'less'); mcl=mw(rates(s['cb']),rates(A['cb']),'less')
    ok=s['err']==0 and A['err']==0 and s['fp']<A['fp'] and pfp<.05 and pcl>=.05 and s['j']>=A['j']
    if ok: passed.append(a)
    print('%s vs A: FP %d vs %d (Fisher p=%.3g, MW per-case p=%.3g) | settled catch %d vs %d (lower p=%.3g, MW p=%.3g) | J catch %d vs %d (lower p=%.3g) -> %s'%(a,s['fp'],A['fp'],pfp,mfp,s['sc'],A['sc'],pcl,mcl,s['j'],A['j'],pjl,'PASS' if ok else 'FAIL'))
    res.append('%s FP %d vs %d (p=%.3g), catch %d vs %d (lower p=%.3g), J %d vs %d'%(a,s['fp'],A['fp'],pfp,s['sc'],A['sc'],pcl,s['j'],A['j']))
print('RESULT: W85 '+('gate PASS arms '+','.join(passed) if passed else 'gate FAIL (no arm passes)')+' | A: catch %d/%d, J %d/%d, FP %d/%d, %.1fk tok | '%(A['sc'],A['nb'],A['j'],A['nj'],A['fp'],A['nn'],A['tok']/max(A['n'],1)/1000)+' ; '.join(res))
