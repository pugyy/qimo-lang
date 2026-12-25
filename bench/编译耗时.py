"""Interleaved, wall-clock compiler test on Windows. Pass a trusted comparison compiler."""
import hashlib,json,os,statistics,subprocess,sys,tempfile,time
from pathlib import Path
root=Path(__file__).resolve().parents[1]
old,new=Path(sys.argv[1]).resolve(),root/'qmcc.exe'
env={'SystemRoot':os.environ['SystemRoot'],'PATH':os.environ['SystemRoot']+'\\System32'}
digest=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
report=dict(old=digest(old),new=digest(new),samples=9,unit='ms',os='Windows x64',cases={})
with tempfile.TemporaryDirectory() as temp:
    d=Path(temp)
    def once(tool,cmd):
        dest=d/f'{time.time_ns()}.exe'
        args=[tool,*[dest if x=='OUT' else x for x in cmd]]
        start=time.perf_counter_ns()
        run=subprocess.run(args,env=env,capture_output=True,cwd=root,timeout=40)
        ms=round((time.perf_counter_ns()-start)/1e6,3)
        assert run.returncode==0,(args,run.stderr.decode())
        if 'OUT' in cmd: assert dest.exists()
        return ms,digest(dest) if dest.exists() else None
    for label,cmd in [('self',['内核/编译器.qm','OUT']),('check',['检查','内核/编译器.qm']),('multi',['示例/寄单/主程序.qm','OUT']),('borrow',['docs/借书.qm','OUT'])]:
        samples=[[],[]]
        expected=[once(tool,cmd)[1] for tool in (old,new)]
        for n in range(report['samples']):
            for ix in [n%2,1-n%2]:
                ms,h=once([old,new][ix],cmd)
                assert h==expected[ix]
                samples[ix].append(ms)
        before,after=map(statistics.median,samples)
        report['cases'][label]=dict(args=cmd,old_ms=samples[0],new_ms=samples[1],old_median=before,new_median=after,saved_percent=round(100*(1-after/before),1),same_image=expected[0]==expected[1] if expected[0] else None)
        print(label,before,after,report['cases'][label]['saved_percent'],expected[0]==expected[1],flush=True)
    for ext in ['exe','dll','wasm']:
        def make():
            f=d/f'{time.time_ns()}.{ext}'
            ms,_=once(new,['刻印','docs/借期.qm','借期',str(f),'--严约','docs/借期.qmc'])
            return ms,f
        _,base=make()
        series=[]
        for _ in range(report['samples']):
            ms,f=make()
            assert digest(f)==digest(base)
            series.append(ms)
        report['cases'][ext]=dict(new_ms=series,new_median=statistics.median(series),size=base.stat().st_size)
        print(ext,statistics.median(series),base.stat().st_size)
if len(sys.argv)==3:
    with Path(sys.argv[2]).open('x',encoding='utf8') as f:
        json.dump(report,f,ensure_ascii=False,indent=2)
