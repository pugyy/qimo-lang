"""Synthetic build and process working set on Windows x64. No external dependencies."""
import argparse, json, time, tempfile, subprocess, ctypes as C, statistics, sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--save',type=Path)
parser.add_argument('--native',action='store_true')
parser.add_argument('--check',action='store_true')
opts=parser.parse_args()
class Counters(C.Structure):
    _fields_=[('cb',C.c_uint32),('faults',C.c_uint32),('peak',C.c_size_t)]+[('x%d'%i,C.c_size_t) for i in range(7)]
mem=C.WinDLL('psapi').GetProcessMemoryInfo
mem.argtypes=[C.c_void_p,C.POINTER(Counters),C.c_uint32]
def measure(*cmd):
    t=time.perf_counter()
    p=subprocess.Popen(cmd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    out=p.communicate(timeout=600)[0].decode('utf8').strip()
    if p.returncode:raise RuntimeError(out[:400])
    ms=round((time.perf_counter()-t)*1000,3)
    info=Counters();info.cb=C.sizeof(info)
    if not mem(int(p._handle),C.byref(info),info.cb):raise C.WinError()
    return ms,round(info.peak/1048576,3),out
with tempfile.TemporaryDirectory(prefix='QimoScale-') as folder:
    d=Path(folder);exe=d/'app.exe';src=d/'入口.qm'
    def module(i,step):
        body=[f'函数 模块{i}(值:整数) -> 整数 {{','令 可变 合计 = 值']
        body+=['合计 = 合计 + '+str(step)]*496+['返回 合计','}']
        assert len(body)==500
        (d/f'M{i}.qm').write_text('\n'.join(body)+'\n','utf8')
    for i in range(200):module(i,1)
    src.write_text('\n'.join([f'引入 "M{i}.qm"' for i in range(200)]+['令 可变 结果值 = 0']+[f'结果值 = 模块{i}(结果值)' for i in range(200)]+['输出(结果值)']),'utf8')
    def build():return measure(root/'qimo.exe','构建',*(['--原生'] if opts.native else []),src,exe)
    if not opts.native:build()
    samples=[build() for i in range(1 if opts.native else 3)]
    start=measure(exe);assert start[2]=='99200',start
    module(99,2);changed=build()
    assert measure(exe)[2]=='99696'
    summary={'backend':'NativeAOT' if opts.native else 'QVM','modules':200,'module_lines':100000,'samples_ms':[x[0] for x in samples],
      'median_ms':statistics.median(x[0] for x in samples),'build_peak_MiB':max(x[1] for x in samples),
      'rebuild_after_edit_ms':changed[0],'run_ms':start[0],'run_peak_MiB':start[1],'bytes':exe.stat().st_size,'outputs':[99200,99696]}
    print(summary)
    if opts.check:
        baseline=json.loads((root/('bench/scale-native.json' if opts.native else 'bench/scale.json')).read_text())
        if summary['median_ms']>baseline['median_ms']*1.2:sys.exit('scale regression >20%')
    elif opts.save:opts.save.write_text(json.dumps(summary,indent=2))
