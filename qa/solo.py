"""Windows x64 交叉验证。Python 与 Node 只用作独立测试宿主。"""
from pathlib import Path
import ctypes as c, json, os, shutil, struct, subprocess, tempfile
root = Path(__file__).resolve().parents[1]
node = shutil.which("node")
if not node:
    raise SystemExit("运行 Wasm 对照测试需要 Node.js")
env = {"PATH": os.environ["SystemRoot"]+r"\System32", "SystemRoot": os.environ["SystemRoot"]}
calls = 0
rows = 0
libs = []
def run(*args, status=0, has="", stdin=None):
    global calls
    r = subprocess.run(args, cwd=d, env=env, capture_output=True, input=stdin, timeout=20)
    out = (r.stdout+r.stderr).decode("utf8").strip()
    assert (status is None and r.returncode != 0 or r.returncode == status) and has in out, (args,r.returncode,out[:400])
    calls += 1
    return out

def pe(path, dll):
    b = path.read_bytes()
    u = lambda off:struct.unpack_from("<I", b, off)[0]
    h = u(60)+24
    assert b[h-24:h-18] == b"PE\0\0d\x86" and b[h:h+2]==b"\x0b\x02"
    assert u(h+224)==0 and u(h+228)==0  # no CLR
    assert bool(u(h+16)) != dll
    assert bool(u(h+120)) != dll
    for i in range(2):
        flags = u(h+240+i*40+36)
        assert flags & 0xa0000000 != 0xa0000000
    if not dll:
        assert u(h+120)==4096
        names=[]
        while u(512+20*len(names)+12):
            off=u(512+20*len(names)+12)-4096+512
            names.append(b[off:b.index(0,off)])
        assert names==[b"kernel32.dll",b"shell32.dll"], names

js = r"""
const fs=require('fs'),assert=require('assert');
const {file,meta,cases}=JSON.parse(fs.readFileSync(0,'utf8'));
const m=new WebAssembly.Module(fs.readFileSync(file));
assert.deepStrictEqual(WebAssembly.Module.imports(m),[]);
const x=new WebAssembly.Instance(m).exports;
assert.deepStrictEqual(Object.keys(x),['qimo_match']);
assert.deepStrictEqual(JSON.parse(Buffer.from(WebAssembly.Module.customSections(m,'qimo')[0]).toString('utf8')),meta);
for(const [args,expected] of cases) assert.strictEqual(x.qimo_match(...args.map(BigInt)),expected);
"""
def put(name,body):
    p=d/name
    p.write_text(body,encoding="utf8")
    return p

def check(src,name,cases,pact=None):
    global rows
    extra=["--严约",pact] if pact else []
    files={}
    for ext in ("exe","dll","wasm"):
        f=d/(name+"."+ext)
        run(cc,"刻印",src,name,f,*extra,has="刻印完成")
        other=d/("copy-"+f.name)
        run(cc,"刻印",src,name,other,*extra)
        assert f.read_bytes()==other.read_bytes()
        files[ext]=f
    pe(files["dll"],True)
    pe(files["exe"],False)
    lib=c.CDLL(str(files["dll"]))
    libs.append(lib)
    meta=json.loads(c.string_at(c.addressof(c.c_char.in_dll(lib,"qimo_meta"))))
    assert meta['abi']==1 and meta['name']==name
    lib.qimo_match.argtypes=[c.c_longlong]*len(meta["inputs"])
    for args,expected in cases:
        assert lib.qimo_match(*args)==expected,(name,args,expected)
        rows+=1
    payload=dict(file=str(files["wasm"]),meta=meta,cases=[([str(i) for i in a],e) for a,e in cases])
    run(node,"-e",js,stdin=json.dumps(payload).encode())
    return files["exe"],meta

with tempfile.TemporaryDirectory(prefix="QimoSolo-") as tmp:
    d=Path(tmp)
    cc=d/"qmcc.exe"
    shutil.copy(root/"qmcc.exe",cc)
    loan=root/"docs/借期.qm"
    spec=loan.with_suffix(".qmc")
    exe,info=check(loan,"借期",[([a,b],0 if a not in (0,1) or b not in (0,1) else 1 if b==1 else 2+a)
                          for a in (-1,0,1,2) for b in (-1,0,1,2)],spec)
    run(exe,"教师","工具书",has="7天  ·  工具书限借一周")
    run(exe,"学生","普通书",has="30天")
    for args in [[],["无","普通书"],["学生","普通书","多余"]]:
        run(exe,*args,status=2,has="参数应为")
    run(cc,"求变",loan,"借期","30天","学生","工具书","--固定","身份",has="最少改动 1")
    run(cc,"求变",loan,"借期","60天","学生","工具书","--固定","身份",has="无解")
    run(cc,"求变",loan,"借期","7天","学生","工具书",has="无需改动")
    run(cc,"求变",loan,"借期","60天","学生","工具书",has="最少改动 2")
    run(cc,"求变",loan,"借期","60天","学生","工具书","--固定","其他",status=None,has="E107")
    bad=put("wrong.qm",loan.read_text("utf8").replace("则 7天","则 14天"))
    for ext in ("exe","dll","wasm"):
        target=d/("bad."+ext)
        run(cc,"刻印",bad,"借期",target,"--严约",spec,status=None,has="E306")
        assert not target.exists()
    for text,err in [("当 任意，工具书", "E201"),("当 学生，普通书","E202")]:
        orig=loan.read_text("utf8")
        broken=orig.replace(text,"当 教师，工具书" if err=="E201" else "当 任意，普通书")
        run(cc,"刻印",put("broken.qm",broken),"借期","wrong.exe",status=None,has=err)
        assert not (d/"wrong.exe").exists()
    small=-(1<<63)
    big=(1<<63)-1
    costs=root/"示例/中文规则.qm"
    cases=[]
    for who in range(-1,4):
        for n in [small,-1,0,1,49,50,51,98,99,100,big]:
            ix=0 if who not in (0,1,2) else 1 if n<0 else 2 if who==2 else 3+(n>=50) if who==1 else 5+(n>=99)
            cases.append(([who,n],ix))
    cost,meta=check(costs,"运费",cases,root/"示例/免邮约定.qmc")
    for (who,n),ix in cases:
        if ix:
            item=meta["rows"][ix-1]
            run(cost,["普通","会员","员工"][who],str(n)+"元",has=item["value"]+"  ·  "+item["reason"])
    for a in ["", "1","-元","0元 ","2件", "3.0元",str(big+1)+"元",str(small-1)+"元"]:
        run(cost,"会员",a,status=2)
    arg="，".join("参"+str(i)+"：整数" for i in range(64))
    prefix="任意，"*63
    edge=put("edge.qm",f'''规则 极端（{arg}） → 文本 {{
    当 {prefix}{small} 至 -129 则 “低🌊” 因 “低”
    当 {prefix}-128 至 {big-1} 则 “中” 因 “区间”
    当 {prefix}{big} 则 “高” 因 “最大”
}}''')
    nums=[small,-129,-128,0,127,128,big-1,big]
    file,meta=check(edge,"极端",[([0]*63+[n],1 if n<-128 else 3 if n==big else 2) for n in nums])
    run(file,*(["0"]*63),str(small),has="低🌊")
    run(file,*(["0"]*63),str(big),has="最大")
    one=put("one.qm",'规则 判定（输入：布尔） → 布尔 { 当 任意 则 真 因 “均可” }')
    ex,_=check(one,"判定",[([a],int(a in (0,1))) for a in (-1,0,1,2)])
    run(ex,"假",has="真")
    for n,expected in [("主程序","5151"),("单位检查","4200"),("分支证明","10"),("反例","结果 15元")]:
        f=d/(n+".exe")
        run(cc,root/"示例"/(n+".qm"),f,"--测试")
        run(f,status=None if n=="反例" else 0,has=expected)
    for body,err in [("范围（0元，2元）","E107"),("随机（1，10，0元，2元）","E107"),("[]","E107")]:
        f=put("test.qm","单位 元\n函数 原（甲：整数） → 整数 { 返回 甲 }\n穷举 原（"+body+"）")
        run(cc,f,"fail.exe","--测试",status=None,has=err)
        assert not (d/"fail.exe").exists()
    for lib in libs:
        c.windll.kernel32.FreeLibrary(c.c_void_p(lib._handle))
    print("PASS 三目标刻印、求变与自主穷举",calls,"次子进程校验，DLL / Wasm 各",rows,"个输入")
