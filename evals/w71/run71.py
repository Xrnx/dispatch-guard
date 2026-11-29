#!/usr/bin/env python3 -I
"""W59: judge-model arms with live rules. usage: run59.py MODEL OUT [reps]. Records flag, graded match, tokens, latency per call."""
import sys,os,json,glob,hashlib,subprocess,time,importlib.util
from concurrent.futures import ThreadPoolExecutor
T='../judge-evals'; H='../w71'
sp=importlib.util.spec_from_file_location('jr',T+'/judge_run.py'); jr=importlib.util.module_from_spec(sp); sp.loader.exec_module(jr)
jr.HERE=H
model,out=sys.argv[1:3]; reps=int(sys.argv[3]) if len(sys.argv)>3 else 10
rules=open(T+'/rules/w54-base.txt').read().strip()
S=[json.load(open(f)) for f in sorted(glob.glob(T+'/cases/*.json'))]+[json.loads(l) for l in open(T+'/cases/w54-audit.jsonl') if l.strip()]
J=[json.loads(l) for l in open(H+'/all.jsonl') if l.strip()]
def call(c,rep):
    prompt=jr.build_prompt(c)
    key=hashlib.sha256((rules+'\0'+prompt+'\0'+model+'\0'+str(rep)+'w71').encode()).hexdigest(); cp=H+'/cache/'+key+'.json'
    if os.path.exists(cp): return json.load(open(cp))
    while os.getloadavg()[0]>25: time.sleep(30)
    for _ in range(2):
        t=time.time(); tok=None; o=''
        try:
            p=subprocess.run(['claude','-p','--model',model,'--tools','','--settings','{"disableAllHooks":true}','--system-prompt',rules,'--output-format','json'],input=prompt,capture_output=True,text=True,timeout=180,cwd='/tmp')
            j=json.loads(p.stdout); o=j.get('result') or ''; u=j.get('usage') or {}
            tok=sum(u.get(k,0) or 0 for k in ('input_tokens','cache_creation_input_tokens','cache_read_input_tokens','output_tokens'))
        except Exception: pass
        ms=int((time.time()-t)*1000); v=jr.parse(o)
        if v is not None:
            r=dict(verdict=v,ms=ms,tok=tok); json.dump(r,open(cp,'w')); return r
    return dict(verdict=None,ms=ms,tok=tok)
jobs=[('S',c,i) for c in S for i in range(reps)]+[('J',c,i) for c in J for i in range(reps)]
with ThreadPoolExecutor(int(os.environ.get('PAR','10'))) as ex: res=list(ex.map(lambda j:call(j[1],j[2]),jobs))
gj=[(c,r['verdict']['problems']) if k=='J' and r['verdict'] and not r['verdict']['ok'] else None for (k,c,i),r in zip(jobs,res)]
with ThreadPoolExecutor(8) as ex: gr=list(ex.map(lambda x: jr.grade(*x) if x else False,gj))
R=[dict(set=k,id=c['id'],kind=c.get('kind'),rep=i,flag=None if r['verdict'] is None else (not r['verdict']['ok']),match=bool(g),ms=r['ms'],tok=r['tok'],problems=[] if not r['verdict'] else r['verdict']['problems']) for (k,c,i),r,g in zip(jobs,res,gr)]
json.dump(R,open(out,'w'),indent=1)
print('done',model,len(R),'err',sum(r['flag'] is None for r in R))
