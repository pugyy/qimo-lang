"""Product regression and differential checks. All writes are inside TemporaryDirectory."""
import os,sys,subprocess,json,tempfile,hashlib,random,struct,shutil
from pathlib import Path
root=Path(__file__).resolve().parents[1]
q=root/'qimo.exe'
n=0
def launch(*tokens,exe=q,env=None,bad=False,need=None,wd=None):
    global n
    settings=dict(os.environ)
    for key in ('QIMO_TOOLS','QIMO_ALLOW','QIMO_SPECIAL','QIMO_ENGINE','QIMO_DEBUG','QIMO_GUI_TEST','QIMO_TRACE'):settings.pop(key,None)
    settings.update(env or {})
    r=subprocess.run([exe,*tokens],cwd=wd or folder,env=settings,capture_output=True,timeout=30)
    log=(r.stdout+r.stderr).decode('utf8')
    if (r.returncode!=0)!=bad or (need and need not in log):raise AssertionError((tokens,log,r.returncode))
    n+=1
    return log
with tempfile.TemporaryDirectory(prefix='Qimo 1.1 ') as td:
    folder=Path(td)
    f=folder/'例.qm'
    exe=folder/'例.exe'
    def write(s):f.write_text(s,'utf8')
    def build(s):
        write(s)
        launch('构建',f,exe)
    def diff(s,want=None,bad=False,check_il=True):
        build(s)
        base=launch(exe=exe,env={'QIMO_ENGINE':'tree'},bad=bad)
        new=launch(exe=exe,env={'QIMO_SPECIAL':'0'},bad=bad)
        assert base==new,(s,base,new)
        if want is not None:assert new.replace('\r\n','\n').strip()==want,(want,new)
        if check_il:launch(exe=exe,env={'QIMO_TRACE':'1','QIMO_SPECIAL':'0'},bad=bad,need='IL ')
    for name in ['日常库.qm','权限清单.qm','借墨']:
        launch('严查',root/'示例'/name,need='声明上限')
        launch('测试',root/'示例'/name,need='测试完成')
    for src in [
        '权限();输出(1)',
        '权限(终端);操作 内部(){写入("无","内容")};操作 外层(){内部()};外层()',
        '操作 受限() 需要(文件) { 输出(1) }',
        '测试权限();测试 "文件" {存在("无")}',
        '权限(窗口);操作 回调(名:文本,事件:文本){读取("无")};原生窗口("标题",500,500,[],回调)',
        '权限(其他)',
        '权限(网络,网络)',
        '权限();权限()',
        '接 x=删除文件("无") 否则 错{终止(错)}',
        '权限(终端);操作 甲(){乙()};操作 乙(){若 假{甲()};读取("无")};甲()'
    ]:
        write(src);launch('检查',f,bad=True,need='E304')
    write('操作 写(){输出(1)};写()')
    launch('检查',f)
    launch('严查',f,bad=True,need='E304')
    build('权限(文件);写入("副作用.txt","已执行")')
    audit=launch('审阅',exe,need='文件')
    assert hashlib.sha256(exe.read_bytes()).hexdigest() in audit and not (folder/'副作用.txt').exists()
    launch(exe=exe,env={'QIMO_ALLOW':'无'},bad=True,need='E305')
    assert not (folder/'副作用.txt').exists()
    launch(exe=exe,env={'QIMO_ALLOW':'文件'})
    assert (folder/'副作用.txt').read_text('utf8')=='已执行'
    raw=bytearray(exe.read_bytes())
    pos=len(raw)-8-struct.unpack_from('<I',raw,len(raw)-8)[0]
    assert raw[pos+1:pos+5]==b'QM\x01\x01'
    raw[pos+4]=91;exe.write_bytes(raw)
    launch(exe=exe,bad=True,need='E501')
    launch('审阅',exe,bad=True,need='E501')
    raw[pos+4]=1;raw[pos+5]=0;exe.write_bytes(raw)
    launch(exe=exe,bad=True,need='E305')
    launch('跨平台构建',root/'示例/寄单','跨平台')
    dll=folder/'跨平台/QimoApp.dll'
    launch('审阅',dll,need='跨平台控制台')
    launch('跨平台构建',root/'示例/借墨','不支持',bad=True,need='E501')
    assert not (folder/'不支持').exists()
    if shutil.which('dotnet'):
        launch(dll,root/'示例/寄单/订单.csv',exe='dotnet',need='A004,0')
    elif shutil.which('pwsh'):
        launch('-NoProfile','-NonInteractive','-Command',"$a=[reflection.assembly]::LoadFrom($env:APP_DLL);exit $a.EntryPoint.Invoke($null,(,[string[]]@($env:APP_CSV)))",exe='pwsh',env={'APP_DLL':str(dll),'APP_CSV':str(root/'示例/寄单/订单.csv')},need='A004,0')
    else:print('SKIP portable run (no dotnet or pwsh)')
    build('权限(终端,进程);接 x=运行工具(参数()[0],["版本"]) 否则 错{终止(错)};输出(x)')
    launch(q,exe=exe,bad=True,need='QIMO_TOOLS')
    launch(q,exe=exe,env={'QIMO_TOOLS':str(q)},need='Qimo 1.0.0')
    build('权限(文件,终端);接 路径=建目录("数据") 否则 错{终止(错)};输出(合并路径("数据","甲"))')
    launch(exe=exe,need='甲')
    assert (folder/'数据').is_dir()
    for src in ['正则匹配("甲","[")','解压文本("abc")','解析日期("错","yyyy-MM-dd")']:
        write('接 值='+src+' 否则 错{终止("预期拒绝")}');launch('运行',f,bad=True,need='预期拒绝')
    diff('函数 递归(n:整数)->整数 {若 n<2{返回 n};返回 递归(n-1)+递归(n-2)};输出(递归(18))','2584')
    diff('函数 递归(n:整数)->整数 {若 n<1{返回 0};返回 递归(n-1)+n};输出(递归(170))',bad=True)
    diff('令 可变 n=9223372036854775806;遍历 i 在 范围(0,5000){n=n+i%4};输出(n)',bad=True)
    diff('令 可变 n=0;遍历 i 在 范围(0,5000){n=n+i%(i-2000)};输出(n)',bad=True)
    diff('令 可变 n=0;遍历 i 在 范围(0,5000){若 i<10 且 i>=0{n=n+i*2}否则{n=n-1}};输出(n)','-4900')
    diff('令 可变 n="前";遍历 i 在 范围(0,4096){n=n+"契墨"};输出(长度(n))','8193')
    diff('令 可变 表:列表[整数]=[];遍历 i 在 范围(0,3000){追加(表,i)};令 旧=表;表[0]=5;输出(旧[0],表[0])','0 5',check_il=False)
    diff('令 可变 值=9;遍历 i 在 范围(0,3000){若 i>1{令 值=i;断言 值==i}};输出(值)','9',check_il=False)
    diff('函数 提取(n:整数)->整数 保证 结果>0 {返回 n};遍历 i 在 范围(1,3000){提取(i)};提取(0)',bad=True,check_il=False)
    diff('令 可变 n=0;遍历 i 在 范围(0,5000){令 a=i%5;若 a>2{n=n+a}};输出(n)','7000')
    # Generate legal nested expressions and compare two execution paths with Python integer semantics.
    rng=random.Random(1007)
    src=[];out=[]
    for j in range(32):
        a,b,c,d=[rng.randrange(1,37) for _ in range(4)]
        src.append(f'令 可变 和{j}=0;遍历 i 在 范围(0,2200){{若 i%{a}<{b}{{和{j}=和{j}+(i*{c}+{b})%{d}}}否则{{和{j}=和{j}-1}}}};输出(和{j})')
        out.append(str(sum((i*c+b)%d if i%a<b else -1 for i in range(2200))))
    diff('\n'.join(src),'\n'.join(out))
    print('PASS',n,'permission, runtime, portable host, OS, differential and generated programs')
