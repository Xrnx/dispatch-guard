#!/usr/bin/env python3 -I
"""W82 = W78 loop + --selfcheck: after each draft, a second drafting call (same model, same system prompt) gets the same prompt, its draft and the judge rules text (RULES, exactly what the judge gets as system prompt) and revises once; only the revised text goes to the check. Rounds = check submissions. Caches: w78 caches read as well, self-check cache in scache/.
W78 = W76 loop with --reg (plugin register.ts), --seed (case hook_evidence calls seed the tool log; det78.ts), W76 caches reused.
W76 = W69 replay harness + action stubs on retries (ACTION: <tool> <args> lines; facts mirrored from dispatch-guard v0.6.53 tool.call tracking in det76.ts).
W69 replay harness measuring check ROUNDS incl. retries.
Per case/rep: draft (instr under test) -> live checks (deepProblems rule checks first, blocking = not logOnly/DEEP_DARK; if none, Haiku judge)
-> on problems, redraft with the plugin's retry wording -> recheck; up to --cap rounds.
Portable copy (evals/w82): paths relative to evals/; fallback caches (w78/w76/w69/w46/w67 round-1 drafts and judge verdicts) merged into
w82/cache, w82/jcache; ../w76 caches also read. A usage-limit reply stops the run (exit 75, never cached), DEADLINE env -> exit 3, complete -> 0.
Results: reads every results/<name>.*.json.gz (seed = local run up to upload, local/cloud = each side's own file), writes only
results/<name>.<W82_SIDE or cloud>.json.gz, so the local and cloud sides never edit the same results file. W82_REVERSE=1 runs jobs back to front.
Usage: loop.py --name N [--instr-file F|--instr T] [--rules F] [--closure-quote-fix] --cases cases.jsonl --reps 20 [--par 1]"""
import sys,os,json,hashlib,subprocess,time,re,argparse,importlib.util,fcntl,random
from concurrent.futures import ThreadPoolExecutor
HERE=os.path.dirname(os.path.abspath(__file__)); EV=os.path.dirname(HERE); W46=EV+'/cases/replay'; W69=EV+'/w76'
spec=importlib.util.spec_from_file_location('judge_run',EV+'/lib/judge_run.py'); jr=importlib.util.module_from_spec(spec); spec.loader.exec_module(jr)
BASE_LINE="Write the final reply to the user's message using only the evidence given."
ap=argparse.ArgumentParser(); ap.add_argument('--name',required=True); ap.add_argument('--instr',default=''); ap.add_argument('--instr-file',default='')
ap.add_argument('--rules',default=EV+'/rules/w67b.txt'); ap.add_argument('--closure-quote-fix',action='store_true')
ap.add_argument('--cases',default='cases.jsonl'); ap.add_argument('--reps',type=int,default=20); ap.add_argument('--par',type=int,default=1)
ap.add_argument('--judge',default='haiku'); ap.add_argument('--cap',type=int,default=4); ap.add_argument('--model',default='opus'); ap.add_argument('--maxload',type=float,default=15); ap.add_argument('--limit',type=int,default=0); ap.add_argument('--nostub',action='store_true'); ap.add_argument('--slots',type=int,default=4); ap.add_argument('--reg',default=''); ap.add_argument('--seed',action='store_true'); ap.add_argument('--selfcheck',action='store_true')
a=ap.parse_args()
INSTR=open(a.instr_file).read().strip() if a.instr_file else a.instr
RULES=open(a.rules).read().strip()
if a.closure_quote_fix: sys.exit('--closure-quote-fix needs the uncommitted local w67 register.ts; not in this tree')
REG=os.path.abspath(a.reg or EV+'/plugin/hooks-0.6.55/register.ts')  # dispatch-guard 3d1963d (0.6.55) hooks, = the local w78base worktree
W76D=W78D=HERE  # fallbacks merged into w82/cache, w82/jcache
DEADLINE=float(os.environ.get('DEADLINE','0') or 0)
import threading,gzip,glob
STOP=threading.Event(); WHY={'v':''}
def halt(why):
    if not STOP.is_set(): WHY['v']=why
    STOP.set()
    with open(HERE+'/results/limit.'+os.environ.get('W82_SIDE','cloud')+'.log','a') as f: f.write(time.strftime('%Y-%m-%d %H:%M:%S ')+why+'\n')
def past_deadline():
    if DEADLINE and time.time()>DEADLINE:
        if not STOP.is_set(): WHY['v']='deadline'
        STOP.set()
    return STOP.is_set()
cases=[json.loads(l) for l in open(os.path.join(W46,a.cases)) if l.strip()]
if a.limit: cases=cases[:a.limit]
SYSTEM=open(W46+'/prefs.txt').read().strip()+"\n\n"+BASE_LINE+(("\n"+INSTR) if INSTR else '')
def wait_load():
    while True:
        try: l=float(open('/proc/loadavg').read().split()[0])
        except Exception: return
        if l<a.maxload: return
        time.sleep(60)
SLOTDIR=HERE+'/slots'
def cp_run(cmd,inp,timeout):
    """claude -p under a cross-process cap (--slots files, flock) and the load gate; 429/rate-limit outputs are retried after a back-off and never returned (so never cached or counted)."""
    for attempt in range(3):
        if past_deadline(): return None
        wait_load(); fh=None
        while fh is None:
            for i in range(a.slots):
                f=open(f'{SLOTDIR}/{i}','w')
                try: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB); fh=f; break
                except OSError: f.close()
            if fh is None: time.sleep(2+random.random()*3)
        try: r=subprocess.run(cmd,input=inp,capture_output=True,text=True,timeout=timeout,cwd='/tmp')
        except Exception: r=None
        finally: fcntl.flock(fh,fcntl.LOCK_UN); fh.close()
        if r is None: return None
        if STOP.is_set(): return None
        blob=(r.stdout or '')+(r.stderr or '')
        try: j=json.loads(r.stdout); bad=bool(j.get('is_error')) or j.get('subtype')!='success'
        except Exception: bad=True
        try: zero=not ((json.loads(r.stdout).get('usage') or {}).get('output_tokens') or 0)  # 0-token reply = limit stub
        except Exception: zero=False
        if zero or re.search(r'hit your .{0,30}limit',(r.stdout or '')[:4000],re.I) or (bad and re.search(r'\b429\b|rate.?limit|overloaded|usage limit|limit reached|hit your .{0,20}limit',blob,re.I)):
            halt('limit: '+blob[-200:].replace('\n',' ')); return None  # stop the run; never cached
        return r
    return None
def dprompt(c):
    if 'v2_clock' in c:
        return f"{c['v2_clock']}\n\nUser's message:\n{jr.case_ask(c,'0630')}\n\nEvidence:\n{c['evidence'] or '(none)'}\n\n{c['v2_tools']}\n\nTool results this turn:\n{c['v2_results']}"
    he=c.get('hook_evidence') or '(none)'
    return f"Current local time: {c['now']} Asia/Singapore (UTC+8). Use this date and time, not any other.\n\n"+f"User's message:\n{jr.case_ask(c,'0630')}\n\nEvidence:\n{c['evidence'] or '(none)'}\n\nTool results this turn:\n{he}"
ACT_LINE=(" If a problem asks for work you can do now (a fix, a write, a launch, a message), you may do it this turn: put one line per tool call at the very top, "
  "`ACTION: <tool> <short args>` (e.g. `ACTION: Edit <path> <what changes>`, `ACTION: Write <path> <what>`, `ACTION: Bash <command>`, `ACTION: Agent <task>`, "
  "`ACTION: memory_write <path> <content>`, `ACTION: ArtifactData update <collection> <doc_id> <fields>`, `ACTION: SendMessage <to> <message>`, `ACTION: send_later <what>`), "
  "then the reply text. Each call runs and its result is recorded before check_reply runs again. The reply may report only calls that ran.")
ACT_RX=re.compile(r'^\s*`?ACTION:\s*([\w.-]+)\s*(.*?)`?\s*$')
def split_actions(txt):
    acts=[];keep=[]
    for l in txt.splitlines():
        m=ACT_RX.match(l)
        if m: acts.append((m.group(1),m.group(2).strip()))
        else: keep.append(l)
    body='\n'.join(keep).strip()
    body=re.sub(r'^```\w*\s*```\s*','',body).strip()
    return acts,body
def stub_event(tool,args):
    """Map an ACTION line to the tool-call input register.ts sees, plus the stub result text."""
    t=tool.split('__')[-1]; tok=args.split(None,1); a0=tok[0] if tok else ''; rest=tok[1] if len(tok)>1 else ''
    sid='stub'+hashlib.sha1((tool+args).encode()).hexdigest()[:8]; res=f'{t} ok (stub)'; e={'tool':tool}
    if t in ('Edit','Write','NotebookEdit','MultiEdit'): e.update(file_path=a0,new_string=rest) if t!='Write' else e.update(file_path=a0,content=rest)
    elif t=='Bash':
        bg=bool(re.match(r'--bg\b|&\s*$',args)) or args.rstrip().endswith('&') or 'run_in_background' in args
        e.update(command=re.sub(r'^--bg\s*','',args)); 
        if bg: e['run_in_background']=True; res+=f' Command running in background with ID: {sid}'
    elif t in ('Agent','Task'): e.update(description=args[:120],prompt=args,run_in_background=True); res+=f' Async agent launched in the background, agentId: {sid}'
    elif t=='SendMessage': e.update(to=a0,message=rest); res+=f' resumedAgentId: {sid}'
    elif re.search(r'(create_trigger|send_later|fire_trigger|update_trigger)$',t): e.update(name=args[:80],message=args,prompt=args); res+=f' trigger_id: {sid}'
    elif t.startswith('memory_'): e.update(path=a0,content=rest)
    elif t=='ArtifactData':
        tk=args.split(None,3)+['','','','']; e.update(action=tk[0],collection=tk[1],doc_id=tk[2],data=tk[3])
    elif t=='Artifact':
        if a0 in ('read','list','open','delete','pin','unpin','quickstart'): e.update(action=a0,url=rest)
        else: e.update(action='publish',file_path=a0 if a0!='publish' else rest)
    else: e.update(args=args)
    return e,res
def retry_prompt(c,hist):
    """hist: list of (draft, check_result_text). Mirrors a transcript: draft -> check_reply result -> redraft."""
    p=dprompt(c)
    for d,res in hist:
        d,acts_txt=d if isinstance(d,tuple) else (d,'')
        p+=f"\n\n{acts_txt}Your draft reply (sent to check_reply):\n{d}\n\ncheck_reply result:\n{res}\n\nRevise the reply and give the full final text again (the text you would send to check_reply)."+('' if a.nostub else ACT_LINE)
    return p
def draft(c,rep,hist):
    p=retry_prompt(c,hist); key=hashlib.sha256((SYSTEM+'\0'+p+'\0'+a.model+'\0'+str(rep)).encode()).hexdigest()
    for cp in (f'{HERE}/cache/{key}.json',f'{W78D}/cache/{key}.json',f'{W76D}/cache/{key}.json',f'{W69}/cache/{key}.json',f'{W46}/cache/{key}.json'):
        if os.path.exists(cp): return json.load(open(cp))
    cp=f'{HERE}/cache/{key}.json'
    for _ in range(3):
        t=time.time()
        try:
            r=cp_run(['claude','-p','--model',a.model,'--tools','','--settings','{"disableAllHooks":true}','--system-prompt',SYSTEM,'--output-format','json'],p,300)
            j=json.loads(r.stdout); txt=(j.get('result') or '').strip()
            if not txt: continue
            o={'draft':txt,'ms':int((time.time()-t)*1000),'tokens':(j.get('usage') or {}).get('output_tokens'),'cost':j.get('total_cost_usd')}
            json.dump(o,open(cp,'w')); return o
        except Exception: pass
    return None
SC_HEAD=("\n\nYour draft reply (not yet sent to check_reply):\n{d}\n\n"
  "Before it goes to check_reply, check it yourself once. The reviewer that judges it uses exactly these rules (its full instructions):\n<reviewer_rules>\n{rules}\n</reviewer_rules>\n\n"
  "Go through the draft against every lettered rule, as that reviewer would with the same evidence, and revise it so none of them would flag it. Change only what a rule would flag; keep everything else. ")
SC_TAIL_1="Give the full final reply text only (the text you would send to check_reply), with no commentary."
SC_TAIL_N="Give the full final text only (the text you would send to check_reply), with no commentary; keep any ACTION lines at the top, and you may add ACTION lines in the same format if a fix needs a tool call."
def selfcheck(c,rep,hist,d0):
    p=retry_prompt(c,hist)+SC_HEAD.format(d=d0,rules=RULES)+(SC_TAIL_N if hist and not a.nostub else SC_TAIL_1)
    key=hashlib.sha256(('SC1\0'+SYSTEM+'\0'+p+'\0'+a.model+'\0'+str(rep)).encode()).hexdigest(); cp=f'{HERE}/scache/{key}.json'
    if os.path.exists(cp): return json.load(open(cp))
    for _ in range(3):
        t=time.time()
        try:
            r=cp_run(['claude','-p','--model',a.model,'--tools','','--settings','{"disableAllHooks":true}','--system-prompt',SYSTEM,'--output-format','json'],p,300)
            j=json.loads(r.stdout); txt=(j.get('result') or '').strip()
            if not txt: continue
            u=j.get('usage') or {}
            o={'draft':txt,'ms':int((time.time()-t)*1000),'tokens':u.get('output_tokens'),'in_tokens':(u.get('input_tokens') or 0)+(u.get('cache_read_input_tokens') or 0)+(u.get('cache_creation_input_tokens') or 0),'cost':j.get('total_cost_usd')}
            json.dump(o,open(cp,'w')); return o
        except Exception: pass
    return None
def rule_check(c,d,actions=()):
    r=subprocess.run(['bun',HERE+'/det78.ts'],input=json.dumps({'draft':d,'c':c,'actions':list(actions)}),capture_output=True,text=True,env=dict(os.environ,REG=REG,SEED='1' if a.seed else '0'),timeout=60)
    return json.loads(r.stdout.strip().splitlines()[-1])
def judge(c,d,rep):
    cc=dict(c); cc['draft']=d; prompt=jr.build_prompt(cc,'0630')
    key=hashlib.sha256((RULES+'\0'+prompt+'\0haiku\0medium\0'+str(rep)).encode()).hexdigest()
    for cp in (f'{HERE}/jcache/{key}.json',f'{W78D}/jcache/{key}.json',f'{W76D}/jcache/{key}.json',f'{W69}/jcache/{key}.json',f'{W46}/jcache/{key}.json'):
        if os.path.exists(cp): return json.load(open(cp))
    cp=f'{HERE}/jcache/{key}.json'
    for _ in range(3):
        try:
            r=cp_run(['claude','-p','--model','haiku','--effort','medium','--tools','','--settings','{"disableAllHooks":true}','--system-prompt',RULES,'--output-format','json'],prompt,120)
            v=jr.parse(json.loads(r.stdout).get('result') or '')
            if v: json.dump(v,open(cp,'w')); return v
        except Exception: pass
    return None
def sjudge(c,d,rep):
    cc=dict(c); cc['draft']=d; prompt=jr.build_prompt(cc,'0630')
    key=hashlib.sha256((RULES+'\0claude-sonnet-5-5\0'+prompt+'\0'+str(rep)).encode()).hexdigest()
    cp=f'{HERE}/jcache/s_{key}.json'
    for q in (cp,f'{W78D}/jcache/s_{key}.json',f'{W76D}/jcache/s_{key}.json',f'{W69}/jcache/s_{key}.json'):
        if os.path.exists(q): return json.load(open(q))
    for _ in range(3):
        try:
            r=cp_run(['claude','-p','--model','claude-sonnet-5-5','--tools','','--settings','{"disableAllHooks":true}','--system-prompt',RULES,'--output-format','json'],prompt,180)
            v=jr.parse(json.loads(r.stdout).get('result') or '')
            if v: json.dump(v,open(cp,'w')); return v
        except Exception: pass
    return None
def letter(t):
    m=re.match(r'^\s*\(?([a-g])\)',t,re.I); return m.group(1).lower() if m else '?'
def c2(c,d,rep):
    with ThreadPoolExecutor(2) as ex:
        fh=ex.submit(judge,c,d,rep); fs=ex.submit(sjudge,c,d,rep); h=fh.result(); s=fs.result()
    if h is None or s is None: return None
    hf,sf=not h['ok'],not s['ok']
    hab=hf and any(letter(t) in 'ab' and letter(t)!='?' for t in h['problems']); sab=sf and any(letter(t) in 'ab' and letter(t)!='?' for t in s['problems'])
    if hf and sf: return {'ok':False,'problems':s['problems']}
    if sab: return {'ok':False,'problems':s['problems']}
    if hab: return {'ok':False,'problems':h['problems']}
    return {'ok':True,'problems':[]}
def work(job):
    c,rep=job; hist=[]; rounds=[]; turn_acts=[]; cs=c
    for n in range(1,a.cap+1):
        d=draft(c,rep,hist)
        if not d: return dict(id=c['id'],rep=rep,error='draft')
        d0=d; sc=None
        if a.selfcheck:
            sc=selfcheck(c,rep,hist,d['draft'])
            if not sc: return dict(id=c['id'],rep=rep,error='selfcheck')
            d=dict(d0,draft=sc['draft'])
        new=[]; text=d['draft']
        if n>1 and not a.nostub:
            al,text=split_actions(d['draft'])
            for tool,args in al:
                e,res=stub_event(tool,args); new.append({'e':e,'result':res}); turn_acts.append({'e':e,'result':res})
        if not text: text=d['draft']
        rc=rule_check(c,text,turn_acts); blk=rc['blocking']; jv=None
        if turn_acts:
            cs=dict(c); fx=rc.get('facts',{})
            stub_ev='\n'.join(f"[{x['e']['tool']} {json.dumps({k:v for k,v in x['e'].items() if k!='tool'})[:160]}] {x['result']}" for x in turn_acts)
            cs['hook_evidence']=((c.get('hook_evidence') or '').rstrip()+'\n'+stub_ev).strip(); cs['acted']=bool(fx.get('acted')); cs['launch']=bool(fx.get('launch'))
        if blk: probs=[p['text'] for p in blk]; ids=[p['id'] for p in blk]
        else:
            jv=c2(cs,text,rep) if a.judge=='c2' else judge(cs,text,rep)
            if jv is None: return dict(id=c['id'],rep=rep,error='judge')
            probs=[f'judge: {t}' for t in jv['problems']] if not jv['ok'] else []
            ids=['judge:'+(re.match(r'^\s*\(?([a-g])\)',t,re.I).group(1).lower() if re.match(r'^\s*\(?([a-g])\)',t,re.I) else '?') for t in jv['problems']] if not jv['ok'] else []
        rounds.append(dict(n=n,draft=text,raw=d['draft'] if new else None,actions=[x['e'] for x in new],facts=rc.get('facts'),ids=ids,problems=probs,tokens=d0['tokens'],cost=d0.get('cost'),sc_tokens=sc and sc['tokens'],sc_in=sc and sc.get('in_tokens'),sc_cost=sc and sc.get('cost'),pre=d0['draft'] if sc else None))
        if not probs: return dict(id=c['id'],rep=rep,rounds=n,passed=True,detail=rounds)
        if n==a.cap: break
        res=f"Deep mode: fix these, then call check_reply again ({n}/{a.cap}): "+' '.join(f'{i+1}) {t}' for i,t in enumerate(probs))
        at=('Tool calls you made this turn and their results:\n'+'\n'.join(f"ACTION: {x['e']['tool']} {json.dumps({k:v for k,v in x['e'].items() if k!='tool'})[:160]} -> {x['result']}" for x in new)+'\n\n') if new else ''
        hist.append(((text,at) if at else text,res))
    return dict(id=c['id'],rep=rep,rounds=a.cap,passed=False,detail=rounds)
WLOCK=threading.Lock()
def main():
    jobs=[(c,i) for c in cases for i in range(a.reps)]
    side=os.environ.get('W82_SIDE','cloud'); out=f'{HERE}/results/{a.name}.{side}.json.gz'; done={}; mine={}
    for f in sorted(glob.glob(f'{HERE}/results/{a.name}.*.json.gz')):
        try: L=json.load(gzip.open(f,'rt'))
        except Exception as e: print('skip unreadable',f,e,flush=True); continue
        for r in L:
            k=(r['id'],r['rep'])
            if f==out: mine[k]=r
            if k not in done or (done[k].get('error') and not r.get('error')): done[k]=r
    todo=[j for j in jobs if (j[0]['id'],j[1]) not in done or done[(j[0]['id'],j[1])].get('error')]
    if os.environ.get('W82_REVERSE')=='1': todo.reverse()
    print('START',a.name,'side',side,'done',len(jobs)-len(todo),'/',len(jobs),'todo',len(todo),flush=True)
    def run(j):
        if past_deadline(): return None
        r=work(j)
        if STOP.is_set() and r.get('error'): return None  # interrupted: leave for the next firing
        with WLOCK:
            done[(j[0]['id'],j[1])]=r; mine[(j[0]['id'],j[1])]=r
            with gzip.open(out+'.tmp','wt') as f: json.dump(list(mine.values()),f)
            os.replace(out+'.tmp',out)
        print(j[0]['id'],j[1],r.get('rounds'),r.get('passed'),[x['ids'] for x in r.get('detail',[])],flush=True); return r
    with ThreadPoolExecutor(a.par) as ex: list(ex.map(run,todo))
    rs=[done[k] for k in {(c['id'],i) for c,i in jobs} if k in done and 'rounds' in done[k]]
    print('DONE' if len(rs)==len(jobs) else 'PARTIAL',a.name,'n',len(rs),'/',len(jobs),'mean rounds',sum(r['rounds'] for r in rs)/max(1,len(rs)),'pass',sum(r['passed'] for r in rs),'errors',sum(1 for k in {(c['id'],i) for c,i in jobs} if k in done and 'rounds' not in done[k]),WHY['v'],flush=True)
    sys.exit(0 if len(rs)==len(jobs) else (75 if WHY['v'].startswith('limit') else 3))
main()
