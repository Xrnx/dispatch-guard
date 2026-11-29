import json,random
J=[json.loads(l) for l in open('../cases/j-all.jsonl') if l.strip()]
ids=sorted(c['id'] for c in J); random.Random(77).shuffle(ids)
h1=sorted(ids[:len(ids)//2]); h2=sorted(ids[len(ids)//2:])
json.dump({'seed':77,'method':'sorted ids, random.Random(77).shuffle, first floor(n/2)=half1','half1':h1,'half2':h2},open('../w77/split.json','w'),indent=1)
print(len(h1),len(h2))
