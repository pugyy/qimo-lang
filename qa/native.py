"""Windows x64 machine-code acceptance. QIMO_BFLAT can point to a local bflat release."""
import json,os,sys,time,statistics,struct,subprocess,tempfile,hashlib
from pathlib import Path
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'bench'))
from general import cases
q=root/'qimo.exe'
report={}
def run(*args,env={},bad=False,cwd=None):
    r=subprocess.run(args,cwd=cwd or d,capture_output=True,timeout=180,env=dict(os.environ,**env))
    out=(r.stdout+r.stderr).decode('utf8','replace').strip()
    if bool(r.returncode)!=bad:raise RuntimeError((args,r.returncode,out[:1200]))
    return out.replace('\r\n','\n')
def build(src):
    exe=d/'app.exe'
    run(q,'构建','--原生',src,exe)
    b=exe.read_bytes()
    offset=struct.unpack_from('<I',b,60)[0]
    assert b[offset:offset+6]==b'PE\0\0d\x86'
    assert struct.unpack_from('<H',b,offset+24)[0]==0x20b
    assert struct.unpack_from('<II',b,offset+24+112+14*8)==(0,0)
    assert b[-4:]!=b'QVM1'
    return exe
def measure(name,src,want):
    exe=build(src)
    assert run(exe)==want,name
    samples=[]
    for _ in range(5):
        t=time.perf_counter()
        assert run(exe)==want
        samples.append(round((time.perf_counter()-t)*1000,3))
    report[name]=dict(median=statistics.median(samples),ms=samples,bytes=exe.stat().st_size)
    print(name,report[name]['median'],flush=True)
with tempfile.TemporaryDirectory(prefix='QimoAot-') as td:
    d=Path(td);file=d/'source.qm'
    for name,(src,want) in cases.items():
        file.write_text(src,'utf8')
        measure(name,file,want)
    # Every standalone console entry, plus projects with a separate entry file.
    entries=sorted(f.name for f in (root/'示例').glob('*.qm') if f.name!='原生核价.qm')
    entries+=['寄单','账本/账本.qm','并行索引']
    for name in entries:
        src=root/'示例'/name
        exe=build(src)
        cwd=src if src.is_dir() else d
        want=run(q,'运行',src,cwd=cwd)
        got=run(exe,cwd=cwd)
        if name=='回收压力.qm':
            # The two GC implementations have different counters.
            assert want.splitlines()[0]==got.splitlines()[0]=='1088890'
        else:
            assert want==got,(name,want,got)
        print('PASS',name,flush=True)
    for name,script,want in [('借墨','书名=文心雕龙|入库|借出|?提示|归还|?提示|?统计','已归还'),
                              ('原生核价.qm','金额=50|会员|计算|?结果','免邮'),
                              ('行笺/行笺.qm','输入=验证|新增|?状态','已新增')]:
        exe=build(root/'示例'/name)
        s=run(exe,str(d/(want+'.data')),env={'QIMO_GUI_TEST':script})
        assert want in s,s
        print('PASS',name,flush=True)
    file.write_text('''函数 契约(n:整数)->整数 保证 结果==n{返回 n+1}
令 可变 列=[1,2]
令 旧=列
列[0]=9
断言 旧[0]==1
输出(契约(1))''','utf8')
    exe=build(file)
    assert 'E301' in run(exe,bad=True)
    assert 'E305' in run(exe,bad=True,env={'QIMO_ALLOW':'无'})
    file.write_text('令 可变 除数=0\n输出(3+(4 % 除数))','utf8')
    exe=build(file)
    err=run(exe,bad=True)
    assert '2:9' in err,err
    print('PASS native contracts / snapshots / permissions')
    if '--save' in sys.argv:(root/'bench/native.json').write_text(json.dumps(report,indent=2),'utf8')
