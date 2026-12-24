"""Isolation, tasks, signed dependency graphs and backwards compatibility."""
from pathlib import Path
import subprocess,os,sys,tempfile,json,functools,http.server,threading,hashlib,time,struct,contextlib
root=Path(__file__).resolve().parents[1]
q=root/'qimo.exe'
count=0
def run(*args,bad=False,need='',env={},exe=q):
    global count
    r=subprocess.run([exe,*args],cwd=d,capture_output=True,timeout=25,env=dict(os.environ,**env))
    text=(r.stdout+r.stderr).decode('utf8','replace').strip().replace('\r\n','\n')
    if bool(r.returncode)!=bad or need not in text:raise RuntimeError((args,r.returncode,need,text[:600]))
    count+=1
    return text
def src(code):
    f=d/'验.qm'
    f.write_text(code,'utf8')
    return f
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a):pass
with tempfile.TemporaryDirectory(prefix='契墨QA-') as td:
    d=Path(td)
    run('自举','检查',need='通过')
    run('运行',root/'示例/异步回声.qm',need='收到 借墨')
    run('资源检查',root/'示例/异步回声.qm')
    run('检查',src('操作 错()->数据库{使用 库=打开库(":memory:"){返回 库}}'),bad=True,need='E302')
    run('检查',src('操作 示例(信:通道){};任务组 组{使用 管=通道(1){发起 一=示例(管)}}'),bad=True,need='E302')
    api=d/'接口.json'
    run('接口快照',src('函数 计(n:整数)->整数{返回 n}'),api)
    run('兼容',src('函数 计(n:整数)->整数{返回 n+1}'),api)
    run('兼容',src('函数 计(n:文本)->文本{返回 n}'),api,bad=True,need='接口变化')
    run('运行',root/'示例/任务组.qm',need='契墨 2 42\n0')
    run('资源检查',root/'示例/任务组.qm')
    run('资源检查',root/'示例/回声.qm',bad=True,need='E302')
    run('运行',src('输出(~0,1<<5, -4 >> 1,3&1,1|2,5^3,1<<63)'),need='-1 32 -2 1 3 6 -9223372036854775808')
    run('运行',src('输出(3<<64)'),bad=True,need='E110')
    run('运行',src('输出(3>>-1)'),bad=True,need='E110')
    for code in ('发起 一=参数()','任务组 组{发起 一=整数("1")}','令 库=通道(1)','使用 名=试整数("0"){}','函数 错(){任务组 组{}}','输出(等待(1))','输出(真&假)','单位 米;输出(1米<<1)'):
        run('检查',src(code),bad=True)
    run('运行',src('操作 查()->整数{使用 库=打开库(":memory:"){返回 取值(内存统计(),"资源数",-1)}};输出(查(),取值(内存统计(),"资源数",-1))'),need='1 0')
    run('运行',src('使用 管=通道(1){通道发送(管,"a");关闭通道(管);输出(通道接收(管))}'),need='a')
    run('运行',src('使用 管=通道(0){}'),bad=True,need='E302')
    run('运行',src('操作 工作(){当 真 {}};任务组 组{发起 一=工作();取消(组)};输出("完成")'),need='完成')
    run('运行',src('操作 工(管:通道){通道接收(管)};使用 管=通道(1){任务组 组{发起 一=工(管);暂停(10);取消(组)}};输出(取值(内存统计(),"任务数",9))'),need='0')
    run('运行',src('操作 工(名:文本,时:整数){暂停(时);终止(名)};任务组 组{发起 一=工("甲",30);发起 二=工("乙",1)}'),bad=True,need='甲')
    run('运行',src('操作 读取值(a:列表[整数])->整数{暂停(10);返回 a[0]};令 可变 x=[1];任务组 组{发起 一=读取值(x);x[0]=2;输出(等待(一),x[0])}'),need='1 2')
    run('检查',src('权限();操作 内(){输出(1)};任务组 组{发起 一=内()}'),need='E304',bad=True)
    exe=d/'test.exe'
    for code,minor in [('输出("旧")',1),('输出(1<<4)',2)]:
        run('构建',src(code),exe)
        b=exe.read_bytes();n=int.from_bytes(b[-8:-4],'little')
        assert b[-n-8+4]==minor
        run('审阅',exe,need='QVM 1.'+str(minor))
    run('沙箱',root/'示例/隔离.qm',need='临时内容')
    run('沙箱',root/'示例/回声.qm',bad=True,need='E305')
    run('沙箱',src('权限(进程);接 x=运行工具("无",[]) 否则 e{终止(e)}'),bad=True,need='E305')
    run('沙箱',src('输出(1)'),bad=True,env={'QIMO_ALLOW':'无'},need='E305')
    outside=d/'secret.txt';outside.write_text('sentinel')
    probe=d/'new.txt'
    run('沙箱',src('接 a=试读(参数()[0]) 否则 e{终止("拒绝读取")};输出(a)'),outside,bad=True,need='拒绝读取')
    run('沙箱',src('接 a=试存(参数()[0],"new") 否则 e{终止("拒绝写入")}'),probe,bad=True,need='拒绝写入')
    assert not probe.exists() and outside.read_text()=='sentinel'
    run('沙箱',src('引入 "../无.qm"'),bad=True,need='E305')
    run('沙箱',src('暂停(20000)'),bad=True,need='超时')
    print('PASS 任务、资源、兼容和沙箱',count,flush=True)
    reg=d/'index'
    for i in range(10):
        path=d/f'包{i}.qm'
        code='函数 值0()->整数{返回 1}' if i==0 else f'引入 "@包{i-1}"\n函数 值{i}()->整数{{返回 值{i-1}()+1}}'
        path.write_text(code,'utf8')
        run('入库',path,'1.0.0',reg,'示例',*([f'包{i-1}@^1.0.0'] if i else []))
    run('入库',d/'包0.qm','1.2.0',reg,'示例')
    run('入库',d/'包0.qm','1.0.0',reg,'示例',bad=True)
    run('密钥','test')
    run('签库',reg,'test.key.pem')
    app=d/'项目';run('新建',app)
    run('取包',app,reg,'包9@1.0.0','包0@2.0.0',bad=True,need='冲突')
    assert not (app/'包').exists()
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Handler,directory=str(reg)))
    th=threading.Thread(target=server.serve_forever,daemon=True);th.start()
    try:
        url=f'http://127.0.0.1:{server.server_port}'
        run('取包',app,url,'包9@1.0.0',bad=True,need='公钥')
        run('取包',app,url,'包9@1.0.0','包0@~1.2.0','--pub','test.pub.pem')
    finally:
        server.shutdown();server.server_close();th.join()
    (app/'主程序.qm').write_text('引入 "@包9"\n输出(值9())','utf8')
    run('核包',app,need='10')
    run('锁定',app)
    run('运行',app,need='10')
    graph=app/'包/依赖.lock'
    assert json.loads(graph.read_text('utf8'))['Packages']['包0']['Version']=='1.2.0'
    copy=d/'复装';run('新建',copy)
    run('复装',copy,reg,graph)
    assert graph.read_bytes()==(copy/'包/依赖.lock').read_bytes()
    (app/'包/包1.qm').write_text('#变化','utf8')
    run('核包',app,bad=True)
    run('检查',app,bad=True,need='E401')
    fresh=d/'拒绝';run('新建',fresh)
    with (reg/'index.json').open('ab') as f:f.write(b' ')
    run('取包',fresh,reg,'包0@1.0.0','--pub','test.pub.pem',bad=True,need='签名')
    blob=reg/(json.loads(graph.read_text('utf8'))['Packages']['包9']['BlobSHA']+'.qmp')
    blob.write_bytes(b'x')
    run('复装',fresh,reg,graph,bad=True,need='摘要')
    assert not (fresh/'包').exists()
    run('撤回',reg,'包0@1.2.0',need='撤回')
    run('取包',fresh,reg,'包0@1.2.0',bad=True,need='撤回')
    run('取包',fresh,reg,'包0@^1.0.0','--pub','test.pub.pem',bad=True,need='签名')
    run('签库',reg,'test.key.pem')
    run('取包',fresh,reg,'包0@^1.0.0','--pub','test.pub.pem')
    assert json.loads((fresh/'包/依赖.lock').read_text('utf8'))['Packages']['包0']['Version']=='1.0.0'
    run('资源检查',src('使用 管=通道(1){令 别名=管}'),bad=True,need='E302')
    run('沙箱',root/'示例/寄单','--带入',root/'示例/寄单/订单.csv',need='A006')
    run('沙箱',root/'示例/寄单','--带入',d,bad=True,need='E305')
    print('PASS 工程扩展合计' ,count)
