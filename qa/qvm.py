from pathlib import Path
import json,os,shutil,subprocess,tempfile,threading,hashlib
from http.server import HTTPServer,BaseHTTPRequestHandler
root=Path(__file__).resolve().parents[1]
class Local(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        self.send_response(404 if self.path=='/missing' else 200)
        self.end_headers()
        self.wfile.write("春风🌱".encode())
    def do_POST(self):
        self.send_response(200);self.end_headers()
        self.wfile.write(self.rfile.read(int(self.headers["Content-Length"])))
n=0
with tempfile.TemporaryDirectory(prefix='契墨 后端 ') as td:
    work=Path(td); q=work/'qimo.exe';shutil.copyfile(root/'qimo.exe',q)
    def run(*args,exe=q,bad=False,need='',gui='',stdin='',cwd=work,workers='4'):
        global n
        env=dict(os.environ,PATH='',GOROOT='',GOPATH='',GOCACHE='',GOTOOLCHAIN='local',QIMO_WORKERS=workers,QIMO_GUI_TEST=gui,QIMO_DEBUG='')
        env.pop('QIMO_DEBUG');env.pop('QIMO_GUI_TEST')
        if gui:env['QIMO_GUI_TEST']=gui
        r=subprocess.run([exe,*args],input=stdin,env=env,cwd=cwd,capture_output=True,encoding='utf8',timeout=30)
        s=r.stdout+r.stderr
        assert (r.returncode!=0)==bad and need in s,(args,s,r.returncode)
        n+=1
        return s
    def example(name):return root/'示例'/(name+'.qm')
    for name in ['原生核价','回声','网页','书架','分支证明','中文处理','行笺/行笺','账本/账本']:
        run('测试',example(name),need='测试完成')
    run('运行',example('原生核价'),gui='会员=真|金额=50|计算|?结果',need='会员满 50 元免邮')
    run('运行',example('原生核价'),gui='金额=abc|计算|?结果',need='请输入整数金额')
    run('运行',example('行笺/行笺'),'试写.json',gui='输入=明天买茶|新增|?状态',need='已新增')
    assert json.loads((work/'试写.json').read_text('utf8'))[0]['标题']=='明天买茶'
    run('运行',example('书架'),'图书.db',need='契墨入门')
    import sqlite3
    with sqlite3.connect(work/'图书.db') as db:
        assert db.execute('select 书名, 状态 from 书目').fetchall()==[('契墨入门','在架')]
    db.close()
    run('运行',example('回声'),need='回声 契墨')
    server=HTTPServer(('127.0.0.1',0),Local)
    url='http://127.0.0.1:%s/'%server.server_port
    thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    try:
        run('运行',example('网页'),url,need='春风🌱')
        run('运行',example('网页'),url,'春天',need='春天')
        run('运行',example('网页'),url+'missing',bad=True,need='404')
    finally:server.shutdown();server.server_close();thread.join()
    run('测试',root/'qa/区间.qm',need="6084 组")
    run('新建','原生','原生窗口')
    run('运行','原生',gui='名字=小河|确认|?结果',need='你好，小河！')
    run('测试',root/'示例/借墨',need='不能借出两次')
    run('构建',root/'示例/借墨','借墨.exe')
    image=(work/'借墨.exe').read_bytes()
    pe=int.from_bytes(image[60:64],'little')
    assert image[pe+92:pe+94]==b'\x02\x00'
    session=run('借阅.db',exe=work/'借墨.exe',gui='书名=山海经|入库|借出|?提示|归还|?提示|?统计',need='提示=已借出')
    assert '已归还' in session and '在册  1  本' in session
    run('借阅.db',exe=work/'借墨.exe',gui='?统计',need='在册  1  本')
    sample=example('分支证明')
    trace=run('调试',sample,'--断点','分支证明.qm:5',stdin='变量\n栈\n清除\n下一步\n继续\n',need='件数 = 30')
    assert '计费 ← 入口' in trace and trace.count('暂停')==2
    for mode in ('原版','优化'):
        opts=['--证明跳过'] if mode=='优化' else []
        run('验收',sample,mode+'.exe',*opts,need='已交付')
        image=(work/(mode+'.exe')).read_bytes()
        receipt=(work/(mode+'.契单.md')).read_text('utf8')
        assert hashlib.sha256(image).hexdigest() in receipt and image.endswith(b'QVM1')
        assert ('按 --证明跳过' in receipt)==bool(opts)
        run(exe=work/(mode+'.exe'),need='60')
    assert (work/'优化.exe').stat().st_size<(work/'原版.exe').stat().st_size
    out=[]
    for j in (0,1):
        run('构建',root/'示例/寄单',work/('%d.exe'%j),*(['--证明跳过'] if j else []))
        out.append(run(root/'示例/寄单/订单.csv',exe=work/('%d.exe'%j)))
    assert out[0]==out[1] and 'A004,0' in out[0]
    project=work/'项目';project.mkdir()
    (project/'契墨.json').write_text('{"名称":"试用","入口":"主.qm","附带":[]}','utf8')
    (project/'主.qm').write_text('引入 “@运算” 为 库\n输出（库.两倍（18））','utf8')
    (work/'运算.qm').write_text('函数 两倍（数：整数） → 整数 { 返回 数 × 2 }','utf8')
    run('制包','运算.qm','1.0.0','运算.qmp')
    pkg=json.loads((work/'运算.qmp').read_text('utf8'))
    pkg['Source']+=' '
    (work/'错.qmp').write_text(json.dumps(pkg),'utf8')
    run('装包',project,'错.qmp',bad=True,need='摘要')
    run('装包',project,'运算.qmp',need='已装入')
    run('装包',project,'运算.qmp',bad=True)
    run('列包',project,need='1.0.0')
    run('检查',project,bad=True,need='E401')
    run('锁定',project)
    run('运行',project,need='36')
    for k in ('1','4'):
        run('运行',root/'示例/并行索引',workers=k,need='25000')
    def probe(source,*options,**kw):
        (work/'探针.qm').write_text(source,'utf8')
        return run('运行','探针.qm',*options,**kw)
    probe('函数 读()->文本 {接 文=网页读取("http://127.0.0.1/") 否则 错{返回 错};返回 文}',bad=True,need='E303')
    probe('令 可变 表=["甲乙"];输出(分词("甲乙",表));表[0]="甲";输出(分词("甲乙",表))',need='[甲 乙]')
    probe('令 可变 a=[1];令 嵌=[a];a[0]=7;输出(嵌[0][0])',need='1')
    probe('函数 变(n:整数)->整数{若 n<0{返回 0};返回 n+1};输出(变(9223372036854775807))',bad=True,need='溢出')
    probe('输出(真,假,空)',need='真 假 空')
    probe('令 可变 表=[1,2];遍历 x 在 表 {追加(表,3)};输出(长度(表))',need='4')
    probe('令 可变 项=[“甲”];令 原=项;追加(项,“乙”);输出(长度(原))',need='1')
    probe('令 可变 累=-9223372036854775808;遍历 数 在 范围(-2,3){累=累+数%3}',bad=True,need='溢出')
    probe('令 可变 数=0;遍历 i 在 范围(0,20){数=数+i%1};输出(数)',need='0')
    print('PASS',n,'QVM CLI, isolated host, native UI, database, HTTP, TCP, debugger, packages and proof modes')
