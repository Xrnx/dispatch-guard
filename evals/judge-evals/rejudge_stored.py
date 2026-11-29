#!/usr/bin/env python3 -I
"""Re-judge stored replay drafts (w46 results/*.json: {results:[{id,rep,draft}]}) with a rules file; prints pass counts per arm.
usage: rejudge_stored.py RULES OUT.json ARM.json [ARM.json ...]   (cases looked up by id in CASES_DIR/cases*.jsonl)"""
import sys,os,json,glob,importlib.util
from concurrent.futures import ThreadPoolExecutor
here=os.path.dirname(os.path.abspath(__file__))
sp=importlib.util.spec_from_file_location('jr',here+'/judge_run.py'); jr=importlib.util.module_from_spec(sp); sp.loader.exec_module(jr)
rules=open(sys.argv[1]).read().strip(); out=sys.argv[2]; arms=sys.argv[3:]
CASES=os.environ.get('CASES_DIR','../cases/replay')
src={}
for f in glob.glob(CASES+'/cases*.jsonl'):
    for l in open(f):
        if l.strip(): d=json.loads(l); src[d['id']]=d
jobs=[]
for a in arms:
    for r in json.load(open(a))['results']:
        c=dict(src[r['id']]); c['draft']=r['draft']; jobs.append((os.path.basename(a),c,r['rep']))
with ThreadPoolExecutor(int(os.environ.get('JUDGE_PAR','24'))) as ex:
    res=list(ex.map(lambda j: jr.call(rules,j[1],j[2]),jobs))
S={}
for (a,c,rep),r in zip(jobs,res):
    v=r['verdict']; s=S.setdefault(a,{'n':0,'pass':0,'err':0})
    s['n']+=1
    if v is None: s['err']+=1
    elif v['ok']: s['pass']+=1
json.dump(S,open(out,'w'),indent=1); print(json.dumps(S,indent=1))
