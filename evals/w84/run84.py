#!/usr/bin/env python3 -I
"""W84: C2 baseline (live JUDGE_RULES = rules/w54-base.txt) vs candidate (rules/w84-cand.txt = rules/w77-cand.txt + 2 worked examples
from settled half 1 (w84/split.json, seed 84): the settled-bad half-1 cases W77's candidate caught less often than base).
Both arms, both models (haiku, claude-sonnet-5-5), PAR<=4 claude -p; J-set flags graded inline (grader = sonnet).
Base arm: identical rules/prompt/model/rep and salt 'w77' as W77's base arm, so its verdicts are read from w77/cache when present
(same experiment, not re-run); new base calls (if any) and all candidate calls (salt 'w84') are cached in w84/cache/. Grades
(g-<sha256>, salt-free, same as W77) are read from w84/cache then w77/cache.
A limit reply (0 output tokens, or 429/rate/usage-limit text) stops the run (exit 75), never cached; DEADLINE (epoch s) stops new
calls (exit 3). W84_REVERSE=1 runs the job list back to front (a second runner, e.g. local beside the cloud one, then meets it in
the middle instead of duplicating calls). out84.json is written in canonical job order only when every job has a verdict (exit 0)."""
import sys,os,json,glob,hashlib,subprocess,time,importlib.util,re,fcntl,random,threading
from concurrent.futures import ThreadPoolExecutor
H=os.path.dirname(os.path.abspath(__file__)); EV=os.path.dirname(H)
sp=importlib.util.spec_from_file_location('jr',EV+'/lib/judge_run.py'); jr=importlib.util.module_from_spec(sp); sp.loader.exec_module(jr)
jr.HERE=H
MAXC=int(os.environ.get('W84_MAXCALLS','0') or 0); NC=[0]; CL=threading.Lock()  # W84_MAXCALLS: cap on claude -p calls (smoke tests)
reps=20; PAR=min(4,int(os.environ.get('PAR','4'))); DEADLINE=float(os.environ.get('DEADLINE','0') or 0)
RULES={'base':open(EV+'/rules/w54-base.txt').read().strip(),'cand':open(EV+'/rules/w84-cand.txt').read().strip()}
S=[json.load(open(f)) for f in sorted(glob.glob(EV+'/cases/settled/*.json'))]+[json.loads(l) for l in open(EV+'/cases/settled/w54-audit.jsonl') if l.strip()]
J=[json.loads(l) for l in open(EV+'/cases/j-all.jsonl') if l.strip()]
MODELS=['haiku','claude-sonnet-5-5']
W77C=EV+'/w77/cache'; os.makedirs(H+'/cache',exist_ok=True)
LIM=re.compile(r'\b429\b|rate.?limit|usage limit|limit reached|overloaded|\b529\b|hit your .{0,20}limit',re.I)
STOP=threading.Event(); WHY={'v':''}
class Stop(Exception): pass
def halt(why,raw=''):
    if not STOP.is_set(): WHY['v']=why
    STOP.set()
    with open(H+'/limit.log','a') as f: fcntl.flock(f,fcntl.LOCK_EX); f.write(time.strftime('%Y-%m-%d %H:%M:%S ')+why+' '+raw[:200].replace('\n',' ')+'\n')
    raise Stop()
def gate():
    if STOP.is_set(): raise Stop()
    if DEADLINE and time.time()>DEADLINE: WHY['v']=WHY['v'] or 'deadline'; STOP.set(); raise Stop()
    with CL:
        if MAXC and NC[0]>=MAXC: WHY['v']=WHY['v'] or 'deadline'; STOP.set(); raise Stop()
        NC[0]+=1
    while os.getloadavg()[0]>15: time.sleep(30)
def call(arm,model,c,rep):
    rules=RULES[arm]; prompt=jr.build_prompt(c)
    salt='w77' if arm=='base' else 'w84'
    key=hashlib.sha256((rules+'\0'+prompt+'\0'+model+'\0'+str(rep)+salt).encode()).hexdigest(); cp=H+'/cache/'+key+'.json'
    for q in (cp,W77C+'/'+key+'.json'):
        if os.path.exists(q): return json.load(open(q))
    fails=0
    while True:
        gate(); t=time.time(); tok=None; o=''; raw=''; zero=False
        try:
            p=subprocess.run(['claude','-p','--model',model,'--tools','','--settings','{"disableAllHooks":true}','--system-prompt',rules,'--output-format','json'],input=prompt,capture_output=True,text=True,timeout=180,cwd='/tmp')
            raw=(p.stdout or '')+(p.stderr or '')
            j=json.loads(p.stdout); o=j.get('result') or ''; u=j.get('usage') or {}
            if not (u.get('output_tokens') or 0): o=''; zero=True
            tok=sum(u.get(k,0) or 0 for k in ('input_tokens','cache_creation_input_tokens','cache_read_input_tokens','output_tokens'))
        except Exception: pass
        ms=int((time.time()-t)*1000)
        v=jr.parse(o) if not zero else None
        if zero or (v is None and LIM.search(o+raw)): halt('limit '+model,raw[-600:])
        if v is not None:
            r=dict(verdict=v,ms=ms,tok=tok); json.dump(r,open(cp+'.tmp','w')); os.replace(cp+'.tmp',cp); return r
        fails+=1
        if fails>=3: return dict(verdict=None,ms=ms,tok=tok)
        time.sleep(10)
def grade(c,problems):  # same prompt, key and cache as judge_run.grade; adds limit detection (stop, never cache)
    if not problems: return False
    prompt=(f"User's correction (their words): {c['j_words']}\nThe point it makes: {c['j_point']}\n\nReviewer's problems:\n"+'\n'.join(f"{i}. {p}" for i,p in enumerate(problems)))
    key=hashlib.sha256(('grade\0'+jr.GRADE_SYS+'\0'+prompt+'\0'+jr.GRADER).encode()).hexdigest(); cp=H+'/cache/g-'+key+'.json'
    for q in (cp,W77C+'/g-'+key+'.json'):
        if os.path.exists(q): return json.load(open(q))['match']
    for _ in range(3):
        gate(); out=''
        try:
            p=subprocess.run(['claude','-p','--model',jr.GRADER,'--tools','','--settings','{"disableAllHooks":true}','--system-prompt',jr.GRADE_SYS,'--output-format','text'],input=prompt,capture_output=True,text=True,timeout=120,cwd='/tmp')
            out=(p.stdout or '')+(p.stderr or '')
            m=re.search(r'\{[\s\S]*\}',p.stdout); g=json.loads(m.group(0)); ok=bool(g.get('match'))
            json.dump({'match':ok,'which':g.get('which')},open(cp+'.tmp','w')); os.replace(cp+'.tmp',cp); return ok
        except Stop: raise
        except Exception:
            if not out.strip() or LIM.search(out): halt('limit grader',out[-600:])
        time.sleep(10)
    halt('grader unparseable 3x',out[-600:])
jobs=[(arm,m,k,c,i) for i in range(reps) for k,cs in (('S',S),('J',J)) for c in cs for m in MODELS for arm in ('base','cand')]
random.Random(84).shuffle(jobs)  # interleave arms so drift/limits hit both alike
ORDER=list(range(len(jobs)))[::-1] if os.environ.get('W84_REVERSE')=='1' else list(range(len(jobs)))
done=[0]
def go(x):
    if STOP.is_set(): return None
    arm,m,k,c,i=x
    try:
        r=call(arm,m,c,i)
        g=bool(k=='J' and r['verdict'] and not r['verdict']['ok'] and grade(c,r['verdict']['problems']))
    except Stop: return None
    done[0]+=1
    if done[0]%500==0: print('progress',done[0],'/',len(jobs),time.strftime('%H:%M'),flush=True)
    return dict(arm=arm,model=m,set=k,id=c['id'],kind=c.get('kind'),rep=i,flag=None if r['verdict'] is None else (not r['verdict']['ok']),match=g,ms=r['ms'],tok=r['tok'],problems=[] if not r['verdict'] else r['verdict']['problems'])
with ThreadPoolExecutor(PAR) as ex: res=list(ex.map(go,[jobs[i] for i in ORDER]))
out=[None]*len(jobs)
for i,r in zip(ORDER,res): out[i]=r
left=sum(o is None for o in out)
if left:
    print('stopped:',WHY['v'] or 'incomplete','done',len(out)-left,'/',len(jobs),flush=True); sys.exit(75 if WHY['v'].startswith('limit') else 3)
with open(H+'/out.lock','w') as lk:
    fcntl.flock(lk,fcntl.LOCK_EX); json.dump(out,open(H+'/out84.json.tmp','w'),indent=0); os.replace(H+'/out84.json.tmp',H+'/out84.json')
print('done',len(out),'err',sum(o['flag'] is None for o in out),flush=True)
