"""Windows x64 reproducibility and differential tests, using only temporary outputs."""
import hashlib, json, os, shutil, struct, subprocess, sys, tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
q = root/'qimo.exe'
cc = root/'qmcc.exe'
cases = 0
env = {k:v for k,v in os.environ.items() if not k.upper().startswith(('QIMO_', 'GO', 'ZIG_'))}
env['PATH'] = os.environ['SystemRoot'] + r'\System32'

def verify(ok, label):
    global cases
    if not ok:
        raise AssertionError(label)
    cases += 1

def run(*args, fail='', extra=None):
    res = subprocess.run(args, cwd=d, timeout=90, capture_output=True, env={**env, **(extra or {})})
    s = (res.stdout+res.stderr).decode('utf8','replace').replace('\r\n','\n').strip()
    if (fail and (res.returncode == 0 or fail not in s)) or (not fail and res.returncode):
        raise AssertionError((args,res.returncode,fail,s[:500]))
    return s

def image(path):
    b=path.read_bytes()
    u=lambda i:struct.unpack_from('<I',b,i)[0]
    pe=u(60)
    h=pe+24
    verify(b[:2]==b'MZ' and b[pe:pe+6]==b'PE\0\0d\x86' and b[h:h+2]==b'\x0b\x02',path)
    verify(b[h+224:h+232]==bytes(8) and not b.endswith(b'QVM1'), 'unexpected CLR or VM')
    # The autonomous linker places .idata at RVA 4096, file offset 512.
    resolve=lambda x: x-4096+512
    desc=resolve(u(h+120))
    dlls=[]
    while u(desc+12):
        i=resolve(u(desc+12))
        dlls.append(b[i:b.index(0,i)].lower())
        desc+=20
    verify(sorted(dlls)==[b'kernel32.dll',b'shell32.dll'],dlls)
    return hashlib.sha256(b).hexdigest()

with tempfile.TemporaryDirectory(prefix='QimoCore-') as td:
    d=Path(td)
    seed=d/'seed.exe'
    shutil.copy(cc,seed)
    for name in ('编译器.qm','基座.qm','规则前端.qm'):
        shutil.copy(root/'内核'/name,d/name)
    expected=image(seed)
    for stage in range(1,4):
        child=d/f'stage{stage}.exe'
        run(seed,'编译器.qm',child)
        verify(image(child)==expected,stage)
        seed=child
    print('PASS 自举',expected,flush=True)
    for i,name in enumerate(('主程序.qm','寄单/主程序.qm','运费.qm','分支证明.qm','流程入门.qm','../自举/校验.qm','泛型.qm','单位检查.qm','中文规则.qm')):
        src=(root/'示例'/name).resolve()
        args=[src.parent/'订单.csv'] if '寄单' in name else []
        a,b=d/f'a{i}.exe',d/f'b{i}.exe'
        run(seed,src,a)
        run(q,'构建','--自主',src,b)
        verify(image(a)==image(b),name)
        verify(run(a,*args)==run(q,'运行',src,*args),name)
    samples=root/'示例/寄单'
    run(seed,samples/'主程序.qm','test.exe','--测试')
    verify(run(d/'test.exe').count('通过  ')==5,'native module tests')
    run(seed,root/'示例/泛型.qm','generics.exe','--测试')
    verify('通过  泛型与回执' in run(d/'generics.exe'),'generic tests')
    run(q,'验收','--自主',samples,'offer.exe')
    receipt=(d/'offer.契单.md').read_text('utf8')
    verify('自主内核' in receipt and expected in receipt and (d/'offer.exe').read_bytes()==(d/'a1.exe').read_bytes(),'receipt')
    run(q,'验收','--自主',samples,'offer.exe',fail='不覆盖')
    run(q,'构建','--原生','--自主',samples,'other.exe',fail='一个构建后端')
    run(q,'构建','--自主',root/'示例/任务组.qm','tasks.exe',fail='E501')
    verify(not (d/'tasks.exe').exists(),'silent fallback')
    run(d/'a0.exe',fail='E305',extra={'QIMO_ALLOW':'无'})
    verify(run(d/'a0.exe',extra={'QIMO_ALLOW':'终端'})=='14元','terminal')
    src=d/'单测.qm'
    def build(source):
        src.write_text(source,'utf8')
        dest=d/(hashlib.sha256(source.encode()).hexdigest()[:16]+'.exe')
        run(seed,src,dest)
        return dest
    run(build('函数 差(x:整数)->整数 保证 结果==x {返回 x+1}\n输出(差(3))'),fail='E301')
    run(build('输出(9223372036854775807+1)'),fail='E110')
    run(build('输出(3037000500*3037000500)'),fail='E110')
    run(build('令 a=[1,2]\n输出(a[2])'),fail='E110')
    src.write_text('输出(3+"甲")','utf8')
    run(seed,src,d/'bad.exe',fail='不能混用')
    verify(not (d/'bad.exe').exists(),'invalid program created')
    code='''令 可变 字:字典[整数]=字典()
令 可变 i=0
当 i<30000 {
    记入(字,文本(i),i)
    i=i+1
}
令 留=字
记入(字,"1",30000)
令 可变 甲=["甲","乙"]
令 乙=甲
甲[0]="丙"
输出(乙[0],甲[0],取值(留,"1",-1),取值(字,"1",-1),取值(字,"29999",-1),长度(字))'''
    app=build(code)
    verify(run(app)=='甲 丙 1 30000 29999 30000','alias or resize')
    before=app.read_bytes()
    run(seed,src,app,fail='创建')
    verify(before==app.read_bytes(),'overwrite')
    loops=build("""令 基数=2
令 门槛=基数*3
函数 加上(x:整数)->整数 {返回 x+门槛}
令 可变 n=0
遍历 i 在 范围(0,20) {
    遍历 j 在 [0,1,2] {
        若 j==0 {继续}
        若 i==2 {继续 2}
        若 i==5 {跳出 2}
        n=n+1
    }
}
令 可变 k=0
当 k<10 {
    k=k+1
    若 k<2 {继续}
    若 k==4 {跳出}
    n=n+1
}
输出(n,k,加上(n))""")
    verify(run(loops)==run(q,'运行',src)=='10 4 16','jump or constant binding')
    src.write_text('当 真 {跳出 2}','utf8')
    run(seed,src,d/'unbound.exe',fail='循环层数')
    reader=build('''结构 书(题:文本,价:整数,库存:布尔)
接 值=解码(读取("输入.json"),书) 否则 错 {终止(错)}
输出(JSON(值))''')
    payload=d/'输入.json'
    data={'库存':True,'价':-9223372036854775808,'题':'契\r墨\x00🌊\\\n"'}
    payload.write_text(json.dumps(data),'utf8')
    verify(json.loads(run(reader))==data,'decoded field or escape changed')
    for s,err in [('{"题":"a","题":"b"}','重复'),('{"价":1,"题":2,"库存":false}','类型'),
                  ('{"题":"a"}','数量'),('{"价":9223372036854775808}','无效'),
                  ('{"题":"\\ud800"}','无效'),('{"题":"x"} {}','多余')]:
        payload.write_text(s,'utf8')
        run(reader,fail=err)
    stress=(root/'示例/回收压力.qm').read_text('utf8')
    report={}
    for n,answer in ((200000,1088890),(1000000,5888890)):
        exe=build(stress.replace('200000',str(n)).replace('1088890',str(answer)))
        result,cycles,freed,peak=map(int,run(exe).split())
        verify(result==answer and cycles>0 and freed>=n and 0<peak<2**21,'GC failure')
        report[n]=dict(result=result,cycles=cycles,freed=freed,peak_bytes=peak)
    verify(report[1000000]['peak_bytes']<2*report[200000]['peak_bytes'],'retained temporaries')
    if '--save' in sys.argv:
        (root/'bench/core-gc.json').write_text(json.dumps(report,indent=2),'utf8')
    print('GC',report)
    print('PASS 自主内核',cases,'项断言，另含负例及命令退出状态检查')
