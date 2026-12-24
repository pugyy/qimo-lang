"""Eight complete processes, checked outputs. No Sum/Tally. Run with --check for regression alerts."""
import argparse, json, os, statistics, subprocess, tempfile, time, sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
cases={
 'fib':('''函数 数值(n:整数) → 整数 {
 若 n < 2 { 返回 n }
 返回 数值(n-1) + 数值(n-2)
}
输出(数值(30))''','832040'),
 'concat':('''令 可变 串 = ""
遍历 i 在 范围(0,100000) { 串 = 串 + "a" }
输出(长度(串))''','100000'),
 'csv':('''令 可变 表:列表[文本] = []
遍历 i 在 范围(0,100000) {追加(表,"甲,3,乙")}
令 可变 总 = 0
遍历 行 在 表 {
 令 列 = 分割(行,",")
 总 = 总 + 整数(列[1])
}
输出(总)''','300000'),
 'dict':('''令 可变 表:字典[整数] = 字典()
遍历 i 在 范围(0,100000) {
 令 键 = 文本(i)
 记入(表,键,取值(表,键,0)+1)
}
输出(长度(表),取值(表,"99999",0))''','100000 1'),
 'unicode':('''令 可变 列:列表[文本]=[]
遍历 i 在 范围(0,25000){追加(列,"契墨🌊甲")}
令 串=拼接(列,"")
令 可变 n=0
遍历 i 在 范围(0,100000) { 若 串[i]=="🌊"{n=n+1} }
输出(n)''','25000'),
 'branches':('''令 可变 n=0
遍历 i 在 范围(0,100000){ 若 i>=0 {若 i<100000 {若 i!=100001 {若 i>=0 {若 i<100000 {若 i!=100001 {若 i>=0 {若 i<100000 {若 i!=100001 {若 i>=0 {n=n+1}}}}}}}}}}}
输出(n)''','100000'),
 'append':('''令 可变 列:列表[整数]=[]
遍历 i 在 范围(0,2000000){追加(列,i)}
输出(长度(列),列[1999999])''','2000000 1999999'),
 'json':('''结构 项(名字:文本,数量值:整数)
令 可变 n=0
遍历 i 在 范围(0,1000){
 接 值=解码('{"名字":"契墨","数量值":7}',项) 否则 错 {终止(错)}
 n=n+值.数量值
}
输出(n)''','7000')}
if __name__=='__main__':
 p=argparse.ArgumentParser()
 p.add_argument('--qimo',type=Path,default=root/'qimo.exe')
 p.add_argument('--save',type=Path)
 p.add_argument('--repeat',type=int,default=5)
 p.add_argument('--check',action='store_true')
 p.add_argument('--baseline',type=Path,default=root/'bench/general.json')
 opts=p.parse_args()
 base=json.loads(opts.baseline.read_text('utf8')) if opts.check else {}
 failed=[];results={}
 env=dict(os.environ,QIMO_SPECIAL="0")
 for k in ('QIMO_DEBUG','QIMO_GUI_TEST','QIMO_ENGINE','QIMO_ALLOW'):env.pop(k,None)
 with tempfile.TemporaryDirectory(prefix="Qimo-general-") as wd:
  for name,(src,want) in cases.items():
   f=Path(wd)/(name+'.qm');f.write_text(src,'utf8')
   exe=f.with_suffix('.exe')
   subprocess.run([opts.qimo,'构建',f,exe],stdout=subprocess.DEVNULL,check=True,env=env)
   def run():
    t=time.perf_counter_ns()
    out=subprocess.check_output([exe],env=env,timeout=45).decode('utf8').strip()
    ms=(time.perf_counter_ns()-t)/1e6
    if out!=want:raise ValueError((name,want,out))
    return round(ms,3)
   run()
   samples=[run() for _ in range(opts.repeat)]
   median=statistics.median(samples)
   results[name]=dict(ms=samples,median=median,result=want)
   if opts.check and median>1.2*base[name]['median']: failed.append(name)
   print(name,median,'ms','REGRESSION' if name in failed else 'OK',flush=True)
 if opts.save:
  if opts.check:raise ValueError('回归检查不允许重写基线')
  opts.save.write_text(json.dumps(results,indent=2),'utf8')
 if failed:sys.exit('regression >20%: '+', '.join(failed))
