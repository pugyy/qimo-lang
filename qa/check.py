from pathlib import Path
import subprocess, tempfile, json, shutil, os
root=Path(__file__).resolve().parents[1]
q=root/'qimo.exe'
count=0
def check(*args, fail=False, expect='', stdin='', cwd=root, app=q, env=None):
    global count
    r=subprocess.run([app,*args],cwd=cwd,capture_output=True,encoding='utf-8',input=stdin,timeout=95,env=env)
    out=r.stdout+r.stderr
    if (r.returncode!=0)!=fail or expect not in out:
        raise RuntimeError((args,expect, out,r.returncode))
    count+=1
    return out
check('测试','qa/语义.qm',expect='测试完成  9 项')
for name in ['主程序','账本/账本','词频','单位检查']:
    check('检查','示例/'+name+'.qm',expect='检查通过')
    check('测试','示例/'+name+'.qm',expect='测试完成')
check('契单','示例/主程序.qm',expect='保证')
check('测试','示例/反例.qm',fail=True,expect='找零（36元，50元）')
check('运行','示例/单位检查.qm',expect='114元')
check('运行','示例/词频.qm',expect='"飞鸟": 3')
with tempfile.TemporaryDirectory(prefix='契墨 验收 ') as td:
    d=Path(td)
    check('新建',d/'新项目')
    check('新建',d/'新项目',fail=True)
    check('运行',d/'新项目'/'主程序.qm',expect='14元')
    app=d/'独立 账本.exe'
    check('构建','示例/账本/账本.qm',app)
    shutil.copy(root/'示例/账本/明细.txt',d/'明细.txt')
    env=dict(os.environ,PATH='',GOROOT='',GOPATH='')
    check('明细.txt','汇总.json',app=app,cwd=d,env=env,expect='8690分')
    assert json.loads((d/'汇总.json').read_text('utf-8'))=={'交通':1500,'书籍':4500,'餐饮':2690}
    check('明细.txt','汇总.json',app=app,cwd=d,env=env,fail=True,expect='目标已存在')
    check('缺少.txt','无.json',app=app,cwd=d,env=env,fail=True,expect='读取失败')
    assert not (d/'无.json').exists()
    program=d/'测试.qm'
    program.write_text('输出（输入（））','utf-8-sig')
    check('运行',program,stdin='你好，契墨\n',expect='你好，契墨')
    for expr,err in [('9223372036854775807+1','加法溢出'),('-9223372036854775808 - 1','减法溢出'),('9223372036854775807*3','乘法溢出'),('整除(-9223372036854775808,-1)','整除溢出'),('2/0','除数为零'),('[1][1]','越界'),('整数("a")','无法转成整数'),('1%0','除数不能为零'),('断言 假','断言失败'),('单位 元;单位 秒; 3元 + 2秒','不同单位'),('函数 甲()->整数 保证 结果>0 {返回 整除(1,0)};甲()','除数不能为零')]:
        program.write_text(expr,'utf-8')
        check('运行',program,fail=True,expect=err)
    for arg,err in [('[-1]','均被跳过'),('[]','输入域为空'),('范围(0,1000001)','超过一百万')]:
        program.write_text('函数 甲(数:整数)->整数 要求 数>0 保证 真 {返回 数};穷举 甲('+arg+')','utf-8')
        check('测试',program,fail=True,expect=err)
    program.write_text('输出（“无测试”）','utf-8')
    check('测试',program,fail=True,expect='没有测试')
    import hashlib
    artifact=d/'发布.exe'
    receipt=d/'发布.契单.md'
    check('验收','示例/反例.qm',artifact,fail=True,expect='未交付')
    assert not artifact.exists() and not receipt.exists()
    check('验收',program,artifact,fail=True,expect='未交付')
    assert not artifact.exists() and not receipt.exists()
    check('验收','示例/账本/账本.qm',artifact,expect='已交付')
    record=receipt.read_text('utf8')
    assert hashlib.sha256(artifact.read_bytes()).hexdigest() in record
    for file in ['规则.qm','账本.qm']:
        code=(root/'示例/账本'/file).read_text('utf8')
        assert hashlib.sha256(code.encode()).hexdigest() in record
    check('验收','示例/主程序.qm',artifact,fail=True,expect='不覆盖')
    check(app=artifact,env=env,cwd=d,expect='3300分')

    check('新建',d/'本机窗口','窗口')
    check('测试',d/'本机窗口/主程序.qm',expect='6 对状态')
    check('测试','qa/新版.qm',expect='测试完成  8 项')
    check('测试','探针/顶层常量.qm',expect='通过  税率可用')
    assert check('运行','探针/分行.qm').splitlines()==['0','1','2']
    assert '点（横=3，纵=4）' in check('运行','探针/杂项.qm',fail=True,expect='丢失精度')
    assert check('运行','探针/嵌套.qm').strip()=='1'
    assert check('运行','探针/下标.qm').strip()=='5'
    check('检查','探针/契约递归.qm',fail=True,expect='甲 → 乙 → 甲')
    check('测试','示例/行笺/行笺.qm',expect='允许 7，拒绝 28')
    check('推演','示例/行笺/行笺.qm',expect='开始 → 完成 → 归档')
    check('运行','示例/流程入门.qm',expect='不允许')
    check('测试','示例/流程入门.qm',expect='检查 9 对')
    for expr,err in [('1/9007199254740993','丢失精度'),('单位 米;9007199254740993米/1米','丢失精度'),('小数(-9007199254740993)','丢失精度'),('令 可变 表=[1];表[-1]=0','越界'),('令 可变 表=[1];置(表,1,0)','越界'),('令 零=1/0','除数为零')]:
        program.write_text(expr,encoding='utf8')
        check('运行',program,fail=True,expect=err)
    program.write_text('令 值=读取(“不存在.txt”);测试 “入口隔离” {断言 真}',encoding='utf8')
    check('测试',program,expect='入口隔离')
    program.write_text('接 值=试整数(“异常”) 否则 原因 {终止(原因)}; 输出(值)',encoding='utf8')
    check('运行',program,fail=True,expect='有效的 64 位整数')
    program.write_text('函数 自检()->布尔 {接 读=试读(“文件”) 否则 错 {返回 假};返回 真}',encoding='utf8')
    check('检查',program,fail=True,expect='纯计算')
    program.write_text('操作 自检()->布尔 {接 存=试存(“中文.txt”,“契墨”) 否则 错 {返回 假};接 读=试读(“中文.txt”) 否则 错 {返回 假};返回 读==“契墨”};输出(自检())',encoding='utf8')
    check('运行',program,cwd=d,expect='真')
    assert (d/'中文.txt').read_text(encoding='utf8')=='契墨'
print('PASS',count,'CLI cases + JSON round trip + isolated EXE + release hashes + GLM + flows')
