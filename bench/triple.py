"""Alternating complete Windows processes. Never overwrite the historical gate."""
from general import cases, root
from pathlib import Path
import tempfile,subprocess,sys,os,time,json,statistics
old=Path(sys.argv[1]).resolve()
new=root/'qimo.exe'
out={}
env=dict(os.environ,QIMO_SPECIAL='0')
for k in ('QIMO_ENGINE','QIMO_ALLOW','QIMO_DEBUG','QIMO_TRACE'):env.pop(k,None)
with tempfile.TemporaryDirectory(prefix='QimoTriple-') as td:
    t=Path(td)
    for name,(s,want) in cases.items():
        f=t/'pair.qm';f.write_text(s,'utf8')
        jobs=[[old,'构建'],[new,'构建'],[new,'构建','--原生']]
        if '--core' in sys.argv:jobs.append([new,'构建','--自主'])
        exes=[t/(name+str(j)+'.exe') for j in range(len(jobs))]
        results=[[] for _ in jobs]
        for j,cmd in enumerate(jobs):
            subprocess.run([*cmd,f,exes[j]],check=True,stdout=subprocess.PIPE,timeout=180)
        for r in range(8):
            for i in range(len(jobs)):
                j=(i+r)%len(jobs)
                start=time.perf_counter()
                b=subprocess.check_output([exes[j]],env=env,timeout=60)
                ms=round((time.perf_counter()-start)*1000,3)
                assert b.decode('utf8').strip()==want,(name,j,b[:200])
                if r:results[j].append(ms)
        m=list(map(statistics.median,results))
        out[name]=dict(samples=results,medians=m,ratio=round(m[1]/m[0],3),aot_speed=round(m[1]/m[2],3))
        print(name,m,flush=True)
if '--save' in sys.argv:(root/'bench/triple.json').write_text(json.dumps(out,indent=2),'utf8')
if '--check' in sys.argv and any(x['ratio']>1.10 for x in out.values()):sys.exit(1)
