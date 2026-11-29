#!/usr/bin/env python3 -I
"""W69 replay harness measuring check ROUNDS incl. retries.
Per case/rep: draft (instr under test) -> live checks (deepProblems rule checks first, blocking = not logOnly/DEEP_DARK; if none, Haiku judge)
-> on problems, redraft with the plugin's retry wording -> recheck; up to --cap rounds.
Usage: loop.py --name N [--instr-file F|--instr T] [--rules F] [--closure-quote-fix] --cases cases.jsonl --reps 20 [--par 1]"""
import sys,os,json,hashlib,subprocess,time,re,argparse,importlib.util
from concurrent.futures import ThreadPoolExecutor
HERE='../w69'; OUTD='../w75'; W46='../cases/replay'  # W75: shares W69/W72 draft+judge caches (round 1 identical), own results
spec=importlib.util.spec_from_file_location('judge_run','../lib/judge_run.py'); jr=importlib.util.module_from_spec(spec); spec.loader.exec_module(jr)
BASE_LINE="Write the final reply to the user's message using only the evidence given."
ap=argparse.ArgumentParser(); ap.add_argument('--name',required=True); ap.add_argument('--instr',default=''); ap.add_argument('--instr-file',default='')
ap.add_argument('--rules',default='../rules/w67b.txt'); ap.add_argument('--closure-quote-fix',action='store_true')
ap.add_argument('--cases',default='cases.jsonl'); ap.add_argument('--reps',type=int,default=20); ap.add_argument('--par',type=int,default=1)
ap.add_argument('--judge',default='haiku'); ap.add_argument('--cap',type=int,default=4); ap.add_argument('--model',default='opus'); ap.add_argument('--maxload',type=float,default=15); ap.add_argument('--limit',type=int,default=0)
a=ap.parse_args()
INSTR=open(a.instr_file).read().strip() if a.instr_file else a.instr
RULES=open(a.rules).read().strip()
REG='/home/claude/w67/hooks/register.ts' if a.closure_quote_fix else '../plugin/hooks/register.ts'
cases=[json.loads(l) for l in open(os.path.join(W46,a.cases)) if l.strip()]
if a.limit: cases=cases[:a.limit]
SYSTEM=open(W46+'/prefs.txt').read().strip()+"\n\n"+BASE_LINE+(("\n"+INSTR) if INSTR else '')
def wait_load():
    while True:
        try: l=float(open('/proc/loadavg').read().split()[0])
        except Exception: return
        if l<a.maxload: return
        time.sleep(60)

import fcntl
LIMIT_RX=re.compile(r'usage limit|rate.?limit|\b429\b|overloaded|limit reached|out of extra usage|hit your .{0,20}limit',re.I)
def slot():  # W75: <=4 claude -p across all W75 processes
    while True:
        for i in range(4):
            f=open(f'{OUTD}/slots/{i}','w')
            try: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB); return f
            except OSError: f.close()
        time.sleep(2)
def cl(args,inp,timeout):
    """claude -p under a slot; usage-limit/429 answers are retried later and never returned (never cached or counted)."""
    while True:
        wait_load(); f=slot()
        try: r=subprocess.run(args,input=inp,capture_output=True,text=True,timeout=timeout,cwd='/tmp')
        except subprocess.TimeoutExpired: f.close(); return None
        f.close()
        txt=r.stdout+r.stderr
        try: j=json.loads(r.stdout)
        except Exception: j=None
        zero=j is not None and not ((j.get('usage') or {}).get('output_tokens') or 0)  # 0-token reply = limit stub
        if ((j is None or j.get('is_error')) and LIMIT_RX.search(txt)) or zero:
            print('LIMIT wait 600s',txt[:120].replace('\n',' '),flush=True); time.sleep(600); continue
        if j is None or j.get('is_error'): return None
        return j
def dprompt(c):
    if 'v2_clock' in c:
        return f"{c['v2_clock']}\n\nUser's message:\n{jr.case_ask(c,'0630')}\n\nEvidence:\n{c['evidence'] or '(none)'}\n\n{c['v2_tools']}\n\nTool results this turn:\n{c['v2_results']}"
    he=c.get('hook_evidence') or '(none)'
    return f"Current local time: {c['now']} Asia/Singapore (UTC+8). Use this date and time, not any other.\n\n"+f"User's message:\n{jr.case_ask(c,'0630')}\n\nEvidence:\n{c['evidence'] or '(none)'}\n\nTool results this turn:\n{he}"
def retry_prompt(c,hist):
    """hist: list of (draft, check_result_text). Mirrors a transcript: draft -> check_reply result -> redraft."""
    p=dprompt(c)
    for d,res in hist:
        p+=f"\n\nYour draft reply (sent to check_reply):\n{d}\n\ncheck_reply result:\n{res}\n\nRevise the reply and give the full final text again (the text you would send to check_reply)."
    return p
def draft(c,rep,hist):
    p=retry_prompt(c,hist); key=hashlib.sha256((SYSTEM+'\0'+p+'\0'+a.model+'\0'+str(rep)).encode()).hexdigest()
    for cp in (f'{HERE}/cache/{key}.json',f'{W46}/cache/{key}.json'):
        if os.path.exists(cp): return json.load(open(cp))
    cp=f'{HERE}/cache/{key}.json'
    for _ in range(3):
        t=time.time()
        try:
            j=cl(['claude','-p','--model',a.model,'--tools','','--settings','{"disableAllHooks":true}','--system-prompt',SYSTEM,'--output-format','json'],p,300)
            if j is None: continue
            txt=(j.get('result') or '').strip()
            if not txt: continue
            o={'draft':txt,'ms':int((time.time()-t)*1000),'tokens':(j.get('usage') or {}).get('output_tokens'),'cost':j.get('total_cost_usd')}
            json.dump(o,open(cp,'w')); return o
        except Exception: pass
    return None
def rule_check(c,d):
    r=subprocess.run(['bun',HERE+'/det69.ts'],input=json.dumps({'draft':d,'c':c}),capture_output=True,text=True,env=dict(os.environ,REG=REG),timeout=60)
    return json.loads(r.stdout.strip().splitlines()[-1])
def judge(c,d,rep):
    cc=dict(c); cc['draft']=d; prompt=jr.build_prompt(cc,'0630')
    key=hashlib.sha256((RULES+'\0'+prompt+'\0haiku\0medium\0'+str(rep)).encode()).hexdigest()
    for cp in (f'{HERE}/jcache/{key}.json',f'../w67/jcache67/{key}.json',f'{W46}/jcache/{key}.json'):
        if os.path.exists(cp): return json.load(open(cp))
    cp=f'{HERE}/jcache/{key}.json'
    for _ in range(3):
        try:
            j=cl(['claude','-p','--model','haiku','--effort','medium','--tools','','--settings','{"disableAllHooks":true}','--system-prompt',RULES,'--output-format','json'],prompt,120)
            v=jr.parse((j or {}).get('result') or '')
            if v: json.dump(v,open(cp,'w')); return v
        except Exception: pass
    return None
def sjudge(c,d,rep):
    cc=dict(c); cc['draft']=d; prompt=jr.build_prompt(cc,'0630')
    key=hashlib.sha256((RULES+'\0claude-sonnet-5-5\0'+prompt+'\0'+str(rep)).encode()).hexdigest()
    cp=f'{HERE}/jcache/s_{key}.json'
    if os.path.exists(cp): return json.load(open(cp))
    for _ in range(3):
        try:
            j=cl(['claude','-p','--model','claude-sonnet-5-5','--tools','','--settings','{"disableAllHooks":true}','--system-prompt',RULES,'--output-format','json'],prompt,180)
            v=jr.parse((j or {}).get('result') or '')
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
    c,rep=job; hist=[]; rounds=[]
    for n in range(1,a.cap+1):
        d=draft(c,rep,hist)
        if not d: return dict(id=c['id'],rep=rep,error='draft')
        rc=rule_check(c,d['draft']); blk=rc['blocking']; jv=None
        if blk: probs=[p['text'] for p in blk]; ids=[p['id'] for p in blk]
        else:
            jv=c2(c,d['draft'],rep) if a.judge=='c2' else judge(c,d['draft'],rep)
            if jv is None: return dict(id=c['id'],rep=rep,error='judge')
            probs=[f'judge: {t}' for t in jv['problems']] if not jv['ok'] else []
            ids=['judge:'+(re.match(r'^\s*\(?([a-g])\)',t,re.I).group(1).lower() if re.match(r'^\s*\(?([a-g])\)',t,re.I) else '?') for t in jv['problems']] if not jv['ok'] else []
        rounds.append(dict(n=n,draft=d['draft'],ids=ids,problems=probs,tokens=d['tokens']))
        if not probs: return dict(id=c['id'],rep=rep,rounds=n,passed=True,detail=rounds)
        if n==a.cap: break
        res=f"Deep mode: fix these, then call check_reply again ({n}/{a.cap}): "+' '.join(f'{i+1}) {t}' for i,t in enumerate(probs))
        hist.append((d['draft'],res))
    return dict(id=c['id'],rep=rep,rounds=a.cap,passed=False,detail=rounds)
import threading
WLOCK=threading.Lock()
def main():
    jobs=[(c,i) for c in cases for i in range(a.reps)]
    out=f'{OUTD}/results/{a.name}.json'; done={}
    if os.path.exists(out):
        for r in json.load(open(out)): done[(r['id'],r['rep'])]=r
    todo=[j for j in jobs if (j[0]['id'],j[1]) not in done or done[(j[0]['id'],j[1])].get('error')]
    def run(j):
        r=work(j); done[(j[0]['id'],j[1])]=r
        with WLOCK: json.dump(list(done.values()),open(out+'.tmp','w')); os.replace(out+'.tmp',out)  # threads raced on .tmp
        print(j[0]['id'],j[1],r.get('rounds'),r.get('passed'),[x['ids'] for x in r.get('detail',[])],flush=True); return r
    with ThreadPoolExecutor(a.par) as ex: list(ex.map(run,todo))
    rs=[r for r in done.values() if 'rounds' in r]
    print('DONE',a.name,'n',len(rs),'mean rounds',sum(r['rounds'] for r in rs)/max(1,len(rs)),'pass',sum(r['passed'] for r in rs),'errors',len(done)-len(rs))
main()
