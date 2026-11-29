#!/usr/bin/env python3 -I
"""W82 gate (portable, evals/w82): rounds/reply sc vs base (MW one-sided, sc fewer), pass-at-cap, judge letter counts, drafter tokens/cost per reply."""
import json,collections,os,gzip,glob,importlib.util
H=os.path.dirname(os.path.abspath(__file__)); D=H+'/results'
_s=importlib.util.spec_from_file_location('st',os.path.dirname(H)+'/lib/stats.py'); st_mod=importlib.util.module_from_spec(_s); _s.loader.exec_module(st_mod); mannwhitneyu=st_mod.mannwhitneyu
def loadall(name):  # merge results/<name>.*.json.gz (seed, local, cloud); one row per (id,rep), a finished row beats an error row
    d={}
    for f in sorted(glob.glob(f'{D}/{name}.*.json.gz')):
        for r in json.load(gzip.open(f,'rt')):
            k=(r['id'],r['rep'])
            if k not in d or ('rounds' in r and 'rounds' not in d[k]): d[k]=r
    return list(d.values())
def load(name): return [r for r in loadall(name) if 'rounds' in r]
NJ={'A':380,'B':240}; G={}
for s in 'AB':
  b=load(f'w82-base-{s}'); x=load(f'w82-sc-{s}')
  k=set((r['id'],r['rep']) for r in b)&set((r['id'],r['rep']) for r in x); b=[r for r in b if (r['id'],r['rep']) in k]; x=[r for r in x if (r['id'],r['rep']) in k]
  if not k: print(s,'no data'); continue
  p=mannwhitneyu([r['rounds'] for r in x],[r['rounds'] for r in b],alternative='less').pvalue
  def st(L):
    n=len(L); dt=sum(y['tokens'] or 0 for r in L for y in r['detail']); st_=sum(y.get('sc_tokens') or 0 for r in L for y in r['detail'])
    si=sum(y.get('sc_in') or 0 for r in L for y in r['detail']); dc=sum((y.get('cost') or 0)+(y.get('sc_cost') or 0) for r in L for y in r['detail'])
    capf=sum(not r['passed'] for r in L); capp=sum(r['passed'] and r['rounds']==4 for r in L); p1=sum(r['rounds']==1 for r in L)
    lc=collections.Counter(i for r in L for y in r['detail'] for i in y['ids'])
    return (f"rounds/reply {sum(r['rounds'] for r in L)/n:.3f}  pass {sum(r['passed'] for r in L)}/{n}  first-round pass {p1}  passed-at-cap(round 4) {capp}  failed-at-cap {capf}\n"
            f"            drafter out-tokens/reply {(dt+st_)/n:.0f} (draft {dt/n:.0f} + self-check {st_/n:.0f}); self-check in-tokens/reply {si/n:.0f}; drafter cost/reply ${dc/n:.3f}\n"
            f"            flags: {dict(lc.most_common(9))}")
  G[s]=(p,sum(r['rounds'] for r in b)/len(b),sum(r['rounds'] for r in x)/len(x),len(k))
  print(f"set {s} n={len(k)}\n  base: {st(b)}\n  sc:   {st(x)}\n  MW p(sc fewer)={p:.4g}")
  cb=collections.Counter(r['id'] for r in b if not r['passed']); cx=collections.Counter(r['id'] for r in x if not r['passed'])
  print('  failed-at-cap by case base/sc:',{c:(cb[c],cx[c]) for c in sorted(set(cb)|set(cx),key=lambda c:-(cb[c]+cx[c]))[:8]})
  print('  errors base',sum(1 for r in loadall(f'w82-base-{s}') if 'error' in r and 'rounds' not in r),'sc',sum(1 for r in loadall(f'w82-sc-{s}') if 'error' in r and 'rounds' not in r))
full=all(s in G and G[s][3]==NJ[s] for s in 'AB'); ok=full and all(G[s][0]<0.05 for s in 'AB')
print('RESULT: W82 gate '+('PASS' if ok else 'FAIL' if full else 'INCOMPLETE')+' (sc vs base rounds/reply lower, MW one-sided p<0.05 on BOTH A and B) | '
      +' ; '.join(f"{s}: base {v[1]:.2f} vs sc {v[2]:.2f} n={v[3]}/{NJ[s]} p={v[0]:.4g}" for s,v in G.items()))
