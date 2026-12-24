"""Compare two QVM builds in consecutive, alternating pairs; never change the baseline."""
from general import cases, root
from pathlib import Path
import tempfile,subprocess,sys,os,time,json,statistics
old=Path(sys.argv[1]).resolve()
new=root/'qimo.exe'
out={}
with tempfile.TemporaryDirectory(prefix='QimoPairs-') as td:
    t=Path(td)
    for name,(s,want) in cases.items():
        f=t/'pair.qm';f.write_text(s,'utf8')
        results=[[],[]]
        exes=[t/(name+str(j)+'.exe') for j in (0,1)]
        for j,cmd in enumerate([old,new]):
            subprocess.run([cmd,'构建',f,exes[j]],check=True,stdout=subprocess.PIPE)
        for r in range(8):
            for j in (0,1) if r%2 else (1,0):
                start=time.perf_counter()
                b=subprocess.check_output([exes[j]],env=dict(os.environ,QIMO_SPECIAL='0'),timeout=45)
                ms=round((time.perf_counter()-start)*1000,3)
                assert b.decode('utf8').strip()==want
                if r:results[j].append(ms)
        m=list(map(statistics.median,results))
        ratio=round(m[1]/m[0],3)
        out[name]=dict(previous=results[0],current=results[1],medians=m,ratio=ratio)
        print(name,m,ratio,flush=True)
if '--save' in sys.argv:(root/'bench/paired.json').write_text(json.dumps(out,indent=2),'utf8')
if any(x['ratio']>1.2 for x in out.values()):sys.exit(1)
