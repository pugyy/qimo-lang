"""复测 QVM。仅使用同目录的契墨编译器。"""
import json, pathlib, statistics, subprocess, tempfile, os, time, sys
base=pathlib.Path(__file__).resolve().parents[1]
def run(exe,*args):
    start=time.perf_counter_ns()
    out=subprocess.check_output([exe,*args],cwd=base,env=dict(os.environ,PATH='',GOROOT='',GOPATH=''),timeout=35)
    return (time.perf_counter_ns()-start)/1e6,out.decode('utf8').strip()
def report(q):
    data={}
    with tempfile.TemporaryDirectory() as folder:
        dest=pathlib.Path(folder)/'q.exe'
        for key,cmd in [('check',('检查','示例/寄单')),('build',('构建','示例/寄单',dest))]:
            run(q,*cmd);data[key]=[round(run(q,*cmd)[0],3) for _ in range(11)]
        data['bytes']=dest.stat().st_size
        data['startup']=[round(run(dest,base/'示例/寄单/订单.csv')[0],3) for _ in range(7)]
        for key,count,answer in [('整数',12000000,sum(range(97))*(12000000//97)+sum(range(12000000%97))),('文本',20000,60000)]:
            run(q,'构建','bench/'+key+'.qm',dest)
            times=[]
            for i in range(7):
                _,s=run(dest,str(count));n,t=map(int,s.split())
                assert n==answer,(answer,n)
                times.append(round(t/1e6,3))
            data[key]=times
    data['median_ms']={k:statistics.median(v) for k,v in data.items() if isinstance(v,list)}
    return data
if __name__=='__main__':
    data=report(base/'qimo.exe')
    print(data['median_ms'],data['bytes'])
    if '--save' in sys.argv:(base/'bench/QVM.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),'utf8')
