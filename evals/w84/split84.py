# W84 settled split: stratified by kind; within each kind sorted ids, random.Random(84).shuffle, first floor(n/2) = half1.
import json,glob,random
S=[json.load(open(f)) for f in sorted(glob.glob('../cases/settled/*.json'))]+[json.loads(l) for l in open('../cases/settled/w54-audit.jsonl') if l.strip()]
h1=[];h2=[]
for k in ('bad','benign'):
    ids=sorted(c['id'] for c in S if c.get('kind')==k); random.Random(84).shuffle(ids); n=len(ids)//2; h1+=ids[:n]; h2+=ids[n:]
json.dump({'seed':84,'method':'stratified by kind (bad, benign); per kind sorted ids, random.Random(84).shuffle, first floor(n/2)=half1','half1':sorted(h1),'half2':sorted(h2)},open('split.json','w'),indent=1)
print(len(h1),len(h2))
