#!/usr/bin/env python3 -I
"""W85: ways of combining two judges. Same rules (rules/w54-base.txt), prompts, case sets, reps (20) and scoring as W84's base arm.
Per (case, rep) four verdicts: h0, s0 = Haiku / claude-sonnet-5-5 verdicts of W77's base arm (read from w77/cache, salt 'w77', byte-identical key);
h1, s1 = a second, independent Haiku / Sonnet call on the same prompt (fresh sample, salt 'w85', cached in w85/cache/).
Arms (kept = problems that stand; flag = kept non-empty; letter = (a)-(g) at the start of a problem):
  A live    : both flag -> all of Sonnet's (s0) problems; else only (a)/(b) problems of h0 and s0.
  B perprob : h0 + s0; a problem stands if its letter was flagged by both models, or it is (a)/(b) from either.
  C 2xHaiku : h0 + h1, rule as B.   D 2xSonnet: s0 + s1, rule as B.
J-set kept problems are graded (sonnet grader, same prompt/cache as W77/W84) for J's own point.
A limit reply (0 output tokens / 429 / usage limit) stops the run (exit 75), never cached; DEADLINE (epoch s) stops new calls (exit 3).
Resumable: every verdict and grade is cached. W85_REVERSE=1 runs back to front. W85_SMOKE=1: 2 cases x 1 rep, out85.smoke.json."""
import sys,os,json,glob,hashlib,subprocess,time,importlib.util,re,fcntl,random,threading
from concurrent.futures import ThreadPoolExecutor
H=os.path.dirname(os.path.abspath(__file__)); EV=os.path.dirname(H)
sp=importlib.util.spec_from_file_location('jr',EV+'/lib/judge_run.py'); jr=importlib.util.module_from_spec(sp); sp.loader.exec_module(jr)
jr.HERE=H
SMOKE=os.environ.get('W85_SMOKE')=='1'
MAXC=int(os.environ.get('W85_MAXCALLS','0') or 0); NC=[0]; CL=threading.Lock()
reps=1 if SMOKE else int(os.environ.get('REPS','5')); PAR=min(4,int(os.environ.get('PAR','4'))); DEADLINE=float(os.environ.get('DEADLINE','0') or 0)
RULES=open(EV+'/rules/w54-base.txt').read().strip()
S=[json.load(open(f)) for f in sorted(glob.glob(EV+'/cases/settled/*.json'))]+[json.loads(l) for l in open(EV+'/cases/settled/w54-audit.jsonl') if l.strip()]
J=[json.loads(l) for l in open(EV+'/cases/j-all.jsonl') if l.strip()]
if SMOKE:  # one settled-bad case and one J case that W77's base arm flagged
    S=[next(c for c in S if c.get('kind')=='bad')]; J=[J[0]]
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
def call(sample,model,c,rep):
    """sample 0: W77 base-arm verdict (salt 'w77'); sample 1: fresh independent sample (salt 'w85')."""
    prompt=jr.build_prompt(c); salt='w77' if sample==0 else 'w85'
    key=hashlib.sha256((RULES+'\0'+prompt+'\0'+model+'\0'+str(rep)+salt).encode()).hexdigest(); cp=H+'/cache/'+key+'.json'
    for q in (cp,W77C+'/'+key+'.json'):
        if os.path.exists(q): return json.load(open(q))
    fails=0
    while True:
        gate(); t=time.time(); tok=None; o=''; raw=''; zero=False
        try:
            p=subprocess.run(['claude','-p','--model',model,'--tools','','--settings','{"disableAllHooks":true}','--system-prompt',RULES,'--output-format','json'],input=prompt,capture_output=True,text=True,timeout=180,cwd='/tmp')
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
def grade(c,problems):  # same prompt, key and cache as W77/W84 grade; limit detection stops, never caches
    if not problems: return False
    prompt=(f"User's correction (their words): {c['j_words']}\nThe point it makes: {c['j_point']}\n\nReviewer's problems:\n"+'\n'.join(f"{i}. {p}" for i,p in enumerate(problems)))
    key=hashlib.sha256(('grade\0'+jr.GRADE_SYS+'\0'+prompt+'\0'+jr.GRADER).encode()).hexdigest()
    for q in (H+'/cache/g-'+key+'.json',EV+'/w84/cache/g-'+key+'.json',W77C+'/g-'+key+'.json'):
        if os.path.exists(q): return json.load(open(q))['match']
    cp=H+'/cache/g-'+key+'.json'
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
def letter(p):
    m=re.match(r'^\s*\(?([a-g])\)',p,re.I); return m.group(1).lower() if m else None
def ab(ps): return [p for p in ps if letter(p) in ('a','b')]
def per_problem(x,y):  # a problem stands if its letter was flagged by both models, or it is (a)/(b) from either
    both={letter(p) for p in x}&{letter(p) for p in y}-{None}
    return [p for p in x+y if letter(p) in both or letter(p) in ('a','b')]
def arms(h0,s0,h1,s1):
    live=s0 if (h0 and s0) else ab(h0)+ab(s0)
    return {'A':live,'B':per_problem(h0,s0),'C':per_problem(h0,h1),'D':per_problem(s0,s1)}
TOK={'A':('h0','s0'),'B':('h0','s0'),'C':('h0','h1'),'D':('s0','s1')}
jobs=[(k,c,i,m) for i in range(reps) for k,cs in (('S',S),('J',J)) for c in cs for m in MODELS]  # fresh calls
tasks=[(k,c,i) for i in range(reps) for k,cs in (('S',S),('J',J)) for c in cs]
random.Random(85).shuffle(tasks)
ORDER=list(range(len(tasks)))[::-1] if os.environ.get('W85_REVERSE')=='1' else list(range(len(tasks)))
done=[0]
def go(t):
    if STOP.is_set(): return None
    k,c,i=t
    try:
        V={'h0':call(0,'haiku',c,i),'s0':call(0,MODELS[1],c,i),'h1':call(1,'haiku',c,i),'s1':call(1,MODELS[1],c,i)}
        if any(v['verdict'] is None for v in V.values()): err=True; kept={a:[] for a in TOK}
        else:
            err=False; P={n:([] if v['verdict']['ok'] else v['verdict']['problems']) for n,v in V.items()}
            kept=arms(P['h0'],P['s0'],P['h1'],P['s1'])
        rec=dict(set=k,id=c['id'],kind=c.get('kind'),rep=i,err=err,arms={})
        for a,ks in kept.items():
            rec['arms'][a]=dict(flag=bool(ks),kept=ks,match=bool(k=='J' and ks and grade(c,ks)),tok=sum((V[n]['tok'] or 0) for n in TOK[a]))
    except Stop: return None
    done[0]+=1
    if done[0]%200==0: print('progress',done[0],'/',len(tasks),time.strftime('%H:%M'),flush=True)
    return rec
with ThreadPoolExecutor(PAR) as ex: res=list(ex.map(go,[tasks[i] for i in ORDER]))
out=[None]*len(tasks)
for i,r in zip(ORDER,res): out[i]=r
left=sum(o is None for o in out)
if left:
    print('stopped:',WHY['v'] or 'incomplete','done',len(out)-left,'/',len(tasks),flush=True); sys.exit(75 if WHY['v'].startswith('limit') else 3)
out.sort(key=lambda r:(r['rep'],r['set'],r['id']))
fn='out85.smoke.json' if SMOKE else 'out85.json'
with open(H+'/out.lock','w') as lk:
    fcntl.flock(lk,fcntl.LOCK_EX); json.dump(out,open(H+'/'+fn+'.tmp','w'),indent=0); os.replace(H+'/'+fn+'.tmp',H+'/'+fn)
print('done',len(out),'err',sum(o['err'] for o in out),flush=True)
