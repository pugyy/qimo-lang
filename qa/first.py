from pathlib import Path
import subprocess,json,tempfile,shutil,os,sys
root=Path(__file__).resolve().parents[1]
q=root/'qimo.exe'
count=0
def check(*args,expect='',bad=False):
 global count
 r=subprocess.run([q,*args],cwd=root,capture_output=True,encoding='utf8',timeout=120)
 out=r.stdout+r.stderr
 if expect not in out or (r.returncode!=0)!=bad:raise AssertionError((args,out,r.returncode))
 count+=1
 return out
check('版本',expect='Qimo 1.0.0')
check('说明','E201',expect='遗漏')
check('反推','示例/寄单','运费','0元',expect='会员，金额=≥50元')
check('反推','示例/寄单','运费','200元',expect='没有匹配')
check('反推','示例/寄单','运费','0米',bad=True,expect='单位')
check('测试','示例/核价.qm',expect='通过 12 个分区')
check('运行','示例/核价.qm',expect='普通，金额=≥99元')
check('体检','示例/核价.qm',expect='静态消除 1 处')
check('契单','示例/核价.qm',expect='区间已证 1 条')
check('测试','示例/并行索引',expect='并行映射保持顺序')
check('运行','示例/并行索引',expect='25000')
def lsp(p):
 global count
 child=subprocess.Popen([q,'语言服务'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 def send(method,params,i=0):
  data=dict(jsonrpc='2.0',method=method,params=params)
  if i:data['id']=i
  raw=json.dumps(data,ensure_ascii=False).encode()
  child.stdin.write(b'Content-Length: %d\r\n\r\n'%len(raw)+raw);child.stdin.flush()
 def get():
  global count
  header=child.stdout.readline()
  assert header.startswith(b'Content-Length:'),header
  n=int(header.split(b':')[1]);assert child.stdout.readline()==b'\r\n'
  result=json.loads(child.stdout.read(n))
  assert not result.get('error'),result
  count+=1;return result
 doc={'uri':p.as_uri()};params=dict(textDocument=doc,position=dict(line=1,character=4))
 try:
  send('initialize',{},1);assert get()['result']['capabilities']['hoverProvider']
  send('initialized',{})
  send('textDocument/didOpen',dict(textDocument=dict(**doc,version=1,text='令 文 = "🌊" + 1')))
  d=get()['params']['diagnostics'][0];assert d['range']['start']['character']==11,d
  send('textDocument/didChange',dict(textDocument=dict(**doc,version=2),contentChanges=[{'text':'函数 加一(值:整数)->整数{返回 值+1}\n输出(加一(2))'}]))
  assert not get()['params']['diagnostics']
  for method,test in [('definition',lambda x:x['range']['start']['line']==0),('documentSymbol',lambda x:x[0]['name']=='加一'),('hover',lambda x:'加一' in x['contents']['value']),('completion',lambda x:any(i['label']=='加一' for i in x)),('formatting',lambda x:'值 + 1' in x[0]['newText'])]:
   send('textDocument/'+method,params,3);assert test(get()['result']),method
  send('textDocument/didClose',dict(textDocument=doc));assert get()['params']['diagnostics']==[]
  send('shutdown',{},4);assert get()['result']==None
  send('exit',{});assert child.wait(10)==0
 finally:
  if child.poll()==None:child.kill()
with tempfile.TemporaryDirectory(prefix='Qimo-check-') as tmp:
 d=Path(tmp);p=d/'例.qm'
 def test(src,expect,bad=False,cmd='运行'):
  p.write_text(src,'utf8');return check(cmd,p,expect=expect,bad=bad)
 test('函数 算(x:整数)->整数 要求 x>=0 且 x<=20 {返回 x*2+1};输出(算(20))','41')
 test('函数 算(x:整数)->整数 要求 x>=0 且 x<=20 {返回 x*2+1};输出(算(21))','未满足要求',True)
 test('函数 算(x:整数)->整数 要求 x>=0 或 x<=20 {返回 x+1};输出(算(9223372036854775807))','加法溢出',True)
 test('函数 算(x:整数)->整数 要求 x>=0 且 x<=20 {若 真 {令 x=9223372036854775807;返回 x+1};返回 x};输出(算(1))','加法溢出',True)
 test('函数 算(x:整数)->整数 要求 x>=0 且 x<=20 {令 可变 变=x;变=9223372036854775807;返回 变+1};输出(算(1))','加法溢出',True)
 test('函数 算(x:整数)->整数 保证 结果>=1 {若 x>0 {返回 1};返回 -1}', '区间已证 0 条',False,'体检')
 test('令 可变 文="";遍历 项 在 范围(0,2){文=文+"甲"}','W201',False,'体检')
 test('令 可变 表=[1];追加(表,2);输出(长度(表))','免共享检查 1 处',False,'体检')
 test('令 可变 词=["中文"];输出(分词("中文",词));词[0]="中";输出(分词("中文",词))','[中文]\n[中 文]')
 test('操作 加一(n:整数)->整数{返回 n+1};并行映射([1],加一)','E303',True,'检查')
 test('函数 加一(n:整数)->整数 保证 结果<7 {返回 n+1};并行映射(范围(0,10000),加一)','n=6 ',True)
 test('函数 次(x:整数)->整数{若 x==8000{返回 1/0};返回 x}', '需要「整数」',True,'检查')
 test('函数 转(n:整数)->整数 {若 n==8000{返回 整除(1,0)};返回 n};函数 和(a:整数,b:整数)->整数 要求 b<20 {返回 a+b};并行归并(范围(0,10000),0,转,和)','b=20',True)
 test('枚举 类{甲,乙};判表 名(项:类)->文本{甲→"好" 据 "1";乙→"差" 据 "2"};反推 名(乙)=="好"','没有匹配')
 test('判表 例(项:整数)->整数{<0→0 据 "负";>0→1 据 "正"}','E201',True,'检查')
 test('判表 例(项:整数)->整数{≤0→0 据 "负";≥0→1 据 "正"}','E202',True,'检查')
 test('判表 例(项:整数)->整数{任意→1 据 "全"};穷举分区 例(任意)','通过 1 个分区',False,'测试')
 test('判表 例(项:整数)->整数{任意→1 据 "全"};穷举分区 例(任意,任意)','每列',True,'测试')
 p.write_bytes(b'\xef\xbb\xbf'+('令 原="甲# // 乙"  # 保持\r\n输出(原)\r\n').encode())
 check('格式',p,'--写回')
 assert p.read_bytes().startswith(b'\xef\xbb\xbf') and b'\r\n' in p.read_bytes() and '# 保持' in p.read_text('utf8')
 for f in [*sorted((root/'示例').rglob('*.qm')),*sorted((root/'qa').glob('*.qm'))]:
  formatted=check('格式',f)
  p.write_text(formatted,'utf8')
  assert check('格式',p)==formatted,f
 bad='令 错="未闭合'
 p.write_text(bad,'utf8')
 check('格式',p,'--写回',bad=True,expect='E101')
 assert p.read_text('utf8')==bad
 lsp(p)
 proj=d/'本地项目';shutil.copytree(root/'示例/并行索引',proj)
 lib=proj/'包/计词.qm';lib.write_bytes(lib.read_bytes()+b'\n')
 check('检查',proj,expect='E401',bad=True)
 check('锁定',proj,expect='1 个本地包')
 check('测试',proj,expect='并行映射')
print('PASS',count,'compiler, tools, formatter, packages, LSP and parallel checks')
