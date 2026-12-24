"""Differential checks against both rule frontends, no compiler on PATH."""
import os,random,subprocess,shutil,tempfile
from pathlib import Path
root=Path(__file__).resolve().parents[1]
env={k:v for k,v in os.environ.items() if not k.startswith(('GO','QIMO_','ZIG_'))}
env['PATH']=os.environ['SystemRoot']+r'\System32'
count=0
def run(*args,error='',expect=''):
    global count
    r=subprocess.run(args,cwd=d,env=env,capture_output=True,timeout=45)
    out=(r.stdout+r.stderr).decode('utf8','replace').strip()
    assert bool(r.returncode)==bool(error) and error in out and expect in out,(args,out[:500],error,expect)
    count+=1
    return out
def put(name,s):
    p=d/name
    p.write_text(s,'utf8')
    return p
with tempfile.TemporaryDirectory(prefix='QimoFront-') as tmp:
    d=Path(tmp)
    cc=d/'qmcc.exe'
    shutil.copy(root/'qmcc.exe',cc)
    cli=root/'qimo.exe'
    base=(root/'示例/中文规则.qm').read_text('utf8').split('测试')[0]
    src=put('source.qm',base)
    intent=(root/'示例/免邮约定.qmc').read_text('utf8')
    pact=put('intent.qmc',intent)
    partial=put('partial.qmc','\n'.join(s for s in intent.splitlines() if '员工' not in s))
    wrong=put('bad.qm',base.replace('至 49元','至 50元').replace('满 50元','满 51元'))
    for tool in (cc,cli):
        run(tool,'严守',src,pact,expect='7 个相交区域')
        run(tool,'守约',src,partial,expect='守约通过')
        run(tool,'严守',src,partial,error='E307',expect='员工')
        run(tool,'严守',wrong,pact,error='E306',expect='50元')
        run(tool,'守约',src,put('why.qmc','约定 运费（会员，50元） == 0元 因 “故意不同”'),error='E306')
        run(tool,'严守',src,put('duplicate.qmc',intent+'\n约定 运费（会员，50元） == 0元'),expect='严守通过')
        run(tool,'试判',src,'运费','会员','50元',expect='0元')
        run(tool,'反推',src,'运费','0元',expect='会员')
        run(tool,'对照',src,wrong,'运费',expect='0元 → 5元')
        run(tool,'影响',src,wrong,'运费',root/'示例/寄单/订单.csv',expect='A002')
        run(tool,'严守',put('more.qm',base+'\n规则 新表（甲：整数） → 布尔 { 当 任意 则 真 因 “全部” }'),pact,error='E307',expect='新表')
    for case,err in ((wrong,'E306'),(src,'E307')):
        contract=pact if case==wrong else partial
        run(cc,case,'no.exe','--严约',contract,error=err)
        run(cli,'验收','--自主',case,'no.exe','--严约',contract,error=err)
        assert not (d/'no.exe').exists() and not (d/'no.契单.md').exists()
    generated=run(cc,'生成测试',src,'运费',expect='断言 依据')
    snap=put('snapshot.qm',base+'\n'+generated)
    run(cli,'测试',snap,expect='自主边界快照')
    run(cc,snap,'snap.exe','--测试','--严约',pact)
    run(d/'snap.exe',expect='自主边界快照')
    run(cc,put('mutated.qm',wrong.read_text('utf8')+'\n'+generated),'mistake.exe','--测试')
    run(d/'mistake.exe',error='断言失败')
    run(cli,'验收','--自主',root/'示例/中文规则.qm','passed.exe','--严约',pact)
    receipt=(d/'passed.契单.md').read_text('utf8')
    assert '自主机器码测试通过' in receipt and '自主前端复核  严守通过' in receipt and '13 组' in receipt
    run(d/'passed.exe',expect='0元')
    side=put('side.qm','测试 “仅需运行一次” { 输出（“OK”） }')
    run(cli,'验收','--自主',side,'side.exe',expect='未运行自主测试入口')
    a=put('甲.qm','私有 函数 调整(x:整数) -> 整数 { 返回 x+1 }\n函数 价格(x:整数) -> 整数 { 返回 调整(x) }')
    b=put('乙.qm',a.read_text('utf8').replace('+1','+2'))
    main=put('业务.qm','引入 “甲.qm” 为 甲\n引入 “乙.qm” 为 乙\n输出(甲.价格(1),乙.价格(1))')
    run(cc,main,'alias.exe')
    assert run(d/'alias.exe')==run(cli,'运行',main)=='2 3'
    run(cc,'检查',put('private.qm','引入 “甲.qm” 为 甲\n输出(甲.调整(1))'),error='未支持')
    run(cc,'检查',put('unknown.qm','引入 “甲.qm”\n输出(未知.价格(1))'),error='E402')
    put('一.qm','引入 “二.qm”')
    run(cc,'检查',put('二.qm','引入 “一.qm”'),error='循环引入')
    put('左.qm','引入 “甲.qm”')
    put('右.qm','引入 “./甲.qm”')
    run(cc,'检查',put('菱.qm','引入 “左.qm”\n引入 “右.qm”\n输出(价格(3))'),expect='自主检查通过')
    for s,code in [('输出(长度(1))','E107'),('输出(整除(“1”,2))','E107'),('单位 元\n输出(元(真))','E107'),('输出(“未闭合)','E101'),('输出(【1,2】[0]','E100'),('测试 “坏” {输出(不存在)}','没有绑定'),('函数 错(x:整数) -> 整数 保证 错(x)==x {返回 x}','E301')]:
        run(cc,'检查',put('invalid.qm',s),error=code)
    edge=put('极值.qm','''规则 分档（值：整数） → 文本 {
 当 -9223372036854775808 则 “最小” 因 “首”
 当 -9223372036854775807 至 9223372036854775806 则 “其他” 因 “中”
 当 9223372036854775807 则 “最大” 因 “尾”
}
输出（分档（-9223372036854775808），分档（0），分档（9223372036854775807））''')
    run(cc,edge,'edge.exe')
    assert run(d/'edge.exe')=='最小 其他 最大'
    run(cc,'检查',put('badedge.qm',edge.read_text('utf8').replace('当 9223372036854775807','当 超过 9223372036854775807')),error='E203')
    # Fixed seed. A third oracle computes point answers without either compiler.
    rng=random.Random(7931)
    for i in range(12):
        m,n=sorted(rng.sample(range(-8000,8000),2))
        rows=[]
        points=[]
        expected=[]
        for j,kind in enumerate(['假','真']):
            for k,part in enumerate([f'未满 {m}',f'{m} 至 {n-1}',f'满 {n}']):
                rows.append(f' 当 {kind}, {part} 则 {j*3+k} 因 “{j}.{k}”')
            for x in (m-1,m,n-1,n):
                points.append(f'输出(档({kind},{x}))')
                expected.append(str(j*3+int(x>=m)+int(x>=n)))
        rng.shuffle(rows)
        def source(body):return put('档.qm','规则 档(甲:布尔,乙:整数) → 整数 {\n'+'\n'.join(body)+'\n}\n'+'\n'.join(points))
        image=d/f'case{i}.exe'
        run(cc,source(rows),image)
        assert run(image).split()==run(cli,'运行',source(rows)).split()==expected
        for bad,code in ((rows[1:],'E201'),(rows+rows[:1],'E202')):
            for tool in (cc,cli):run(tool,'检查',source(bad),error=code)
            run(cc,source(bad),'must-not-exist.exe',error=code)
            assert not (d/'must-not-exist.exe').exists()
    print('PASS 自主前端、约定和双前端差分',count,'次子进程校验')
