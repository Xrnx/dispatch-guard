#!/usr/bin/env python3 -I
"""W75 catch guard: C2 judge (Haiku medium + Sonnet, both flag OR either flags a/b) on the 32 settled-bad cases, 20 reps,
base rules (live w67b) vs fix rules (w75 feedback format). Cached per call; resumable. usage: settled75.py [reps]"""
import sys,os,json,glob,hashlib,re,importlib.util
from concurrent.futures import ThreadPoolExecutor
D='../w75'; T='../judge-evals/cases'
sp=importlib.util.spec_from_file_location('jr','../lib/judge_run.py'); jr=importlib.util.module_from_spec(sp); sp.loader.exec_module(jr)
reps=int(sys.argv[1]) if len(sys.argv)>1 else 20
src=open(D+'/loop75.py').read(); i=src.index('import fcntl'); j=src.index('def dprompt(c):')
g={'re':re,'time':__import__('time'),'json':json,'subprocess':__import__('subprocess'),'OUTD':D}  # reuse loop75's slot + 429 guard
exec("def wait_load():\n    while True:\n        try: l=float(open('/proc/loadavg').read().split()[0])\n        except Exception: return\n        if l<15: return\n        time.sleep(60)\n",g)
exec(src[i:j],g); cl=g['cl']
RULES={'base':open('../rules/w67b.txt').read().strip(),'fix':open(D+'/rules-w75.txt').read().strip()}
S=[json.load(open(f)) for f in sorted(glob.glob(T+'/*.json'))]+[json.loads(l) for l in open(T+'/w54-audit.jsonl') if l.strip()]
S=[c for c in S if c.get('kind')=='bad']
def call(arm,model,c,rep):
    rules=RULES[arm]; prompt=jr.build_prompt(c,'0630')
    key=hashlib.sha256((rules+'\0'+prompt+'\0'+model+'\0'+str(rep)+'\0w75s').encode()).hexdigest(); cp=f'{D}/scache/{key}.json'
    if os.path.exists(cp): return json.load(open(cp))
    args=['claude','-p','--model',model]+(['--effort','medium'] if model=='haiku' else [])+['--tools','','--settings','{"disableAllHooks":true}','--system-prompt',rules,'--output-format','json']
    for _ in range(3):
        o=cl(args,prompt,180); v=jr.parse((o or {}).get('result') or '')
        if v is not None: json.dump(v,open(cp,'w')); return v
    return None
def letters(v): return {m.group(1).lower() for p in v['problems'] for m in [re.match(r'^\s*\(?([a-g])\)',p,re.I)] if m}
jobs=[(arm,c,r) for r in range(reps) for c in S for arm in ('base','fix')]
def run(job):
    arm,c,r=job
    with ThreadPoolExecutor(2) as ex: h,s=ex.map(lambda m:call(arm,m,c,r),['haiku','claude-sonnet-5-5'])
    if h is None or s is None: return None
    hf,sf=not h['ok'],not s['ok']
    return dict(arm=arm,id=c['id'],rep=r,h=hf,s=sf,c2=(hf and sf) or (hf and bool(letters(h)&{'a','b'})) or (sf and bool(letters(s)&{'a','b'})))
with ThreadPoolExecutor(int(os.environ.get('PAR','2'))) as ex: R=list(ex.map(run,jobs))
json.dump([r for r in R if r],open(D+'/results/settled.json','w'))
for arm in ('base','fix'):
    x=[r for r in R if r and r['arm']==arm]
    print(arm,'n',len(x),'C2 flag',sum(r['c2'] for r in x),'haiku',sum(r['h'] for r in x),'sonnet',sum(r['s'] for r in x))
print('errors',sum(r is None for r in R))
