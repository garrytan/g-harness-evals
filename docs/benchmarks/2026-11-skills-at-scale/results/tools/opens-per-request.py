
import json,glob,os,sys,collections
if len(sys.argv)!=2: sys.exit('usage: opens-per-request.py <raw>  (the folder holding the merged main, r2 and r3 runs)')
S=os.path.join(sys.argv[1],'')
rec={}
for run in ['main','r2','r3']:
    for l in open(S+run+'/trials.jsonl'):
        t=json.loads(l)
        if t['cell'].startswith('t-'): continue
        if not t['cell'].endswith('-1500') and not t['cell'].endswith('-700'): continue
        if t.get('cap_stop') is True: continue
        rec[(t['cell'],t['task_id'] if 'task_id' in t else t.get('task'))]=(run,t)
agg=collections.defaultdict(lambda:[0,0,0])
for (cell,task),(run,t) in rec.items():
    if task is None or task.startswith('l-n'): continue
    d=glob.glob(S+run+'/trials/'+cell+'/'+task+'/r*/got-skill.json')
    if not d: continue
    g=json.load(open(d[0]))
    k=len(set(g.get('catalog_opened') or []))
    a=agg[cell]; a[0]+=1; a[1]+=k; a[2]+= (k>=2)
for c in sorted(agg):
    n,s,m=agg[c]; print(c,n,'mean %.2f'%(s/n),'2+ %.1f%%'%(100*m/n))
